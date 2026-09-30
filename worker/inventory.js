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
   PURCHASE
   CASH / UPI / SPLIT
   SHARED / SEPARATE INVENTORY AWARE

   INVENTORY IDENTITY:

      item_id
          +
      inventory_location_id

   IMPORTANT:
   - NEVER identify inventory items by name
   - item_id must be inventory_items.id
   - inventory location comes from authenticated payload
   - all inventory operations use item_id + location_id
============================================================ */

app.post("/inventory/purchase", async (c) => {

  // ==========================================================
  // AUTHENTICATE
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
  //   inventory_location_id = MAIN
  //
  // OUTLET + SHARED:
  //   inventory_location_id = MAIN
  //
  // OUTLET + SEPARATE:
  //   inventory_location_id = OUTLET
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
      item_id,
      quantity_added,
      total_purchase_cost,
      cash_amount = 0,
      upi_amount = 0
    } = await c.req.json();


    // ========================================================
    // NORMALIZE IDs / NUMBERS
    // ========================================================

    const itemId =
      Number(item_id);

    const qty =
      Number(quantity_added);

    const purchaseCost =
      Number(total_purchase_cost);

    const cashAmount =
      Number(cash_amount || 0);

    const upiAmount =
      Number(upi_amount || 0);


    // ========================================================
    // VALIDATE ITEM ID
    // ========================================================

    if (
      !Number.isInteger(itemId) ||
      itemId <= 0
    ) {

      return c.json({
        error:
          "Invalid item_id",

        item_id
      }, 400);

    }


    // ========================================================
    // VALIDATE QUANTITY / COST
    // ========================================================

    if (
      !Number.isFinite(qty) ||
      qty <= 0
    ) {

      return c.json({
        error:
          "Invalid quantity_added",

        quantity_added
      }, 400);

    }


    if (
      !Number.isFinite(purchaseCost) ||
      purchaseCost <= 0
    ) {

      return c.json({
        error:
          "Invalid total_purchase_cost",

        total_purchase_cost
      }, 400);

    }


    if (
      !Number.isFinite(cashAmount) ||
      cashAmount < 0 ||
      !Number.isFinite(upiAmount) ||
      upiAmount < 0
    ) {

      return c.json({
        error:
          "Invalid payment amounts"
      }, 400);

    }


    // ========================================================
    // PAYMENT TOTAL VALIDATION
    // ========================================================

    const paymentTotal =
      Number(
        (
          cashAmount +
          upiAmount
        ).toFixed(2)
      );

    const purchaseTotal =
      Number(
        purchaseCost.toFixed(2)
      );


    if (
      paymentTotal !==
      purchaseTotal
    ) {

      return c.json({
        error:
          "Cash + UPI must equal purchase total",

        cash_amount:
          cashAmount,

        upi_amount:
          upiAmount,

        purchase_total:
          purchaseTotal,

        payment_total:
          paymentTotal

      }, 400);

    }


    // ========================================================
    // PAYMENT METHOD
    // ========================================================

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
      upiAmount > 0
    ) {

      paymentMethod =
        "UPI";

    }


    // ========================================================
    // GET EXACT INVENTORY ITEM
    //
    // IDENTITY:
    //
    //     inventory_items.id
    //             +
    //     inventory_items.location_id
    //
    // NEVER SEARCH BY NAME.
    // ========================================================

    const item =
      await c.env.DB.prepare(`
        SELECT
          id,
          name,
          unit,
          stock_quantity,
          avg_cost_per_unit,
          recipe_id
        FROM inventory_items
        WHERE id = ?
          AND location_id = ?
          AND is_deleted = 0
        LIMIT 1
      `)
      .bind(
        itemId,
        inventoryLocationId
      )
      .first();


    // ========================================================
    // ITEM NOT FOUND
    // ========================================================

    if (!item) {

      console.error(
        "❌ INVENTORY ITEM NOT FOUND:",
        {
          item_id:
            itemId,

          inventory_location_id:
            inventoryLocationId,

          requested_by_location:
            payload.location_id
        }
      );


      return c.json({

        success:
          false,

        error:
          "Inventory item not found",

        item_id:
          itemId,

        inventory_location_id:
          inventoryLocationId

      }, 404);

    }


    // ========================================================
    // CURRENT STOCK
    // ========================================================

    const oldStock =
      Number(
        item.stock_quantity || 0
      );


    const oldAvgCost =
      Number(
        item.avg_cost_per_unit || 0
      );


    // ========================================================
    // PURCHASE UNIT COST
    // ========================================================

    const purchaseUnitCost =
      Number(
        (
          purchaseCost /
          qty
        ).toFixed(6)
      );


    // ========================================================
    // NEW STOCK
    // ========================================================

    const newStock =
      Number(
        (
          oldStock +
          qty
        ).toFixed(4)
      );


    // ========================================================
    // NEW AVERAGE COST
    //
    // CURRENT SYSTEM BEHAVIOUR:
    // latest purchase cost becomes avg cost
    // ========================================================

    const newAvgCost =
      purchaseUnitCost;


    // ========================================================
    // DEBUG
    // ========================================================

    console.log(
      "🔥 PURCHASE UPDATE",
      {
        current_location:
          payload.location_id,

        inventory_location:
          inventoryLocationId,

        item_id:
          itemId,

        item:
          item.name,

        old_stock:
          oldStock,

        qty_added:
          qty,

        old_cost:
          oldAvgCost,

        purchase_cost:
          purchaseCost,

        purchase_unit_cost:
          purchaseUnitCost,

        new_stock:
          newStock,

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


    // ========================================================
    // UPDATE INVENTORY
    //
    // ALWAYS:
    //
    //     id + location_id
    // ========================================================

    const updateResult =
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
        itemId,
        inventoryLocationId
      )
      .run();


    if (
      !updateResult.meta ||
      updateResult.meta.changes !== 1
    ) {

      throw new Error(
        `Inventory update failed for item ${itemId} at location ${inventoryLocationId}`
      );

    }


    // ========================================================
    // INSERT PURCHASE
    //
    // item_id + inventory location
    // ========================================================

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
        itemId,
        qty,
        purchaseCost,
        cashAmount,
        upiAmount,
        paymentMethod
      )
      .run();


    const purchaseId =
      purchase.meta.last_row_id;


    // ========================================================
    // INSERT INVENTORY MOVEMENT
    //
    // item_id + inventory location
    // ========================================================

    const movement =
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
          ?, ?,
          'IN',
          ?, ?,
          'PURCHASE',
          ?,
          datetime(
            'now',
            '+5 hours',
            '+30 minutes'
          )
        )
      `)
      .bind(
        inventoryLocationId,
        itemId,
        qty,
        purchaseUnitCost,
        purchaseId
      )
      .run();


    // ========================================================
    // FIND RECIPES USING THIS EXACT INVENTORY ITEM
    //
    // IMPORTANT:
    //
    // ingredient_id = inventory_items.id
    //
    // AND
    //
    // location_id = inventory location
    //
    // NO NAME MATCHING.
    // ========================================================

    const recipes =
      await c.env.DB.prepare(`
        SELECT DISTINCT
          pi.recipe_id
        FROM production_ingredients pi
        INNER JOIN production_recipes pr
          ON pr.id = pi.recipe_id
         AND pr.location_id = pi.location_id
        WHERE pi.ingredient_id = ?
          AND pi.location_id = ?
      `)
      .bind(
        itemId,
        inventoryLocationId
      )
      .all();


    // ========================================================
    // RECALCULATE AFFECTED RECIPES
    // ========================================================

    for (
      const r of
      recipes.results || []
    ) {

      const recipeId =
        Number(
          r.recipe_id
        );


      if (
        !Number.isInteger(recipeId) ||
        recipeId <= 0
      ) {

        console.warn(
          "⚠️ INVALID RECIPE ID:",
          {
            recipe_id:
              r.recipe_id,

            item_id:
              itemId,

            inventory_location_id:
              inventoryLocationId
          }
        );

        continue;

      }


      console.log(
        "🔥 RECALCULATING RECIPE:",
        {
          recipe_id:
            recipeId,

          item_id:
            itemId,

          inventory_location_id:
            inventoryLocationId
        }
      );


      await recalculateRecipe(
        c,
        recipeId,
        inventoryLocationId
      );

    }


    // ========================================================
    // SUCCESS
    // ========================================================

    return c.json({

      success:
        true,

      item_id:
        itemId,

      item_name:
        item.name,

      unit:
        item.unit,

      quantity_added:
        qty,

      purchase_cost:
        purchaseCost,

      purchase_unit_cost:
        purchaseUnitCost,

      payment_method:
        paymentMethod,

      cash_amount:
        cashAmount,

      upi_amount:
        upiAmount,

      old_stock:
        oldStock,

      new_stock:
        newStock,

      old_cost:
        oldAvgCost,

      new_avg_cost:
        newAvgCost,

      purchase_id:
        purchaseId,

      movement_id:
        movement.meta.last_row_id,

      location_id:
        payload.location_id,

      inventory_location_id:
        inventoryLocationId

    });


  }
  catch (err) {

    console.error(
      "❌ INVENTORY PURCHASE ERROR:",
      {
        error:
          err?.message,

        stack:
          err?.stack,

        item_id:
          c.req.header("item_id") ||
          null,

        inventory_location_id:
          inventoryLocationId
      }
    );


    return c.json({

      success:
        false,

      error:
        err?.message ||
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
   SHARED / SEPARATE INVENTORY AWARE

   IMPORTANT BEHAVIOR
   ------------------------------------------------------------

   AUTO PRODUCTION WILL CONTINUE EVEN IF RAW STOCK
   IS INSUFFICIENT.

   Example:

     Required Water = 3.2 ml
     Current Water  = -1337.3 ml

   Production will STILL continue.

   Result:

     Water stock becomes:
       -1340.5 ml

   And the system returns a WARNING instead of failing.

   Genuine configuration/data errors still fail.

============================================================ */

async function autoProduceSubRecipe(
  db,
  recipeId,
  portionsNeeded,
  inventoryLocationId,
  referenceId = null
) {

  try {

    // ==========================================================
    // WARNINGS
    // ==========================================================

    const warnings = [];


    // ==========================================================
    // VALIDATE INPUT
    // ==========================================================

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
        error: "INVALID_PORTION_QUANTITY"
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


    // ==========================================================
    // GET PRODUCTION RECIPE
    // ==========================================================

    const recipe =
      await db.prepare(`
        SELECT
          id,
          name,
          location_id,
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
        error: "RECIPE_NOT_FOUND"
      };

    }


    // ==========================================================
    // PORTION SIZE
    // ==========================================================

    const portionSize =
      Number(
        recipe.output_quantity || 0
      );


    const portionUnit =
      String(
        recipe.output_unit || ""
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


    // ==========================================================
    // PRODUCTION MULTIPLIER
    //
    // qtyNeeded = NUMBER OF PORTIONS
    // ==========================================================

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
        productionMultiplier,
        referenceId
      }
    );


    // ==========================================================
    // GET RECIPE INGREDIENTS
    // ==========================================================

    const ingredients =
      await db.prepare(`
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
        error: "NO_INGREDIENTS"
      };

    }


    // ==========================================================
    // FIND FINISHED INVENTORY ITEM
    // ==========================================================

    let finishedItem =
      await db.prepare(`
        SELECT
          id,
          name,
          recipe_id,
          stock_quantity,
          avg_cost_per_unit,
          unit
        FROM inventory_items
        WHERE recipe_id = ?
          AND location_id = ?
        ORDER BY id
        LIMIT 1
      `)
      .bind(
        recipeId,
        inventoryLocationId
      )
      .first();


    // ==========================================================
    // FALLBACK BY NAME
    // ==========================================================

    if (
      !finishedItem &&
      recipe.name
    ) {

      finishedItem =
        await db.prepare(`
          SELECT
            id,
            name,
            recipe_id,
            stock_quantity,
            avg_cost_per_unit,
            unit
          FROM inventory_items
          WHERE location_id = ?
            AND name = ?
          ORDER BY id
          LIMIT 1
        `)
        .bind(
          inventoryLocationId,
          recipe.name
        )
        .first();

    }


    if (!finishedItem) {

      console.error(
        "❌ AUTO PRODUCE: FINISHED INVENTORY ITEM NOT FOUND",
        {
          recipeId,
          recipeName:
            recipe.name,
          inventoryLocationId
        }
      );

      return {
        success: false,
        error:
          "FINISHED_RECIPE_INVENTORY_ITEM_NOT_FOUND"
      };

    }


    // ==========================================================
    // CURRENT FINISHED STOCK
    // ==========================================================

    const currentFinishedStock =
      Number(
        finishedItem.stock_quantity || 0
      );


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
          finishedItem.unit || null,
        currentPortions:
          currentFinishedStock,
        portionsToProduce:
          qtyNeeded,
        portionSize,
        portionUnit,
        inventoryLocationId
      }
    );


    // ==========================================================
    // RAW DEDUCTIONS
    // ==========================================================

    const deductions = [];


    // ==========================================================
    // PROCESS INGREDIENTS
    // ==========================================================

    for (
      const ing of
      ingredients.results
    ) {

      const ingredientId =
        Number(
          ing.ingredient_id
        );


      if (
        !Number.isFinite(ingredientId) ||
        ingredientId <= 0
      ) {

        console.error(
          "❌ AUTO PRODUCE: INGREDIENT ID MISSING",
          {
            recipeId,
            ingredient:
              ing
          }
        );

        return {
          success: false,
          error:
            "INGREDIENT_ID_MISSING"
        };

      }


      const ingredientType =
        String(
          ing.ingredient_type || ""
        )
          .trim()
          .toLowerCase();


      // ========================================================
      // RAW INGREDIENT
      // ========================================================

      if (
        ingredientType === "raw"
      ) {

        // ------------------------------------------------------
        // RAW MUST NOT HAVE SUB-RECIPE
        // ------------------------------------------------------

        if (
          ing.sub_recipe_id !== null &&
          ing.sub_recipe_id !== undefined &&
          ing.sub_recipe_id !== ""
        ) {

          console.error(
            "❌ AUTO PRODUCE: RAW INGREDIENT HAS SUB-RECIPE",
            {
              recipeId,
              productionIngredientId:
                ing.id,
              ingredientId,
              subRecipeId:
                ing.sub_recipe_id
            }
          );

          return {
            success: false,
            error:
              "RAW_INGREDIENT_HAS_SUB_RECIPE"
          };

        }


        // ======================================================
        // QUANTITY PER PORTION
        // ======================================================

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
              ingredientType,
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


        // ======================================================
        // REQUIRED RAW QUANTITY
        // ======================================================

        const requiredQty =
          Number(
            (
              quantityPerPortion *
              productionMultiplier
            ).toFixed(6)
          );


        if (
          requiredQty <= 0
        ) {

          continue;

        }


        // ======================================================
        // GET RAW INVENTORY ITEM
        // ======================================================

        const stockItem =
          await db.prepare(`
            SELECT
              id,
              name,
              stock_quantity,
              avg_cost_per_unit,
              unit
            FROM inventory_items
            WHERE id = ?
              AND location_id = ?
            LIMIT 1
          `)
          .bind(
            ingredientId,
            inventoryLocationId
          )
          .first();


        if (!stockItem) {

          console.error(
            "❌ AUTO PRODUCE: RAW INVENTORY ITEM NOT FOUND",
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


        // ======================================================
        // CURRENT STOCK
        // ======================================================

        const currentStock =
          Number(
            stockItem.stock_quantity || 0
          );


        // ======================================================
        // CHECK STOCK
        //
        // IMPORTANT:
        //
        // INSUFFICIENT STOCK IS NOW A WARNING ONLY.
        //
        // PRODUCTION CONTINUES.
        // ======================================================

        const shortage =
          Math.max(
            requiredQty -
            currentStock,
            0
          );


        if (
          shortage > 0
        ) {

          const warning = {

            type:
              "INSUFFICIENT_RAW_STOCK",

            recipe_id:
              recipeId,

            recipe_name:
              recipe.name,

            ingredient_id:
              ingredientId,

            ingredient_name:
              stockItem.name,

            required_quantity:
              Number(
                requiredQty.toFixed(6)
              ),

            available_quantity:
              Number(
                currentStock.toFixed(6)
              ),

            shortage_quantity:
              Number(
                shortage.toFixed(6)
              ),

            resulting_stock:
              Number(
                (
                  currentStock -
                  requiredQty
                ).toFixed(6)
              ),

            unit:
              stockItem.unit || null,

            inventory_location_id:
              inventoryLocationId

          };


          warnings.push(
            warning
          );


          console.warn(
            "⚠️ AUTO PRODUCE: INSUFFICIENT RAW STOCK — CONTINUING",
            warning
          );

        }


        // ======================================================
        // NEW STOCK
        //
        // Negative stock IS allowed.
        // ======================================================

        const newStock =
          Number(
            (
              currentStock -
              requiredQty
            ).toFixed(6)
          );


        deductions.push({

          item_id:
            ingredientId,

          name:
            stockItem.name,

          ingredient_type:
            "raw",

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

          shortage:
            Number(
              shortage.toFixed(6)
            ),

          insufficient_stock:
            shortage > 0,

          unit:
            stockItem.unit || null,

          unit_cost:
            Number(
              stockItem.avg_cost_per_unit || 0
            )

        });


        continue;

      }


      // ========================================================
      // SUB-RECIPE INGREDIENT
      // ========================================================

      if (
        ingredientType === "recipe"
      ) {

        const subRecipeId =
          Number(
            ing.sub_recipe_id
          );


        if (
          !Number.isFinite(
            subRecipeId
          ) ||
          subRecipeId <= 0
        ) {

          console.error(
            "❌ AUTO PRODUCE: SUB-RECIPE ID MISSING",
            {
              recipeId,
              productionIngredientId:
                ing.id,
              ingredientId,
              ingredientType,
              subRecipeId:
                ing.sub_recipe_id
            }
          );

          return {
            success: false,
            error:
              "SUB_RECIPE_ID_REQUIRED"
          };

        }


        // ======================================================
        // GET SUB-RECIPE
        // ======================================================

        const subRecipe =
          await db.prepare(`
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
            inventoryLocationId
          )
          .first();


        if (!subRecipe) {

          console.error(
            "❌ AUTO PRODUCE: SUB-RECIPE NOT FOUND",
            {
              parentRecipeId:
                recipeId,
              subRecipeId,
              ingredientId,
              inventoryLocationId
            }
          );

          return {
            success: false,
            error:
              `SUB_RECIPE_NOT_FOUND_${subRecipeId}`
          };

        }


        // ======================================================
        // GET SUB-RECIPE INVENTORY ITEM
        // ======================================================

        const subRecipeInventoryItem =
          await db.prepare(`
            SELECT
              id,
              name,
              stock_quantity,
              avg_cost_per_unit,
              unit,
              recipe_id
            FROM inventory_items
            WHERE id = ?
              AND location_id = ?
            LIMIT 1
          `)
          .bind(
            ingredientId,
            inventoryLocationId
          )
          .first();


        if (!subRecipeInventoryItem) {

          console.error(
            "❌ AUTO PRODUCE: SUB-RECIPE INVENTORY ITEM NOT FOUND",
            {
              parentRecipeId:
                recipeId,
              subRecipeId,
              inventoryItemId:
                ingredientId,
              inventoryLocationId
            }
          );

          return {
            success: false,
            error:
              `SUB_RECIPE_INVENTORY_ITEM_NOT_FOUND_${ingredientId}`
          };

        }


        // ======================================================
        // REQUIRED PORTIONS
        // ======================================================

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

          return {
            success: false,
            error:
              `INVALID_SUB_RECIPE_QUANTITY_${ingredientId}`
          };

        }


        const requiredSubRecipePortions =
          Number(
            (
              quantityPerPortion *
              productionMultiplier
            ).toFixed(6)
          );


        if (
          requiredSubRecipePortions <= 0
        ) {

          continue;

        }


        // ======================================================
        // CURRENT SUB-RECIPE STOCK
        // ======================================================

        const currentSubRecipeStock =
          Number(
            subRecipeInventoryItem.stock_quantity || 0
          );


        // ======================================================
        // SHORTAGE
        // ======================================================

        const subRecipeShortage =
          Number(
            Math.max(
              requiredSubRecipePortions -
              currentSubRecipeStock,
              0
            ).toFixed(6)
          );


        // ======================================================
        // AUTO PRODUCE NESTED SUB-RECIPE
        // ======================================================

        if (
          subRecipeShortage > 0
        ) {

          console.log(
            "🍳 AUTO PRODUCE: NESTED SUB-RECIPE SHORTAGE",
            {
              parentRecipeId:
                recipeId,

              subRecipeId,

              subRecipeName:
                subRecipe.name,

              inventoryItemId:
                ingredientId,

              currentStock:
                currentSubRecipeStock,

              requiredStock:
                requiredSubRecipePortions,

              shortage:
                subRecipeShortage,

              inventoryLocationId
            }
          );


          const nestedResult =
            await autoProduceSubRecipe(
              db,
              subRecipeId,
              subRecipeShortage,
              inventoryLocationId,
              referenceId
            );


          // ----------------------------------------------------
          // PROPAGATE NESTED WARNINGS
          // ----------------------------------------------------

          if (
            nestedResult &&
            Array.isArray(
              nestedResult.warnings
            )
          ) {

            warnings.push(
              ...nestedResult.warnings
            );

          }


          // ----------------------------------------------------
          // IMPORTANT
          //
          // Genuine production/configuration failure still
          // stops this recipe.
          //
          // But insufficient RAW stock does NOT fail because
          // the nested function now returns success=true with
          // warnings.
          // ----------------------------------------------------

          if (
            !nestedResult ||
            !nestedResult.success
          ) {

            console.error(
              "❌ AUTO PRODUCE: NESTED SUB-RECIPE FAILED",
              {
                parentRecipeId:
                  recipeId,

                subRecipeId,

                subRecipeName:
                  subRecipe.name,

                nestedResult,

                inventoryLocationId
              }
            );

            return {
              success: false,
              error:
                nestedResult?.error ||
                `NESTED_SUB_RECIPE_PRODUCTION_FAILED_${subRecipeId}`,
              warnings
            };

          }

        }


        // ======================================================
        // RE-READ SUB-RECIPE STOCK
        // ======================================================

        const refreshedSubRecipeItem =
          await db.prepare(`
            SELECT
              id,
              name,
              stock_quantity,
              avg_cost_per_unit,
              unit,
              recipe_id
            FROM inventory_items
            WHERE id = ?
              AND location_id = ?
            LIMIT 1
          `)
          .bind(
            ingredientId,
            inventoryLocationId
          )
          .first();


        if (
          !refreshedSubRecipeItem
        ) {

          return {
            success: false,
            error:
              `SUB_RECIPE_INVENTORY_ITEM_NOT_FOUND_AFTER_PRODUCTION_${ingredientId}`,
            warnings
          };

        }


        const refreshedSubRecipeStock =
          Number(
            refreshedSubRecipeItem.stock_quantity || 0
          );


        // ======================================================
        // VERIFY NESTED PRODUCTION CREATED ENOUGH
        // ======================================================

        if (
          refreshedSubRecipeStock <
          requiredSubRecipePortions
        ) {

          console.error(
            "❌ AUTO PRODUCE: NESTED SUB-RECIPE STOCK STILL SHORT",
            {
              parentRecipeId:
                recipeId,

              subRecipeId,

              inventoryItemId:
                ingredientId,

              required:
                requiredSubRecipePortions,

              available:
                refreshedSubRecipeStock,

              inventoryLocationId
            }
          );

          return {
            success: false,
            error:
              `INSUFFICIENT_SUB_RECIPE_STOCK_${subRecipeId}`,
            warnings
          };

        }


        // ======================================================
        // CONSUME NESTED SUB-RECIPE
        // ======================================================

        const nestedStockAfterConsumption =
          Number(
            (
              refreshedSubRecipeStock -
              requiredSubRecipePortions
            ).toFixed(6)
          );


        const nestedDeductionResult =
          await db.prepare(`
            UPDATE inventory_items
            SET
              stock_quantity = ?
            WHERE id = ?
              AND location_id = ?
              AND stock_quantity = ?
          `)
          .bind(
            nestedStockAfterConsumption,

            ingredientId,

            inventoryLocationId,

            refreshedSubRecipeStock
          )
          .run();


        if (
          !nestedDeductionResult.meta ||
          nestedDeductionResult.meta.changes !== 1
        ) {

          console.error(
            "❌ AUTO PRODUCE: NESTED SUB-RECIPE STOCK DEDUCTION FAILED",
            {
              recipeId,
              subRecipeId,
              inventoryItemId:
                ingredientId,
              required:
                requiredSubRecipePortions,
              available:
                refreshedSubRecipeStock,
              inventoryLocationId
            }
          );

          return {
            success: false,
            error:
              `FAILED_TO_DEDUCT_SUB_RECIPE_${subRecipeId}`,
            warnings
          };

        }


        // ======================================================
        // SUB-RECIPE PRODUCTION MOVEMENT
        // ======================================================

        const subRecipeCostPerPortion =
          Number(
            subRecipe.calculated_cost_per_unit ||
            refreshedSubRecipeItem.avg_cost_per_unit ||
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

          ingredientId,

          requiredSubRecipePortions,

          Number(
            subRecipeCostPerPortion.toFixed(6)
          ),

          recipeId
        )
        .run();


        console.log(
          "✅ AUTO PRODUCE: NESTED SUB-RECIPE CONSUMED",
          {
            parentRecipeId:
              recipeId,

            subRecipeId,

            subRecipeName:
              subRecipe.name,

            inventoryItemId:
              ingredientId,

            quantity:
              requiredSubRecipePortions,

            stockBefore:
              refreshedSubRecipeStock,

            stockAfter:
              nestedStockAfterConsumption,

            inventoryLocationId
          }
        );


        continue;

      }


      // ========================================================
      // UNKNOWN INGREDIENT TYPE
      // ========================================================

      console.error(
        "❌ AUTO PRODUCE: UNKNOWN INGREDIENT TYPE",
        {
          recipeId,
          ingredientId,
          ingredientType:
            ing.ingredient_type,
          inventoryLocationId
        }
      );


      return {
        success: false,
        error:
          `UNKNOWN_INGREDIENT_TYPE_${ingredientType}`,
        warnings
      };

    }


    // ==========================================================
    // DEDUCT RAW INGREDIENTS
    //
    // IMPORTANT:
    //
    // NO:
    //
    //   AND stock_quantity >= ?
    //
    // Negative stock is intentionally allowed.
    // ==========================================================

    for (
      const deduction of
      deductions
    ) {

      const updateResult =
        await db.prepare(`
          UPDATE inventory_items
          SET
            stock_quantity = ?
          WHERE id = ?
            AND location_id = ?
            AND stock_quantity = ?
        `)
        .bind(
          deduction.new_stock,

          deduction.item_id,

          inventoryLocationId,

          deduction.current_stock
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

            currentStock:
              deduction.current_stock,

            expectedNewStock:
              deduction.new_stock,

            inventoryLocationId
          }
        );

        return {
          success: false,
          error:
            `FAILED_TO_DEDUCT_${deduction.item_id}`,
          warnings
        };

      }


      // ========================================================
      // RAW PRODUCTION OUT MOVEMENT
      // ========================================================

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


      console.log(
        deduction.insufficient_stock
          ? "⚠️ AUTO PRODUCTION RAW DEDUCTED WITH NEGATIVE STOCK:"
          : "✅ AUTO PRODUCTION RAW DEDUCTED:",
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

          insufficientStock:
            deduction.insufficient_stock,

          portionsProduced:
            qtyNeeded,

          portionSize,

          portionUnit,

          inventoryLocationId
        }
      );

    }


    // ==========================================================
    // ADD PRODUCED PORTIONS
    // ==========================================================

    const newFinishedStock =
      Number(
        (
          currentFinishedStock +
          qtyNeeded
        ).toFixed(4)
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


    // ==========================================================
    // UPDATE FINISHED INVENTORY
    // ==========================================================

    const productionUpdate =
      await db.prepare(`
        UPDATE inventory_items
        SET
          stock_quantity = ?
        WHERE id = ?
          AND location_id = ?
          AND stock_quantity = ?
      `)
      .bind(
        newFinishedStock,

        finishedItem.id,

        inventoryLocationId,

        currentFinishedStock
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
          "FAILED_TO_ADD_PRODUCED_PORTIONS",
        warnings
      };

    }


    // ==========================================================
    // PRODUCTION IN MOVEMENT
    // ==========================================================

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


    // ==========================================================
    // VERIFY FINISHED STOCK
    // ==========================================================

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
          AND location_id = ?
        LIMIT 1
      `)
      .bind(
        finishedItem.id,
        inventoryLocationId
      )
      .first();


    if (
      !verifyFinished
    ) {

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
          "AUTO_PRODUCTION_FINISHED_ITEM_VERIFICATION_FAILED",
        warnings
      };

    }


    const verifiedStock =
      Number(
        verifyFinished.stock_quantity || 0
      );


    // ==========================================================
    // VERIFY STOCK
    // ==========================================================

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

          inventoryLocationId
        }
      );

      return {
        success: false,
        error:
          "AUTO_PRODUCTION_STOCK_VERIFICATION_FAILED",
        warnings
      };

    }


    // ==========================================================
    // SUCCESS
    // ==========================================================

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

        warnings,

        productionMovement:
          "IN",

        productionMovementQuantity:
          qtyNeeded,

        referenceId
      }
    );


    // ==========================================================
    // RETURN SUCCESS
    //
    // SUCCESS = TRUE EVEN WHEN WARNINGS EXIST.
    // ==========================================================

    return {

      success:
        true,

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
        deductions,

      warnings,

      has_warnings:
        warnings.length > 0,

      production_movement:
        "IN",

      production_movement_quantity:
        qtyNeeded

    };


  }
  catch (err) {

    console.error(
      "❌❌❌ autoProduceSubRecipe ERROR ❌❌❌",
      {
        recipeId,

        portionsNeeded,

        inventoryLocationId,

        referenceId,

        error:
          err?.message ||
          err,

        stack:
          err?.stack ||
          null
      }
    );


    return {

      success:
        false,

      error:
        err?.message ||
        "AUTO_PRODUCTION_FAILED"

    };

  }

}

/* ============================================================
   INVENTORY MOVEMENTS LIST
   DATE RANGE + SHARED / SEPARATE INVENTORY AWARE
============================================================ */

app.get("/inventory/movements", async (c) => {

  // =========================
  // 🔐 AUTHENTICATE
  // =========================

  const payload = await authenticate(c);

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
      error: "Inventory location not configured"
    }, 400);
  }


  // =========================
  // 📅 DATE FILTERS
  // =========================

  const from = c.req.query("from");
  const to = c.req.query("to");


  // =========================
  // 🔢 OPTIONAL LIMIT
  // =========================

  const limitParam = c.req.query("limit");

  const limit =
    limitParam
      ? Math.min(Number(limitParam), 5000)
      : 5000;


  try {

    // =========================
    // 🧠 BUILD QUERY
    // =========================

    let sql = `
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
    `;

    const params = [
      inventoryLocationId
    ];


    // =========================
    // FROM DATE
    // =========================

    if (from) {

      sql += `
        AND date(im.created_at) >= date(?)
      `;

      params.push(from);
    }


    // =========================
    // TO DATE
    // =========================

    if (to) {

      sql += `
        AND date(im.created_at) <= date(?)
      `;

      params.push(to);
    }


    // =========================
    // ORDER
    // =========================

    sql += `
      ORDER BY
        im.created_at DESC
    `;


    // =========================
    // LIMIT
    // =========================

    sql += `
      LIMIT ?
    `;

    params.push(limit);


    // =========================
    // EXECUTE
    // =========================

    const movements =
      await c.env.DB
        .prepare(sql)
        .bind(...params)
        .all();


    // =========================
    // RESPONSE
    // =========================

    return c.json({

      movements:
        movements.results || [],

      inventory_location_id:
        inventoryLocationId,

      from:
        from || null,

      to:
        to || null,

      count:
        movements.results?.length || 0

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
   SHARED / SEPARATE INVENTORY AWARE

   IMPORTANT DATA MODEL
   ------------------------------------------------------------

   RAW INGREDIENT:

     production_ingredients.ingredient_type = 'raw'

     production_ingredients.ingredient_id
       -> inventory_items.id

     production_ingredients.sub_recipe_id
       -> NULL


   SUB-RECIPE:

     production_ingredients.ingredient_type = 'recipe'

     production_ingredients.ingredient_id
       -> inventory_items.id

     production_ingredients.sub_recipe_id
       -> production_recipes.id


   IMPORTANT:
   ------------------------------------------------------------

   production_recipes is the SOURCE OF TRUTH for recipes.

   inventory_items is the SOURCE OF TRUTH for stock.

   DO NOT use:

     inventory_items.recipe_id

   to determine which recipe a recipe ingredient points to.


   PORTION MODEL:
   ------------------------------------------------------------

   Example:

     Rumali Roti

     production_recipes:
       output_quantity = 35
       output_unit     = 'g'

   means:

     1 portion = 35g

   Inventory:

     stock_quantity = number of portions

   Therefore:

     stock_quantity = 1

   means:

     1 × 35g = 35g

   It does NOT mean 1 gram.


   SALE:

     requiredPortions = quantity_required × multiplier

   Example:

     stock = 0
     need  = 1 portion

     autoProduceSubRecipe(..., 1, ...)

     stock becomes 1 portion

     sale consumes 1 portion

     remaining stock = 0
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
  // VALIDATE RECIPE ID
  // ==========================================================

  const numericRecipeId =
    Number(recipeId);

  if (
    !Number.isFinite(numericRecipeId) ||
    numericRecipeId <= 0
  ) {

    console.error(
      "❌ INVALID RECIPE ID:",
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
    visited.has(numericRecipeId)
  ) {

    console.error(
      "❌ CIRCULAR RECIPE DETECTED:",
      {
        recipeId: numericRecipeId,
        referenceType,
        referenceId
      }
    );

    return false;
  }


  visited.add(
    numericRecipeId
  );


  try {

    // ========================================================
    // GET RECIPE
    // ========================================================

    let recipe =
      recipeCache[
        `recipe:${numericRecipeId}`
      ];


    if (!recipe) {

      recipe =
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
          inventoryLocationId
        )
        .first();


      if (recipe) {

        recipeCache[
          `recipe:${numericRecipeId}`
        ] = recipe;

      }

    }


    if (!recipe) {

      console.error(
        "❌ PRODUCTION RECIPE NOT FOUND:",
        {
          recipeId:
            numericRecipeId,

          inventoryLocationId
        }
      );

      visited.delete(
        numericRecipeId
      );

      return false;
    }


    // ========================================================
    // GET RECIPE INGREDIENTS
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
        numericRecipeId,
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
          recipeId:
            numericRecipeId,

          inventoryLocationId
        }
      );

      visited.delete(
        numericRecipeId
      );

      return false;
    }


    // ========================================================
    // PROCESS EACH INGREDIENT
    // ========================================================

    for (
      const ing of
      ingredients.results
    ) {

      // ======================================================
      // INGREDIENT ID
      // ======================================================

      const ingredientId =
        Number(
          ing.ingredient_id
        );


      if (
        !Number.isFinite(
          ingredientId
        ) ||
        ingredientId <= 0
      ) {

        console.error(
          "❌ INGREDIENT ID MISSING:",
          {
            recipeId:
              numericRecipeId,

            ingredient:
              ing
          }
        );

        visited.delete(
          numericRecipeId
        );

        return false;
      }


      // ======================================================
      // INGREDIENT TYPE
      // ======================================================

      const ingredientType =
        String(
          ing.ingredient_type || ""
        )
        .trim()
        .toLowerCase();


      // ======================================================
      // QUANTITY REQUIRED
      //
      // quantity_required = quantity for ONE portion
      //
      // multiplier = number of parent portions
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
            recipeId:
              numericRecipeId,

            ingredientId,

            quantityRequired:
              ing.quantity_required
          }
        );

        visited.delete(
          numericRecipeId
        );

        return false;
      }


      const requiredQty =
        Number(
          (
            quantityPerPortion *
            recipeMultiplier
          ).toFixed(6)
        );


      if (
        requiredQty <= 0
      ) {

        continue;
      }


      // ======================================================
      // RAW INGREDIENT
      // ======================================================

      if (
        ingredientType === "raw"
      ) {

        // ----------------------------------------------------
        // RAW MUST NOT HAVE sub_recipe_id
        // ----------------------------------------------------

        if (
          ing.sub_recipe_id !== null &&
          ing.sub_recipe_id !== undefined &&
          ing.sub_recipe_id !== ""
        ) {

          console.error(
            "❌ INVALID RAW INGREDIENT CONFIGURATION:",
            {
              recipeId:
                numericRecipeId,

              ingredientId,

              subRecipeId:
                ing.sub_recipe_id
            }
          );

          visited.delete(
            numericRecipeId
          );

          return false;
        }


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
                avg_cost_per_unit,
                unit
              FROM inventory_items
              WHERE id = ?
                AND location_id = ?
              LIMIT 1
            `)
            .bind(
              ingredientId,
              inventoryLocationId
            )
            .first();


          if (stockItem) {

            inventoryCache[
              `item:${ingredientId}`
            ] = stockItem;

          }

        }


        if (!stockItem) {

          console.error(
            "❌ RAW INGREDIENT NOT FOUND:",
            {
              recipeId:
                numericRecipeId,

              ingredientId,

              inventoryLocationId
            }
          );

          visited.delete(
            numericRecipeId
          );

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
        // CHECK RAW STOCK
        // ====================================================

        if (
          stockBefore <
          requiredQty
        ) {

          console.error(
            "❌ INSUFFICIENT RAW STOCK:",
            {
              recipeId:
                numericRecipeId,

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
                  ).toFixed(6)
                ),

              referenceType,

              referenceId,

              inventoryLocationId
            }
          );

          visited.delete(
            numericRecipeId
          );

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
            ).toFixed(6)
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
              AND stock_quantity >= ?
          `)
          .bind(
            stockAfter,
            ingredientId,
            inventoryLocationId,
            requiredQty
          )
          .run();


        if (
          !updateResult.meta ||
          updateResult.meta.changes !== 1
        ) {

          console.error(
            "❌ RAW STOCK UPDATE FAILED:",
            {
              recipeId:
                numericRecipeId,

              ingredientId,

              requiredQty,

              inventoryLocationId
            }
          );

          visited.delete(
            numericRecipeId
          );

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


        // ====================================================
        // LOG RAW DEDUCTION
        // ====================================================

        console.log(
          "✅ RAW deducted:",
          {
            recipeId:
              numericRecipeId,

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


        continue;
      }


      // ======================================================
      // SUB-RECIPE
      // ======================================================

      if (
        ingredientType === "recipe"
      ) {

        console.log(
          "🍳 SUB-RECIPE DETECTED:",
          {
            parentRecipeId:
              numericRecipeId,

            ingredientId,

            requiredQty,

            multiplier:
              recipeMultiplier,

            referenceType,

            referenceId,

            inventoryLocationId,

            configuredSubRecipeId:
              ing.sub_recipe_id
          }
        );


        // ====================================================
        // IMPORTANT
        //
        // sub_recipe_id comes DIRECTLY from
        // production_ingredients.
        //
        // NEVER use:
        //
        // inventory_items.recipe_id
        // ====================================================

        const subRecipeId =
          Number(
            ing.sub_recipe_id
          );


        if (
          !Number.isFinite(
            subRecipeId
          ) ||
          subRecipeId <= 0
        ) {

          console.error(
            "❌❌❌ SUB-RECIPE CONFIGURATION ERROR ❌❌❌:",
            {
              parentRecipeId:
                numericRecipeId,

              productionIngredientId:
                ing.id,

              ingredientId,

              ingredientType,

              configuredSubRecipeId:
                ing.sub_recipe_id,

              inventoryLocationId
            }
          );

          visited.delete(
            numericRecipeId
          );

          return false;
        }


        // ====================================================
        // GET INVENTORY ITEM
        //
        // ingredient_id is still the inventory item whose
        // stock represents finished sub-recipe portions.
        // ====================================================

        let inventoryItem =
          inventoryCache[
            `item:${ingredientId}`
          ];


        if (!inventoryItem) {

          inventoryItem =
            await c.env.DB.prepare(`
              SELECT
                id,
                name,
                stock_quantity,
                avg_cost_per_unit,
                unit
              FROM inventory_items
              WHERE id = ?
                AND location_id = ?
              LIMIT 1
            `)
            .bind(
              ingredientId,
              inventoryLocationId
            )
            .first();


          if (inventoryItem) {

            inventoryCache[
              `item:${ingredientId}`
            ] = inventoryItem;

          }

        }


        if (!inventoryItem) {

          console.error(
            "❌ SUB-RECIPE INVENTORY ITEM NOT FOUND:",
            {
              parentRecipeId:
                numericRecipeId,

              subRecipeId,

              inventoryItemId:
                ingredientId,

              inventoryLocationId
            }
          );

          visited.delete(
            numericRecipeId
          );

          return false;
        }


        // ====================================================
        // GET PRODUCTION RECIPE
        //
        // SOURCE OF TRUTH:
        //
        // production_recipes.id
        //
        // NOT inventory_items.recipe_id
        // ====================================================

        let subRecipe =
          recipeCache[
            `recipe:${subRecipeId}`
          ];


        if (!subRecipe) {

          subRecipe =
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
              inventoryLocationId
            )
            .first();


          if (subRecipe) {

            recipeCache[
              `recipe:${subRecipeId}`
            ] = subRecipe;

          }

        }


        // ====================================================
        // VALIDATE SUB-RECIPE
        // ====================================================

        if (
          !subRecipe
        ) {

          console.error(
            "❌❌❌ SUB-RECIPE NOT FOUND ❌❌❌:",
            {
              parentRecipeId:
                numericRecipeId,

              parentRecipeName:
                recipe.name,

              productionIngredientId:
                ing.id,

              inventoryItemId:
                ingredientId,

              inventoryItemName:
                inventoryItem.name,

              subRecipeId,

              inventoryLocationId
            }
          );

          visited.delete(
            numericRecipeId
          );

          return false;
        }


        // ====================================================
        // SUB-RECIPE PORTION INFORMATION
        //
        // output_quantity = portion size
        //
        // Example:
        //
        // Rumali Roti:
        //
        // output_quantity = 35
        // output_unit = g
        //
        // means:
        //
        // 1 portion = 35g
        //
        // Inventory stock is still:
        //
        // 1 = one portion
        // 2 = two portions
        // ====================================================

        const portionSize =
          Number(
            subRecipe.output_quantity || 0
          );


        const portionUnit =
          String(
            subRecipe.output_unit || ""
          )
          .trim()
          .toLowerCase();


        if (
          !Number.isFinite(
            portionSize
          ) ||
          portionSize <= 0
        ) {

          console.error(
            "❌ SUB-RECIPE PORTION SIZE NOT CONFIGURED:",
            {
              subRecipeId,

              subRecipeName:
                subRecipe.name,

              portionSize,

              portionUnit,

              inventoryLocationId
            }
          );

          visited.delete(
            numericRecipeId
          );

          return false;
        }


        // ====================================================
        // CURRENT SUB-RECIPE STOCK
        //
        // stock_quantity = NUMBER OF PORTIONS
        // ====================================================

        let currentPortions =
          Number(
            inventoryItem.stock_quantity || 0
          );


        // ====================================================
        // REQUIRED PORTIONS
        //
        // quantity_required is number of portions
        // ====================================================

        const requiredPortions =
          Number(
            requiredQty.toFixed(4)
          );


        // ====================================================
        // LOG RESOLUTION
        // ====================================================

        console.log(
          "🔎 SUB-RECIPE RESOLVED:",
          {
            parentRecipeId:
              numericRecipeId,

            inventoryItemId:
              ingredientId,

            inventoryItemName:
              inventoryItem.name,

            subRecipeId,

            subRecipeName:
              subRecipe.name,

            portionSize,

            portionUnit,

            currentStock:
              currentPortions,

            requiredPortions,

            inventoryLocationId
          }
        );


        // ====================================================
        // STOCK CHECK
        // ====================================================

        const shortage =
          Number(
            Math.max(
              requiredPortions -
              currentPortions,
              0
            ).toFixed(4)
          );


        console.log(
          "📦 SUB-RECIPE STOCK CHECK:",
          {
            subRecipeId,

            subRecipeName:
              subRecipe.name,

            currentPortions,

            requiredPortions,

            shortage,

            portionSize,

            portionUnit,

            inventoryLocationId
          }
        );


        // ====================================================
        // AUTO-PRODUCE SHORTAGE
        //
        // IMPORTANT:
        //
        // We call autoProduceSubRecipe().
        //
        // We DO NOT call:
        //
        // processRecipe(PRODUCTION)
        //
        // because autoProduceSubRecipe() already consumes
        // raw ingredients and creates finished stock.
        // ====================================================

        if (
          shortage > 0
        ) {

          console.log(
            "🚨🚨🚨 AUTO SUB-RECIPE PRODUCTION TRIGGERED 🚨🚨🚨:",
            {
              parentRecipeId:
                numericRecipeId,

              subRecipeId,

              subRecipeName:
                subRecipe.name,

              inventoryItemId:
                ingredientId,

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
          // shortage is PORTIONS.
          //
          // Example:
          //
          // stock = 0
          // need  = 1
          //
          // autoProduceSubRecipe(
          //   DB,
          //   recipe 300,
          //   1,
          //   location 27
          //   referenceId
          // )
          //
          // creates 1 finished portion.
          // ==================================================

          const productionResult =
            await autoProduceSubRecipe(
              c.env.DB,

              subRecipeId,

              shortage,

              inventoryLocationId,
              referenceId
            );


          // ==================================================
          // AUTO PRODUCTION FAILED
          // ==================================================

          if (
            !productionResult ||
            !productionResult.success
          ) {

            console.error(
              "❌❌❌ AUTO SUB-RECIPE PRODUCTION FAILED ❌❌❌:",
              {
                parentRecipeId:
                  numericRecipeId,

                subRecipeId,

                subRecipeName:
                  subRecipe.name,

                requiredPortions,

                shortage,

                productionResult,

                inventoryLocationId,

                referenceId
              }
            );

            visited.delete(
              numericRecipeId
            );

            return false;
          }


          // ==================================================
          // GET FRESH INVENTORY STOCK
          //
          // IMPORTANT:
          //
          // We re-query after production.
          //
          // Do not trust the old cached quantity.
          // ==================================================

          const refreshedInventoryItem =
            await c.env.DB.prepare(`
              SELECT
                id,
                name,
                stock_quantity,
                avg_cost_per_unit,
                unit
              FROM inventory_items
              WHERE id = ?
                AND location_id = ?
              LIMIT 1
            `)
            .bind(
              ingredientId,
              inventoryLocationId
            )
            .first();


          if (
            !refreshedInventoryItem
          ) {

            console.error(
              "❌ SUB-RECIPE INVENTORY ITEM NOT FOUND AFTER PRODUCTION:",
              {
                parentRecipeId:
                  numericRecipeId,

                subRecipeId,

                inventoryItemId:
                  ingredientId,

                inventoryLocationId
              }
            );

            visited.delete(
              numericRecipeId
            );

            return false;
          }


          // ==================================================
          // UPDATE LOCAL INVENTORY OBJECT
          // ==================================================

          inventoryItem =
            refreshedInventoryItem;


          inventoryCache[
            `item:${ingredientId}`
          ] =
            refreshedInventoryItem;


          currentPortions =
            Number(
              refreshedInventoryItem.stock_quantity || 0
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
                  numericRecipeId,

                subRecipeId,

                subRecipeName:
                  subRecipe.name,

                requiredPortions,

                stockAfterProduction:
                  currentPortions,

                portionsProduced:
                  shortage,

                inventoryLocationId,

                referenceId
              }
            );

            visited.delete(
              numericRecipeId
            );

            return false;
          }


          console.log(
            "🎉 AUTO SUB-RECIPE PRODUCTION COMPLETE:",
            {
              parentRecipeId:
                numericRecipeId,

              subRecipeId,

              subRecipeName:
                subRecipe.name,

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
        // FINAL STOCK CHECK
        // ====================================================

        if (
          currentPortions <
          requiredPortions
        ) {

          console.error(
            "❌ SUB-RECIPE STOCK STILL INSUFFICIENT:",
            {
              parentRecipeId:
                numericRecipeId,

              subRecipeId,

              subRecipeName:
                subRecipe.name,

              currentPortions,

              requiredPortions,

              inventoryLocationId
            }
          );

          visited.delete(
            numericRecipeId
          );

          return false;
        }


        // ====================================================
        // SUB-RECIPE COST
        //
        // The cost is the cost of ONE PORTION.
        //
        // Prefer the calculated recipe cost because
        // production_recipes is the source of truth.
        // ====================================================

        let subRecipeCost =
          Number(
            subRecipe.calculated_cost_per_unit || 0
          );


        // ====================================================
        // IF COST IS NOT AVAILABLE, CALCULATE IT
        // ====================================================

        if (
          !Number.isFinite(
            subRecipeCost
          ) ||
          subRecipeCost < 0
        ) {

          subRecipeCost = 0;

        }


        // ====================================================
        // CONSUME SUB-RECIPE PORTIONS
        //
        // Example:
        //
        // stock = 1
        // sale  = 1
        //
        // stockAfter = 0
        // ====================================================

        const stockBeforeSale =
          currentPortions;


        const stockAfterSale =
          Number(
            (
              stockBeforeSale -
              requiredPortions
            ).toFixed(4)
          );


        // ====================================================
        // DEDUCT SUB-RECIPE PORTIONS
        // ====================================================

        const subRecipeUpdate =
          await c.env.DB.prepare(`
            UPDATE inventory_items
            SET stock_quantity = ?
            WHERE id = ?
              AND location_id = ?
              AND stock_quantity >= ?
          `)
          .bind(
            stockAfterSale,

            ingredientId,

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
              parentRecipeId:
                numericRecipeId,

              subRecipeId,

              subRecipeName:
                subRecipe.name,

              inventoryItemId:
                ingredientId,

              requiredPortions,

              stockBeforeSale,

              inventoryLocationId,

              referenceId
            }
          );

          visited.delete(
            numericRecipeId
          );

          return false;
        }


        // ====================================================
        // RECORD SUB-RECIPE SALE CONSUMPTION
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

        inventoryCache[
          `item:${ingredientId}`
        ] = {
          ...inventoryItem,

          stock_quantity:
            stockAfterSale,

          avg_cost_per_unit:
            subRecipeCost
        };


        recipeCache[
          `recipe:${subRecipeId}`
        ] = {
          ...subRecipe,

          calculated_cost_per_unit:
            subRecipeCost
        };


        // ====================================================
        // LOG CONSUMPTION
        // ====================================================

        console.log(
          "🔻 SUB-RECIPE CONSUMED:",
          {
            parentRecipeId:
              numericRecipeId,

            parentRecipeName:
              recipe.name,

            subRecipeId,

            subRecipeName:
              subRecipe.name,

            inventoryItemId:
              ingredientId,

            inventoryItemName:
              inventoryItem.name,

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


        continue;
      }


      // ======================================================
      // UNKNOWN INGREDIENT TYPE
      // ======================================================

      console.error(
        "❌ UNKNOWN INGREDIENT TYPE:",
        {
          recipeId:
            numericRecipeId,

          ingredientId,

          ingredientType,

          requiredQty,

          inventoryLocationId
        }
      );

      visited.delete(
        numericRecipeId
      );

      return false;

    }


    // ========================================================
    // SUCCESS
    // ========================================================

    visited.delete(
      numericRecipeId
    );


    console.log(
      "⬅ processRecipe END:",
      {
        recipeId:
          numericRecipeId,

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
        recipeId:
          numericRecipeId,

        multiplier:
          recipeMultiplier,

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


    visited.delete(
      numericRecipeId
    );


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


  // =====================================================
  // 📊 LIMIT
  // =====================================================
  //
  // Default: 200 records from each source
  //
  // Maximum: 500 records from each source
  //
  // This prevents loading the entire
  // expense history into memory.
  //
  // =====================================================

  const requestedLimit =
    Number(
      c.req.query("limit") || 200
    );


  const limit =
    Math.min(
      Math.max(
        Number.isFinite(requestedLimit)
          ? requestedLimit
          : 200,
        1
      ),
      500
    );


  try {

    // =====================================================
    // 🛒 PURCHASES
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

        ORDER BY
          ip.purchased_at DESC

        LIMIT ?

      `)
      .bind(
        inventoryLocationId,
        limit
      )
      .all();


    // =====================================================
    // 🧾 OVERHEAD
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


    // =====================================================
    // 🔀 MERGE
    // =====================================================

    const logs = [

      ...(purchases.results || []),

      ...(overhead.results || [])

    ];


    // =====================================================
    // 📅 SORT LATEST FIRST
    // =====================================================

    logs.sort(
      (a, b) =>
        new Date(b.date) -
        new Date(a.date)
    );


    // =====================================================
    // ✂️ FINAL LIMIT
    // =====================================================
    //
    // Each database query can return
    // up to `limit` records.
    //
    // After merging, restrict the final
    // response to the requested limit.
    //
    // =====================================================

    const finalLogs =
      logs.slice(
        0,
        limit
      );


    // =====================================================
    // ✅ RESPONSE
    // =====================================================

    return c.json({

      success:
        true,

      logs:
        finalLogs,

      limit,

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

   AUTO PRODUCTION FLOW:

   Wastage item
       ↓
   Stock insufficient?
       ↓ YES
   Does item have recipe?
       ↓ YES
   Auto-produce shortage
       ↓
   RAW ingredient
       → deduct (negative stock allowed)
       ↓
   RECIPE ingredient
       → insufficient stock?
           ↓ YES
       recursively auto-produce
============================================================ */

app.post("/inventory/wastage", async (c) => {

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

    // =====================================================
    // INPUT
    // =====================================================

    const body =
      await c.req.json();


    const itemId =
      Number(
        body?.item_id
      );


    const qty =
      Number(
        body?.quantity
      );


    const reason =
      body?.reason ||
      "WASTAGE";


    if (
      !Number.isInteger(itemId) ||
      itemId <= 0
    ) {

      return c.json({
        error: "Invalid item_id"
      }, 400);

    }


    if (
      !Number.isFinite(qty) ||
      qty <= 0
    ) {

      return c.json({
        error: "Invalid quantity"
      }, 400);

    }


    // =====================================================
    // GET INVENTORY ITEM
    // =====================================================

    let item =
      await c.env.DB.prepare(`
        SELECT
          id,
          name,
          recipe_id,
          stock_quantity,
          avg_cost_per_unit,
          unit
        FROM inventory_items
        WHERE id = ?
          AND location_id = ?
          AND is_deleted = 0
        LIMIT 1
      `)
      .bind(
        itemId,
        inventoryLocationId
      )
      .first();


    if (!item) {

      return c.json({
        error: "Item not found"
      }, 404);

    }


    let currentStock =
      Number(
        item.stock_quantity || 0
      );


    let autoProduced =
      false;


    let productionResult =
      null;


    // =====================================================
    // CHECK IF STOCK IS SUFFICIENT
    // =====================================================

    if (
      currentStock < qty
    ) {

      // =================================================
      // SHORTAGE
      // =================================================

      const shortage =
        Number(
          (
            qty -
            currentStock
          ).toFixed(6)
        );


      console.log(
        "🔥 WASTAGE STOCK SHORTAGE:",
        {
          itemId:
            item.id,

          itemName:
            item.name,

          recipeId:
            item.recipe_id,

          currentStock,

          wastageQuantity:
            qty,

          shortage,

          inventoryLocationId
        }
      );


      // =================================================
      // ITEM HAS A RECIPE
      //
      // AUTO-PRODUCE THE SHORTAGE
      // =================================================

      if (item.recipe_id) {

        console.log(
          "🏭 WASTAGE AUTO-PRODUCTION START:",
          {
            itemId:
              item.id,

            itemName:
              item.name,

            recipeId:
              item.recipe_id,

            portionsNeeded:
              shortage,

            inventoryLocationId
          }
        );


        // ===============================================
        // IMPORTANT
        //
        // autoProduceSubRecipe() handles:
        //
        // RAW
        //   → deducts stock
        //   → negative stock allowed
        //
        // RECIPE
        //   → checks stock
        //   → recursively produces shortage
        // ===============================================

        productionResult =
          await autoProduceSubRecipe(

            c.env.DB,

            Number(
              item.recipe_id
            ),

            shortage,

            inventoryLocationId,

            // Reference all auto-production
            // movements to this wastage item
            item.id

          );


        // ===============================================
        // PRODUCTION FAILED
        // ===============================================

        if (
          !productionResult ||
          !productionResult.success
        ) {

          console.error(
            "❌ WASTAGE AUTO-PRODUCTION FAILED:",
            {
              itemId:
                item.id,

              itemName:
                item.name,

              recipeId:
                item.recipe_id,

              shortage,

              productionResult
            }
          );


          return c.json({

            error:
              productionResult?.error ||
              "Auto-production failed",

            auto_produced:
              false,

            production:
              productionResult || null

          }, 400);

        }


        autoProduced =
          true;


        console.log(
          "✅ WASTAGE AUTO-PRODUCTION COMPLETE:",
          {
            itemId:
              item.id,

            itemName:
              item.name,

            recipeId:
              item.recipe_id,

            productionResult
          }
        );


        // =================================================
        // RE-READ ITEM
        //
        // The recursive production has changed stock.
        // Never use the old value.
        // =================================================

        item =
          await c.env.DB.prepare(`
            SELECT
              id,
              name,
              recipe_id,
              stock_quantity,
              avg_cost_per_unit,
              unit
            FROM inventory_items
            WHERE id = ?
              AND location_id = ?
              AND is_deleted = 0
            LIMIT 1
          `)
          .bind(
            itemId,
            inventoryLocationId
          )
          .first();


        if (!item) {

          return c.json({
            error:
              "Item disappeared after auto-production"
          }, 500);

        }


        currentStock =
          Number(
            item.stock_quantity || 0
          );


        console.log(
          "🔄 WASTAGE STOCK AFTER PRODUCTION:",
          {
            itemId:
              item.id,

            itemName:
              item.name,

            currentStock,

            requiredForWastage:
              qty
          }
        );

      }


      // =================================================
      // NO RECIPE
      //
      // Cannot auto-produce a raw item.
      // =================================================

      else {

        return c.json({

          error:
            `Not enough stock for ${item.name}`,

          available:
            currentStock,

          required:
            qty,

          shortage,

          unit:
            item.unit || null,

          auto_produced:
            false,

          message:
            "This item has no production recipe, so it cannot be auto-produced."

        }, 400);

      }

    }


    // =====================================================
    // FINAL STOCK VALIDATION
    //
    // After recursive production there must now be
    // enough stock for wastage.
    // =====================================================

    if (
      currentStock < qty
    ) {

      console.error(
        "❌ WASTAGE STOCK STILL INSUFFICIENT AFTER PRODUCTION:",
        {
          itemId,
          itemName:
            item.name,

          currentStock,

          required:
            qty,

          productionResult
        }
      );


      return c.json({

        error:
          "Auto-production completed but stock is still insufficient",

        available:
          currentStock,

        required:
          qty,

        auto_produced:
          autoProduced,

        production:
          productionResult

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
        ).toFixed(6)
      );


    // =====================================================
    // UPDATE INVENTORY
    //
    // Optimistic stock check prevents accidentally
    // overwriting a newer stock value.
    // =====================================================

    const wastageUpdate =
      await c.env.DB.prepare(`
        UPDATE inventory_items

        SET
          stock_quantity = ?

        WHERE id = ?
          AND location_id = ?
          AND is_deleted = 0
          AND stock_quantity = ?
      `)
      .bind(

        newStock,

        itemId,

        inventoryLocationId,

        currentStock

      )
      .run();


    if (
      !wastageUpdate.meta ||
      Number(
        wastageUpdate.meta.changes || 0
      ) !== 1
    ) {

      return c.json({

        error:
          "Stock changed while processing wastage. Please try again."

      }, 409);

    }


    // =====================================================
    // WASTAGE MOVEMENT
    // =====================================================

    const wastageCost =
      Number(
        item.avg_cost_per_unit || 0
      );


    const wastageMovement =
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
          created_at,
          notes
        )

        VALUES
        (
          ?,
          ?,
          'OUT',
          ?,
          ?,
          ?,
          NULL,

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

        itemId,

        Number(
          qty.toFixed(6)
        ),

        Number(
          wastageCost.toFixed(6)
        ),

        autoProduced
          ? "WASTAGE_AUTO_PRODUCTION"
          : "WASTAGE",

        reason

      )
      .run();


    if (
      !wastageMovement.success
    ) {

      console.error(
        "❌ WASTAGE MOVEMENT FAILED:",
        wastageMovement
      );

    }


    // =====================================================
    // SUCCESS
    // =====================================================

    console.log(
      "🗑️ WASTAGE COMPLETE:",
      {

        itemId,

        itemName:
          item.name,

        quantityWasted:
          qty,

        stockBefore:
          currentStock,

        stockAfter:
          newStock,

        autoProduced,

        inventoryLocationId,

        warnings:
          productionResult?.warnings || []

      }
    );


    return c.json({

      success:
        true,

      item_id:
        itemId,

      item_name:
        item.name,

      quantity_wasted:
        Number(
          qty.toFixed(6)
        ),

      stock_before:
        currentStock,

      final_stock:
        newStock,

      auto_produced:
        autoProduced,

      production:
        productionResult
          ? {
              recipe_id:
                productionResult.recipe_id,

              recipe_name:
                productionResult.recipe_name,

              portions_produced:
                productionResult.portions_produced,

              warnings:
                productionResult.warnings || [],

              has_warnings:
                productionResult.has_warnings || false
            }
          : null,

      inventory_location_id:
        inventoryLocationId

    });

  }


  // =====================================================
  // ERROR
  // =====================================================

  catch (err) {

    console.error(
      "❌ WASTAGE ERROR:",
      {
        error:
          err?.message || err,

        stack:
          err?.stack || null
      }
    );


    return c.json({

      error:
        err?.message ||
        "Server error"

    }, 500);

  }

});

export { processRecipe };
export default app;
