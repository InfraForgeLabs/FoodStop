import { Hono } from "hono";
import { authenticate } from "./auth.js";
import { processRecipe } from "./inventory.js";

const app = new Hono();

/* ============================================================
   GET PRODUCTION RECIPES
   SHARED / SEPARATE INVENTORY AWARE
============================================================ */

app.get("/production/recipes", async (c) => {

  // =========================
  // 🔐 AUTH
  // =========================

  const payload =
    await authenticate(c);

  if (!payload) {

    return c.json({
      error: "Unauthorized"
    }, 401);

  }


  // =========================
  // 📦 INVENTORY LOCATION
  // =========================
  //
  // MAIN:
  //   own inventory
  //
  // OUTLET + SHARED:
  //   parent MAIN inventory
  //
  // OUTLET + SEPARATE:
  //   own outlet inventory
  //
  // =========================

  const inventoryLocationId =
    payload.inventory_location_id ||
    payload.location_id;


  if (!inventoryLocationId) {

    return c.json({
      error:
        "Inventory location not configured"
    }, 400);

  }


  // =========================
  // 🔎 RECIPE TYPE FILTER
  // =========================

  const type =
    c.req.query("type");


  // =========================
  // QUERY
  // =========================

  let query = `
    SELECT
      id,
      name,
      output_quantity,
      output_unit,
      recipe_type,
      inventory_item_id
    FROM production_recipes
    WHERE location_id = ?
  `;


  const binds = [
    inventoryLocationId
  ];


  // =========================
  // OPTIONAL TYPE
  // =========================

  if (type) {

    query +=
      " AND recipe_type = ?";

    binds.push(type);

  }


  // =========================
  // ORDER
  // =========================

  query +=
    " ORDER BY name ASC";


  // =========================
  // EXECUTE
  // =========================

  const recipes =
    await c.env.DB.prepare(query)
      .bind(...binds)
      .all();


  // =========================
  // RESPONSE
  // =========================

  return c.json({

    recipes:
      recipes.results || [],

    inventory_location_id:
      inventoryLocationId

  });

});

/* ============================================================
   CREATE PRODUCTION RECIPE
   SHARED / SEPARATE INVENTORY AWARE
============================================================ */

app.post("/production/create", async (c) => {

  // =========================
  // 🔐 AUTH
  // =========================

  const payload =
    await authenticate(c);

  if (!payload) {

    return c.json({
      error: "Unauthorized"
    }, 401);

  }


  // =========================
  // 📦 INVENTORY LOCATION
  // =========================
  //
  // MAIN:
  //   own inventory
  //
  // OUTLET + SHARED:
  //   parent MAIN inventory
  //
  // OUTLET + SEPARATE:
  //   own outlet inventory
  //
  // =========================

  const inventoryLocationId =
    payload.inventory_location_id ||
    payload.location_id;


  if (!inventoryLocationId) {

    return c.json({
      error:
        "Inventory location not configured"
    }, 400);

  }


  // =========================
  // INPUT
  // =========================

  const {
    name,
    output_quantity,
    unit,
    recipe_type
  } = await c.req.json();


  // =========================
  // VALIDATION
  // =========================

  if (
    !name ||
    !output_quantity ||
    !unit ||
    !recipe_type
  ) {

    return c.json({
      error:
        "Missing fields"
    }, 400);

  }


  // =========================
  // CREATE RECIPE FIRST
  // =========================

  const recipeResult =
    await c.env.DB.prepare(`
      INSERT INTO production_recipes
      (
        location_id,
        name,
        output_quantity,
        output_unit,
        recipe_type,
        created_at
      )
      VALUES
      (
        ?, ?, ?, ?, ?,
        datetime(
          'now',
          '+5 hours',
          '+30 minutes'
        )
      )
    `)
    .bind(
      inventoryLocationId,
      name.trim(),
      output_quantity,
      unit,
      recipe_type
    )
    .run();


  const recipeId =
    recipeResult.meta.last_row_id;


  let inventoryItemId =
    null;


  // =====================================================
  // CREATE INVENTORY ITEM
  // ONLY FOR SUB-RECIPES
  // =====================================================

  if (
    recipe_type === "sub"
  ) {

    const invResult =
      await c.env.DB.prepare(`
        INSERT INTO inventory_items
        (
          location_id,
          name,
          unit,
          stock_quantity,
          avg_cost_per_unit,
          recipe_id,
          created_at
        )
        VALUES
        (
          ?, ?, ?, 0, 0, ?,
          datetime(
            'now',
            '+5 hours',
            '+30 minutes'
          )
        )
      `)
      .bind(
        inventoryLocationId,
        name.trim(),
        unit,
        recipeId
      )
      .run();


    inventoryItemId =
      invResult.meta.last_row_id;


    // ===================================================
    // LINK INVENTORY ITEM TO RECIPE
    // ===================================================

    await c.env.DB.prepare(`
      UPDATE production_recipes
      SET
        inventory_item_id = ?
      WHERE id = ?
        AND location_id = ?
    `)
    .bind(
      inventoryItemId,
      recipeId,
      inventoryLocationId
    )
    .run();

  }


  // =========================
  // RESPONSE
  // =========================

  return c.json({

    success:
      true,

    recipe_id:
      recipeId,

    inventory_item_id:
      inventoryItemId,

    inventory_location_id:
      inventoryLocationId

  });

});

/* ============================================================
   ADD INGREDIENT
   SHARED / SEPARATE INVENTORY AWARE
============================================================ */

app.post("/production/ingredient", async (c) => {

  // =========================
  // 🔐 AUTH
  // =========================

  const payload =
    await authenticate(c);

  if (!payload) {

    return c.json({
      error: "Unauthorized"
    }, 401);

  }


  // =========================
  // 📦 INVENTORY LOCATION
  // =========================

  const inventoryLocationId =
    payload.inventory_location_id ||
    payload.location_id;


  if (!inventoryLocationId) {

    return c.json({
      error:
        "Inventory location not configured"
    }, 400);

  }


  // =========================
  // INPUT
  // =========================

  const {
    recipe_id,
    ingredient_id,
    ingredient_type,
    quantity_required
  } = await c.req.json();


  // =========================
  // VALIDATION
  // =========================

  if (
    !recipe_id ||
    !ingredient_id ||
    !ingredient_type ||
    !quantity_required
  ) {

    return c.json({
      error:
        "Missing fields"
    }, 400);

  }


  // =====================================================
  // VERIFY RECIPE BELONGS TO INVENTORY LOCATION
  // =====================================================

  const recipe =
    await c.env.DB.prepare(`
      SELECT id
      FROM production_recipes
      WHERE id = ?
        AND location_id = ?
      LIMIT 1
    `)
    .bind(
      recipe_id,
      inventoryLocationId
    )
    .first();


  if (!recipe) {

    return c.json({
      error:
        "Recipe not found"
    }, 404);

  }


  // =====================================================
  // VERIFY INGREDIENT BELONGS TO SAME INVENTORY
  // =====================================================
  //
  // Raw ingredient:
  //   inventory_items.id
  //
  // Sub-recipe:
  //   inventory_items.id as well
  //
  // Both must belong to the same
  // inventory location.
  //
  // =====================================================

  const ingredient =
    await c.env.DB.prepare(`
      SELECT id
      FROM inventory_items
      WHERE id = ?
        AND location_id = ?
        AND is_deleted = 0
      LIMIT 1
    `)
    .bind(
      ingredient_id,
      inventoryLocationId
    )
    .first();


  if (!ingredient) {

    return c.json({
      error:
        "Ingredient not found in this inventory"
    }, 404);

  }


  // =====================================================
  // INSERT INGREDIENT
  // =====================================================

  await c.env.DB.prepare(`
    INSERT INTO production_ingredients
    (
      location_id,
      recipe_id,
      ingredient_type,
      ingredient_id,
      quantity_required
    )
    VALUES (?, ?, ?, ?, ?)
  `)
  .bind(
    inventoryLocationId,
    recipe_id,
    ingredient_type,
    ingredient_id,
    quantity_required
  )
  .run();


  // =========================
  // RESPONSE
  // =========================

  return c.json({

    success:
      true,

    recipe_id:
      recipe_id,

    ingredient_id:
      ingredient_id,

    inventory_location_id:
      inventoryLocationId

  });

});

/* ============================================================
   GET INGREDIENTS (DYNAMIC COST)
   SHARED / SEPARATE INVENTORY AWARE
============================================================ */

app.get("/production/ingredients/:id", async (c) => {

  // =========================
  // 🔐 AUTH
  // =========================

  const payload =
    await authenticate(c);

  if (!payload) {

    return c.json({
      error: "Unauthorized"
    }, 401);

  }


  // =========================
  // 📦 INVENTORY LOCATION
  // =========================

  const inventoryLocationId =
    payload.inventory_location_id ||
    payload.location_id;


  if (!inventoryLocationId) {

    return c.json({
      error:
        "Inventory location not configured"
    }, 400);

  }


  // =========================
  // RECIPE ID
  // =========================

  const recipeId =
    c.req.param("id");


  if (!recipeId) {

    return c.json({
      error:
        "Recipe ID required"
    }, 400);

  }


  // =====================================================
  // VERIFY RECIPE BELONGS TO INVENTORY
  // =====================================================

  const recipe =
    await c.env.DB.prepare(`
      SELECT id
      FROM production_recipes
      WHERE id = ?
        AND location_id = ?
      LIMIT 1
    `)
    .bind(
      recipeId,
      inventoryLocationId
    )
    .first();


  if (!recipe) {

    return c.json({
      error:
        "Recipe not found"
    }, 404);

  }


  // =====================================================
  // GET INGREDIENTS
  // =====================================================

  const ingredients =
    await c.env.DB.prepare(`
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

          THEN ROUND(
            pi.quantity_required *
            COALESCE(
              i.avg_cost_per_unit,
              0
            ),
            4
          )


          WHEN pi.ingredient_type = 'recipe'

          THEN ROUND(
            pi.quantity_required *
            COALESCE(
              pr.calculated_cost_per_unit,
              0
            ),
            4
          )


          ELSE 0

        END AS cost


      FROM production_ingredients pi


      LEFT JOIN inventory_items i

        ON pi.ingredient_id = i.id
        AND i.location_id = ?


      LEFT JOIN production_recipes pr

        ON pi.ingredient_id = pr.id
        AND pr.location_id = ?


      WHERE pi.location_id = ?

        AND pi.recipe_id = ?

    `)
    .bind(
      inventoryLocationId,
      inventoryLocationId,
      inventoryLocationId,
      recipeId
    )
    .all();


  // =========================
  // RESPONSE
  // =========================

  return c.json({

    ingredients:
      ingredients.results || [],

    inventory_location_id:
      inventoryLocationId

  });

});

/* ============================================================
   DELETE INGREDIENT
   SHARED / SEPARATE INVENTORY AWARE
   AUTO RECALC
============================================================ */

app.post("/production/ingredient/delete", async (c) => {

  // =========================
  // AUTH
  // =========================

  const payload =
    await authenticate(c);

  if (!payload) {

    return c.json({
      error: "Unauthorized"
    }, 401);

  }


  // =========================
  // INVENTORY LOCATION
  // =========================

  const inventoryLocationId =
    payload.inventory_location_id ||
    payload.location_id;


  if (!inventoryLocationId) {

    return c.json({
      error:
        "Inventory location not configured"
    }, 400);

  }


  // =========================
  // INPUT
  // =========================

  const {
    ingredient_id
  } = await c.req.json();


  if (!ingredient_id) {

    return c.json({
      error:
        "Missing ingredient_id"
    }, 400);

  }


  try {

    // =====================================================
    // 1. GET RECIPE ID
    // =====================================================

    const ingredient =
      await c.env.DB.prepare(`
        SELECT
          recipe_id
        FROM production_ingredients
        WHERE id = ?
          AND location_id = ?
        LIMIT 1
      `)
      .bind(
        ingredient_id,
        inventoryLocationId
      )
      .first();


    if (!ingredient) {

      return c.json({
        error:
          "Ingredient not found"
      }, 404);

    }


    const recipeId =
      ingredient.recipe_id;


    // =====================================================
    // 2. DELETE INGREDIENT
    // =====================================================

    await c.env.DB.prepare(`
      DELETE FROM production_ingredients
      WHERE id = ?
        AND location_id = ?
    `)
    .bind(
      ingredient_id,
      inventoryLocationId
    )
    .run();


    // =====================================================
    // 3. RECALCULATE RECIPE COST
    // =====================================================

    await recalculateRecipe(
      c,
      recipeId,
      inventoryLocationId
    );


    // =====================================================
    // RESPONSE
    // =====================================================

    return c.json({

      success:
        true,

      recipe_id:
        recipeId,

      inventory_location_id:
        inventoryLocationId

    });


  }
  catch (err) {

    console.error(
      "DELETE INGREDIENT ERROR:",
      err
    );


    return c.json({

      error:
        "Delete failed",

      details:
        err.message

    }, 500);

  }

});

/* ============================================================
   DELETE RECIPE
   SHARED / SEPARATE INVENTORY AWARE
============================================================ */

app.post("/production/delete", async (c) => {

  // =========================
  // 🔐 AUTH
  // =========================

  const payload =
    await authenticate(c);

  if (!payload) {

    return c.json({
      error: "Unauthorized"
    }, 401);

  }


  // =========================
  // 📦 INVENTORY LOCATION
  // =========================

  const inventoryLocationId =
    payload.inventory_location_id ||
    payload.location_id;


  if (!inventoryLocationId) {

    return c.json({
      error:
        "Inventory location not configured"
    }, 400);

  }


  // =========================
  // INPUT
  // =========================

  const {
    recipe_id
  } = await c.req.json();


  if (!recipe_id) {

    return c.json({
      error:
        "Missing recipe_id"
    }, 400);

  }


  // =====================================================
  // GET LINKED INVENTORY ITEM
  // =====================================================

  const recipe =
    await c.env.DB.prepare(`
      SELECT
        inventory_item_id,
        name
      FROM production_recipes
      WHERE id = ?
        AND location_id = ?
      LIMIT 1
    `)
    .bind(
      recipe_id,
      inventoryLocationId
    )
    .first();


  if (!recipe) {

    return c.json({
      error:
        "Recipe not found"
    }, 404);

  }


  const inventoryItemId =
    recipe.inventory_item_id;


  // =====================================================
  // DELETE INGREDIENTS
  // =====================================================

  await c.env.DB.prepare(`
    DELETE FROM production_ingredients
    WHERE recipe_id = ?
      AND location_id = ?
  `)
  .bind(
    recipe_id,
    inventoryLocationId
  )
  .run();


  // =====================================================
  // DELETE RECIPE
  // =====================================================

  await c.env.DB.prepare(`
    DELETE FROM production_recipes
    WHERE id = ?
      AND location_id = ?
  `)
  .bind(
    recipe_id,
    inventoryLocationId
  )
  .run();


  // =====================================================
  // ARCHIVE LINKED INVENTORY ITEM
  // =====================================================

  if (inventoryItemId) {

    await c.env.DB.prepare(`
      UPDATE inventory_items
      SET
        is_deleted = 1
      WHERE id = ?
        AND location_id = ?
    `)
    .bind(
      inventoryItemId,
      inventoryLocationId
    )
    .run();

  }


  // =====================================================
  // AUDIT LOG
  // =====================================================
  //
  // Keep audit log tied to the actual logged-in
  // location, not necessarily the inventory location.
  //
  // Example:
  //
  // Outlet + Shared
  //   inventoryLocationId = MAIN
  //   payload.location_id = OUTLET
  //
  // The audit should say WHO/WHERE performed it.
  //
  // =====================================================

  await c.env.DB.prepare(`
    INSERT INTO audit_logs
    (
      action,
      entity,
      entity_id,
      user_id,
      location_id,
      metadata
    )
    VALUES (?, ?, ?, ?, ?, ?)
  `)
  .bind(
    "DELETE_RECIPE",
    "production_recipe",
    recipe_id,
    payload.user_id || 0,
    payload.location_id,
    JSON.stringify({
      name:
        recipe.name,

      inventory_location_id:
        inventoryLocationId
    })
  )
  .run();


  // =====================================================
  // RESPONSE
  // =====================================================

  return c.json({

    success:
      true,

    recipe_id:
      recipe_id,

    inventory_location_id:
      inventoryLocationId

  });

});

/* ============================================================
   RUN PRODUCTION
   SHARED / SEPARATE INVENTORY AWARE
   INCREMENT STOCK + UPDATE AVG COST
============================================================ */

app.post("/production/run", async (c) => {

  // =====================================================
  // AUTH
  // =====================================================

  const payload =
    await authenticate(c);

  if (!payload) {

    return c.json({
      error: "Unauthorized"
    }, 401);

  }


  // =====================================================
  // INVENTORY LOCATION
  // =====================================================

  const inventoryLocationId =
    payload.inventory_location_id ||
    payload.location_id;


  if (!inventoryLocationId) {

    return c.json({
      error:
        "Inventory location not configured"
    }, 400);

  }


  // =====================================================
  // INPUT
  // =====================================================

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

    // ===================================================
    // GET RECIPE
    // ===================================================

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
        LIMIT 1
      `)
      .bind(
        recipe_id,
        inventoryLocationId
      )
      .first();


    if (!recipe) {

      return c.json({
        error:
          "Recipe not found"
      }, 404);

    }


    // ===================================================
    // ONLY SUB RECIPES CAN BE PRODUCED
    // ===================================================

    if (
      recipe.recipe_type !== "sub"
    ) {

      return c.json({
        error:
          "Only sub recipes can be produced"
      }, 400);

    }


    if (
      !recipe.inventory_item_id
    ) {

      return c.json({
        error:
          "Recipe inventory link missing"
      }, 400);

    }


    // ===================================================
    // MULTIPLIER
    // ===================================================

    const outputQty =
      Number(
        recipe.output_quantity || 1
      );


    const produceQty =
      Number(quantity);


    const multiplier =
      produceQty /
      outputQty;


    console.log(
      "🏭 MANUAL PRODUCTION:",
      {
        recipe_id,
        produceQty,
        multiplier,
        inventoryLocationId
      }
    );


    // ===================================================
    // RECURSIVELY DEDUCT INGREDIENTS
    // ===================================================
    //
    // IMPORTANT:
    // processRecipe must also operate against
    // inventoryLocationId.
    //
    // ===================================================

    const totalCost =
      await processRecipe(
        c,
        recipe_id,
        inventoryLocationId,
        multiplier,
        "PRODUCTION",
        recipe_id
      );


    // ===================================================
    // GET CURRENT INVENTORY
    // ===================================================

    const inv =
      await c.env.DB.prepare(`
        SELECT
          stock_quantity,
          avg_cost_per_unit
        FROM inventory_items
        WHERE id = ?
          AND location_id = ?
        LIMIT 1
      `)
      .bind(
        recipe.inventory_item_id,
        inventoryLocationId
      )
      .first();


    const oldStock =
      Number(
        inv?.stock_quantity || 0
      );


    const oldAvgCost =
      Number(
        inv?.avg_cost_per_unit || 0
      );


    // ===================================================
    // NEW STOCK
    // ===================================================

    const newStock =
      Number(
        (
          oldStock +
          produceQty
        ).toFixed(4)
      );


    // ===================================================
    // PRODUCED UNIT COST
    // ===================================================

    const producedUnitCost =
      totalCost /
      produceQty;


    // ===================================================
    // WEIGHTED AVERAGE COST
    // ===================================================

    let newAvgCost = 0;


    if (
      oldStock <= 0
    ) {

      newAvgCost =
        producedUnitCost;

    }
    else {

      newAvgCost =
        (
          (
            oldStock *
            oldAvgCost
          ) +
          (
            produceQty *
            producedUnitCost
          )
        ) /
        newStock;

    }


    newAvgCost =
      Number(
        newAvgCost.toFixed(6)
      );


    // ===================================================
    // UPDATE INVENTORY
    // ===================================================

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
      inventoryLocationId
    )
    .run();


    // ===================================================
    // UPDATE RECIPE COST
    // ===================================================

    await c.env.DB.prepare(`
      UPDATE production_recipes
      SET
        calculated_cost_per_unit = ?
      WHERE id = ?
        AND location_id = ?
    `)
    .bind(
      Number(
        producedUnitCost.toFixed(6)
      ),
      recipe_id,
      inventoryLocationId
    )
    .run();


    // ===================================================
    // INVENTORY MOVEMENT
    // =====================================================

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
      inventoryLocationId,
      recipe.inventory_item_id,
      Number(
        produceQty.toFixed(4)
      ),
      Number(
        producedUnitCost.toFixed(6)
      ),
      recipe_id
    )
    .run();


    // ===================================================
    // SUCCESS LOG
    // ===================================================

    console.log(
      "✅ PRODUCTION COMPLETE:",
      {
        recipe_id,
        produceQty,
        totalCost,
        newStock,
        newAvgCost,
        inventoryLocationId
      }
    );


    // ===================================================
    // RESPONSE
    // ===================================================

    return c.json({

      success:
        true,

      recipe_id:
        recipe_id,

      recipe_name:
        recipe.name,

      produced_quantity:
        produceQty,

      total_cost:
        Number(
          totalCost.toFixed(4)
        ),

      produced_unit_cost:
        Number(
          producedUnitCost.toFixed(6)
        ),

      new_stock:
        newStock,

      new_avg_cost:
        newAvgCost,

      inventory_location_id:
        inventoryLocationId

    });


  }
  catch (err) {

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

/* ============================================================
   CALCULATE RECIPE COST
   SHARED / SEPARATE INVENTORY AWARE
============================================================ */

export async function calculateRecipeCost(
  c,
  recipe_id,
  location_id,
  visited = new Set()
) {

  // =====================================================
  // CIRCULAR RECIPE PROTECTION
  // =====================================================

  if (visited.has(Number(recipe_id))) {

    throw new Error(
      "Circular recipe detected"
    );

  }

  visited.add(
    Number(recipe_id)
  );


  try {

    // ===================================================
    // GET INGREDIENTS
    // ===================================================

    const ingredients =
      await c.env.DB.prepare(`
        SELECT
          id,
          recipe_id,
          ingredient_type,
          ingredient_id,
          quantity_required
        FROM production_ingredients
        WHERE recipe_id = ?
          AND location_id = ?
      `)
      .bind(
        recipe_id,
        location_id
      )
      .all();


    if (
      !ingredients ||
      !ingredients.results
    ) {

      return 0;

    }


    let totalCost = 0;


    // ===================================================
    // CALCULATE EACH INGREDIENT
    // ===================================================

    for (
      const ing of
      ingredients.results
    ) {

      const quantity =
        Number(
          ing.quantity_required || 0
        );


      if (
        quantity <= 0
      ) {

        continue;

      }


      // =================================================
      // RAW INGREDIENT
      // =================================================

      if (
        ing.ingredient_type === "raw"
      ) {

        const item =
          await c.env.DB.prepare(`
            SELECT
              avg_cost_per_unit
            FROM inventory_items
            WHERE id = ?
              AND location_id = ?
              AND is_deleted = 0
            LIMIT 1
          `)
          .bind(
            ing.ingredient_id,
            location_id
          )
          .first();


        const unitCost =
          Number(
            item?.avg_cost_per_unit || 0
          );


        totalCost +=
          unitCost *
          quantity;


        continue;

      }


      // =================================================
      // SUB-RECIPE
      // =================================================

      if (
        ing.ingredient_type === "recipe"
      ) {

        const sub =
          await c.env.DB.prepare(`
            SELECT
              id,
              calculated_cost_per_unit
            FROM production_recipes
            WHERE id = ?
              AND location_id = ?
            LIMIT 1
          `)
          .bind(
            ing.ingredient_id,
            location_id
          )
          .first();


        if (!sub) {

          throw new Error(
            `Sub-recipe ${ing.ingredient_id} not found`
          );

        }


        const portionCost =
          Number(
            sub.calculated_cost_per_unit || 0
          );


        totalCost +=
          portionCost *
          quantity;


        continue;

      }

    }


    return totalCost;


  }
  finally {

    // ================================================
    // Allow same recipe to be used elsewhere
    // after this branch completes.
    // ================================================

    visited.delete(
      Number(recipe_id)
    );

  }

}

/* ============================================================
   RECALCULATE RECIPE
   SHARED / SEPARATE INVENTORY AWARE
============================================================ */

export async function recalculateRecipe(
  c,
  recipeId,
  inventoryLocationId,
  visited = new Set()
) {

  console.log("=================================");
  console.log("🔥 RECALCULATE START");
  console.log("Recipe ID:", recipeId);
  console.log(
    "Inventory Location ID:",
    inventoryLocationId
  );


  // =====================================================
  // VALIDATE INVENTORY LOCATION
  // =====================================================

  if (!inventoryLocationId) {

    throw new Error(
      "Inventory location not configured"
    );

  }


  // =====================================================
  // CIRCULAR RECIPE PROTECTION
  // =====================================================

  const numericRecipeId =
    Number(recipeId);

  if (
    visited.has(numericRecipeId)
  ) {

    console.log(
      "⚠ Circular recipe detected:",
      recipeId
    );

    throw new Error(
      "Circular recipe detected"
    );

  }

  visited.add(
    numericRecipeId
  );


  try {

    // ===================================================
    // CALCULATE CURRENT RECIPE COST
    // ===================================================

    const totalCost =
      await calculateRecipeCost(
        c,
        recipeId,
        inventoryLocationId
      );


    console.log(
      "💰 Calculated Cost:",
      totalCost
    );


    // ===================================================
    // UPDATE RECIPE COST
    // ===================================================

    const updateResult =
      await c.env.DB.prepare(`
        UPDATE production_recipes
        SET
          calculated_cost_per_unit = ?
        WHERE id = ?
          AND location_id = ?
      `)
      .bind(
        Number(
          totalCost || 0
        ),
        recipeId,
        inventoryLocationId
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


    // ===================================================
    // FIND PARENT RECIPES
    // ===================================================

    const parents =
      await c.env.DB.prepare(`
        SELECT DISTINCT
          recipe_id
        FROM production_ingredients
        WHERE ingredient_type = 'recipe'
          AND ingredient_id = ?
          AND location_id = ?
      `)
      .bind(
        recipeId,
        inventoryLocationId
      )
      .all();


    console.log(
      "📦 Parent Recipes Found:",
      parents.results?.length || 0
    );


    // ===================================================
    // RECALCULATE PARENTS
    // ===================================================

    for (
      const p of
      parents.results || []
    ) {

      console.log(
        "⬆ Recalculating Parent:",
        p.recipe_id
      );


      await recalculateRecipe(
        c,
        p.recipe_id,
        inventoryLocationId,
        visited
      );

    }


    console.log(
      "🏁 RECALCULATE COMPLETE:",
      recipeId
    );


    console.log(
      "================================="
    );


    return {
      success: true,
      recipe_id: recipeId,
      calculated_cost:
        Number(totalCost || 0)
    };


  }
  finally {

    // =================================================
    // REMOVE FROM CURRENT RECURSION PATH
    // =================================================

    visited.delete(
      numericRecipeId
    );

  }

}


/* ============================================================
   RECALCULATE COST
   SHARED / SEPARATE INVENTORY AWARE
============================================================ */

app.post("/production/recalculate-cost", async (c) => {

  // =========================
  // AUTH
  // =========================

  const payload =
    await authenticate(c);

  if (!payload) {

    return c.json({
      error: "Unauthorized"
    }, 401);

  }


  // =========================
  // INVENTORY LOCATION
  // =========================

  const inventoryLocationId =
    payload.inventory_location_id ||
    payload.location_id;


  if (!inventoryLocationId) {

    return c.json({
      error:
        "Inventory location not configured"
    }, 400);

  }


  // =========================
  // INPUT
  // =========================

  const {
    recipe_id
  } = await c.req.json();


  if (!recipe_id) {

    return c.json({
      error:
        "Missing recipe_id"
    }, 400);

  }


  console.log(
    "----- RECIPE COST RECALCULATION -----"
  );

  console.log(
    "Recipe ID:",
    recipe_id
  );

  console.log(
    "Inventory Location ID:",
    inventoryLocationId
  );


  try {

    // =====================================================
    // GET RECIPE
    // =====================================================

    const recipe =
      await c.env.DB.prepare(`
        SELECT
          id,
          name,
          output_quantity
        FROM production_recipes
        WHERE id = ?
          AND location_id = ?
        LIMIT 1
      `)
      .bind(
        recipe_id,
        inventoryLocationId
      )
      .first();


    console.log(
      "Recipe DB result:",
      recipe
    );


    if (!recipe) {

      console.log(
        "❌ Recipe not found"
      );

      return c.json({
        error:
          "Recipe not found"
      }, 400);

    }


    // =====================================================
    // CALCULATE COST
    // =====================================================

    const totalCost =
      await calculateRecipeCost(
        c,
        recipe_id,
        inventoryLocationId
      );


    console.log(
      "Calculated total ingredient cost:",
      totalCost
    );


    // =====================================================
    // STORE PORTION COST
    // =====================================================

    const portionCost =
      Number(
        totalCost || 0
      );


    console.log(
      "Portion Cost (to store):",
      portionCost
    );


    const updateResult =
      await c.env.DB.prepare(`
        UPDATE production_recipes
        SET
          calculated_cost_per_unit = ?
        WHERE id = ?
          AND location_id = ?
      `)
      .bind(
        portionCost,
        recipe_id,
        inventoryLocationId
      )
      .run();


    console.log(
      "Update Result:",
      updateResult
    );


    if (
      !updateResult.success
    ) {

      console.log(
        "⚠️ Update did not succeed"
      );

    }


    if (
      updateResult.meta &&
      updateResult.meta.changes === 0
    ) {

      console.log(
        "⚠️ No rows updated - possible location mismatch"
      );

    }


    console.log(
      "----- RECALCULATION COMPLETE -----"
    );


    // =====================================================
    // RESPONSE
    // =====================================================

    return c.json({

      success:
        true,

      cost_per_portion:
        portionCost,

      output_quantity:
        recipe.output_quantity,

      inventory_location_id:
        inventoryLocationId

    });


  }
  catch (err) {

    console.error(
      "❌ Recipe cost recalculation error:",
      err
    );


    return c.json({

      error:
        err.message ||
        "Cost recalculation failed"

    }, 500);

  }

});

export default app;
