import { Hono } from "hono";
import { authenticate } from "./auth.js";

const app = new Hono();


// =====================
// GET MENU ITEMS (SAFE + COMBO SUPPORT)
// =====================
app.get("/menu", async (c) => {

  const payload = await authenticate(c);
  if (!payload) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  try {

    const result = await c.env.DB.prepare(`
      SELECT
        m.id,
        m.item_name,
        m.price,
        m.section,
        m.group_name,   -- ✅ ADDED
        m.is_active,
        m.recipe_id,
        m.combo_items,

        r.name as recipe_name,

        IFNULL(r.calculated_cost_per_unit, 0) as cost_per_unit,

        (m.price - IFNULL(r.calculated_cost_per_unit, 0)) as margin,

        CASE 
          WHEN m.price > 0 THEN 
            ROUND(
              ((m.price - IFNULL(r.calculated_cost_per_unit, 0)) / m.price) * 100
            )
          ELSE 0
        END as margin_percent

      FROM menu_items m

      LEFT JOIN production_recipes r
        ON m.recipe_id = r.id
        AND m.location_id = r.location_id

      WHERE m.location_id = ?

      ORDER BY m.id DESC
    `)
    .bind(payload.location_id)
    .all();

    const items = result.results || [];

    // =====================
    // PROCESS COMBOS
    // =====================
    for (const item of items) {

      if (!item.combo_items) {
        item.combo_items = null;
        continue;
      }

      let comboIds = [];

      try {
        comboIds = JSON.parse(item.combo_items);
      } catch {
        item.combo_items = [];
        continue;
      }

      if (!Array.isArray(comboIds) || comboIds.length === 0) {
        item.combo_items = [];
        continue;
      }

      const placeholders = comboIds.map(() => "?").join(",");

      // 🔥 FETCH COMBO ITEMS
      let comboRows = { results: [] };

      try {

        comboRows = await c.env.DB.prepare(`
          SELECT id, item_name, price
          FROM menu_items
          WHERE id IN (${placeholders})
          AND location_id = ?
        `)
        .bind(...comboIds, payload.location_id)
        .all();

      } catch (err) {

        console.error("COMBO FETCH ERROR:", err);
        item.combo_items = [];
        continue;
      }

      item.combo_items = comboRows.results || [];

      // 🔥 CALCULATE COMBO COST
      let comboCostRow = { cost: 0 };

      try {

        comboCostRow = await c.env.DB.prepare(`
          SELECT 
            SUM(IFNULL(r.calculated_cost_per_unit,0)) as cost
          FROM menu_items m
          LEFT JOIN production_recipes r
            ON m.recipe_id = r.id
          WHERE m.id IN (${placeholders})
          AND m.location_id = ?
        `)
        .bind(...comboIds, payload.location_id)
        .first();

      } catch (err) {

        console.error("COMBO COST ERROR:", err);
      }

      const cost = Number(comboCostRow?.cost || 0);

      item.cost_per_unit = cost;
      item.margin = item.price - cost;

      item.margin_percent =
        item.price > 0
          ? Math.round((item.margin / item.price) * 100)
          : 0;
    }

    return c.json({ items });

  } catch (err) {

    console.error("MENU API ERROR:", err);

    return c.json({
      error: "Failed to load menu",
      details: err.message
    }, 500);
  }

});

// =====================
// ADD MENU ITEM (UPDATED WITH GROUP_NAME)
// =====================
app.post("/menu/add", async (c) => {

  const payload = await authenticate(c);
  if (!payload) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  let { name, price, section, recipe_id, combo_items } = await c.req.json();

  name = name?.trim();
  price = Number(price);

  if (!name || !price || !section) {
    return c.json({ error: "Missing required fields" }, 400);
  }

  // =====================
  // ✅ AUTO GROUP NAME (FINAL FIX)
  // =====================
  let group_name = null;

  if (name.includes("(")) {
    const match = name.match(/^(.+?)\s*\(/);
    if (match) {
      group_name = match[1].trim();
    }
  }

  // =====================
  // VALIDATE RECIPE
  // =====================
  if (recipe_id) {

    const recipe = await c.env.DB.prepare(`
      SELECT id
      FROM production_recipes
      WHERE id = ?
      AND location_id = ?
      AND recipe_type = 'final'
    `)
    .bind(recipe_id, payload.location_id)
    .first();

    if (!recipe) {
      return c.json({ error: "Invalid final recipe selected" }, 400);
    }

  }

  // =====================
  // VALIDATE COMBO ITEMS
  // =====================
  if (combo_items) {

    if (!Array.isArray(combo_items)) {
      return c.json({ error: "combo_items must be an array" }, 400);
    }

    if (combo_items.length === 0) {
      combo_items = null;
    }

    // combo cannot have recipe
    recipe_id = null;

  }

  // =====================
  // INSERT MENU ITEM (UPDATED)
  // =====================
  await c.env.DB.prepare(`
    INSERT INTO menu_items (
      location_id,
      item_name,
      price,
      section,
      group_name,   -- ✅ ADDED
      recipe_id,
      combo_items,
      is_active,
      created_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, 1,
      datetime('now', '+5 hours', '+30 minutes')
    )
  `)
  .bind(
    payload.location_id,
    name,
    price,
    section,
    group_name,   // ✅ ADDED
    recipe_id || null,
    combo_items ? JSON.stringify(combo_items) : null
  )
  .run();

  return c.json({ success: true });

});

// =====================
// UPDATE MENU ITEM
// =====================
app.post("/menu/update", async (c) => {

  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const { id, name, price, section, recipe_id } = await c.req.json();

  if (!id || !name || typeof price !== "number") {
    return c.json({ error: "Invalid input data" }, 400);
  }

  if (recipe_id) {
    const recipe = await c.env.DB.prepare(`
      SELECT id
      FROM production_recipes
      WHERE id = ?
      AND location_id = ?
      AND recipe_type = 'final'
    `)
    .bind(recipe_id, payload.location_id)
    .first();

    if (!recipe) {
      return c.json({ error: "Invalid final recipe selected" }, 400);
    }
  }

  await c.env.DB.prepare(`
    UPDATE menu_items
    SET item_name = ?,
        price = ?,
        section = ?,
        recipe_id = ?
    WHERE id = ?
    AND location_id = ?
    AND is_active = 1
  `)
  .bind(
    name.trim(),
    price,
    section,
    recipe_id || null,
    id,
    payload.location_id
  )
  .run();

  return c.json({ success: true });
});


// =====================
// UPDATE RECIPE LINK ONLY
// =====================
app.post("/menu/update-recipe", async (c) => {

  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const { menu_id, recipe_id } = await c.req.json();

  if (!menu_id) {
    return c.json({ error: "Menu ID required" }, 400);
  }

  // 🔥 Validate recipe if provided
  if (recipe_id) {

    const recipe = await c.env.DB.prepare(`
      SELECT id
      FROM production_recipes
      WHERE id = ?
      AND location_id = ?
      AND recipe_type = 'final'
    `)
    .bind(recipe_id, payload.location_id)
    .first();

    if (!recipe) {
      return c.json({ error: "Invalid final recipe selected" }, 400);
    }
  }

  await c.env.DB.prepare(`
    UPDATE menu_items
    SET recipe_id = ?
    WHERE id = ?
    AND location_id = ?
    AND is_active = 1
  `)
  .bind(
    recipe_id || null,
    menu_id,
    payload.location_id
  )
  .run();

  return c.json({ success: true });
});

// =====================
// DELETE MENU ITEM (PERMANENT)
// =====================
app.post("/menu/delete", async (c) => {

  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const { id } = await c.req.json();

  if (!id) {
    return c.json({ error: "Menu ID required" }, 400);
  }

  await c.env.DB.prepare(`
    DELETE FROM menu_items
    WHERE id = ?
    AND location_id = ?
  `)
  .bind(id, payload.location_id)
  .run();

  return c.json({ success: true });
});

// =====================
// TOGGLE MENU ITEM ACTIVE STATUS
// =====================
app.post("/menu/toggle-active", async (c) => {

  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const { id } = await c.req.json();

  if (!id) {
    return c.json({ error: "Menu ID required" }, 400);
  }

  // get current status
  const item = await c.env.DB.prepare(`
    SELECT is_active
    FROM menu_items
    WHERE id = ?
    AND location_id = ?
  `)
  .bind(id, payload.location_id)
  .first();

  if (!item) {
    return c.json({ error: "Menu item not found" }, 404);
  }

  const newStatus = item.is_active ? 0 : 1;

  await c.env.DB.prepare(`
    UPDATE menu_items
    SET is_active = ?
    WHERE id = ?
    AND location_id = ?
  `)
  .bind(newStatus, id, payload.location_id)
  .run();

  return c.json({
    success: true,
    is_active: newStatus
  });
});

export default app;
