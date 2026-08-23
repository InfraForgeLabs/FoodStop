import { Hono } from "hono";
import { authenticate } from "./auth.js";
import { recalculateRecipe } from "./production.js";

const app = new Hono();

function getInventoryLocationId(payload) {
  return (
    payload?.inventory_location_id ||
    payload?.location_id ||
    null
  );
}

/* ============================================================
   INVENTORY ITEMS
   SHARED / SEPARATE INVENTORY AWARE
============================================================ */

app.get("/inventory/items", async (c) => {

  // =========================
  // 🔐 AUTHENTICATE
  // =========================

  const payload =
    await authenticate(c);

  if (!payload) {

    return c.json({
      error: "Unauthorized"
    }, 401);

  }


  // =========================
  // 📦 RESOLVE INVENTORY LOCATION
  // =========================
  //
  // MAIN:
  //   inventory_location_id = MAIN ID
  //
  // OUTLET + SHARED:
  //   inventory_location_id = MAIN ID
  //
  // OUTLET + SEPARATE:
  //   inventory_location_id = OUTLET ID
  //
  // auth.js will provide this value.
  // location_id remains the fallback for
  // existing sessions/tokens.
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
  // 📦 GET INVENTORY ITEMS
  // =========================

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
    .bind(
      inventoryLocationId
    )
    .all();


  // =========================
  // ✅ RESPONSE
  // =========================

  return c.json({

    items:
      items.results || [],

    // Useful for frontend/debugging
    inventory_location_id:
      inventoryLocationId

  });

});

/* ============================================================
   PURCHASE (CASH / UPI / SPLIT)
   SHARED / SEPARATE INVENTORY AWARE
============================================================ */

app.post("/inventory/purchase", async (c) => {

  const payload =
    await authenticate(c);

  if (!payload) {

    return c.json({
      error: "Unauthorized"
    }, 401);

  }


  // ==========================================================
  // 📦 RESOLVE INVENTORY LOCATION
  // ==========================================================
  //
  // MAIN:
  //   inventory_location_id = MAIN
  //
  // OUTLET + SHARED:
  //   inventory_location_id = MAIN
  //
  // OUTLET + SEPARATE:
  //   inventory_location_id = OUTLET
  //
  // ==========================================================

  const inventoryLocationId =
    payload.inventory_location_id ||
    payload.location_id;


  if (!inventoryLocationId) {

    return c.json({
      error:
        "Inventory location not configured"
    }, 400);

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
        {
          error:
            "Invalid input"
        },
        400
      );

    }


    if (
      Number(
        (
          cashAmount +
          upiAmount
        ).toFixed(2)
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

    let paymentMethod =
      "CASH";


    if (
      cashAmount > 0 &&
      upiAmount > 0
    ) {

      paymentMethod =
        "SPLIT";

    }
    else if (
      upiAmount > 0 &&
      cashAmount === 0
    ) {

      paymentMethod =
        "UPI";

    }


    /* ======================================================
       GET CURRENT INVENTORY
       🔥 USE INVENTORY LOCATION
    ====================================================== */

    const item =
      await c.env.DB.prepare(`
        SELECT
          stock_quantity,
          avg_cost_per_unit,
          name
        FROM inventory_items
        WHERE id = ?
          AND location_id = ?
          AND is_deleted = 0
      `)
      .bind(
        item_id,
        inventoryLocationId
      )
      .first();


    if (!item) {

      return c.json(
        {
          error:
            "Item not found"
        },
        404
      );

    }


    const oldStock =
      Number(
        item.stock_quantity || 0
      );


    /* ======================================================
       PURCHASE UNIT COST
    ====================================================== */

    const purchaseUnitCost =
      Number(
        (
          purchaseCost /
          qty
        ).toFixed(6)
      );


    /* ======================================================
       NEW STOCK
    ====================================================== */

    const newStock =
      Number(
        (
          oldStock +
          qty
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
        current_location:
          payload.location_id,

        inventory_location:
          inventoryLocationId,

        item:
          item.name,

        old_stock:
          oldStock,

        qty_added:
          qty,

        old_cost:
          item.avg_cost_per_unit,

        new_cost:
          newAvgCost,

        payment_method:
          paymentMethod,

        cash_amount:
          cashAmount,

        upi_amount:
          upiAmount
      }
    );


    /* ======================================================
       UPDATE INVENTORY
       🔥 USE INVENTORY LOCATION
    ====================================================== */

    await c.env.DB.prepare(`
      UPDATE inventory_items
      SET
        stock_quantity = ?,
        avg_cost_per_unit = ?
      WHERE id = ?
        AND location_id = ?
        AND is_deleted = 0
    `)
    .bind(
      newStock,
      newAvgCost,
      item_id,
      inventoryLocationId
    )
    .run();


    /* ======================================================
       INSERT PURCHASE LOG
       🔥 USE INVENTORY LOCATION
    ====================================================== */

    const purchase =
      await c.env.DB.prepare(`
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
        inventoryLocationId,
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
       🔥 USE INVENTORY LOCATION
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
      inventoryLocationId,
      item_id,
      qty,
      purchaseUnitCost,
      purchaseId
    )
    .run();


    /* ======================================================
       AUTO RECALCULATE RECIPES
       🔥 USE INVENTORY LOCATION
    ====================================================== */

    const recipes =
      await c.env.DB.prepare(`
        SELECT DISTINCT
          recipe_id
        FROM production_ingredients
        WHERE ingredient_id = ?
          AND location_id = ?
      `)
      .bind(
        item_id,
        inventoryLocationId
      )
      .all();


    for (
      const r of
      recipes.results || []
    ) {

      console.log(
        "🔥 RECALCULATING RECIPE:",
        r.recipe_id,
        "inventory_location:",
        inventoryLocationId
      );


      await recalculateRecipe(
        c,
        r.recipe_id,
        inventoryLocationId
      );

    }


    /* ======================================================
       SUCCESS
    ====================================================== */

    return c.json({

      success:
        true,


      item_id:
        item_id,


      quantity_added:
        qty,


      purchase_cost:
        purchaseCost,


      cash_amount:
        cashAmount,


      upi_amount:
        upiAmount,


      purchase_unit_cost:
        purchaseUnitCost,


      payment_method:
        paymentMethod,


      old_stock:
        oldStock,


      new_stock:
        newStock,


      old_cost:
        Number(
          item.avg_cost_per_unit || 0
        ),


      new_avg_cost:
        newAvgCost,


      // ==============================================
      // LOCATION INFORMATION
      // ==============================================

      location_id:
        payload.location_id,

      inventory_location_id:
        inventoryLocationId

    });


  }
  catch (err) {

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
   SHARED / SEPARATE INVENTORY AWARE
============================================================ */

app.post("/inventory/create-item", async (c) => {

  // =========================
  // 🔐 AUTHENTICATE
  // =========================

  const payload =
    await authenticate(c);

  if (!payload) {

    return c.json({
      error: "Unauthorized"
    }, 401);

  }


  // =========================
  // 📦 RESOLVE INVENTORY LOCATION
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


  try {

    // =========================
    // INPUT
    // =========================

    const {
      name,
      unit
    } = await c.req.json();


    if (!name || !unit) {

      return c.json({
        error:
          "Missing fields"
      }, 400);

    }


    const cleanName =
      name.trim().toLowerCase();


    // =========================
    // 🔍 CHECK IF ITEM EXISTS
    // =========================

    const existing =
      await c.env.DB.prepare(`
        SELECT id
        FROM inventory_items
        WHERE location_id = ?
          AND LOWER(name) = ?
          AND is_deleted = 0
      `)
      .bind(
        inventoryLocationId,
        cleanName
      )
      .first();


    if (existing) {

      return c.json({

        success:
          true,

        already_exists:
          true,

        item_id:
          existing.id,

        inventory_location_id:
          inventoryLocationId

      });

    }


    // =========================
    // ✅ INSERT NEW ITEM
    // =========================

    const result =
      await c.env.DB.prepare(`
        INSERT INTO inventory_items
        (
          location_id,
          name,
          unit,
          stock_quantity,
          avg_cost_per_unit
        )
        VALUES
        (?, ?, ?, 0, 0)
      `)
      .bind(
        inventoryLocationId,
        name.trim(),
        unit
      )
      .run();


    // =========================
    // ✅ RESPONSE
    // =========================

    return c.json({

      success:
        true,

      item_id:
        result.meta.last_row_id,

      inventory_location_id:
        inventoryLocationId

    });


  }
  catch (err) {

    console.error(
      "❌ Create inventory item error:",
      err
    );


    return c.json({

      error:
        err.message ||
        "Failed to create inventory item"

    }, 400);

  }

});

/* ============================================================
   DELETE/REPLACE RAW INVENTORY ITEM
   SHARED / SEPARATE INVENTORY AWARE
============================================================ */

app.post("/inventory/delete-item", async (c) => {

  // =========================
  // 🔐 AUTHENTICATE
  // =========================

  const payload =
    await authenticate(c);

  if (!payload) {

    return c.json({
      error: "Unauthorized"
    }, 401);

  }


  // =========================
  // 📦 RESOLVE INVENTORY LOCATION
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


  try {

    // =========================
    // INPUT
    // =========================

    const {
      item_id
    } = await c.req.json();


    if (!item_id) {

      return c.json({
        error:
          "Missing item_id"
      }, 400);

    }


    // =========================
    // 🔍 GET ITEM
    // =========================

    const item =
      await c.env.DB.prepare(`
        SELECT
          id,
          name,
          stock_quantity,
          recipe_id
        FROM inventory_items
        WHERE id = ?
          AND location_id = ?
          AND is_deleted = 0
      `)
      .bind(
        item_id,
        inventoryLocationId
      )
      .first();


    if (!item) {

      return c.json({
        error:
          "Item not found"
      }, 404);

    }


    // =========================
    // ❌ BLOCK SUB-RECIPE ITEMS
    // =========================

    if (item.recipe_id !== null) {

      return c.json({

        error:
          "SUB_RECIPE_ITEM",

        message:
          "This item is a sub-recipe and cannot be deleted here"

      }, 400);

    }


    // =========================
    // ❌ BLOCK IF STOCK EXISTS
    // =========================

    if (
      Number(
        item.stock_quantity
      ) > 0
    ) {

      return c.json({

        error:
          "Stock exists. Cannot delete."

      }, 400);

    }


    // =========================
    // 🔍 CHECK USAGE
    // =========================
    //
    // This item may be used by recipes
    // belonging to this inventory location.
    //
    // IMPORTANT:
    // We restrict the usage check to the
    // current inventory location so an item
    // from another outlet/inventory does not
    // incorrectly block deletion.
    // =========================

    const usage =
      await c.env.DB.prepare(`
        SELECT
          r.id,
          r.name
        FROM production_ingredients ri

        JOIN production_recipes r
          ON ri.recipe_id = r.id

        WHERE ri.ingredient_id = ?
          AND ri.ingredient_type = 'raw'
          AND ri.location_id = ?
      `)
      .bind(
        item_id,
        inventoryLocationId
      )
      .all();


    if (
      usage.results &&
      usage.results.length > 0
    ) {

      return c.json({

        error:
          "USED_IN_RECIPES",

        used_in:
          usage.results

      }, 400);

    }


    // =========================
    // ✅ ARCHIVE ITEM
    // =========================

    await c.env.DB.prepare(`
      UPDATE inventory_items
      SET
        is_deleted = 1
      WHERE id = ?
        AND location_id = ?
    `)
    .bind(
      item_id,
      inventoryLocationId
    )
    .run();


    // =========================
    // 🧾 AUDIT LOG
    // =========================
    //
    // The audit is associated with the
    // inventory location because this
    // operation modifies inventory.
    // =========================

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
      VALUES
      (?, ?, ?, ?, ?, ?)
    `)
    .bind(
      "ARCHIVE",
      "inventory_item",
      item_id,
      payload.user_id || 0,
      inventoryLocationId,
      JSON.stringify({
        name:
          item.name,

        inventory_location_id:
          inventoryLocationId,

        performed_from_location_id:
          payload.location_id
      })
    )
    .run();


    // =========================
    // ✅ SUCCESS
    // =========================

    return c.json({

      success:
        true,

      item_id:
        item_id,

      inventory_location_id:
        inventoryLocationId

    });


  }
  catch (err) {

    console.error(
      "❌ Delete inventory item error:",
      err
    );


    return c.json({

      error:
        err.message ||
        "Failed to delete inventory item"

    }, 400);

  }

});

/* ============================================================
   REPLACE RAW INVENTORY ITEM
   SHARED / SEPARATE INVENTORY AWARE
============================================================ */

app.post("/inventory/replace-item", async (c) => {

  // =========================
  // 🔐 AUTHENTICATE
  // =========================

  const payload =
    await authenticate(c);

  if (!payload) {

    return c.json({
      error: "Unauthorized"
    }, 401);

  }


  // =========================
  // 📦 RESOLVE INVENTORY LOCATION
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


  try {

    // =========================
    // INPUT
    // =========================

    const {
      old_item_id,
      new_item_id
    } = await c.req.json();


    if (
      !old_item_id ||
      !new_item_id
    ) {

      return c.json({
        error:
          "Missing fields"
      }, 400);

    }


    // =========================
    // ❌ SAME ITEM CHECK
    // =========================

    if (
      Number(old_item_id) ===
      Number(new_item_id)
    ) {

      return c.json({
        error:
          "Cannot replace item with itself"
      }, 400);

    }


    // =========================
    // 🔍 VERIFY OLD ITEM
    // =========================

    const oldItem =
      await c.env.DB.prepare(`
        SELECT
          id,
          name
        FROM inventory_items
        WHERE id = ?
          AND location_id = ?
          AND is_deleted = 0
      `)
      .bind(
        old_item_id,
        inventoryLocationId
      )
      .first();


    if (!oldItem) {

      return c.json({
        error:
          "Old inventory item not found"
      }, 404);

    }


    // =========================
    // 🔍 VERIFY NEW ITEM
    // =========================

    const newItem =
      await c.env.DB.prepare(`
        SELECT
          id,
          name
        FROM inventory_items
        WHERE id = ?
          AND location_id = ?
          AND is_deleted = 0
      `)
      .bind(
        new_item_id,
        inventoryLocationId
      )
      .first();


    if (!newItem) {

      return c.json({
        error:
          "Replacement inventory item not found"
      }, 404);

    }


    // =========================
    // 🔁 REPLACE IN RECIPES
    // =========================
    //
    // IMPORTANT:
    // Only recipes belonging to this
    // inventory location are changed.
    //
    // This prevents an outlet from
    // modifying recipes belonging to
    // another inventory location.
    // =========================

    const replaceResult =
      await c.env.DB.prepare(`
        UPDATE production_ingredients
        SET
          ingredient_id = ?
        WHERE ingredient_id = ?
          AND ingredient_type = 'raw'
          AND location_id = ?
      `)
      .bind(
        new_item_id,
        old_item_id,
        inventoryLocationId
      )
      .run();


    // =========================
    // 🧾 AUDIT LOG
    // =========================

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
      VALUES
      (?, ?, ?, ?, ?, ?)
    `)
    .bind(
      "REPLACE",
      "inventory_item",
      old_item_id,
      payload.user_id || 0,

      // Inventory location owns the
      // inventory operation.
      inventoryLocationId,

      JSON.stringify({

        replaced_with:
          new_item_id,

        old_item_name:
          oldItem.name,

        new_item_name:
          newItem.name,

        inventory_location_id:
          inventoryLocationId,

        performed_from_location_id:
          payload.location_id,

        recipes_updated:
          replaceResult.meta?.changes || 0

      })
    )
    .run();


    // =========================
    // ✅ SUCCESS
    // =========================

    return c.json({

      success:
        true,

      old_item_id:
        old_item_id,

      new_item_id:
        new_item_id,

      inventory_location_id:
        inventoryLocationId,

      recipes_updated:
        replaceResult.meta?.changes || 0

    });


  }
  catch (err) {

    console.error(
      "❌ Replace inventory item error:",
      err
    );


    return c.json({

      error:
        err.message ||
        "Failed to replace inventory item"

    }, 400);

  }

});


/* ============================================================
   AUTO PRODUCE SUB-RECIPE
============================================================ */

async function autoProduceSubRecipe(
  db,
  recipeId,
  portionsNeeded,
  inventoryLocationId
) {

  try {

    // ============================================================
    // VALIDATE INPUT
    // ============================================================

    const qtyNeeded =
      Number(portionsNeeded);


    if (!recipeId) {

      console.error(
        "❌ AUTO PRODUCE: RECIPE_ID_REQUIRED"
      );

      return {
        success: false,
        error: "RECIPE_ID_REQUIRED"
      };

    }


    if (
      !Number.isFinite(qtyNeeded) ||
      qtyNeeded <= 0
    ) {

      console.error(
        "❌ AUTO PRODUCE: INVALID_PORTION_QUANTITY",
        {
          portionsNeeded
        }
      );

      return {
        success: false,
        error:
          "INVALID_PORTION_QUANTITY"
      };

    }


    if (!inventoryLocationId) {

      console.error(
        "❌ AUTO PRODUCE: INVENTORY_LOCATION_NOT_CONFIGURED"
      );

      return {
        success: false,
        error:
          "INVENTORY_LOCATION_NOT_CONFIGURED"
      };

    }


    // ============================================================
    // GET PRODUCTION RECIPE
    // ============================================================

    const recipe =
      await db.prepare(`
        SELECT *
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

      console.error(
        "❌ AUTO PRODUCE: RECIPE NOT FOUND",
        {
          recipeId,
          inventoryLocationId
        }
      );

      return {
        success: false,
        error:
          "RECIPE_NOT_FOUND"
      };

    }


    // ============================================================
    // PORTION SIZE
    //
    // IMPORTANT:
    //
    // output_quantity is the SIZE of ONE PORTION.
    //
    // Example:
    //
    // Rumali Roti
    // output_quantity = 35
    // output_unit     = g
    //
    // Means:
    //
    // 1 portion = 35g
    //
    // It does NOT mean:
    //
    // 35 portions.
    // ============================================================

    const portionSize =
      Number(
        recipe.output_quantity || 0
      );


    const portionUnit =
      String(
        recipe.output_unit ||
        recipe.unit ||
        "g"
      )
      .trim()
      .toLowerCase();


    if (
      !Number.isFinite(portionSize) ||
      portionSize <= 0
    ) {

      console.error(
        "❌ AUTO PRODUCE: PORTION SIZE NOT CONFIGURED",
        {
          recipeId,

          recipeName:
            recipe.name,

          portionSize,

          portionUnit,

          inventoryLocationId
        }
      );

      return {
        success: false,
        error:
          "RECIPE_PORTION_SIZE_NOT_CONFIGURED"
      };

    }


    // ============================================================
    // IMPORTANT:
    //
    // THERE IS NO RECIPE YIELD CALCULATION HERE.
    //
    // qtyNeeded = NUMBER OF PORTIONS TO PRODUCE.
    //
    // Example:
    //
    // qtyNeeded = 1
    //
    // productionMultiplier = 1
    //
    // qtyNeeded = 3
    //
    // productionMultiplier = 3
    //
    // output_quantity = 35g is ONLY the portion size.
    // ============================================================

    const productionMultiplier =
      qtyNeeded;


    console.log(
      "🏭🏭🏭 AUTO PRODUCE SUB-RECIPE START 🏭🏭🏭",
      {
        recipeId,

        recipeName:
          recipe.name,

        inventoryLocationId,

        portionsNeeded:
          qtyNeeded,

        portionSize,

        portionUnit,

        productionMultiplier
      }
    );


    // ============================================================
    // GET RECIPE INGREDIENTS
    //
    // IMPORTANT:
    //
    // quantity_required is the quantity required
    // FOR ONE PORTION.
    // ============================================================

    const ingredients =
      await db.prepare(`
        SELECT *
        FROM production_ingredients
        WHERE recipe_id = ?
          AND location_id = ?
        ORDER BY id
      `)
      .bind(
        recipeId,
        inventoryLocationId
      )
      .all();


    if (
      !ingredients ||
      !ingredients.results ||
      !ingredients.results.length
    ) {

      console.error(
        "❌ AUTO PRODUCE: NO INGREDIENTS",
        {
          recipeId,
          inventoryLocationId
        }
      );

      return {
        success: false,
        error:
          "NO_INGREDIENTS"
      };

    }


    // ============================================================
    // GET FINISHED INVENTORY ITEM
    //
    // Example:
    //
    // inventory_items:
    //
    // id        = 363
    // name      = Rumali Roti
    // recipe_id = 300
    //
    // stock_quantity = NUMBER OF PORTIONS
    //
    // IMPORTANT:
    //
    // finishedItem.unit may still be "g".
    //
    // THAT IS OK.
    //
    // We do NOT require:
    //
    // unit = portion
    //
    // because 35g is the physical size of one portion.
    // ============================================================

    const finishedItem =
      await db.prepare(`
        SELECT *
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


    if (!finishedItem) {

      console.error(
        "❌ AUTO PRODUCE: FINISHED INVENTORY ITEM NOT FOUND",
        {
          recipeId,
          inventoryLocationId
        }
      );

      return {
        success: false,
        error:
          "FINISHED_RECIPE_INVENTORY_ITEM_NOT_FOUND"
      };

    }


    // ============================================================
    // CURRENT FINISHED PORTION STOCK
    //
    // stock_quantity = NUMBER OF PORTIONS.
    //
    // NOT grams.
    // NOT ml.
    // ============================================================

    const currentFinishedStock =
      Number(
        finishedItem.stock_quantity || 0
      );


    // ============================================================
    // LOG FINISHED ITEM
    // ============================================================

    console.log(
      "🔎 AUTO PRODUCE FINISHED ITEM:",
      {
        recipeId,

        recipeName:
          recipe.name,

        inventoryItemId:
          finishedItem.id,

        inventoryItemName:
          finishedItem.name,

        inventoryUnit:
          finishedItem.unit ||
          finishedItem.stock_unit ||
          null,

        currentPortions:
          currentFinishedStock,

        portionsToProduce:
          qtyNeeded,

        portionSize,

        portionUnit,

        inventoryLocationId
      }
    );


    // ============================================================
    // VALIDATE ALL INGREDIENTS FIRST
    //
    // NOTHING IS DEDUCTED UNTIL ALL INGREDIENTS
    // HAVE BEEN VALIDATED.
    // ============================================================

    const deductions = [];


    for (
      const ing of
      ingredients.results
    ) {

      // ==========================================================
      // INGREDIENT ID
      //
      // IMPORTANT:
      //
      // Use ingredient_id.
      // ==========================================================

      const ingredientId =
        ing.ingredient_id;


      if (!ingredientId) {

        console.error(
          "❌ AUTO PRODUCE: INGREDIENT ID MISSING",
          {
            recipeId,
            ingredient: ing
          }
        );

        return {
          success: false,
          error:
            "INGREDIENT_ID_MISSING"
        };

      }


      // ==========================================================
      // QUANTITY PER PORTION
      //
      // quantity_required is for ONE PORTION.
      //
      // Example:
      //
      // Maida = 18g per portion
      //
      // Need 1 portion:
      //
      // 18 × 1 = 18g
      //
      // Need 2 portions:
      //
      // 18 × 2 = 36g
      // ==========================================================

      const quantityPerPortion =
        Number(
          ing.quantity_required
        );


      if (
        !Number.isFinite(
          quantityPerPortion
        ) ||
        quantityPerPortion < 0
      ) {

        console.error(
          "❌ AUTO PRODUCE: INVALID INGREDIENT QUANTITY",
          {
            recipeId,

            ingredientId,

            ingredientType:
              ing.ingredient_type,

            quantityRequired:
              ing.quantity_required
          }
        );

        return {
          success: false,
          error:
            `INVALID_INGREDIENT_QUANTITY_${ingredientId}`
        };

      }


      // ==========================================================
      // REQUIRED RAW QUANTITY
      //
      // quantityPerPortion × numberOfPortions
      // ==========================================================

      const requiredQty =
        Number(
          (
            quantityPerPortion *
            productionMultiplier
          )
          .toFixed(6)
        );


      // ==========================================================
      // ZERO QUANTITY
      // ==========================================================

      if (
        requiredQty <= 0
      ) {

        continue;

      }


      // ==========================================================
      // GET RAW INGREDIENT INVENTORY
      // ==========================================================

      const stockItem =
        await db.prepare(`
          SELECT *
          FROM inventory_items
          WHERE id = ?
            AND location_id = ?
            AND is_deleted = 0
          LIMIT 1
        `)
        .bind(
          ingredientId,
          inventoryLocationId
        )
        .first();


      if (!stockItem) {

        console.error(
          "❌ AUTO PRODUCE: INGREDIENT INVENTORY NOT FOUND",
          {
            recipeId,

            ingredientId,

            inventoryLocationId
          }
        );

        return {
          success: false,
          error:
            `MISSING_INGREDIENT_${ingredientId}`
        };

      }


      // ==========================================================
      // CURRENT RAW STOCK
      // ==========================================================

      const currentStock =
        Number(
          stockItem.stock_quantity || 0
        );


      // ==========================================================
      // CHECK RAW STOCK
      // ==========================================================

      if (
        currentStock <
        requiredQty
      ) {

        console.error(
          "❌ AUTO PRODUCE: INSUFFICIENT RAW STOCK",
          {
            recipeId,

            ingredientId,

            ingredientName:
              stockItem.name,

            requiredQty,

            currentStock,

            shortage:
              Number(
                (
                  requiredQty -
                  currentStock
                )
                .toFixed(6)
              ),

            portionsNeeded:
              qtyNeeded,

            portionSize,

            portionUnit,

            inventoryLocationId
          }
        );

        return {
          success: false,

          error:
            `INSUFFICIENT_${stockItem.name}`,

          item_id:
            ingredientId,

          item_name:
            stockItem.name,

          required_quantity:
            Number(
              requiredQty.toFixed(6)
            ),

          available_quantity:
            Number(
              currentStock.toFixed(6)
            )
        };

      }


      // ==========================================================
      // NEW RAW STOCK
      // ==========================================================

      const newStock =
        Number(
          (
            currentStock -
            requiredQty
          )
          .toFixed(6)
        );


      // ==========================================================
      // SAVE DEDUCTION
      // ==========================================================

      deductions.push({

        item_id:
          ingredientId,

        name:
          stockItem.name,

        ingredient_type:
          ing.ingredient_type,

        required_quantity:
          Number(
            requiredQty.toFixed(6)
          ),

        current_stock:
          Number(
            currentStock.toFixed(6)
          ),

        new_stock:
          newStock,

        unit_cost:
          Number(
            stockItem.avg_cost_per_unit || 0
          )

      });

    }


    // ============================================================
    // EVERYTHING VALIDATED
    //
    // NOW DEDUCT RAW INGREDIENTS
    // ============================================================

    for (
      const deduction of
      deductions
    ) {

      // ==========================================================
      // UPDATE RAW STOCK
      // ==========================================================

      const updateResult =
        await db.prepare(`
          UPDATE inventory_items
          SET
            stock_quantity = ?
          WHERE id = ?
            AND location_id = ?
            AND is_deleted = 0
        `)
        .bind(
          deduction.new_stock,

          deduction.item_id,

          inventoryLocationId
        )
        .run();


      if (
        !updateResult.meta ||
        updateResult.meta.changes !== 1
      ) {

        console.error(
          "❌ AUTO PRODUCE: RAW STOCK UPDATE FAILED",
          {
            recipeId,

            ingredientId:
              deduction.item_id,

            ingredientName:
              deduction.name,

            requiredQty:
              deduction.required_quantity,

            inventoryLocationId
          }
        );

        return {
          success: false,
          error:
            `FAILED_TO_DEDUCT_${deduction.item_id}`
        };

      }


      // ==========================================================
      // RAW PRODUCTION MOVEMENT
      //
      // OUT = raw material consumed
      // ==========================================================

      await db.prepare(`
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

        deduction.item_id,

        Number(
          deduction.required_quantity
        ),

        Number(
          deduction.unit_cost.toFixed(6)
        ),

        recipeId
      )
      .run();


      // ==========================================================
      // LOG RAW DEDUCTION
      // ==========================================================

      console.log(
        "✅ AUTO PRODUCTION RAW DEDUCTED:",
        {
          recipeId,

          ingredientId:
            deduction.item_id,

          ingredientName:
            deduction.name,

          quantity:
            deduction.required_quantity,

          stockBefore:
            deduction.current_stock,

          stockAfter:
            deduction.new_stock,

          portionsProduced:
            qtyNeeded,

          portionSize,

          portionUnit,

          inventoryLocationId
        }
      );

    }


    // ============================================================
    // ADD PRODUCED PORTIONS
    //
    // CRITICAL:
    //
    // qtyNeeded = NUMBER OF PORTIONS.
    //
    // If:
    //
    // current = 0 portions
    // need    = 1 portion
    //
    // ADD:
    //
    // +1
    //
    // NOT:
    //
    // +35
    //
    // 35 is the physical size of the portion.
    // ============================================================

    const newFinishedStock =
      Number(
        (
          currentFinishedStock +
          qtyNeeded
        )
        .toFixed(4)
      );


    console.log(
      "🏭 ADDING FINISHED PORTIONS:",
      {
        recipeId,

        recipeName:
          recipe.name,

        inventoryItemId:
          finishedItem.id,

        inventoryItemName:
          finishedItem.name,

        currentFinishedStock,

        portionsProduced:
          qtyNeeded,

        newFinishedStock,

        portionSize,

        portionUnit,

        inventoryLocationId
      }
    );


    // ============================================================
    // UPDATE FINISHED INVENTORY
    // ============================================================

    const productionUpdate =
      await db.prepare(`
        UPDATE inventory_items
        SET
          stock_quantity = ?
        WHERE id = ?
          AND recipe_id = ?
          AND location_id = ?
          AND is_deleted = 0
      `)
      .bind(
        newFinishedStock,

        finishedItem.id,

        recipeId,

        inventoryLocationId
      )
      .run();


    if (
      !productionUpdate.meta ||
      productionUpdate.meta.changes !== 1
    ) {

      console.error(
        "❌ AUTO PRODUCE: FAILED TO ADD FINISHED PORTIONS",
        {
          recipeId,

          finishedItemId:
            finishedItem.id,

          portionsProduced:
            qtyNeeded,

          stockBefore:
            currentFinishedStock,

          expectedStock:
            newFinishedStock,

          inventoryLocationId
        }
      );

      return {
        success: false,
        error:
          "FAILED_TO_ADD_PRODUCED_PORTIONS"
      };

    }


    // ============================================================
    // PRODUCTION IN MOVEMENT
    //
    // IMPORTANT:
    //
    // quantity = PORTIONS
    //
    // If we produce 1 portion:
    //
    // movement quantity = 1
    //
    // NOT 35.
    // ============================================================

    const finishedCostPerPortion =
      Number(
        recipe.calculated_cost_per_unit ||
        finishedItem.avg_cost_per_unit ||
        0
      );


    await db.prepare(`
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

      finishedItem.id,

      Number(
        qtyNeeded.toFixed(4)
      ),

      Number(
        finishedCostPerPortion.toFixed(6)
      ),

      recipeId
    )
    .run();


    // ============================================================
    // VERIFY FINISHED STOCK
    // ============================================================

    const verifyFinished =
      await db.prepare(`
        SELECT
          id,
          name,
          recipe_id,
          stock_quantity,
          unit
        FROM inventory_items
        WHERE id = ?
          AND recipe_id = ?
          AND location_id = ?
          AND is_deleted = 0
        LIMIT 1
      `)
      .bind(
        finishedItem.id,

        recipeId,

        inventoryLocationId
      )
      .first();


    if (!verifyFinished) {

      console.error(
        "❌ AUTO PRODUCE: FINISHED ITEM VERIFICATION FAILED",
        {
          recipeId,

          finishedItemId:
            finishedItem.id,

          inventoryLocationId
        }
      );

      return {
        success: false,
        error:
          "AUTO_PRODUCTION_FINISHED_ITEM_VERIFICATION_FAILED"
      };

    }


    const verifiedStock =
      Number(
        verifyFinished.stock_quantity || 0
      );


    // ============================================================
    // VERIFY EXACT EXPECTED STOCK
    //
    // Example:
    //
    // before = 0
    // produced = 1
    //
    // expected = 1
    //
    // ============================================================

    if (
      verifiedStock <
      newFinishedStock
    ) {

      console.error(
        "❌ AUTO PRODUCTION STOCK VERIFICATION FAILED",
        {
          recipeId,

          recipeName:
            recipe.name,

          finishedInventoryItemId:
            finishedItem.id,

          stockBefore:
            currentFinishedStock,

          portionsProduced:
            qtyNeeded,

          expectedStock:
            newFinishedStock,

          actualStock:
            verifiedStock,

          portionSize,

          portionUnit,

          inventoryLocationId
        }
      );

      return {
        success: false,
        error:
          "AUTO_PRODUCTION_STOCK_VERIFICATION_FAILED"
      };

    }


    // ============================================================
    // SUCCESS LOG
    // ============================================================

    console.log(
      "🎉🎉🎉 AUTO SUB-RECIPE PRODUCTION COMPLETE 🎉🎉🎉",
      {
        recipeId,

        recipeName:
          recipe.name,

        inventoryLocationId,

        portionsProduced:
          qtyNeeded,

        portionSize,

        portionUnit,

        inventoryItemId:
          finishedItem.id,

        inventoryItemName:
          finishedItem.name,

        stockBefore:
          currentFinishedStock,

        stockAfter:
          verifiedStock,

        rawIngredientsConsumed:
          deductions,

        productionMovement:
          "IN",

        productionMovementQuantity:
          qtyNeeded
      }
    );


    // ============================================================
    // RETURN SUCCESS
    // ============================================================

    return {

      success: true,

      recipe_id:
        recipeId,

      recipe_name:
        recipe.name,

      inventory_location_id:
        inventoryLocationId,

      portions_produced:
        qtyNeeded,

      portion_size:
        portionSize,

      portion_unit:
        portionUnit,

      finished_inventory_item_id:
        finishedItem.id,

      finished_stock_before:
        currentFinishedStock,

      finished_stock_after:
        verifiedStock,

      production_multiplier:
        productionMultiplier,

      ingredients_consumed:
        deductions

    };


  } catch (err) {

    console.error(
      "❌❌❌ autoProduceSubRecipe ERROR ❌❌❌",
      {
        recipeId,

        portionsNeeded,

        inventoryLocationId,

        error:
          err?.message ||
          err,

        stack:
          err?.stack ||
          null
      }
    );


    return {

      success: false,

      error:
        err?.message ||
        "AUTO_PRODUCTION_FAILED"

    };

  }

}

/* ============================================================
   INVENTORY MOVEMENTS LIST
   SHARED / SEPARATE INVENTORY AWARE
============================================================ */

app.get("/inventory/movements", async (c) => {

  // =========================
  // 🔐 AUTHENTICATE
  // =========================

  const payload =
    await authenticate(c);

  if (!payload) {

    return c.json({
      error: "Unauthorized"
    }, 401);

  }


  // =========================
  // 📦 RESOLVE INVENTORY LOCATION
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
  // LIMIT
  // =========================

  const limit =
    Number(
      c.req.query("limit") || 200
    );


  try {

    // =========================
    // 📋 GET MOVEMENTS
    // =========================

    const movements =
      await c.env.DB.prepare(`
        SELECT

          im.id,

          ii.name AS item_name,

          im.movement_type,

          im.quantity,

          im.cost_per_unit,

          (
            im.quantity *
            im.cost_per_unit
          ) AS total_cost,

          im.reference_type,

          im.reference_id,

          im.created_at

        FROM inventory_movements im

        JOIN inventory_items ii
          ON im.item_id = ii.id

        WHERE im.location_id = ?

        ORDER BY
          im.created_at DESC

        LIMIT ?
      `)
      .bind(
        inventoryLocationId,
        limit
      )
      .all();


    // =========================
    // ✅ RESPONSE
    // =========================

    return c.json({

      movements:
        movements.results || [],

      inventory_location_id:
        inventoryLocationId

    });


  }
  catch (err) {

    console.error(
      "❌ Inventory movements error:",
      err
    );


    return c.json({

      error:
        err.message ||
        "Failed to load inventory movements"

    }, 400);

  }

});

/* ============================================================
   RECURSIVE COST ENGINE
   SHARED / SEPARATE INVENTORY AWARE
============================================================ */

async function calculateRecipeCost(
  c,
  recipeId,
  inventoryLocationId,
  multiplier = 1,
  visited = new Set()
) {

  // =========================
  // 🔐 VALIDATE INVENTORY
  // =========================

  if (!inventoryLocationId) {

    throw new Error(
      "Inventory location not configured"
    );

  }


  // =========================
  // 🔄 CIRCULAR RECIPE CHECK
  // =========================

  if (visited.has(recipeId)) {

    throw new Error(
      "Circular recipe detected"
    );

  }


  visited.add(recipeId);


  try {

    // =========================
    // 📋 GET RECIPE INGREDIENTS
    // =========================

    const ingredients =
      await c.env.DB.prepare(`
        SELECT *
        FROM production_ingredients
        WHERE recipe_id = ?
          AND location_id = ?
      `)
      .bind(
        recipeId,
        inventoryLocationId
      )
      .all();


    let totalCost = 0;


    // =========================
    // 🔁 PROCESS INGREDIENTS
    // =========================

    for (
      const ing of
      ingredients.results || []
    ) {

      const requiredQty =
        Number(
          ing.quantity_required || 0
        ) *
        Number(multiplier || 1);


      // ==========================================
      // 🥕 RAW INGREDIENT
      // ==========================================

      if (
        ing.ingredient_type === "raw"
      ) {

        const raw =
          await c.env.DB.prepare(`
            SELECT
              avg_cost_per_unit
            FROM inventory_items
            WHERE id = ?
              AND location_id = ?
              AND is_deleted = 0
          `)
          .bind(
            ing.ingredient_id,
            inventoryLocationId
          )
          .first();


        totalCost +=
          requiredQty *
          Number(
            raw?.avg_cost_per_unit || 0
          );

      }


      // ==========================================
      // 🍳 SUB-RECIPE
      // ==========================================

      else {

        const subCost =
          await calculateRecipeCost(
            c,
            ing.ingredient_id,
            inventoryLocationId,
            requiredQty,
            visited
          );


        totalCost +=
          subCost;

      }

    }


    return totalCost;


  }
  finally {

    // ==========================================
    // 🔓 ALLOW SAME RECIPE IN ANOTHER BRANCH
    // ==========================================

    visited.delete(recipeId);

  }

}


/* ============================================================
   PROCESS RECIPE
============================================================ */

async function processRecipe(
  c,
  recipeId,
  inventoryLocationId,
  multiplier = 1,
  referenceType = "SALE",
  referenceId = null,
  visited = new Set(),
  inventoryCache = {},
  recipeCache = {}
) {

  console.log(
    "➡ processRecipe START:",
    {
      recipeId,
      multiplier,
      referenceType,
      referenceId,
      inventoryLocationId
    }
  );


  // ==========================================================
  // VALIDATE LOCATION
  // ==========================================================

  if (!inventoryLocationId) {

    console.error(
      "❌ INVENTORY LOCATION NOT CONFIGURED:",
      {
        recipeId
      }
    );

    return false;
  }


  // ==========================================================
  // VALIDATE MULTIPLIER
  // ==========================================================

  const recipeMultiplier =
    Number(multiplier);


  if (
    !Number.isFinite(recipeMultiplier) ||
    recipeMultiplier <= 0
  ) {

    console.error(
      "❌ INVALID RECIPE MULTIPLIER:",
      {
        recipeId,
        multiplier,
        referenceType,
        referenceId
      }
    );

    return false;
  }


  // ==========================================================
  // CIRCULAR RECIPE PROTECTION
  // ==========================================================

  if (
    visited.has(recipeId)
  ) {

    console.error(
      "❌ CIRCULAR RECIPE DETECTED:",
      {
        recipeId,
        referenceType,
        referenceId
      }
    );

    return false;
  }


  visited.add(recipeId);


  try {

    // ========================================================
    // GET RECIPE INGREDIENTS
    // ========================================================

    const ingredients =
      await c.env.DB.prepare(`
        SELECT *
        FROM production_ingredients
        WHERE recipe_id = ?
          AND location_id = ?
        ORDER BY id
      `)
      .bind(
        recipeId,
        inventoryLocationId
      )
      .all();


    if (
      !ingredients ||
      !ingredients.results ||
      !ingredients.results.length
    ) {

      console.error(
        "❌ NO PRODUCTION INGREDIENTS:",
        {
          recipeId,
          inventoryLocationId
        }
      );

      visited.delete(recipeId);

      return false;
    }


    // ========================================================
    // GET RECIPE
    // ========================================================

    let recipe =
      recipeCache[
        `recipe:${recipeId}`
      ];


    if (!recipe) {

      recipe =
        await c.env.DB.prepare(`
          SELECT *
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


      recipeCache[
        `recipe:${recipeId}`
      ] = recipe;
    }


    if (!recipe) {

      console.error(
        "❌ PRODUCTION RECIPE NOT FOUND:",
        {
          recipeId,
          inventoryLocationId
        }
      );

      visited.delete(recipeId);

      return false;
    }


    // ========================================================
    // PROCESS EACH INGREDIENT
    // ========================================================

    for (
      const ing of ingredients.results
    ) {

      // ======================================================
      // INGREDIENT ID
      // ======================================================

      const ingredientId =
        ing.ingredient_id;


      if (!ingredientId) {

        console.error(
          "❌ INGREDIENT ID MISSING:",
          {
            recipeId,
            ingredient: ing
          }
        );

        visited.delete(recipeId);

        return false;
      }


      // ======================================================
      // QUANTITY REQUIRED
      //
      // quantity_required is for ONE PORTION.
      //
      // multiplier = number of portions.
      //
      // Example:
      //
      // Maida = 18g
      // multiplier = 1
      // required = 18g
      //
      // multiplier = 2
      // required = 36g
      // ======================================================

      const quantityPerPortion =
        Number(
          ing.quantity_required || 0
        );


      if (
        !Number.isFinite(
          quantityPerPortion
        ) ||
        quantityPerPortion < 0
      ) {

        console.error(
          "❌ INVALID INGREDIENT QUANTITY:",
          {
            recipeId,
            ingredientId,
            quantityRequired:
              ing.quantity_required
          }
        );

        visited.delete(recipeId);

        return false;
      }


      const requiredQty =
        Number(
          (
            quantityPerPortion *
            recipeMultiplier
          )
          .toFixed(6)
        );


      if (
        requiredQty <= 0
      ) {

        continue;
      }


      // ======================================================
      // ======================================================
      // RAW INGREDIENT
      // ======================================================
      // ======================================================

      if (
        ing.ingredient_type === "raw"
      ) {

        // ====================================================
        // GET RAW INVENTORY ITEM
        // ====================================================

        let stockItem =
          inventoryCache[
            `item:${ingredientId}`
          ];


        if (!stockItem) {

          stockItem =
            await c.env.DB.prepare(`
              SELECT
                id,
                name,
                stock_quantity,
                avg_cost_per_unit
              FROM inventory_items
              WHERE id = ?
                AND location_id = ?
                AND is_deleted = 0
              LIMIT 1
            `)
            .bind(
              ingredientId,
              inventoryLocationId
            )
            .first();


          inventoryCache[
            `item:${ingredientId}`
          ] = stockItem;
        }


        if (!stockItem) {

          console.error(
            "❌ RAW INGREDIENT NOT FOUND:",
            {
              recipeId,
              ingredientId,
              inventoryLocationId
            }
          );

          visited.delete(recipeId);

          return false;
        }


        // ====================================================
        // CURRENT STOCK
        // ====================================================

        const stockBefore =
          Number(
            stockItem.stock_quantity || 0
          );


        const unitCost =
          Number(
            stockItem.avg_cost_per_unit || 0
          );


        // ====================================================
        // CHECK STOCK
        // ====================================================

        if (
          stockBefore <
          requiredQty
        ) {

          console.error(
            "❌ INSUFFICIENT RAW STOCK:",
            {
              recipeId,

              ingredientId,

              ingredientName:
                stockItem.name,

              requiredQty,

              stockBefore,

              shortage:
                Number(
                  (
                    requiredQty -
                    stockBefore
                  )
                  .toFixed(6)
                ),

              referenceType,

              referenceId,

              inventoryLocationId
            }
          );

          visited.delete(recipeId);

          return false;
        }


        // ====================================================
        // NEW STOCK
        // ====================================================

        const stockAfter =
          Number(
            (
              stockBefore -
              requiredQty
            )
            .toFixed(6)
          );


        // ====================================================
        // DEDUCT RAW STOCK
        // ====================================================

        const updateResult =
          await c.env.DB.prepare(`
            UPDATE inventory_items
            SET stock_quantity = ?
            WHERE id = ?
              AND location_id = ?
              AND is_deleted = 0
          `)
          .bind(
            stockAfter,
            ingredientId,
            inventoryLocationId
          )
          .run();


        if (
          !updateResult.meta ||
          updateResult.meta.changes !== 1
        ) {

          console.error(
            "❌ RAW STOCK UPDATE FAILED:",
            {
              recipeId,
              ingredientId,
              requiredQty,
              inventoryLocationId
            }
          );

          visited.delete(recipeId);

          return false;
        }


        // ====================================================
        // RAW INVENTORY MOVEMENT
        // ====================================================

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
          inventoryLocationId,

          ingredientId,

          Number(
            requiredQty.toFixed(6)
          ),

          Number(
            unitCost.toFixed(6)
          ),

          referenceType,

          referenceId
        )
        .run();


        console.log(
          "✅ RAW deducted:",
          {
            recipeId,

            ingredientId,

            ingredientName:
              stockItem.name,

            requiredQty,

            stockBefore,

            stockAfter,

            unitCost,

            referenceType,

            referenceId,

            inventoryLocationId
          }
        );


        // ====================================================
        // UPDATE CACHE
        // ====================================================

        inventoryCache[
          `item:${ingredientId}`
        ] = {
          ...stockItem,
          stock_quantity:
            stockAfter
        };

      }


      // ======================================================
      // ======================================================
      // SUB-RECIPE
      // ======================================================
      // ======================================================

      else if (
        ing.ingredient_type === "recipe"
      ) {

        console.log(
          "🍳 SUB-RECIPE DETECTED:",
          {
            parentRecipeId:
              recipeId,

            ingredientId,

            requiredQty,

            multiplier:
              recipeMultiplier,

            referenceType,

            referenceId,

            inventoryLocationId
          }
        );


        // ====================================================
        // RESOLVE INVENTORY ITEM → PRODUCTION RECIPE
        // ====================================================

        let subRecipe =
          recipeCache[
            `inventoryRecipe:${ingredientId}`
          ];


        if (!subRecipe) {

          subRecipe =
            await c.env.DB.prepare(`
              SELECT
                ii.id AS inventory_item_id,
                ii.name AS inventory_item_name,
                ii.stock_quantity,
                ii.avg_cost_per_unit,

                ii.recipe_id,

                pr.id AS sub_recipe_id,
                pr.name AS sub_recipe_name,
                pr.output_quantity,
                pr.output_unit,
                pr.calculated_cost_per_unit

              FROM inventory_items ii

              LEFT JOIN production_recipes pr
                ON pr.id = ii.recipe_id
               AND pr.location_id = ii.location_id

              WHERE ii.id = ?
                AND ii.location_id = ?
                AND ii.is_deleted = 0

              LIMIT 1
            `)
            .bind(
              ingredientId,
              inventoryLocationId
            )
            .first();


          recipeCache[
            `inventoryRecipe:${ingredientId}`
          ] = subRecipe;
        }


        // ====================================================
        // VALIDATE SUB-RECIPE
        // ====================================================

        if (
          !subRecipe ||
          !subRecipe.sub_recipe_id
        ) {

          console.error(
            "❌❌❌ SUB-RECIPE CONFIGURATION ERROR ❌❌❌",
            {
              parentRecipeId:
                recipeId,

              ingredientId,

              inventoryLocationId,

              inventoryItemFound:
                !!subRecipe,

              inventoryItemId:
                subRecipe?.inventory_item_id ||
                null,

              inventoryItemName:
                subRecipe?.inventory_item_name ||
                null,

              subRecipeId:
                subRecipe?.sub_recipe_id ||
                null,

              subRecipeName:
                subRecipe?.sub_recipe_name ||
                null
            }
          );

          visited.delete(recipeId);

          return false;
        }


        // ====================================================
        // SUB-RECIPE INFORMATION
        //
        // output_quantity = PORTION SIZE
        //
        // Example:
        //
        // Rumali Roti
        // output_quantity = 35
        // output_unit = g
        //
        // means:
        //
        // 1 portion = 35g
        //
        // It does NOT mean 35 portions.
        // ====================================================

        const portionSize =
          Number(
            subRecipe.output_quantity || 0
          );


        const portionUnit =
          String(
            subRecipe.output_unit ||
            "g"
          )
          .trim()
          .toLowerCase();


        console.log(
          "🔎 SUB-RECIPE RESOLVED:",
          {
            parentRecipeId:
              recipeId,

            inventoryItemId:
              subRecipe.inventory_item_id,

            inventoryItemName:
              subRecipe.inventory_item_name,

            subRecipeId:
              subRecipe.sub_recipe_id,

            subRecipeName:
              subRecipe.sub_recipe_name,

            portionSize,

            portionUnit,

            currentStock:
              Number(
                subRecipe.stock_quantity || 0
              ),

            requiredPortions:
              requiredQty,

            inventoryLocationId
          }
        );


        // ====================================================
        // VALIDATE PORTION SIZE
        // ====================================================

        if (
          !Number.isFinite(portionSize) ||
          portionSize <= 0
        ) {

          console.error(
            "❌ SUB-RECIPE PORTION SIZE NOT CONFIGURED:",
            {
              subRecipeId:
                subRecipe.sub_recipe_id,

              subRecipeName:
                subRecipe.sub_recipe_name,

              portionSize,

              portionUnit,

              inventoryLocationId
            }
          );

          visited.delete(recipeId);

          return false;
        }


        // ====================================================
        // CURRENT SUB-RECIPE STOCK
        //
        // stock_quantity = NUMBER OF PORTIONS
        // ====================================================

        let currentPortions =
          Number(
            subRecipe.stock_quantity || 0
          );


        // ====================================================
        // REQUIRED PORTIONS
        // ====================================================

        const requiredPortions =
          Number(
            requiredQty.toFixed(4)
          );


        // ====================================================
        // STOCK CHECK
        // ====================================================

        console.log(
          "📦 SUB-RECIPE STOCK CHECK:",
          {
            subRecipeId:
              subRecipe.sub_recipe_id,

            subRecipeName:
              subRecipe.sub_recipe_name,

            currentPortions,

            requiredPortions,

            shortage:
              Math.max(
                requiredPortions -
                currentPortions,
                0
              ),

            portionSize,

            portionUnit,

            inventoryLocationId
          }
        );


        // ====================================================
        // AUTO-PRODUCE ONLY THE SHORTAGE
        //
        // IMPORTANT:
        //
        // We call the separate
        // autoProduceSubRecipe().
        //
        // We DO NOT call processRecipe(PRODUCTION).
        //
        // This prevents raw ingredients from being deducted
        // twice.
        // ====================================================

        if (
          currentPortions <
          requiredPortions
        ) {

          const shortage =
            Number(
              (
                requiredPortions -
                currentPortions
              )
              .toFixed(4)
            );


          console.log(
            "🚨🚨🚨 AUTO SUB-RECIPE PRODUCTION TRIGGERED 🚨🚨🚨",
            {
              parentRecipeId:
                recipeId,

              subRecipeId:
                subRecipe.sub_recipe_id,

              subRecipeName:
                subRecipe.sub_recipe_name,

              inventoryItemId:
                subRecipe.inventory_item_id,

              inventoryLocationId,

              currentPortions,

              requiredPortions,

              shortage,

              portionSize,

              portionUnit,

              portionsToProduce:
                shortage,

              referenceId
            }
          );


          // ==================================================
          // CALL SEPARATE AUTO-PRODUCTION FUNCTION
          //
          // shortage is NUMBER OF PORTIONS.
          //
          // If:
          //
          // stock = 0
          // need = 1
          //
          // autoProduceSubRecipe(..., 1, ...)
          //
          // It creates +1 portion.
          // ==================================================

          const productionResult =
            await autoProduceSubRecipe(
              c.env.DB,

              subRecipe.sub_recipe_id,

              shortage,

              inventoryLocationId
            );


          // ==================================================
          // AUTO PRODUCTION FAILED
          // ==================================================

          if (
            !productionResult ||
            !productionResult.success
          ) {

            console.error(
              "❌❌❌ AUTO SUB-RECIPE PRODUCTION FAILED ❌❌❌",
              {
                parentRecipeId:
                  recipeId,

                subRecipeId:
                  subRecipe.sub_recipe_id,

                subRecipeName:
                  subRecipe.sub_recipe_name,

                requiredPortions,

                shortage,

                productionResult,

                inventoryLocationId,

                referenceId
              }
            );

            visited.delete(recipeId);

            return false;
          }


          // ==================================================
          // GET FRESH STOCK AFTER AUTO PRODUCTION
          // ==================================================

          const refreshedSubRecipe =
            await c.env.DB.prepare(`
              SELECT
                id,
                name,
                stock_quantity,
                avg_cost_per_unit
              FROM inventory_items
              WHERE id = ?
                AND location_id = ?
                AND is_deleted = 0
              LIMIT 1
            `)
            .bind(
              subRecipe.inventory_item_id,

              inventoryLocationId
            )
            .first();


          if (
            !refreshedSubRecipe
          ) {

            console.error(
              "❌ SUB-RECIPE INVENTORY ITEM DISAPPEARED AFTER PRODUCTION:",
              {
                subRecipeId:
                  subRecipe.sub_recipe_id,

                inventoryItemId:
                  subRecipe.inventory_item_id,

                inventoryLocationId
              }
            );

            visited.delete(recipeId);

            return false;
          }


          currentPortions =
            Number(
              refreshedSubRecipe.stock_quantity ||
              0
            );


          // ==================================================
          // VERIFY PRODUCTION
          // ==================================================

          if (
            currentPortions <
            requiredPortions
          ) {

            console.error(
              "❌ AUTO PRODUCTION DID NOT CREATE ENOUGH PORTIONS:",
              {
                parentRecipeId:
                  recipeId,

                subRecipeId:
                  subRecipe.sub_recipe_id,

                subRecipeName:
                  subRecipe.sub_recipe_name,

                requiredPortions,

                stockAfterProduction:
                  currentPortions,

                portionsProduced:
                  shortage,

                inventoryLocationId,

                referenceId
              }
            );

            visited.delete(recipeId);

            return false;
          }


          console.log(
            "🎉 AUTO SUB-RECIPE PRODUCTION COMPLETE:",
            {
              parentRecipeId:
                recipeId,

              subRecipeId:
                subRecipe.sub_recipe_id,

              subRecipeName:
                subRecipe.sub_recipe_name,

              portionsProduced:
                shortage,

              portionSize,

              portionUnit,

              stockAfterProduction:
                currentPortions,

              requiredPortions,

              inventoryLocationId,

              referenceId
            }
          );

        }


        // ====================================================
        // NO AUTO PRODUCTION NEEDED
        // ====================================================

        else {

          console.log(
            "✅ SUB-RECIPE STOCK SUFFICIENT — NO AUTO PRODUCTION:",
            {
              subRecipeId:
                subRecipe.sub_recipe_id,

              subRecipeName:
                subRecipe.sub_recipe_name,

              currentPortions,

              requiredPortions,

              remainingAfterSale:
                Number(
                  (
                    currentPortions -
                    requiredPortions
                  )
                  .toFixed(4)
                ),

              inventoryLocationId,

              referenceId
            }
          );

        }


        // ====================================================
        // FINAL STOCK CHECK
        // ====================================================

        if (
          currentPortions <
          requiredPortions
        ) {

          console.error(
            "❌ SUB-RECIPE STOCK STILL INSUFFICIENT:",
            {
              subRecipeId:
                subRecipe.sub_recipe_id,

              subRecipeName:
                subRecipe.sub_recipe_name,

              currentPortions,

              requiredPortions,

              inventoryLocationId
            }
          );

          visited.delete(recipeId);

          return false;
        }


        // ====================================================
        // SUB-RECIPE COST
        // ====================================================

        const subRecipeCost =
          Number(
            refreshedSubRecipe?.avg_cost_per_unit ||
            subRecipe.avg_cost_per_unit ||
            subRecipe.calculated_cost_per_unit ||
            0
          );


        // ====================================================
        // CONSUME SUB-RECIPE PORTIONS
        //
        // Example:
        //
        // stock = 1 portion
        // sale needs = 1 portion
        //
        // 1 - 1 = 0
        //
        // ====================================================

        const stockBeforeSale =
          currentPortions;


        const stockAfterSale =
          Number(
            (
              stockBeforeSale -
              requiredPortions
            )
            .toFixed(4)
          );


        const subRecipeUpdate =
          await c.env.DB.prepare(`
            UPDATE inventory_items
            SET
              stock_quantity = ?
            WHERE id = ?
              AND location_id = ?
              AND is_deleted = 0
              AND stock_quantity >= ?
          `)
          .bind(
            stockAfterSale,

            subRecipe.inventory_item_id,

            inventoryLocationId,

            requiredPortions
          )
          .run();


        if (
          !subRecipeUpdate.meta ||
          subRecipeUpdate.meta.changes !== 1
        ) {

          console.error(
            "❌ SUB-RECIPE PORTION DEDUCTION FAILED:",
            {
              subRecipeId:
                subRecipe.sub_recipe_id,

              subRecipeName:
                subRecipe.sub_recipe_name,

              inventoryItemId:
                subRecipe.inventory_item_id,

              requiredPortions,

              stockBeforeSale,

              inventoryLocationId,

              referenceId
            }
          );

          visited.delete(recipeId);

          return false;
        }


        // ====================================================
        // RECORD SALE CONSUMPTION
        // ====================================================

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
          inventoryLocationId,

          subRecipe.inventory_item_id,

          Number(
            requiredPortions.toFixed(4)
          ),

          Number(
            subRecipeCost.toFixed(6)
          ),

          referenceType,

          referenceId
        )
        .run();


        // ====================================================
        // UPDATE CACHE
        // ====================================================

        recipeCache[
          `inventoryRecipe:${ingredientId}`
        ] = {
          ...subRecipe,

          stock_quantity:
            stockAfterSale,

          avg_cost_per_unit:
            subRecipeCost
        };


        inventoryCache[
          `item:${ingredientId}`
        ] = {
          ...subRecipe,

          stock_quantity:
            stockAfterSale,

          avg_cost_per_unit:
            subRecipeCost
        };


        // ====================================================
        // LOG CONSUMPTION
        // ====================================================

        console.log(
          "🔻 SUB-RECIPE CONSUMED:",
          {
            parentRecipeId:
              recipeId,

            subRecipeId:
              subRecipe.sub_recipe_id,

            subRecipeName:
              subRecipe.sub_recipe_name,

            inventoryItemId:
              subRecipe.inventory_item_id,

            consumedPortions:
              requiredPortions,

            portionSize,

            portionUnit,

            stockBeforeSale,

            stockAfterSale,

            costPerPortion:
              subRecipeCost,

            referenceType,

            referenceId,

            inventoryLocationId
          }
        );

      }


      // ======================================================
      // UNKNOWN INGREDIENT TYPE
      // ======================================================

      else {

        console.error(
          "❌ UNKNOWN INGREDIENT TYPE:",
          {
            recipeId,

            ingredientId,

            ingredientType:
              ing.ingredient_type,

            requiredQty,

            inventoryLocationId
          }
        );

        visited.delete(recipeId);

        return false;
      }

    }


    // ========================================================
    // SUCCESS
    // ========================================================

    visited.delete(recipeId);


    console.log(
      "⬅ processRecipe END:",
      {
        recipeId,

        multiplier:
          recipeMultiplier,

        referenceType,

        referenceId,

        inventoryLocationId
      }
    );


    return true;


  } catch (err) {

    console.error(
      "🔥 processRecipe ERROR:",
      {
        recipeId,

        multiplier,

        referenceType,

        referenceId,

        inventoryLocationId,

        error:
          err?.message ||
          err,

        stack:
          err?.stack ||
          null
      }
    );


    visited.delete(recipeId);

    return false;
  }

}

/* ============================================================
   SHARED / SEPARATE INVENTORY AWARE
============================================================ */

app.post("/inventory/produce", async (c) => {

  // =========================
  // 🔐 AUTHENTICATE
  // =========================

  const payload =
    await authenticate(c);

  if (!payload) {

    return c.json({
      error: "Unauthorized"
    }, 401);

  }


  // =========================
  // 📦 RESOLVE INVENTORY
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


  try {

    // =========================
    // INPUT
    // =========================

    const {
      recipe_id,
      quantity
    } = await c.req.json();


    const produceQuantity =
      Number(quantity);


    if (
      !recipe_id ||
      !isFinite(produceQuantity) ||
      produceQuantity <= 0
    ) {

      return c.json({
        error:
          "Invalid input"
      }, 400);

    }


    // =========================
    // GET RECIPE
    // =========================

    const recipe =
      await c.env.DB.prepare(`
        SELECT
          id,
          output_quantity,
          inventory_item_id,
          recipe_type
        FROM production_recipes
        WHERE id = ?
          AND location_id = ?
      `)
      .bind(
        recipe_id,
        inventoryLocationId
      )
      .first();


    if (!recipe) {

      throw new Error(
        "Recipe not found"
      );

    }


    // =========================
    // FINAL RECIPE CHECK
    // =========================

    if (
      recipe.recipe_type === "final"
    ) {

      return c.json({

        error:
          "Final recipes cannot be batch produced"

      }, 400);

    }


    // =========================
    // OUTPUT QUANTITY
    // =========================

    const outputQuantity =
      Number(
        recipe.output_quantity || 0
      );


    if (
      outputQuantity <= 0
    ) {

      return c.json({

        error:
          "Invalid recipe output quantity"

      }, 400);

    }


    // =========================
    // CALCULATE MULTIPLIER
    // =========================

    const multiplier =
      produceQuantity /
      outputQuantity;


    // =========================
    // 🔥 PRODUCE FROM INGREDIENTS
    // =========================

    const processed =
      await processRecipe(
        c,
        recipe_id,
        inventoryLocationId,
        multiplier,
        "PRODUCTION",
        recipe_id
      );


    if (!processed) {

      return c.json({

        error:
          "Recipe production failed"

      }, 400);

    }


    // =========================
    // GET RECIPE COST
    // =========================
    //
    // processRecipe() performs the
    // ingredient deductions.
    //
    // Get the current calculated
    // recipe cost afterwards.
    // =========================

    const recipeCost =
      await c.env.DB.prepare(`
        SELECT
          calculated_cost_per_unit
        FROM production_recipes
        WHERE id = ?
          AND location_id = ?
      `)
      .bind(
        recipe_id,
        inventoryLocationId
      )
      .first();


    const calculatedCostPerUnit =
      Number(
        recipeCost?.calculated_cost_per_unit || 0
      );


    const totalCost =
      calculatedCostPerUnit *
      produceQuantity;


    if (
      totalCost <= 0
    ) {

      return c.json({

        error:
          "Recipe cost is zero"

      }, 400);

    }


    // =========================
    // GET EXISTING PRODUCED STOCK
    // =========================

    const existing =
      await c.env.DB.prepare(`
        SELECT
          stock_quantity,
          avg_cost_per_unit
        FROM inventory_items
        WHERE id = ?
          AND location_id = ?
          AND is_deleted = 0
      `)
      .bind(
        recipe.inventory_item_id,
        inventoryLocationId
      )
      .first();


    if (!existing) {

      return c.json({

        error:
          "Produced inventory item not found"

      }, 404);

    }


    const oldStock =
      Math.max(
        0,
        Number(
          existing.stock_quantity || 0
        )
      );


    const oldCost =
      Number(
        existing.avg_cost_per_unit || 0
      );


    // =========================
    // NEW STOCK
    // =========================

    const newStock =
      Number(
        (
          oldStock +
          produceQuantity
        ).toFixed(4)
      );


    // =========================
    // WEIGHTED AVERAGE COST
    // =========================

    let newAvg;


    if (
      oldStock <= 0
    ) {

      newAvg =
        calculatedCostPerUnit;

    }
    else {

      newAvg =
        (
          (
            oldStock *
            oldCost
          ) +
          (
            produceQuantity *
            calculatedCostPerUnit
          )
        ) /
        newStock;

    }


    newAvg =
      Number(
        newAvg.toFixed(6)
      );


    // =========================
    // UPDATE INVENTORY
    // =========================

    await c.env.DB.prepare(`
      UPDATE inventory_items
      SET
        stock_quantity = ?,
        avg_cost_per_unit = ?
      WHERE id = ?
        AND location_id = ?
        AND is_deleted = 0
    `)
    .bind(
      newStock,
      newAvg,
      recipe.inventory_item_id,
      inventoryLocationId
    )
    .run();


    // =========================
    // UPDATE RECIPE COST
    // =========================

    await c.env.DB.prepare(`
      UPDATE production_recipes
      SET
        calculated_cost_per_unit = ?
      WHERE id = ?
        AND location_id = ?
    `)
    .bind(
      newAvg,
      recipe_id,
      inventoryLocationId
    )
    .run();


    // =========================
    // PRODUCTION MOVEMENT
    // =========================
    //
    // processRecipe() logs the
    // ingredient OUT movements.
    //
    // This logs the finished/sub-recipe
    // stock coming IN.
    // =========================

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
        produceQuantity.toFixed(4)
      ),
      Number(
        calculatedCostPerUnit.toFixed(6)
      ),
      recipe_id
    )
    .run();


    // =========================
    // SUCCESS
    // =========================

    return c.json({

      success:
        true,

      recipe_id:
        recipe_id,

      quantity:
        produceQuantity,

      total_cost:
        Number(
          totalCost.toFixed(2)
        ),

      calculated_cost_per_unit:
        calculatedCostPerUnit,

      old_stock:
        oldStock,

      new_stock:
        newStock,

      old_avg_cost:
        oldCost,

      new_avg_cost:
        newAvg,

      inventory_location_id:
        inventoryLocationId

    });


  }
  catch (err) {

    console.error(
      "❌ Produce batch error:",
      err
    );


    return c.json({

      error:
        err.message ||
        "Production failed"

    }, 400);

  }

});

/* ============================================================
   OVERHEAD EXPENSES (CASH / UPI / SPLIT)
   OUTLET AWARE
============================================================ */

app.post("/overhead/add", async (c) => {

  // =====================================================
  // 🔐 AUTH
  // =====================================================

  const payload =
    await authenticate(c);

  if (!payload) {

    return c.json(
      {
        error: "Unauthorized"
      },
      401
    );

  }


  // =====================================================
  // 📍 CURRENT LOCATION
  // =====================================================
  //
  // IMPORTANT:
  // Overhead belongs to the location where
  // the expense actually happened.
  //
  // Do NOT use inventory_location_id here.
  //
  // Shared outlet:
  //   inventory → MAIN
  //   overhead  → OUTLET
  //
  // Separate outlet:
  //   inventory → OUTLET
  //   overhead  → OUTLET
  //
  // MAIN:
  //   overhead → MAIN
  //
  // =====================================================

  const expenseLocationId =
    payload.location_id;


  if (!expenseLocationId) {

    return c.json(
      {
        error:
          "Expense location not configured"
      },
      400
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
      Number(
        cash_amount || 0
      );


    const upiAmount =
      Number(
        upi_amount || 0
      );


    // =====================================================
    // VALIDATION
    // =====================================================

    if (
      !name ||
      !isFinite(totalAmount) ||
      totalAmount <= 0
    ) {

      return c.json(
        {
          error:
            "Missing fields"
        },
        400
      );

    }


    if (
      !isFinite(cashAmount) ||
      !isFinite(upiAmount) ||
      cashAmount < 0 ||
      upiAmount < 0
    ) {

      return c.json(
        {
          error:
            "Invalid payment amounts"
        },
        400
      );

    }


    // =====================================================
    // CASH + UPI VALIDATION
    // =====================================================

    if (
      Number(
        (
          cashAmount +
          upiAmount
        ).toFixed(2)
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

    let paymentMethod =
      "CASH";


    if (
      cashAmount > 0 &&
      upiAmount > 0
    ) {

      paymentMethod =
        "SPLIT";

    }
    else if (
      upiAmount > 0 &&
      cashAmount === 0
    ) {

      paymentMethod =
        "UPI";

    }


    // =====================================================
    // EXPENSE DATE
    // =====================================================

    const expenseDate =
      expense_date ||
      new Date()
        .toISOString()
        .split("T")[0];


    // =====================================================
    // INSERT EXPENSE
    // =====================================================

    const result =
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

        // 🔥 IMPORTANT:
        // Actual outlet/main location
        expenseLocationId,

        category || null,

        name.trim(),

        totalAmount,

        cashAmount,

        upiAmount,

        paymentMethod,

        expenseDate

      )
      .run();


    // =====================================================
    // SUCCESS
    // =====================================================

    return c.json({

      success:
        true,

      expense_id:
        result.meta.last_row_id,

      amount:
        totalAmount,

      cash_amount:
        cashAmount,

      upi_amount:
        upiAmount,

      payment_method:
        paymentMethod,

      // Actual location where
      // expense was recorded.
      location_id:
        expenseLocationId

    });


  }
  catch (err) {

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

/* ============================================================
   OVERHEAD EXPENSES LIST
   OUTLET AWARE
============================================================ */

app.get("/overhead/list", async (c) => {

  // =========================
  // 🔐 AUTHENTICATE
  // =========================

  const payload =
    await authenticate(c);

  if (!payload) {

    return c.json({
      error: "Unauthorized"
    }, 401);

  }


  // =========================
  // 📍 EXPENSE LOCATION
  // =========================
  //
  // Overheads belong to the actual
  // location/outlet.
  //
  // DO NOT use inventory_location_id.
  //
  // =========================

  const expenseLocationId =
    payload.location_id;


  if (!expenseLocationId) {

    return c.json({
      error:
        "Expense location not configured"
    }, 400);

  }


  // =========================
  // LIMIT
  // =========================

  const limit =
    Number(
      c.req.query("limit") || 500
    );


  try {

    // =========================
    // 📋 GET EXPENSES
    // =========================

    const { results } =
      await c.env.DB.prepare(`
        SELECT *
        FROM overhead_expenses
        WHERE location_id = ?
        ORDER BY
          expense_date DESC,
          id DESC
        LIMIT ?
      `)
      .bind(
        expenseLocationId,
        limit
      )
      .all();


    // =========================
    // ✅ RESPONSE
    // =========================

    return c.json({

      expenses:
        results || [],

      location_id:
        expenseLocationId

    });


  }
  catch (err) {

    console.error(
      "❌ Overhead list error:",
      err
    );


    return c.json({

      error:
        err.message ||
        "Failed to load expenses"

    }, 400);

  }

});

/* ============================================================
   EXPENSES LOG
   SHARED / SEPARATE INVENTORY AWARE
============================================================ */

app.get("/expenses/log", async (c) => {

  // =====================================================
  // 🔐 AUTH
  // =====================================================

  const payload =
    await authenticate(c);

  if (!payload) {

    return c.json(
      {
        error: "Unauthorized"
      },
      401
    );

  }


  // =====================================================
  // 📦 INVENTORY LOCATION
  // =====================================================
  //
  // Purchases belong to the inventory location.
  //
  // Shared:
  //   Outlet → MAIN inventory
  //
  // Separate:
  //   Outlet → own inventory
  //
  // =====================================================

  const inventoryLocationId =
    payload.inventory_location_id ||
    payload.location_id;


  // =====================================================
  // 📍 EXPENSE LOCATION
  // =====================================================
  //
  // Overheads belong to the actual location/outlet.
  //
  // =====================================================

  const expenseLocationId =
    payload.location_id;


  if (!inventoryLocationId) {

    return c.json(
      {
        error:
          "Inventory location not configured"
      },
      400
    );

  }


  if (!expenseLocationId) {

    return c.json(
      {
        error:
          "Expense location not configured"
      },
      400
    );

  }


  try {

    // =====================================================
    // PURCHASES
    // =====================================================

    const purchases =
      await c.env.DB.prepare(`

        SELECT

          'PURCHASE' AS type,

          ii.name AS label,

          ip.quantity_added AS qty,

          ip.total_purchase_cost AS amount,

          COALESCE(
            ip.cash_amount,
            CASE
              WHEN ip.payment_method = 'CASH'
              THEN ip.total_purchase_cost
              ELSE 0
            END
          ) AS cash_amount,

          COALESCE(
            ip.upi_amount,
            CASE
              WHEN ip.payment_method = 'UPI'
              THEN ip.total_purchase_cost
              ELSE 0
            END
          ) AS upi_amount,

          ip.payment_method AS payment_method,

          ip.purchased_at AS date

        FROM inventory_purchases ip

        JOIN inventory_items ii
          ON ip.item_id = ii.id

        WHERE ip.location_id = ?

      `)
      .bind(
        inventoryLocationId
      )
      .all();


    // =====================================================
    // OVERHEAD
    // =====================================================

    const overhead =
      await c.env.DB.prepare(`

        SELECT

          'OVERHEAD' AS type,

          name AS label,

          NULL AS qty,

          amount,

          COALESCE(
            cash_amount,
            CASE
              WHEN payment_method = 'CASH'
              THEN amount
              ELSE 0
            END
          ) AS cash_amount,

          COALESCE(
            upi_amount,
            CASE
              WHEN payment_method = 'UPI'
              THEN amount
              ELSE 0
            END
          ) AS upi_amount,

          payment_method,

          expense_date AS date

        FROM overhead_expenses

        WHERE location_id = ?

      `)
      .bind(
        expenseLocationId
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

    logs.sort(
      (a, b) =>
        new Date(b.date) -
        new Date(a.date)
    );


    // =====================================================
    // RESPONSE
    // =====================================================

    return c.json({

      success:
        true,

      logs,

      // Useful for frontend/debugging
      inventory_location_id:
        inventoryLocationId,

      expense_location_id:
        expenseLocationId

    });


  }
  catch (err) {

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

/* ============================================================
   WASTAGE
   SHARED / SEPARATE INVENTORY AWARE
============================================================ */

app.post("/inventory/wastage", async (c) => {

  // =====================================================
  // 🔐 AUTH
  // =====================================================

  const payload =
    await authenticate(c);

  if (!payload) {

    return c.json({
      error: "Unauthorized"
    }, 401);

  }


  // =====================================================
  // 📦 RESOLVE INVENTORY LOCATION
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


  try {

    // =====================================================
    // INPUT
    // =====================================================

    const {
      item_id,
      quantity,
      reason
    } = await c.req.json();


    const qty =
      Number(quantity);


    if (
      !item_id ||
      !isFinite(qty) ||
      qty <= 0
    ) {

      return c.json({
        error:
          "Invalid input"
      }, 400);

    }


    // =====================================================
    // GET ITEM
    // =====================================================

    const item =
      await c.env.DB.prepare(`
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
      .bind(
        item_id,
        inventoryLocationId
      )
      .first();


    if (!item) {

      return c.json({
        error:
          "Item not found"
      }, 404);

    }


    let currentStock =
      Number(
        item.stock_quantity || 0
      );


    const avgCost =
      Number(
        item.avg_cost_per_unit || 0
      );


    // =====================================================
    // AUTO PRODUCE SUB-RECIPE IF STOCK IS LOW
    // =====================================================

    if (
      item.recipe_id &&
      currentStock < qty
    ) {

      const neededQty =
        qty -
        currentStock;


      console.log(
        "🔥 AUTO PRODUCING SUB-RECIPE",
        {
          item:
            item.name,

          recipe_id:
            item.recipe_id,

          neededQty,

          inventoryLocationId
        }
      );


      // ===================================================
      // GET RECIPE INGREDIENTS
      // ===================================================

      const ingredients =
        await c.env.DB.prepare(`
          SELECT
            pi.item_id,
            pi.quantity_required,
            ii.name,
            ii.stock_quantity
          FROM production_ingredients pi

          JOIN inventory_items ii
            ON ii.id = pi.item_id

          WHERE pi.recipe_id = ?
            AND pi.location_id = ?
            AND ii.location_id = ?
            AND ii.is_deleted = 0
        `)
        .bind(
          item.recipe_id,
          inventoryLocationId,
          inventoryLocationId
        )
        .all();


      const ingredientList =
        ingredients.results || [];


      if (
        !ingredientList.length
      ) {

        return c.json({
          error:
            "No recipe ingredients found"
        }, 400);

      }


      // ===================================================
      // CHECK RAW STOCK
      // ===================================================

      for (
        const ing of
        ingredientList
      ) {

        const requiredQty =
          Number(
            ing.quantity_required || 0
          ) *
          neededQty;


        const rawStock =
          Number(
            ing.stock_quantity || 0
          );


        if (
          rawStock <
          requiredQty
        ) {

          return c.json({

            error:
              `Insufficient ingredient stock: ${ing.name}`

          }, 400);

        }

      }


      // ===================================================
      // DEDUCT RAW INGREDIENTS
      // ===================================================

      for (
        const ing of
        ingredientList
      ) {

        const requiredQty =
          Number(
            ing.quantity_required || 0
          ) *
          neededQty;


        const rawStock =
          Number(
            ing.stock_quantity || 0
          );


        const newRawStock =
          Number(
            (
              rawStock -
              requiredQty
            ).toFixed(4)
          );


        // ===============================================
        // UPDATE RAW STOCK
        // ===============================================

        await c.env.DB.prepare(`
          UPDATE inventory_items
          SET
            stock_quantity = ?
          WHERE id = ?
            AND location_id = ?
            AND is_deleted = 0
        `)
        .bind(
          newRawStock,
          ing.item_id,
          inventoryLocationId
        )
        .run();


        // ===============================================
        // MOVEMENT LOG
        // ===============================================

        await c.env.DB.prepare(`
          INSERT INTO inventory_movements
          (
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
          VALUES
          (
            ?, ?, 'OUT',
            ?, 'AUTO_PRODUCTION',
            ?, ?,
            datetime(
              'now',
              '+5 hours',
              '+30 minutes'
            ),
            ?
          )
        `)
        .bind(
          inventoryLocationId,
          ing.item_id,
          Number(
            requiredQty.toFixed(4)
          ),
          item.recipe_id,
          Number(
            ing.quantity_required || 0
          ),
          `Auto production for ${item.name}`
        )
        .run();

      }


      // ===================================================
      // ADD PRODUCED SUB-RECIPE STOCK
      // ===================================================

      const producedStock =
        Number(
          (
            currentStock +
            neededQty
          ).toFixed(4)
        );


      await c.env.DB.prepare(`
        UPDATE inventory_items
        SET
          stock_quantity = ?
        WHERE id = ?
          AND location_id = ?
          AND is_deleted = 0
      `)
      .bind(
        producedStock,
        item_id,
        inventoryLocationId
      )
      .run();


      // ===================================================
      // PRODUCTION MOVEMENT
      // ===================================================

      await c.env.DB.prepare(`
        INSERT INTO inventory_movements
        (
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
        VALUES
        (
          ?, ?, 'IN',
          ?, 'AUTO_PRODUCTION',
          ?, ?,
          datetime(
            'now',
            '+5 hours',
            '+30 minutes'
          ),
          ?
        )
      `)
      .bind(
        inventoryLocationId,
        item_id,
        Number(
          neededQty.toFixed(4)
        ),
        item.recipe_id,
        avgCost,
        `Auto produced ${item.name}`
      )
      .run();


      currentStock =
        producedStock;

    }


    // =====================================================
    // FINAL STOCK VALIDATION
    // =====================================================

    if (
      currentStock <
      qty
    ) {

      return c.json({

        error:
          "Not enough stock"

      }, 400);

    }


    // =====================================================
    // FINAL WASTAGE DEDUCTION
    // =====================================================

    const newStock =
      Number(
        (
          currentStock -
          qty
        ).toFixed(4)
      );


    await c.env.DB.prepare(`
      UPDATE inventory_items
      SET
        stock_quantity = ?
      WHERE id = ?
        AND location_id = ?
        AND is_deleted = 0
    `)
    .bind(
      newStock,
      item_id,
      inventoryLocationId
    )
    .run();


    // =====================================================
    // WASTAGE MOVEMENT
    // =====================================================

    await c.env.DB.prepare(`
      INSERT INTO inventory_movements
      (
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
      VALUES
      (
        ?, ?, 'OUT',
        ?, ?, NULL, ?,
        datetime(
          'now',
          '+5 hours',
          '+30 minutes'
        ),
        ?
      )
    `)
    .bind(
      inventoryLocationId,
      item_id,
      Number(
        qty.toFixed(4)
      ),
      item.recipe_id
        ? "WASTAGE_SUB_RECIPE"
        : "WASTAGE",
      Number(
        avgCost.toFixed(6)
      ),
      reason ||
        "WASTAGE"
    )
    .run();


    // =====================================================
    // SUCCESS
    // =====================================================

    return c.json({

      success:
        true,

      auto_produced:
        item.recipe_id
          ? true
          : false,

      quantity_wasted:
        qty,

      final_stock:
        newStock,

      inventory_location_id:
        inventoryLocationId

    });


  }
  catch (err) {

    console.error(
      "❌ WASTAGE ERROR:",
      err
    );


    return c.json({

      error:
        err.message ||
        "Server error"

    }, 500);

  }

});

export { processRecipe };
export default app;
