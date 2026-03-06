import { Hono } from "hono";
import { authenticate } from "./auth.js";

const app = new Hono();

/* ============================================================
   INVENTORY ITEMS
============================================================ */

app.get("/inventory/items", async (c) => {
  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const items = await c.env.DB.prepare(`
    SELECT id, name, unit, stock_quantity, avg_cost_per_unit
    FROM inventory_items
    WHERE location_id = ?
    ORDER BY name ASC
  `)
    .bind(payload.location_id)
    .all();

  return c.json({ items: items.results });
});

/* ============================================================
   PURCHASE (WEIGHTED AVG)
============================================================ */

app.post("/inventory/purchase", async (c) => {

  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  try {

    const { item_id, quantity_added, total_purchase_cost } =
      await c.req.json();

    if (!item_id || quantity_added <= 0 || total_purchase_cost <= 0) {
      return c.json({ error: "Invalid input" }, 400);
    }

    /* ======================================================
       GET CURRENT STOCK
    ====================================================== */

    const item = await c.env.DB.prepare(`
      SELECT stock_quantity, avg_cost_per_unit
      FROM inventory_items
      WHERE id = ? AND location_id = ?
    `)
      .bind(item_id, payload.location_id)
      .first();

    if (!item)
      return c.json({ error: "Item not found" }, 404);

    const oldStock = Number(item.stock_quantity || 0);
    const oldCost  = Number(item.avg_cost_per_unit || 0);

    /* ======================================================
       CALCULATE NEW WEIGHTED AVERAGE
    ====================================================== */

    const newStock = oldStock + quantity_added;

    const newAvg =
      ((oldStock * oldCost) + total_purchase_cost) / newStock;

    /* ======================================================
       UPDATE INVENTORY STOCK
    ====================================================== */

    await c.env.DB.prepare(`
      UPDATE inventory_items
      SET stock_quantity = ?, avg_cost_per_unit = ?
      WHERE id = ? AND location_id = ?
    `)
      .bind(newStock, newAvg, item_id, payload.location_id)
      .run();

    /* ======================================================
       INSERT PURCHASE LOG
    ====================================================== */

    const purchase = await c.env.DB.prepare(`
      INSERT INTO inventory_purchases
      (location_id, item_id, quantity_added, total_purchase_cost, purchased_at)
      VALUES (?, ?, ?, ?, datetime('now', '+5 hours', '+30 minutes'))
    `)
      .bind(
        payload.location_id,
        item_id,
        quantity_added,
        total_purchase_cost
      )
      .run();

    const purchaseId = purchase.meta.last_row_id;

    /* ======================================================
     INSERT MOVEMENT LOG
    ====================================================== */

    const purchaseUnitCost = total_purchase_cost / quantity_added;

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
      VALUES (?, ?, 'IN', ?, ?, 'PURCHASE', ?, 
      datetime('now', '+5 hours', '+30 minutes'))
    `)
    .bind(
      payload.location_id,
      item_id,
      quantity_added,
      purchaseUnitCost,
      purchaseId
    )
    .run();

    /* ======================================================
       SUCCESS RESPONSE
    ====================================================== */

    return c.json({
      success: true,
      new_stock: newStock,
      new_avg_cost: newAvg
    });

  } catch (err) {

    return c.json({ error: err.message }, 400);

  }

});


/* ============================================================
   CREATE RAW INVENTORY ITEM
============================================================ */

app.post("/inventory/create-item", async (c) => {
  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  try {
    const { name, unit } = await c.req.json();

    if (!name || !unit) {
      return c.json({ error: "Missing fields" }, 400);
    }

    await c.env.DB.prepare(`
      INSERT INTO inventory_items
      (location_id, name, unit, stock_quantity, avg_cost_per_unit)
      VALUES (?, ?, ?, 0, 0)
    `)
      .bind(payload.location_id, name.trim(), unit)
      .run();

    return c.json({ success: true });

  } catch (err) {
    return c.json({ error: err.message }, 400);
  }
});

/* ============================================================
   INVENTORY MOVEMENTS LIST
============================================================ */

app.get("/inventory/movements", async (c) => {

  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const limit = Number(c.req.query("limit") || 200);

  try {

    const movements = await c.env.DB.prepare(`
      SELECT
        im.id,
        ii.name AS item_name,
        im.movement_type,
        im.quantity,
        im.cost_per_unit,
        (im.quantity * im.cost_per_unit) AS total_cost,
        im.reference_type,
        im.reference_id,
        im.created_at
      FROM inventory_movements im
      JOIN inventory_items ii
        ON im.item_id = ii.id
      WHERE im.location_id = ?
      ORDER BY im.created_at DESC
      LIMIT ?
    `)
    .bind(payload.location_id, limit)
    .all();

    return c.json({ movements: movements.results });

  } catch (err) {
    return c.json({ error: err.message }, 400);
  }
});

/* ============================================================
   RECURSIVE COST ENGINE (SINGLE VERSION)
============================================================ */

async function calculateRecipeCost(
  c,
  recipeId,
  locationId,
  multiplier = 1,
  visited = new Set()
) {
  if (visited.has(recipeId)) {
    throw new Error("Circular recipe detected");
  }

  visited.add(recipeId);

  const ingredients = await c.env.DB.prepare(`
    SELECT *
    FROM production_ingredients
    WHERE recipe_id = ?
    AND location_id = ?
  `)
    .bind(recipeId, locationId)
    .all();

  let totalCost = 0;

  for (const ing of ingredients.results) {
    const requiredQty = ing.quantity_required * multiplier;

    if (ing.ingredient_type === "raw") {
      const raw = await c.env.DB.prepare(`
        SELECT avg_cost_per_unit
        FROM inventory_items
        WHERE id = ?
        AND location_id = ?
      `)
        .bind(ing.ingredient_id, locationId)
        .first();

      totalCost += requiredQty * Number(raw?.avg_cost_per_unit || 0);

    } else {
      const subCost = await calculateRecipeCost(
        c,
        ing.ingredient_id,
        locationId,
        requiredQty,
        visited
      );

      totalCost += subCost;
    }
  }

  visited.delete(recipeId);
  return totalCost;
}

/* ============================================================
   RECURSIVE DEDUCTION ENGINE (MODEL B)
   - Production: Explode into RAW
   - Sale: Deduct Sub Recipe Stock
   - Negative stock allowed
   - Movement logged
============================================================ */

async function processRecipe(
  c,
  recipeId,
  locationId,
  multiplier = 1,
  referenceType = "ORDER", // ORDER | SALE | PRODUCTION
  referenceId = null,
  visited = new Set(),
  inventoryCache = {},
  recipeCache = {}
) {

  console.log("➡ processRecipe START:", {
    recipeId,
    multiplier,
    referenceType
  });

  try {

    if (visited.has(recipeId)) {
      console.warn("⚠ Circular recipe detected:", recipeId);
      return 0;
    }

    visited.add(recipeId);

    const ingredients = await c.env.DB.prepare(`
      SELECT *
      FROM production_ingredients
      WHERE recipe_id = ?
      AND location_id = ?
    `)
    .bind(recipeId, locationId)
    .all();

    if (!ingredients?.results?.length) {
      visited.delete(recipeId);
      return 0;
    }

    let totalCost = 0;

    for (const ing of ingredients.results) {

      const requiredQty =
        Number(ing.quantity_required || 0) *
        Number(multiplier || 0);

      if (!isFinite(requiredQty) || requiredQty <= 0)
        continue;

      /* ======================================================
         RAW INGREDIENT
      ====================================================== */

      if (ing.ingredient_type === "raw") {

        let raw = inventoryCache[ing.ingredient_id];

        if (!raw) {
          raw = await c.env.DB.prepare(`
            SELECT avg_cost_per_unit
            FROM inventory_items
            WHERE id = ?
            AND location_id = ?
          `)
          .bind(ing.ingredient_id, locationId)
          .first();

          inventoryCache[ing.ingredient_id] = raw;
        }

        if (!raw)
          continue;

        const unitCost = Number(raw.avg_cost_per_unit || 0);

        totalCost += requiredQty * unitCost;

        // Deduct stock (ALLOW NEGATIVE)
        await c.env.DB.prepare(`
          UPDATE inventory_items
          SET stock_quantity = stock_quantity - ?
          WHERE id = ?
          AND location_id = ?
        `)
        .bind(requiredQty, ing.ingredient_id, locationId)
        .run();

        // Movement log
        await c.env.DB.prepare(`
          INSERT INTO inventory_movements
          (location_id, item_id, movement_type, quantity,
          cost_per_unit, reference_type, reference_id, created_at)
          VALUES (?, ?, 'OUT', ?, ?, ?, ?,
          datetime('now', '+5 hours', '+30 minutes'))
        `)
        .bind(
          locationId,
          ing.ingredient_id,
          requiredQty,
          unitCost,
          referenceType,
          referenceId
        )
        .run();

        console.log("✅ RAW deducted:", {
          itemId: ing.ingredient_id
        });
      }

      /* ======================================================
         SUB RECIPE
      ====================================================== */

      else if (ing.ingredient_type === "recipe") {

        let subRecipe = recipeCache[ing.ingredient_id];

        if (!subRecipe) {
          subRecipe = await c.env.DB.prepare(`
            SELECT inventory_item_id, calculated_cost_per_unit
            FROM production_recipes
            WHERE id = ?
            AND location_id = ?
          `)
          .bind(ing.ingredient_id, locationId)
          .first();

          recipeCache[ing.ingredient_id] = subRecipe;
        }

        if (!subRecipe)
          continue;

        // ----------------------------------------------------
        // IF SALE → deduct sub recipe stock
        // ----------------------------------------------------

        if (referenceType === "SALE") {

          if (!subRecipe.inventory_item_id)
            continue;

          await c.env.DB.prepare(`
            UPDATE inventory_items
            SET stock_quantity = stock_quantity - ?
            WHERE id = ?
            AND location_id = ?
          `)
          .bind(requiredQty, subRecipe.inventory_item_id, locationId)
          .run();

          await c.env.DB.prepare(`
            INSERT INTO inventory_movements
            (location_id, item_id, movement_type, quantity,
            cost_per_unit, reference_type, reference_id, created_at)
            VALUES (?, ?, 'OUT', ?, ?, ?, ?,
              datetime('now', '+5 hours', '+30 minutes'))
          `)
          .bind(
            locationId,
            subRecipe.inventory_item_id,
            requiredQty,
            Number(subRecipe.calculated_cost_per_unit || 0),
            referenceType,
            referenceId
          )
          .run();

          totalCost += requiredQty *
            Number(subRecipe.calculated_cost_per_unit || 0);

          console.log("🔻 SUB recipe deducted:", {
            inventoryItemId: subRecipe.inventory_item_id
          });
        }

        // ----------------------------------------------------
        // IF PRODUCTION → explode into RAW
        // ----------------------------------------------------

        else {

          const subCost = await processRecipe(
            c,
            ing.ingredient_id,
            locationId,
            requiredQty,
            referenceType,
            referenceId,
            visited,
            inventoryCache,
            recipeCache
          );

          totalCost += Number(subCost || 0);
        }
      }
    }

    visited.delete(recipeId);

    console.log("⬅ processRecipe END:", {
      recipeId,
      totalCost
    });

    return totalCost;

  }
  catch (err) {

    console.error("🔥 processRecipe crash:", err);

    return 0; // never break payment
  }
}

/* ============================================================
   PRODUCE BATCH (ONLY ONE VERSION)
============================================================ */

app.post("/inventory/produce", async (c) => {
  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  try {
    const { recipe_id, quantity } = await c.req.json();

    if (!recipe_id || !quantity) {
      return c.json({ error: "Missing fields" }, 400);
    }

    const recipe = await c.env.DB.prepare(`
      SELECT output_quantity, inventory_item_id, recipe_type
      FROM production_recipes
      WHERE id = ? AND location_id = ?
    `)
      .bind(recipe_id, payload.location_id)
      .first();

    if (!recipe) throw new Error("Recipe not found");

    if (recipe.recipe_type === "final") {
      return c.json({ error: "Final recipes cannot be batch produced" }, 400);
    }

    const multiplier = quantity / recipe.output_quantity;

    const totalCost = await processRecipe(
      c,
      recipe_id,
      payload.location_id,
      multiplier,
      "PRODUCTION",
      recipe_id
    );

    if (totalCost <= 0) {
      return c.json({ error: "Recipe cost is zero" }, 400);
    }

    const existing = await c.env.DB.prepare(`
      SELECT stock_quantity, avg_cost_per_unit
      FROM inventory_items
      WHERE id = ? AND location_id = ?
    `)
      .bind(recipe.inventory_item_id, payload.location_id)
      .first();

    const oldStock = Math.max(0, Number(existing?.stock_quantity || 0));
    const oldCost = Number(existing?.avg_cost_per_unit || 0);

    const newStock = oldStock + quantity;

    let newAvg;

    if (oldStock <= 0) {
      newAvg = totalCost / quantity;
    } else {
      newAvg = ((oldStock * oldCost) + totalCost) / newStock;
    }

    await c.env.DB.prepare(`
      UPDATE inventory_items
      SET stock_quantity = ?, avg_cost_per_unit = ?
      WHERE id = ? AND location_id = ?
    `)
      .bind(newStock, newAvg, recipe.inventory_item_id, payload.location_id)
      .run();

    await c.env.DB.prepare(`
      UPDATE production_recipes
      SET calculated_cost_per_unit = ?
      WHERE id = ? AND location_id = ?
    `)
      .bind(newAvg, recipe_id, payload.location_id)
      .run();

    return c.json({
      success: true,
      total_cost: totalCost,
      new_avg_cost: newAvg
    });

  } catch (err) {
    return c.json({ error: err.message }, 400);
  }
});


/* ============================================================
   OVERHEAD EXPENSES
=========================================================== */

app.post("/overhead/add", async (c) => {

  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const { category, name, amount, expense_date } = await c.req.json();

  if (!name || !amount)
    return c.json({ error: "Missing fields" }, 400);

  await c.env.DB.prepare(`
    INSERT INTO overhead_expenses
    (location_id, category, name, amount, expense_date, created_at)
    VALUES (?, ?, ?, ?, ?, datetime('now','+5 hours','+30 minutes'))
  `)
  .bind(
    payload.location_id,
    category,
    name,
    amount,
    expense_date || new Date().toISOString().split("T")[0]
  )
  .run();

  return c.json({ success: true });

});

app.get("/overhead/list", async (c) => {

  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const limit = Number(c.req.query("limit") || 500);

  const { results } = await c.env.DB.prepare(`
    SELECT *
    FROM overhead_expenses
    WHERE location_id = ?
    ORDER BY expense_date DESC
    LIMIT ?
  `)
  .bind(payload.location_id, limit)
  .all();

  return c.json({ expenses: results });

});

app.get("/expenses/log", async (c) => {

  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const purchases = await c.env.DB.prepare(`
    SELECT
      'PURCHASE' as type,
      ii.name as label,
      ip.quantity_added as qty,
      ip.total_purchase_cost as amount,
      ip.purchased_at as date
    FROM inventory_purchases ip
    JOIN inventory_items ii
      ON ip.item_id = ii.id
    WHERE ip.location_id = ?
  `)
  .bind(payload.location_id)
  .all();

  const overhead = await c.env.DB.prepare(`
    SELECT
      'OVERHEAD' as type,
      name as label,
      NULL as qty,
      amount,
      expense_date as date
    FROM overhead_expenses
    WHERE location_id = ?
  `)
  .bind(payload.location_id)
  .all();

  const logs = [
    ...purchases.results,
    ...overhead.results
  ];

  logs.sort((a,b)=> new Date(b.date) - new Date(a.date));

  return c.json({ logs });

});

export { processRecipe };
export default app;
