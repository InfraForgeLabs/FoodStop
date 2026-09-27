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
// CREATE ORDER
// FINAL
// + USER SUPPORT
// + DELIVERY PARTNER
// + COMBO SUPPORT
// + ADD-ON SUPPORT
// + KDS ADD-ON LINES
// + DATABASE PRICING
// + DATABASE FOOD COST
// + ONLINE PRICE SUPPORT
// + GST
// + GLOBAL KOT
// =====================

app.post("/orders/create", async (c) => {

  const payload =
    await authenticate(c);

  if (!payload) {

    return c.json(
      {
        error: "Unauthorized"
      },
      401
    );

  }

  try {

    // =====================================================
    // LOCATION
    // =====================================================

    let locationId =
      payload?.location_id;


    if (
      !locationId &&
      payload?.location_code
    ) {

      const locationRow =
        await c.env.DB.prepare(`
          SELECT
            id
          FROM locations
          WHERE code = ?
          LIMIT 1
        `)
        .bind(
          String(
            payload.location_code
          )
        )
        .first();


      locationId =
        locationRow?.id;

    }


    if (!locationId) {

      return c.json(
        {
          success: false,
          error: "Invalid location"
        },
        400
      );

    }


    locationId =
      Number(locationId);

    const inventoryLocationId =
      payload?.inventory_location_id ||
      locationId;

    // =====================================================
    // OPEN SHIFT
    // =====================================================

    const shift =
      await c.env.DB.prepare(`
        SELECT
          id
        FROM shifts
        WHERE location_id = ?
        AND is_open = 1
        LIMIT 1
      `)
      .bind(
        locationId
      )
      .first();


    if (!shift) {

      return c.json(
        {
          success: false,
          error: "Shift is closed"
        },
        400
      );

    }


    const shiftId =
      Number(shift.id);


    // =====================================================
    // REQUEST BODY
    // =====================================================

    const body =
      await c.req.json();


    const tableNo =
      body?.table_no ||
      null;


    const customerMobile =
      String(
        body?.customer_mobile || ""
      ).replace(/\D/g, "");

    const deliveryPartnerId =
      body?.delivery_partner_id ||
      null;


    const items =
      Array.isArray(body?.items)
        ? body.items
        : [];


    // =====================================================
    // ORDER TYPE
    // =====================================================

    const isDelivery =
      tableNo === "DELIVERY";


    // =====================================================
    // DELIVERY PARTNER
    // =====================================================

    let deliveryPartnerName =
      null;


    let deliveryCommission =
      0;


    if (
      isDelivery &&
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

        return c.json(
          {
            error:
              "Invalid delivery partner"
          },
          400
        );

      }


      deliveryPartnerName =
        partner.name;


      deliveryCommission =
        Number(
          partner.commission_percent ||
          0
        );

    }


    // =====================================================
    // CART VALIDATION
    // =====================================================

    if (
      items.length === 0
    ) {

      return c.json(
        {
          error: "Cart is empty"
        },
        400
      );

    }


    // =====================================================
    // USER
    // =====================================================

    const userId =
      payload?.user_id ||
      payload?.id ||
      null;


    const userName =
      payload?.user_name ||
      payload?.name ||
      payload?.username ||
      "Staff";


    // =====================================================
    // GST CONFIG
    // =====================================================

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
      .bind(
        locationId
      )
      .first();


    const gstEnabled =
      tax?.gst_enabled ? 1 : 0;


    const gstRate =
      Number(
        tax?.gst_rate || 0
      );


    const gstType =
      tax?.gst_type ||
      "exclusive";


    // =====================================================
    // NEXT GLOBAL KOT
    // =====================================================

    const kotUpdate =
      await c.env.DB.prepare(`
        UPDATE shifts
        SET
          kot_counter =
            kot_counter + 1
        WHERE id = ?
        RETURNING kot_counter
      `)
      .bind(
        shiftId
      )
      .first();


    const nextKot =
      Number(
        kotUpdate?.kot_counter || 0
      );


    if (!nextKot) {

      return c.json(
        {
          error:
            "Failed to generate KOT number"
        },
        500
      );

    }


    // =====================================================
    // CREATE EMPTY ORDER FIRST
    //
    // We intentionally use 0 here.
    //
    // Final subtotal is calculated AFTER inserting
    // the actual main items + add-ons.
    // =====================================================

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

          customer_mobile,

          status,
          created_at,

          user_id,
          user_name,

          table_no,
          order_source,

          delivery_partner_id,
          delivery_partner_name,
          delivery_commission_percent

        )
        VALUES (

          ?, ?, ?,

          0, 0,

          ?, ?, 0,

          ?,

          'pending',

          datetime(
            'now',
            '+5 hours',
            '+30 minutes'
          ),

          ?, ?,

          ?,
          'POS',

          ?, ?, ?

        )
      `)
      .bind(

        locationId,
        shiftId,
        nextKot,

        gstEnabled,
        gstRate,

        customerMobile || null,

        userId,
        userName,

        tableNo,

        deliveryPartnerId,
        deliveryPartnerName,
        deliveryCommission

      )
      .run();


    const orderId =
      Number(
        result.meta.last_row_id
      );


    if (!orderId) {

      return c.json(
        {
          error:
            "Failed to create order"
        },
        500
      );

    }


    // =====================================================
    // ORDER ITEM QUERIES
    // =====================================================

    const queries = [];


    // =====================================================
    // PROCESS EACH CART ITEM
    // =====================================================

    for (
      const item
      of items
    ) {

      const itemName =
        String(
          item?.item_name ||
          item?.name ||
          "Item"
        ).trim();


      const itemQty =
        Number(
          item?.quantity || 1
        );


      if (
        !itemName ||
        itemQty <= 0
      ) {

        continue;

      }


      // ===================================================
      // NORMALIZE ADD-ONS
      // ===================================================

      const addons =
        Array.isArray(
          item?.addons
        )
          ? item.addons
          : [];


      // ===================================================
      // FIND REAL MAIN MENU ITEM
      //
      // NEVER TRUST FRONTEND PRICE
      // ===================================================

      const menuItem =
        await c.env.DB.prepare(`
          SELECT
            id,
            item_name,
            price,
            online_price,
            recipe_id,
            combo_items,
            section,
            is_active
          FROM menu_items
          WHERE item_name = ?
          AND location_id = ?
          AND is_active = 1
          LIMIT 1
        `)
        .bind(
          itemName,
          locationId
        )
        .first();


      if (!menuItem) {

        console.warn(
          "⚠️ MENU ITEM NOT FOUND:",
          itemName
        );

        continue;

      }


      // ===================================================
      // REAL SELLING PRICE
      //
      // WALK-IN:
      //     price
      //
      // DELIVERY:
      //     online_price
      //     fallback to price
      // ===================================================

      const itemPrice =
        isDelivery
          ? Number(
              menuItem.online_price ??
              menuItem.price ??
              0
            )
          : Number(
              menuItem.price ||
              0
            );


      // ===================================================
      // IS COMBO
      // ===================================================

      const isCombo =
        Boolean(
          item?.isCombo
        ) &&
        Array.isArray(
          item?.items
        ) &&
        item.items.length > 0;


      // ===================================================
      // MAIN ITEM FOOD COST
      //
      // For combos, parent cost is calculated from
      // the combo children below.
      // ===================================================

      let mainFoodCost = 0;


      if (
        !isCombo &&
        menuItem.recipe_id
      ) {

        const recipe =
          await c.env.DB.prepare(`
            SELECT
              calculated_cost_per_unit
            FROM production_recipes
            WHERE id = ?
            AND location_id = ?
            LIMIT 1
          `)
          .bind(
            menuItem.recipe_id,
            locationId
          )
          .first();


        mainFoodCost =
          Number(
            recipe?.calculated_cost_per_unit ||
            0
          );

      }


      // =====================================================
      // COMBO
      // =====================================================

      if (isCombo) {

        const comboGroupId =
          `cmb_${Date.now()}_${Math.random()
            .toString(36)
            .slice(2, 8)}`;


        // =================================================
        // COMBO PARENT
        // =================================================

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
              addon_group_id,

              food_cost

            )
            VALUES (

              ?, ?, ?, ?,

              ?, 'pending',

              ?, ?,

              ?

            )
          `)
          .bind(

            orderId,

            itemName,

            itemPrice,
            itemQty,

            nextKot,

            comboGroupId,
            null,

            0

          )

        );


        // =================================================
        // COMBO CHILDREN
        // =================================================

        let comboFoodCost =
          0;


        for (
          const sub
          of item.items
        ) {

          const subName =
            String(
              sub?.name ||
              sub?.item_name ||
              ""
            ).trim();


          const subQty =
            Number(
              sub?.quantity ||
              itemQty ||
              1
            );


          if (!subName) {
            continue;
          }


          // ===============================================
          // FIND CHILD MENU ITEM
          // ===============================================

          let subMenuItem =
            null;


          if (sub?.id) {

            subMenuItem =
              await c.env.DB.prepare(`
                SELECT
                  id,
                  item_name,
                  recipe_id
                FROM menu_items
                WHERE id = ?
                AND location_id = ?
                AND is_active = 1
                LIMIT 1
              `)
              .bind(
                Number(sub.id),
                locationId
              )
              .first();

          }


          if (!subMenuItem) {

            subMenuItem =
              await c.env.DB.prepare(`
                SELECT
                  id,
                  item_name,
                  recipe_id
                FROM menu_items
                WHERE item_name = ?
                AND location_id = ?
                AND is_active = 1
                LIMIT 1
              `)
              .bind(
                subName,
                locationId
              )
              .first();

          }


          // ===============================================
          // CHILD FOOD COST
          // ===============================================

          let childFoodCost =
            0;


          if (
            subMenuItem?.recipe_id
          ) {

            const subRecipe =
              await c.env.DB.prepare(`
                SELECT
                  calculated_cost_per_unit
                FROM production_recipes
                WHERE id = ?
                AND location_id = ?
                LIMIT 1
              `)
              .bind(
                subMenuItem.recipe_id,
                locationId
              )
              .first();


            childFoodCost =
              Number(
                subRecipe?.calculated_cost_per_unit ||
                0
              );

          }


          comboFoodCost +=
            childFoodCost *
            subQty;


          // ===============================================
          // COMBO CHILD LINE
          // ===============================================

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
                addon_group_id,

                food_cost

              )
              VALUES (

                ?, ?, 0, ?,

                ?, 'pending',

                ?, ?,

                ?

              )
            `)
            .bind(

              orderId,

              "↳ " + subName,

              subQty,

              nextKot,

              comboGroupId,
              null,

              childFoodCost *
              subQty

            )

          );

        }


        // =================================================
        // SAVE COMBO PARENT FOOD COST
        // =================================================

        queries.push(

          c.env.DB.prepare(`
            UPDATE order_items
            SET food_cost = ?
            WHERE order_id = ?
            AND combo_group_id = ?
            AND item_name = ?
            AND price > 0
          `)
          .bind(

            comboFoodCost,

            orderId,

            comboGroupId,

            itemName

          )

        );


        // =================================================
        // COMBO ADD-ONS
        // =================================================

        if (
          addons.length > 0
        ) {

          const addonGroupId =
            `add_${Date.now()}_${Math.random()
              .toString(36)
              .slice(2, 8)}`;


          for (
            const addon
            of addons
          ) {

            const addonName =
              String(
                addon?.item_name ||
                addon?.name ||
                "Add-on"
              ).trim();


            const addonId =
              Number(
                addon?.id || 0
              );


            // =============================================
            // FIND ADD-ON
            // =============================================

            let addonMenuItem =
              null;


            if (addonId) {

              addonMenuItem =
                await c.env.DB.prepare(`
                  SELECT
                    id,
                    item_name,
                    price,
                    online_price,
                    recipe_id
                  FROM menu_items
                  WHERE id = ?
                  AND location_id = ?
                  AND section = 'Add-ons'
                  AND is_active = 1
                  LIMIT 1
                `)
                .bind(
                  addonId,
                  locationId
                )
                .first();

            }


            if (!addonMenuItem) {

              addonMenuItem =
                await c.env.DB.prepare(`
                  SELECT
                    id,
                    item_name,
                    price,
                    online_price,
                    recipe_id
                  FROM menu_items
                  WHERE item_name = ?
                  AND location_id = ?
                  AND section = 'Add-ons'
                  AND is_active = 1
                  LIMIT 1
                `)
                .bind(
                  addonName,
                  locationId
                )
                .first();

            }


            if (!addonMenuItem) {

              console.warn(
                "⚠️ ADD-ON MENU ITEM NOT FOUND:",
                addonName,
                addonId
              );

              continue;

            }


            // =============================================
            // REAL ADD-ON PRICE
            // =============================================

            const addonPrice =
              isDelivery
                ? Number(
                    addonMenuItem.online_price ??
                    addonMenuItem.price ??
                    0
                  )
                : Number(
                    addonMenuItem.price ||
                    0
                  );


            // =============================================
            // ADD-ON FOOD COST
            // =============================================

            let addonUnitCost =
              0;


            if (
              addonMenuItem.recipe_id
            ) {

              const addonRecipe =
                await c.env.DB.prepare(`
                  SELECT
                    calculated_cost_per_unit
                  FROM production_recipes
                  WHERE id = ?
                  AND location_id = ?
                  LIMIT 1
                `)
                .bind(
                  addonMenuItem.recipe_id,
                  inventoryLocationId
                )
                .first();


              addonUnitCost =
                Number(
                  addonRecipe?.calculated_cost_per_unit ||
                  0
                );

            }


            const addonFoodCost =
              addonUnitCost *
              itemQty;


            // =============================================
            // ADD-ON KDS LINE
            // =============================================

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
                  addon_group_id,

                  food_cost

                )
                VALUES (

                  ?, ?, ?, ?,

                  ?, 'pending',

                  ?, ?,

                  ?

                )
              `)
              .bind(

                orderId,

                "↳ + " + addonMenuItem.item_name,

                addonPrice,
                itemQty,

                nextKot,

                comboGroupId,
                addonGroupId,

                addonFoodCost

              )

            );

          }

        }

      }


      // =====================================================
      // NORMAL ITEM
      // =====================================================

      else {

        let addonGroupId =
          null;


        if (
          addons.length > 0
        ) {

          addonGroupId =
            `add_${Date.now()}_${Math.random()
              .toString(36)
              .slice(2, 8)}`;

        }


        // =================================================
        // MAIN ITEM
        // =================================================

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
              addon_group_id,

              food_cost

            )
            VALUES (

              ?, ?, ?, ?,

              ?, 'pending',

              ?, ?,

              ?

            )
          `)
          .bind(

            orderId,

            itemName,

            itemPrice,
            itemQty,

            nextKot,

            null,
            addonGroupId,

            mainFoodCost

          )

        );


        // =================================================
        // ADD-ONS
        // =================================================

        for (
          const addon
          of addons
        ) {

          const addonName =
            String(
              addon?.item_name ||
              addon?.name ||
              "Add-on"
            ).trim();


          const addonId =
            Number(
              addon?.id || 0
            );


          // ===============================================
          // FIND ADD-ON BY ID
          // ===============================================

          let addonMenuItem =
            null;


          if (addonId) {

            addonMenuItem =
              await c.env.DB.prepare(`
                SELECT
                  id,
                  item_name,
                  price,
                  online_price,
                  recipe_id
                FROM menu_items
                WHERE id = ?
                AND location_id = ?
                AND section = 'Add-ons'
                AND is_active = 1
                LIMIT 1
              `)
              .bind(
                addonId,
                locationId
              )
              .first();

          }


          // ===============================================
          // FALLBACK BY NAME
          // ===============================================

          if (!addonMenuItem) {

            addonMenuItem =
              await c.env.DB.prepare(`
                SELECT
                  id,
                  item_name,
                  price,
                  online_price,
                  recipe_id
                FROM menu_items
                WHERE item_name = ?
                AND location_id = ?
                AND section = 'Add-ons'
                AND is_active = 1
                LIMIT 1
              `)
              .bind(
                addonName,
                locationId
              )
              .first();

          }


          if (!addonMenuItem) {

            console.warn(
              "⚠️ ADD-ON MENU ITEM NOT FOUND:",
              addonName,
              addonId
            );

            continue;

          }


          // ===============================================
          // REAL ADD-ON PRICE
          // ===============================================

          const addonPrice =
            isDelivery
              ? Number(
                  addonMenuItem.online_price ??
                  addonMenuItem.price ??
                  0
                )
              : Number(
                  addonMenuItem.price ||
                  0
                );


          // ===============================================
          // ADD-ON FOOD COST
          // ===============================================

          let addonUnitCost =
            0;


          if (
            addonMenuItem.recipe_id
          ) {

            const addonRecipe =
              await c.env.DB.prepare(`
                SELECT
                  calculated_cost_per_unit
                FROM production_recipes
                WHERE id = ?
                AND location_id = ?
                LIMIT 1
              `)
              .bind(
                addonMenuItem.recipe_id,
                locationId
              )
              .first();


            addonUnitCost =
              Number(
                addonRecipe?.calculated_cost_per_unit ||
                0
              );

          }


          const addonFoodCost =
            addonUnitCost *
            itemQty;


          // ===============================================
          // ADD-ON KDS LINE
          // ===============================================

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
                addon_group_id,

                food_cost

              )
              VALUES (

                ?, ?, ?, ?,

                ?, 'pending',

                ?, ?,

                ?

              )
            `)
            .bind(

              orderId,

              "↳ + " +
              addonMenuItem.item_name,

              addonPrice,
              itemQty,

              nextKot,

              null,
              addonGroupId,

              addonFoodCost

            )

          );

        }

      }

    }


    // =====================================================
    // EXECUTE ALL ITEM INSERTS
    // =====================================================

    if (
      queries.length > 0
    ) {

      await c.env.DB.batch(
        queries
      );

    }


    // =====================================================
    // VERIFY ITEMS WERE CREATED
    // =====================================================

    const itemCount =
      await c.env.DB.prepare(`
        SELECT
          COUNT(*) AS count
        FROM order_items
        WHERE order_id = ?
      `)
      .bind(
        orderId
      )
      .first();


    if (
      Number(
        itemCount?.count || 0
      ) === 0
    ) {

      // Remove empty order
      await c.env.DB.prepare(`
        DELETE FROM orders
        WHERE id = ?
        AND location_id = ?
      `)
      .bind(
        orderId,
        locationId
      )
      .run();


      return c.json(
        {
          success: false,
          error:
            "No valid menu items were added"
        },
        400
      );

    }


    // =====================================================
    // CALCULATE SUBTOTAL FROM DATABASE
    //
    // THIS IS IMPORTANT.
    //
    // Example:
    //
    // Dynamite Veg Roll      ₹110
    // ↳ + Cheese Sauce        ₹25
    //
    // subtotal = ₹135
    //
    // Combo child rows have price 0.
    // =====================================================

    const totalResult =
      await c.env.DB.prepare(`
        SELECT
          SUM(
            price * quantity
          ) AS total
        FROM order_items
        WHERE order_id = ?
        AND status NOT IN (
          'cancelled',
          'wasted'
        )
      `)
      .bind(
        orderId
      )
      .first();


    const subtotal =
      Number(
        totalResult?.total || 0
      );


    // =====================================================
    // GST
    // =====================================================

    let gstAmount =
      0;


    let finalTotal =
      subtotal;


    if (
      gstEnabled
    ) {

      if (
        gstType === "inclusive"
      ) {

        gstAmount =
          subtotal -
          (
            subtotal /
            (
              1 +
              gstRate / 100
            )
          );


        finalTotal =
          subtotal;

      } else {

        gstAmount =
          (
            subtotal *
            gstRate
          ) / 100;


        finalTotal =
          subtotal +
          gstAmount;

      }

    }


    // =====================================================
    // UPDATE ORDER TOTALS
    // =====================================================

    await c.env.DB.prepare(`
      UPDATE orders
      SET

        total_amount = ?,
        final_amount = ?,
        gst_amount = ?,

        gst_enabled = ?,
        gst_rate = ?

      WHERE id = ?
      AND location_id = ?
    `)
    .bind(

      subtotal,
      finalTotal,
      gstAmount,

      gstEnabled,
      gstRate,

      orderId,
      locationId

    )
    .run();


    // =====================================================
    // RESPONSE
    // =====================================================

    return c.json({

      success: true,

      order_id:
        orderId,

      kot_number:
        nextKot,

      total:
        subtotal,

      total_amount:
        subtotal,

      gst_amount:
        gstAmount,

      final_total:
        finalTotal,

      final_amount:
        finalTotal

    });


  } catch (err) {

    console.error(
      "ORDER CREATE ERROR:",
      err.message
    );

    console.error(
      err.stack
    );


    return c.json(
      {
        success: false,
        error:
          err.message ||
          "Failed to create order"
      },
      500
    );

  }

});


// =====================
// ADD ITEMS
// FINAL
// + ATOMIC GLOBAL KOT
// + COMBO SUPPORT
// + ADD-ON SUPPORT
// + KDS ADD-ON LINES
// + CORRECT ITEM / ADD-ON PRICES
// + CORRECT FOOD COST
// =====================

app.post("/orders/add-items", async (c) => {

  const payload = await authenticate(c);

  if (!payload) {
    return c.json({
      error: "Unauthorized"
    }, 401);
  }

  try {

    const body =
      await c.req.json();

    const {
      order_id,
      items
    } = body;


    // =====================================================
    // VALIDATE ORDER
    // =====================================================

    const order =
      await c.env.DB.prepare(`
        SELECT
          location_id,
          shift_id,
          status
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


    // =====================================================
    // VALIDATE ITEMS
    // =====================================================

    if (
      !Array.isArray(items) ||
      items.length === 0
    ) {

      return c.json({
        error: "No items supplied"
      }, 400);

    }


    const locationId =
      Number(order.location_id);

    const inventoryLocationId =
      payload?.inventory_location_id ||
      locationId;

    const shiftId =
      Number(order.shift_id);


    // =====================================================
    // GST CONFIG
    // =====================================================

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
      .bind(
        locationId
      )
      .first();


    // =====================================================
    // NEXT GLOBAL KOT
    // =====================================================

    const kotUpdate =
      await c.env.DB.prepare(`
        UPDATE shifts
        SET
          kot_counter =
            kot_counter + 1
        WHERE id = ?
        RETURNING kot_counter
      `)
      .bind(
        shiftId
      )
      .first();

    const nextKOT =
      Number(
        kotUpdate?.kot_counter || 0
      );

    if (!nextKOT) {

      return c.json({
        error: "Failed to generate KOT number"
      }, 500);

    }


    // =====================================================
    // QUERIES
    // =====================================================

    const queries = [];


    // =====================================================
    // PROCESS EACH CART ITEM
    // =====================================================

    for (const item of items) {

      const itemName =
        String(
          item.item_name ||
          item.name ||
          "Item"
        ).trim();

      const itemQty =
        Number(
          item.quantity || 1
        );

      if (itemQty <= 0) {
        continue;
      }


      // ===================================================
      // NORMALIZE ADD-ONS
      // ===================================================

      const addons =
        Array.isArray(item.addons)
          ? item.addons
          : [];


      // ===================================================
      // GET REAL MENU ITEM
      //
      // IMPORTANT:
      // Do NOT trust item.price from frontend.
      //
      // Frontend may send:
      //
      // Dynamite Veg Roll = 135
      //
      // because it already included:
      //
      // Roll 110 + Add-on 25
      //
      // We want the database base price:
      //
      // Dynamite Veg Roll = 110
      // ===================================================

      const menuItem =
        await c.env.DB.prepare(`
          SELECT
            id,
            item_name,
            price,
            online_price,
            recipe_id,
            combo_items,
            is_active,
            section
          FROM menu_items
          WHERE item_name = ?
          AND location_id = ?
          AND is_active = 1
          LIMIT 1
        `)
        .bind(
          itemName,
          locationId
        )
        .first();


      if (!menuItem) {

        console.warn(
          "⚠️ MENU ITEM NOT FOUND:",
          itemName
        );

        continue;

      }


      // ===================================================
      // REAL BASE SELLING PRICE
      // ===================================================

      const itemPrice =
        Number(
          menuItem.price || 0
        );


      // ===================================================
      // MAIN ITEM FOOD COST
      // ===================================================

      let foodCost = 0;

      if (!item.isCombo) {

        foodCost =
          Number(
            await getRecipeCost(
              c,
              menuItem.recipe_id,
              inventoryLocationId
            )
          );

      }


      // =====================================================
      // COMBO
      // =====================================================

      if (
        item?.isCombo &&
        Array.isArray(item?.items) &&
        item.items.length > 0
      ) {

        const comboId =
          `cmb_${Date.now()}_${Math.random()
            .toString(36)
            .slice(2, 8)}`;


        // =================================================
        // COMBO PARENT
        // =================================================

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
              addon_group_id,

              food_cost

            )
            VALUES (

              ?, ?, ?, ?,

              ?, 'confirmed',

              ?, ?,

              ?

            )
          `)
          .bind(

            order_id,

            itemName,

            itemPrice,
            itemQty,

            nextKOT,

            comboId,

            null,

            foodCost

          )

        );


        // =================================================
        // COMBO CHILD ITEMS
        // =================================================

        for (
          const sub
          of item.items
        ) {

          const subName =
            String(
              sub.name ||
              sub.item_name ||
              "Item"
            ).trim();

          const subQty =
            Number(
              sub.quantity ||
              itemQty ||
              1
            );


          // ===============================================
          // CHILD FOOD COST
          // ===============================================

          const subMenuItem =
            await c.env.DB.prepare(`
              SELECT
                id,
                recipe_id
              FROM menu_items
              WHERE item_name = ?
              AND location_id = ?
              AND is_active = 1
              LIMIT 1
            `)
            .bind(
              subName,
              locationId
            )
            .first();


          const subFoodCost =
            Number(
              await getRecipeCost(
                c,
                subMenuItem?.recipe_id,
                inventoryLocationId
              )
            );


          const childFoodCost =
            subFoodCost *
            subQty;


          // ===============================================
          // COMBO CHILD
          // ===============================================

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
                addon_group_id,

                food_cost

              )
              VALUES (

                ?, ?, 0, ?,

                ?, 'confirmed',

                ?, ?,

                ?

              )
            `)
            .bind(

              order_id,

              "↳ " + subName,

              subQty,

              nextKOT,

              comboId,

              null,

              childFoodCost

            )

          );

        }


        // =================================================
        // COMBO ADD-ONS
        // =================================================

        if (addons.length > 0) {

          const addonGroupId =
            `add_${Date.now()}_${Math.random()
              .toString(36)
              .slice(2, 8)}`;


          for (
            const addon
            of addons
          ) {

            const addonName =
              String(
                addon.item_name ||
                addon.name ||
                "Add-on"
              ).trim();

            const addonId =
              Number(
                addon.id || 0
              );


            // =============================================
            // GET ADD-ON MENU ITEM
            // =============================================

            const addonMenuItem =
              await getAddonMenuItem(
                c,
                addonId,
                addonName,
                locationId
              );


            if (!addonMenuItem) {

              console.warn(
                "⚠️ ADD-ON MENU ITEM NOT FOUND:",
                addonName,
                addonId
              );

              continue;

            }


            // =============================================
            // REAL ADD-ON PRICE
            // =============================================

            const addonPrice =
              Number(
                addonMenuItem.price || 0
              );


            // =============================================
            // ADD-ON FOOD COST
            // =============================================

            const addonFoodCost =
              Number(
                await getRecipeCost(
                  c,
                  addonMenuItem.recipe_id,
                  inventoryLocationId
                )
              ) *
              itemQty;


            // =============================================
            // KDS ADD-ON LINE
            // =============================================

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
                  addon_group_id,

                  food_cost

                )
                VALUES (

                  ?, ?, ?, ?,

                  ?, 'confirmed',

                  ?, ?,

                  ?

                )
              `)
              .bind(

                order_id,

                "↳ + " + addonName,

                addonPrice,

                itemQty,

                nextKOT,

                comboId,

                addonGroupId,

                addonFoodCost

              )

            );

          }

        }

      }


      // =====================================================
      // NORMAL ITEM
      // =====================================================

      else {

        let addonGroupId =
          null;


        // =================================================
        // CREATE ADD-ON GROUP
        // =================================================

        if (
          addons.length > 0
        ) {

          addonGroupId =
            `add_${Date.now()}_${Math.random()
              .toString(36)
              .slice(2, 8)}`;

        }


        // =================================================
        // MAIN ITEM
        // =================================================

        queries.push(

          c.env.DB.prepare(`
            INSERT INTO order_items (

              order_id,
              item_name,

              price,
              quantity,

              kot_number,
              status,

              addon_group_id,

              food_cost

            )
            VALUES (

              ?, ?, ?, ?,

              ?, 'confirmed',

              ?,

              ?

            )
          `)
          .bind(

            order_id,

            itemName,

            itemPrice,
            itemQty,

            nextKOT,

            addonGroupId,

            foodCost

          )

        );


        // =================================================
        // ADD-ONS
        // =================================================

        for (
          const addon
          of addons
        ) {

          const addonName =
            String(
              addon.item_name ||
              addon.name ||
              "Add-on"
            ).trim();

          const addonId =
            Number(
              addon.id || 0
            );


          // ===============================================
          // GET ADD-ON MENU ITEM
          // ===============================================

          const addonMenuItem =
            await getAddonMenuItem(
              c,
              addonId,
              addonName,
              locationId
            );


          if (!addonMenuItem) {

            console.warn(
              "⚠️ ADD-ON MENU ITEM NOT FOUND:",
              addonName,
              addonId
            );

            continue;

          }


          // ===============================================
          // REAL ADD-ON SELLING PRICE
          // ===============================================

          const addonPrice =
            Number(
              addonMenuItem.price || 0
            );


          // ===============================================
          // ADD-ON FOOD COST
          // ===============================================

          const addonFoodCost =
            Number(
              await getRecipeCost(
                c,
                addonMenuItem.recipe_id,
                inventoryLocationId
              )
            ) *
            itemQty;


          // ===============================================
          // KDS ADD-ON LINE
          // ===============================================

          queries.push(

            c.env.DB.prepare(`
              INSERT INTO order_items (

                order_id,
                item_name,

                price,
                quantity,

                kot_number,
                status,

                addon_group_id,

                food_cost

              )
              VALUES (

                ?, ?, ?, ?,

                ?, 'confirmed',

                ?,

                ?

              )
            `)
            .bind(

              order_id,

              "↳ + " + addonName,

              addonPrice,

              itemQty,

              nextKOT,

              addonGroupId,

              addonFoodCost

            )

          );

        }

      }

    }


    // =====================================================
    // EXECUTE ALL INSERTS
    // =====================================================

    if (queries.length > 0) {

      await c.env.DB.batch(
        queries
      );

    }


    // =====================================================
    // UPDATE COMBO FOOD COST
    // =====================================================

    for (
      const item
      of items
    ) {

      if (
        !item?.isCombo ||
        !Array.isArray(
          item.items
        ) ||
        item.items.length === 0
      ) {

        continue;

      }


      let comboFoodCost = 0;


      for (
        const sub
        of item.items
      ) {

        const subName =
          String(
            sub.name ||
            sub.item_name ||
            ""
          ).trim();

        const subQty =
          Number(
            sub.quantity || 1
          );


        const subMenuItem =
          await c.env.DB.prepare(`
            SELECT
              recipe_id
            FROM menu_items
            WHERE item_name = ?
            AND location_id = ?
            AND is_active = 1
            LIMIT 1
          `)
          .bind(
            subName,
            locationId
          )
          .first();


        const subCost =
          Number(
            await getRecipeCost(
              c,
              subMenuItem?.recipe_id,
              inventoryLocationId
            )
          );


        comboFoodCost +=
          subCost *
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

        item.item_name ||
        item.name

      )
      .run();

    }


    // =====================================================
    // RECALCULATE ORDER TOTALS
    //
    // IMPORTANT:
    //
    // Parent:
    // Dynamite Veg Roll = 110
    //
    // Add-on:
    // Cheese Sauce = 25
    //
    // Total:
    // 110 + 25 = 135
    //
    // Combo child rows have price 0.
    // =====================================================

    const totalResult =
      await c.env.DB.prepare(`
        SELECT
          SUM(
            price * quantity
          ) AS total
        FROM order_items
        WHERE order_id = ?
        AND status NOT IN (
          'cancelled',
          'wasted'
        )
      `)
      .bind(
        order_id
      )
      .first();


    let subtotal =
      Number(
        totalResult?.total || 0
      );


    let gstAmount = 0;

    let finalTotal =
      subtotal;


    // =====================================================
    // GST
    // =====================================================

    if (
      tax?.gst_enabled
    ) {

      if (
        tax.gst_type ===
        "inclusive"
      ) {

        gstAmount =
          subtotal -
          (
            subtotal /
            (
              1 +
              Number(
                tax.gst_rate || 0
              ) / 100
            )
          );

        finalTotal =
          subtotal;

      } else {

        gstAmount =
          (
            subtotal *
            Number(
              tax.gst_rate || 0
            )
          ) / 100;

        finalTotal =
          subtotal +
          gstAmount;

      }

    }


    // =====================================================
    // UPDATE ORDER TOTALS
    // =====================================================

    await c.env.DB.prepare(`
      UPDATE orders
      SET
        total_amount = ?,
        final_amount = ?,
        gst_amount = ?
      WHERE id = ?
      AND location_id = ?
    `)
    .bind(

      subtotal,

      finalTotal,

      gstAmount,

      order_id,

      locationId

    )
    .run();


    // =====================================================
    // RESPONSE
    // =====================================================

    return c.json({

      success: true,

      kot_number:
        nextKOT,

      total_amount:
        subtotal,

      final_amount:
        finalTotal,

      gst_amount:
        gstAmount

    });


  } catch (err) {

    console.error(
      "ADD ITEMS ERROR:",
      err.message
    );

    console.error(
      err.stack
    );

    return c.json({

      error:
        err.message ||
        "Failed to add items"

    }, 400);

  }

});


// =========================================================
// HELPER: GET RECIPE COST
// =========================================================

async function getRecipeCost(
  c,
  recipeId,
  locationId
) {

  if (!recipeId) {
    return 0;
  }

  const recipe =
    await c.env.DB.prepare(`
      SELECT
        calculated_cost_per_unit
      FROM production_recipes
      WHERE id = ?
      AND location_id = ?
      LIMIT 1
    `)
    .bind(
      recipeId,
      locationId
    )
    .first();

  return Number(
    recipe?.calculated_cost_per_unit || 0
  );

}


// =========================================================
// HELPER: GET ADD-ON MENU ITEM
// =========================================================

async function getAddonMenuItem(
  c,
  addonId,
  addonName,
  locationId
) {

  let addonMenuItem = null;


  // =======================================================
  // FIRST: BY ID
  // =======================================================

  if (addonId) {

    addonMenuItem =
      await c.env.DB.prepare(`
        SELECT
          id,
          item_name,
          price,
          online_price,
          recipe_id
        FROM menu_items
        WHERE id = ?
        AND location_id = ?
        AND section = 'Add-ons'
        AND is_active = 1
        LIMIT 1
      `)
      .bind(
        addonId,
        locationId
      )
      .first();

  }


  // =======================================================
  // FALLBACK: BY NAME
  // =======================================================

  if (!addonMenuItem) {

    addonMenuItem =
      await c.env.DB.prepare(`
        SELECT
          id,
          item_name,
          price,
          online_price,
          recipe_id
        FROM menu_items
        WHERE item_name = ?
        AND location_id = ?
        AND section = 'Add-ons'
        AND is_active = 1
        LIMIT 1
      `)
      .bind(
        addonName,
        locationId
      )
      .first();

  }


  return addonMenuItem;

}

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
// GET TODAY ORDERS
// OPTIMIZED VERSION
// =====================
app.get("/orders/today", async (c) => {

  // =====================================================
  // AUTHENTICATE
  // =====================================================

  const payload = await authenticate(c);

  if (!payload) {
    return c.json({
      error: "Unauthorized"
    }, 401);
  }


  const locationId = payload.location_id;


  // =====================================================
  // AUTO CANCEL OLD ONLINE ORDERS
  // =====================================================
  //
  // ONLINE is determined by order_source.
  // Customer mobile is NOT used to determine order source.
  //
  await c.env.DB.prepare(`
    UPDATE orders
    SET status = 'cancelled'
    WHERE location_id = ?
      AND status = 'pending'
      AND order_source = 'ONLINE'
      AND created_at < datetime(
        'now',
        '+5 hours',
        '+30 minutes',
        '-150 minutes'
      )
  `)
    .bind(locationId)
    .run();


  // =====================================================
  // SYNC CANCELLED ORDERS TO ORDER ITEMS
  // =====================================================

  await c.env.DB.prepare(`
    UPDATE order_items
    SET status = 'cancelled'
    WHERE order_id IN (
      SELECT id
      FROM orders
      WHERE location_id = ?
        AND status = 'cancelled'
    )
    AND status NOT IN (
      'cancelled',
      'wasted'
    )
  `)
    .bind(locationId)
    .run();


  // =====================================================
  // FETCH TODAY'S ACTIVE ORDERS
  // =====================================================
  //
  // IMPORTANT:
  // Do NOT use:
  //
  // date(o.created_at) = ...
  //
  // because applying a function to the indexed column
  // can prevent SQLite from efficiently using the
  // (location_id, created_at) index.
  //
  // Instead use a range:
  //
  // today 00:00:00
  // <= created_at <
  // tomorrow 00:00:00
  // =====================================================

  const rows = await c.env.DB.prepare(`
    SELECT

      -- ===============================================
      -- ORDER
      -- ===============================================

      o.id,

      o.location_id,

      o.shift_id,


      o.kot_number
        AS order_kot_number,


      o.order_mode,

      o.table_no,


      o.total_amount,


      o.status
        AS order_status,


      o.created_at,


      o.food_cost,


      -- ===============================================
      -- ORDER SOURCE
      -- ===============================================
      -- POS or ONLINE
      -- Source of truth.
      -- ===============================================

      o.order_source,


      -- ===============================================
      -- CUSTOMER INFORMATION
      -- ===============================================
      -- Optional for both POS and ONLINE.
      -- Never use this to determine source.
      -- ===============================================

      o.customer_mobile,


      -- ===============================================
      -- ORDER ITEMS
      -- ===============================================

      oi.item_name,

      oi.quantity,

      oi.kot_number,


      oi.status
        AS item_status


    FROM orders o


    -- ===============================================
    -- JOIN ACTIVE ORDER ITEMS
    -- ===============================================

    LEFT JOIN order_items oi

      ON oi.order_id = o.id

      AND oi.status NOT IN (
        'cancelled',
        'wasted'
      )


    -- ===============================================
    -- FILTER ORDERS
    -- ===============================================

    WHERE o.location_id = ?


      -- =============================================
      -- ACTIVE ORDERS ONLY
      -- =============================================

      AND o.status IN (
        'pending',
        'confirmed',
        'ready',
        'paid'
      )


      -- =============================================
      -- TODAY
      -- =============================================
      --
      -- IST:
      -- UTC + 5 hours 30 minutes
      --
      -- Start:
      -- Today 00:00:00
      --
      -- End:
      -- Tomorrow 00:00:00
      -- =============================================

      AND o.created_at >=
        date(
          'now',
          '+5 hours',
          '+30 minutes'
        )


      AND o.created_at <
        datetime(
          date(
            'now',
            '+5 hours',
            '+30 minutes'
          ),
          '+1 day'
        )


    -- ===============================================
    -- NEWEST FIRST
    -- ===============================================
    --
    -- This works naturally with the
    -- (location_id, created_at) index.
    -- ===============================================

    ORDER BY o.created_at DESC

  `)
    .bind(locationId)
    .all();


  // =====================================================
  // GROUP ORDER + ITEMS
  // =====================================================

  const groupedOrders = {};


  for (const row of rows.results) {


    // =================================================
    // CREATE ORDER
    // =================================================

    if (!groupedOrders[row.id]) {

      groupedOrders[row.id] = {

        id:
          row.id,


        location_id:
          row.location_id,


        shift_id:
          row.shift_id,


        kot_number:
          row.order_kot_number,


        order_mode:
          row.order_mode,


        table_no:
          row.table_no,


        total_amount:
          row.total_amount,


        status:
          row.order_status,


        created_at:
          row.created_at,


        food_cost:
          row.food_cost,


        // =============================================
        // SOURCE OF TRUTH
        // =============================================

        order_source:
          row.order_source,


        // =============================================
        // OPTIONAL CUSTOMER INFORMATION
        // =============================================

        customer_mobile:
          row.customer_mobile,


        items: []

      };

    }


    // =================================================
    // ADD ACTIVE ITEM
    // =================================================

    if (row.item_name) {

      groupedOrders[row.id].items.push({

        item_name:
          row.item_name,


        quantity:
          row.quantity,


        kot_number:
          row.kot_number,


        status:
          row.item_status

      });

    }

  }


  // =====================================================
  // REMOVE EMPTY ORDERS
  // =====================================================
  //
  // An order could theoretically remain active while
  // all of its items are cancelled or wasted.
  //
  // Do not send those empty orders to the KDS.
  // =====================================================

  const finalOrders = Object
    .values(groupedOrders)
    .filter(order =>
      order.items.length > 0
    );


  // =====================================================
  // RETURN TO KDS
  // =====================================================

  return c.json({

    orders:
      finalOrders

  });

});

// =====================
// KOT MARK READY
// FINAL
// + MAIN ITEM FOOD COST
// + ADD-ON FOOD COST
// + ADD-ON INVENTORY
// + COMBO SUPPORT
// + INDIVIDUAL ORDER ITEM FOOD COST
// + FIXED ORDER FOOD COST DOUBLE COUNTING
// =====================

app.post("/orders/mark-kot-ready", async (c) => {

  const payload = await authenticate(c);

  if (!payload) {
    return c.json(
      { error: "Unauthorized" },
      401
    );
  }


  const locationId =
    Number(payload.location_id);

  const inventoryLocationId =
    payload.inventory_location_id ||
    locationId;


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

    // =====================================================
    // VALIDATE ORDER
    // =====================================================

    const order =
      await c.env.DB.prepare(`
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


    // =====================================================
    // GET KOT ITEMS
    // =====================================================

    const items =
      await c.env.DB.prepare(`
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


    // =====================================================
    // PREVENT DOUBLE INVENTORY DEDUCTION
    // =====================================================

    const alreadyReady =
      items.results.every(item =>
        [
          "ready",
          "cancelled",
          "wasted"
        ].includes(item.status)
      );


    if (alreadyReady) {

      console.log(
        "⚠️ KOT already processed"
      );

      return c.json({
        success: true,
        already_processed: true,
        kot_number: Number(kot_number),
        order_food_cost:
          Number(order.food_cost || 0)
      });

    }


    // =====================================================
    // TOTAL KOT FOOD COST
    //
    // This is ONLY for logging / API response.
    //
    // The actual orders.food_cost is recalculated
    // from order_items below.
    // =====================================================

    let kotFoodCost = 0;


    // =====================================================
    // PROCESS MAIN ITEMS
    // =====================================================

    for (const item of items.results) {

      // -------------------------------------------------
      // SKIP CANCELLED / WASTED / ALREADY READY
      // -------------------------------------------------

      if (
        [
          "ready",
          "cancelled",
          "wasted"
        ].includes(item.status)
      ) {
        continue;
      }


      // -------------------------------------------------
      // IMPORTANT
      //
      // Combo child rows and add-on display rows
      // must NOT be processed as normal menu items.
      // -------------------------------------------------

      const rawName =
        String(item.item_name || "")
          .trim();


      if (rawName.startsWith("↳")) {

        continue;

      }


      // =================================================
      // CLEAN ITEM NAME
      // =================================================

      const cleanName =
        rawName
          .replace(/^↳\s*/, "")
          .trim();


      if (!cleanName) {
        continue;
      }


      // =================================================
      // FIND MAIN MENU ITEM
      // =================================================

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
          LIMIT 1
        `)
        .bind(
          cleanName,
          payload.location_id
        )
        .first();


      if (!menuItem) {

        console.warn(
          "⚠️ MENU ITEM NOT FOUND:",
          cleanName
        );

        continue;

      }


      const qty =
        Number(item.quantity || 1);


      // =================================================
      // COMBO ITEM
      // =================================================

      if (menuItem.combo_items) {

        let comboIds = [];


        try {

          comboIds =
            JSON.parse(
              menuItem.combo_items
            );

        } catch {

          console.warn(
            "⚠️ Invalid combo JSON:",
            cleanName
          );

          continue;

        }


        if (
          !Array.isArray(comboIds) ||
          comboIds.length === 0
        ) {

          console.warn(
            "⚠️ Combo has no child items:",
            cleanName
          );

        } else {

          const placeholders =
            comboIds
              .map(() => "?")
              .join(",");


          // =============================================
          // GET COMBO CHILDREN
          // =============================================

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


          // =============================================
          // PROCESS EACH COMBO CHILD
          // =============================================

          for (
            const comboItem
            of comboItems.results
          ) {

            if (!comboItem.recipe_id) {

              console.warn(
                "⚠️ COMBO CHILD HAS NO RECIPE:",
                comboItem.item_name
              );

              continue;

            }


            // -----------------------------------------
            // INVENTORY DEDUCTION
            // -----------------------------------------

            await processRecipe(
              c,
              comboItem.recipe_id,
              inventoryLocationId,
              qty,
              "SALE",
              order_id
            );


            // -----------------------------------------
            // RECIPE COST
            // -----------------------------------------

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
                inventoryLocationId
              )
              .first();


            const cost =
              Number(
                recipeCost
                  ?.calculated_cost_per_unit || 0
              );


            const childFoodCost =
              cost * qty;


            kotFoodCost +=
              childFoodCost;


            console.log(
              "💰 COMBO FOOD COST:",
              {
                item:
                  comboItem.item_name,

                recipeId:
                  comboItem.recipe_id,

                cost,

                qty,

                total:
                  childFoodCost
              }
            );

          }

        }

      }


      // =================================================
      // NORMAL ITEM
      // =================================================

      else if (menuItem.recipe_id) {

        // ---------------------------------------------
        // INVENTORY DEDUCTION
        // ---------------------------------------------

        await processRecipe(
          c,
          menuItem.recipe_id,
          inventoryLocationId,
          qty,
          "SALE",
          order_id
        );


        // ---------------------------------------------
        // RECIPE COST
        // ---------------------------------------------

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
            inventoryLocationId
          )
          .first();


        const cost =
          Number(
            recipeCost
              ?.calculated_cost_per_unit || 0
          );


        const mainFoodCost =
          cost * qty;


        kotFoodCost +=
          mainFoodCost;


        // ---------------------------------------------
        // SAVE MAIN ITEM FOOD COST
        // ---------------------------------------------

        await c.env.DB.prepare(`
          UPDATE order_items
          SET food_cost = ?
          WHERE id = ?
        `)
        .bind(
          mainFoodCost,
          item.id
        )
        .run();


        console.log(
          "💰 MAIN ITEM FOOD COST:",
          {
            item:
              cleanName,

            recipeId:
              menuItem.recipe_id,

            cost,

            qty,

            total:
              mainFoodCost
          }
        );

      }


      // =================================================
      // PROCESS ADD-ONS
      // =================================================

      if (item.addon_group_id) {

        const addonRows =
          await c.env.DB.prepare(`
            SELECT
              id,
              item_name,
              quantity,
              addon_group_id
            FROM order_items
            WHERE order_id = ?
            AND kot_number = ?
            AND addon_group_id = ?
            AND id != ?
            AND status NOT IN (
              'cancelled',
              'wasted'
            )
          `)
          .bind(
            order_id,
            Number(kot_number),
            item.addon_group_id,
            item.id
          )
          .all();


        // =================================================
        // PROCESS EACH ADD-ON
        // =================================================

        for (
          const addon
          of addonRows.results
        ) {

          let addonName =
            String(
              addon.item_name || ""
            )
            .trim();


          // ---------------------------------------------
          // REMOVE DISPLAY ARROW
          // ---------------------------------------------

          addonName =
            addonName
              .replace(/^↳\s*/, "")
              .replace(/^\+\s*/, "")
              .trim();


          if (!addonName) {
            continue;
          }


          console.log(
            "➕ PROCESSING ADD-ON:",
            addonName
          );


          // =================================================
          // FIND ADD-ON MENU ITEM
          // =================================================

          const addonMenuItem =
            await c.env.DB.prepare(`
              SELECT
                id,
                item_name,
                recipe_id
              FROM menu_items
              WHERE item_name = ?
              AND location_id = ?
              AND section = 'Add-ons'
              LIMIT 1
            `)
            .bind(
              addonName,
              payload.location_id
            )
            .first();


          if (!addonMenuItem) {

            console.warn(
              "⚠️ ADD-ON MENU ITEM NOT FOUND:",
              addonName
            );

            continue;

          }


          // =================================================
          // ADD-ON MUST HAVE RECIPE
          // =================================================

          if (!addonMenuItem.recipe_id) {

            console.warn(
              "⚠️ ADD-ON HAS NO RECIPE:",
              addonName
            );

            continue;

          }


          // =================================================
          // ADD-ON QUANTITY
          // =================================================

          const addonQty =
            Number(
              addon.quantity ||
              qty ||
              1
            );


          // =================================================
          // ADD-ON INVENTORY DEDUCTION
          // =================================================

          await processRecipe(
            c,
            addonMenuItem.recipe_id,
            inventoryLocationId,
            addonQty,
            "SALE",
            order_id
          );


          // =================================================
          // ADD-ON RECIPE COST
          // =================================================

          const addonRecipeCost =
            await c.env.DB.prepare(`
              SELECT
                calculated_cost_per_unit
              FROM production_recipes
              WHERE id = ?
              AND location_id = ?
            `)
            .bind(
              addonMenuItem.recipe_id,
              payload.location_id
            )
            .first();


          const addonCost =
            Number(
              addonRecipeCost
                ?.calculated_cost_per_unit || 0
            );


          const addonTotalCost =
            addonCost * addonQty;


          // =================================================
          // ADD TO KOT FOOD COST
          // =================================================

          kotFoodCost +=
            addonTotalCost;


          // =================================================
          // SAVE ADD-ON FOOD COST
          // =================================================

          await c.env.DB.prepare(`
            UPDATE order_items
            SET food_cost = ?
            WHERE id = ?
          `)
          .bind(
            addonTotalCost,
            addon.id
          )
          .run();


          console.log(
            "🧀 ADD-ON FOOD COST:",
            {
              addon:
                addonName,

              recipeId:
                addonMenuItem.recipe_id,

              unitCost:
                addonCost,

              quantity:
                addonQty,

              total:
                addonTotalCost
            }
          );

        }

      }

    }


    // =====================================================
    // NORMALIZE KOT FOOD COST
    // =====================================================

    kotFoodCost =
      Number(
        kotFoodCost.toFixed(4)
      );


    console.log(
      "💰 KOT FOOD COST:",
      kotFoodCost
    );


    // =====================================================
    // MARK ALL KOT ITEMS READY
    // =====================================================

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


    // =====================================================
    // 🔥 FIX FOOD COST
    //
    // DO NOT:
    //
    //   existing food_cost + kotFoodCost
    //
    // because food_cost is already stored on the
    // individual order_items.
    //
    // Recalculate the complete order food cost from
    // order_items instead.
    //
    // price > 0 is important:
    //
    //   normal item       → price > 0
    //   combo parent      → price > 0
    //   add-on            → price > 0
    //   combo child       → price = 0
    //
    // Combo child food_cost is therefore not counted
    // separately because the combo parent already contains
    // the complete combo food cost.
    // =====================================================

    const totalFoodCostResult =
      await c.env.DB.prepare(`
        SELECT
          COALESCE(
            SUM(food_cost),
            0
          ) AS total_food_cost
        FROM order_items
        WHERE order_id = ?
        AND price > 0
        AND status NOT IN (
          'cancelled',
          'wasted'
        )
      `)
      .bind(
        order_id
      )
      .first();


    const totalOrderFoodCost =
      Number(
        totalFoodCostResult
          ?.total_food_cost || 0
      );


    const normalizedOrderFoodCost =
      Number(
        totalOrderFoodCost.toFixed(4)
      );


    console.log(
      "💰 TOTAL ORDER FOOD COST:",
      {
        order_id,
        previous:
          Number(order.food_cost || 0),
        kot:
          kotFoodCost,
        recalculated:
          normalizedOrderFoodCost
      }
    );


    // =====================================================
    // SAVE FINAL ORDER FOOD COST
    // =====================================================

    await c.env.DB.prepare(`
      UPDATE orders
      SET food_cost = ?
      WHERE id = ?
      AND location_id = ?
    `)
    .bind(
      normalizedOrderFoodCost,
      order_id,
      payload.location_id
    )
    .run();


    // =====================================================
    // CHECK REMAINING KOTS
    // =====================================================

    const pending =
      await c.env.DB.prepare(`
        SELECT
          COUNT(*) AS count
        FROM order_items
        WHERE order_id = ?
        AND status NOT IN (
          'ready',
          'cancelled',
          'wasted'
        )
      `)
      .bind(
        order_id
      )
      .first();


    const orderReady =
      Number(
        pending?.count || 0
      ) === 0;


    // =====================================================
    // MARK ORDER READY
    // =====================================================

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


    // =====================================================
    // SUCCESS
    // =====================================================

    return c.json({

      success: true,

      kot_number:
        Number(kot_number),

      // Cost generated by this KOT
      kot_food_cost:
        kotFoodCost,

      // Complete order food cost
      order_food_cost:
        normalizedOrderFoodCost,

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
// OPTIMIZED
// =====================
app.get("/orders/pending", async (c) => {

  const payload = await authenticate(c);

  if (!payload) {
    return c.json(
      {
        error: "Unauthorized"
      },
      401
    );
  }


  const orders =
    await c.env.DB.prepare(`
      SELECT *
      FROM orders
      WHERE location_id = ?
      AND status = 'pending'

      -- =============================================
      -- TODAY IN IST
      -- =============================================
      -- Use a date range instead of:
      --
      -- date(created_at) = ...
      --
      -- This allows SQLite to efficiently use the
      -- location_id + created_at index.
      -- =============================================

      AND created_at >=
        date(
          'now',
          '+5 hours',
          '+30 minutes'
        )

      AND created_at <
        datetime(
          date(
            'now',
            '+5 hours',
            '+30 minutes'
          ),
          '+1 day'
        )

      ORDER BY created_at DESC
    `)
    .bind(
      payload.location_id
    )
    .all();


  return c.json({

    orders:
      orders.results

  });

});

// =====================
// MARK ORDER READY
// FINAL CHECK ONLY
// NO INVENTORY
// NO FOOD COST CALCULATION
// =====================

app.post("/orders/mark-ready", async (c) => {

  const payload = await authenticate(c);

  if (!payload) {
    return c.json(
      { error: "Unauthorized" },
      401
    );
  }

  const { order_id } =
    await c.req.json();

  console.log("\n====================");
  console.log("🔥 FINAL MARK READY CHECK");
  console.log("Order ID:", order_id);
  console.log("====================\n");


  // =====================================================
  // GET ORDER
  // =====================================================

  const order =
    await c.env.DB.prepare(`
      SELECT
        id,
        location_id,
        status,
        food_cost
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


  // =====================================================
  // CANCELLED ORDER
  // =====================================================

  if (order.status === "cancelled") {

    return c.json({
      error: "Order is cancelled"
    }, 400);

  }


  // =====================================================
  // CHECK ALL KOT ITEMS
  // =====================================================
  //
  // ready       → complete
  // cancelled   → complete
  // wasted      → complete
  //
  // Anything else means a KOT is still pending.
  //

  const pendingCheck =
    await c.env.DB.prepare(`
      SELECT
        COUNT(*) AS count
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


  const pending =
    Number(
      pendingCheck?.count || 0
    );


  // =====================================================
  // STILL PENDING
  // =====================================================

  if (pending > 0) {

    console.log(
      "❌ Still pending items:",
      pending
    );

    return c.json({

      success: false,

      error:
        "Some KOTs are still pending",

      pending_items:
        pending

    }, 400);

  }


  // =====================================================
  // MARK ORDER READY
  // =====================================================

  if (order.status !== "ready") {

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
      "🎉 ORDER MARKED READY"
    );
  }


  // =====================================================
  // RETURN
  // =====================================================

  return c.json({

    success: true,

    message:
      "Order is fully ready",

    food_cost:
      Number(order.food_cost || 0)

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
    return c.json({
      error: "Unauthorized"
    }, 401);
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

      final =
        Number(final_amount);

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

    // =====================
    // CASH
    // =====================
    if (payment_type === "Cash") {

      cash = Number(
        cash_amount || final
      );

      upi = 0;

    }

    // =====================
    // UPI
    // =====================
    else if (payment_type === "UPI") {

      upi = Number(
        upi_amount || final
      );

      cash = 0;

    }

    // =====================
    // ONLINE DELIVERY
    // =====================
    else if (payment_type === "Online") {

      cash = 0;
      upi = 0;

    }

    // =====================
    // SPLIT
    // =====================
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
          Number(
            order.delivery_commission_percent || 0
          ) /
          100
        ).toFixed(2)
      );

      // =====================
      // CURRENT IST TIME
      // =====================
      const now = new Date();

      const istParts =
        new Intl.DateTimeFormat("en-CA", {
          timeZone: "Asia/Kolkata",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hour12: false,
          hourCycle: "h23"
        })
        .formatToParts(now);

      const getISTPart = (type) =>
        istParts.find(
          part => part.type === type
        )?.value;

      const createdAt =
        `${getISTPart("year")}-` +
        `${getISTPart("month")}-` +
        `${getISTPart("day")} ` +
        `${getISTPart("hour")}:` +
        `${getISTPart("minute")}:` +
        `${getISTPart("second")}`;

      // =====================
      // SAVE DELIVERY EXPENSE
      // =====================
      await DB.prepare(`
        INSERT INTO finance_transactions (
          location_id,
          type,
          wallet,
          amount,
          note,
          created_by,
          created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
        .bind(
          payload.location_id,
          "delivery_expense",
          "ONLINE",
          commission,
          `Delivery Commission - ${order.delivery_partner_name}`,
          payload.user_id,
          createdAt
        )
        .run();

    }

    // =====================
    // SUCCESS
    // =====================
    return c.json({

      success: true,

      original_amount:
        base,

      loyalty_discount:
        loyaltyDiscount,

      promo_discount:
        promoDiscount,

      final_amount:
        final,

      cash_amount:
        cash,

      upi_amount:
        upi

    });

  }
  catch (err) {

    console.error(
      "❌ COLLECT MONEY ERROR:",
      err
    );

    return c.json({

      success: false,

      error:
        err.message

    }, 500);

  }

});

// =====================
// GET ORDERS FOR PAYMENT
// OPTIMIZED
// TODAY ONLY - IST
// =====================
app.get("/orders/for-payment", async (c) => {

  const payload = await authenticate(c);

  if (!payload) {
    return c.json({
      error: "Unauthorized"
    }, 401);
  }


  try {

    // ========================================
    // FETCH TODAY'S ACTIVE ORDERS
    //
    // Orders are created using IST time.
    // Only fetch orders from today's
    // calendar day in IST.
    // ========================================
    const ordersRes =
      await c.env.DB.prepare(`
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

          -- ORDER SOURCE
          o.order_source,

          -- CUSTOMER
          o.customer_mobile,

          -- CUSTOMER NAME
          lc.name AS customer_name,

          -- LOYALTY
          CASE
            WHEN lc.reward_status = 'available'
            THEN lc.reward_code
            ELSE NULL
          END AS reward_code,

          lc.reward_status

        FROM orders o

        LEFT JOIN loyalty_customers lc
          ON lc.mobile = o.customer_mobile
          AND lc.location_id = o.location_id

        WHERE o.location_id = ?

          -- ====================================
          -- TODAY ONLY
          -- IST BUSINESS DAY
          -- ====================================
          AND o.created_at >=
            date(
              'now',
              '+5 hours',
              '+30 minutes'
            )

          AND o.created_at <
            datetime(
              date(
                'now',
                '+5 hours',
                '+30 minutes'
              ),
              '+1 day'
            )

          -- ====================================
          -- ACTIVE / UNPAID ORDERS ONLY
          -- ====================================
          AND o.status NOT IN (
            'paid',
            'wasted',
            'cancelled'
          )

        ORDER BY o.id DESC
      `)
      .bind(
        payload.location_id
      )
      .all();


    const orders =
      ordersRes.results || [];


    // ========================================
    // NO ORDERS
    // ========================================
    if (orders.length === 0) {

      return c.json({
        orders: []
      });

    }


    // ========================================
    // GET ORDER IDS
    // ========================================
    const orderIds =
      orders.map(
        order => order.id
      );


    // ========================================
    // FETCH ITEMS
    //
    // Only items belonging to today's
    // active orders are fetched.
    // ========================================
    const placeholders =
      orderIds
        .map(() => "?")
        .join(",");


    const itemsRes =
      await c.env.DB.prepare(`
        SELECT

          order_id,
          id,
          item_name,
          price,
          quantity,
          status,
          kot_number

        FROM order_items

        WHERE order_id IN (
          ${placeholders}
        )
      `)
      .bind(...orderIds)
      .all();


    const items =
      itemsRes.results || [];


    // ========================================
    // PROCESS ALL ITEMS
    //
    // Every item is processed only once.
    // ========================================
    const orderDataMap =
      new Map();


    for (const item of items) {

      // ======================================
      // IGNORE CANCELLED / WASTED ITEMS
      // ======================================
      if (
        item.status === "cancelled" ||
        item.status === "wasted"
      ) {
        continue;
      }


      // ======================================
      // GET / CREATE ORDER DATA
      // ======================================
      let orderData =
        orderDataMap.get(
          item.order_id
        );


      if (!orderData) {

        orderData = {

          items: [],

          baseAmount: 0,

          activeItemCount: 0,

          readyItemCount: 0,

          kotStatus: {}

        };


        orderDataMap.set(
          item.order_id,
          orderData
        );

      }


      // ======================================
      // STORE ACTIVE ITEM
      // ======================================
      orderData.items.push(
        item
      );


      // ======================================
      // COUNT ACTIVE ITEMS
      // ======================================
      orderData.activeItemCount++;


      // ======================================
      // CALCULATE BASE TOTAL
      // ======================================
      orderData.baseAmount +=

        Number(
          item.price || 0
        )

        *

        Number(
          item.quantity || 1
        );


      // ======================================
      // KOT NUMBER
      // ======================================
      const kotNumber =
        item.kot_number;


      // ======================================
      // CREATE KOT STATUS
      // ======================================
      if (
        !orderData.kotStatus[kotNumber]
      ) {

        orderData.kotStatus[kotNumber] = {

          total: 0,

          ready: 0

        };

      }


      // ======================================
      // TOTAL ITEMS IN KOT
      // ======================================
      orderData.kotStatus[kotNumber]
        .total++;


      // ======================================
      // READY ITEM
      // ======================================
      if (
        item.status === "ready"
      ) {

        orderData.readyItemCount++;


        orderData.kotStatus[kotNumber]
          .ready++;

      }

    }


    // ========================================
    // BUILD FINAL RESPONSE
    // ========================================
    const finalOrders =
      orders.map(
        order => {


          // ====================================
          // GET PRE-CALCULATED ORDER DATA
          // ====================================
          const itemData =
            orderDataMap.get(
              order.id
            );


          const activeItems =
            itemData?.items || [];


          const baseAmount =
            itemData?.baseAmount || 0;


          const activeItemCount =
            itemData?.activeItemCount || 0;


          const readyItemCount =
            itemData?.readyItemCount || 0;


          // ====================================
          // ALL ITEMS READY
          // ====================================
          const allItemsReady =

            activeItemCount > 0 &&

            activeItemCount ===
            readyItemCount;


          const kotStatus =
            itemData?.kotStatus || {};


          // ====================================
          // GST
          // ====================================
          const gstEnabled =
            Number(
              order.gst_enabled
            ) === 1;


          const gstRate =
            Number(
              order.gst_rate || 0
            );


          let gstAmount =
            Number(
              order.gst_amount || 0
            );


          let finalAmount =
            Number(
              order.final_amount
            );


          // ====================================
          // FALLBACK TOTAL
          // ====================================
          if (
            order.final_amount == null ||
            Number.isNaN(finalAmount)
          ) {

            if (gstEnabled) {

              gstAmount =
                (
                  baseAmount *
                  gstRate
                ) / 100;


              finalAmount =
                baseAmount +
                gstAmount;

            }

            else {

              gstAmount = 0;

              finalAmount =
                baseAmount;

            }

          }


          // ====================================
          // PAYMENT AMOUNTS
          // ====================================
          let cash =
            Number(
              order.cash_amount || 0
            );


          let upi =
            Number(
              order.upi_amount || 0
            );


          // ====================================
          // CASH PAYMENT
          // ====================================
          if (
            order.payment_type === "Cash"
          ) {

            cash =
              finalAmount;

            upi = 0;

          }


          // ====================================
          // UPI PAYMENT
          // ====================================
          else if (
            order.payment_type === "UPI"
          ) {

            cash = 0;

            upi =
              finalAmount;

          }


          // ====================================
          // FINAL ORDER
          // ====================================
          return {

            ...order,


            // ==================================
            // ORDER SOURCE
            // ==================================
            order_source:
              order.order_source || "POS",


            // ==================================
            // LOYALTY
            // ==================================
            reward_code:
              order.reward_code || null,

            reward_status:
              order.reward_status || null,


            // ==================================
            // TOTALS
            // ==================================
            total_amount:
              baseAmount,

            gst_amount:
              gstAmount,

            final_amount:
              finalAmount,

            gst_enabled:
              gstEnabled ? 1 : 0,

            gst_rate:
              gstRate,


            // ==================================
            // PAYMENT
            // ==================================
            cash_amount:
              cash,

            upi_amount:
              upi,


            // ==================================
            // ITEMS
            // ==================================
            items:
              activeItems,

            all_items_ready:
              allItemsReady,

            kot_status:
              kotStatus,


            // ==================================
            // ONLINE / QR ORDER
            // ==================================
            is_qr_order:
              order.order_source === "ONLINE"

          };

        }
      );


    // ========================================
    // RETURN RESPONSE
    // ========================================
    return c.json({

      orders:
        finalOrders

    });


  }

  catch (err) {

    console.error(
      "FOR PAYMENT ERROR:",
      err
    );


    return c.json({

      success: false,

      error:
        err.message

    }, 500);

  }

});

// =====================
// PAYMENT FINALIZE
// SHIFT BILL NUMBER + SPLIT + GST SAFE
// =====================

app.post("/orders/pay", async (c) => {

  try {

    // =====================================================
    // AUTH
    // =====================================================

    const payload =
      await authenticate(c);

    if (!payload) {

      return c.json({
        error: "Unauthorized"
      }, 401);

    }


    // =====================================================
    // REQUEST
    // =====================================================

    const {
      order_id
    } = await c.req.json();

    if (!order_id) {

      return c.json({
        error: "order_id required"
      }, 400);

    }


    // =====================================================
    // FETCH ORDER
    // =====================================================

    const order =
      await c.env.DB.prepare(`
        SELECT *
        FROM orders
        WHERE id = ?
        AND location_id = ?
        AND status != 'paid'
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


    // =====================================================
    // 🔥 ROLE PERMISSION
    // =====================================================

    const isQROrder =
      !!order.customer_mobile;

    if (
      payload.role === "waiter" &&
      !isQROrder &&
      order.user_id !== payload.user_id
    ) {

      return c.json({

        success: false,

        error:
          "Cannot finalize others order"

      }, 403);

    }


    // =====================================================
    // VALIDATION
    // =====================================================

    if (!order.money_collected) {

      return c.json({
        error:
          "Money not collected yet"
      }, 400);

    }

    if (!order.payment_type) {

      return c.json({
        error:
          "Payment type missing"
      }, 400);

    }

    if (order.status !== "ready") {

      return c.json({
        error:
          "Order not ready yet"
      }, 400);

    }


    // =====================================================
    // 🔥 VERIFY ORDER SHIFT
    // =====================================================

    if (!order.shift_id) {

      return c.json({
        error:
          "Order is not linked to a shift"
      }, 400);

    }


    const shift =
      await c.env.DB.prepare(`
        SELECT
          id,
          location_id,
          is_open,
          bill_counter
        FROM shifts
        WHERE id = ?
        AND location_id = ?
        LIMIT 1
      `)
      .bind(
        order.shift_id,
        payload.location_id
      )
      .first();

    if (!shift) {

      return c.json({
        error:
          "Shift not found for this order"
      }, 400);

    }

    if (Number(shift.is_open) !== 1) {

      return c.json({
        error:
          "Shift is closed"
      }, 400);

    }


    // =====================================================
    // SPLIT PAYMENT VALIDATION
    // =====================================================

    const finalAmount =
      Number(
        order.final_amount ??
        order.total_amount ??
        0
      );

    const cash =
      Number(
        order.cash_amount || 0
      );

    const upi =
      Number(
        order.upi_amount || 0
      );


    // Small floating-point tolerance
    const paymentDifference =
      Math.abs(
        (cash + upi) -
        finalAmount
      );


    // =====================================================
    // SPLIT
    // =====================================================

    if (
      order.payment_type === "Split"
    ) {

      if (
        paymentDifference > 0.01
      ) {

        return c.json({

          error:
            "Split payment mismatch at finalize"

        }, 400);

      }

    }


    // =====================================================
    // CASH
    // =====================================================

    if (
      order.payment_type === "Cash"
    ) {

      if (
        Math.abs(
          cash -
          finalAmount
        ) > 0.01
      ) {

        return c.json({
          error:
            "Invalid cash amount"
        }, 400);

      }

    }


    // =====================================================
    // UPI
    // =====================================================

    if (
      order.payment_type === "UPI"
    ) {

      if (
        Math.abs(
          upi -
          finalAmount
        ) > 0.01
      ) {

        return c.json({
          error:
            "Invalid UPI amount"
        }, 400);

      }

    }


    // =====================================================
    // 💰 FINANCIALS
    // =====================================================

    const totalFoodCost =
      Number(
        order.food_cost || 0
      );

    const saleAmount =
      finalAmount;

    const margin =
      Number(
        (
          saleAmount -
          totalFoodCost
        ).toFixed(2)
      );

    const marginPerc =
      saleAmount > 0

        ? Number(
            (
              (
                margin /
                saleAmount
              ) * 100
            ).toFixed(2)
          )

        : 0;


    // =====================================================
    // 🏷️ BRAND CODE
    // =====================================================

    let brandName =
      payload?.brand_name;

    if (!brandName) {

      const loc =
        await c.env.DB.prepare(`
          SELECT
            brand_name
          FROM locations
          WHERE id = ?
        `)
        .bind(
          payload.location_id
        )
        .first();

      brandName =
        loc?.brand_name ||
        "FS";
    }

    const brandCode =
      getBrandCode(
        brandName
      );


    // =====================================================
    // 🧾 GENERATE BILL NUMBER
    // =====================================================
    //
    // IMPORTANT:
    //
    // KOT number is NOT used here.
    //
    // Every NEW PAID ORDER increments
    // the shift's bill_counter.
    //
    // Example:
    //
    // Shift starts:
    // bill_counter = 0
    //
    // First paid order:
    // 0 → 1
    // STR-0001
    //
    // Second paid order:
    // 1 → 2
    // STR-0002
    //
    // Adding another KOT to an existing
    // order does NOT reach this code again
    // because the order is still the same
    // order and gets finalized only once.
    //
    // =====================================================

    const billCounterRow =
      await c.env.DB.prepare(`
        UPDATE shifts

        SET bill_counter =
          COALESCE(
            bill_counter,
            0
          ) + 1

        WHERE id = ?
        AND location_id = ?
        AND is_open = 1

        RETURNING
          bill_counter
      `)
      .bind(
        order.shift_id,
        payload.location_id
      )
      .first();


    if (!billCounterRow) {

      return c.json({

        error:
          "Unable to generate bill number. Shift may be closed."

      }, 400);

    }


    const billCounter =
      Number(
        billCounterRow.bill_counter
      );


    const billNumber =
      `${brandCode}-${String(
        billCounter
      ).padStart(4, "0")}`;


    console.log(
      "🧾 BILL GENERATED:",
      {
        order_id,
        shift_id:
          order.shift_id,
        bill_counter:
          billCounter,
        bill_number:
          billNumber,
        kot_number:
          order.kot_number
      }
    );


    // =====================================================
    // 💾 UPDATE ORDER
    // =====================================================

    await c.env.DB.prepare(`
      UPDATE orders

      SET
        status = 'paid',
        bill_number = ?,
        margin = ?,
        margin_percent = ?,
        paid_at =
          datetime(
            'now',
            '+5 hours',
            '+30 minutes'
          )

      WHERE id = ?
      AND location_id = ?
      AND status != 'paid'
    `)
    .bind(

      billNumber,

      margin,

      marginPerc,

      order_id,

      payload.location_id

    )
    .run();


    // =====================================================
    // 💾 UPDATE ORDER ITEMS
    // =====================================================

    await c.env.DB.prepare(`
      UPDATE order_items

      SET status = 'paid'

      WHERE order_id = ?

      AND status NOT IN (
        'cancelled',
        'wasted'
      )
    `)
    .bind(
      order_id
    )
    .run();


    // =====================================================
    // 🔥 LOYALTY HANDLING
    // =====================================================

    let customerId =
      order.loyalty_customer_id;


    // =====================================================
    // FIND CUSTOMER FROM MOBILE
    // =====================================================

    if (
      !customerId &&
      order.customer_mobile
    ) {

      const customer =
        await c.env.DB.prepare(`
          SELECT
            id
          FROM loyalty_customers
          WHERE mobile = ?
          AND location_id = ?
        `)
        .bind(
          order.customer_mobile,
          payload.location_id
        )
        .first();

      customerId =
        customer?.id;

    }


    // =====================================================
    // PROCESS LOYALTY
    // =====================================================

    if (customerId) {

      const customer =
        await c.env.DB.prepare(`
          SELECT
            reward_status,
            rewards_redeemed
          FROM loyalty_customers
          WHERE id = ?
        `)
        .bind(
          customerId
        )
        .first();


      const shouldReset =
        customer?.reward_status ===
          "available" ||

        customer?.reward_status ===
          "used";


      // ===================================================
      // UPDATE CUSTOMER
      // ===================================================

      await c.env.DB.prepare(`
        UPDATE loyalty_customers

        SET

          visits =
            CASE
              WHEN ? THEN 0
              ELSE visits
            END,

          reward_status =
            CASE
              WHEN ? THEN 'none'
              ELSE reward_status
            END,

          reward_code =
            CASE
              WHEN ? THEN NULL
              ELSE reward_code
            END,

          rewards_redeemed =
            CASE
              WHEN ?
              THEN
                COALESCE(
                  rewards_redeemed,
                  0
                ) + 1

              ELSE
                COALESCE(
                  rewards_redeemed,
                  0
                )
            END,

          reward_claimed_at =
            CASE
              WHEN ?
              THEN
                datetime(
                  'now',
                  '+5 hours',
                  '+30 minutes'
                )

              ELSE
                reward_claimed_at
            END,

          last_visit_at =
            datetime(
              'now',
              '+5 hours',
              '+30 minutes'
            )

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


      // ===================================================
      // REDEEM ACTIVE REWARD
      // ===================================================

      if (shouldReset) {

        await c.env.DB.prepare(`
          UPDATE loyalty_rewards

          SET
            status = 'redeemed',

            redeemed_at =
              datetime(
                'now',
                '+5 hours',
                '+30 minutes'
              )

          WHERE customer_id = ?
          AND status = 'active'
        `)
        .bind(
          customerId
        )
        .run();

      }

    }


    // =====================================================
    // ✅ RESPONSE
    // =====================================================

    return c.json({

      success: true,

      bill_number:
        billNumber,

      bill_counter:
        billCounter,

      shift_id:
        order.shift_id,

      final_amount:
        saleAmount,

      gst_amount:
        Number(
          order.gst_amount || 0
        ),

      payment_type:
        order.payment_type,

      cash_amount:
        cash,

      upi_amount:
        upi,

      food_cost:
        totalFoodCost,

      margin:
        margin,

      margin_perc:
        marginPerc

    });


  } catch (err) {

    console.error(
      "FINALIZE ERROR:",
      err
    );

    return c.json({

      error:
        err.message ||
        "Internal Server Error"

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
