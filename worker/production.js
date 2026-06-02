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
    SELECT id, name, output_quantity, output_unit, recipe_type, inventory_item_id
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
   CREATE PRODUCTION RECIPE (FIXED WITH recipe_id LINK)
============================================================ */

app.post("/production/create", async (c) => {
  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const { name, output_quantity, unit, recipe_type } =
    await c.req.json();

  if (!name || !output_quantity || !unit || !recipe_type) {
    return c.json({ error: "Missing fields" }, 400);
  }

  // 🔥 STEP 1: Create recipe FIRST
  const recipeResult = await c.env.DB.prepare(`
    INSERT INTO production_recipes
    (location_id, name, output_quantity, output_unit, recipe_type, created_at)
    VALUES (?, ?, ?, ?, ?, datetime('now', '+5 hours', '+30 minutes'))
  `)
    .bind(
      payload.location_id,
      name.trim(),
      output_quantity,
      unit,
      recipe_type
    )
    .run();

  const recipeId = recipeResult.meta.last_row_id;

  let inventoryItemId = null;

  // 🔥 STEP 2: Create inventory item (ONLY for sub)
  if (recipe_type === "sub") {

    const invResult = await c.env.DB.prepare(`
      INSERT INTO inventory_items
      (location_id, name, unit, stock_quantity, avg_cost_per_unit, recipe_id, created_at)
      VALUES (?, ?, ?, 0, 0, ?, datetime('now', '+5 hours', '+30 minutes'))
    `)
      .bind(
        payload.location_id,
        name.trim(),
        unit,
        recipeId   // ✅ IMPORTANT FIX
      )
      .run();

    inventoryItemId = invResult.meta.last_row_id;

    // 🔥 STEP 3: Update recipe with inventory link
    await c.env.DB.prepare(`
      UPDATE production_recipes
      SET inventory_item_id = ?
      WHERE id = ? AND location_id = ?
    `)
      .bind(inventoryItemId, recipeId, payload.location_id)
      .run();
  }

  return c.json({
    success: true,
    recipe_id: recipeId,
    inventory_item_id: inventoryItemId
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
   GET INGREDIENTS (DYNAMIC COST ✅)
============================================================ */

app.get("/production/ingredients/:id", async (c) => {

  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const recipeId = c.req.param("id");

  const ingredients = await c.env.DB.prepare(`
    SELECT 
      pi.id,
      pi.ingredient_type,
      pi.quantity_required,

      CASE 
        WHEN pi.ingredient_type = 'raw' 
        THEN i.name
        ELSE pr.name
      END AS name,

      CASE
        WHEN pi.ingredient_type = 'raw'
        THEN ROUND(pi.quantity_required * COALESCE(i.avg_cost_per_unit,0), 4)

        WHEN pi.ingredient_type = 'recipe'
        THEN ROUND(pi.quantity_required * COALESCE(pr.calculated_cost_per_unit,0), 4)

        ELSE 0
      END AS cost

    FROM production_ingredients pi

    LEFT JOIN inventory_items i
      ON pi.ingredient_id = i.id

    LEFT JOIN production_recipes pr
      ON pi.ingredient_id = pr.id

    WHERE pi.location_id = ?
    AND pi.recipe_id = ?
  `)
  .bind(payload.location_id, recipeId)
  .all();

  return c.json({
    ingredients: ingredients.results || []
  });
});

/* ============================================================
   DELETE INGREDIENT (AUTO RECALC ✅)
============================================================ */

app.post("/production/ingredient/delete", async (c) => {

  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const { ingredient_id } = await c.req.json();

  if (!ingredient_id) {
    return c.json({ error: "Missing ingredient_id" }, 400);
  }

  try {

    // =========================
    // 1. GET RECIPE ID FIRST
    // =========================
    const ingredient = await c.env.DB.prepare(`
      SELECT recipe_id
      FROM production_ingredients
      WHERE id = ?
      AND location_id = ?
    `)
    .bind(ingredient_id, payload.location_id)
    .first();

    if (!ingredient) {
      return c.json({ error: "Ingredient not found" }, 404);
    }

    const recipeId = ingredient.recipe_id;

    // =========================
    // 2. DELETE INGREDIENT
    // =========================
    await c.env.DB.prepare(`
      DELETE FROM production_ingredients
      WHERE id = ?
      AND location_id = ?
    `)
    .bind(ingredient_id, payload.location_id)
    .run();

    // =========================
    // 3. 🔥 RECALCULATE COST
    // =========================
    await recalculateRecipe(c, recipeId, payload.location_id);

    return c.json({ success: true });

  } catch (err) {

    console.error("DELETE INGREDIENT ERROR:", err);

    return c.json({
      error: "Delete failed",
      details: err.message
    }, 500);
  }
});


/* ============================================================
   DELETE RECIPE (FINAL + SAFE)
============================================================ */

app.post("/production/delete", async (c) => {
  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const { recipe_id } = await c.req.json();

  // 🔍 Get linked inventory item FIRST
  const recipe = await c.env.DB.prepare(`
    SELECT inventory_item_id, name
    FROM production_recipes
    WHERE id = ? AND location_id = ?
  `)
    .bind(recipe_id, payload.location_id)
    .first();

  if (!recipe) {
    return c.json({ error: "Recipe not found" }, 404);
  }

  const inventoryItemId = recipe.inventory_item_id;

  // 🧹 Delete ingredients
  await c.env.DB.prepare(`
    DELETE FROM production_ingredients
    WHERE recipe_id = ?
    AND location_id = ?
  `)
    .bind(recipe_id, payload.location_id)
    .run();

  // 🧹 Delete recipe
  await c.env.DB.prepare(`
    DELETE FROM production_recipes
    WHERE id = ?
    AND location_id = ?
  `)
    .bind(recipe_id, payload.location_id)
    .run();

  // 🔥 Archive linked inventory item (SAFE)
  if (inventoryItemId) {
    await c.env.DB.prepare(`
      UPDATE inventory_items
      SET is_deleted = 1
      WHERE id = ? AND location_id = ?
    `)
      .bind(inventoryItemId, payload.location_id)
      .run();
  }

  // 🧾 Audit log (optional but recommended)
  await c.env.DB.prepare(`
    INSERT INTO audit_logs
    (action, entity, entity_id, user_id, location_id, metadata)
    VALUES (?, ?, ?, ?, ?, ?)
  `)
    .bind(
      "DELETE_RECIPE",
      "production_recipe",
      recipe_id,
      payload.user_id || 0,
      payload.location_id,
      JSON.stringify({ name: recipe.name })
    )
    .run();

  return c.json({ success: true });
});

/* ============================================================
   RUN PRODUCTION (INCREMENT STOCK + UPDATE AVG COST)
============================================================ */

app.post("/production/run", async (c) => {

  const payload = await authenticate(c);

  if (!payload) {
    return c.json({
      error: "Unauthorized"
    }, 401);
  }

  const {
    recipe_id,
    quantity
  } = await c.req.json();

  if (
    !recipe_id ||
    !quantity ||
    Number(quantity) <= 0
  ) {
    return c.json({
      error: "Invalid input"
    }, 400);
  }

  try {

    /* ======================================================
       GET RECIPE
    ====================================================== */

    const recipe =
      await c.env.DB.prepare(`
        SELECT
          id,
          name,
          recipe_type,
          inventory_item_id,
          output_quantity,
          calculated_cost_per_unit
        FROM production_recipes
        WHERE id = ?
        AND location_id = ?
      `)
      .bind(
        recipe_id,
        payload.location_id
      )
      .first();

    if (!recipe) {

      return c.json({
        error: "Recipe not found"
      }, 404);
    }

    /* ======================================================
       ONLY SUB RECIPES CAN BE PRODUCED
    ====================================================== */

    if (
      recipe.recipe_type !== "sub"
    ) {

      return c.json({
        error:
          "Only sub recipes can be produced"
      }, 400);
    }

    if (!recipe.inventory_item_id) {

      return c.json({
        error:
          "Recipe inventory link missing"
      }, 400);
    }

    /* ======================================================
       MULTIPLIER

       Example:
       Recipe output = 50g
       Produce = 100g
       multiplier = 2
    ====================================================== */

    const outputQty =
      Number(recipe.output_quantity || 1);

    const produceQty =
      Number(quantity);

    const multiplier =
      produceQty / outputQty;

    console.log("🏭 MANUAL PRODUCTION:", {
      recipe_id,
      produceQty,
      multiplier
    });

    /* ======================================================
       RECURSIVELY DEDUCT RAW INGREDIENTS
    ====================================================== */

    const totalCost =
      await processRecipe(
        c,
        recipe_id,
        payload.location_id,
        multiplier,
        "PRODUCTION",
        recipe_id
      );

    /* ======================================================
       GET CURRENT INVENTORY
    ====================================================== */

    const inv =
      await c.env.DB.prepare(`
        SELECT
          stock_quantity,
          avg_cost_per_unit
        FROM inventory_items
        WHERE id = ?
        AND location_id = ?
      `)
      .bind(
        recipe.inventory_item_id,
        payload.location_id
      )
      .first();

    const oldStock =
      Number(inv?.stock_quantity || 0);

    const oldAvgCost =
      Number(inv?.avg_cost_per_unit || 0);

    /* ======================================================
       NEW STOCK
    ====================================================== */

    const newStock =
      Number(
        (
          oldStock + produceQty
        ).toFixed(4)
      );

    /* ======================================================
       PRODUCED UNIT COST
    ====================================================== */

    const producedUnitCost =
      totalCost / produceQty;

    /* ======================================================
       WEIGHTED AVERAGE
    ====================================================== */

    let newAvgCost = 0;

    if (oldStock <= 0) {

      newAvgCost =
        producedUnitCost;

    } else {

      newAvgCost =
        (
          (
            oldStock * oldAvgCost
          ) +
          (
            produceQty *
            producedUnitCost
          )
        ) / newStock;
    }

    newAvgCost =
      Number(
        newAvgCost.toFixed(6)
      );

    /* ======================================================
       UPDATE INVENTORY
    ====================================================== */

    await c.env.DB.prepare(`
      UPDATE inventory_items
      SET
        stock_quantity = ?,
        avg_cost_per_unit = ?
      WHERE id = ?
      AND location_id = ?
    `)
    .bind(
      newStock,
      newAvgCost,
      recipe.inventory_item_id,
      payload.location_id
    )
    .run();

    /* ======================================================
       UPDATE RECIPE COST
    ====================================================== */

    await c.env.DB.prepare(`
      UPDATE production_recipes
      SET calculated_cost_per_unit = ?
      WHERE id = ?
      AND location_id = ?
    `)
    .bind(
      Number(
        producedUnitCost.toFixed(6)
      ),
      recipe_id,
      payload.location_id
    )
    .run();

    /* ======================================================
       INVENTORY MOVEMENT
    ====================================================== */

    await c.env.DB.prepare(`
      INSERT INTO inventory_movements
      (
        location_id,
        item_id,
        movement_type,
        quantity,
        cost_per_unit,
        reference_type,
        reference_id,
        created_at
      )
      VALUES
      (
        ?, ?, 'IN',
        ?, ?, 'PRODUCTION', ?,
        datetime(
          'now',
          '+5 hours',
          '+30 minutes'
        )
      )
    `)
    .bind(
      payload.location_id,
      recipe.inventory_item_id,
      Number(produceQty.toFixed(4)),
      Number(
        producedUnitCost.toFixed(6)
      ),
      recipe_id
    )
    .run();

    console.log("✅ PRODUCTION COMPLETE:", {
      recipe_id,
      produceQty,
      totalCost,
      newStock,
      newAvgCost
    });

    /* ======================================================
       SUCCESS
    ====================================================== */

    return c.json({
      success: true,
      recipe_id,
      recipe_name: recipe.name,
      produced_quantity: produceQty,
      total_cost: Number(
        totalCost.toFixed(4)
      ),
      produced_unit_cost:
        Number(
          producedUnitCost.toFixed(6)
        ),
      new_stock: newStock,
      new_avg_cost: newAvgCost
    });

  } catch (err) {

    console.error(
      "🔥 production/run crash:",
      err
    );

    return c.json({
      error:
        err.message ||
        "Production failed"
    }, 500);
  }
});

/* ============================================================ */

export async function calculateRecipeCost(c, recipe_id, location_id) {

  const ingredients = await c.env.DB.prepare(`
    SELECT *
    FROM production_ingredients
    WHERE recipe_id = ?
    AND location_id = ?
  `)
  .bind(recipe_id, location_id)
  .all();

  if (!ingredients?.results) return 0;

  let totalCost = 0;

  for (const ing of ingredients.results) {

    let ingredientCost = 0;

    if (ing.ingredient_type === "raw") {

      const item = await c.env.DB.prepare(`
        SELECT avg_cost_per_unit
        FROM inventory_items
        WHERE id = ? AND location_id = ?
      `)
      .bind(ing.ingredient_id, location_id)
      .first();

      const unitCost = Number(item?.avg_cost_per_unit || 0);

      ingredientCost =
        unitCost * Number(ing.quantity_required);

    }

    if (ing.ingredient_type === "recipe") {

      const sub = await c.env.DB.prepare(`
        SELECT calculated_cost_per_unit
        FROM production_recipes
        WHERE id = ? AND location_id = ?
      `)
      .bind(ing.ingredient_id, location_id)
      .first();

      const portionCost =
        Number(sub?.calculated_cost_per_unit || 0);

      ingredientCost =
        portionCost * Number(ing.quantity_required);

    }

    totalCost += ingredientCost;
  }

  return totalCost;
}

export async function recalculateRecipe(
  c,
  recipeId,
  locationId,
  visited = new Set()
) {

  console.log("=================================");
  console.log("🔥 RECALCULATE START");
  console.log("Recipe ID:", recipeId);
  console.log("Location ID:", locationId);

  if (visited.has(recipeId)) {
    console.log("⚠ Already visited:", recipeId);
    return;
  }

  visited.add(recipeId);

  const totalCost =
    await calculateRecipeCost(
      c,
      recipeId,
      locationId
    );

  console.log(
    "💰 Calculated Cost:",
    totalCost
  );

  const updateResult =
    await c.env.DB.prepare(`
      UPDATE production_recipes
      SET calculated_cost_per_unit = ?
      WHERE id = ?
      AND location_id = ?
    `)
    .bind(
      Number(totalCost || 0),
      recipeId,
      locationId
    )
    .run();

  console.log(
    "✅ Recipe Updated:",
    recipeId
  );

  console.log(
    "DB Changes:",
    updateResult?.meta?.changes || 0
  );

  const parents =
    await c.env.DB.prepare(`
      SELECT DISTINCT recipe_id
      FROM production_ingredients
      WHERE ingredient_type = 'recipe'
      AND ingredient_id = ?
      AND location_id = ?
    `)
    .bind(
      recipeId,
      locationId
    )
    .all();

  console.log(
    "📦 Parent Recipes Found:",
    parents.results?.length || 0
  );

  for (const p of parents.results || []) {

    console.log(
      "⬆ Recalculating Parent:",
      p.recipe_id
    );

    await recalculateRecipe(
      c,
      p.recipe_id,
      locationId,
      visited
    );
  }

  console.log(
    "🏁 RECALCULATE COMPLETE:",
    recipeId
  );

  console.log("=================================");
}

/* ============================================================
   RECALCULATE COST
============================================================ */

app.post("/production/recalculate-cost", async (c) => {

  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const { recipe_id } = await c.req.json();

  console.log("----- RECIPE COST RECALCULATION -----");
  console.log("Recipe ID:", recipe_id);
  console.log("Location ID:", payload.location_id);

  const recipe = await c.env.DB.prepare(`
    SELECT output_quantity
    FROM production_recipes
    WHERE id = ? AND location_id = ?
  `)
  .bind(recipe_id, payload.location_id)
  .first();

  console.log("Recipe DB result:", recipe);

  if (!recipe) {
    console.log("❌ Recipe not found");
    return c.json({ error: "Recipe not found" }, 400);
  }

  const totalCost = await calculateRecipeCost(
    c,
    recipe_id,
    payload.location_id
  );

  console.log("Calculated total ingredient cost:", totalCost);

  /* ------------------------------------------------------------
     Store FULL PORTION COST in production_recipes
     Example:
       Garlic Sauce
       Output: 50 g
       Cost: ₹2.79 (per portion)
  ------------------------------------------------------------ */

  const portionCost = Number(totalCost || 0);

  console.log("Portion Cost (to store):", portionCost);

  const updateResult = await c.env.DB.prepare(`
    UPDATE production_recipes
    SET calculated_cost_per_unit = ?
    WHERE id = ? AND location_id = ?
  `)
  .bind(portionCost, recipe_id, payload.location_id)
  .run();

  console.log("Update Result:", updateResult);

  if (!updateResult.success) {
    console.log("⚠️ Update did not succeed");
  }

  if (updateResult.meta && updateResult.meta.changes === 0) {
    console.log("⚠️ No rows updated - possible location mismatch");
  }

  console.log("----- RECALCULATION COMPLETE -----");

  return c.json({
    success: true,
    cost_per_portion: portionCost,
    output_quantity: recipe.output_quantity
  });

});

export default app;
