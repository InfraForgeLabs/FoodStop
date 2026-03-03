import { Hono } from "hono";
import { authenticate } from "./auth.js";
import { processRecipe } from "./inventory.js";

const app = new Hono();

/*
STATUS FLOW:
pending → Kitchen
ready   → Billing
paid    → Completed
*/


// =====================
// CREATE ORDER (NO STOCK DEDUCTION HERE)
// =====================
app.post("/orders/create", async (c) => {

  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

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
    return c.json({ success: false, error: "Shift is closed" }, 400);
  }

  const { items } = await c.req.json();
  if (!items || items.length === 0) {
    return c.json({ error: "Cart is empty" }, 400);
  }

  const last = await c.env.DB.prepare(`
    SELECT MAX(kot_sequence) as maxSeq
    FROM orders
    WHERE location_id = ?
    AND date(created_at) = date('now', '+5 hours', '+30 minutes')
  `)
  .bind(payload.location_id)
  .first();

  const nextSeq = (last?.maxSeq || 0) + 1;

  const total = items.reduce(
    (sum, item) => sum + (item.price * item.quantity),
    0
  );

  try {

    const result = await c.env.DB.prepare(`
      INSERT INTO orders (
        location_id,
        shift_id,
        kot_number,
        kot_sequence,
        total_amount,
        status,
        created_at,
        food_cost
      )
      VALUES (?, ?, ?, ?, ?, 'pending',
        datetime('now', '+5 hours', '+30 minutes'),
        0
      )
    `)
    .bind(
      payload.location_id,
      shift.id,
      nextSeq.toString(),
      nextSeq,
      total
    )
    .run();

    const orderId = result.meta.last_row_id;

    // 🔥 Only insert items (NO deduction here)
    for (const item of items) {
      await c.env.DB.prepare(`
        INSERT INTO order_items (
          order_id,
          item_name,
          price,
          quantity
        )
        VALUES (?, ?, ?, ?)
      `)
      .bind(orderId, item.item_name, item.price, item.quantity)
      .run();
    }

    return c.json({
      success: true,
      order_id: orderId,
      kot_number: nextSeq,
      total
    });

  } catch (err) {

    return c.json({
      success: false,
      error: err.message
    }, 400);
  }
});


// =====================
// GET TODAY ORDERS
// =====================
app.get("/orders/today", async (c) => {

  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const orders = await c.env.DB.prepare(`
    SELECT *
    FROM orders
    WHERE location_id = ?
    AND date(created_at) = date('now', '+5 hours', '+30 minutes')
    ORDER BY id DESC
  `)
  .bind(payload.location_id)
  .all();

  for (const order of orders.results) {
    const items = await c.env.DB.prepare(`
      SELECT item_name, quantity
      FROM order_items
      WHERE order_id = ?
    `)
    .bind(order.id)
    .all();

    order.items = items.results;
  }

  return c.json({ orders: orders.results });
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
// GET READY FOR BILLING
// =====================
app.get("/orders/for-payment", async (c) => {

  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const orders = await c.env.DB.prepare(`
    SELECT *
    FROM orders
    WHERE location_id = ?
    AND status = 'ready'
    ORDER BY id DESC
  `)
  .bind(payload.location_id)
  .all();

  return c.json({ orders: orders.results });
});


// =====================
// PAYMENT (FINAL SAFE + DEBUG)
// =====================
app.post("/orders/pay", async (c) => {

  console.log("---- PAYMENT START ----");

  try {

    const payload = await authenticate(c);
    if (!payload) {
      console.log("Auth failed");
      return c.json({ error: "Unauthorized" }, 401);
    }

    const { order_id, payment_type, loyalty_code, promo_code } =
      await c.req.json();

    console.log("Incoming:", {
      order_id,
      payment_type,
      loyalty_code,
      promo_code
    });

    const order = await c.env.DB.prepare(`
      SELECT *
      FROM orders
      WHERE id = ?
      AND location_id = ?
      AND status != 'paid'
    `)
    .bind(order_id, payload.location_id)
    .first();

    if (!order) {
      console.log("Order not found");
      return c.json({ error: "Order not found" }, 404);
    }

    const originalAmount = Number(order.total_amount || 0);

    // =====================
    // STOCK DEDUCTION
    // =====================

    const orderItems = await c.env.DB.prepare(`
      SELECT oi.*, m.recipe_id
      FROM order_items oi
      LEFT JOIN menu_items m
        ON m.location_id = ?
        AND m.item_name = oi.item_name
      WHERE oi.order_id = ?
    `)
    .bind(payload.location_id, order_id)
    .all();

    let totalFoodCost = 0;

    for (const item of orderItems.results || []) {

      if (!item.recipe_id) continue;

      const recipe = await c.env.DB.prepare(`
        SELECT output_quantity
        FROM production_recipes
        WHERE id = ?
        AND location_id = ?
      `)
      .bind(item.recipe_id, payload.location_id)
      .first();

      if (!recipe || !recipe.output_quantity) {
        console.warn("Invalid recipe:", item.recipe_id);
        continue;
      }

      const multiplier =
        Number(item.quantity) / Number(recipe.output_quantity);

      if (!isFinite(multiplier) || multiplier <= 0) {
        console.warn("Invalid multiplier:", multiplier);
        continue;
      }

      const cost = await processRecipe(
        c,
        item.recipe_id,
        payload.location_id,
        multiplier,
        "SALE",
        order_id
      );

      totalFoodCost += Number(cost || 0);
    }

    console.log("Total food cost:", totalFoodCost);

    // =====================
    // DISCOUNTS
    // =====================

    let loyaltyDiscount = 0;
    let promoDiscount = 0;

    let finalAmount = originalAmount - loyaltyDiscount - promoDiscount;
    if (finalAmount < 0) finalAmount = 0;

    const margin = finalAmount - totalFoodCost;
    const marginPercent =
      finalAmount > 0
        ? Math.round((margin / finalAmount) * 100)
        : 0;

    // =====================
    // BILL NUMBER
    // =====================

    const location = await c.env.DB.prepare(`
      SELECT code
      FROM locations
      WHERE id = ?
    `)
    .bind(payload.location_id)
    .first();

    const locationCode = location?.code || "LOC";

    const lastBill = await c.env.DB.prepare(`
      SELECT MAX(
        CAST(SUBSTR(bill_number, INSTR(bill_number, '-') + 1) AS INTEGER)
      ) as maxBill
      FROM orders
      WHERE location_id = ?
      AND bill_number IS NOT NULL
    `)
    .bind(payload.location_id)
    .first();

    let nextNumber = (lastBill?.maxBill || 0) + 1;
    const formattedNumber = String(nextNumber).padStart(4, "0");
    const nextBillNumber = `${locationCode}-${formattedNumber}`;

    console.log("Generated bill:", nextBillNumber);

    // =====================
    // FINAL UPDATE
    // =====================

    await c.env.DB.prepare(`
      UPDATE orders
      SET payment_type = ?,
          final_amount = ?,
          food_cost = ?,
          margin = ?,
          margin_percent = ?,
          bill_number = ?,
          status = 'paid',
          paid_at = datetime('now', '+5 hours', '+30 minutes')
      WHERE id = ?
      AND location_id = ?
    `)
    .bind(
      payment_type,
      finalAmount,
      totalFoodCost,
      margin,
      marginPercent,
      nextBillNumber,
      order_id,
      payload.location_id
    )
    .run();

    console.log("---- PAYMENT SUCCESS ----");

    return c.json({
      success: true,
      final_amount: finalAmount,
      bill_number: nextBillNumber
    });

  } catch (err) {

    console.error("🔥 PAYMENT CRASH:", err);
    return c.json({
      success: false,
      error: err.message
    }, 500);
  }
});

export default app;
