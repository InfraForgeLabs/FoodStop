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
// CREATE ORDER (STABLE + COMBO SUPPORT)
// =====================
app.post("/orders/create", async (c) => {

  const payload = await authenticate(c);

  if (!payload)
    return c.json({ error: "Unauthorized" }, 401);

  try {

    // =====================
    // 🔥 FIX: GET LOCATION ID FROM CODE
    // =====================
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

    // =====================
    // 1️⃣ GET OPEN SHIFT
    // =====================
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

    if (items.length === 0) {
      return c.json({ error: "Cart is empty" }, 400);
    }

    // =====================
    // 🔥 CALCULATE TOTAL
    // =====================
    const total = items.reduce(
      (sum, item) => sum + (Number(item.price || 0) * Number(item.quantity || 1)),
      0
    );

    // =====================
    // 2️⃣ GENERATE KOT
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

    let orderId;

    // =====================
    // 3️⃣ INSERT ORDER
    // =====================
    try {

      const result = await c.env.DB.prepare(`
        INSERT INTO orders (
          location_id,
          shift_id,
          kot_number,
          total_amount,
          status,
          created_at
        )
        VALUES (?, ?, ?, ?, 'pending',
          datetime('now', '+5 hours', '+30 minutes')
        )
      `)
      .bind(
        locationId,
        shift.id,
        nextKot,
        total
      )
      .run();

      orderId = Number(result.meta.last_row_id);

    } catch (err) {

      if (err.message.includes("UNIQUE")) {
        console.log("KOT collision, retrying...");
        return app.fetch(c.req);
      }

      throw err;
    }

    // =====================
    // 🔥 4️⃣ INSERT ITEMS (SAFE + COMBO)
    // =====================
    const queries = [];

    for (const item of items) {

      const itemName =
        (typeof item?.item_name === "string" && item.item_name.trim())
          ? item.item_name
          : (typeof item?.name === "string" ? item.name : "Item");

      const itemPrice = Number(item?.price || 0);
      const itemQty = Number(item?.quantity || 1);

      // 🔥 COMBO SUPPORT
      if (item?.combo_id && Array.isArray(item?.items)) {

        // main combo
        queries.push(
          c.env.DB.prepare(`
            INSERT INTO order_items (
              order_id,
              item_name,
              price,
              quantity
            )
            VALUES (?, ?, ?, ?)
          `).bind(
            orderId,
            itemName,
            itemPrice,
            itemQty
          )
        );

        // sub items
        for (const sub of item.items) {

          const subName =
            (typeof sub?.name === "string" ? sub.name : "Item");

          queries.push(
            c.env.DB.prepare(`
              INSERT INTO order_items (
                order_id,
                item_name,
                price,
                quantity
              )
              VALUES (?, ?, 0, ?)
            `).bind(
              orderId,
              "  ↳ " + subName,
              itemQty
            )
          );
        }

      }

      // 🔹 NORMAL ITEM
      else {

        queries.push(
          c.env.DB.prepare(`
            INSERT INTO order_items (
              order_id,
              item_name,
              price,
              quantity
            )
            VALUES (?, ?, ?, ?)
          `).bind(
            orderId,
            itemName,
            itemPrice,
            itemQty
          )
        );

      }

    }

    await c.env.DB.batch(queries);

    // =====================
    // 5️⃣ FORMAT ORDER NUMBER
    // =====================
    const brandCode = getBrandCode(payload.brand_name);

    const formattedOrderNo =
      `${brandCode}-${String(nextKot).padStart(4, "0")}`;

    return c.json({
      success: true,
      order_id: orderId,
      kot_number: nextKot,
      order_no: formattedOrderNo,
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
// CONFIRM QR ORDER
// =====================
app.post("/orders/confirm", async (c) => {

  const payload = await authenticate(c);
  if (!payload)
    return c.json({ error: "Unauthorized" }, 401);

  const { order_id } = await c.req.json();

  if (!order_id) {
    return c.json({ success:false, error:"Order ID required" },400);
  }

  const order = await c.env.DB.prepare(`
    SELECT id, customer_mobile, status
    FROM orders
    WHERE id = ?
    AND location_id = ?
  `)
  .bind(order_id, payload.location_id)
  .first();

  if (!order) {
    return c.json({ success:false, error:"Order not found" },404);
  }

  // Only QR orders can be confirmed
  if (!order.customer_mobile) {
    return c.json({
      success:false,
      error:"POS orders do not require confirmation"
    },400);
  }

  if (order.status !== "pending") {
    return c.json({
      success:false,
      error:"Order already confirmed"
    },400);
  }

  await c.env.DB.prepare(`
    UPDATE orders
    SET status = 'confirmed'
    WHERE id = ?
    AND location_id = ?
  `)
  .bind(order_id, payload.location_id)
  .run();

  return c.json({
    success:true,
    status:"confirmed"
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
// GET TODAY ORDERS (Optimized - No N+1)
// =====================
app.get("/orders/today", async (c) => {

  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  /* ===== AUTO CANCEL OLD QR ORDERS ===== */

  await c.env.DB.prepare(`
    UPDATE orders
    SET status = 'cancelled'
    WHERE location_id = ?
    AND status = 'pending'
    AND customer_mobile IS NOT NULL
    AND created_at < datetime('now','+5 hours','+30 minutes','-150 minutes')
  `)
  .bind(payload.location_id)
  .run();

  /* ===== FETCH ORDERS ===== */

  const rows = await c.env.DB.prepare(`
    SELECT 
      o.*,
      oi.item_name,
      oi.quantity
    FROM orders o
    LEFT JOIN order_items oi
      ON oi.order_id = o.id
    WHERE o.location_id = ?
    AND o.status != 'cancelled'
    AND date(o.created_at) = date('now', '+5 hours', '+30 minutes')
    ORDER BY o.id DESC
  `)
  .bind(payload.location_id)
  .all();

  const groupedOrders = {};

  for (const row of rows.results) {

    if (!groupedOrders[row.id]) {

      groupedOrders[row.id] = {
        id: row.id,
        location_id: row.location_id,
        shift_id: row.shift_id,
        kot_number: row.kot_number,
        kot_sequence: row.kot_sequence,
        total_amount: row.total_amount,
        status: row.status,
        created_at: row.created_at,
        food_cost: row.food_cost,
        customer_mobile: row.customer_mobile,
        items: []
      };

    }

    if (row.item_name) {

      groupedOrders[row.id].items.push({
        item_name: row.item_name,
        quantity: row.quantity
      });

    }

  }

  return c.json({
    orders: Object.values(groupedOrders)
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
// MARK READY (WITH DETAILED INVENTORY LOGS)
// =====================
app.post("/orders/mark-ready", async (c) => {

  const payload = await authenticate(c);
  if (!payload)
    return c.json({ error: "Unauthorized" }, 401);

  const { order_id } = await c.req.json();

  console.log("\n====================");
  console.log("🔥 MARK READY START");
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

  if (order.status === "ready") {
    console.log("⚠️ Already marked ready:", order_id);
    return c.json({ success: true });
  }

  // =====================
  // GET ORDER ITEMS
  // =====================
  const items = await c.env.DB.prepare(`
    SELECT *
    FROM order_items
    WHERE order_id = ?
  `)
  .bind(order_id)
  .all();

  console.log("🧾 ORDER ITEMS:", items.results.length);

  let totalFoodCost = 0;

  // =====================
  // PROCESS ITEMS
  // =====================
  for (const item of items.results) {

    let cleanName = String(item.item_name || "").trim();

    console.log("\n➡️ Processing Item:", cleanName, "| Qty:", item.quantity);

    // 🚫 SKIP COMBO SUB ITEMS
    if (
      cleanName.startsWith("↳") ||
      cleanName.startsWith("  ↳")
    ) {
      console.log("⏭️ Skipping combo sub-item");
      continue;
    }

    cleanName = cleanName.replace(/^↳\s*/, "").trim();

    // =====================
    // GET MENU ITEM
    // =====================
    const menuItem = await c.env.DB.prepare(`
      SELECT id, recipe_id, combo_items
      FROM menu_items
      WHERE item_name = ?
      AND location_id = ?
    `)
    .bind(cleanName, payload.location_id)
    .first();

    if (!menuItem) {
      console.warn("⚠️ Menu item not found for:", cleanName);
      continue;
    }

    // =====================
    // 🔥 COMBO ITEM
    // =====================
    if (menuItem.combo_items) {

      console.log("🔥 COMBO DETECTED:", cleanName);

      let comboIds = [];

      try {
        comboIds = JSON.parse(menuItem.combo_items);
      } catch {
        console.log("❌ Failed to parse combo_items");
        continue;
      }

      if (!Array.isArray(comboIds) || comboIds.length === 0) {
        console.log("⚠️ Empty combo items");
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

        console.log("   ↳ Sub Item:", comboItem.item_name);

        if (!comboItem.recipe_id) {
          console.log("     ⚠️ No recipe_id, skipping");
          continue;
        }

        console.log("     🔧 Recipe ID:", comboItem.recipe_id);
        console.log("     📦 Deduct Qty:", item.quantity);

        const cost = await processRecipe(
          c,
          comboItem.recipe_id,
          payload.location_id,
          Number(item.quantity || 1),
          "SALE",
          order_id
        );

        console.log("     💰 Cost:", cost);

        totalFoodCost += Number(cost || 0);
      }

    }

    // =====================
    // 🔹 NORMAL ITEM
    // =====================
    else if (menuItem.recipe_id) {

      console.log("🔹 NORMAL ITEM:", cleanName);
      console.log("   🔧 Recipe ID:", menuItem.recipe_id);
      console.log("   📦 Deduct Qty:", item.quantity);

      const cost = await processRecipe(
        c,
        menuItem.recipe_id,
        payload.location_id,
        Number(item.quantity || 1),
        "SALE",
        order_id
      );

      console.log("   💰 Cost:", cost);

      totalFoodCost += Number(cost || 0);
    }

  }

  totalFoodCost = Number(totalFoodCost.toFixed(2));

  console.log("\n💵 TOTAL FOOD COST:", totalFoodCost);
  console.log("====================\n");

  // =====================
  // UPDATE ORDER
  // =====================
  await c.env.DB.prepare(`
    UPDATE orders
    SET status = 'ready',
        food_cost = ?
    WHERE id = ?
    AND location_id = ?
  `)
  .bind(totalFoodCost, order_id, payload.location_id)
  .run();

  console.log("✅ ORDER MARKED READY");

  return c.json({
    success: true,
    food_cost: totalFoodCost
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

    // 🔥 B2G1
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

      let totalFree = 0;

      for (const item of orderItems) {

        const qty = Number(item.quantity || 0);
        const price = Number(item.price || 0);

        console.log("🧪 ITEM:", {
          name: item.item_name,
          qty,
          price
        });

        if (qty >= 3) {

          const freeQty = Math.floor(qty / 3);
          const discount = freeQty * price;

          totalFree += discount;

          console.log("🎁 B2G1 APPLIED:", {
            freeQty,
            discount
          });
        }
      }

      promoDiscount = totalFree;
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
// COLLECT PAYMENT (FINAL - FULL + HISTORY + DEBUG)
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
    console.log("❌ ORDER NOT FOUND");
    return c.json({ error: "Order not found" });
  }

  const base = order.final_amount ?? order.total_amount;
  const points = order.points_discount || 0;

  let loyaltyDiscount = 0;
  let promoDiscount = 0;

  let loyaltyApplied = false;
  let customerId = null;

  console.log("📊 ORDER BASE:", { base, points });

  // =====================
  // 🎁 LOYALTY
  // =====================
  if (loyalty_code) {

    console.log("🎁 LOYALTY CHECK START");

    const config = await DB.prepare(`
      SELECT reward_item_name
      FROM loyalty_configs
      WHERE location_id = ?
    `)
      .bind(payload.location_id)
      .first();

    const customer = await DB.prepare(`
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

    customerId = customer.id;

    const rewardItem = config?.reward_item_name?.trim();

    if (!rewardItem) {
      console.log("❌ reward_item_name missing");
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

        console.log("✅ LOYALTY APPLIED:", loyaltyDiscount);
        break;
      }
    }

    // mark used
    if (loyaltyApplied) {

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

      console.log("🧾 LOYALTY CONSUMED");
    }
  }

  // =====================
  // 🏷️ PROMO
  // =====================
  if (promo_code) {

    console.log("🏷️ PROMO CHECK:", promo_code);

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

      // 🔥 B2G1
      if (promo.discount_type === "b2g1") {

        console.log("🎯 B2G1 START");

        const items = await DB.prepare(`
          SELECT item_name, price, quantity
          FROM order_items
          WHERE order_id = ?
        `)
          .bind(order_id)
          .all();

        const orderItems = items.results || [];

        let totalFree = 0;

        for (const item of orderItems) {

          const qty = Number(item.quantity || 0);
          const price = Number(item.price || 0);

          if (qty >= 3) {

            const freeQty = Math.floor(qty / 3);
            const discount = freeQty * price;

            totalFree += discount;

            console.log("🎁 B2G1:", {
              item: item.item_name,
              freeQty,
              discount
            });
          }
        }

        promoDiscount = totalFree;
      }

      console.log("🏷️ PROMO APPLIED:", promoDiscount);

    } else {
      console.log("❌ INVALID PROMO");
    }
  }

  // =====================
  // 💰 FINAL
  // =====================
  const final = Math.max(
    base - loyaltyDiscount - promoDiscount,
    0
  );

  console.log("💰 FINAL:", {
    base,
    loyaltyDiscount,
    promoDiscount,
    final
  });

  // =====================
  // 💾 UPDATE ORDER
  // =====================
  await DB.prepare(`
    UPDATE orders
    SET money_collected = 1,
        payment_type = ?,
        final_amount = ?,
        promo_discount = ?,
        promo_code = ?
    WHERE id = ?
  `)
    .bind(
      payment_type,
      final,
      promoDiscount,
      promo_code || null,   // 🔥 THIS FIX
      order_id
    )
    .run();

  console.log("✅ ORDER UPDATED");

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
// GET FOR PAYMENT (FINAL FIXED)
// =====================
app.get("/orders/for-payment", async (c) => {

  const payload = await authenticate(c);
  if (!payload)
    return c.json({ error: "Unauthorized" }, 401);

  const orders = await c.env.DB.prepare(`
    SELECT 
           id,
           kot_number,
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
    AND status != 'paid'
    ORDER BY id DESC
  `)
  .bind(payload.location_id)
  .all();

  return c.json({ orders: orders.results });
});

// =====================
// PAYMENT FINALIZE (NO INVENTORY DEDUCTION)
// =====================
app.post("/orders/pay", async (c) => {
  try {

    const payload = await authenticate(c);
    if (!payload)
      return c.json({ error: "Unauthorized" }, 401);

    const { order_id } = await c.req.json();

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

    if (!order.money_collected)
      return c.json({ error: "Money not collected yet" }, 400);

    if (order.status !== "ready")
      return c.json({ error: "Order not ready yet" }, 400);

    // =====================
    // USE EXISTING FOOD COST
    // =====================

    const totalFoodCost = Number(order.food_cost || 0);

    const saleAmount = Number(order.final_amount ?? order.total_amount ?? 0);

    const margin = Number((saleAmount - totalFoodCost).toFixed(2));

    const marginPerc = saleAmount > 0
      ? Number(((margin / saleAmount) * 100).toFixed(2))
      : 0;

    // =====================
    // MARK PAID
    // =====================

    const location = await c.env.DB.prepare(`
      SELECT code
      FROM locations
      WHERE id = ?
    `)
    .bind(payload.location_id)
    .first();

    const locationCode = location?.code || "LOC";

    const brandCode = getBrandCode(payload.brand_name);

    const billNumber =
      `${brandCode}-${String(order.kot_number).padStart(4, "0")}`;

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
    // RESET LOYALTY IF REDEEMED
    // =====================

    if (order.loyalty_customer_id) {

      await c.env.DB.prepare(`
        UPDATE loyalty_customers
        SET visits = 0,
            reward_status = 'none',
            reward_code = NULL,
            last_visit_at = datetime('now', '+5 hours', '+30 minutes')
        WHERE id = ?
      `)
      .bind(order.loyalty_customer_id)
      .run();

      await c.env.DB.prepare(`
        UPDATE loyalty_rewards
        SET status = 'redeemed',
            redeemed_at = datetime('now', '+5 hours', '+30 minutes')
        WHERE customer_id = ?
        AND status = 'active'
      `)
      .bind(order.loyalty_customer_id)
      .run();
    }

    return c.json({
      success: true,
      bill_number: billNumber,
      final_amount: order.final_amount || order.total_amount,
      food_cost: totalFoodCost,
      margin,
      margin_perc: marginPerc
    });

  }
  catch (err) {

    console.error("FINALIZE ERROR:", err);

    return c.json({
      error: err.message
    }, 500);
  }
});

export default app;
