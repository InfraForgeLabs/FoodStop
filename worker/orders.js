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



// =====================
// CREATE ORDER (SHIFT BASED RESET - CONCURRENCY SAFE)
// =====================
app.post("/orders/create", async (c) => {

  const payload = await authenticate(c);
  if (!payload)
    return c.json({ error: "Unauthorized" }, 401);

  try {

    // 1️⃣ Get open shift
    const shift = await c.env.DB.prepare(`
      SELECT id
      FROM shifts
      WHERE location_id = ?
      AND is_open = 1
      LIMIT 1
    `)
    .bind(payload.location_id)
    .first();

    if (!shift) {
      return c.json({
        success: false,
        error: "Shift is closed"
      }, 400);
    }

    const { items } = await c.req.json();

    if (!items || items.length === 0) {
      return c.json({ error: "Cart is empty" }, 400);
    }

    const total = items.reduce(
      (sum, item) => sum + (item.price * item.quantity),
      0
    );

    // =====================
    // 2️⃣ GENERATE KOT NUMBER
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

    const nextKot = kotUpdate.kot_counter;

    let orderId;

    // =====================
    // 3️⃣ INSERT ORDER (RETRY SAFE)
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
        payload.location_id,
        shift.id,
        nextKot,
        total
      )
      .run();

      orderId = result.meta.last_row_id;

    } catch (err) {

      if (err.message.includes("UNIQUE")) {

        console.log("KOT collision detected, retrying...");

        // retry once automatically
        return app.fetch(c.req);
      }

      throw err;
    }

    // =====================
    // 4️⃣ INSERT ORDER ITEMS
    // =====================

    const itemQueries = items.map(item =>
      c.env.DB.prepare(`
        INSERT INTO order_items (
          order_id,
          item_name,
          price,
          quantity
        )
        VALUES (?, ?, ?, ?)
      `)
      .bind(
        orderId,
        item.item_name,
        item.price,
        item.quantity
      )
    );

    await c.env.DB.batch(itemQueries);

    // =====================
    // 5️⃣ FORMAT ORDER NUMBER
    // =====================

    const location = await c.env.DB.prepare(`
      SELECT code
      FROM locations
      WHERE id = ?
    `)
    .bind(payload.location_id)
    .first();

    const locationCode = location?.code || "LOC";

    const formattedOrderNo =
      `FS-${locationCode}-${String(nextKot).padStart(4, "0")}`;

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

  const rows = await c.env.DB.prepare(`
    SELECT 
      o.*,
      oi.item_name,
      oi.quantity
    FROM orders o
    LEFT JOIN order_items oi
      ON oi.order_id = o.id
    WHERE o.location_id = ?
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
        customer_mobile: row.customer_mobile,   // ⭐ FIX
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
// MARK READY
// =====================
app.post("/orders/mark-ready", async (c) => {

  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const { order_id } = await c.req.json();

  await c.env.DB.prepare(`
    UPDATE orders
    SET status = 'ready'
    WHERE id = ?
    AND location_id = ?
  `)
  .bind(order_id, payload.location_id)
  .run();

  return c.json({ success: true });
});


// =====================
// PREVIEW DISCOUNT (LOYALTY + PROMO)
// =====================
app.post("/orders/preview-discount", async (c) => {

  try {

    const payload = await authenticate(c);
    if (!payload)
      return c.json({ error: "Unauthorized" }, 401);

    const { order_id, loyalty_code, promo_code } = await c.req.json();

    if (!order_id)
      return c.json({ error: "Missing order_id" }, 400);

    // =====================
    // FETCH ORDER
    // =====================

    const order = await c.env.DB.prepare(`
      SELECT total_amount
      FROM orders
      WHERE id = ?
      AND location_id = ?
      AND status != 'paid'
    `)
    .bind(order_id, payload.location_id)
    .first();

    if (!order)
      return c.json({ error: "Order not found" }, 404);

    const originalAmount = Number(order.total_amount || 0);

    let loyaltyDiscount = 0;
    let promoDiscount = 0;

    // =====================
    // LOYALTY PREVIEW
    // =====================

    if (loyalty_code) {

      const loyaltyCustomer = await c.env.DB.prepare(`
        SELECT id
        FROM loyalty_customers
        WHERE reward_code = ?
        AND reward_status = 'available'
      `)
      .bind(loyalty_code)
      .first();

      if (!loyaltyCustomer)
        return c.json({ error: "Invalid loyalty code" }, 400);

      const orderItems = await c.env.DB.prepare(`
        SELECT item_name, price
        FROM order_items
        WHERE order_id = ?
      `)
      .bind(order_id)
      .all();

      const classicItem = orderItems.results.find(
        i => i.item_name === "Classic Shawarma"
      );

      if (!classicItem)
        return c.json({ error: "Classic Shawarma not in order" }, 400);

      loyaltyDiscount = Number(classicItem.price || 0);
    }

    // =====================
    // PROMO PREVIEW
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
    // FINAL CALCULATION
    // =====================

    let finalAmount =
      originalAmount - loyaltyDiscount - promoDiscount;

    if (finalAmount < 0)
      finalAmount = 0;

    return c.json({
      success: true,
      original_amount: originalAmount,
      loyalty_discount: loyaltyDiscount,
      promo_discount: promoDiscount,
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
        i => i.item_name === "Classic Shawarma"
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
// PAYMENT FINALIZE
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
    // CALCULATE FOOD COST
    // =====================

    const items = await c.env.DB.prepare(`
      SELECT *
      FROM order_items
      WHERE order_id = ?
    `)
    .bind(order_id)
    .all();

    let totalFoodCost = 0;

    /* =====================
       FETCH MENU RECIPES ONCE
    ===================== */

    const menuRecipes = await c.env.DB.prepare(`
      SELECT item_name, recipe_id
      FROM menu_items
      WHERE location_id = ?
    `)
    .bind(payload.location_id)
    .all();

    const recipeMap = {};

    for (const m of menuRecipes.results) {
      recipeMap[m.item_name] = m.recipe_id;
    }

    /* =====================
       PROCESS ORDER ITEMS
    ===================== */

    for (const item of items.results) {

      const recipeId = recipeMap[item.item_name];

      if (!recipeId)
        continue;

      const cost = await processRecipe(
        c,
        recipeId,
        payload.location_id,
        item.quantity,
        "SALE",
        order_id
      );

      totalFoodCost += Number(cost || 0);
    }

    totalFoodCost = Number(totalFoodCost.toFixed(2));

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

    const billNumber =
      `FS-${locationCode}-${String(order.kot_number).padStart(4, "0")}`;

    await c.env.DB.prepare(`
      UPDATE orders
      SET status = 'paid',
          bill_number = ?,
          food_cost = ?,
          margin = ?,
          margin_percent = ?,
          paid_at = datetime('now', '+5 hours', '+30 minutes')
      WHERE id = ?
      AND location_id = ?
    `)
    .bind(
      billNumber,
      totalFoodCost,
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
