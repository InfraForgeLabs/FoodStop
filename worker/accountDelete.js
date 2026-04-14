import { Hono } from "hono";
import { authenticate } from "./auth.js";

const app = new Hono();

app.post("/account/delete", async (c) => {

  const payload = await authenticate(c);
  if (!payload) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const locationId = payload.location_id;

  try {

    // ======================
    // GET LOGO BEFORE DELETE
    // ======================

    const location = await c.env.DB.prepare(`
      SELECT logo_url FROM locations WHERE id = ?
    `).bind(locationId).first();

    // ======================
    // DELETE LOGO FROM R2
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
    // ORDERS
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
    // LOYALTY SYSTEM (ADDED)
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
    // PROMOTIONS (MISSING)
    // ======================

    await c.env.DB.prepare(`
      DELETE FROM promotions
      WHERE location_id = ?
    `).bind(locationId).run();

    // ======================
    // SESSIONS (ADDED)
    // ======================

    await c.env.DB.prepare(`
      DELETE FROM public_sessions
      WHERE location_id = ?
    `).bind(locationId).run();


    // ======================
    // SHIFTS
    // ======================

    await c.env.DB.prepare(`
      DELETE FROM shifts
      WHERE location_id = ?
    `).bind(locationId).run();


    // ======================
    // MENU
    // ======================

    await c.env.DB.prepare(`
      DELETE FROM menu_items
      WHERE location_id = ?
    `).bind(locationId).run();


    // ======================
    // PRODUCTION SYSTEM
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
    // INVENTORY SYSTEM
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
    // OVERHEAD EXPENSES
    // ======================

    await c.env.DB.prepare(`
      DELETE FROM overhead_expenses
      WHERE location_id = ?
    `).bind(locationId).run();


    // ======================
    // LOCATION (LAST)
    // ======================

    await c.env.DB.prepare(`
      DELETE FROM locations
      WHERE id = ?
    `).bind(locationId).run();


    return c.json({ success: true });

  } catch (err) {

    console.error("DELETE ACCOUNT ERROR:", err);

    return c.json({
      error: err.message
    }, 500);
  }

});

export default app;
