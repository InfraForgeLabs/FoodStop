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
  let code = brand_name
    .replace(/[^a-zA-Z]/g, "")
    .substring(0, 3)
    .toUpperCase();

  if (code.length < 3) {
    code = (code + "XXX").substring(0, 3);
  }

  return code;
}


// =====================
// CREATE ORDER (FINAL PATCH - TABLE + QUICK SAFE)
// =====================
app.post("/orders/create", async (c) => {

  const payload = await authenticate(c);

  if (!payload)
    return c.json({ error: "Unauthorized" }, 401);

  try {

    const locationCode = payload?.location_code;

    if (!locationCode) {
      return c.json({ error: "Missing location_code" }, 400);
    }

    const locationRow = await c.env.DB.prepare(`
      SELECT id, code
      FROM locations
      WHERE code = ?
      LIMIT 1
    `)
    .bind(String(locationCode))
    .first();

    if (!locationRow) {
      return c.json({ error: "Invalid location_code" }, 400);
    }

    const locationId = Number(locationRow.id);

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

    const items = Array.isArray(body?.items) ? body.items : [];

    // =====================
    // ✅ NEW FIELDS
    // =====================
    const orderMode = body?.order_mode === "TABLE" ? "TABLE" : "QUICK";

    let tableNo = null;

    if (orderMode === "TABLE") {
      tableNo = (body?.table_no || "").toString().trim().toUpperCase();

      // fallback → TAKEAWAY
      if (!tableNo) tableNo = "TAKEAWAY";
    }

    if (items.length === 0) {
      return c.json({ error: "Cart is empty" }, 400);
    }

    const total = items.reduce(
      (sum, item) =>
        sum + (Number(item.price || 0) * Number(item.quantity || 1)),
      0
    );

    // =====================
    // 🔥 KOT GENERATION (UNCHANGED)
    // =====================
    const kotUpdate = await c.env.DB.prepare(`
      UPDATE shifts
      SET kot_counter = kot_counter + 1
      WHERE id = ?
      RETURNING kot_counter
    `)
    .bind(shift.id)
    .first();

    if (!kotUpdate) {
      throw new Error("Failed to generate KOT");
    }

    const nextKot = Number(kotUpdate.kot_counter);

    // =====================
    // 🔥 INSERT ORDER (UPDATED)
    // =====================
    const result = await c.env.DB.prepare(`
      INSERT INTO orders (
        location_id,
        shift_id,
        kot_number,
        order_mode,     -- ✅ NEW
        table_no,       -- ✅ NEW
        total_amount,
        status,
        created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, 'pending',
        datetime('now', '+5 hours', '+30 minutes')
      )
    `)
    .bind(
      locationId,
      shift.id,
      nextKot,
      orderMode,
      tableNo,
      total
    )
    .run();

    const orderId = Number(result.meta.last_row_id);

    // =====================
    // 🔥 INSERT ITEMS (UNCHANGED)
    // =====================
    const queries = [];

    for (const item of items) {

      const itemName =
        (typeof item?.item_name === "string" && item.item_name.trim())
          ? item.item_name
          : (typeof item?.name === "string" ? item.name : "Item");

      const itemPrice = Number(item?.price || 0);
      const itemQty = Number(item?.quantity || 1);

      if (item?.combo_id && Array.isArray(item?.items)) {

        queries.push(
          c.env.DB.prepare(`
            INSERT INTO order_items (
              order_id,
              item_name,
              price,
              quantity,
              kot_number,
              status
            )
            VALUES (?, ?, ?, ?, ?, 'pending')
          `).bind(orderId, itemName, itemPrice, itemQty, nextKot)
        );

        for (const sub of item.items) {

          const subName =
            (typeof sub?.name === "string" ? sub.name : "Item");

          queries.push(
            c.env.DB.prepare(`
              INSERT INTO order_items (
                order_id,
                item_name,
                price,
                quantity,
                kot_number,
                status
              )
              VALUES (?, ?, 0, ?, ?, 'pending')
            `).bind(orderId, "  ↳ " + subName, itemQty, nextKot)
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
              status
            )
            VALUES (?, ?, ?, ?, ?, 'pending')
          `).bind(orderId, itemName, itemPrice, itemQty, nextKot)
        );

      }
    }

    await c.env.DB.batch(queries);

    const brandCode = getBrandCode(payload.brand_name);

    const formattedOrderNo =
      `${brandCode}-${String(nextKot).padStart(4, "0")}`;

    return c.json({
      success: true,
      order_id: orderId,
      kot_number: nextKot,
      order_no: formattedOrderNo,
      order_mode: orderMode,   // ✅ NEW
      table_no: tableNo,       // ✅ NEW
      total
    });

  } catch (err) {

    console.error("CREATE ORDER ERROR:", err);

    return c.json({
      success: false,
      error: err.message
    }, 400);
  }
});

// =====================
// ADD ITEMS (FINAL PATCH - TABLE SAFE)
// =====================
app.post("/orders/add-items", async (c) => {

  const payload = await authenticate(c);
  if (!payload)
    return c.json({ error: "Unauthorized" }, 401);

  try {

    const body = await c.req.json();
    const { order_id, items } = body;

    if (!order_id || !Array.isArray(items) || items.length === 0) {
      return c.json({ error: "Invalid request" }, 400);
    }

    const locationCode = payload?.location_code;

    const locationRow = await c.env.DB.prepare(`
      SELECT id FROM locations WHERE code = ? LIMIT 1
    `).bind(String(locationCode)).first();

    if (!locationRow) {
      return c.json({ error: "Invalid location" }, 400);
    }

    const locationId = Number(locationRow.id);

    const shift = await c.env.DB.prepare(`
      SELECT id, kot_counter
      FROM shifts
      WHERE location_id = ? AND is_open = 1
      LIMIT 1
    `).bind(locationId).first();

    if (!shift) {
      return c.json({ error: "Shift closed" }, 400);
    }

    // =====================
    // 🔥 FETCH ORDER (UPDATED)
    // =====================
    const order = await c.env.DB.prepare(`
      SELECT id, money_collected, status, order_mode, table_no
      FROM orders
      WHERE id = ? AND location_id = ?
    `).bind(order_id, locationId).first();

    if (!order) {
      return c.json({ error: "Order not found" }, 404);
    }

    if (order.money_collected == 1) {
      return c.json({ error: "Payment already collected" }, 400);
    }

    if (order.status === "wasted") {
      return c.json({ error: "Cannot modify wasted order" }, 400);
    }

    // =====================
    // 💰 TOTAL CALCULATION
    // =====================
    const addTotal = items.reduce(
      (sum, item) =>
        sum + (Number(item.price || 0) * Number(item.quantity || 1)),
      0
    );

    // =====================
    // 🔥 NEW KOT (UNCHANGED)
    // =====================
    const kotUpdate = await c.env.DB.prepare(`
      UPDATE shifts
      SET kot_counter = kot_counter + 1
      WHERE id = ?
      RETURNING kot_counter
    `).bind(shift.id).first();

    const newKot = Number(kotUpdate.kot_counter);

    const queries = [];

    for (const item of items) {

      const itemName =
        (typeof item?.item_name === "string" && item.item_name.trim())
          ? item.item_name
          : "Item";

      const itemPrice = Number(item?.price || 0);
      const itemQty = Number(item?.quantity || 1);

      const status = "confirmed"; // POS direct ready

      if (item?.combo_id && Array.isArray(item?.items)) {

        queries.push(
          c.env.DB.prepare(`
            INSERT INTO order_items (
              order_id, item_name, price, quantity, kot_number, status
            )
            VALUES (?, ?, ?, ?, ?, ?)
          `).bind(order_id, itemName, itemPrice, itemQty, newKot, status)
        );

        for (const sub of item.items) {

          const subName =
            (typeof sub?.name === "string" ? sub.name : "Item");

          queries.push(
            c.env.DB.prepare(`
              INSERT INTO order_items (
                order_id, item_name, price, quantity, kot_number, status
              )
              VALUES (?, ?, 0, ?, ?, ?)
            `).bind(order_id, "  ↳ " + subName, itemQty, newKot, status)
          );
        }

      } else {

        queries.push(
          c.env.DB.prepare(`
            INSERT INTO order_items (
              order_id, item_name, price, quantity, kot_number, status
            )
            VALUES (?, ?, ?, ?, ?, ?)
          `).bind(order_id, itemName, itemPrice, itemQty, newKot, status)
        );

      }
    }

    await c.env.DB.batch(queries);

    // =====================
    // 🔥 UPDATE TOTAL
    // =====================
    await c.env.DB.prepare(`
      UPDATE orders
      SET total_amount = total_amount + ?
      WHERE id = ?
    `).bind(addTotal, order_id).run();

    return c.json({
      success: true,
      kot_number: newKot,
      added_amount: addTotal,

      // ✅ OPTIONAL (for frontend clarity)
      order_mode: order.order_mode,
      table_no: order.table_no
    });

  } catch (err) {

    console.error("ADD-ON KOT ERROR:", err);

    return c.json({
      success: false,
      error: err.message
    }, 400);
  }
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
// GET TODAY ORDERS (FINAL - TABLE FIXED)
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
  // FETCH ORDERS + ITEMS (FIXED)
  // =====================
  const rows = await c.env.DB.prepare(`
    SELECT 
      o.id,
      o.location_id,
      o.shift_id,
      o.kot_number as order_kot_number,

      o.order_mode,     -- ✅ FIX ADDED
      o.table_no,       -- ✅ FIX ADDED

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

        order_mode: row.order_mode,   // ✅ FIX ADDED
        table_no: row.table_no,       // ✅ FIX ADDED

        total_amount: row.total_amount,
        status: row.order_status,
        created_at: row.created_at,
        food_cost: row.food_cost,
        customer_mobile: row.customer_mobile,
        items: []
      };

    }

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
  // RETURN RESPONSE
  // =====================
  return c.json({
    orders: Object.values(groupedOrders)
  });

});

// =====================
// KOT MARK READY (WITH INVENTORY)
// =====================
app.post("/orders/mark-kot-ready", async (c) => {

  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const { order_id, kot_number } = await c.req.json();

  console.log("\n====================");
  console.log("🔥 MARK KOT READY + INVENTORY");
  console.log("Order:", order_id, "KOT:", kot_number);
  console.log("====================\n");

  // =====================
  // VALIDATE ORDER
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
  // GET KOT ITEMS (ONLY THIS KOT)
  // =====================
  const items = await c.env.DB.prepare(`
    SELECT *
    FROM order_items
    WHERE order_id = ?
    AND kot_number = ?
  `)
  .bind(order_id, Number(kot_number))
  .all();

  if (!items.results.length) {
    return c.json({ error: "No items found for this KOT" }, 404);
  }

  // =====================
  // PREVENT DOUBLE PROCESS
  // =====================
  const alreadyReady = items.results.every(i => i.status === "ready");

  if (alreadyReady) {
    console.log("⚠️ KOT already processed");
    return c.json({ success: true });
  }

  let kotFoodCost = 0;

  // =====================
  // PROCESS ONLY THIS KOT
  // =====================
  for (const item of items.results) {

    let cleanName = String(item.item_name || "").trim();

    // skip combo sub items
    if (
      cleanName.startsWith("↳") ||
      cleanName.startsWith("  ↳")
    ) continue;

    cleanName = cleanName.replace(/^↳\s*/, "").trim();

    const menuItem = await c.env.DB.prepare(`
      SELECT id, recipe_id, combo_items
      FROM menu_items
      WHERE item_name = ?
      AND location_id = ?
    `)
    .bind(cleanName, payload.location_id)
    .first();

    if (!menuItem) continue;

    // =====================
    // COMBO
    // =====================
    if (menuItem.combo_items) {

      let comboIds = [];

      try {
        comboIds = JSON.parse(menuItem.combo_items);
      } catch {
        continue;
      }

      const placeholders = comboIds.map(() => "?").join(",");

      const comboItems = await c.env.DB.prepare(`
        SELECT id, item_name, recipe_id
        FROM menu_items
        WHERE id IN (${placeholders})
        AND location_id = ?
      `)
      .bind(...comboIds, payload.location_id)
      .all();

      for (const comboItem of comboItems.results) {

        if (!comboItem.recipe_id) continue;

        const cost = await processRecipe(
          c,
          comboItem.recipe_id,
          payload.location_id,
          Number(item.quantity || 1),
          "SALE",
          order_id
        );

        kotFoodCost += Number(cost || 0);
      }

    }

    // =====================
    // NORMAL ITEM
    // =====================
    else if (menuItem.recipe_id) {

      const cost = await processRecipe(
        c,
        menuItem.recipe_id,
        payload.location_id,
        Number(item.quantity || 1),
        "SALE",
        order_id
      );

      kotFoodCost += Number(cost || 0);
    }

  }

  kotFoodCost = Number(kotFoodCost.toFixed(2));

  console.log("💰 KOT FOOD COST:", kotFoodCost);

  // =====================
  // MARK ITEMS READY
  // =====================
  await c.env.DB.prepare(`
    UPDATE order_items
    SET status = 'ready'
    WHERE order_id = ?
    AND kot_number = ?
  `)
  .bind(order_id, Number(kot_number))
  .run();

  // =====================
  // ADD COST TO ORDER (ACCUMULATE)
  // =====================
  await c.env.DB.prepare(`
    UPDATE orders
    SET food_cost = COALESCE(food_cost, 0) + ?
    WHERE id = ?
    AND location_id = ?
  `)
  .bind(kotFoodCost, order_id, payload.location_id)
  .run();

  // =====================
  // CHECK FINAL STATUS
  // =====================
  const pending = await c.env.DB.prepare(`
    SELECT COUNT(*) as count
    FROM order_items
    WHERE order_id = ?
    AND status != 'ready'
  `)
  .bind(order_id)
  .first();

  if (pending.count === 0) {

    await c.env.DB.prepare(`
      UPDATE orders
      SET status = 'ready'
      WHERE id = ?
      AND location_id = ?
    `)
    .bind(order_id, payload.location_id)
    .run();

    console.log("🎉 ORDER FULLY READY");
  }

  return c.json({
    success: true,
    kot_food_cost: kotFoodCost,
    order_status: pending.count === 0 ? "ready" : "pending"
  });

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
// PREVIEW DISCOUNT (FINAL - ITEM BASED + DEBUG)
// =====================
app.post("/orders/preview-discount", async (c) => {

  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const { order_id, loyalty_code, promo_code } = await c.req.json();

  console.log("🚀 PREVIEW START:", { order_id, loyalty_code, promo_code });

  const order = await c.env.DB.prepare(`
    SELECT total_amount, final_amount, points_discount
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

  const original = order.total_amount;
  const base = order.final_amount ?? original;
  const points = order.points_discount || 0;

  let loyaltyDiscount = 0;
  let promoDiscount = 0;

  console.log("📊 ORDER:", { original, base, points });

  const config = await c.env.DB.prepare(`
    SELECT *
    FROM loyalty_configs
    WHERE location_id = ?
  `)
    .bind(payload.location_id)
    .first();

  console.log("⚙️ CONFIG:", config);

  // =====================
  // 🎁 LOYALTY (ITEM BASED)
  // =====================
  if (loyalty_code && config?.type === "visit_based") {

    console.log("🎁 LOYALTY CHECK START");

    const customer = await c.env.DB.prepare(`
      SELECT id, reward_status
      FROM loyalty_customers
      WHERE reward_code = ?
      AND reward_status = 'available'
    `)
      .bind(loyalty_code)
      .first();

    if (!customer) {
      console.log("❌ INVALID LOYALTY CODE");
      return c.json({ error: "Invalid loyalty code" });
    }

    console.log("👤 CUSTOMER VALID");

    const rewardItem = config.reward_item_name?.trim();

    console.log("🎯 REWARD ITEM FROM DB:", rewardItem);

    if (!rewardItem) {
      console.log("❌ reward_item_name missing in config");
      return c.json({ error: "Reward config missing" });
    }

    const items = await c.env.DB.prepare(`
      SELECT item_name, price, quantity
      FROM order_items
      WHERE order_id = ?
    `)
      .bind(order_id)
      .all();

    const orderItems = items.results || [];

    console.log("🧾 ORDER ITEMS:", orderItems);

    let matched = false;

    for (const item of orderItems) {

      const dbName = item.item_name?.trim().toLowerCase();
      const rewardName = rewardItem.toLowerCase();

      console.log("🔍 MATCH CHECK:", {
        dbName,
        rewardName,
        quantity: item.quantity
      });

      if (dbName === rewardName && item.quantity > 0) {

        loyaltyDiscount = Number(item.price);
        matched = true;

        console.log("✅ LOYALTY APPLIED:", {
          item: item.item_name,
          discount: loyaltyDiscount
        });

        break;
      }
    }

    if (!matched) {
      console.log("⚠️ REWARD ITEM NOT FOUND IN ORDER");
    }
  }

  // =====================
  // 🏷️ PROMO
  // =====================
  if (promo_code) {

    console.log("🏷️ PROMO CHECK:", promo_code);

    const promo = await c.env.DB.prepare(`
      SELECT *
      FROM promotions
      WHERE code = ?
      AND is_active = 1
      AND (location_id = ? OR location_id IS NULL)
    `)
      .bind(promo_code, payload.location_id)
      .first();

    if (!promo) {
      console.log("❌ INVALID PROMO");
      return c.json({ error: "Invalid promo code" });
    }

    // 🔥 FLAT
    if (promo.discount_type === "flat") {
      promoDiscount = Number(promo.discount_value || 0);
    }

    // 🔥 PERCENT
    if (promo.discount_type === "percent") {
      promoDiscount = Math.round(
        base * Number(promo.discount_value || 0) / 100
      );
    }

    // 🔥 B2G1 (FIXED)
    if (promo.discount_type === "b2g1") {

      console.log("🎯 B2G1 START");

      const items = await c.env.DB.prepare(`
        SELECT item_name, price, quantity
        FROM order_items
        WHERE order_id = ?
      `)
        .bind(order_id)
        .all();

      const orderItems = items.results || [];

      // 🔥 EXPAND ITEMS INTO INDIVIDUAL UNITS
      let expanded = [];

      for (const item of orderItems) {

        const qty = Number(item.quantity || 0);
        const price = Number(item.price || 0);

        console.log("🧪 ITEM:", {
          name: item.item_name,
          qty,
          price
        });

        for (let i = 0; i < qty; i++) {
          expanded.push(price);
        }
      }

      console.log("📦 EXPANDED ITEMS:", expanded);

      if (expanded.length < 3) {
        promoDiscount = 0;
      } else {

        // ✅ Sort cheapest first
        expanded.sort((a, b) => a - b);

        const freeItems = Math.floor(expanded.length / 3);

        let discount = 0;

        for (let i = 0; i < freeItems; i++) {
          discount += expanded[i];
        }

        console.log("🎁 B2G1 FINAL:", {
          freeItems,
          discount
        });

        promoDiscount = discount;
      }
    }

    console.log("🏷️ PROMO APPLIED:", promoDiscount);
  }

  // =====================
  // 💰 FINAL
  // =====================
  const final = Math.max(
    base - loyaltyDiscount - promoDiscount,
    0
  );

  console.log("💰 FINAL CALCULATION:", {
    base,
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
      loyaltyDiscount > 0 ? config.reward_item_name : null
  });
});


// =====================
// COLLECT PAYMENT (FINAL FIXED)
// =====================
app.post("/orders/collect-money", async (c) => {

  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const { order_id, payment_type, loyalty_code, promo_code } = await c.req.json();

  console.log("🚀 COLLECT PAYMENT START:", {
    order_id,
    payment_type,
    loyalty_code,
    promo_code
  });

  const DB = c.env.DB;

  const order = await DB.prepare(`
    SELECT *
    FROM orders
    WHERE id = ?
    AND location_id = ?
  `)
    .bind(order_id, payload.location_id)
    .first();

  if (!order) {
    return c.json({ error: "Order not found" });
  }

  const base = order.final_amount ?? order.total_amount;
  const points = order.points_discount || 0;

  let loyaltyDiscount = 0;
  let promoDiscount = 0;

  let loyaltyApplied = false;
  let customerId = null;

  // =====================
  // 🎁 LOYALTY
  // =====================
  if (loyalty_code) {

    const config = await DB.prepare(`
      SELECT reward_item_name
      FROM loyalty_configs
      WHERE location_id = ?
    `)
      .bind(payload.location_id)
      .first();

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

    customerId = customer.id;

    const rewardItem = config?.reward_item_name?.trim();

    if (!rewardItem) {
      return c.json({ error: "Reward config missing" });
    }

    const items = await DB.prepare(`
      SELECT item_name, price, quantity
      FROM order_items
      WHERE order_id = ?
    `)
      .bind(order_id)
      .all();

    const orderItems = items.results || [];

    for (const item of orderItems) {

      const dbName = item.item_name?.trim().toLowerCase();
      const rewardName = rewardItem.toLowerCase();

      if (dbName === rewardName && item.quantity > 0) {

        loyaltyDiscount = Number(item.price);
        loyaltyApplied = true;
        break;
      }
    }

    // ❌ ITEM NOT IN CART → STOP HERE
    if (!loyaltyApplied) {
      return c.json({
        error: `Add ${rewardItem} to apply reward`
      });
    }

    // ✅ MARK USED
    await DB.prepare(`
      UPDATE loyalty_customers
      SET reward_status = 'used',
          reward_code = NULL
      WHERE id = ?
    `)
      .bind(customerId)
      .run();

    await DB.prepare(`
      UPDATE loyalty_rewards
      SET status = 'redeemed',
          redeemed_at = datetime('now','+5 hours','+30 minutes')
      WHERE reward_code = ?
    `)
      .bind(loyalty_code)
      .run();
  }

  // =====================
  // 🏷️ PROMO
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

    if (promo) {

      if (promo.discount_type === "flat") {
        promoDiscount = Number(promo.discount_value || 0);
      }

      if (promo.discount_type === "percent") {
        promoDiscount = Math.round(
          base * Number(promo.discount_value || 0) / 100
        );
      }

      if (promo.discount_type === "b2g1") {

        const items = await DB.prepare(`
          SELECT item_name, price, quantity
          FROM order_items
          WHERE order_id = ?
        `)
          .bind(order_id)
          .all();

        const orderItems = items.results || [];

        let expanded = [];

        for (const item of orderItems) {
          for (let i = 0; i < Number(item.quantity || 0); i++) {
            expanded.push(Number(item.price || 0));
          }
        }

        expanded.sort((a, b) => a - b);

        const freeItems = Math.floor(expanded.length / 3);

        for (let i = 0; i < freeItems; i++) {
          promoDiscount += expanded[i];
        }
      }
    }
  }

  // =====================
  // 💰 FINAL
  // =====================
  const final = Math.max(
    base - loyaltyDiscount - promoDiscount,
    0
  );

  // =====================
  // 💾 UPDATE ORDER (FIXED)
  // =====================
  await DB.prepare(`
    UPDATE orders
    SET money_collected = 1,
        payment_type = ?,
        final_amount = ?,
        loyalty_discount = ?,   -- ✅ FIXED
        promo_discount = ?,
        promo_code = ?
    WHERE id = ?
  `)
    .bind(
      payment_type,
      final,
      loyaltyDiscount,   // ✅ CORRECT ORDER
      promoDiscount,
      promo_code || null,
      order_id
    )
    .run();

  return c.json({
    success: true,
    original_amount: base + points,
    points_discount: points,
    loyalty_discount: loyaltyDiscount,
    promo_discount: promoDiscount,
    final_amount: final,
    loyalty_applied_item: loyaltyApplied ? "applied" : null
  });
});

// =====================
// GET FOR PAYMENT (FINAL - TABLE FIXED)
// =====================
app.get("/orders/for-payment", async (c) => {

  const payload = await authenticate(c);
  if (!payload) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  try {

    // =====================
    // 1. GET ORDERS (FIXED)
    // =====================
    const ordersRes = await c.env.DB.prepare(`
      SELECT
        id,
        kot_number,
        order_mode,      -- ✅ FIX ADDED
        table_no,        -- ✅ FIX ADDED
        total_amount,
        final_amount,
        points_discount,
        loyalty_discount,
        promo_discount,
        promo_code,
        status,
        money_collected,
        payment_type
      FROM orders
      WHERE location_id = ?
      AND status NOT IN ('paid', 'wasted', 'cancelled')
      ORDER BY id DESC
    `)
    .bind(payload.location_id)
    .all();

    const orders = ordersRes.results || [];

    if (orders.length === 0) {
      return c.json({ orders: [] });
    }

    // =====================
    // 2. GET ALL ITEMS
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
    // 3. GROUP ITEMS
    // =====================
    const itemsMap = {};

    items.forEach(item => {
      if (!itemsMap[item.order_id]) {
        itemsMap[item.order_id] = [];
      }
      itemsMap[item.order_id].push(item);
    });

    // =====================
    // 4. FINAL RESPONSE
    // =====================
    const finalOrders = orders.map(order => {

      const orderItems = itemsMap[order.id] || [];

      // ✅ ALL ITEMS READY
      const allItemsReady =
        orderItems.length > 0 &&
        orderItems.every(i => i.status === "ready");

      // ✅ KOT STATUS BREAKDOWN
      const kotStatus = {};
      orderItems.forEach(i => {
        if (!kotStatus[i.kot_number]) {
          kotStatus[i.kot_number] = {
            total: 0,
            ready: 0
          };
        }
        kotStatus[i.kot_number].total++;
        if (i.status === "ready") {
          kotStatus[i.kot_number].ready++;
        }
      });

      return {
        ...order,
        items: orderItems,
        all_items_ready: allItemsReady,
        kot_status: kotStatus
      };
    });

    return c.json({ orders: finalOrders });

  } catch (err) {

    console.error("FOR-PAYMENT ERROR:", err);

    return c.json({
      error: "Internal Server Error",
      details: err.message
    }, 500);
  }
});

// =====================
// PAYMENT FINALIZE (FINAL - FIXED + DEBUG)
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

    console.log("🚀 PAY START:", { order_id, location: payload.location_id });

    // =====================
    // FETCH ORDER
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

    console.log("📦 ORDER:", order);

    if (!order)
      return c.json({ error: "Order not found" }, 404);

    if (!order.money_collected)
      return c.json({ error: "Money not collected yet" }, 400);

    if (order.status !== "ready")
      return c.json({ error: "Order not ready yet" }, 400);

    // =====================
    // CALCULATIONS
    // =====================
    const totalFoodCost = Number(order.food_cost || 0);
    const saleAmount = Number(order.final_amount ?? order.total_amount ?? 0);

    const margin = Number((saleAmount - totalFoodCost).toFixed(2));
    const marginPerc = saleAmount > 0
      ? Number(((margin / saleAmount) * 100).toFixed(2))
      : 0;

    console.log("💰 CALC:", { saleAmount, totalFoodCost, margin, marginPerc });

    // =====================
    // BILL NUMBER
    // =====================
    const brandCode = getBrandCode(payload.brand_name);

    const billNumber =
      `${brandCode}-${String(order.kot_number).padStart(4, "0")}`;

    console.log("🧾 BILL:", billNumber);

    // =====================
    // UPDATE ORDER → PAID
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

    console.log("✅ ORDER MARKED PAID");

    // =====================
    // UPDATE ORDER ITEMS → PAID
    // =====================
    await c.env.DB.prepare(`
      UPDATE order_items
      SET status = 'paid'
      WHERE order_id = ?
    `)
    .bind(order_id)
    .run();

    console.log("✅ ORDER ITEMS UPDATED");

    // =====================
    // 🔥 LOYALTY RESET + TRACKING
    // =====================
    let customerId = order.loyalty_customer_id;

    console.log("🧪 INITIAL CUSTOMER ID:", customerId);

    // 🔄 fallback using mobile
    if (!customerId && order.customer_mobile) {
      console.log("🔍 FALLBACK USING MOBILE:", order.mobile);

      const customer = await c.env.DB.prepare(`
        SELECT id FROM loyalty_customers
        WHERE mobile = ?
        AND location_id = ?
      `)
      .bind(order.customer_mobile, payload.location_id)
      .first();

      customerId = customer?.id;

      console.log("🔄 FALLBACK RESULT CUSTOMER ID:", customerId);
    }

    // =====================
    // APPLY LOYALTY UPDATE
    // =====================
    if (customerId) {

      const customer = await c.env.DB.prepare(`
        SELECT reward_status, rewards_redeemed
        FROM loyalty_customers
        WHERE id = ?
      `)
      .bind(customerId)
      .first();

      console.log("👤 CUSTOMER BEFORE UPDATE:", customer);

      // 🔥 FIX: allow increment if reward was used OR available
      const shouldIncrement =
        customer?.reward_status === "available" ||
        customer?.reward_status === "used";

      console.log("⚙️ SHOULD INCREMENT:", shouldIncrement);

      const updateResult = await c.env.DB.prepare(`
        UPDATE loyalty_customers
        SET visits = 0,
            reward_status = 'none',
            reward_code = NULL,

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
        shouldIncrement ? 1 : 0,
        shouldIncrement ? 1 : 0,
        customerId
      )
      .run();

      console.log("✅ CUSTOMER UPDATED:", updateResult);

      // =====================
      // UPDATE REWARD HISTORY
      // =====================
      const rewardUpdate = await c.env.DB.prepare(`
        UPDATE loyalty_rewards
        SET status = 'redeemed',
            redeemed_at = datetime('now', '+5 hours', '+30 minutes')
        WHERE customer_id = ?
        AND status = 'active'
      `)
      .bind(customerId)
      .run();

      console.log("🧾 REWARD HISTORY UPDATED:", rewardUpdate);

    } else {
      console.log("⚠️ NO CUSTOMER FOUND → SKIPPING LOYALTY UPDATE");
    }

    // =====================
    // RESPONSE
    // =====================
    return c.json({
      success: true,
      bill_number: billNumber,
      final_amount: saleAmount,
      food_cost: totalFoodCost,
      margin,
      margin_perc: marginPerc
    });

  } catch (err) {

    console.error("💥 FINALIZE ERROR:", err);

    return c.json({
      error: err.message || "Internal Server Error"
    }, 500);
  }
});

export default app;
