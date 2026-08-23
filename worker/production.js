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

   IMPORTANT DATA MODEL:

   RAW INGREDIENT
   -------------
   frontend sends:
     ingredient_id = inventory_items.id

   example:
     Mozzarella = inventory_items.id 385

   stored:
     production_ingredients.ingredient_id = 385


   SUB-RECIPE
   ----------
   frontend sends:
     ingredient_id = production_recipes.id

   example:
     Rumali Roti = production_recipes.id 300

   endpoint resolves:
     production_recipes.id 300
          ↓
     inventory_items.recipe_id 300
          ↓
     inventory_items.id 363

   stored:
     production_ingredients.ingredient_id = 363


   This keeps production_ingredients.ingredient_id
   consistently pointing to inventory_items.id.
============================================================ */

app.post("/production/ingredient", async (c) => {

  try {

    // =========================================================
    // AUTH
    // =========================================================

    const payload =
      await authenticate(c);


    if (!payload) {

      return c.json({
        error: "Unauthorized"
      }, 401);

    }


    // =========================================================
    // INVENTORY LOCATION
    // =========================================================

    const inventoryLocationId =
      payload.inventory_location_id ||
      payload.location_id;


    if (!inventoryLocationId) {

      return c.json({
        error:
          "Inventory location not configured"
      }, 400);

    }


    // =========================================================
    // INPUT
    // =========================================================

    const {
      recipe_id,
      ingredient_id,
      ingredient_type,
      quantity_required
    } = await c.req.json();


    // =========================================================
    // NORMALIZE TYPE
    // =========================================================

    const ingredientType =
      String(
        ingredient_type || ""
      )
      .trim()
      .toLowerCase();


    // =========================================================
    // VALIDATE BASIC INPUT
    // =========================================================

    if (!recipe_id) {

      return c.json({
        error:
          "Recipe ID is required"
      }, 400);

    }


    if (!ingredient_id) {

      return c.json({
        error:
          "Ingredient ID is required"
      }, 400);

    }


    if (
      ingredientType !== "raw" &&
      ingredientType !== "recipe"
    ) {

      return c.json({
        error:
          "Ingredient type must be raw or recipe"
      }, 400);

    }


    const quantity =
      Number(
        quantity_required
      );


    if (
      !Number.isFinite(quantity) ||
      quantity <= 0
    ) {

      return c.json({
        error:
          "Quantity required must be greater than 0"
      }, 400);

    }


    // =========================================================
    // VERIFY PARENT RECIPE
    //
    // Parent recipe must belong to this inventory location.
    // =========================================================

    const parentRecipe =
      await c.env.DB.prepare(`
        SELECT
          id,
          name,
          recipe_type,
          location_id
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


    if (!parentRecipe) {

      return c.json({
        error:
          "Recipe not found in this inventory"
      }, 404);

    }


    // =========================================================
    // RESOLVE INGREDIENT
    // =========================================================

    let inventoryItemId = null;

    let inventoryItem = null;

    let resolvedRecipe = null;


    // =========================================================
    // RAW INGREDIENT
    //
    // For raw ingredients the frontend sends:
    //
    // inventory_items.id
    //
    // Example:
    //
    // Mozzarella
    // inventory_items.id = 385
    // =========================================================

    if (
      ingredientType === "raw"
    ) {

      inventoryItem =
        await c.env.DB.prepare(`
          SELECT
            id,
            name,
            recipe_id,
            unit,
            location_id,
            is_deleted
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


      if (!inventoryItem) {

        return c.json({
          error:
            "Raw ingredient not found in this inventory"
        }, 404);

      }


      // =======================================================
      // RAW ITEM MUST NOT BE A RECIPE ITEM
      //
      // This prevents accidentally storing a sub-recipe
      // as a raw ingredient.
      // =======================================================

      if (
        inventoryItem.recipe_id
      ) {

        return c.json({
          error:
            "Selected item is a sub-recipe. Use ingredient type 'recipe'.",

          inventory_item_id:
            inventoryItem.id,

          inventory_item_name:
            inventoryItem.name,

          recipe_id:
            inventoryItem.recipe_id

        }, 400);

      }


      inventoryItemId =
        inventoryItem.id;

    }


    // =========================================================
    // SUB-RECIPE
    //
    // IMPORTANT:
    //
    // Frontend sends:
    //
    // production_recipes.id
    //
    // NOT inventory_items.id.
    //
    // We resolve it here.
    // =========================================================

    else if (
      ingredientType === "recipe"
    ) {

      // =======================================================
      // FIND THE SUB-RECIPE
      //
      // It MUST belong to the same inventory location.
      // It MUST be a sub recipe.
      // =======================================================

      resolvedRecipe =
        await c.env.DB.prepare(`
          SELECT
            id,
            name,
            recipe_type,
            output_quantity,
            output_unit,
            location_id
          FROM production_recipes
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


      if (!resolvedRecipe) {

        return c.json({
          error:
            "Sub-recipe not found in this inventory",

          recipe_id:
            ingredient_id

        }, 404);

      }


      // =======================================================
      // MUST BE SUB RECIPE
      // =======================================================

      if (
        String(
          resolvedRecipe.recipe_type || ""
        ).toLowerCase() !== "sub"
      ) {

        return c.json({
          error:
            "Only sub-recipes can be used as ingredients",

          recipe_id:
            resolvedRecipe.id,

          recipe_name:
            resolvedRecipe.name,

          recipe_type:
            resolvedRecipe.recipe_type

        }, 400);

      }


      // =======================================================
      // PREVENT SELF-REFERENCE
      //
      // Recipe cannot contain itself.
      // =======================================================

      if (
        Number(recipe_id) ===
        Number(resolvedRecipe.id)
      ) {

        return c.json({
          error:
            "A recipe cannot contain itself"
        }, 400);

      }


      // =======================================================
      // SUB-RECIPE MUST HAVE PORTION SIZE
      //
      // Example:
      //
      // Rumali Roti
      // output_quantity = 35
      // output_unit = g
      //
      // Means:
      //
      // 1 portion = 35g
      // =======================================================

      const portionSize =
        Number(
          resolvedRecipe.output_quantity
        );


      if (
        !Number.isFinite(portionSize) ||
        portionSize <= 0
      ) {

        return c.json({
          error:
            "Sub-recipe portion size is not configured",

          recipe_id:
            resolvedRecipe.id,

          recipe_name:
            resolvedRecipe.name

        }, 400);

      }


      // =======================================================
      // FIND INVENTORY ITEM REPRESENTING THIS SUB-RECIPE
      //
      // This is the CRITICAL FIX.
      //
      // production_recipes.id
      //          ↓
      // inventory_items.recipe_id
      //          ↓
      // inventory_items.id
      // =======================================================

      inventoryItem =
        await c.env.DB.prepare(`
          SELECT
            id,
            name,
            recipe_id,
            unit,
            stock_quantity,
            avg_cost_per_unit,
            location_id,
            is_deleted
          FROM inventory_items
          WHERE recipe_id = ?
            AND location_id = ?
            AND is_deleted = 0
          LIMIT 1
        `)
        .bind(
          resolvedRecipe.id,
          inventoryLocationId
        )
        .first();


      if (!inventoryItem) {

        return c.json({
          error:
            "No inventory item is configured for this sub-recipe",

          sub_recipe_id:
            resolvedRecipe.id,

          sub_recipe_name:
            resolvedRecipe.name,

          inventory_location_id:
            inventoryLocationId

        }, 404);

      }


      // =======================================================
      // FINAL INVENTORY ITEM ID
      // =======================================================

      inventoryItemId =
        inventoryItem.id;


      // =======================================================
      // LOG RESOLUTION
      // =======================================================

      console.log(
        "🍳 SUB-RECIPE INGREDIENT RESOLVED:",
        {
          parentRecipeId:
            recipe_id,

          subRecipeId:
            resolvedRecipe.id,

          subRecipeName:
            resolvedRecipe.name,

          inventoryItemId:
            inventoryItem.id,

          inventoryItemName:
            inventoryItem.name,

          portionSize,

          portionUnit:
            resolvedRecipe.output_unit,

          quantityRequired:
            quantity,

          inventoryLocationId

        }
      );

    }


    // =========================================================
    // FINAL SAFETY CHECK
    // =========================================================

    if (!inventoryItemId) {

      return c.json({
        error:
          "Unable to resolve ingredient inventory item"
      }, 400);

    }


    // =========================================================
    // PREVENT DUPLICATE INGREDIENT
    //
    // Same inventory item cannot be added twice to the same
    // recipe.
    //
    // If you WANT duplicate rows later, remove this block.
    // =========================================================

    const existingIngredient =
      await c.env.DB.prepare(`
        SELECT
          id,
          quantity_required
        FROM production_ingredients
        WHERE recipe_id = ?
          AND ingredient_id = ?
          AND ingredient_type = ?
          AND location_id = ?
        LIMIT 1
      `)
      .bind(
        recipe_id,
        inventoryItemId,
        ingredientType,
        inventoryLocationId
      )
      .first();


    if (existingIngredient) {

      return c.json({
        error:
          "Ingredient already exists in this recipe",

        ingredient_id:
          inventoryItemId,

        existing_id:
          existingIngredient.id,

        existing_quantity:
          existingIngredient.quantity_required

      }, 409);

    }


    // =========================================================
    // INSERT
    //
    // IMPORTANT:
    //
    // ingredient_id ALWAYS stores inventory_items.id.
    // =========================================================

    const insertResult =
      await c.env.DB.prepare(`
        INSERT INTO production_ingredients
        (
          location_id,
          recipe_id,
          ingredient_type,
          ingredient_id,
          quantity_required
        )
        VALUES
        (
          ?, ?, ?, ?, ?
        )
      `)
      .bind(
        inventoryLocationId,

        recipe_id,

        ingredientType,

        inventoryItemId,

        quantity
      )
      .run();


    // =========================================================
    // VERIFY INSERT
    // =========================================================

    if (
      !insertResult.meta ||
      insertResult.meta.changes !== 1
    ) {

      console.error(
        "❌ FAILED TO INSERT PRODUCTION INGREDIENT:",
        {
          recipeId:
            recipe_id,

          ingredientType,

          ingredientId:
            inventoryItemId,

          quantity,

          inventoryLocationId
        }
      );

      return c.json({
        error:
          "Failed to add ingredient"
      }, 500);

    }


    // =========================================================
    // SUCCESS
    // =========================================================

    console.log(
      "✅ PRODUCTION INGREDIENT ADDED:",
      {
        parentRecipeId:
          recipe_id,

        parentRecipeName:
          parentRecipe.name,

        ingredientType,

        inventoryItemId,

        inventoryItemName:
          inventoryItem.name,

        sourceRecipeId:
          ingredientType === "recipe"
            ? resolvedRecipe?.id ||
              null
            : null,

        sourceRecipeName:
          ingredientType === "recipe"
            ? resolvedRecipe?.name ||
              null
            : null,

        quantityRequired:
          quantity,

        inventoryLocationId
      }
    );


    // =========================================================
    // RESPONSE
    // =========================================================

    return c.json({

      success:
        true,

      recipe_id:
        recipe_id,

      ingredient_type:
        ingredientType,

      // IMPORTANT:
      // This is ALWAYS inventory_items.id.
      ingredient_id:
        inventoryItemId,

      ingredient_name:
        inventoryItem.name,

      quantity_required:
        quantity,

      inventory_location_id:
        inventoryLocationId,

      // Helpful for debugging recipe ingredients.
      sub_recipe:
        ingredientType === "recipe"
          ? {
              id:
                resolvedRecipe.id,

              name:
                resolvedRecipe.name,

              inventory_item_id:
                inventoryItem.id,

              portion_size:
                Number(
                  resolvedRecipe.output_quantity
                ),

              portion_unit:
                resolvedRecipe.output_unit

            }
          : null

    });

  } catch (err) {

    console.error(
      "❌ /production/ingredient ERROR:",
      err
    );

    return c.json({

      error:
        err?.message ||
        "Failed to add ingredient"

    }, 500);

  }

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

   DATA MODEL:

   RAW:
     production_ingredients.ingredient_id
       ↓
     inventory_items.id


   SUB-RECIPE:
     production_ingredients.ingredient_id
       ↓
     inventory_items.id
       ↓
     inventory_items.recipe_id
       ↓
     production_recipes.id

   IMPORTANT:

   quantity_required for a recipe ingredient
   is NUMBER OF PORTIONS.

   Example:

   Rumali Roti:
     1 portion = 35g

   Parent recipe:
     quantity_required = 1

   Cost:
     1 × Rumali Roti cost per portion
============================================================ */

export async function calculateRecipeCost(
  c,
  recipe_id,
  location_id,
  visited = new Set()
) {

  // ==========================================================
  // NORMALIZE IDS
  // ==========================================================

  const recipeId =
    Number(recipe_id);

  const locationId =
    Number(location_id);


  if (
    !Number.isFinite(recipeId) ||
    recipeId <= 0
  ) {

    throw new Error(
      "Invalid recipe_id"
    );

  }


  if (
    !Number.isFinite(locationId) ||
    locationId <= 0
  ) {

    throw new Error(
      "Invalid location_id"
    );

  }


  // ==========================================================
  // CIRCULAR RECIPE PROTECTION
  // ==========================================================

  if (
    visited.has(recipeId)
  ) {

    throw new Error(
      `Circular recipe detected: ${[
        ...visited,
        recipeId
      ].join(" -> ")}`
    );

  }


  visited.add(
    recipeId
  );


  try {

    // ========================================================
    // GET CURRENT RECIPE
    // ========================================================

    const recipe =
      await c.env.DB.prepare(`
        SELECT
          id,
          name,
          output_quantity,
          output_unit,
          recipe_type,
          calculated_cost_per_unit
        FROM production_recipes
        WHERE id = ?
          AND location_id = ?
        LIMIT 1
      `)
      .bind(
        recipeId,
        locationId
      )
      .first();


    if (!recipe) {

      throw new Error(
        `Recipe ${recipeId} not found`
      );

    }


    console.log(
      "💰 CALCULATING RECIPE COST:",
      {
        recipeId,

        recipeName:
          recipe.name,

        locationId
      }
    );


    // ========================================================
    // GET INGREDIENTS
    // ========================================================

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
        ORDER BY id
      `)
      .bind(
        recipeId,
        locationId
      )
      .all();


    if (
      !ingredients ||
      !ingredients.results ||
      !ingredients.results.length
    ) {

      console.log(
        "⚠️ RECIPE HAS NO INGREDIENTS:",
        {
          recipeId,

          recipeName:
            recipe.name
        }
      );

      return 0;

    }


    // ========================================================
    // TOTAL COST
    // ========================================================

    let totalCost = 0;


    // ========================================================
    // PROCESS EACH INGREDIENT
    // ========================================================

    for (
      const ing of
      ingredients.results
    ) {

      const ingredientId =
        Number(
          ing.ingredient_id
        );


      const quantity =
        Number(
          ing.quantity_required || 0
        );


      const ingredientType =
        String(
          ing.ingredient_type || ""
        )
        .trim()
        .toLowerCase();


      // ======================================================
      // VALIDATION
      // ======================================================

      if (
        !Number.isFinite(
          ingredientId
        ) ||
        ingredientId <= 0
      ) {

        throw new Error(
          `Invalid ingredient_id ${ing.ingredient_id} in recipe ${recipeId}`
        );

      }


      if (
        !Number.isFinite(quantity) ||
        quantity < 0
      ) {

        throw new Error(
          `Invalid quantity for ingredient ${ingredientId} in recipe ${recipeId}`
        );

      }


      if (
        quantity === 0
      ) {

        continue;

      }


      // ======================================================
      // GET INVENTORY ITEM
      //
      // CRITICAL:
      //
      // ingredient_id ALWAYS refers to
      // inventory_items.id.
      // ======================================================

      const inventoryItem =
        await c.env.DB.prepare(`
          SELECT
            id,
            name,
            recipe_id,
            unit,
            stock_quantity,
            avg_cost_per_unit,
            location_id
          FROM inventory_items
          WHERE id = ?
            AND location_id = ?
          LIMIT 1
        `)
        .bind(
          ingredientId,
          locationId
        )
        .first();


      if (!inventoryItem) {

        throw new Error(
          `Inventory item ${ingredientId} not found`
        );

      }


      // ======================================================
      // RAW INGREDIENT
      // ======================================================

      if (
        ingredientType === "raw"
      ) {

        const unitCost =
          Number(
            inventoryItem.avg_cost_per_unit || 0
          );


        const ingredientCost =
          Number(
            (
              unitCost *
              quantity
            )
            .toFixed(6)
          );


        totalCost +=
          ingredientCost;


        console.log(
          "🥕 RAW COST:",
          {
            parentRecipeId:
              recipeId,

            parentRecipeName:
              recipe.name,

            ingredientId,

            ingredientName:
              inventoryItem.name,

            quantity,

            unit:
              inventoryItem.unit,

            unitCost,

            ingredientCost
          }
        );


        continue;

      }


      // ======================================================
      // SUB-RECIPE
      // ======================================================

      if (
        ingredientType === "recipe"
      ) {

        // ====================================================
        // GET SUB-RECIPE ID FROM INVENTORY ITEM
        //
        // Example:
        //
        // inventory_items.id = 363
        // inventory_items.recipe_id = 300
        //
        // Therefore:
        //
        // subRecipeId = 300
        // ====================================================

        const subRecipeId =
          Number(
            inventoryItem.recipe_id
          );


        if (
          !Number.isFinite(
            subRecipeId
          ) ||
          subRecipeId <= 0
        ) {

          throw new Error(
            `Inventory item ${ingredientId} (${inventoryItem.name}) is marked as a recipe ingredient but has no recipe_id`
          );

        }


        // ====================================================
        // GET SUB-RECIPE
        // ====================================================

        const subRecipe =
          await c.env.DB.prepare(`
            SELECT
              id,
              name,
              output_quantity,
              output_unit,
              recipe_type,
              calculated_cost_per_unit
            FROM production_recipes
            WHERE id = ?
              AND location_id = ?
            LIMIT 1
          `)
          .bind(
            subRecipeId,
            locationId
          )
          .first();


        if (!subRecipe) {

          throw new Error(
            `Sub-recipe ${subRecipeId} not found`
          );

        }


        // ====================================================
        // CALCULATE SUB-RECIPE COST
        //
        // We recursively calculate it from its ingredients.
        //
        // This is safer than blindly trusting an old cached
        // calculated_cost_per_unit value.
        // ====================================================

        const subRecipeCost =
          await calculateRecipeCost(
            c,

            subRecipeId,

            locationId,

            visited
          );


        // ====================================================
        // SUB-RECIPE COST
        //
        // quantity = PORTIONS REQUIRED
        //
        // Example:
        //
        // Rumali Roti cost = ₹1.09 / portion
        // quantity         = 1 portion
        //
        // cost = 1 × 1.09
        // ====================================================

        const ingredientCost =
          Number(
            (
              subRecipeCost *
              quantity
            )
            .toFixed(6)
          );


        totalCost +=
          ingredientCost;


        console.log(
          "🍳 SUB-RECIPE COST:",
          {
            parentRecipeId:
              recipeId,

            parentRecipeName:
              recipe.name,

            inventoryItemId:
              ingredientId,

            inventoryItemName:
              inventoryItem.name,

            subRecipeId,

            subRecipeName:
              subRecipe.name,

            portionsRequired:
              quantity,

            portionSize:
              subRecipe.output_quantity,

            portionUnit:
              subRecipe.output_unit,

            subRecipeCostPerPortion:
              subRecipeCost,

            ingredientCost
          }
        );


        continue;

      }


      // ======================================================
      // UNKNOWN INGREDIENT TYPE
      // ======================================================

      throw new Error(
        `Unknown ingredient type '${ingredientType}' for inventory item ${ingredientId}`
      );

    }


    // ========================================================
    // FINAL COST
    // ========================================================

    const finalCost =
      Number(
        totalCost.toFixed(6)
      );


    console.log(
      "💰 RECIPE COST COMPLETE:",
      {
        recipeId,

        recipeName:
          recipe.name,

        totalCost:
          finalCost,

        locationId
      }
    );


    return finalCost;


  } finally {

    // ========================================================
    // REMOVE CURRENT RECIPE FROM PATH
    // ========================================================

    visited.delete(
      recipeId
    );

  }

}


/* ============================================================
   RECALCULATE RECIPE
   SHARED / SEPARATE INVENTORY AWARE

   DATA MODEL:

   production_ingredients.ingredient_id
          ↓
   inventory_items.id
          ↓
   inventory_items.recipe_id
          ↓
   production_recipes.id

   Therefore:

   To find PARENTS of a recipe:

   recipe ID
      ↓
   inventory_items.recipe_id
      ↓
   inventory_items.id
      ↓
   production_ingredients.ingredient_id
============================================================ */

export async function recalculateRecipe(
  c,
  recipeId,
  inventoryLocationId,
  visited = new Set()
) {

  const numericRecipeId =
    Number(recipeId);

  const numericLocationId =
    Number(inventoryLocationId);


  console.log(
    "================================="
  );

  console.log(
    "🔥 RECALCULATE START"
  );

  console.log(
    "Recipe ID:",
    numericRecipeId
  );

  console.log(
    "Inventory Location ID:",
    numericLocationId
  );


  // =========================================================
  // VALIDATE
  // =========================================================

  if (
    !Number.isFinite(
      numericRecipeId
    ) ||
    numericRecipeId <= 0
  ) {

    throw new Error(
      "Invalid recipe ID"
    );

  }


  if (
    !Number.isFinite(
      numericLocationId
    ) ||
    numericLocationId <= 0
  ) {

    throw new Error(
      "Inventory location not configured"
    );

  }


  // =========================================================
  // CIRCULAR RECIPE PROTECTION
  // =========================================================

  if (
    visited.has(
      numericRecipeId
    )
  ) {

    console.error(
      "❌ CIRCULAR RECIPE DETECTED:",
      {
        recipeId:
          numericRecipeId,

        path:
          [...visited]
      }
    );

    throw new Error(
      `Circular recipe detected: ${[
        ...visited,
        numericRecipeId
      ].join(" -> ")}`
    );

  }


  visited.add(
    numericRecipeId
  );


  try {

    // =======================================================
    // VERIFY RECIPE EXISTS
    // =======================================================

    const recipe =
      await c.env.DB.prepare(`
        SELECT
          id,
          name,
          output_quantity,
          output_unit,
          recipe_type,
          calculated_cost_per_unit
        FROM production_recipes
        WHERE id = ?
          AND location_id = ?
        LIMIT 1
      `)
      .bind(
        numericRecipeId,
        numericLocationId
      )
      .first();


    if (!recipe) {

      throw new Error(
        `Recipe ${numericRecipeId} not found`
      );

    }


    console.log(
      "📋 RECIPE FOUND:",
      {
        recipeId:
          recipe.id,

        recipeName:
          recipe.name,

        outputQuantity:
          recipe.output_quantity,

        outputUnit:
          recipe.output_unit,

        recipeType:
          recipe.recipe_type
      }
    );


    // =======================================================
    // CALCULATE CURRENT RECIPE COST
    //
    // calculateRecipeCost() resolves:
    //
    // recipe ingredient
    //       ↓
    // inventory item
    //       ↓
    // inventory_item.recipe_id
    //       ↓
    // sub-recipe
    // =======================================================

    const totalCost =
      await calculateRecipeCost(
        c,

        numericRecipeId,

        numericLocationId,

        new Set()
      );


    const calculatedCost =
      Number(
        Number(
          totalCost || 0
        )
        .toFixed(6)
      );


    console.log(
      "💰 CALCULATED COST:",
      {
        recipeId:
          numericRecipeId,

        recipeName:
          recipe.name,

        calculatedCost
      }
    );


    // =======================================================
    // UPDATE CURRENT RECIPE
    // =======================================================

    const updateResult =
      await c.env.DB.prepare(`
        UPDATE production_recipes
        SET
          calculated_cost_per_unit = ?
        WHERE id = ?
          AND location_id = ?
      `)
      .bind(
        calculatedCost,

        numericRecipeId,

        numericLocationId
      )
      .run();


    if (
      !updateResult.meta ||
      updateResult.meta.changes !== 1
    ) {

      throw new Error(
        `Failed to update recipe cost for recipe ${numericRecipeId}`
      );

    }


    console.log(
      "✅ RECIPE COST UPDATED:",
      {
        recipeId:
          numericRecipeId,

        calculatedCost,

        dbChanges:
          updateResult.meta.changes
      }
    );


    // =======================================================
    // FIND INVENTORY ITEM FOR THIS RECIPE
    //
    // Example:
    //
    // production_recipes.id = 300
    //        ↓
    // inventory_items.recipe_id = 300
    //        ↓
    // inventory_items.id = 363
    //
    // 363 is what production_ingredients stores.
    // =======================================================

    const recipeInventoryItem =
      await c.env.DB.prepare(`
        SELECT
          id,
          name,
          recipe_id,
          location_id,
          is_deleted
        FROM inventory_items
        WHERE recipe_id = ?
          AND location_id = ?
        LIMIT 1
      `)
      .bind(
        numericRecipeId,

        numericLocationId
      )
      .first();


    if (!recipeInventoryItem) {

      console.warn(
        "⚠️ NO INVENTORY ITEM FOR RECIPE:",
        {
          recipeId:
            numericRecipeId,

          recipeName:
            recipe.name,

          inventoryLocationId:
            numericLocationId
        }
      );

      // This is not necessarily fatal.
      //
      // A recipe can exist before its inventory item
      // is created.
      //
      // We can still finish recalculating this recipe.
    }


    // =======================================================
    // INVENTORY ITEM ID
    // =======================================================

    const recipeInventoryItemId =
      recipeInventoryItem
        ? Number(
            recipeInventoryItem.id
          )
        : null;


    console.log(
      "🔗 RECIPE INVENTORY LINK:",
      {
        recipeId:
          numericRecipeId,

        recipeName:
          recipe.name,

        inventoryItemId:
          recipeInventoryItemId,

        inventoryItemName:
          recipeInventoryItem?.name ||
          null
      }
    );


    // =======================================================
    // FIND PARENT RECIPES
    //
    // THIS IS THE IMPORTANT FIX.
    //
    // OLD / WRONG:
    //
    // ingredient_id = recipeId
    //
    // NEW / CORRECT:
    //
    // ingredient_id = inventoryItems.id
    //
    // Example:
    //
    // Rumali Roti:
    //
    // recipe ID = 300
    // inventory ID = 363
    //
    // Parent search:
    //
    // production_ingredients.ingredient_id = 363
    // =======================================================

    let parents = {
      results: []
    };


    if (
      recipeInventoryItemId
    ) {

      parents =
        await c.env.DB.prepare(`
          SELECT DISTINCT
            pi.recipe_id
          FROM production_ingredients pi
          INNER JOIN production_recipes parent_recipe
            ON parent_recipe.id = pi.recipe_id
            AND parent_recipe.location_id = pi.location_id
            AND parent_recipe.is_deleted = 0
          WHERE pi.ingredient_type = 'recipe'
            AND pi.ingredient_id = ?
            AND pi.location_id = ?
            AND pi.recipe_id != ?
        `)
        .bind(
          recipeInventoryItemId,

          numericLocationId,

          numericRecipeId
        )
        .all();

    }


    console.log(
      "📦 PARENT RECIPES FOUND:",
      {
        childRecipeId:
          numericRecipeId,

        childRecipeName:
          recipe.name,

        childInventoryItemId:
          recipeInventoryItemId,

        parentCount:
          parents.results?.length || 0,

        parents:
          parents.results || []
      }
    );


    // =======================================================
    // RECALCULATE PARENTS
    //
    // Example:
    //
    // Rumali Roti
    //    ↓
    // Butter Chicken Tacos
    //
    // Recalculate Rumali Roti
    //    ↓
    // find inventory item 363
    //    ↓
    // find parents using ingredient_id 363
    //    ↓
    // recipe 293
    //    ↓
    // recalculate 293
    // =======================================================

    for (
      const parent of
      parents.results || []
    ) {

      const parentRecipeId =
        Number(
          parent.recipe_id
        );


      if (
        !Number.isFinite(
          parentRecipeId
        ) ||
        parentRecipeId <= 0
      ) {

        continue;

      }


      if (
        visited.has(
          parentRecipeId
        )
      ) {

        console.warn(
          "⚠️ PARENT ALREADY IN RECURSION PATH:",
          {
            parentRecipeId,

            currentRecipeId:
              numericRecipeId,

            path:
              [...visited]
          }
        );

        continue;

      }


      console.log(
        "⬆️ RECALCULATING PARENT:",
        {
          childRecipeId:
            numericRecipeId,

          childRecipeName:
            recipe.name,

          parentRecipeId
        }
      );


      await recalculateRecipe(
        c,

        parentRecipeId,

        numericLocationId,

        visited
      );

    }


    // =======================================================
    // COMPLETE
    // =======================================================

    console.log(
      "🏁 RECALCULATE COMPLETE:",
      {
        recipeId:
          numericRecipeId,

        recipeName:
          recipe.name,

        calculatedCost
      }
    );


    console.log(
      "================================="
    );


    return {

      success:
        true,

      recipe_id:
        numericRecipeId,

      recipe_name:
        recipe.name,

      calculated_cost:
        calculatedCost,

      inventory_location_id:
        numericLocationId,

      inventory_item_id:
        recipeInventoryItemId

    };


  } finally {

    // =======================================================
    // REMOVE FROM CURRENT RECURSION PATH
    // =======================================================

    visited.delete(
      numericRecipeId
    );

  }

}

/* ============================================================
   RECALCULATE COST
   SHARED / SEPARATE INVENTORY AWARE

   IMPORTANT:

   production_ingredients.ingredient_id
       = inventory_items.id

   For recipe ingredients:

   inventory_items.recipe_id
       = production_recipes.id
============================================================ */

app.post("/production/recalculate-cost", async (c) => {

  try {

    // =========================================================
    // AUTH
    // =========================================================

    const payload =
      await authenticate(c);


    if (!payload) {

      return c.json({
        error:
          "Unauthorized"
      }, 401);

    }


    // =========================================================
    // INVENTORY LOCATION
    // =========================================================

    const inventoryLocationId =
      payload.inventory_location_id ||
      payload.location_id;


    if (!inventoryLocationId) {

      return c.json({
        error:
          "Inventory location not configured"
      }, 400);

    }


    // =========================================================
    // INPUT
    // =========================================================

    const body =
      await c.req.json();


    const recipe_id =
      Number(
        body?.recipe_id
      );


    if (
      !Number.isFinite(recipe_id) ||
      recipe_id <= 0
    ) {

      return c.json({
        error:
          "Missing recipe_id"
      }, 400);

    }


    console.log(
      "=========================================="
    );

    console.log(
      "💰 RECIPE COST RECALCULATION START"
    );

    console.log(
      "Recipe ID:",
      recipe_id
    );

    console.log(
      "Inventory Location ID:",
      inventoryLocationId
    );


    // =========================================================
    // GET RECIPE
    // =========================================================

    const recipe =
      await c.env.DB.prepare(`
        SELECT
          id,
          name,
          output_quantity,
          output_unit,
          recipe_type,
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


    console.log(
      "Recipe DB result:",
      recipe
    );


    if (!recipe) {

      console.error(
        "❌ RECIPE NOT FOUND:",
        {
          recipe_id,
          inventoryLocationId
        }
      );

      return c.json({
        error:
          "Recipe not found"
      }, 404);

    }


    // =========================================================
    // CALCULATE TOTAL COST
    // =========================================================

    const totalCost =
      await calculateRecipeCost(
        c,

        recipe_id,

        inventoryLocationId
      );


    console.log(
      "💰 Calculated total recipe cost:",
      totalCost
    );


    // =========================================================
    // COST PER PORTION
    //
    // IMPORTANT:
    //
    // Your production ingredient quantities are already
    // quantities required for ONE portion.
    //
    // Therefore totalCost is the cost of ONE portion.
    //
    // DO NOT divide by output_quantity here.
    //
    // Example:
    //
    // Rumali Roti:
    // output_quantity = 35g
    //
    // That means:
    // 1 portion = 35g
    //
    // It does NOT mean 35 portions.
    // =========================================================

    const portionCost =
      Number(
        totalCost || 0
      );


    console.log(
      "💰 Portion Cost:",
      portionCost
    );


    // =========================================================
    // UPDATE RECIPE
    // =========================================================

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
      "Recipe cost update result:",
      updateResult
    );


    if (
      !updateResult.meta ||
      updateResult.meta.changes !== 1
    ) {

      console.error(
        "❌ RECIPE COST UPDATE FAILED:",
        {
          recipe_id,

          inventoryLocationId,

          portionCost,

          updateResult
        }
      );

      return c.json({
        error:
          "Recipe cost could not be updated"
      }, 500);

    }


    // =========================================================
    // VERIFY STORED COST
    // =========================================================

    const verify =
      await c.env.DB.prepare(`
        SELECT
          id,
          name,
          output_quantity,
          output_unit,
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


    console.log(
      "✅ STORED RECIPE COST:",
      verify
    );


    console.log(
      "💰 RECIPE COST RECALCULATION COMPLETE"
    );

    console.log(
      "=========================================="
    );


    // =========================================================
    // RESPONSE
    // =========================================================

    return c.json({

      success:
        true,

      recipe_id:
        recipe.id,

      recipe_name:
        recipe.name,

      cost_per_portion:
        Number(
          verify?.calculated_cost_per_unit ||
          portionCost
        ),

      output_quantity:
        recipe.output_quantity,

      output_unit:
        recipe.output_unit,

      inventory_location_id:
        inventoryLocationId

    });


  } catch (err) {

    console.error(
      "❌❌❌ RECIPE COST RECALCULATION ERROR ❌❌❌",
      {
        error:
          err?.message ||
          err,

        stack:
          err?.stack ||
          null
      }
    );


    return c.json({

      success:
        false,

      error:
        err?.message ||
        "Cost recalculation failed"

    }, 500);

  }

});

export default app;

