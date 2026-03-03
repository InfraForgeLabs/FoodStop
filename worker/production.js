import { Hono } from "hono";
import { authenticate } from "./auth.js";
import { processRecipe } from "./inventory.js";

const app = new Hono();

/* ============================================================
   GET PRODUCTION RECIPES
============================================================ */

app.get("/production/recipes", async (c) => {
  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const type = c.req.query("type");

  let query = `
    SELECT id, name, output_quantity, recipe_type, inventory_item_id
    FROM production_recipes
    WHERE location_id = ?
  `;

  const binds = [payload.location_id];

  if (type) {
    query += " AND recipe_type = ?";
    binds.push(type);
  }

  query += " ORDER BY name ASC";

  const recipes = await c.env.DB.prepare(query)
    .bind(...binds)
    .all();

  return c.json({ recipes: recipes.results });
});

/* ============================================================
   CREATE PRODUCTION RECIPE
============================================================ */

app.post("/production/create", async (c) => {
  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const { name, output_quantity, unit, recipe_type } =
    await c.req.json();

  if (!name || !output_quantity || !unit || !recipe_type) {
    return c.json({ error: "Missing fields" }, 400);
  }

  let inventoryItemId = null;

  // Only sub recipes create inventory item
  if (recipe_type === "sub") {
    const invResult = await c.env.DB.prepare(`
      INSERT INTO inventory_items
      (location_id, name, unit, stock_quantity, avg_cost_per_unit, created_at)
      VALUES (?, ?, ?, 0, 0,
        datetime('now', '+5 hours', '+30 minutes'))
    `)
      .bind(payload.location_id, name.trim(), unit)
      .run();

    inventoryItemId = invResult.meta.last_row_id;
  }

  const recipeResult = await c.env.DB.prepare(`
    INSERT INTO production_recipes
    (location_id, name, output_quantity, output_unit, recipe_type, inventory_item_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, datetime('now', '+5 hours', '+30 minutes'))
  `)
    .bind(
      payload.location_id,
      name.trim(),
      output_quantity,
      unit,
      recipe_type,
      inventoryItemId
    )
    .run();

  return c.json({
    success: true,
    recipe_id: recipeResult.meta.last_row_id
  });
});

/* ============================================================
   ADD INGREDIENT
============================================================ */

app.post("/production/ingredient", async (c) => {
  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const { recipe_id, ingredient_id, ingredient_type, quantity_required } =
    await c.req.json();

  if (!recipe_id || !ingredient_id || !ingredient_type || !quantity_required) {
    return c.json({ error: "Missing fields" }, 400);
  }

  await c.env.DB.prepare(`
    INSERT INTO production_ingredients
    (location_id, recipe_id, ingredient_type, ingredient_id, quantity_required)
    VALUES (?, ?, ?, ?, ?)
  `)
    .bind(
      payload.location_id,
      recipe_id,
      ingredient_type,
      ingredient_id,
      quantity_required
    )
    .run();

  return c.json({ success: true });
});

/* ============================================================
   GET INGREDIENTS
============================================================ */

app.get("/production/ingredients/:id", async (c) => {
  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const recipeId = c.req.param("id");

  const ingredients = await c.env.DB.prepare(`
    SELECT pi.id,
           pi.ingredient_type,
           pi.quantity_required,
           CASE
             WHEN pi.ingredient_type = 'raw'
             THEN i.name
             ELSE pr.name
           END as name
    FROM production_ingredients pi
    LEFT JOIN inventory_items i
      ON pi.ingredient_id = i.id
      AND pi.ingredient_type = 'raw'
    LEFT JOIN production_recipes pr
      ON pi.ingredient_id = pr.id
      AND pi.ingredient_type = 'recipe'
    WHERE pi.location_id = ?
    AND pi.recipe_id = ?
  `)
    .bind(payload.location_id, recipeId)
    .all();

  return c.json({ ingredients: ingredients.results });
});

/* ============================================================
   DELETE INGREDIENT
============================================================ */

app.post("/production/ingredient/delete", async (c) => {
  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const { ingredient_id } = await c.req.json();

  await c.env.DB.prepare(`
    DELETE FROM production_ingredients
    WHERE id = ?
    AND location_id = ?
  `)
    .bind(ingredient_id, payload.location_id)
    .run();

  return c.json({ success: true });
});

/* ============================================================
   DELETE RECIPE
============================================================ */

app.post("/production/delete", async (c) => {
  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const { recipe_id } = await c.req.json();

  await c.env.DB.prepare(`
    DELETE FROM production_ingredients
    WHERE recipe_id = ?
    AND location_id = ?
  `)
    .bind(recipe_id, payload.location_id)
    .run();

  await c.env.DB.prepare(`
    DELETE FROM production_recipes
    WHERE id = ?
    AND location_id = ?
  `)
    .bind(recipe_id, payload.location_id)
    .run();

  return c.json({ success: true });
});

/* ============================================================
   RUN PRODUCTION (INCREMENT STOCK CORRECTLY)
============================================================ */

app.post("/production/run", async (c) => {

  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const { recipe_id, quantity } = await c.req.json();

  if (!recipe_id || !quantity || quantity <= 0) {
    return c.json({ error: "Invalid input" }, 400);
  }

  try {

    const recipe = await c.env.DB.prepare(`
      SELECT *
      FROM production_recipes
      WHERE id = ?
      AND location_id = ?
    `)
    .bind(recipe_id, payload.location_id)
    .first();

    if (!recipe) {
      return c.json({ error: "Recipe not found" }, 404);
    }

    const multiplier =
      Number(quantity) / Number(recipe.output_quantity);

    // 1️⃣ Deduct raw ingredients recursively
    const cost = await processRecipe(
      c,
      recipe_id,
      payload.location_id,
      multiplier,
      "PRODUCTION",
      recipe_id
    );

    // 2️⃣ If sub recipe → increase stock
    if (recipe.recipe_type === "sub" && recipe.inventory_item_id) {

      await c.env.DB.prepare(`
        UPDATE inventory_items
        SET stock_quantity = stock_quantity + ?
        WHERE id = ?
        AND location_id = ?
      `)
      .bind(
        quantity,
        recipe.inventory_item_id,
        payload.location_id
      )
      .run();

      // 3️⃣ Insert IN movement
      await c.env.DB.prepare(`
        INSERT INTO inventory_movements
        (location_id, item_id, movement_type, quantity, reference_type, reference_id, created_at)
        VALUES (?, ?, 'IN', ?, 'PRODUCTION', ?,
          datetime('now', '+5 hours', '+30 minutes'))
      `)
      .bind(
        payload.location_id,
        recipe.inventory_item_id,
        quantity,
        recipe_id
      )
      .run();
    }

    return c.json({
      success: true,
      cost
    });

  } catch (err) {

    console.error("Production error:", err);
    return c.json({ error: err.message }, 500);
  }
});

export default app;
