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
    // LOYALTY (global table)
    // ======================

    await c.env.DB.prepare(`
      DELETE FROM loyalty_customers
    `).run();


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
