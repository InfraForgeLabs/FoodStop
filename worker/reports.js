import { Hono } from "hono";
import { authenticate } from "./auth.js";

const app = new Hono();

// =====================
// REPORTS (PAID ORDERS)
// =====================
app.get("/reports", async (c) => {

  const payload = await authenticate(c);
  if (!payload) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  let from = c.req.query("from");
  let to = c.req.query("to");

  // =====================
  // DEFAULT TO TODAY (IST SAFE)
  // =====================
  if (!from || !to) {
    const today = new Date().toLocaleDateString("en-CA", {
      timeZone: "Asia/Kolkata"
    });
    from = today;
    to = today;
  }

  try {

    // =====================
    // SUMMARY QUERY
    // =====================
    const summary = await c.env.DB.prepare(`
      SELECT 
        COUNT(*) as total_orders,
        COALESCE(SUM(final_amount), 0) as total_sales,
        COALESCE(SUM(food_cost), 0) as total_food_cost,
        COALESCE(SUM(final_amount - food_cost), 0) as gross_profit,
        COALESCE(SUM(CASE WHEN payment_type = 'Cash' THEN final_amount ELSE 0 END), 0) as cash_total,
        COALESCE(SUM(CASE WHEN payment_type = 'UPI' THEN final_amount ELSE 0 END), 0) as upi_total,
        COUNT(CASE WHEN loyalty_discount > 0 THEN 1 END) as loyalty_used,
        COUNT(CASE WHEN promo_discount > 0 THEN 1 END) as promo_used,

        COALESCE(SUM(loyalty_discount),0) as total_loyalty_discount,
        COALESCE(SUM(promo_discount),0) as total_promo_discount
      FROM orders
      WHERE location_id = ?
      AND status = 'paid'
      AND paid_at IS NOT NULL
      AND DATE(paid_at) BETWEEN ? AND ?
    `)
      .bind(payload.location_id, from, to)
      .first();

    const totalSales = Number(summary?.total_sales || 0);
    const totalFoodCost = Number(summary?.total_food_cost || 0);
    const grossProfit = Number(summary?.gross_profit || 0);

    const foodCostPercent =
      totalSales > 0
        ? ((totalFoodCost / totalSales) * 100).toFixed(2)
        : 0;

    const grossMarginPercent =
      totalSales > 0
        ? ((grossProfit / totalSales) * 100).toFixed(2)
        : 0;

    // =====================
    // OVERHEAD QUERY (ADDED)
    // =====================
    const overhead = await c.env.DB.prepare(`
      SELECT COALESCE(SUM(amount),0) as total_overheads
      FROM overhead_expenses
      WHERE location_id = ?
      AND expense_date BETWEEN ? AND ?
    `)
      .bind(payload.location_id, from, to)
      .first();

    const totalOverheads = Number(overhead?.total_overheads || 0);

    // =====================
    // ORDERS LIST
    // =====================
    const orders = await c.env.DB.prepare(`
      SELECT 
        id,
        bill_number,
        kot_number,
        final_amount as total_amount,
        food_cost,
        (final_amount - food_cost) as profit,
        payment_type,
        loyalty_discount,
        promo_discount,
        paid_at
      FROM orders
      WHERE location_id = ?
      AND status = 'paid'
      AND paid_at IS NOT NULL
      AND DATE(paid_at) BETWEEN ? AND ?
      ORDER BY paid_at DESC
    `)
      .bind(payload.location_id, from, to)
      .all();

    return c.json({
      success: true,
      summary: {
        total_orders: summary?.total_orders || 0,
        total_sales: totalSales,
        total_food_cost: totalFoodCost,
        gross_profit: grossProfit,
        food_cost_percent: foodCostPercent,
        gross_margin_percent: grossMarginPercent,
        cash_total: summary?.cash_total || 0,
        upi_total: summary?.upi_total || 0,
        loyalty_used: summary?.loyalty_used || 0,
        promo_used: summary?.promo_used || 0,

        total_loyalty_discount: summary?.total_loyalty_discount || 0,
        total_promo_discount: summary?.total_promo_discount || 0,

        total_overheads: totalOverheads
      },
      orders: orders?.results || []
    });

  } catch (err) {

    console.error("REPORT ERROR:", err);

    return c.json({
      error: "Report generation failed"
    }, 500);
  }

});

export default app;
