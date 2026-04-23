// =========================
// 🔥 SHARED DELETE LOGIC
// =========================

export async function deleteLocationData(env, locationId) {

  // ======================
  // 🖼 DELETE LOGO (R2)
  // ======================
  const location = await env.DB.prepare(`
    SELECT logo_url FROM locations WHERE id = ?
  `).bind(locationId).first();

  if (location?.logo_url) {
    try {
      const key = location.logo_url?.split("/").pop();
      if (key) {
        await env.R2_BUCKET.delete(key);
      }
    } catch (e) {
      console.error("R2 DELETE ERROR:", e);
    }
  }

  // ======================
  // 🧾 ORDERS
  // ======================
  await env.DB.prepare(`
    DELETE FROM order_items
    WHERE order_id IN (
      SELECT id FROM orders WHERE location_id = ?
    )
  `).bind(locationId).run();

  await env.DB.prepare(`DELETE FROM orders WHERE location_id = ?`).bind(locationId).run();

  // ======================
  // 🎁 LOYALTY
  // ======================
  await env.DB.prepare(`
    DELETE FROM loyalty_rewards
    WHERE customer_id IN (
      SELECT id FROM loyalty_customers WHERE location_id = ?
    )
  `).bind(locationId).run();

  await env.DB.prepare(`DELETE FROM loyalty_customers WHERE location_id = ?`).bind(locationId).run();
  await env.DB.prepare(`DELETE FROM loyalty_configs WHERE location_id = ?`).bind(locationId).run();

  // ======================
  // 📢 PROMOTIONS
  // ======================
  await env.DB.prepare(`DELETE FROM promotions WHERE location_id = ?`).bind(locationId).run();

  // ======================
  // 🌐 SESSIONS
  // ======================
  await env.DB.prepare(`DELETE FROM public_sessions WHERE location_id = ?`).bind(locationId).run();

  // ======================
  // 👨‍🍳 SHIFTS
  // ======================
  await env.DB.prepare(`DELETE FROM shifts WHERE location_id = ?`).bind(locationId).run();

  // ======================
  // 🍽 MENU
  // ======================
  await env.DB.prepare(`DELETE FROM menu_items WHERE location_id = ?`).bind(locationId).run();

  // ======================
  // 🏭 PRODUCTION
  // ======================
  await env.DB.prepare(`DELETE FROM production_ingredients WHERE location_id = ?`).bind(locationId).run();
  await env.DB.prepare(`DELETE FROM production_recipes WHERE location_id = ?`).bind(locationId).run();

  // ======================
  // 📦 INVENTORY
  // ======================
  await env.DB.prepare(`DELETE FROM inventory_movements WHERE location_id = ?`).bind(locationId).run();
  await env.DB.prepare(`DELETE FROM inventory_purchases WHERE location_id = ?`).bind(locationId).run();
  await env.DB.prepare(`DELETE FROM inventory_items WHERE location_id = ?`).bind(locationId).run();

  // ======================
  // 💸 EXPENSES
  // ======================
  await env.DB.prepare(`DELETE FROM overhead_expenses WHERE location_id = ?`).bind(locationId).run();

  // ======================
  // 🧾 AUDIT
  // ======================
  await env.DB.prepare(`DELETE FROM audit_logs WHERE location_id = ?`).bind(locationId).run();

  // ======================
  // 👥 USERS
  // ======================
  await env.DB.prepare(`DELETE FROM users WHERE location_id = ?`).bind(locationId).run();

  // ======================
  // 🧨 FINAL DELETE
  // ======================
  await env.DB.prepare(`DELETE FROM locations WHERE id = ?`).bind(locationId).run();
}
