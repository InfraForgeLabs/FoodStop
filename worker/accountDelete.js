import { Hono } from "hono";
import { authenticate } from "./auth.js";
import { verifyPassword } from "./hash.js";

const app = new Hono();

app.post("/account/delete", async (c) => {

  // ======================
  // 🔐 AUTH CHECK
  // ======================
  const payload = await authenticate(c);
  if (!payload) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const locationId = payload.location_id;

  // ======================
  // 🔑 GET PASSWORD
  // ======================
  const body = await c.req.json();
  const password = body.password?.trim();

  if (!password) {
    return c.json({ error: "Password required" }, 400);
  }

  try {

    // ======================
    // 🔐 VERIFY PASSWORD
    // ======================
    const user = await c.env.DB.prepare(`
      SELECT password_hash 
      FROM locations 
      WHERE id = ?
    `).bind(locationId).first();

    if (!user) {
      return c.json({ error: "Account not found" }, 404);
    }

    const isValid = await verifyPassword(
      password,
      user.password_hash
    );

    if (!isValid) {
      return c.json({ error: "Invalid password" }, 401);
    }

    // ======================
    // 🖼 FETCH LOGO
    // ======================
    const location = await c.env.DB.prepare(`
      SELECT logo_url 
      FROM locations 
      WHERE id = ?
    `).bind(locationId).first();

    // ======================
    // ☁️ DELETE LOGO (R2)
    // ======================
    if (location?.logo_url) {
      try {
        const key = location.logo_url.split(".r2.dev/")[1];
        if (key) {
          await c.env.R2_BUCKET.delete(key);
        }
      } catch (e) {
        console.error("R2 DELETE ERROR:", e);
      }
    }

    // ======================
    // 🧾 ORDERS
    // ======================
    await c.env.DB.prepare(`
      DELETE FROM order_items
      WHERE order_id IN (
        SELECT id FROM orders WHERE location_id = ?
      )
    `).bind(locationId).run();

    await c.env.DB.prepare(`
      DELETE FROM orders 
      WHERE location_id = ?
    `).bind(locationId).run();

    // ======================
    // 🎁 LOYALTY
    // ======================
    await c.env.DB.prepare(`
      DELETE FROM loyalty_rewards
      WHERE customer_id IN (
        SELECT id FROM loyalty_customers WHERE location_id = ?
      )
    `).bind(locationId).run();

    await c.env.DB.prepare(`
      DELETE FROM loyalty_customers 
      WHERE location_id = ?
    `).bind(locationId).run();

    await c.env.DB.prepare(`
      DELETE FROM loyalty_configs 
      WHERE location_id = ?
    `).bind(locationId).run();

    // ======================
    // 📢 PROMOTIONS
    // ======================
    await c.env.DB.prepare(`
      DELETE FROM promotions 
      WHERE location_id = ?
    `).bind(locationId).run();

    // ======================
    // 🌐 SESSIONS
    // ======================
    await c.env.DB.prepare(`
      DELETE FROM public_sessions 
      WHERE location_id = ?
    `).bind(locationId).run();

    // ======================
    // 👨‍🍳 SHIFTS
    // ======================
    await c.env.DB.prepare(`
      DELETE FROM shifts 
      WHERE location_id = ?
    `).bind(locationId).run();

    // ======================
    // 🍽 MENU
    // ======================
    await c.env.DB.prepare(`
      DELETE FROM menu_items 
      WHERE location_id = ?
    `).bind(locationId).run();

    // ======================
    // 🏭 PRODUCTION
    // ======================
    await c.env.DB.prepare(`
      DELETE FROM production_ingredients 
      WHERE location_id = ?
    `).bind(locationId).run();

    await c.env.DB.prepare(`
      DELETE FROM production_recipes 
      WHERE location_id = ?
    `).bind(locationId).run();

    // ======================
    // 📦 INVENTORY
    // ======================
    await c.env.DB.prepare(`
      DELETE FROM inventory_movements 
      WHERE location_id = ?
    `).bind(locationId).run();

    await c.env.DB.prepare(`
      DELETE FROM inventory_purchases 
      WHERE location_id = ?
    `).bind(locationId).run();

    await c.env.DB.prepare(`
      DELETE FROM inventory_items 
      WHERE location_id = ?
    `).bind(locationId).run();

    // ======================
    // 💸 EXPENSES
    // ======================
    await c.env.DB.prepare(`
      DELETE FROM overhead_expenses 
      WHERE location_id = ?
    `).bind(locationId).run();

    // ======================
    // 🧾 AUDIT LOGS
    // ======================
    await c.env.DB.prepare(`
      DELETE FROM audit_logs 
      WHERE location_id = ?
    `).bind(locationId).run();

    // ======================
    // 👥 USERS
    // ======================
    await c.env.DB.prepare(`
      DELETE FROM users 
      WHERE location_id = ?
    `).bind(locationId).run();

    // ======================
    // 🧨 FINAL DELETE
    // ======================
    await c.env.DB.prepare(`
      DELETE FROM locations 
      WHERE id = ?
    `).bind(locationId).run();

    // ======================
    // ✅ SUCCESS
    // ======================
    return c.json({ success: true });

  } catch (err) {

    console.error("DELETE ACCOUNT ERROR:", err);

    return c.json({
      error: err.message
    }, 500);
  }
});

export default app;
