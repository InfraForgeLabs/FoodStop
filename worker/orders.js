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
// PREVIEW DISCOUNT (LOYALTY + PROMO + POINTS + TIERS)
// =====================
app.post("/orders/preview-discount", async (c) => {

  try {

    const payload = await authenticate(c);
    if (!payload)
      return c.json({ error: "Unauthorized" }, 401);

    const { order_id, loyalty_code, promo_code, redeem_points } = await c.req.json();

    if (!order_id)
      return c.json({ error: "Missing order_id" }, 400);

    const locationId = payload.location_id;

    // =====================
    // FETCH ORDER
    // =====================
    const order = await c.env.DB.prepare(`
      SELECT total_amount, customer_mobile
      FROM orders
      WHERE id = ?
      AND location_id = ?
      AND status != 'paid'
    `)
    .bind(order_id, locationId)
    .first();

    if (!order)
      return c.json({ error: "Order not found" }, 404);

    const originalAmount = Number(order.total_amount || 0);
    const mobile = order.customer_mobile;

    let loyaltyDiscount = 0;
    let promoDiscount = 0;
    let pointsDiscount = 0;
    let tierDiscount = 0;

    // =====================
    // LOAD CONFIG
    // =====================
    const loyaltyConfig = await c.env.DB.prepare(`
      SELECT *
      FROM loyalty_configs
      WHERE location_id = ?
    `)
    .bind(locationId)
    .first();

    // =====================
    // CUSTOMER
    // =====================
    let customer = null;

    if (mobile) {
      customer = await c.env.DB.prepare(`
        SELECT *
        FROM loyalty_customers
        WHERE mobile = ?
        AND location_id = ?
      `)
      .bind(mobile, locationId)
      .first();
    }

    // =====================
    // 🔥 1. VISIT BASED (CODE)
    // =====================
    if (loyalty_code && loyaltyConfig?.type === "visit_based") {

      const loyaltyCustomer = await c.env.DB.prepare(`
        SELECT *
        FROM loyalty_customers
        WHERE reward_code = ?
        AND location_id = ?
        AND reward_status = 'available'
      `)
      .bind(loyalty_code, locationId)
      .first();

      if (!loyaltyCustomer)
        return c.json({ error: "Invalid loyalty code" }, 400);

      if (loyaltyConfig.reward_type === "discount") {
        loyaltyDiscount = Number(loyaltyConfig.reward_value || 0);
      }

      if (loyaltyConfig.reward_type === "free_item") {

        const orderItems = await c.env.DB.prepare(`
          SELECT item_name, price
          FROM order_items
          WHERE order_id = ?
        `)
        .bind(order_id)
        .all();

        const rewardItem = orderItems.results.find(
          i => i.item_name.toLowerCase().includes(
            String(loyaltyConfig.reward_value || "").toLowerCase()
          )
        );

        if (rewardItem) {
          loyaltyDiscount = Number(rewardItem.price || 0);
        }
      }
    }

    // =====================
    // 🔥 2. POINTS REDEMPTION
    // =====================
    if (redeem_points && customer && loyaltyConfig?.type === "points") {

      const availablePoints = customer.points || 0;

      const pointsToUse = Math.min(redeem_points, availablePoints);

      // Example: 1 point = ₹1
      pointsDiscount = pointsToUse;

    }

    // =====================
    // 🔥 3. TIER DISCOUNT (AUTO)
    // =====================
    if (customer && loyaltyConfig?.type === "tier") {

      const tier = await c.env.DB.prepare(`
        SELECT *
        FROM loyalty_tiers
        WHERE location_id = ?
        AND tier_name = ?
      `)
      .bind(locationId, customer.tier || "bronze")
      .first();

      if (tier) {

        if (tier.benefit_type === "percent") {
          tierDiscount = Math.round(originalAmount * tier.benefit_value / 100);
        }

        if (tier.benefit_type === "flat") {
          tierDiscount = Number(tier.benefit_value || 0);
        }
      }
    }

    // =====================
    // 🔥 4. PROMO
    // =====================
    if (promo_code) {

      const promo = await c.env.DB.prepare(`
        SELECT *
        FROM promotions
        WHERE code = ?
        AND location_id = ?
        AND is_active = 1
        AND valid_until >= datetime('now', '+5 hours', '+30 minutes')
      `)
      .bind(promo_code, locationId)
      .first();

      if (!promo)
        return c.json({ error: "Invalid promo code" }, 400);

      if (promo.discount_type === "flat") {
        promoDiscount = Number(promo.discount_value || 0);
      }

      if (promo.discount_type === "percent") {
        promoDiscount =
          Math.round(originalAmount * promo.discount_value / 100);
      }
    }

    // =====================
    // FINAL CALCULATION
    // =====================
    let finalAmount =
      originalAmount
      - loyaltyDiscount
      - promoDiscount
      - pointsDiscount
      - tierDiscount;

    if (finalAmount < 0)
      finalAmount = 0;

    return c.json({
      success: true,
      original_amount: originalAmount,
      loyalty_discount: loyaltyDiscount,
      promo_discount: promoDiscount,
      points_discount: pointsDiscount,
      tier_discount: tierDiscount,
      final_amount: finalAmount
    });

  } catch (err) {

    console.error("PREVIEW DISCOUNT ERROR:", err);

    return c.json({
      success: false,
      error: err.message
    }, 500);

  }

});

// =====================
// COLLECT PAYMENT
// =====================
app.post("/orders/collect-money", async (c) => {

  try {

    const payload = await authenticate(c);
    if (!payload)
      return c.json({ error: "Unauthorized" }, 401);

    const { order_id, payment_type, loyalty_code, promo_code } = await c.req.json();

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

    if (order.money_collected)
      return c.json({ error: "Payment already collected" }, 400);

    let originalAmount = Number(order.total_amount || 0);

    let loyaltyDiscount = 0;
    let promoDiscount = 0;

    let loyaltyCustomer = null;

    // =====================
    // LOYALTY REDEMPTION
    // =====================
    if (loyalty_code) {

      loyaltyCustomer = await c.env.DB.prepare(`
        SELECT *
        FROM loyalty_customers
        WHERE reward_code = ?
        AND reward_status = 'available'
      `)
      .bind(loyalty_code)
      .first();

      if (!loyaltyCustomer)
        return c.json({ error: "Invalid loyalty code" }, 400);

      const orderItems = await c.env.DB.prepare(`
        SELECT *
        FROM order_items
        WHERE order_id = ?
      `)
      .bind(order_id)
      .all();

      const classicItem = orderItems.results.find(
        i => i.item_name.toLowerCase().includes("classic shawarma")
      );

      if (!classicItem)
        return c.json({ error: "Classic Shawarma not in order" }, 400);

      loyaltyDiscount = Number(classicItem.price || 0);
    }

    // =====================
    // PROMO CODE
    // =====================

    if (promo_code) {

      const promo = await c.env.DB.prepare(`
        SELECT *
        FROM promotions
        WHERE code = ?
        AND is_active = 1
        AND valid_until >= datetime('now', '+5 hours', '+30 minutes')
      `)
      .bind(promo_code)
      .first();

      if (!promo)
        return c.json({ error: "Invalid promo code" }, 400);

      // =====================
      // FLAT DISCOUNT
      // =====================

      if (promo.discount_type === "flat") {

        promoDiscount = Number(promo.discount_value || 0);

      }

      // =====================
      // PERCENT DISCOUNT
      // =====================

      if (promo.discount_type === "percent") {

        promoDiscount =
          Math.round(originalAmount * promo.discount_value / 100);

      }

      // =====================
      // BUY 2 GET 1 SHAWARMA
      // =====================

      if (promo.discount_type === "b2g1") {

        const orderItems = await c.env.DB.prepare(`
          SELECT item_name, price, quantity
          FROM order_items
          WHERE order_id = ?
        `)
        .bind(order_id)
        .all();

        let shawarmas = [];

        for (const item of orderItems.results) {

          if (item.item_name.toLowerCase().includes("shawarma")) {

            for (let i = 0; i < item.quantity; i++) {
              shawarmas.push(Number(item.price));
            }

          }

        }

        if (shawarmas.length >= 3) {

          shawarmas.sort((a, b) => a - b);

          const freeCount = Math.floor(shawarmas.length / 3);

          for (let i = 0; i < freeCount; i++) {
            promoDiscount += shawarmas[i];
          }

        }

      }

    }

    // =====================
    // FINAL AMOUNT
    // =====================

    let finalAmount =
      originalAmount - loyaltyDiscount - promoDiscount;

    if (finalAmount < 0)
      finalAmount = 0;

    // =====================
    // UPDATE ORDER
    // =====================

    await c.env.DB.prepare(`
      UPDATE orders
      SET money_collected = 1,
          payment_type = ?,
          final_amount = ?,
          loyalty_discount = ?,
          promo_discount = ?,
          promo_code = ?,
          loyalty_customer_id = ?
      WHERE id = ?
      AND location_id = ?
    `)
    .bind(
      payment_type,
      finalAmount,
      loyaltyDiscount,
      promoDiscount,
      promo_code || null,
      loyaltyCustomer ? loyaltyCustomer.id : null,
      order_id,
      payload.location_id
    )
    .run();

    return c.json({
      success: true,
      original_amount: originalAmount,
      loyalty_discount: loyaltyDiscount,
      promo_discount: promoDiscount,
      final_amount: finalAmount
    });

  } catch (err) {

    console.error("COLLECT MONEY ERROR:", err);

    return c.json({ error: err.message }, 500);
  }
});

// =====================
// GET FOR PAYMENT
// =====================
app.get("/orders/for-payment", async (c) => {

  const payload = await authenticate(c);
  if (!payload)
    return c.json({ error: "Unauthorized" }, 401);

  const orders = await c.env.DB.prepare(`
    SELECT id,
           kot_number,
           total_amount,
           final_amount,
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
