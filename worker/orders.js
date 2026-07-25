import { Hono } from "hono";
import { authenticate } from "./auth.js";
import { processRecipe } from "./inventory.js";
import { processLoyalty } from "./loyalty.js";

const app = new Hono();

/*
STATUS FLOW:
pending → Kitchen
ready   → Billing
paid    → Completed
*/

function getBrandCode(brand_name) {

  // 🔥 SAFETY CHECK (CRITICAL)
  if (!brand_name || typeof brand_name !== "string") {
    return "FSX"; // fallback
  }

  let code = brand_name
    .replace(/[^a-zA-Z]/g, "")
    .substring(0, 3)
    .toUpperCase();

  if (code.length < 3) {
    code = (code + "XXX").substring(0, 3);
  }

  return code || "FSX";
}

// =====================
// CREATE ORDER (FINAL FIXED - WITH USER + COMBO SUPPORT)
// =====================
app.post("/orders/create", async (c) => {

  const payload = await authenticate(c);

  if (!payload) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  try {

    let locationId = payload?.location_id;

    if (!locationId && payload?.location_code) {

      const locationRow = await c.env.DB.prepare(`
        SELECT id
        FROM locations
        WHERE code = ?
        LIMIT 1
      `)
      .bind(String(payload.location_code))
      .first();

      locationId = locationRow?.id;
    }

    if (!locationId) {
      return c.json({
        success: false,
        error: "Invalid location"
      }, 400);
    }

    const shift = await c.env.DB.prepare(`
      SELECT id
      FROM shifts
      WHERE location_id = ?
      AND is_open = 1
      LIMIT 1
    `)
    .bind(locationId)
    .first();

    if (!shift) {
      return c.json({
        success: false,
        error: "Shift is closed"
      }, 400);
    }

    const body = await c.req.json();

    const tableNo =
      body?.table_no || null;

    const deliveryPartnerId =
      body?.delivery_partner_id || null;

    let deliveryPartnerName = null;
    let deliveryCommission = 0;

    const items =
      Array.isArray(body?.items)
        ? body.items
        : [];

    // =====================
    // DELIVERY PARTNER
    // =====================
    if (
      tableNo === "DELIVERY" &&
      deliveryPartnerId
    ) {

      const partner =
        await c.env.DB.prepare(`
          SELECT
            id,
            name,
            commission_percent
          FROM delivery_partners
          WHERE id = ?
          AND location_id = ?
          AND is_active = 1
          LIMIT 1
        `)
        .bind(
          deliveryPartnerId,
          locationId
        )
        .first();

      if (!partner) {
        return c.json({
          error: "Invalid delivery partner"
        }, 400);
      }

      deliveryPartnerName =
        partner.name;

      deliveryCommission =
        Number(
          partner.commission_percent || 0
        );
    }

    if (items.length === 0) {
      return c.json({
        error: "Cart is empty"
      }, 400);
    }

    const userId =
      payload?.user_id ||
      payload?.id ||
      null;

    const userName =
      payload?.user_name ||
      payload?.name ||
      payload?.username ||
      "Staff";

    // =====================
    // GST CONFIG
    // =====================
    const tax = await c.env.DB.prepare(`
      SELECT
        gst_enabled,
        gst_rate,
        gst_type
      FROM location_tax_config
      WHERE location_id = ?
      LIMIT 1
    `)
    .bind(locationId)
    .first();

    let subtotal = items.reduce(
      (sum, item) =>
        sum +
        (
          Number(item.price || 0) *
          Number(item.quantity || 1)
        ),
      0
    );

    let gstAmount = 0;
    let finalTotal = subtotal;

    if (tax?.gst_enabled) {

      if (tax.gst_type === "inclusive") {

        gstAmount =
          subtotal -
          (
            subtotal /
            (1 + tax.gst_rate / 100)
          );

        finalTotal = subtotal;

      } else {

        gstAmount =
          (subtotal * tax.gst_rate) / 100;

        finalTotal =
          subtotal + gstAmount;
      }
    }

    // =====================
    // NEXT KOT
    // =====================
    const kotUpdate =
      await c.env.DB.prepare(`
        UPDATE shifts
        SET kot_counter = kot_counter + 1
        WHERE id = ?
        RETURNING kot_counter
      `)
      .bind(shift.id)
      .first();

    const nextKot =
      Number(kotUpdate.kot_counter);

    // =====================
    // CREATE ORDER
    // =====================
    const result =
      await c.env.DB.prepare(`
        INSERT INTO orders (

          location_id,
          shift_id,
          kot_number,

          total_amount,
          final_amount,

          gst_enabled,
          gst_rate,
          gst_amount,

          status,
          created_at,

          user_id,
          user_name,

          table_no,
          delivery_partner_id,
          delivery_partner_name,
          delivery_commission_percent

        )
        VALUES (

          ?, ?, ?,
          ?, ?,
          ?, ?, ?,

          'pending',

          datetime(
            'now',
            '+5 hours',
            '+30 minutes'
          ),

          ?, ?, ?,
          ?, ?, ?

        )
      `)
      .bind(

        locationId,
        shift.id,
        nextKot,

        subtotal,
        finalTotal,

        tax?.gst_enabled ? 1 : 0,
        tax?.gst_rate || 0,
        gstAmount,

        userId,
        userName,

        tableNo,
        deliveryPartnerId,
        deliveryPartnerName,
        deliveryCommission

      )
      .run();

    const orderId =
      Number(result.meta.last_row_id);

    // =====================
    // INSERT ORDER ITEMS
    // =====================
    const queries = [];

    for (const item of items) {

      const itemName =
        item.item_name || item.name;

      const itemPrice =
        Number(item.price || 0);

      const itemQty =
        Number(item.quantity || 1);

      const recipe =
        await c.env.DB.prepare(`
          SELECT
            pr.calculated_cost_per_unit
          FROM menu_items mi
          JOIN production_recipes pr
          ON pr.id = mi.recipe_id
          WHERE mi.item_name = ?
          AND mi.location_id = ?
          LIMIT 1
        `)
        .bind(itemName, locationId)
        .first();

      const foodCost =
        Number(
          recipe?.calculated_cost_per_unit || 0
        );

      if (
        item?.isCombo &&
        Array.isArray(item?.items) &&
        item.items.length > 0
      ) {

        const comboId =
          `cmb_${Date.now()}_${Math.random()
            .toString(36)
            .slice(2,6)}`;

        queries.push(

          c.env.DB.prepare(`
            INSERT INTO order_items (

              order_id,
              item_name,

              price,
              quantity,

              kot_number,
              status,

              combo_group_id,
              food_cost

            )
            VALUES (
              ?, ?, ?, ?, ?,
              'pending',
              ?, ?
            )
          `)
          .bind(

            orderId,
            itemName,

            itemPrice,
            itemQty,

            nextKot,

            comboId,
            foodCost

          )
        );

        for (const sub of item.items) {

          const subName =
            sub.name ||
            sub.item_name ||
            "Item";

          const subQty =
            Number(
              sub.quantity || itemQty || 1
            );

          const subRecipe =
            await c.env.DB.prepare(`
              SELECT
                pr.calculated_cost_per_unit
              FROM menu_items mi
              JOIN production_recipes pr
              ON pr.id = mi.recipe_id
              WHERE mi.item_name = ?
              AND mi.location_id = ?
              LIMIT 1
            `)
            .bind(subName, locationId)
            .first();

          const subFoodCost =
            Number(
              subRecipe?.calculated_cost_per_unit || 0
            );

          const childFoodCost =
            subFoodCost * subQty;

          queries.push(

            c.env.DB.prepare(`
              INSERT INTO order_items (

                order_id,
                item_name,

                price,
                quantity,

                kot_number,
                status,

                combo_group_id,
                food_cost

              )
              VALUES (
                ?, ?, 0, ?, ?,
                'pending',
                ?, ?
              )
            `)
            .bind(

              orderId,

              "↳ " + subName,

              subQty,

              nextKot,

              comboId,

              childFoodCost

            )
          );
        }

      } else {

        queries.push(

          c.env.DB.prepare(`
            INSERT INTO order_items (

              order_id,
              item_name,

              price,
              quantity,

              kot_number,
              status,

              food_cost

            )
            VALUES (
              ?, ?, ?, ?, ?,
              'pending',
              ?
            )
          `)
          .bind(

            orderId,

            itemName,

            itemPrice,
            itemQty,

            nextKot,

            foodCost

          )
        );
      }
    }

    await c.env.DB.batch(queries);

    // =====================
    // UPDATE COMBO FOOD COST
    // =====================

    for (const item of items) {

      if (
        !item?.isCombo ||
        !Array.isArray(item.items) ||
        item.items.length === 0
      ) {
        continue;
      }

      let comboFoodCost = 0;

      for (const sub of item.items) {

        const subName =
          sub.name ||
          sub.item_name;

        const subQty =
          Number(sub.quantity || 1);

        const recipe =
          await c.env.DB.prepare(`
            SELECT
              pr.calculated_cost_per_unit
            FROM menu_items mi
            JOIN production_recipes pr
            ON pr.id = mi.recipe_id
            WHERE mi.item_name = ?
            AND mi.location_id = ?
            LIMIT 1
          `)
          .bind(subName, locationId)
          .first();

        comboFoodCost +=
          Number(recipe?.calculated_cost_per_unit || 0) *
          subQty;
        }

        await c.env.DB.prepare(`
          UPDATE order_items
          SET food_cost = ?
          WHERE order_id = ?
            AND combo_group_id IS NOT NULL
            AND item_name = ?
            AND price > 0
        `)
        .bind(
          comboFoodCost,
          orderId,
          item.item_name || item.name
        )
        .run();
      }

    return c.json({

      success: true,

      order_id: orderId,

      kot_number: nextKot,

      total: subtotal,

      final_total: finalTotal

    });

  } catch (err) {

    console.error(
      "ORDER CREATE ERROR:",
      err.message
    );

    return c.json({
      success: false,
      error: err.message
    }, 500);
  }
});

// =====================
// ADD ITEMS (FINAL FIX - ATOMIC GLOBAL KOT + COMBO SUPPORT)
// =====================

app.post("/orders/add-items", async (c) => {

  const payload = await authenticate(c);

  if (!payload) {
    return c.json({
      error: "Unauthorized"
    }, 401);
  }

  try {

    const body = await c.req.json();

    const {
      order_id,
      items
    } = body;

    const order =
      await c.env.DB.prepare(`
        SELECT
          location_id,
          shift_id
        FROM orders
        WHERE id = ?
      `)
      .bind(order_id)
      .first();

    if (!order) {
      return c.json({
        error: "Order not found"
      }, 404);
    }

    const locationId =
      order.location_id;

    const shiftId =
      order.shift_id;

    // =====================
    // GST CONFIG
    // =====================
    const tax =
      await c.env.DB.prepare(`
        SELECT
          gst_enabled,
          gst_rate,
          gst_type
        FROM location_tax_config
        WHERE location_id = ?
        LIMIT 1
      `)
      .bind(locationId)
      .first();

    // =====================
    // NEXT KOT
    // =====================
    const kotUpdate =
      await c.env.DB.prepare(`
        UPDATE shifts
        SET kot_counter = kot_counter + 1
        WHERE id = ?
        RETURNING kot_counter
      `)
      .bind(shiftId)
      .first();

    const nextKOT =
      Number(kotUpdate.kot_counter);

    const queries = [];

    // =====================
    // INSERT ITEMS
    // =====================
    for (const item of items) {

      const itemName =
        item.item_name || item.name;

      const itemPrice =
        Number(item.price || 0);

      const itemQty =
        Number(item.quantity || 1);

      // =====================
      // MAIN ITEM FOOD COST
      // =====================
      let foodCost = 0;

      if (!item.isCombo) {

        const recipe =
          await c.env.DB.prepare(`
            SELECT
              pr.calculated_cost_per_unit
            FROM menu_items mi
            JOIN production_recipes pr
            ON pr.id = mi.recipe_id
            WHERE mi.item_name = ?
            AND mi.location_id = ?
            LIMIT 1
          `)
          .bind(itemName, locationId)
          .first();

       foodCost =
         Number(recipe?.calculated_cost_per_unit || 0);
       }

      // =====================
      // COMBO ITEMS
      // =====================
      if (

        item?.isCombo &&

        Array.isArray(item?.items) &&

        item.items.length > 0

      ) {

        const comboId =
          `cmb_${Date.now()}_${Math.random()
            .toString(36)
            .slice(2,6)}`;

        // =====================
        // COMBO PARENT
        // =====================
        queries.push(

          c.env.DB.prepare(`
            INSERT INTO order_items (

              order_id,
              item_name,

              price,
              quantity,

              kot_number,
              status,

              combo_group_id,
              food_cost

            )
            VALUES (
              ?, ?, ?, ?, ?,
              'confirmed',
              ?, ?
            )
          `)
          .bind(

            order_id,

            itemName,

            itemPrice,
            itemQty,

            nextKOT,

            comboId,

            foodCost

          )
        );

        // =====================
        // COMBO CHILDREN
        // =====================
        for (const sub of item.items) {

          const subName =
            sub.name ||
            sub.item_name ||
            "Item";

          const subQty =
            Number(
              sub.quantity || itemQty || 1
            );

          // =====================
          // CHILD FOOD COST
          // =====================
          const subRecipe =
            await c.env.DB.prepare(`
              SELECT
                pr.calculated_cost_per_unit
              FROM menu_items mi
              JOIN production_recipes pr
              ON pr.id = mi.recipe_id
              WHERE mi.item_name = ?
              AND mi.location_id = ?
              LIMIT 1
            `)
            .bind(subName, locationId)
            .first();

          const subFoodCost =
            Number(
              subRecipe?.calculated_cost_per_unit || 0
            );

          const childFoodCost =
            subFoodCost * subQty;

          queries.push(

            c.env.DB.prepare(`
              INSERT INTO order_items (

                order_id,
                item_name,

                price,
                quantity,

                kot_number,
                status,

                combo_group_id,
                food_cost

              )
              VALUES (
                ?, ?, 0, ?, ?,
                'confirmed',
                ?, ?
              )
            `)
            .bind(

              order_id,

              "↳ " + subName,

              subQty,

              nextKOT,

              comboId,

              childFoodCost

            )
          );
        }

      } else {

        // =====================
        // NORMAL ITEM
        // =====================
        queries.push(

          c.env.DB.prepare(`
            INSERT INTO order_items (

              order_id,
              item_name,

              price,
              quantity,

              kot_number,
              status,

              food_cost

            )
            VALUES (
              ?, ?, ?, ?, ?,
              'confirmed',
              ?
            )
          `)
          .bind(

            order_id,

            itemName,

            itemPrice,

            itemQty,

            nextKOT,

            foodCost

          )
        );
      }
    }

    // =====================
    // EXECUTE BATCH
    // =====================
    await c.env.DB.batch(queries);

    // =====================
    // UPDATE COMBO FOOD COST
    // =====================

    for (const item of items) {

      if (
        !item?.isCombo ||
        !Array.isArray(item.items) ||
        item.items.length === 0
      ) {
        continue;
      }

      let comboFoodCost = 0;

      for (const sub of item.items) {

         const subName =
           sub.name ||
           sub.item_name;

         const subQty =
           Number(sub.quantity || 1);

         const recipe =
           await c.env.DB.prepare(`
             SELECT
               pr.calculated_cost_per_unit
             FROM menu_items mi
             JOIN production_recipes pr
             ON pr.id = mi.recipe_id
             WHERE mi.item_name = ?
             AND mi.location_id = ?
             LIMIT 1
           `)
           .bind(subName, locationId)
           .first();

         comboFoodCost +=
           Number(recipe?.calculated_cost_per_unit || 0) *
           subQty;
       }

       await c.env.DB.prepare(`
         UPDATE order_items
         SET food_cost = ?
         WHERE order_id = ?
         AND combo_group_id IS NOT NULL
         AND item_name = ?
         AND price > 0
       `)
       .bind(
         comboFoodCost,
         order_id,
         item.item_name || item.name
       )
       .run();
     }
    // =====================
    // RECALCULATE TOTALS
    // =====================
    const totalResult =
      await c.env.DB.prepare(`
        SELECT
          SUM(price * quantity) as total
        FROM order_items
        WHERE order_id = ?
        AND status NOT IN (
          'cancelled',
          'wasted'
        )
      `)
      .bind(order_id)
      .first();

    let subtotal =
      Number(totalResult?.total || 0);

    let gstAmount = 0;

    let finalTotal = subtotal;

    if (tax?.gst_enabled) {

      if (tax.gst_type === "inclusive") {

        gstAmount =
          subtotal -
          (
            subtotal /
            (1 + tax.gst_rate / 100)
          );

      } else {

        gstAmount =
          (subtotal * tax.gst_rate) / 100;

        finalTotal =
          subtotal + gstAmount;
      }
    }

    // =====================
    // UPDATE ORDER TOTALS
    // =====================
    await c.env.DB.prepare(`
      UPDATE orders
      SET

        total_amount = ?,
        final_amount = ?,
        gst_amount = ?

      WHERE id = ?
    `)
    .bind(

      subtotal,

      finalTotal,

      gstAmount,

      order_id

    )
    .run();

    return c.json({

      success: true,

      kot_number: nextKOT,

      total_amount: subtotal,

      final_amount: finalTotal,

      gst_amount: gstAmount

    });

  } catch (err) {

    console.error(
      "ADD ITEMS ERROR:",
      err.message
    );

    return c.json({
      error: err.message
    }, 400);
  }
});

app.post("/orders/remove-item", async (c) => {

  const { order_id, item_id } = await c.req.json();

  const item = await c.env.DB.prepare(`
    SELECT *
    FROM order_items
    WHERE id = ? AND order_id = ?
  `)
  .bind(item_id, order_id)
  .first();

  if (!item) {
    return c.json({ error: "Item not found" }, 404);
  }

  let newStatus = "cancelled";
  if (item.status === "ready") newStatus = "wasted";

  // =====================
  // 🔥 COMBO-AWARE REMOVE
  // =====================
  if (item.combo_group_id) {

    await c.env.DB.prepare(`
      UPDATE order_items
      SET status = ?
      WHERE combo_group_id = ?
    `)
    .bind(newStatus, item.combo_group_id)
    .run();

  } else {

    await c.env.DB.prepare(`
      UPDATE order_items
      SET status = ?
      WHERE id = ?
    `)
    .bind(newStatus, item_id)
    .run();
  }

  // =====================
  // 🔥 RECALCULATE TOTAL
  // =====================
  const totalRes = await c.env.DB.prepare(`
    SELECT COALESCE(SUM(price * quantity), 0) as total
    FROM order_items
    WHERE order_id = ?
    AND status NOT IN ('cancelled', 'wasted')
  `)
  .bind(order_id)
  .first();

  const newTotal = Number(totalRes?.total || 0);

  await c.env.DB.prepare(`
    UPDATE orders
    SET total_amount = ?, final_amount = ?
    WHERE id = ?
  `)
  .bind(newTotal, newTotal, order_id)
  .run();

  return c.json({
    success: true,
    total_amount: newTotal,
    final_amount: newTotal
  });
});

app.post("/orders/decrease-item", async (c) => {

  const { order_id, item_id } = await c.req.json();

  const item = await c.env.DB.prepare(`
    SELECT *
    FROM order_items
    WHERE id = ? AND order_id = ?
  `)
  .bind(item_id, order_id)
  .first();

  if (!item) {
    return c.json({ error: "Item not found" }, 404);
  }

  let newStatus = "cancelled";
  if (item.status === "ready") newStatus = "wasted";

  // =====================
  // 🔥 COMBO LOGIC
  // =====================
  if (item.combo_group_id) {

    const comboItems = await c.env.DB.prepare(`
      SELECT *
      FROM order_items
      WHERE combo_group_id = ?
      AND order_id = ?
    `)
    .bind(item.combo_group_id, order_id)
    .all();

    const items = comboItems.results || [];

    const parent = items.find(i => Number(i.price) > 0);

    if (!parent) {
      return c.json({ error: "Invalid combo" }, 400);
    }

    if (parent.quantity > 1) {

      // 🔥 reduce ALL items in combo
      await c.env.DB.prepare(`
        UPDATE order_items
        SET quantity = quantity - 1
        WHERE combo_group_id = ?
        AND order_id = ?
      `)
      .bind(item.combo_group_id, order_id)
      .run();

      // 🔥 generate NEW combo group id
      const newComboGroupId = `cmb_${Date.now()}_${Math.random().toString(36).slice(2,6)}`;

      // 🔥 insert cancelled/wasted copy (NEW GROUP)
      for (const i of items) {
        await c.env.DB.prepare(`
          INSERT INTO order_items (
            order_id,
            item_name,
            price,
            quantity,
            kot_number,
            status,
            combo_group_id
          )
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `)
        .bind(
          order_id,
          i.item_name,
          i.price,
          1,
          i.kot_number,
          newStatus,
          newComboGroupId   // ✅ NEW UNIQUE GROUP
        )
        .run();
      }

    } else {

      // 🔥 last combo → cancel ONLY this group
      await c.env.DB.prepare(`
        UPDATE order_items
        SET status = ?
        WHERE combo_group_id = ?
        AND order_id = ?
      `)
      .bind(newStatus, item.combo_group_id, order_id)
      .run();
    }

  } else {

    // =====================
    // 🔥 NORMAL ITEM LOGIC
    // =====================
    if (item.quantity > 1) {

      await c.env.DB.prepare(`
        UPDATE order_items
        SET quantity = quantity - 1
        WHERE id = ?
        AND order_id = ?
      `)
      .bind(item_id, order_id)
      .run();

      await c.env.DB.prepare(`
        INSERT INTO order_items (
          order_id,
          item_name,
          price,
          quantity,
          kot_number,
          status
        )
        VALUES (?, ?, ?, ?, ?, ?)
      `)
      .bind(
        order_id,
        item.item_name,
        item.price,
        1,
        item.kot_number,
        newStatus
      )
      .run();

    } else {

      await c.env.DB.prepare(`
        UPDATE order_items
        SET status = ?
        WHERE id = ?
        AND order_id = ?
      `)
      .bind(newStatus, item_id, order_id)
      .run();
    }
  }

  // =====================
  // 🔥 RECALCULATE TOTAL
  // =====================
  const totals = await c.env.DB.prepare(`
    SELECT COALESCE(SUM(price * quantity), 0) as total
    FROM order_items
    WHERE order_id = ?
    AND status NOT IN ('cancelled', 'wasted')
  `)
  .bind(order_id)
  .first();

  const newTotal = Number(totals?.total || 0);

  await c.env.DB.prepare(`
    UPDATE orders
    SET total_amount = ?, final_amount = ?
    WHERE id = ?
  `)
  .bind(newTotal, newTotal, order_id)
  .run();

  return c.json({
    success: true,
    total_amount: newTotal,
    final_amount: newTotal
  });
});

app.post("/orders/delete", async (c) => {

  const { order_id } = await c.req.json();

  const itemsRes = await c.env.DB.prepare(`
    SELECT id, status FROM order_items
    WHERE order_id = ?
  `)
  .bind(order_id)
  .all();

  const items = itemsRes.results || [];

  if (items.length === 0) {
    return c.json({ error: "No items found" }, 404);
  }

  let hasReady = false;

  for (const item of items) {

    let newStatus;

    switch (item.status) {
      case "ready":
        newStatus = "wasted";
        hasReady = true;
        break;

      case "pending":
      case "confirmed":
        newStatus = "cancelled";
        break;

      default:
        newStatus = "cancelled";
    }

    await c.env.DB.prepare(`
      UPDATE order_items
      SET status = ?
      WHERE id = ?
    `)
    .bind(newStatus, item.id)
    .run();
  }

  const orderStatus = hasReady ? "wasted" : "cancelled";

  await c.env.DB.prepare(`
    UPDATE orders
    SET status = ?, final_amount = NULL
    WHERE id = ?
  `)
  .bind(orderStatus, order_id)
  .run();

  return c.json({ success: true });
});


// =====================
// CONFIRM KOT
// =====================

app.post("/orders/confirm-kot", async (c) => {

  const payload = await authenticate(c);
  if (!payload)
    return c.json({ success: false, error: "Unauthorized" }, 401);

  const { order_id, kot_number } = await c.req.json();

  if (!order_id || kot_number === undefined) {
    return c.json({
      success: false,
      error: "order_id and kot_number required"
    }, 400);
  }

  /* =====================
     VALIDATE ORDER
  ===================== */
  const order = await c.env.DB.prepare(`
    SELECT id, customer_mobile
    FROM orders
    WHERE id = ?
    AND location_id = ?
  `)
  .bind(order_id, payload.location_id)
  .first();

  if (!order) {
    return c.json({ success:false, error:"Order not found" },404);
  }

  if (!order.customer_mobile) {
    return c.json({
      success:false,
      error:"POS orders do not need confirmation"
    },400);
  }

  /* =====================
     UPDATE THIS KOT
  ===================== */
  await c.env.DB.prepare(`
    UPDATE order_items
    SET status = 'confirmed'
    WHERE order_id = ?
    AND kot_number = ?
    AND status = 'pending'
  `)
  .bind(order_id, kot_number)
  .run();

  /* =====================
     🔥 CHECK ALL KOTs
  ===================== */
  const remaining = await c.env.DB.prepare(`
    SELECT COUNT(*) as count
    FROM order_items
    WHERE order_id = ?
    AND status != 'confirmed'
  `)
  .bind(order_id)
  .first();

  /* =====================
     🔥 UPDATE ORDER STATUS
  ===================== */
  if (remaining.count === 0) {
    await c.env.DB.prepare(`
      UPDATE orders
      SET status = 'confirmed'
      WHERE id = ?
      AND location_id = ?
    `)
    .bind(order_id, payload.location_id)
    .run();
  }

  return c.json({
    success: true,
    message: `KOT #${kot_number} confirmed`,
    kot_number
  });

});

// =====================
// GET ACTIVE PROMOS
// =====================
app.get("/promotions/active", async (c) => {

  const promos = await c.env.DB.prepare(`
    SELECT code
    FROM promotions
    WHERE is_active = 1
    AND valid_until >= datetime('now', '+5 hours', '+30 minutes')
  `).all();

  return c.json({
    promotions: promos.results
  });

});

// =====================
// GET TODAY ORDERS (FINAL - CLEAN ACTIVE ITEMS ONLY)
// =====================
app.get("/orders/today", async (c) => {

  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const locationId = payload.location_id;

  // =====================
  // AUTO CANCEL OLD QR ORDERS (ORDERS)
  // =====================
  await c.env.DB.prepare(`
    UPDATE orders
    SET status = 'cancelled'
    WHERE location_id = ?
    AND status = 'pending'
    AND customer_mobile IS NOT NULL
    AND created_at < datetime('now','+5 hours','+30 minutes','-150 minutes')
  `)
  .bind(locationId)
  .run();

  // =====================
  // AUTO CANCEL OLD QR ORDERS (ITEMS SYNC)
  // =====================
  await c.env.DB.prepare(`
    UPDATE order_items
    SET status = 'cancelled'
    WHERE order_id IN (
      SELECT id FROM orders
      WHERE location_id = ?
      AND status = 'cancelled'
    )
  `)
  .bind(locationId)
  .run();

  // =====================
  // FETCH ONLY ACTIVE ITEMS (🔥 MAIN FIX)
  // =====================
  const rows = await c.env.DB.prepare(`
    SELECT 
      o.id,
      o.location_id,
      o.shift_id,
      o.kot_number as order_kot_number,

      o.order_mode,
      o.table_no,

      o.total_amount,
      o.status as order_status,
      o.created_at,
      o.food_cost,
      o.customer_mobile,

      oi.item_name,
      oi.quantity,
      oi.kot_number,
      oi.status as item_status

    FROM orders o
    LEFT JOIN order_items oi
      ON oi.order_id = o.id
      AND oi.status NOT IN ('cancelled', 'wasted')  -- 🔥 CRITICAL FIX

    WHERE o.location_id = ?
    
    AND o.status IN ('pending','confirmed','ready','paid')

    AND date(o.created_at) = date('now', '+5 hours', '+30 minutes')

    ORDER BY o.id DESC
  `)
  .bind(locationId)
  .all();

  // =====================
  // GROUP DATA
  // =====================
  const groupedOrders = {};

  for (const row of rows.results) {

    if (!groupedOrders[row.id]) {

      groupedOrders[row.id] = {
        id: row.id,
        location_id: row.location_id,
        shift_id: row.shift_id,
        kot_number: row.order_kot_number,

        order_mode: row.order_mode,
        table_no: row.table_no,

        total_amount: row.total_amount,
        status: row.order_status,
        created_at: row.created_at,
        food_cost: row.food_cost,
        customer_mobile: row.customer_mobile,
        items: []
      };

    }

    // ✅ ONLY ACTIVE ITEMS WILL COME NOW
    if (row.item_name) {

      groupedOrders[row.id].items.push({
        item_name: row.item_name,
        quantity: row.quantity,
        kot_number: row.kot_number,
        status: row.item_status
      });

    }

  }

  // =====================
  // OPTIONAL: REMOVE EMPTY ORDERS (EDGE CASE)
  // =====================
  const finalOrders = Object.values(groupedOrders)
    .filter(o => o.items.length > 0);

  // =====================
  // RETURN RESPONSE
  // =====================
  return c.json({
    orders: finalOrders
  });

});

// =====================
// KOT MARK READY (FIXED - SAFE STATUS + INVENTORY)
// =====================

app.post("/orders/mark-kot-ready", async (c) => {

  const payload = await authenticate(c);

  if (!payload) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const {
    order_id,
    kot_number
  } = await c.req.json();

  console.log("\n====================");
  console.log("🔥 MARK KOT READY");
  console.log("Order:", order_id);
  console.log("KOT:", kot_number);
  console.log("====================\n");

  try {

    /* ======================================================
       VALIDATE ORDER
    ====================================================== */

    const order = await c.env.DB.prepare(`
      SELECT *
      FROM orders
      WHERE id = ?
      AND location_id = ?
    `)
    .bind(
      order_id,
      payload.location_id
    )
    .first();

    if (!order) {
      return c.json({
        error: "Order not found"
      }, 404);
    }

    if (order.status === "cancelled") {
      return c.json({
        error: "Order cancelled"
      }, 400);
    }

    /* ======================================================
       GET KOT ITEMS
    ====================================================== */

    const items = await c.env.DB.prepare(`
      SELECT *
      FROM order_items
      WHERE order_id = ?
      AND kot_number = ?
    `)
    .bind(
      order_id,
      Number(kot_number)
    )
    .all();

    if (!items.results.length) {
      return c.json({
        error: "No items found"
      }, 404);
    }

    /* ======================================================
       PREVENT DOUBLE INVENTORY DEDUCTION
    ====================================================== */

    const alreadyReady =
      items.results.every(i =>
        ["ready", "cancelled", "wasted"]
        .includes(i.status)
      );

    if (alreadyReady) {

      console.log(
        "⚠️ KOT already processed"
      );

      return c.json({
        success: true,
        already_processed: true
      });
    }

    let kotFoodCost = 0;

    /* ======================================================
       PROCESS ITEMS
    ====================================================== */

    for (const item of items.results) {

      // Skip cancelled/wasted
      if (
        ["cancelled", "wasted"]
        .includes(item.status)
      ) {
        continue;
      }

      let cleanName =
        String(item.item_name || "")
        .trim();

      // Skip combo child display rows
      if (
        cleanName.startsWith("↳") ||
        cleanName.startsWith("  ↳")
      ) {
        continue;
      }

      cleanName =
        cleanName
        .replace(/^↳\s*/, "")
        .trim();

      const menuItem =
        await c.env.DB.prepare(`
          SELECT
            id,
            item_name,
            recipe_id,
            combo_items
          FROM menu_items
          WHERE item_name = ?
          AND location_id = ?
        `)
        .bind(
          cleanName,
          payload.location_id
        )
        .first();

      if (!menuItem) {
        continue;
      }

      const qty =
        Number(item.quantity || 1);

      /* ==================================================
         COMBO ITEM
      ================================================== */

      if (menuItem.combo_items) {

        let comboIds = [];

        try {

          comboIds =
            JSON.parse(menuItem.combo_items);

        } catch {

          console.warn(
            "⚠️ Invalid combo JSON"
          );

          continue;
        }

        if (!comboIds.length) {
          continue;
        }

        const placeholders =
          comboIds.map(() => "?").join(",");

        const comboItems =
          await c.env.DB.prepare(`
            SELECT
              id,
              item_name,
              recipe_id
            FROM menu_items
            WHERE id IN (${placeholders})
            AND location_id = ?
          `)
          .bind(
            ...comboIds,
            payload.location_id
          )
          .all();

        for (const comboItem of comboItems.results) {

          if (!comboItem.recipe_id) {
            continue;
          }

          /* ----------------------------------------------
             🔥 INVENTORY DEDUCTION ONLY
          ---------------------------------------------- */

          await processRecipe(
            c,
            comboItem.recipe_id,
            payload.location_id,
            qty,
            "SALE",
            order_id
          );

          /* ----------------------------------------------
             💰 USE STORED RECIPE COST
          ---------------------------------------------- */

          const recipeCost =
            await c.env.DB.prepare(`
              SELECT
                calculated_cost_per_unit
              FROM production_recipes
              WHERE id = ?
              AND location_id = ?
            `)
            .bind(
              comboItem.recipe_id,
              payload.location_id
            )
            .first();

          kotFoodCost +=
            (
              Number(
                recipeCost?.calculated_cost_per_unit || 0
              ) *
              qty
            );
        }
      }

      /* ==================================================
         NORMAL ITEM
      ================================================== */

      else if (menuItem.recipe_id) {

        /* ----------------------------------------------
           🔥 INVENTORY DEDUCTION ONLY
        ---------------------------------------------- */

        await processRecipe(
          c,
          menuItem.recipe_id,
          payload.location_id,
          qty,
          "SALE",
          order_id
        );

        /* ----------------------------------------------
           💰 USE STORED RECIPE COST
        ---------------------------------------------- */

        const recipeCost =
          await c.env.DB.prepare(`
            SELECT
              calculated_cost_per_unit
            FROM production_recipes
            WHERE id = ?
            AND location_id = ?
          `)
          .bind(
            menuItem.recipe_id,
            payload.location_id
          )
          .first();

        kotFoodCost +=
          (
            Number(
              recipeCost?.calculated_cost_per_unit || 0
            ) *
            qty
          );
      }
    }

    /* ======================================================
       NORMALIZE FOOD COST
    ====================================================== */

    kotFoodCost =
      Number(kotFoodCost.toFixed(4));

    console.log(
      "💰 KOT FOOD COST:",
      kotFoodCost
    );

    /* ======================================================
       MARK ITEMS READY
    ====================================================== */

    await c.env.DB.prepare(`
      UPDATE order_items
      SET status = 'ready'
      WHERE order_id = ?
      AND kot_number = ?
      AND status NOT IN (
        'ready',
        'cancelled',
        'wasted'
      )
    `)
    .bind(
      order_id,
      Number(kot_number)
    )
    .run();

    /* ======================================================
       UPDATE ORDER FOOD COST
    ====================================================== */

    await c.env.DB.prepare(`
      UPDATE orders
      SET food_cost =
        ROUND(
          COALESCE(food_cost, 0) + ?, 4
        )
      WHERE id = ?
      AND location_id = ?
    `)
    .bind(
      kotFoodCost,
      order_id,
      payload.location_id
    )
    .run();

    /* ======================================================
       FINAL ORDER STATUS
    ====================================================== */

    const pending =
      await c.env.DB.prepare(`
        SELECT COUNT(*) as count
        FROM order_items
        WHERE order_id = ?
        AND status NOT IN (
          'ready',
          'cancelled',
          'wasted'
        )
      `)
      .bind(order_id)
      .first();

    const orderReady =
      Number(pending.count || 0) === 0;

    if (orderReady) {

      await c.env.DB.prepare(`
        UPDATE orders
        SET status = 'ready'
        WHERE id = ?
        AND location_id = ?
      `)
      .bind(
        order_id,
        payload.location_id
      )
      .run();

      console.log(
        "🎉 ORDER FULLY READY"
      );
    }

    /* ======================================================
       SUCCESS
    ====================================================== */

    return c.json({
      success: true,
      kot_food_cost: kotFoodCost,
      order_status:
        orderReady
          ? "ready"
          : "pending"
    });

  } catch (err) {

    console.error(
      "🔥 mark-kot-ready crash:",
      err
    );

    return c.json({
      error:
        err.message ||
        "KOT processing failed"
    }, 500);
  }
});

// =====================
// GET PENDING
// =====================
app.get("/orders/pending", async (c) => {

  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const orders = await c.env.DB.prepare(`
    SELECT *
    FROM orders
    WHERE location_id = ?
    AND status = 'pending'
    AND date(created_at) = date('now', '+5 hours', '+30 minutes')
    ORDER BY id DESC
  `)
  .bind(payload.location_id)
  .all();

  return c.json({ orders: orders.results });
});


// =====================
// MARK READY (FINAL - NO INVENTORY)
// =====================
app.post("/orders/mark-ready", async (c) => {

  const payload = await authenticate(c);
  if (!payload)
    return c.json({ error: "Unauthorized" }, 401);

  const { order_id } = await c.req.json();

  console.log("\n====================");
  console.log("🔥 FINAL MARK READY CHECK");
  console.log("Order ID:", order_id);
  console.log("====================\n");

  // =====================
  // GET ORDER
  // =====================
  const order = await c.env.DB.prepare(`
    SELECT *
    FROM orders
    WHERE id = ?
    AND location_id = ?
  `)
  .bind(order_id, payload.location_id)
  .first();

  if (!order)
    return c.json({ error: "Order not found" }, 404);

  if (order.status === "cancelled")
    return c.json({ error: "Order is cancelled" }, 400);

  // =====================
  // CHECK IF ALL ITEMS READY
  // =====================
  const pendingCheck = await c.env.DB.prepare(`
    SELECT COUNT(*) as count
    FROM order_items
    WHERE order_id = ?
    AND status != 'ready'
  `)
  .bind(order_id)
  .first();

  if (pendingCheck.count > 0) {

    console.log("❌ Still pending items");

    return c.json({
      success: false,
      error: "Some KOTs are still pending"
    }, 400);

  }

  // =====================
  // UPDATE ORDER STATUS
  // =====================
  if (order.status !== "ready") {

    await c.env.DB.prepare(`
      UPDATE orders
      SET status = 'ready'
      WHERE id = ?
      AND location_id = ?
    `)
    .bind(order_id, payload.location_id)
    .run();

    console.log("🎉 ORDER MARKED READY");
  }

  return c.json({
    success: true,
    message: "Order is fully ready",
    food_cost: order.food_cost || 0
  });

});

// =====================
// PREVIEW DISCOUNT (FINAL - MATCHES COLLECT EXACTLY)
// =====================
app.post("/orders/preview-discount", async (c) => {

  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const { order_id, loyalty_code, promo_code } = await c.req.json();

  console.log("🚀 PREVIEW START:", { order_id, loyalty_code, promo_code });

  const DB = c.env.DB;

  // =====================
  // 🔥 FETCH ORDER + GST CONFIG
  // =====================
  const order = await DB.prepare(`
    SELECT 
      total_amount,
      points_discount,
      gst_enabled,
      gst_rate,
      (SELECT gst_type FROM location_tax_config 
        WHERE location_id = orders.location_id LIMIT 1) as gst_type
    FROM orders
    WHERE id = ?
    AND location_id = ?
  `)
    .bind(order_id, payload.location_id)
    .first();

  if (!order) {
    console.log("❌ ORDER NOT FOUND");
    return c.json({ error: "Order not found" });
  }

  const base = Number(order.total_amount || 0);
  const original = base;
  const points = Number(order.points_discount || 0);

  console.log("📊 ORDER:", { base, points });

  let loyaltyDiscount = 0;
  let promoDiscount = 0;

  // =====================
  // ⚙️ CONFIG
  // =====================
  const config = await DB.prepare(`
    SELECT *
    FROM loyalty_configs
    WHERE location_id = ?
  `)
    .bind(payload.location_id)
    .first();

  // =====================
  // 🔥 FETCH ITEMS
  // =====================
  const itemsRes = await DB.prepare(`
    SELECT item_name, price, quantity
    FROM order_items
    WHERE order_id = ?
  `)
    .bind(order_id)
    .all();

  const orderItems = itemsRes.results || [];

  // =====================
  // 🎁 LOYALTY
  // =====================
  if (loyalty_code && config?.type === "visit_based") {

    const customer = await DB.prepare(`
      SELECT id
      FROM loyalty_customers
      WHERE reward_code = ?
      AND reward_status = 'available'
    `)
      .bind(loyalty_code)
      .first();

    if (!customer) {
      return c.json({ error: "Invalid loyalty code" });
    }

    const rewardItem = config.reward_item_name?.trim()?.toLowerCase();

    for (const item of orderItems) {
      const dbName = item.item_name?.trim()?.toLowerCase();

      if (dbName === rewardItem && item.quantity > 0) {
        loyaltyDiscount = Number(item.price);
        break;
      }
    }
  }

  // =====================
  // 💰 GST CALC (STEP 1)
  // =====================
  const gstEnabled = Number(order.gst_enabled) === 1;
  const gstRate = Number(order.gst_rate || 0);

  let totalWithGST = base;

  if (gstEnabled) {
    if (order.gst_type === "inclusive") {
      totalWithGST = base;
    } else {
      totalWithGST = base + (base * gstRate) / 100;
    }
  }

  // =====================
  // 🏷️ PROMO (AFTER GST LOGIC)
  // =====================
  if (promo_code) {

    const promo = await DB.prepare(`
      SELECT *
      FROM promotions
      WHERE code = ?
      AND is_active = 1
      AND (location_id = ? OR location_id IS NULL)
    `)
      .bind(promo_code, payload.location_id)
      .first();

    if (!promo) {
      return c.json({ error: "Invalid promo code" });
    }

    if (promo.discount_type === "flat") {
      promoDiscount = Number(promo.discount_value || 0);
    }

    if (promo.discount_type === "percent") {
      // 🔥 FIX: APPLY ON GST TOTAL
      promoDiscount = Math.round(
        totalWithGST * Number(promo.discount_value || 0) / 100
      );
    }

    if (promo.discount_type === "b2g1") {

      let expanded = [];

      for (const item of orderItems) {
        const qty = Number(item.quantity || 0);
        const price = Number(item.price || 0);

        for (let i = 0; i < qty; i++) {
          expanded.push(price);
        }
      }

      expanded.sort((a, b) => a - b);

      const freeItems = Math.floor(expanded.length / 3);

      let discount = 0;

      for (let i = 0; i < freeItems; i++) {
        discount += expanded[i];
      }

      promoDiscount = discount;
    }
  }

  // =====================
  // 💰 FINAL (STEP 2)
  // =====================
  const final = Math.max(
    totalWithGST - loyaltyDiscount - promoDiscount,
    0
  );

  console.log("💰 FINAL FIXED:", {
    base,
    totalWithGST,
    loyaltyDiscount,
    promoDiscount,
    final
  });

  return c.json({
    success: true,
    original_amount: original,
    points_discount: points,
    loyalty_discount: loyaltyDiscount,
    promo_discount: promoDiscount,
    final_amount: final,
    loyalty_applied_item:
      loyaltyDiscount > 0 ? config?.reward_item_name : null
  });
});

// =====================
// 🔥 SPLIT ORDER (GST + CUSTOMER SAFE FINAL)
// =====================
app.post("/orders/split", async (c) => {

  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  try {

    const { order_id, items } = await c.req.json();

    if (!order_id || !Array.isArray(items) || items.length === 0) {
      return c.json({ success:false, error:"Invalid request" }, 400);
    }

    // =====================
    // 🔥 GET ORIGINAL ORDER
    // =====================
    const order = await c.env.DB.prepare(`
      SELECT * FROM orders
      WHERE id=? AND location_id=?
    `).bind(order_id, payload.location_id).first();

    if (!order) {
      return c.json({ success:false, error:"Order not found" }, 404);
    }

    if (order.money_collected == 1) {
      return c.json({ success:false, error:"Cannot split paid order" }, 400);
    }

    // =====================
    // 🔥 NEW KOT NUMBER
    // =====================
    const kotRes = await c.env.DB.prepare(`
      SELECT MAX(kot_number) as max FROM orders
      WHERE location_id=? AND shift_id=?
    `).bind(order.location_id, order.shift_id).first();

    const newKot = (kotRes?.max || 0) + 1;

    // =====================
    // 🔥 CREATE NEW ORDER (FIXED HERE)
    // =====================
    const newOrder = await c.env.DB.prepare(`
      INSERT INTO orders (
        location_id,
        shift_id,
        user_id,
        user_name,
        order_mode,
        table_no,
        kot_number,
        status,
        total_amount,
        final_amount,
        customer_mobile,   -- ✅ ADDED
        created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0, 0, ?, 
        datetime('now', '+5 hours', '+30 minutes')
      )
    `).bind(
      order.location_id,
      order.shift_id,
      order.user_id,
      order.user_name,
      order.order_mode,
      order.table_no,
      newKot,
      order.customer_mobile || null   // ✅ COPY CUSTOMER
    ).run();

    const new_order_id = newOrder.meta.last_row_id;

    // =====================
    // 🔥 FETCH ITEMS
    // =====================
    const dbItems = await c.env.DB.prepare(`
      SELECT * FROM order_items WHERE order_id=?
    `).bind(order_id).all();

    const allItems = dbItems.results || [];

    const normalItems = allItems.filter(i => !i.combo_group_id);
    const comboItems = allItems.filter(i => i.combo_group_id);

    // =====================
    // 🔥 NORMAL ITEMS SPLIT
    // =====================
    for (const req of items) {

      const item = normalItems.find(i => i.id == req.item_id);
      if (!item) continue;

      const splitQty = Math.min(
        Number(req.quantity || 0),
        Number(item.quantity || 0)
      );

      if (splitQty <= 0) continue;

      await c.env.DB.prepare(`
        INSERT INTO order_items (
          order_id,item_name,price,quantity,status,kot_number,food_cost
        )
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).bind(
        new_order_id,
        item.item_name,
        item.price,
        splitQty,
        item.status,
        newKot,
        item.food_cost || 0
      ).run();

      const remaining = item.quantity - splitQty;

      if (remaining > 0) {
        await c.env.DB.prepare(`
          UPDATE order_items SET quantity=? WHERE id=?
        `).bind(remaining, item.id).run();
      } else {
        await c.env.DB.prepare(`
          DELETE FROM order_items WHERE id=?
        `).bind(item.id).run();
      }
    }

    // =====================
    // 🔥 COMBO SPLIT (UNCHANGED)
    // =====================
    const grouped = {};

    comboItems.forEach(i => {
      if (!grouped[i.combo_group_id]) grouped[i.combo_group_id] = [];
      grouped[i.combo_group_id].push(i);
    });

    for (const groupId in grouped) {

      const group = grouped[groupId];
      if (!group || group.length === 0) continue;

      const req = items.find(i =>
        group.some(g => g.id == i.item_id)
      );

      if (!req) continue;

      const splitQty = Math.min(
        Number(req.quantity || 0),
        Number(group[0].quantity || 0)
      );

      if (splitQty <= 0) continue;

      const newComboId = `cmb_${Date.now()}_${Math.random().toString(36).slice(2,6)}`;

      for (const item of group) {

        await c.env.DB.prepare(`
          INSERT INTO order_items (
            order_id,item_name,price,quantity,status,kot_number,combo_group_id,food_cost
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).bind(
          new_order_id,
          item.item_name,
          item.price,
          splitQty,
          item.status,
          newKot,
          newComboId,
          item.food_cost || 0
        ).run();

        const remaining = item.quantity - splitQty;

        if (remaining > 0) {
          await c.env.DB.prepare(`
            UPDATE order_items SET quantity=? WHERE id=?
          `).bind(remaining, item.id).run();
        } else {
          await c.env.DB.prepare(`
            DELETE FROM order_items WHERE id=?
          `).bind(item.id).run();
        }
      }
    }

    // =====================
    // 🔥 RECALC (GST SAFE - SAME AS BEFORE)
    // =====================
    async function recalc(orderId) {

      const res = await c.env.DB.prepare(`
        SELECT price,quantity,status FROM order_items WHERE order_id=?
      `).bind(orderId).all();

      const rows = res.results || [];

      let subtotal = 0;
      let hasReady = false;

      rows.forEach(i => {
        if (!['cancelled','wasted'].includes(i.status)) {
          subtotal += i.price * i.quantity;
        }
        if (i.status === "ready") hasReady = true;
      });

      let status = "pending";
      if (hasReady) status = "ready";
      if (rows.length === 0) status = "cancelled";

      const orderRow = await c.env.DB.prepare(`
        SELECT location_id FROM orders WHERE id=?
      `).bind(orderId).first();

      const tax = await c.env.DB.prepare(`
        SELECT gst_enabled, gst_rate, gst_type
        FROM location_tax_config
        WHERE location_id = ?
        LIMIT 1
      `).bind(orderRow.location_id).first();

      let gstAmount = 0;
      let finalTotal = subtotal;

      if (Number(tax?.gst_enabled) === 1) {

        if (tax.gst_type === "inclusive") {
          gstAmount = subtotal - (subtotal / (1 + tax.gst_rate / 100));
        } else {
          gstAmount = (subtotal * tax.gst_rate) / 100;
          finalTotal = subtotal + gstAmount;
        }
      }

      await c.env.DB.prepare(`
        UPDATE orders
        SET 
          total_amount=?,
          final_amount=?,
          gst_enabled=?,
          gst_rate=?,
          gst_amount=?,
          status=?,
          payment_type=NULL,
          cash_amount=0,
          upi_amount=0
        WHERE id=?
      `).bind(
        subtotal,
        finalTotal,
        Number(tax?.gst_enabled) === 1 ? 1 : 0,
        Number(tax?.gst_rate || 0),
        gstAmount,
        status,
        orderId
      ).run();
    }

    await recalc(order_id);
    await recalc(new_order_id);

    return c.json({
      success:true,
      new_order_id,
      new_kot_number: newKot
    });

  } catch (err) {

    return c.json({
      success:false,
      error: err.message
    }, 500);
  }
});

// =====================
// COLLECT PAYMENT (FINAL)
// =====================
app.post("/orders/collect-money", async (c) => {

  const payload = await authenticate(c);
  if (!payload) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const {
    order_id,
    payment_type,
    loyalty_code,
    promo_code,
    cash_amount,
    upi_amount,
    final_amount
  } = await c.req.json();

  const DB = c.env.DB;

  try {

    // =====================
    // FETCH ORDER
    // =====================
    const order = await DB.prepare(`
      SELECT *,
             (
               SELECT gst_type
               FROM location_tax_config
               WHERE location_id = orders.location_id
               LIMIT 1
             ) AS gst_type
      FROM orders
      WHERE id = ?
      AND location_id = ?
    `)
      .bind(order_id, payload.location_id)
      .first();

    if (!order) {
      return c.json({
        error: "Order not found"
      }, 404);
    }

    // =====================
    // FETCH ITEMS
    // =====================
    const itemsRes = await DB.prepare(`
      SELECT
        item_name,
        price,
        quantity
      FROM order_items
      WHERE order_id = ?
    `)
      .bind(order_id)
      .all();

    const items = itemsRes.results || [];

    // =====================
    // BASE TOTAL
    // =====================
    let base = 0;

    for (const item of items) {
      base +=
        Number(item.price || 0) *
        Number(item.quantity || 0);
    }

    let loyaltyDiscount = 0;
    let promoDiscount = 0;

    // =====================
    // LOYALTY CONFIG
    // =====================
    const config = await DB.prepare(`
      SELECT reward_item_name
      FROM loyalty_configs
      WHERE location_id = ?
    `)
      .bind(payload.location_id)
      .first();

    // =====================
    // LOYALTY DISCOUNT
    // =====================
    if (loyalty_code) {

      const customer =
        await DB.prepare(`
          SELECT id
          FROM loyalty_customers
          WHERE reward_code = ?
          AND reward_status = 'available'
        `)
        .bind(loyalty_code)
        .first();

      if (!customer) {
        return c.json({
          error: "Invalid loyalty code"
        }, 400);
      }

      const rewardItem =
        config?.reward_item_name
          ?.trim()
          ?.toLowerCase();

      for (const item of items) {

        const dbName =
          item.item_name
            ?.trim()
            ?.toLowerCase();

        if (
          dbName === rewardItem &&
          Number(item.quantity) > 0
        ) {
          loyaltyDiscount =
            Number(item.price || 0);

          break;
        }
      }
    }

    // =====================
    // GST
    // =====================
    const gstEnabled =
      Number(order.gst_enabled) === 1;

    const gstRate =
      Number(order.gst_rate || 0);

    let totalWithGST = base;

    if (gstEnabled) {
      if (order.gst_type !== "inclusive") {
        totalWithGST =
          base +
          (base * gstRate) / 100;
      }
    }

    // =====================
    // PROMO DISCOUNT
    // =====================
    if (promo_code) {

      const promo =
        await DB.prepare(`
          SELECT *
          FROM promotions
          WHERE code = ?
          AND is_active = 1
        `)
        .bind(promo_code)
        .first();

      if (promo) {

        if (promo.discount_type === "flat") {
          promoDiscount =
            Number(
              promo.discount_value || 0
            );
        }

        if (promo.discount_type === "percent") {
          promoDiscount = Math.round(
            totalWithGST *
            Number(
              promo.discount_value || 0
            ) / 100
          );
        }
      }
    }

    // =====================
    // FINAL TOTAL
    // =====================
    let final;

    if (
      final_amount !== undefined &&
      final_amount !== null
    ) {
      final = Number(final_amount);
    }
    else {
      final = Math.max(
        totalWithGST -
          loyaltyDiscount -
          promoDiscount,
        0
      );
    }

    // =====================
    // PAYMENT LOGIC
    // =====================
    let cash = 0;
    let upi = 0;

    // CASH
    if (payment_type === "Cash") {
      cash = Number(
        cash_amount || final
      );
      upi = 0;
    }

    // UPI
    else if (payment_type === "UPI") {
      upi = Number(
        upi_amount || final
      );
      cash = 0;
    }

    // ONLINE DELIVERY
    else if (payment_type === "Online") {
      cash = 0;
      upi = 0;
    }

    // SPLIT
    else if (payment_type === "Split") {

      cash = Number(
        cash_amount || 0
      );

      upi = Number(
        upi_amount || 0
      );

      const expected =
        Math.round(final * 100);

      const entered =
        Math.round(
          (cash + upi) * 100
        );

      if (entered !== expected) {
        return c.json({
          error:
            `Split mismatch. Expected ${(expected / 100).toFixed(2)}`,
          debug: {
            final,
            entered:
              entered / 100
          }
        }, 400);
      }
    }

    // =====================
    // UPDATE ORDER
    // =====================
    await DB.prepare(`
      UPDATE orders
      SET
        money_collected = 1,
        payment_type = ?,
        final_amount = ?,
        loyalty_discount = ?,
        promo_discount = ?,
        cash_amount = ?,
        upi_amount = ?
      WHERE id = ?
    `)
      .bind(
        payment_type,
        final,
        loyaltyDiscount,
        promoDiscount,
        cash,
        upi,
        order_id
      )
      .run();

    // =====================
    // DELIVERY COMMISSION 
    // =====================
    if (
      payment_type === "Online" &&
      order.delivery_partner_id &&
      Number(order.delivery_commission_percent || 0) > 0
    ) {

      const commission = Number(
        (
          final *
          Number(order.delivery_commission_percent || 0) /
          100
        ).toFixed(2)
      );

      await DB.prepare(`
        INSERT INTO finance_transactions (
          location_id,
          type,
          wallet,
          amount,
          note,
          created_by
        )
        VALUES (?, ?, ?, ?, ?, ?)
      `)
        .bind(
          payload.location_id,
          "delivery_expense",
          "ONLINE",
          commission,
          `Delivery Commission - ${order.delivery_partner_name}`,
          payload.user_id
        )
        .run();
     }

    // =====================
    // SUCCESS
    // =====================
    return c.json({
      success: true,
      original_amount: base,
      loyalty_discount:
        loyaltyDiscount,
      promo_discount:
        promoDiscount,
      final_amount: final,
      cash_amount: cash,
      upi_amount: upi
    });

  }
  catch (err) {

    console.error(
      "❌ COLLECT MONEY ERROR:",
      err
    );

    return c.json({
      success: false,
      error: err.message
    }, 500);
  }
});

// =====================
// GET FOR PAYMENT (FINAL - WITH LOYALTY AUTO-FILL)
// =====================
app.get("/orders/for-payment", async (c) => {

  const payload = await authenticate(c);
  if (!payload) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  try {

    // =====================
    // 🔥 FETCH ORDERS + LOYALTY
    // =====================
    const ordersRes = await c.env.DB.prepare(`
      SELECT
        o.id,
        o.kot_number,
        o.order_mode,
        o.table_no,
        o.total_amount,
        o.final_amount,
        o.gst_enabled,
        o.gst_rate,
        o.gst_amount,
        o.points_discount,
        o.loyalty_discount,
        o.promo_discount,
        o.promo_code,
        o.status,
        o.money_collected,
        o.payment_type,
        o.cash_amount,
        o.upi_amount,
        o.user_id,
        o.user_name,
        o.customer_mobile,

        -- 🔥 NEW (ONLY CHANGE)
        lc.name AS customer_name,

        -- 🔥 LOYALTY DATA
        CASE 
          WHEN lc.reward_status = 'available' THEN lc.reward_code
          ELSE NULL
        END as reward_code,

        lc.reward_status

      FROM orders o

      LEFT JOIN loyalty_customers lc
      ON lc.mobile = o.customer_mobile
      AND lc.location_id = o.location_id

      WHERE o.location_id = ?
      AND o.status NOT IN ('paid', 'wasted', 'cancelled')

      ORDER BY o.id DESC
    `)
    .bind(payload.location_id)
    .all();

    const orders = ordersRes.results || [];

    if (orders.length === 0) {
      return c.json({ orders: [] });
    }

    // =====================
    // 🔥 FETCH ITEMS
    // =====================
    const orderIds = orders.map(o => o.id);

    const itemsRes = await c.env.DB.prepare(`
      SELECT
        order_id,
        id,
        item_name,
        price,
        quantity,
        status,
        kot_number
      FROM order_items
      WHERE order_id IN (${orderIds.map(() => '?').join(',')})
    `)
    .bind(...orderIds)
    .all();

    const items = itemsRes.results || [];

    // =====================
    // 🔥 GROUP ITEMS
    // =====================
    const itemsMap = {};
    items.forEach(item => {
      if (!itemsMap[item.order_id]) {
        itemsMap[item.order_id] = [];
      }
      itemsMap[item.order_id].push(item);
    });

    // =====================
    // 🔥 BUILD FINAL RESPONSE
    // =====================
    const finalOrders = orders.map(order => {

      const orderItems = itemsMap[order.id] || [];

      // ✅ ACTIVE ITEMS ONLY
      const activeItems = orderItems.filter(
        i => !["cancelled", "wasted"].includes(i.status)
      );

      // =====================
      // 🔥 SAFE BASE TOTAL
      // =====================
      const baseAmount = activeItems.reduce(
        (sum, i) => sum + (Number(i.price || 0) * Number(i.quantity || 1)),
        0
      );

      const gstEnabled = Number(order.gst_enabled) === 1;
      const gstRate = Number(order.gst_rate || 0);

      let gstAmount = Number(order.gst_amount || 0);
      let finalAmount = Number(order.final_amount);

      if (finalAmount == null || isNaN(finalAmount)) {
        if (gstEnabled) {
          gstAmount = (baseAmount * gstRate) / 100;
          finalAmount = baseAmount + gstAmount;
        } else {
          gstAmount = 0;
          finalAmount = baseAmount;
        }
      }

      const allItemsReady =
        activeItems.length > 0 &&
        activeItems.every(i => i.status === "ready");

      const kotStatus = {};
      activeItems.forEach(i => {
        if (!kotStatus[i.kot_number]) {
          kotStatus[i.kot_number] = { total: 0, ready: 0 };
        }
        kotStatus[i.kot_number].total++;
        if (i.status === "ready") {
          kotStatus[i.kot_number].ready++;
        }
      });

      let cash = Number(order.cash_amount || 0);
      let upi = Number(order.upi_amount || 0);

      if (order.payment_type === "Cash") {
        cash = finalAmount;
        upi = 0;
      } else if (order.payment_type === "UPI") {
        cash = 0;
        upi = finalAmount;
      }

      return {
        ...order,

        reward_code: order.reward_code || null,
        reward_status: order.reward_status || null,

        total_amount: baseAmount,

        gst_amount: gstAmount,
        final_amount: finalAmount,
        gst_enabled: gstEnabled ? 1 : 0,
        gst_rate: gstRate,

        cash_amount: cash,
        upi_amount: upi,

        items: activeItems,
        all_items_ready: allItemsReady,
        kot_status: kotStatus,
        is_qr_order: !!order.customer_mobile
      };
    });

    return c.json({ orders: finalOrders });

  } catch (err) {

    console.error("FOR PAYMENT ERROR:", err);

    return c.json({
      success: false,
      error: err.message
    }, 500);
  }
});


// =====================
// PAYMENT FINALIZE (SPLIT + GST SAFE - FINAL)
// =====================
app.post("/orders/pay", async (c) => {
  try {

    const payload = await authenticate(c);
    if (!payload)
      return c.json({ error: "Unauthorized" }, 401);

    const { order_id } = await c.req.json();

    if (!order_id) {
      return c.json({ error: "order_id required" }, 400);
    }

    // =====================
    // 🔥 FETCH ORDER
    // =====================
    const order = await c.env.DB.prepare(`
      SELECT *
      FROM orders
      WHERE id = ?
      AND location_id = ?
      AND status != 'paid'
    `)
    .bind(order_id, payload.location_id)
    .first();

    if (!order)
      return c.json({ error: "Order not found" }, 404);

    // =====================
    // 🔥 ROLE PERMISSION
    // =====================
    const isQROrder = !!order.customer_mobile;

    if (
      payload.role === "waiter" &&
      !isQROrder &&
      order.user_id !== payload.user_id
    ) {
      return c.json({
        success: false,
        error: "Cannot finalize others order"
      }, 403);
    }

    // =====================
    // 🔒 VALIDATION
    // =====================
    if (!order.money_collected)
      return c.json({ error: "Money not collected yet" }, 400);

    if (!order.payment_type)
      return c.json({ error: "Payment type missing" }, 400);

    if (order.status !== "ready")
      return c.json({ error: "Order not ready yet" }, 400);

    // =====================
    // 🔥 SPLIT VALIDATION (CRITICAL)
    // =====================
    const finalAmount = Number(order.final_amount ?? order.total_amount ?? 0);
    const cash = Number(order.cash_amount || 0);
    const upi = Number(order.upi_amount || 0);

    if (order.payment_type === "Split") {
      if ((cash + upi) !== finalAmount) {
        return c.json({
          error: "Split payment mismatch at finalize"
        }, 400);
      }
    }

    if (order.payment_type === "Cash" && cash !== finalAmount) {
      return c.json({ error: "Invalid cash amount" }, 400);
    }

    if (order.payment_type === "UPI" && upi !== finalAmount) {
      return c.json({ error: "Invalid UPI amount" }, 400);
    }

    // =====================
    // 💰 FINANCIALS
    // =====================
    const totalFoodCost = Number(order.food_cost || 0);
    const saleAmount = finalAmount;

    const margin = Number((saleAmount - totalFoodCost).toFixed(2));

    const marginPerc = saleAmount > 0
      ? Number(((margin / saleAmount) * 100).toFixed(2))
      : 0;

    // =====================
    // 🧾 BILL NUMBER
    // =====================
    let brandName = payload?.brand_name;

    if (!brandName) {
      const loc = await c.env.DB.prepare(`
        SELECT brand_name FROM locations
        WHERE id = ?
      `)
      .bind(payload.location_id)
      .first();

      brandName = loc?.brand_name || "FS";
    }

    const brandCode = getBrandCode(brandName);

    const billNumber =
      `${brandCode}-${String(order.kot_number).padStart(4, "0")}`;

    // =====================
    // 💾 UPDATE ORDER
    // =====================
    await c.env.DB.prepare(`
      UPDATE orders
      SET status = 'paid',
          bill_number = ?,
          margin = ?,
          margin_percent = ?,
          paid_at = datetime('now', '+5 hours', '+30 minutes')
      WHERE id = ?
      AND location_id = ?
    `)
    .bind(
      billNumber,
      margin,
      marginPerc,
      order_id,
      payload.location_id
    )
    .run();

    // =====================
    // 💾 UPDATE ITEMS
    // =====================
    await c.env.DB.prepare(`
      UPDATE order_items
      SET status = 'paid'
      WHERE order_id = ?
      AND status NOT IN ('cancelled', 'wasted')
    `)
    .bind(order_id)
    .run();

    // =====================
    // 🔥 LOYALTY HANDLING
    // =====================
    let customerId = order.loyalty_customer_id;

    if (!customerId && order.customer_mobile) {
      const customer = await c.env.DB.prepare(`
        SELECT id FROM loyalty_customers
        WHERE mobile = ?
        AND location_id = ?
      `)
      .bind(order.customer_mobile, payload.location_id)
      .first();

      customerId = customer?.id;
    }

    if (customerId) {

      const customer = await c.env.DB.prepare(`
        SELECT reward_status, rewards_redeemed
        FROM loyalty_customers
        WHERE id = ?
      `)
      .bind(customerId)
      .first();

      const shouldReset =
        customer?.reward_status === "available" ||
        customer?.reward_status === "used";

      await c.env.DB.prepare(`
        UPDATE loyalty_customers
        SET 
          visits = CASE WHEN ? THEN 0 ELSE visits END,
          reward_status = CASE WHEN ? THEN 'none' ELSE reward_status END,
          reward_code = CASE WHEN ? THEN NULL ELSE reward_code END,
          rewards_redeemed = CASE 
            WHEN ? THEN COALESCE(rewards_redeemed, 0) + 1
            ELSE COALESCE(rewards_redeemed, 0)
          END,
          reward_claimed_at = CASE 
            WHEN ? THEN datetime('now', '+5 hours', '+30 minutes')
            ELSE reward_claimed_at
          END,
          last_visit_at = datetime('now', '+5 hours', '+30 minutes')
        WHERE id = ?
      `)
      .bind(
        shouldReset ? 1 : 0,
        shouldReset ? 1 : 0,
        shouldReset ? 1 : 0,
        shouldReset ? 1 : 0,
        shouldReset ? 1 : 0,
        customerId
      )
      .run();

      if (shouldReset) {
        await c.env.DB.prepare(`
          UPDATE loyalty_rewards
          SET status = 'redeemed',
              redeemed_at = datetime('now', '+5 hours', '+30 minutes')
          WHERE customer_id = ?
          AND status = 'active'
        `)
        .bind(customerId)
        .run();
      }
    }

    // =====================
    // ✅ RESPONSE
    // =====================
    return c.json({
      success: true,
      bill_number: billNumber,
      final_amount: saleAmount,
      gst_amount: Number(order.gst_amount || 0),
      payment_type: order.payment_type,
      cash_amount: cash,
      upi_amount: upi,
      food_cost: totalFoodCost,
      margin,
      margin_perc: marginPerc
    });

  } catch (err) {

    console.error("FINALIZE ERROR:", err);

    return c.json({
      error: err.message || "Internal Server Error"
    }, 500);
  }
});

// =====================
// CHANGE PAYMENT MODE
// =====================

app.post("/orders/change-payment-mode", async (c) => {

  try {

    const payload = await authenticate(c);

    if (!payload)
      return c.json({ error: "Unauthorized" }, 401);

    const {
      order_id,
      payment_type,
      cash_amount = 0,
      upi_amount = 0
    } = await c.req.json();

    const order = await c.env.DB.prepare(`
      SELECT *
      FROM orders
      WHERE id = ?
      AND location_id = ?
      AND status = 'paid'
    `)
    .bind(order_id, payload.location_id)
    .first();

    if (!order) {
      return c.json({
        success:false,
        error:"Paid order not found"
      },404);
    }

    const total =
      Number(order.final_amount || order.total_amount || 0);

    const cash = Number(cash_amount || 0);
    const upi = Number(upi_amount || 0);

    // =====================
    // VALIDATION
    // =====================

    if (payment_type === "Cash") {

      if (cash !== total) {
        return c.json({
          success:false,
          error:"Cash amount mismatch"
        },400);
      }
    }

    else if (payment_type === "UPI") {

      if (upi !== total) {
        return c.json({
          success:false,
          error:"UPI amount mismatch"
        },400);
      }
    }

    else if (payment_type === "Split") {

      if ((cash + upi) !== total) {
        return c.json({
          success:false,
          error:"Split amount mismatch"
        },400);
      }
    }

    else {
      return c.json({
        success:false,
        error:"Invalid payment type"
      },400);
    }

    await c.env.DB.prepare(`
      UPDATE orders
      SET payment_type = ?,
          cash_amount = ?,
          upi_amount = ?
      WHERE id = ?
      AND location_id = ?
    `)
    .bind(
      payment_type,
      cash,
      upi,
      order_id,
      payload.location_id
    )
    .run();

    return c.json({
      success:true
    });

  } catch (err) {

    console.error(
      "CHANGE PAYMENT MODE ERROR:",
      err
    );

    return c.json({
      success:false,
      error: err.message
    },500);
  }
});

// =====================
// VIEW ORDER ITEMS
// =====================

app.get("/orders/:id/items", async (c) => {

  try {

    const payload = await authenticate(c);

    if (!payload)
      return c.json({
        error: "Unauthorized"
      }, 401);

    const orderId = c.req.param("id");

    const order = await c.env.DB.prepare(`
      SELECT *
      FROM orders
      WHERE id = ?
      AND location_id = ?
    `)
    .bind(
      orderId,
      payload.location_id
    )
    .first();

    if (!order) {

      return c.json({
        success: false,
        error: "Order not found"
      }, 404);

    }

    const items = await c.env.DB.prepare(`
      SELECT
        id,
        item_name,
        quantity,
        price,
        kot_number,
        combo_group_id
      FROM order_items
      WHERE order_id = ?
      ORDER BY id
    `)
    .bind(orderId)
    .all();

    return c.json({
      success: true,
      order: {
        id: order.id,
        bill_number: order.bill_number,
        payment_type: order.payment_type,
        total_amount: order.total_amount
      },
      items: items.results || []
    });

  } catch (err) {

    console.error(
      "VIEW ORDER ITEMS ERROR:",
      err
    );

    return c.json({
      success: false,
      error: err.message
    }, 500);

  }

});

export default app;
