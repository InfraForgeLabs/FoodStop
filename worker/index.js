import { Hono } from "hono";
import { sign, verify } from "hono/jwt";
import { verifyPassword } from "./hash.js";

const app = new Hono();

// =====================
// LOGIN
// =====================
app.post("/api/login", async (c) => {
  const { username, password } = await c.req.json();

  const location = await c.env.DB.prepare(
    "SELECT * FROM locations WHERE admin_username = ?"
  ).bind(username).first();

  if (!location) {
    return c.json({ error: "Invalid credentials" }, 401);
  }

  const isValid = await verifyPassword(password, location.password_hash);

  if (!isValid) {
    return c.json({ error: "Invalid credentials" }, 401);
  }

  const token = await sign(
    {
      location_id: location.id,
      exp: Math.floor(Date.now() / 1000) + (8 * 60 * 60)
    },
    c.env.JWT_SECRET
  );

  return c.json({ token });
});

// =====================
// AUTH HELPER
// =====================
async function authenticate(c) {
  const auth = c.req.header("Authorization");
  if (!auth) return null;

  const token = auth.split(" ")[1];

  try {
    return await verify(token, c.env.JWT_SECRET);
  } catch {
    return null;
  }
}

// =====================
// CREATE ORDER (KOT)
// =====================
app.post("/api/order/create", async (c) => {
  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const { items } = await c.req.json();

  const result = await c.env.DB.prepare(
    "INSERT INTO orders (location_id) VALUES (?)"
  ).bind(payload.location_id).run();

  const orderId = result.meta.last_row_id;

  for (const item of items) {
    await c.env.DB.prepare(
      "INSERT INTO order_items (order_id, item_name, quantity, price) VALUES (?, ?, ?, ?)"
    )
      .bind(orderId, item.name, item.qty, item.price)
      .run();
  }

  return c.json({ success: true });
});

// =====================
// REPORTS
// =====================
app.get("/api/reports", async (c) => {
  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const from = c.req.query("from");
  const to = c.req.query("to");

  const summary = await c.env.DB.prepare(`
    SELECT 
      COUNT(*) as total_orders,
      SUM(total_amount) as total_sales,
      SUM(CASE WHEN payment_type = 'Cash' THEN total_amount ELSE 0 END) as cash_total,
      SUM(CASE WHEN payment_type = 'UPI' THEN total_amount ELSE 0 END) as upi_total,
      SUM(loyalty_applied) as loyalty_used
    FROM orders
    WHERE location_id = ?
    AND status = 'paid'
    AND DATE(paid_at) BETWEEN ? AND ?
  `)
    .bind(payload.location_id, from, to)
    .first();

  const orders = await c.env.DB.prepare(`
    SELECT kot_number, bill_number, total_amount, payment_type, loyalty_applied, paid_at
    FROM orders
    WHERE location_id = ?
    AND status = 'paid'
    AND DATE(paid_at) BETWEEN ? AND ?
    ORDER BY paid_at DESC
  `)
    .bind(payload.location_id, from, to)
    .all();

  return c.json({
    summary,
    orders: orders.results
  });
});

export default app;
