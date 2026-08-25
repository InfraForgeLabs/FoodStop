// =========================
// 🔥 SHARED DELETE LOGIC
// =========================

export async function deleteLocationData(env, locationId) {

  console.log(`🧨 STARTING LOCATION CLEANUP: ${locationId}`);

  // ======================
  // 🖼 DELETE LOGO (R2)
  // ======================

  const location = await env.DB.prepare(`
    SELECT logo_url
    FROM locations
    WHERE id = ?
  `).bind(locationId).first();

  if (location?.logo_url) {
    try {
      const key = location.logo_url?.split("/").pop();

      if (key) {
        await env.R2_BUCKET.delete(key);
        console.log(`🗑️ Deleted logo: ${key}`);
      }
    } catch (e) {
      console.error("R2 DELETE ERROR:", e);
    }
  }


  // ======================
  // 🧾 ORDERS
  // ======================
  // order_items does not necessarily have location_id,
  // so delete these BEFORE deleting orders.

  await env.DB.prepare(`
    DELETE FROM order_items
    WHERE order_id IN (
      SELECT id
      FROM orders
      WHERE location_id = ?
    )
  `).bind(locationId).run();

  console.log("🗑️ order_items");


  // ======================
  // 🎁 LOYALTY
  // ======================
  // loyalty_rewards references loyalty_customers,
  // so delete rewards BEFORE customers.

  await env.DB.prepare(`
    DELETE FROM loyalty_rewards
    WHERE customer_id IN (
      SELECT id
      FROM loyalty_customers
      WHERE location_id = ?
    )
  `).bind(locationId).run();

  console.log("🗑️ loyalty_rewards");


  // ======================
  // 🔍 FIND ALL TABLES
  // ======================
  // Automatically find EVERY table that contains
  // a location_id column.
  //
  // This means new tables added in the future that
  // contain location_id will also be cleaned up.

  const tables = await env.DB.prepare(`
    SELECT name
    FROM sqlite_master
    WHERE type = 'table'
      AND name NOT LIKE 'sqlite_%'
      AND name != 'locations'
      AND EXISTS (
        SELECT 1
        FROM pragma_table_info(sqlite_master.name)
        WHERE name = 'location_id'
      )
    ORDER BY name
  `).all();


  // ======================
  // 🧹 DELETE ALL
  // ======================
  // Delete everything belonging to this location
  // from every table containing location_id.

  for (const row of tables.results || []) {

    const tableName = row.name;

    if (!tableName) {
      continue;
    }

    try {

      // Table names come directly from sqlite_master,
      // not from user input.
      await env.DB.prepare(`
        DELETE FROM "${tableName}"
        WHERE location_id = ?
      `).bind(locationId).run();

      console.log(`🗑️ ${tableName}`);

    } catch (e) {

      console.error(
        `❌ FAILED TO DELETE FROM ${tableName}:`,
        e
      );

      // Stop the cleanup rather than silently leaving
      // location data behind.
      throw e;
    }
  }


  // ======================
  // 🧨 FINAL DELETE
  // ======================

  await env.DB.prepare(`
    DELETE FROM locations
    WHERE id = ?
  `).bind(locationId).run();

  console.log(`✅ LOCATION ${locationId} COMPLETELY DELETED`);
}
