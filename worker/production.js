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

   IMPORTANT:

   EVERY production recipe gets an inventory_items row.

   Relationship:

   production_recipes.id
          +
   production_recipes.location_id
          ↓
   inventory_items.recipe_id
          +
   inventory_items.location_id


   NEVER identify recipe inventory items by name.

   This applies to BOTH:

   - sub recipes
   - final recipes
============================================================ */

app.post("/production/create", async (c) => {

  // ==========================================================
  // AUTH
  // ==========================================================

  const payload =
    await authenticate(c);


  if (!payload) {

    return c.json({
      error: "Unauthorized"
    }, 401);

  }


  // ==========================================================
  // RESOLVE INVENTORY LOCATION
  //
  // MAIN:
  //   own inventory
  //
  // OUTLET + SHARED:
  //   parent MAIN inventory
  //
  // OUTLET + SEPARATE:
  //   own outlet inventory
  // ==========================================================

  const inventoryLocationId =
    Number(
      payload.inventory_location_id ||
      payload.location_id
    );


  if (
    !Number.isInteger(
      inventoryLocationId
    ) ||
    inventoryLocationId <= 0
  ) {

    return c.json({
      error:
        "Inventory location not configured"
    }, 400);

  }


  try {

    // ========================================================
    // INPUT
    // ========================================================

    const {
      name,
      output_quantity,
      unit,
      recipe_type
    } = await c.req.json();


    const recipeName =
      String(
        name || ""
      ).trim();


    const outputQuantity =
      Number(
        output_quantity
      );


    const outputUnit =
      String(
        unit || ""
      ).trim();


    const recipeType =
      String(
        recipe_type || ""
      ).trim();


    // ========================================================
    // VALIDATION
    // ========================================================

    if (
      !recipeName ||
      !isFinite(outputQuantity) ||
      outputQuantity <= 0 ||
      !outputUnit ||
      !recipeType
    ) {

      return c.json({
        error:
          "Missing or invalid fields"
      }, 400);

    }


    // ========================================================
    // VALID RECIPE TYPES
    //
    // Keep this flexible if your application has additional
    // recipe types, but explicitly support sub/final.
    // ========================================================

    if (
      recipeType !== "sub" &&
      recipeType !== "final"
    ) {

      return c.json({
        error:
          "Invalid recipe type"
      }, 400);

    }


    // ========================================================
    // DUPLICATE PROTECTION
    //
    // IMPORTANT:
    //
    // We do NOT use name as identity.
    //
    // This only prevents a duplicate recipe inventory link
    // AFTER the recipe itself is created.
    //
    // Recipe IDs are generated by production_recipes.
    // ========================================================


    // ========================================================
    // CREATE RECIPE
    // ========================================================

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
        recipeName,
        outputQuantity,
        outputUnit,
        recipeType
      )
      .run();


    const recipeId =
      Number(
        recipeResult.meta.last_row_id
      );


    if (
      !Number.isInteger(recipeId) ||
      recipeId <= 0
    ) {

      throw new Error(
        "Failed to create production recipe"
      );

    }


    console.log(
      "✅ PRODUCTION RECIPE CREATED:",
      {
        recipeId,

        recipeName,

        recipeType,

        locationId:
          inventoryLocationId
      }
    );


    // ========================================================
    // CREATE INVENTORY ITEM
    //
    // EVERY RECIPE GETS ONE.
    //
    // This is the critical fix.
    //
    // Previously:
    //
    //   sub  → inventory item
    //   final → NO inventory item
    //
    // Now:
    //
    //   sub   → inventory item
    //   final → inventory item
    //
    // Identity:
    //
    //   recipe_id + location_id
    // ========================================================

    const existingInventoryItem =
      await c.env.DB.prepare(`
        SELECT
          id
        FROM inventory_items
        WHERE recipe_id = ?
          AND location_id = ?
          AND is_deleted = 0
        LIMIT 1
      `)
      .bind(
        recipeId,
        inventoryLocationId
      )
      .first();


    let inventoryItemId;


    // ========================================================
    // SHOULD NEVER EXIST FOR A BRAND NEW RECIPE,
    // BUT KEEP THIS PROTECTION.
    // ========================================================

    if (
      existingInventoryItem
    ) {

      inventoryItemId =
        Number(
          existingInventoryItem.id
        );


      console.warn(
        "⚠️ INVENTORY ITEM ALREADY EXISTS FOR NEW RECIPE:",
        {
          recipeId,

          inventoryItemId,

          locationId:
            inventoryLocationId
        }
      );

    }

    // ========================================================
    // CREATE INVENTORY ITEM
    // ========================================================

    else {

      const inventoryResult =
        await c.env.DB.prepare(`
          INSERT INTO inventory_items
          (
            location_id,
            name,
            unit,
            stock_quantity,
            avg_cost_per_unit,
            recipe_id,
            created_at,
            is_deleted
          )
          VALUES
          (
            ?, ?, ?,
            0,
            0,
            ?,
            datetime(
              'now',
              '+5 hours',
              '+30 minutes'
            ),
            0
          )
        `)
        .bind(
          inventoryLocationId,
          recipeName,
          outputUnit,
          recipeId
        )
        .run();


      inventoryItemId =
        Number(
          inventoryResult.meta.last_row_id
        );


      if (
        !Number.isInteger(
          inventoryItemId
        ) ||
        inventoryItemId <= 0
      ) {

        throw new Error(
          `Failed to create inventory item for recipe ${recipeId}`
        );

      }


      console.log(
        "✅ RECIPE INVENTORY ITEM CREATED:",
        {
          recipeId,

          inventoryItemId,

          recipeName,

          recipeType,

          locationId:
            inventoryLocationId
        }
      );

    }


    // ========================================================
    // OPTIONAL BACK-REFERENCE
    //
    // If production_recipes has inventory_item_id in your
    // current schema, keep it synchronized.
    //
    // IMPORTANT:
    // This is only a convenience/back-reference.
    //
    // The real relationship remains:
    //
    // inventory_items.recipe_id + location_id
    // ========================================================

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


    // ========================================================
    // VERIFY THE RELATIONSHIP
    //
    // Make sure the newly-created recipe actually has
    // the correct inventory item at the SAME location.
    // ========================================================

    const verifiedInventoryItem =
      await c.env.DB.prepare(`
        SELECT
          id,
          recipe_id,
          location_id,
          name,
          unit,
          stock_quantity,
          avg_cost_per_unit,
          is_deleted
        FROM inventory_items
        WHERE id = ?
          AND recipe_id = ?
          AND location_id = ?
          AND is_deleted = 0
        LIMIT 1
      `)
      .bind(
        inventoryItemId,
        recipeId,
        inventoryLocationId
      )
      .first();


    if (
      !verifiedInventoryItem
    ) {

      throw new Error(
        `Inventory item verification failed for recipe ${recipeId} at location ${inventoryLocationId}`
      );

    }


    // ========================================================
    // SUCCESS
    // ========================================================

    return c.json({

      success:
        true,

      recipe_id:
        recipeId,

      recipe_name:
        recipeName,

      recipe_type:
        recipeType,

      output_quantity:
        outputQuantity,

      output_unit:
        outputUnit,

      inventory_item_id:
        inventoryItemId,

      inventory_location_id:
        inventoryLocationId,

      inventory_item: {

        id:
          Number(
            verifiedInventoryItem.id
          ),

        recipe_id:
          Number(
            verifiedInventoryItem.recipe_id
          ),

        location_id:
          Number(
            verifiedInventoryItem.location_id
          ),

        name:
          verifiedInventoryItem.name,

        unit:
          verifiedInventoryItem.unit,

        stock_quantity:
          Number(
            verifiedInventoryItem.stock_quantity || 0
          ),

        avg_cost_per_unit:
          Number(
            verifiedInventoryItem.avg_cost_per_unit || 0
          )

      }

    });


  }
  catch (err) {

    console.error(
      "❌ CREATE PRODUCTION RECIPE ERROR:",
      {
        error:
          err.message,

        stack:
          err.stack,

        inventoryLocationId
      }
    );


    return c.json({

      error:
        err.message ||
        "Failed to create production recipe"

    }, 400);

  }

});

/* ============================================================
   ADD PRODUCTION INGREDIENT
   ============================================================

   AUTHORITATIVE RELATIONSHIP:

   RAW:

     frontend ingredient_id
             ↓
       inventory_items.id
             ↓
       recipe_id IS NULL
             ↓
       ingredient_type = raw


   SUB-RECIPE:

     frontend ingredient_id
             ↓
       inventory_items.id
             ↓
       inventory_items.recipe_id
             ↓
       production_recipes.id
             ↓
       recipe_type = sub
             ↓
       ingredient_type = recipe


   IMPORTANT:

   - inventory_items.id is the ingredient reference
   - production_recipes is authoritative for recipe/type
   - frontend ingredient_type is NOT trusted
   - no is_deleted column is used
   ============================================================ */

app.post("/production/ingredient", async (c) => {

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
  // REQUEST BODY
  // =========================================================

  let body;

  try {

    body =
      await c.req.json();

  }
  catch (err) {

    console.error(
      "❌ Invalid JSON body:",
      err
    );

    return c.json({
      error:
        "Invalid request body"
    }, 400);

  }


  // =========================================================
  // INPUTS
  // =========================================================

  const parentRecipeId =
    Number(
      body.recipe_id
    );


  const requestedIngredientId =
    Number(
      body.ingredient_id
    );


  const quantityRequired =
    Number(
      body.quantity_required
    );


  /*
   * Kept only for compatibility/debugging.
   *
   * DO NOT use this to determine the actual type.
   */
  const requestedType =
    String(
      body.ingredient_type ||
      ""
    )
      .trim()
      .toLowerCase();


  // =========================================================
  // VALIDATE PARENT RECIPE ID
  // =========================================================

  if (
    !Number.isInteger(parentRecipeId) ||
    parentRecipeId <= 0
  ) {

    return c.json({
      error:
        "Valid recipe_id is required"
    }, 400);

  }


  // =========================================================
  // VALIDATE INGREDIENT ID
  //
  // IMPORTANT:
  //
  // This MUST be inventory_items.id.
  // =========================================================

  if (
    !Number.isInteger(requestedIngredientId) ||
    requestedIngredientId <= 0
  ) {

    return c.json({
      error:
        "Valid ingredient_id is required"
    }, 400);

  }


  // =========================================================
  // VALIDATE QUANTITY
  // =========================================================

  if (
    !Number.isFinite(quantityRequired) ||
    quantityRequired <= 0
  ) {

    return c.json({
      error:
        "Quantity required must be greater than zero"
    }, 400);

  }


  // =========================================================
  // DEBUG REQUEST
  // =========================================================

  console.log(
    "➕ ADD PRODUCTION INGREDIENT:",
    {
      parentRecipeId,
      requestedIngredientId,
      requestedType,
      quantityRequired,
      inventoryLocationId
    }
  );


  // =========================================================
  // VERIFY PARENT RECIPE
  //
  // production_recipes IS AUTHORITATIVE.
  //
  // No is_deleted because that column does not exist.
  // =========================================================

  const parentRecipe =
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
      LIMIT 1
    `)
    .bind(
      parentRecipeId,
      inventoryLocationId
    )
    .first();


  if (!parentRecipe) {

    return c.json({
      error:
        "Recipe not found in this inventory",

      recipe_id:
        parentRecipeId

    }, 404);

  }


  // =========================================================
  // RESOLVE INVENTORY ITEM
  //
  // BOTH RAW AND RECIPE INGREDIENTS START HERE.
  //
  // inventory_items.id is the value sent by frontend.
  // =========================================================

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
      requestedIngredientId,
      inventoryLocationId
    )
    .first();


  if (!inventoryItem) {

    return c.json({

      error:
        "Inventory item not found",

      ingredient_id:
        requestedIngredientId,

      location_id:
        inventoryLocationId

    }, 404);

  }


  // =========================================================
  // DEBUG INVENTORY ITEM
  // =========================================================

  console.log(
    "🔎 INVENTORY ITEM RESOLVED:",
    {
      inventoryItemId:
        inventoryItem.id,

      inventoryItemName:
        inventoryItem.name,

      inventoryRecipeId:
        inventoryItem.recipe_id,

      requestedType
    }
  );


  // =========================================================
  // DETERMINE ACTUAL INGREDIENT TYPE
  //
  // IMPORTANT:
  //
  // We determine this from the database.
  //
  // recipe_id NULL
  //       => raw
  //
  // recipe_id NOT NULL
  //       => resolve production_recipes
  // =========================================================

  let ingredientType = "raw";

  let subRecipeId = null;

  let resolvedRecipe = null;


  // =========================================================
  // RAW INGREDIENT
  // =========================================================

  if (
    inventoryItem.recipe_id === null ||
    inventoryItem.recipe_id === undefined ||
    inventoryItem.recipe_id === ""
  ) {

    ingredientType =
      "raw";


    subRecipeId =
      null;


    console.log(
      "🥕 RAW INGREDIENT RESOLVED:",
      {
        inventoryItemId:
          inventoryItem.id,

        inventoryItemName:
          inventoryItem.name
      }
    );

  }


  // =========================================================
  // RECIPE INGREDIENT
  //
  // inventory_items.recipe_id is the LINK.
  //
  // production_recipes.id is authoritative.
  // =========================================================

  else {

    const linkedRecipeId =
      Number(
        inventoryItem.recipe_id
      );


    if (
      !Number.isInteger(linkedRecipeId) ||
      linkedRecipeId <= 0
    ) {

      return c.json({

        error:
          "Inventory item has an invalid recipe_id",

        inventory_item_id:
          inventoryItem.id,

        inventory_item_name:
          inventoryItem.name,

        recipe_id:
          inventoryItem.recipe_id

      }, 400);

    }


    // =======================================================
    // RESOLVE AUTHORITATIVE PRODUCTION RECIPE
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
        LIMIT 1
      `)
      .bind(
        linkedRecipeId,
        inventoryLocationId
      )
      .first();


    // =======================================================
    // LINKED RECIPE MUST EXIST
    // =======================================================

    if (!resolvedRecipe) {

      return c.json({

        error:
          "Linked production recipe not found",

        inventory_item_id:
          inventoryItem.id,

        inventory_item_name:
          inventoryItem.name,

        recipe_id:
          linkedRecipeId

      }, 404);

    }


    // =======================================================
    // DEBUG
    // =======================================================

    console.log(
      "🍳 SUB-RECIPE RESOLVED:",
      {
        inventoryItemId:
          inventoryItem.id,

        inventoryItemName:
          inventoryItem.name,

        linkedRecipeId,

        resolvedRecipeId:
          resolvedRecipe.id,

        resolvedRecipeName:
          resolvedRecipe.name,

        recipeType:
          resolvedRecipe.recipe_type
      }
    );


    // =======================================================
    // ONLY SUB-RECIPES CAN BE INGREDIENTS
    // =======================================================

    if (
      String(
        resolvedRecipe.recipe_type ||
        ""
      )
        .trim()
        .toLowerCase() !== "sub"
    ) {

      return c.json({

        error:
          "Only sub-recipes can be used as ingredients",

        recipe_id:
          resolvedRecipe.id,

        recipe_name:
          resolvedRecipe.name,

        recipe_type:
          resolvedRecipe.recipe_type,

        inventory_item_id:
          inventoryItem.id

      }, 400);

    }


    // =======================================================
    // PREVENT SELF REFERENCE
    // =======================================================

    if (
      Number(parentRecipeId) ===
      Number(resolvedRecipe.id)
    ) {

      return c.json({

        error:
          "A recipe cannot contain itself",

        recipe_id:
          parentRecipeId

      }, 400);

    }


    // =======================================================
    // VALIDATE SUB-RECIPE OUTPUT
    // =======================================================

    const portionSize =
      Number(
        resolvedRecipe.output_quantity
      );


    const portionUnit =
      String(
        resolvedRecipe.output_unit ||
        ""
      )
        .trim()
        .toLowerCase();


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


    if (!portionUnit) {

      return c.json({

        error:
          "Sub-recipe portion unit is not configured",

        recipe_id:
          resolvedRecipe.id,

        recipe_name:
          resolvedRecipe.name

      }, 400);

    }


    // =======================================================
    // FINAL TYPE
    // =======================================================

    ingredientType =
      "recipe";


    subRecipeId =
      resolvedRecipe.id;

  }


  // =========================================================
  // PREVENT DUPLICATE INGREDIENT
  //
  // Same inventory item cannot be added twice to the
  // same parent recipe.
  //
  // If you intentionally want duplicates, remove this block.
  // =========================================================

  const existingIngredient =
    await c.env.DB.prepare(`
      SELECT
        id,
        ingredient_type,
        ingredient_id,
        quantity_required,
        sub_recipe_id
      FROM production_ingredients
      WHERE recipe_id = ?
        AND location_id = ?
        AND ingredient_id = ?
      LIMIT 1
    `)
    .bind(
      parentRecipeId,
      inventoryLocationId,
      inventoryItem.id
    )
    .first();


  if (existingIngredient) {

    return c.json({

      error:
        "Ingredient already exists in this recipe",

      production_ingredient_id:
        existingIngredient.id,

      ingredient_type:
        existingIngredient.ingredient_type,

      ingredient_id:
        existingIngredient.ingredient_id,

      quantity_required:
        existingIngredient.quantity_required,

      sub_recipe_id:
        existingIngredient.sub_recipe_id

    }, 409);

  }


  // =========================================================
  // INSERT
  //
  // IMPORTANT:
  //
  // ingredient_id = inventory_items.id
  //
  // raw:
  //   sub_recipe_id = NULL
  //
  // recipe:
  //   sub_recipe_id = production_recipes.id
  // =========================================================

  const insertResult =
    await c.env.DB.prepare(`
      INSERT INTO production_ingredients (
        location_id,
        recipe_id,
        ingredient_type,
        ingredient_id,
        quantity_required,
        sub_recipe_id
      )
      VALUES (?, ?, ?, ?, ?, ?)
    `)
    .bind(
      inventoryLocationId,
      parentRecipeId,
      ingredientType,
      inventoryItem.id,
      quantityRequired,
      subRecipeId
    )
    .run();


  // =========================================================
  // VERIFY INSERT
  // =========================================================

  const insertedId =
    insertResult?.meta?.last_row_id;


  if (!insertedId) {

    console.error(
      "❌ INGREDIENT INSERT DID NOT RETURN ID:",
      insertResult
    );

    return c.json({

      error:
        "Ingredient could not be added"

    }, 500);

  }


  const insertedIngredient =
    await c.env.DB.prepare(`
      SELECT
        pi.id,
        pi.location_id,
        pi.recipe_id,
        pi.ingredient_type,
        pi.ingredient_id,
        pi.quantity_required,
        pi.sub_recipe_id,
        ii.name AS inventory_item_name
      FROM production_ingredients pi
      LEFT JOIN inventory_items ii
        ON ii.id = pi.ingredient_id
        AND ii.location_id = pi.location_id
      WHERE pi.id = ?
        AND pi.location_id = ?
      LIMIT 1
    `)
    .bind(
      insertedId,
      inventoryLocationId
    )
    .first();


  // =========================================================
  // SUCCESS LOG
  // =========================================================

  console.log(
    "✅ PRODUCTION INGREDIENT ADDED:",
    {
      productionIngredientId:
        insertedId,

      parentRecipeId,

      parentRecipeName:
        parentRecipe.name,

      ingredientType,

      inventoryItemId:
        inventoryItem.id,

      inventoryItemName:
        inventoryItem.name,

      subRecipeId,

      subRecipeName:
        resolvedRecipe?.name ||
        null,

      quantityRequired
    }
  );


  // =========================================================
  // RESPONSE
  // =========================================================

  return c.json({

    success:
      true,

    message:
      "Ingredient added successfully",

    ingredient:
      insertedIngredient,

    parent_recipe: {

      id:
        parentRecipe.id,

      name:
        parentRecipe.name,

      recipe_type:
        parentRecipe.recipe_type

    },

    resolved_ingredient: {

      ingredient_type:
        ingredientType,

      inventory_item_id:
        inventoryItem.id,

      inventory_item_name:
        inventoryItem.name,

      sub_recipe_id:
        subRecipeId,

      sub_recipe_name:
        resolvedRecipe?.name ||
        null

    }

  }, 201);

});

/* ============================================================
   GET INGREDIENTS
   DYNAMIC COST
   LOCATION AWARE
   NEW RECIPE RELATIONSHIP
============================================================ */

app.get("/production/ingredients/:id", async (c) => {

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
  // PARENT RECIPE ID
  // =========================================================

  const recipeId =
    c.req.param("id");


  if (!recipeId) {

    return c.json({
      error:
        "Recipe ID required"
    }, 400);

  }


  // =========================================================
  // VERIFY PARENT RECIPE
  // =========================================================

  const recipe =
    await c.env.DB.prepare(`
      SELECT
        id,
        name,
        recipe_type,
        output_quantity,
        output_unit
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


  // =========================================================
  // GET INGREDIENTS
  //
  // IMPORTANT ARCHITECTURE
  //
  // RAW:
  //
  //   pi.ingredient_id
  //       ↓
  //   inventory_items.id
  //
  //
  // RECIPE:
  //
  //   pi.ingredient_id
  //       ↓
  //   inventory_items.id
  //
  //   pi.sub_recipe_id
  //       ↓
  //   production_recipes.id
  //
  //
  // production_recipes is authoritative for
  // the recipe relationship.
  //
  // inventory_items.recipe_id is NOT used
  // to determine the recipe.
  // =========================================================

  const ingredients =
    await c.env.DB.prepare(`
      SELECT

        -- Production ingredient row
        pi.id,

        -- IMPORTANT: frontend needs this
        pi.ingredient_id,

        -- raw / recipe
        pi.ingredient_type,

        -- quantity
        pi.quantity_required,

        -- AUTHORITATIVE SUB-RECIPE
        pi.sub_recipe_id,


        -- ===================================================
        -- DISPLAY NAME
        -- ===================================================

        CASE

          WHEN pi.ingredient_type = 'raw'
          THEN i.name

          WHEN pi.ingredient_type = 'recipe'
          THEN sr.name

          ELSE i.name

        END AS name,


        -- ===================================================
        -- COST
        -- ===================================================

        CASE

          -- -----------------------------------------------
          -- RAW MATERIAL
          -- -----------------------------------------------

          WHEN pi.ingredient_type = 'raw'

          THEN ROUND(
            pi.quantity_required *
            COALESCE(
              i.avg_cost_per_unit,
              0
            ),
            4
          )


          -- -----------------------------------------------
          -- SUB RECIPE
          -- -----------------------------------------------

          WHEN pi.ingredient_type = 'recipe'

          THEN ROUND(
            pi.quantity_required *
            COALESCE(
              sr.calculated_cost_per_unit,
              0
            ),
            4
          )


          ELSE 0

        END AS cost,


        -- ===================================================
        -- EXTRA DISPLAY INFORMATION
        -- ===================================================

        i.name AS inventory_item_name,

        sr.name AS sub_recipe_name,

        sr.output_quantity AS sub_recipe_output_quantity,

        sr.output_unit AS sub_recipe_output_unit


      FROM production_ingredients pi


      -- =====================================================
      -- INVENTORY ITEM
      --
      -- ingredient_id ALWAYS points to inventory_items.id
      -- =====================================================

      LEFT JOIN inventory_items i

        ON i.id = pi.ingredient_id

        AND i.location_id = pi.location_id


      -- =====================================================
      -- SUB RECIPE
      --
      -- THIS IS THE IMPORTANT CHANGE
      --
      -- DO NOT JOIN:
      --
      -- pi.ingredient_id = pr.id
      --
      -- JOIN:
      --
      -- pi.sub_recipe_id = production_recipes.id
      -- =====================================================

      LEFT JOIN production_recipes sr

        ON sr.id = pi.sub_recipe_id

        AND sr.location_id = pi.location_id


      -- =====================================================
      -- PARENT RECIPE
      -- =====================================================

      WHERE pi.location_id = ?

        AND pi.recipe_id = ?


      ORDER BY
        pi.id

    `)
    .bind(
      inventoryLocationId,
      recipeId
    )
    .all();


  // =========================================================
  // RESPONSE
  // =========================================================

  return c.json({

    recipe: {

      id:
        recipe.id,

      name:
        recipe.name,

      recipe_type:
        recipe.recipe_type,

      output_quantity:
        recipe.output_quantity,

      output_unit:
        recipe.output_unit

    },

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

  let body;

  try {

    body =
      await c.req.json();

  }
  catch (err) {

    return c.json({
      error:
        "Invalid JSON request body"
    }, 400);

  }


  const ingredient_id =
    body?.ingredient_id;


  if (
    ingredient_id === undefined ||
    ingredient_id === null ||
    ingredient_id === ""
  ) {

    return c.json({
      error:
        "Missing ingredient_id"
    }, 400);

  }


  const ingredientId =
    Number(ingredient_id);


  if (
    !Number.isInteger(ingredientId) ||
    ingredientId <= 0
  ) {

    return c.json({
      error:
        "Invalid ingredient_id"
    }, 400);

  }


  try {

    console.log(
      "🗑️ DELETE INGREDIENT START:",
      {
        ingredientId,
        inventoryLocationId
      }
    );


    // =====================================================
    // 1. GET RECIPE ID
    // =====================================================

    const ingredient =
      await c.env.DB.prepare(`
        SELECT
          id,
          recipe_id,
          ingredient_type,
          ingredient_id,
          sub_recipe_id,
          quantity_required
        FROM production_ingredients
        WHERE id = ?
          AND location_id = ?
        LIMIT 1
      `)
      .bind(
        ingredientId,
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
      Number(
        ingredient.recipe_id
      );


    if (
      !Number.isInteger(recipeId) ||
      recipeId <= 0
    ) {

      return c.json({
        error:
          "Ingredient has invalid parent recipe"
      }, 400);

    }


    console.log(
      "🗑️ INGREDIENT FOUND:",
      ingredient
    );


    // =====================================================
    // 2. DELETE ONLY THE PRODUCTION INGREDIENT
    //
    // IMPORTANT:
    //
    // We DO NOT delete:
    //
    // inventory_items
    // production_recipes
    //
    // The ingredient row is only the relationship.
    // =====================================================

    console.log(
      "🗑️ DELETING production_ingredients ROW:",
      {
        ingredientId,
        recipeId,
        locationId:
          inventoryLocationId
      }
    );


    const deleteResult =
      await c.env.DB.prepare(`
        DELETE FROM production_ingredients
        WHERE id = ?
          AND location_id = ?
      `)
      .bind(
        ingredientId,
        inventoryLocationId
      )
      .run();


    console.log(
      "✅ PRODUCTION INGREDIENT DELETED:",
      {
        ingredientId,
        changes:
          deleteResult?.meta?.changes
      }
    );


    // =====================================================
    // 3. RECALCULATE RECIPE COST
    // =====================================================

    console.log(
      "💰 STARTING RECIPE RECALC AFTER DELETE:",
      {
        recipeId,
        inventoryLocationId
      }
    );


    try {

      await recalculateRecipe(
        c,
        recipeId,
        inventoryLocationId
      );


      console.log(
        "✅ RECIPE RECALC COMPLETE:",
        {
          recipeId
        }
      );

    }
    catch (recalcError) {

      console.error(
        "❌ RECIPE RECALC FAILED AFTER DELETE:",
        {
          recipeId,
          error:
            recalcError?.message,
          stack:
            recalcError?.stack
        }
      );


      return c.json({

        success:
          true,

        warning:
          "Ingredient deleted, but recipe cost recalculation failed",

        recipe_id:
          recipeId,

        deleted_ingredient_id:
          ingredientId,

        recalculate_error:
          recalcError?.message ||
          "Unknown recalculation error"

      }, 500);

    }


    // =====================================================
    // RESPONSE
    // =====================================================

    return c.json({

      success:
        true,

      recipe_id:
        recipeId,

      deleted_ingredient_id:
        ingredientId,

      inventory_location_id:
        inventoryLocationId

    });


  }
  catch (err) {

    console.error(
      "❌ DELETE INGREDIENT ERROR:",
      {
        error:
          err?.message,

        stack:
          err?.stack
      }
    );


    return c.json({

      error:
        "Delete failed",

      details:
        err?.message ||
        "Unknown error"

    }, 500);

  }

});

/* ============================================================
   DELETE RECIPE
   SHARED / SEPARATE INVENTORY AWARE

   IMPORTANT:
   - production_recipes is authoritative for recipes
   - production_ingredients are deleted first
   - linked inventory_items row is deleted afterwards
   - only the inventory item belonging to this recipe is deleted
   - audit log is preserved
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

  let body;

  try {

    body =
      await c.req.json();

  }
  catch (err) {

    return c.json({
      error:
        "Invalid JSON request body"
    }, 400);

  }


  const recipe_id =
    body?.recipe_id;


  if (
    recipe_id === undefined ||
    recipe_id === null ||
    recipe_id === ""
  ) {

    return c.json({
      error:
        "Missing recipe_id"
    }, 400);

  }


  const recipeId =
    Number(recipe_id);


  if (
    !Number.isInteger(recipeId) ||
    recipeId <= 0
  ) {

    return c.json({
      error:
        "Invalid recipe_id"
    }, 400);

  }


  try {

    console.log(
      "🗑️ DELETE RECIPE START:",
      {
        recipeId,
        inventoryLocationId
      }
    );


    // =====================================================
    // 1. GET RECIPE
    //
    // production_recipes is authoritative.
    // =====================================================

    const recipe =
      await c.env.DB.prepare(`
        SELECT
          id,
          name,
          recipe_type,
          inventory_item_id,
          location_id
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


    console.log(
      "🗑️ RECIPE FOUND:",
      recipe
    );


    // =====================================================
    // 2. FIND LINKED INVENTORY ITEM
    //
    // IMPORTANT:
    //
    // Do NOT blindly trust inventory_item_id.
    //
    // We verify that the inventory item actually belongs
    // to this production recipe:
    //
    // inventory_items.recipe_id = production_recipes.id
    //
    // =====================================================

    let inventoryItem = null;


    if (recipe.inventory_item_id) {

      inventoryItem =
        await c.env.DB.prepare(`
          SELECT
            id,
            name,
            recipe_id,
            location_id
          FROM inventory_items
          WHERE id = ?
            AND location_id = ?
            AND recipe_id = ?
          LIMIT 1
        `)
        .bind(
          recipe.inventory_item_id,
          inventoryLocationId,
          recipeId
        )
        .first();

    }


    // =====================================================
    // 3. FALLBACK
    //
    // If inventory_item_id is missing from the recipe,
    // find the linked inventory item using recipe_id.
    // =====================================================

    if (!inventoryItem) {

      inventoryItem =
        await c.env.DB.prepare(`
          SELECT
            id,
            name,
            recipe_id,
            location_id
          FROM inventory_items
          WHERE recipe_id = ?
            AND location_id = ?
          LIMIT 1
        `)
        .bind(
          recipeId,
          inventoryLocationId
        )
        .first();

    }


    console.log(
      "🔗 LINKED INVENTORY ITEM:",
      inventoryItem || null
    );


    // =====================================================
    // 4. DELETE INGREDIENT RELATIONSHIPS
    //
    // These rows belong to the recipe.
    // =====================================================

    const ingredientDeleteResult =
      await c.env.DB.prepare(`
        DELETE FROM production_ingredients
        WHERE recipe_id = ?
          AND location_id = ?
      `)
      .bind(
        recipeId,
        inventoryLocationId
      )
      .run();


    console.log(
      "🗑️ PRODUCTION INGREDIENTS DELETED:",
      {
        recipeId,
        changes:
          ingredientDeleteResult?.meta?.changes
      }
    );


    // =====================================================
    // 5. DELETE RECIPE
    // =====================================================

    const recipeDeleteResult =
      await c.env.DB.prepare(`
        DELETE FROM production_recipes
        WHERE id = ?
          AND location_id = ?
      `)
      .bind(
        recipeId,
        inventoryLocationId
      )
      .run();


    console.log(
      "🗑️ PRODUCTION RECIPE DELETED:",
      {
        recipeId,
        changes:
          recipeDeleteResult?.meta?.changes
      }
    );


    // =====================================================
    // 6. DELETE LINKED INVENTORY ITEM
    //
    // IMPORTANT:
    //
    // Only delete the inventory item if:
    //
    // inventory_items.recipe_id = deleted recipe ID
    //
    // This prevents deleting a raw inventory item or an
    // inventory item belonging to another recipe.
    // =====================================================

    let inventoryDeleteResult = null;


    if (inventoryItem) {

      inventoryDeleteResult =
        await c.env.DB.prepare(`
          DELETE FROM inventory_items
          WHERE id = ?
            AND location_id = ?
            AND recipe_id = ?
        `)
        .bind(
          inventoryItem.id,
          inventoryLocationId,
          recipeId
        )
        .run();


      console.log(
        "🗑️ LINKED INVENTORY ITEM DELETED:",
        {
          inventoryItemId:
            inventoryItem.id,

          inventoryItemName:
            inventoryItem.name,

          recipeId,

          changes:
            inventoryDeleteResult?.meta?.changes
        }
      );

    }
    else {

      console.warn(
        "⚠️ NO LINKED INVENTORY ITEM FOUND:",
        {
          recipeId
        }
      );

    }


    // =====================================================
    // 7. AUDIT LOG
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
      recipeId,
      payload.user_id || 0,
      payload.location_id,
      JSON.stringify({

        name:
          recipe.name,

        recipe_type:
          recipe.recipe_type,

        inventory_location_id:
          inventoryLocationId,

        inventory_item_id:
          inventoryItem?.id ||
          null,

        inventory_item_name:
          inventoryItem?.name ||
          null

      })
    )
    .run();


    // =====================================================
    // 8. RESPONSE
    // =====================================================

    return c.json({

      success:
        true,

      recipe_id:
        recipeId,

      recipe_name:
        recipe.name,

      inventory_item_id:
        inventoryItem?.id ||
        null,

      inventory_item_deleted:
        Boolean(
          inventoryDeleteResult?.meta?.changes
        ),

      inventory_location_id:
        inventoryLocationId

    });


  }
  catch (err) {

    console.error(
      "❌ DELETE RECIPE ERROR:",
      {
        error:
          err?.message,

        stack:
          err?.stack,

        recipeId,

        inventoryLocationId
      }
    );


    return c.json({

      error:
        "Delete failed",

      details:
        err?.message ||
        "Unknown error"

    }, 500);

  }

});

/*=========================================================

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

   DATA MODEL
   ------------------------------------------------------------

   RAW:
     production_ingredients.ingredient_type = 'raw'
     production_ingredients.ingredient_id   = inventory_items.id
     production_ingredients.sub_recipe_id   = NULL

   SUB-RECIPE:
     production_ingredients.ingredient_type = 'recipe'
     production_ingredients.ingredient_id   = inventory_items.id
     production_ingredients.sub_recipe_id   = production_recipes.id

   IMPORTANT:
   ------------------------------------------------------------
   production_recipes is the SOURCE OF TRUTH for recipes.

   inventory_items is ONLY the inventory/stock item.

   DO NOT use inventory_items.recipe_id to determine
   the current sub-recipe.

   quantity_required for a recipe ingredient is NUMBER
   OF PORTIONS.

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
    //
    // IMPORTANT:
    //
    // sub_recipe_id is now selected directly.
    //
    // This is the authoritative recipe relationship.
    // ========================================================

    const ingredients =
      await c.env.DB.prepare(`
        SELECT
          id,
          recipe_id,
          ingredient_type,
          ingredient_id,
          sub_recipe_id,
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


      const subRecipeId =
        ing.sub_recipe_id === null ||
        ing.sub_recipe_id === undefined ||
        ing.sub_recipe_id === ""
          ? null
          : Number(
              ing.sub_recipe_id
            );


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
      // ingredient_id ALWAYS refers to inventory_items.id.
      //
      // This is ONLY used for:
      //
      // - item name
      // - unit
      // - raw cost
      // - stock/inventory identity
      //
      // It is NOT used to determine the recipe.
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

        // ----------------------------------------------------
        // RAW MUST NOT HAVE A SUB-RECIPE
        // ----------------------------------------------------

        if (
          subRecipeId !== null
        ) {

          throw new Error(
            `Invalid data: raw ingredient ${ingredientId} has sub_recipe_id ${subRecipeId}`
          );

        }


        const unitCost =
          Number(
            inventoryItem.avg_cost_per_unit || 0
          );


        const ingredientCost =
          Number(
            (
              unitCost *
              quantity
            ).toFixed(6)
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
        // SUB-RECIPE ID MUST COME FROM
        //
        // production_ingredients.sub_recipe_id
        //
        // NOT:
        //
        // inventory_items.recipe_id
        // ====================================================

        if (
          !Number.isFinite(
            subRecipeId
          ) ||
          subRecipeId <= 0
        ) {

          throw new Error(
            `Recipe ingredient ${ingredientId} (${inventoryItem.name}) in recipe ${recipeId} has no valid sub_recipe_id`
          );

        }


        // ====================================================
        // GET SUB-RECIPE
        //
        // production_recipes is the SOURCE OF TRUTH.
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
            `Sub-recipe ${subRecipeId} not found for ingredient ${ingredientId} (${inventoryItem.name}) in recipe ${recipeId}`
          );

        }


        // ====================================================
        // MUST BE A SUB-RECIPE
        // ====================================================

        const subRecipeType =
          String(
            subRecipe.recipe_type || ""
          )
          .trim()
          .toLowerCase();


        if (
          subRecipeType &&
          subRecipeType !== "sub"
        ) {

          throw new Error(
            `Recipe ${subRecipeId} (${subRecipe.name}) is not a sub-recipe`
          );

        }


        // ====================================================
        // VALIDATE OUTPUT / PORTION
        //
        // Example:
        //
        // Rumali Roti
        // output_quantity = 35
        // output_unit     = g
        //
        // means:
        //
        // 1 portion = 35g
        //
        // quantity_required = 1
        // means 1 portion.
        // ====================================================

        const portionSize =
          Number(
            subRecipe.output_quantity
          );


        const portionUnit =
          String(
            subRecipe.output_unit ||
            ""
          )
          .trim()
          .toLowerCase();


        if (
          !Number.isFinite(
            portionSize
          ) ||
          portionSize <= 0
        ) {

          throw new Error(
            `Sub-recipe ${subRecipeId} (${subRecipe.name}) has invalid output_quantity`
          );

        }


        if (
          !portionUnit
        ) {

          throw new Error(
            `Sub-recipe ${subRecipeId} (${subRecipe.name}) has no output_unit`
          );

        }


        // ====================================================
        // CALCULATE SUB-RECIPE COST RECURSIVELY
        //
        // Do NOT blindly use cached:
        //
        // calculated_cost_per_unit
        //
        // We calculate the actual recipe tree.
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
        // Rumali Roti:
        // cost per portion = 1.090933
        //
        // Parent requires:
        // quantity = 1
        //
        // Cost:
        // 1 × 1.090933
        // ====================================================

        const ingredientCost =
          Number(
            (
              subRecipeCost *
              quantity
            ).toFixed(6)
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

            productionIngredientId:
              ing.id,

            inventoryItemId:
              ingredientId,

            inventoryItemName:
              inventoryItem.name,

            subRecipeId,

            subRecipeName:
              subRecipe.name,

            portionsRequired:
              quantity,

            portionSize,

            portionUnit,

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


  }
  finally {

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
   RECURSIVE PARENT PROPAGATION

   DATA MODEL:

   production_ingredients.ingredient_id
             ↓
   inventory_items.id
             ↓
   inventory_items.recipe_id
             ↓
   production_recipes.id


   LOCATION IS ALWAYS PART OF THE IDENTITY:

   recipe_id + location_id
   inventory_item_id + location_id


   DEPENDENCY:

   RAW
     ↓
   SUB RECIPE
     ↓
   SUB RECIPE
     ↓
   FINAL RECIPE

   If any lower-level recipe changes,
   every parent recipe is recalculated.

   Parent discovery:

   recipe.id
       ↓
   inventory_items.recipe_id
       +
   inventory_items.location_id
       ↓
   inventory_items.id
       +
   inventory_items.location_id
       ↓
   production_ingredients.ingredient_id
       +
   production_ingredients.location_id
       ↓
   parent recipe
============================================================ */

export async function recalculateRecipe(
  c,
  recipeId,
  inventoryLocationId,
  visited = new Set()
) {

  // ==========================================================
  // NORMALIZE IDS
  // ==========================================================

  const numericRecipeId =
    Number(recipeId);

  const numericLocationId =
    Number(inventoryLocationId);


  // ==========================================================
  // LOG
  // ==========================================================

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


  // ==========================================================
  // VALIDATE RECIPE ID
  // ==========================================================

  if (
    !Number.isInteger(
      numericRecipeId
    ) ||
    numericRecipeId <= 0
  ) {

    throw new Error(
      "Invalid recipe ID"
    );

  }


  // ==========================================================
  // VALIDATE LOCATION ID
  // ==========================================================

  if (
    !Number.isInteger(
      numericLocationId
    ) ||
    numericLocationId <= 0
  ) {

    throw new Error(
      "Inventory location not configured"
    );

  }


  // ==========================================================
  // LOCATION-AWARE RECURSION KEY
  //
  // IMPORTANT:
  //
  // Recipe 94 at location 12
  //
  // is:
  //
  //     12:94
  //
  // not simply:
  //
  //     94
  //
  // ==========================================================

  const visitKey =
    `${numericLocationId}:${numericRecipeId}`;


  // ==========================================================
  // CIRCULAR RECIPE PROTECTION
  // ==========================================================

  if (
    visited.has(
      visitKey
    )
  ) {

    console.error(
      "❌ CIRCULAR RECIPE DETECTED:",
      {
        recipeId:
          numericRecipeId,

        inventoryLocationId:
          numericLocationId,

        visitKey,

        path:
          [...visited]
      }
    );


    throw new Error(
      `Circular recipe detected: ${
        [
          ...visited,
          visitKey
        ].join(" -> ")
      }`
    );

  }


  // ==========================================================
  // ADD CURRENT RECIPE TO RECURSION PATH
  // ==========================================================

  visited.add(
    visitKey
  );


  try {

    // ========================================================
    // VERIFY RECIPE EXISTS
    //
    // ALWAYS recipe_id + location_id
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
        numericRecipeId,
        numericLocationId
      )
      .first();


    if (!recipe) {

      throw new Error(
        `Recipe ${numericRecipeId} not found at location ${numericLocationId}`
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
          recipe.recipe_type,

        inventoryLocationId:
          numericLocationId
      }
    );


    // ========================================================
    // CALCULATE CURRENT RECIPE COST
    //
    // calculateRecipeCost() must also use:
    //
    //     recipe_id + location_id
    //
    // and:
    //
    //     ingredient_id + location_id
    //
    // ========================================================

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
        ).toFixed(6)
      );


    console.log(
      "💰 CALCULATED COST:",
      {
        recipeId:
          numericRecipeId,

        recipeName:
          recipe.name,

        calculatedCost,

        inventoryLocationId:
          numericLocationId
      }
    );


    // ========================================================
    // UPDATE CURRENT RECIPE COST
    //
    // recipe_id + location_id
    // ========================================================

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
        `Failed to update recipe cost for recipe ${numericRecipeId} at location ${numericLocationId}`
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


    // ========================================================
    // FIND INVENTORY ITEM FOR THIS RECIPE
    //
    // THIS IS THE CRITICAL RELATIONSHIP:
    //
    // production_recipes.id
    //       +
    // production_recipes.location_id
    //             ↓
    // inventory_items.recipe_id
    //       +
    // inventory_items.location_id
    //
    // Example:
    //
    // recipe 94
    // location 12
    //       ↓
    // inventory item 545
    // location 12
    //
    // NEVER SEARCH BY NAME.
    // ========================================================

    const recipeInventoryItem =
      await c.env.DB.prepare(`
        SELECT
          id,
          name,
          recipe_id,
          location_id,
          stock_quantity,
          avg_cost_per_unit
        FROM inventory_items
        WHERE recipe_id = ?
          AND location_id = ?
          AND is_deleted = 0
        ORDER BY id
        LIMIT 1
      `)
      .bind(
        numericRecipeId,
        numericLocationId
      )
      .first();


    // ========================================================
    // INVENTORY ITEM MUST EXIST
    //
    // If this recipe is being recalculated and it doesn't
    // have an inventory representation, we cannot propagate
    // the dependency to its parents.
    // ========================================================

    if (!recipeInventoryItem) {

      console.error(
        "❌ NO INVENTORY ITEM FOR RECIPE:",
        {
          recipeId:
            numericRecipeId,

          recipeName:
            recipe.name,

          inventoryLocationId:
            numericLocationId
        }
      );


      throw new Error(
        `Inventory item not found for recipe ${numericRecipeId} at location ${numericLocationId}`
      );

    }


    // ========================================================
    // INVENTORY ITEM ID
    // ========================================================

    const recipeInventoryItemId =
      Number(
        recipeInventoryItem.id
      );


    if (
      !Number.isInteger(
        recipeInventoryItemId
      ) ||
      recipeInventoryItemId <= 0
    ) {

      throw new Error(
        `Invalid inventory item ID for recipe ${numericRecipeId} at location ${numericLocationId}`
      );

    }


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
          recipeInventoryItem.name,

        inventoryItemLocation:
          recipeInventoryItem.location_id,

        inventoryItemRecipeId:
          recipeInventoryItem.recipe_id
      }
    );


    // ========================================================
    // UPDATE INVENTORY ITEM COST
    //
    // The recipe's calculated cost becomes the cost of the
    // inventory item representing that recipe.
    //
    // IMPORTANT:
    //
    // stock_quantity is NOT touched.
    //
    // Only avg_cost_per_unit is updated.
    // ========================================================

    const inventoryUpdate =
      await c.env.DB.prepare(`
        UPDATE inventory_items
        SET
          avg_cost_per_unit = ?
        WHERE id = ?
          AND location_id = ?
          AND recipe_id = ?
          AND is_deleted = 0
      `)
      .bind(
        calculatedCost,
        recipeInventoryItemId,
        numericLocationId,
        numericRecipeId
      )
      .run();


    if (
      !inventoryUpdate.meta ||
      inventoryUpdate.meta.changes !== 1
    ) {

      throw new Error(
        `Failed to update inventory cost for item ${recipeInventoryItemId} at location ${numericLocationId}`
      );

    }


    console.log(
      "✅ RECIPE INVENTORY COST UPDATED:",
      {
        recipeId:
          numericRecipeId,

        inventoryItemId:
          recipeInventoryItemId,

        locationId:
          numericLocationId,

        avgCostPerUnit:
          calculatedCost
      }
    );


    // ========================================================
    // FIND ALL PARENT RECIPES
    //
    // CURRENT RECIPE:
    //
    // recipe 94
    //      ↓
    // inventory item 545
    //
    // Parent lookup:
    //
    // production_ingredients.ingredient_id = 545
    //
    // AND:
    //
    // production_ingredients.location_id = 12
    //
    // This finds BOTH:
    //
    //     sub recipes
    //
    // AND:
    //
    //     final recipes
    //
    // We intentionally DO NOT filter recipe_type.
    // ========================================================

    const parents =
      await c.env.DB.prepare(`
        SELECT DISTINCT
          pi.recipe_id,
          parent_recipe.name AS recipe_name,
          parent_recipe.recipe_type
        FROM production_ingredients pi
        INNER JOIN production_recipes parent_recipe
          ON parent_recipe.id = pi.recipe_id
          AND parent_recipe.location_id = pi.location_id
        WHERE pi.ingredient_type = 'recipe'
          AND pi.ingredient_id = ?
          AND pi.location_id = ?
          AND pi.recipe_id != ?
        ORDER BY pi.recipe_id
      `)
      .bind(
        recipeInventoryItemId,
        numericLocationId,
        numericRecipeId
      )
      .all();


    console.log(
      "📦 PARENT RECIPES FOUND:",
      {
        childRecipeId:
          numericRecipeId,

        childRecipeName:
          recipe.name,

        childRecipeType:
          recipe.recipe_type,

        childInventoryItemId:
          recipeInventoryItemId,

        inventoryLocationId:
          numericLocationId,

        parentCount:
          parents.results?.length || 0,

        parents:
          parents.results || []
      }
    );


    // ========================================================
    // RECALCULATE ALL PARENTS
    //
    // NO recipe_type FILTER.
    //
    // Therefore:
    //
    // sub → sub
    // sub → final
    // final cannot normally have parent, but if it does,
    // it is still propagated.
    //
    // ========================================================

    for (
      const parent of
      parents.results || []
    ) {

      const parentRecipeId =
        Number(
          parent.recipe_id
        );


      if (
        !Number.isInteger(
          parentRecipeId
        ) ||
        parentRecipeId <= 0
      ) {

        console.warn(
          "⚠️ INVALID PARENT RECIPE ID:",
          {
            parent
          }
        );

        continue;

      }


      // ======================================================
      // LOCATION-AWARE CIRCULAR PROTECTION
      // ======================================================

      const parentVisitKey =
        `${numericLocationId}:${parentRecipeId}`;


      if (
        visited.has(
          parentVisitKey
        )
      ) {

        console.warn(
          "⚠️ PARENT ALREADY IN RECURSION PATH:",
          {
            parentRecipeId,

            parentRecipeName:
              parent.recipe_name,

            parentRecipeType:
              parent.recipe_type,

            currentRecipeId:
              numericRecipeId,

            currentRecipeName:
              recipe.name,

            inventoryLocationId:
              numericLocationId,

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

          childRecipeType:
            recipe.recipe_type,

          childInventoryItemId:
            recipeInventoryItemId,

          parentRecipeId,

          parentRecipeName:
            parent.recipe_name,

          parentRecipeType:
            parent.recipe_type,

          inventoryLocationId:
            numericLocationId
        }
      );


      // ======================================================
      // RECURSIVE PARENT RECALCULATION
      // ======================================================

      await recalculateRecipe(
        c,
        parentRecipeId,
        numericLocationId,
        visited
      );

    }


    // ========================================================
    // COMPLETE
    // ========================================================

    console.log(
      "🏁 RECALCULATE COMPLETE:",
      {
        recipeId:
          numericRecipeId,

        recipeName:
          recipe.name,

        recipeType:
          recipe.recipe_type,

        calculatedCost,

        inventoryItemId:
          recipeInventoryItemId,

        inventoryLocationId:
          numericLocationId
      }
    );


    console.log(
      "================================="
    );


    // ========================================================
    // RETURN
    // ========================================================

    return {

      success:
        true,

      recipe_id:
        numericRecipeId,

      recipe_name:
        recipe.name,

      recipe_type:
        recipe.recipe_type,

      calculated_cost:
        calculatedCost,

      inventory_location_id:
        numericLocationId,

      inventory_item_id:
        recipeInventoryItemId,

      parents_recalculated:
        parents.results?.length || 0

    };


  }
  finally {

    // ========================================================
    // REMOVE CURRENT RECIPE FROM RECURSION PATH
    //
    // This allows the same recipe to be reached through a
    // different branch without falsely treating it as a cycle.
    // ========================================================

    visited.delete(
      visitKey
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

