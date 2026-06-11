import { Hono } from "hono";
import { authenticate } from "./auth.js";
import { recalculateRecipe } from "./production.js";

const app = new Hono();

/* ============================================================
   INVENTORY ITEMS
============================================================ */

app.get("/inventory/items", async (c) => {

  const payload =
    await authenticate(c);

  if (!payload) {

    return c.json({
      error: "Unauthorized"
    }, 401);
  }

  const items =
    await c.env.DB.prepare(`
      SELECT

        i.id,
        i.name,
        i.unit,
        i.stock_quantity,
        i.avg_cost_per_unit,
        i.recipe_id,

        pr.output_quantity,
        pr.output_unit,

        pr.calculated_cost_per_unit
          AS recipe_batch_cost

      FROM inventory_items i

      LEFT JOIN production_recipes pr
        ON pr.id = i.recipe_id

      WHERE i.location_id = ?
      AND i.is_deleted = 0

      ORDER BY i.name ASC
    `)
    .bind(payload.location_id)
    .all();

  return c.json({
    items: items.results
  });
});

/* ============================================================
   PURCHASE (CASH / UPI / SPLIT)
============================================================ */

app.post("/inventory/purchase", async (c) => {

  const payload = await authenticate(c);

  if (!payload) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  try {

    /* ======================================================
       INPUT
    ====================================================== */

    const {
      item_id,
      quantity_added,
      total_purchase_cost,
      cash_amount = 0,
      upi_amount = 0
    } = await c.req.json();

    const qty =
      Number(quantity_added);

    const purchaseCost =
      Number(total_purchase_cost);

    const cashAmount =
      Number(cash_amount || 0);

    const upiAmount =
      Number(upi_amount || 0);

    /* ======================================================
       VALIDATION
    ====================================================== */

    if (
      !item_id ||
      !isFinite(qty) ||
      !isFinite(purchaseCost) ||
      qty <= 0 ||
      purchaseCost <= 0
    ) {
      return c.json(
        { error: "Invalid input" },
        400
      );
    }

    if (
      Number(
        (cashAmount + upiAmount).toFixed(2)
      ) !==
      Number(
        purchaseCost.toFixed(2)
      )
    ) {
      return c.json(
        {
          error:
            "Cash + UPI must equal purchase total"
        },
        400
      );
    }

    /* ======================================================
       PAYMENT METHOD
    ====================================================== */

    let paymentMethod = "CASH";

    if (
      cashAmount > 0 &&
      upiAmount > 0
    ) {
      paymentMethod = "SPLIT";
    }
    else if (
      upiAmount > 0 &&
      cashAmount === 0
    ) {
      paymentMethod = "UPI";
    }

    /* ======================================================
       GET CURRENT INVENTORY
    ====================================================== */

    const item = await c.env.DB.prepare(`
      SELECT
        stock_quantity,
        avg_cost_per_unit,
        name
      FROM inventory_items
      WHERE id = ?
      AND location_id = ?
    `)
    .bind(
      item_id,
      payload.location_id
    )
    .first();

    if (!item) {

      return c.json(
        { error: "Item not found" },
        404
      );

    }

    const oldStock =
      Number(item.stock_quantity || 0);

    /* ======================================================
       PURCHASE UNIT COST
    ====================================================== */

    const purchaseUnitCost =
      Number(
        (
          purchaseCost / qty
        ).toFixed(6)
      );

    /* ======================================================
       NEW STOCK
    ====================================================== */

    const newStock =
      Number(
        (
          oldStock + qty
        ).toFixed(4)
      );

    /* ======================================================
       LATEST PURCHASE COSTING
    ====================================================== */

    const newAvgCost =
      purchaseUnitCost;

    console.log(
      "🔥 PURCHASE UPDATE",
      {
        item: item.name,
        old_stock: oldStock,
        qty_added: qty,
        old_cost: item.avg_cost_per_unit,
        new_cost: newAvgCost,
        payment_method: paymentMethod,
        cash_amount: cashAmount,
        upi_amount: upiAmount
      }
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
      item_id,
      payload.location_id
    )
    .run();

    /* ======================================================
       INSERT PURCHASE LOG
    ====================================================== */

    const purchase = await c.env.DB.prepare(`
      INSERT INTO inventory_purchases
      (
        location_id,
        item_id,
        quantity_added,
        total_purchase_cost,
        cash_amount,
        upi_amount,
        payment_method,
        purchased_at
      )
      VALUES
      (
        ?, ?, ?, ?, ?, ?, ?,
        datetime(
          'now',
          '+5 hours',
          '+30 minutes'
        )
      )
    `)
    .bind(
      payload.location_id,
      item_id,
      qty,
      purchaseCost,
      cashAmount,
      upiAmount,
      paymentMethod
    )
    .run();

    const purchaseId =
      purchase.meta.last_row_id;

    /* ======================================================
       INSERT INVENTORY MOVEMENT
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
        ?, ?, 'PURCHASE', ?,
        datetime(
          'now',
          '+5 hours',
          '+30 minutes'
        )
      )
    `)
    .bind(
      payload.location_id,
      item_id,
      qty,
      purchaseUnitCost,
      purchaseId
    )
    .run();

    /* ======================================================
       AUTO RECALCULATE RECIPES
    ====================================================== */

    const recipes =
      await c.env.DB.prepare(`
        SELECT DISTINCT recipe_id
        FROM production_ingredients
        WHERE ingredient_id = ?
        AND location_id = ?
      `)
      .bind(
        item_id,
        payload.location_id
      )
      .all();

    for (const r of recipes.results || []) {

      console.log(
        "🔥 RECALCULATING RECIPE:",
        r.recipe_id
      );

      await recalculateRecipe(
        c,
        r.recipe_id,
        payload.location_id
      );
    }

    /* ======================================================
       SUCCESS
    ====================================================== */

    return c.json({

      success: true,

      item_id,

      quantity_added: qty,

      purchase_cost: purchaseCost,

      cash_amount: cashAmount,

      upi_amount: upiAmount,

      purchase_unit_cost:
        purchaseUnitCost,

      payment_method:
        paymentMethod,

      old_stock: oldStock,

      new_stock: newStock,

      old_cost:
        Number(
          item.avg_cost_per_unit || 0
        ),

      new_avg_cost:
        newAvgCost

    });

  } catch (err) {

    console.error(
      "❌ Inventory purchase error:",
      err
    );

    return c.json({

      error:
        err.message ||
        "Purchase failed"

    }, 400);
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

    const cleanName = name.trim().toLowerCase();

    // 🔍 CHECK IF ITEM EXISTS
    const existing = await c.env.DB.prepare(`
      SELECT id FROM inventory_items
      WHERE location_id = ?
      AND LOWER(name) = ?
    `)
      .bind(payload.location_id, cleanName)
      .first();

    if (existing) {
      return c.json({
        success: true,
        already_exists: true,
        item_id: existing.id
      });
    }

    // ✅ INSERT NEW ITEM
    const result = await c.env.DB.prepare(`
      INSERT INTO inventory_items
      (location_id, name, unit, stock_quantity, avg_cost_per_unit)
      VALUES (?, ?, ?, 0, 0)
    `)
      .bind(payload.location_id, name.trim(), unit)
      .run();

    return c.json({
      success: true,
      item_id: result.meta.last_row_id
    });

  } catch (err) {
    return c.json({ error: err.message }, 400);
  }
});

/* ============================================================
   DELETE/REPLACE RAW INVENTORY ITEM
============================================================ */

app.post("/inventory/delete-item", async (c) => {
  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  try {
    const { item_id } = await c.req.json();

    if (!item_id) {
      return c.json({ error: "Missing item_id" }, 400);
    }

    // 🔍 Get item (ADD recipe_id)
    const item = await c.env.DB.prepare(`
      SELECT id, name, stock_quantity, recipe_id
      FROM inventory_items
      WHERE id = ? AND location_id = ? AND is_deleted = 0
    `)
      .bind(item_id, payload.location_id)
      .first();

    if (!item) {
      return c.json({ error: "Item not found" }, 404);
    }

    // ❌ BLOCK SUB-RECIPE ITEMS
    if (item.recipe_id !== null) {
      return c.json({
        error: "SUB_RECIPE_ITEM",
        message: "This item is a sub-recipe and cannot be deleted here"
      }, 400);
    }

    // ❌ Block if stock exists
    if (Number(item.stock_quantity) > 0) {
      return c.json({
        error: "Stock exists. Cannot delete."
      }, 400);
    }

    // 🔍 Check usage (normal recipes)
    const usage = await c.env.DB.prepare(`
      SELECT r.id, r.name
      FROM production_ingredients ri
      JOIN production_recipes r ON ri.recipe_id = r.id
      WHERE ri.ingredient_id = ?
      AND ri.ingredient_type = 'raw'
    `)
      .bind(item_id)
      .all();

    if (usage.results.length > 0) {
      return c.json({
        error: "USED_IN_RECIPES",
        used_in: usage.results
      }, 400);
    }

    // ✅ ARCHIVE
    await c.env.DB.prepare(`
      UPDATE inventory_items
      SET is_deleted = 1
      WHERE id = ? AND location_id = ?
    `)
      .bind(item_id, payload.location_id)
      .run();

    // 🧾 Audit log
    await c.env.DB.prepare(`
      INSERT INTO audit_logs
      (action, entity, entity_id, user_id, location_id, metadata)
      VALUES (?, ?, ?, ?, ?, ?)
    `)
      .bind(
        "ARCHIVE",
        "inventory_item",
        item_id,
        payload.user_id || 0,
        payload.location_id,
        JSON.stringify({ name: item.name })
      )
      .run();

    return c.json({ success: true });

  } catch (err) {
    return c.json({ error: err.message }, 400);
  }
});

app.post("/inventory/replace-item", async (c) => {
  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  try {
    const { old_item_id, new_item_id } = await c.req.json();

    if (!old_item_id || !new_item_id) {
      return c.json({ error: "Missing fields" }, 400);
    }

    // 🔁 Replace in recipes
    await c.env.DB.prepare(`
      UPDATE production_ingredients
      SET ingredient_id = ?
      WHERE ingredient_id = ?
      AND ingredient_type = 'raw'
    `)
      .bind(new_item_id, old_item_id)
      .run();

    // 🧾 Log
    await c.env.DB.prepare(`
      INSERT INTO audit_logs
      (action, entity, entity_id, user_id, location_id, metadata)
      VALUES (?, ?, ?, ?, ?, ?)
    `)
      .bind(
        "REPLACE",
        "inventory_item",
        old_item_id,
        payload.user_id,
        payload.location_id,
        JSON.stringify({ replaced_with: new_item_id })
      )
      .run();

    return c.json({ success: true });

  } catch (err) {
    return c.json({ error: err.message }, 400);
  }
});


async function autoProduceSubRecipe(db, recipeId, qtyNeeded) {

  try {

    // ===================================
    // GET RECIPE INGREDIENTS
    // ===================================

    const ingredients = await db.prepare(`
      SELECT *
      FROM production_ingredients
      WHERE recipe_id = ?
    `)
    .bind(recipeId)
    .all();

    if (!ingredients.results.length) {
      return {
        success: false,
        error: "NO_INGREDIENTS"
      };
    }

    // ===================================
    // DEDUCT RAW INGREDIENTS
    // ===================================

    for (const ing of ingredients.results) {

      const requiredQty =
        Number(ing.quantity_required) * qtyNeeded;

      const stockItem = await db.prepare(`
        SELECT *
        FROM inventory_items
        WHERE id = ?
      `)
      .bind(ing.item_id)
      .first();

      if (!stockItem) {
        return {
          success: false,
          error: `Missing ingredient ${ing.item_id}`
        };
      }

      const currentStock =
        Number(stockItem.stock_quantity || 0);

      if (currentStock < requiredQty) {

        return {
          success: false,
          error: `Insufficient ${stockItem.name}`
        };
      }

      const newStock = currentStock - requiredQty;

      await db.prepare(`
        UPDATE inventory_items
        SET stock_quantity = ?
        WHERE id = ?
      `)
      .bind(newStock, ing.item_id)
      .run();
    }

    // ===================================
    // ADD PRODUCED STOCK
    // ===================================

    await db.prepare(`
      UPDATE inventory_items
      SET stock_quantity =
        stock_quantity + ?
      WHERE recipe_id = ?
    `)
    .bind(qtyNeeded, recipeId)
    .run();

    return { success: true };

  } catch (err) {

    console.error(err);

    return {
      success: false,
      error: err.message
    };
  }
}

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
  referenceType = "SALE",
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

    /* ======================================================
       CIRCULAR PROTECTION
    ====================================================== */

    if (visited.has(recipeId)) {

      console.warn(
        "⚠ Circular recipe detected:",
        recipeId
      );

      return true;
    }

    visited.add(recipeId);

    /* ======================================================
       GET INGREDIENTS
    ====================================================== */

    const ingredients =
      await c.env.DB.prepare(`
        SELECT *
        FROM production_ingredients
        WHERE recipe_id = ?
        AND location_id = ?
      `)
      .bind(recipeId, locationId)
      .all();

    if (!ingredients?.results?.length) {

      visited.delete(recipeId);

      return true;
    }

    /* ======================================================
       PROCESS INGREDIENTS
    ====================================================== */

    for (const ing of ingredients.results) {

      const requiredQty =
        Number(ing.quantity_required || 0) *
        Number(multiplier || 0);

      if (
        !isFinite(requiredQty) ||
        requiredQty <= 0
      ) {
        continue;
      }

      /* ==================================================
         RAW INGREDIENT
      ================================================== */

      if (ing.ingredient_type === "raw") {

        let raw =
          inventoryCache[ing.ingredient_id];

        /* ----------------------------------------------
           CACHE RAW INVENTORY
        ---------------------------------------------- */

        if (!raw) {

          raw = await c.env.DB.prepare(`
            SELECT
              id,
              name,
              stock_quantity,
              avg_cost_per_unit
            FROM inventory_items
            WHERE id = ?
            AND location_id = ?
          `)
          .bind(
            ing.ingredient_id,
            locationId
          )
          .first();

          inventoryCache[ing.ingredient_id] =
            raw;
        }

        if (!raw) {
          continue;
        }

        const unitCost =
          Number(raw.avg_cost_per_unit || 0);

        /* ----------------------------------------------
           DEDUCT RAW INVENTORY
        ---------------------------------------------- */

        await c.env.DB.prepare(`
          UPDATE inventory_items
          SET stock_quantity =
            ROUND(stock_quantity - ?, 4)
          WHERE id = ?
          AND location_id = ?
        `)
        .bind(
          requiredQty,
          ing.ingredient_id,
          locationId
        )
        .run();

        /* ----------------------------------------------
           MOVEMENT LOG
        ---------------------------------------------- */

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
            ?, ?, 'OUT',
            ?, ?, ?, ?,
            datetime(
              'now',
              '+5 hours',
              '+30 minutes'
            )
          )
        `)
        .bind(
          locationId,
          ing.ingredient_id,
          Number(requiredQty.toFixed(4)),
          Number(unitCost.toFixed(6)),
          referenceType,
          referenceId
        )
        .run();

        console.log("✅ RAW deducted:", {
          ingredientId: ing.ingredient_id,
          requiredQty,
          unitCost
        });
      }

      /* ==================================================
         SUB RECIPE
         🔥 AUTO PRODUCE IF NEEDED
      ================================================== */

      else if (
        ing.ingredient_type === "recipe"
      ) {

        let subRecipe =
          recipeCache[ing.ingredient_id];

        /* ----------------------------------------------
           CACHE SUB RECIPE
        ---------------------------------------------- */

        if (!subRecipe) {

          subRecipe =
            await c.env.DB.prepare(`
              SELECT
                id,
                name,
                inventory_item_id,
                output_quantity
              FROM production_recipes
              WHERE id = ?
              AND location_id = ?
            `)
            .bind(
              ing.ingredient_id,
              locationId
            )
            .first();

          recipeCache[ing.ingredient_id] =
            subRecipe;
        }

        if (
          !subRecipe ||
          !subRecipe.inventory_item_id
        ) {
          continue;
        }

        /* ----------------------------------------------
           GET CURRENT STOCK
        ---------------------------------------------- */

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
            subRecipe.inventory_item_id,
            locationId
          )
          .first();

        let currentStock =
          Number(inv?.stock_quantity || 0);

        let currentAvgCost =
          Number(inv?.avg_cost_per_unit || 0);

        /* ----------------------------------------------
           AUTO PRODUCE SHORTAGE
        ---------------------------------------------- */

        if (currentStock < requiredQty) {

          const shortage =
            requiredQty - currentStock;

          const outputQty =
            Number(
              subRecipe.output_quantity || 1
            );

          /* ------------------------------------------
             PRODUCE FULL BATCHES
          ------------------------------------------ */

          const batchesNeeded =
            Math.ceil(shortage / outputQty);

          const produceAmount =
            batchesNeeded * outputQty;

          const productionMultiplier =
            produceAmount / outputQty;

          console.log(
            "🏭 AUTO PRODUCING:",
            {
              recipeId: ing.ingredient_id,
              shortage,
              produceAmount,
              batchesNeeded
            }
          );

          /* ------------------------------------------
             RECURSIVELY PRODUCE FROM RAW
          ------------------------------------------ */

          await processRecipe(
            c,
            ing.ingredient_id,
            locationId,
            productionMultiplier,
            "PRODUCTION",
            referenceId,
            visited,
            inventoryCache,
            recipeCache
          );

          /* ------------------------------------------
             GET UPDATED RECIPE COST
          ------------------------------------------ */

          const recipeCost =
            await c.env.DB.prepare(`
              SELECT calculated_cost_per_unit
              FROM production_recipes
              WHERE id = ?
              AND location_id = ?
            `)
            .bind(
              ing.ingredient_id,
              locationId
            )
            .first();

          const producedUnitCost =
            Number(
              recipeCost?.calculated_cost_per_unit || 0
            );

          /* ------------------------------------------
             NEW STOCK
          ------------------------------------------ */

          const newStock =
            Number(
              (
                currentStock +
                produceAmount
              ).toFixed(4)
            );

          /* ------------------------------------------
             WEIGHTED AVG COST
          ------------------------------------------ */

          let newAvgCost = 0;

          if (currentStock <= 0) {

            newAvgCost =
              producedUnitCost;

          } else {

            newAvgCost =
              (
                (
                  currentStock *
                  currentAvgCost
                ) +
                (
                  produceAmount *
                  producedUnitCost
                )
              ) / newStock;
          }

          newAvgCost =
            Number(
              newAvgCost.toFixed(6)
            );

          /* ------------------------------------------
             UPDATE INVENTORY
          ------------------------------------------ */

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
            subRecipe.inventory_item_id,
            locationId
          )
          .run();

          /* ------------------------------------------
             PRODUCTION MOVEMENT
          ------------------------------------------ */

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
            locationId,
            subRecipe.inventory_item_id,
            Number(produceAmount.toFixed(4)),
            Number(
              producedUnitCost.toFixed(6)
            ),
            referenceId
          )
          .run();

          currentStock = newStock;

          currentAvgCost = newAvgCost;

          console.log(
            "✅ AUTO PRODUCTION COMPLETE:",
            {
              recipeId: ing.ingredient_id,
              produceAmount,
              newStock,
              newAvgCost
            }
          );
        }

        /* ----------------------------------------------
           DEDUCT SUB RECIPE STOCK
        ---------------------------------------------- */

        await c.env.DB.prepare(`
          UPDATE inventory_items
          SET stock_quantity =
            ROUND(stock_quantity - ?, 4)
          WHERE id = ?
          AND location_id = ?
        `)
        .bind(
          requiredQty,
          subRecipe.inventory_item_id,
          locationId
        )
        .run();

        /* ----------------------------------------------
           MOVEMENT LOG
        ---------------------------------------------- */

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
            ?, ?, 'OUT',
            ?, ?, ?, ?,
            datetime(
              'now',
              '+5 hours',
              '+30 minutes'
            )
          )
        `)
        .bind(
          locationId,
          subRecipe.inventory_item_id,
          Number(requiredQty.toFixed(4)),
          Number(currentAvgCost.toFixed(6)),
          referenceType,
          referenceId
        )
        .run();

        console.log(
          "🔻 SUB recipe deducted:",
          {
            recipeId: ing.ingredient_id,
            requiredQty
          }
        );
      }
    }

    visited.delete(recipeId);

    console.log("⬅ processRecipe END:", {
      recipeId
    });

    return true;

  } catch (err) {

    console.error(
      "🔥 processRecipe crash:",
      err
    );

    return false;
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
   OVERHEAD EXPENSES (CASH / UPI / SPLIT)
=========================================================== */

app.post("/overhead/add", async (c) => {

  // =====================================================
  // AUTH
  // =====================================================

  const payload =
    await authenticate(c);

  if (!payload) {

    return c.json(
      { error: "Unauthorized" },
      401
    );

  }

  try {

    // =====================================================
    // INPUT
    // =====================================================

    const {
      category,
      name,
      amount,
      expense_date,
      cash_amount = 0,
      upi_amount = 0
    } = await c.req.json();

    const totalAmount =
      Number(amount);

    const cashAmount =
      Number(cash_amount || 0);

    const upiAmount =
      Number(upi_amount || 0);

    // =====================================================
    // VALIDATION
    // =====================================================

    if (
      !name ||
      !isFinite(totalAmount) ||
      totalAmount <= 0
    ) {

      return c.json(
        { error: "Missing fields" },
        400
      );

    }

    if (
      Number(
        (cashAmount + upiAmount).toFixed(2)
      ) !==
      Number(
        totalAmount.toFixed(2)
      )
    ) {

      return c.json(
        {
          error:
            "Cash + UPI must equal expense amount"
        },
        400
      );

    }

    // =====================================================
    // PAYMENT METHOD
    // =====================================================

    let paymentMethod = "CASH";

    if (
      cashAmount > 0 &&
      upiAmount > 0
    ) {

      paymentMethod = "SPLIT";

    }
    else if (
      upiAmount > 0 &&
      cashAmount === 0
    ) {

      paymentMethod = "UPI";

    }

    // =====================================================
    // INSERT
    // =====================================================

    await c.env.DB.prepare(`

      INSERT INTO overhead_expenses
      (
        location_id,
        category,
        name,
        amount,
        cash_amount,
        upi_amount,
        payment_method,
        expense_date,
        created_at
      )

      VALUES
      (
        ?, ?, ?, ?, ?, ?, ?, ?,

        datetime(
          'now',
          '+5 hours',
          '+30 minutes'
        )
      )

    `)
    .bind(

      payload.location_id,

      category,

      name,

      totalAmount,

      cashAmount,

      upiAmount,

      paymentMethod,

      expense_date ||
        new Date()
          .toISOString()
          .split("T")[0]

    )
    .run();

    // =====================================================
    // SUCCESS
    // =====================================================

    return c.json({

      success: true,

      amount:
        totalAmount,

      cash_amount:
        cashAmount,

      upi_amount:
        upiAmount,

      payment_method:
        paymentMethod

    });

  } catch (err) {

    console.error(
      "❌ Overhead expense error:",
      err
    );

    return c.json(
      {
        error:
          err.message ||
          "Failed to add expense"
      },
      400
    );

  }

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

  // =====================================================
  // AUTH
  // =====================================================

  const payload =
    await authenticate(c);

  if (!payload) {

    return c.json(
      { error: "Unauthorized" },
      401
    );

  }

  try {

    // =====================================================
    // PURCHASES
    // =====================================================

    const purchases =
      await c.env.DB.prepare(`

        SELECT

          'PURCHASE' as type,

          ii.name as label,

          ip.quantity_added as qty,

          ip.total_purchase_cost as amount,

          COALESCE(
            ip.cash_amount,
            CASE
              WHEN ip.payment_method = 'CASH'
              THEN ip.total_purchase_cost
              ELSE 0
            END
          ) as cash_amount,

          COALESCE(
            ip.upi_amount,
            CASE
              WHEN ip.payment_method = 'UPI'
              THEN ip.total_purchase_cost
              ELSE 0
            END
          ) as upi_amount,

          ip.payment_method as payment_method,

          ip.purchased_at as date

        FROM inventory_purchases ip

        JOIN inventory_items ii
          ON ip.item_id = ii.id

        WHERE ip.location_id = ?

      `)
      .bind(
        payload.location_id
      )
      .all();

    // =====================================================
    // OVERHEAD
    // =====================================================

    const overhead =
      await c.env.DB.prepare(`

        SELECT

          'OVERHEAD' as type,

          name as label,

          NULL as qty,

          amount,

          COALESCE(
            cash_amount,
            CASE
              WHEN payment_method = 'CASH'
              THEN amount
              ELSE 0
            END
          ) as cash_amount,

          COALESCE(
            upi_amount,
            CASE
              WHEN payment_method = 'UPI'
              THEN amount
              ELSE 0
            END
          ) as upi_amount,

          payment_method,

          expense_date as date

        FROM overhead_expenses

        WHERE location_id = ?

      `)
      .bind(
        payload.location_id
      )
      .all();

    // =====================================================
    // MERGE
    // =====================================================

    const logs = [

      ...(purchases.results || []),

      ...(overhead.results || [])

    ];

    // =====================================================
    // SORT LATEST FIRST
    // =====================================================

    logs.sort((a, b) =>

      new Date(b.date) -
      new Date(a.date)

    );

    // =====================================================
    // RESPONSE
    // =====================================================

    return c.json({

      success: true,

      logs

    });

  } catch (err) {

    console.error(
      "❌ Expenses log error:",
      err
    );

    return c.json(
      {
        error:
          err.message ||
          "Failed to load expenses"
      },
      400
    );

  }

});

/*==========================================================
   WASTAGE
=========================================================== */

app.post("/inventory/wastage", async (c) => {

  const payload = await authenticate(c);

  if (!payload) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  try {

    // =====================================================
    // AUTO FIX → ADD NOTES COLUMN IF MISSING
    // =====================================================

    try {

      await c.env.DB.prepare(`
        ALTER TABLE inventory_movements
        ADD COLUMN notes TEXT
      `).run();

      console.log("✅ Added notes column");

    } catch (e) {

      // SQLITE throws error if column already exists
      console.log("ℹ️ notes column already exists");
    }

    const { item_id, quantity, reason } = await c.req.json();

    if (!item_id || quantity <= 0) {
      return c.json({ error: "Invalid input" }, 400);
    }

    const qty = Number(quantity);

    // =========================================
    // GET ITEM
    // =========================================

    const item = await c.env.DB.prepare(`
      SELECT
        id,
        name,
        recipe_id,
        stock_quantity,
        avg_cost_per_unit
      FROM inventory_items
      WHERE id = ?
      AND location_id = ?
      AND is_deleted = 0
    `)
    .bind(item_id, payload.location_id)
    .first();

    if (!item) {
      return c.json({ error: "Item not found" }, 404);
    }

    let currentStock =
      Number(item.stock_quantity || 0);

    const avgCost =
      Number(item.avg_cost_per_unit || 0);

    // ==================================================
    // AUTO PRODUCE SUB-RECIPE IF STOCK IS LOW
    // ==================================================

    if (item.recipe_id && currentStock < qty) {

      const neededQty = qty - currentStock;

      console.log("🔥 AUTO PRODUCING SUB-RECIPE", {
        item: item.name,
        recipe_id: item.recipe_id,
        neededQty
      });

      // =========================================
      // GET RECIPE INGREDIENTS
      // =========================================

      const ingredients = await c.env.DB.prepare(`
        SELECT
          pi.item_id,
          pi.quantity_required,
          ii.name,
          ii.stock_quantity
        FROM production_ingredients pi
        JOIN inventory_items ii
          ON ii.id = pi.item_id
        WHERE pi.recipe_id = ?
        AND ii.location_id = ?
      `)
      .bind(
        item.recipe_id,
        payload.location_id
      )
      .all();

      const ingredientList =
        ingredients.results || [];

      if (!ingredientList.length) {

        return c.json({
          error: "No recipe ingredients found"
        }, 400);
      }

      // =========================================
      // CHECK RAW STOCK
      // =========================================

      for (const ing of ingredientList) {

        const requiredQty =
          Number(ing.quantity_required) * neededQty;

        const rawStock =
          Number(ing.stock_quantity || 0);

        if (rawStock < requiredQty) {

          return c.json({
            error: `Insufficient ingredient stock: ${ing.name}`
          }, 400);
        }
      }

      // =========================================
      // DEDUCT RAW INGREDIENTS
      // =========================================

      for (const ing of ingredientList) {

        const requiredQty =
          Number(ing.quantity_required) * neededQty;

        const rawStock =
          Number(ing.stock_quantity || 0);

        const newRawStock =
          rawStock - requiredQty;

        // UPDATE RAW STOCK

        await c.env.DB.prepare(`
          UPDATE inventory_items
          SET stock_quantity = ?
          WHERE id = ?
          AND location_id = ?
        `)
        .bind(
          newRawStock,
          ing.item_id,
          payload.location_id
        )
        .run();

        // MOVEMENT LOG

        await c.env.DB.prepare(`
          INSERT INTO inventory_movements (
            location_id,
            item_id,
            movement_type,
            quantity,
            reference_type,
            reference_id,
            cost_per_unit,
            created_at,
            notes
          )
          VALUES (
            ?, ?, 'OUT',
            ?, 'AUTO_PRODUCTION',
            ?, 0,
            datetime('now','+5 hours','+30 minutes'),
            ?
          )
        `)
        .bind(
          payload.location_id,
          ing.item_id,
          requiredQty,
          item.recipe_id,
          `Auto production for ${item.name}`
        )
        .run();
      }

      // =========================================
      // ADD PRODUCED SUB-RECIPE STOCK
      // =========================================

      const producedStock =
        currentStock + neededQty;

      await c.env.DB.prepare(`
        UPDATE inventory_items
        SET stock_quantity = ?
        WHERE id = ?
        AND location_id = ?
      `)
      .bind(
        producedStock,
        item_id,
        payload.location_id
      )
      .run();

      // PRODUCTION MOVEMENT

      await c.env.DB.prepare(`
        INSERT INTO inventory_movements (
          location_id,
          item_id,
          movement_type,
          quantity,
          reference_type,
          reference_id,
          cost_per_unit,
          created_at,
          notes
        )
        VALUES (
          ?, ?, 'IN',
          ?, 'AUTO_PRODUCTION',
          ?, ?,
          datetime('now','+5 hours','+30 minutes'),
          ?
        )
      `)
      .bind(
        payload.location_id,
        item_id,
        neededQty,
        item.recipe_id,
        avgCost,
        `Auto produced ${item.name}`
      )
      .run();

      currentStock = producedStock;
    }

    // =========================================
    // FINAL STOCK VALIDATION
    // =========================================

    if (currentStock < qty) {

      return c.json({
        error: "Not enough stock"
      }, 400);
    }

    // =========================================
    // FINAL WASTAGE DEDUCTION
    // =========================================

    const newStock = currentStock - qty;

    await c.env.DB.prepare(`
      UPDATE inventory_items
      SET stock_quantity = ?
      WHERE id = ?
      AND location_id = ?
    `)
    .bind(
      newStock,
      item_id,
      payload.location_id
    )
    .run();

    // =========================================
    // MOVEMENT LOG
    // =========================================

    await c.env.DB.prepare(`
      INSERT INTO inventory_movements (
        location_id,
        item_id,
        movement_type,
        quantity,
        reference_type,
        reference_id,
        cost_per_unit,
        created_at,
        notes
      )
      VALUES (
        ?, ?, 'OUT',
        ?, ?, NULL, ?,
        datetime('now','+5 hours','+30 minutes'),
        ?
      )
    `)
    .bind(
      payload.location_id,
      item_id,
      qty,
      item.recipe_id
        ? "WASTAGE_SUB_RECIPE"
        : "WASTAGE",
      avgCost,
      reason || "WASTAGE"
    )
    .run();

    return c.json({
      success: true,
      auto_produced: item.recipe_id ? true : false,
      final_stock: newStock
    });

  } catch (err) {

    console.error("❌ WASTAGE ERROR:", err);

    return c.json({
      error: "Server error"
    }, 500);
  }
});

export { processRecipe };
export default app;
