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


async function autoProduceSubRecipe(
  db,
  recipeId,
  qtyNeeded,
  inventoryLocationId
) {

  try {

    // ===================================
    // VALIDATE INVENTORY LOCATION
    // ===================================

    if (!inventoryLocationId) {

      return {
        success: false,
        error: "INVENTORY_LOCATION_NOT_CONFIGURED"
      };

    }


    // ===================================
    // GET RECIPE INGREDIENTS
    // ===================================

    const ingredients =
      await db.prepare(`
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


    if (
      !ingredients.results ||
      !ingredients.results.length
    ) {

      return {
        success: false,
        error: "NO_INGREDIENTS"
      };

    }


    // ===================================
    // DEDUCT RAW INGREDIENTS
    // ===================================

    for (
      const ing of
      ingredients.results
    ) {

      const requiredQty =
        Number(
          ing.quantity_required
        ) *
        Number(qtyNeeded);


      // ===================================
      // GET STOCK ITEM
      // ===================================

      const stockItem =
        await db.prepare(`
          SELECT *
          FROM inventory_items
          WHERE id = ?
            AND location_id = ?
            AND is_deleted = 0
        `)
        .bind(
          ing.item_id,
          inventoryLocationId
        )
        .first();


      if (!stockItem) {

        return {
          success: false,
          error:
            `Missing ingredient ${ing.item_id}`
        };

      }


      // ===================================
      // CURRENT STOCK
      // ===================================

      const currentStock =
        Number(
          stockItem.stock_quantity || 0
        );


      if (
        currentStock <
        requiredQty
      ) {

        return {
          success: false,
          error:
            `Insufficient ${stockItem.name}`
        };

      }


      // ===================================
      // NEW STOCK
      // ===================================

      const newStock =
        Number(
          (
            currentStock -
            requiredQty
          ).toFixed(4)
        );


      // ===================================
      // DEDUCT INGREDIENT
      // ===================================

      await db.prepare(`
        UPDATE inventory_items
        SET stock_quantity = ?
        WHERE id = ?
          AND location_id = ?
          AND is_deleted = 0
      `)
      .bind(
        newStock,
        ing.item_id,
        inventoryLocationId
      )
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
        AND location_id = ?
        AND is_deleted = 0
    `)
    .bind(
      qtyNeeded,
      recipeId,
      inventoryLocationId
    )
    .run();


    // ===================================
    // SUCCESS
    // ===================================

    return {
      success: true,
      inventory_location_id:
        inventoryLocationId
    };


  }
  catch (err) {

    console.error(
      "❌ autoProduceSubRecipe error:",
      err
    );


    return {
      success: false,
      error:
        err.message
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
   RECURSIVE DEDUCTION ENGINE
   SHARED / SEPARATE INVENTORY AWARE

   - Production: Explode into RAW
   - Sale: Deduct Sub Recipe Stock
   - Negative stock allowed
   - Movement logged
   - Inventory always follows inventoryLocationId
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
      inventoryLocationId
    }
  );


  // ==========================================================
  // VALIDATE INVENTORY LOCATION
  // ==========================================================

  if (!inventoryLocationId) {

    console.error(
      "❌ Inventory location not configured"
    );

    return false;

  }


  try {

    // ========================================================
    // CIRCULAR PROTECTION
    // ========================================================

    if (
      visited.has(recipeId)
    ) {

      console.warn(
        "⚠ Circular recipe detected:",
        recipeId
      );

      return true;

    }


    visited.add(recipeId);


    // ========================================================
    // GET INGREDIENTS
    // ========================================================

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


    if (
      !ingredients?.results?.length
    ) {

      visited.delete(
        recipeId
      );

      return true;

    }


    // ========================================================
    // PROCESS INGREDIENTS
    // ========================================================

    for (
      const ing of
      ingredients.results
    ) {

      const requiredQty =
        Number(
          ing.quantity_required || 0
        ) *
        Number(
          multiplier || 0
        );


      if (
        !isFinite(requiredQty) ||
        requiredQty <= 0
      ) {

        continue;

      }


      // ======================================================
      // RAW INGREDIENT
      // ======================================================

      if (
        ing.ingredient_type === "raw"
      ) {

        let raw =
          inventoryCache[
            ing.ingredient_id
          ];


        // ----------------------------------------------------
        // CACHE RAW INVENTORY
        // ----------------------------------------------------

        if (!raw) {

          raw =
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
            `)
            .bind(
              ing.ingredient_id,
              inventoryLocationId
            )
            .first();


          inventoryCache[
            ing.ingredient_id
          ] = raw;

        }


        if (!raw) {

          continue;

        }


        const unitCost =
          Number(
            raw.avg_cost_per_unit || 0
          );


        // ----------------------------------------------------
        // DEDUCT RAW INVENTORY
        // ----------------------------------------------------

        await c.env.DB.prepare(`
          UPDATE inventory_items
          SET
            stock_quantity =
              ROUND(
                stock_quantity - ?,
                4
              )
          WHERE id = ?
            AND location_id = ?
            AND is_deleted = 0
        `)
        .bind(
          requiredQty,
          ing.ingredient_id,
          inventoryLocationId
        )
        .run();


        // ----------------------------------------------------
        // MOVEMENT LOG
        // ----------------------------------------------------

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
          ing.ingredient_id,
          Number(
            requiredQty.toFixed(4)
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
            ingredientId:
              ing.ingredient_id,

            requiredQty,

            unitCost,

            inventoryLocationId
          }
        );

      }


      // ======================================================
      // SUB RECIPE
      // ======================================================

      else if (
        ing.ingredient_type === "recipe"
      ) {

        let subRecipe =
          recipeCache[
            ing.ingredient_id
          ];


        // ----------------------------------------------------
        // CACHE SUB RECIPE
        // ----------------------------------------------------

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
              inventoryLocationId
            )
            .first();


          recipeCache[
            ing.ingredient_id
          ] = subRecipe;

        }


        if (
          !subRecipe ||
          !subRecipe.inventory_item_id
        ) {

          continue;

        }


        // ----------------------------------------------------
        // GET CURRENT STOCK
        // ----------------------------------------------------

        const inv =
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
            subRecipe.inventory_item_id,
            inventoryLocationId
          )
          .first();


        let currentStock =
          Number(
            inv?.stock_quantity || 0
          );


        let currentAvgCost =
          Number(
            inv?.avg_cost_per_unit || 0
          );


        // ----------------------------------------------------
        // AUTO PRODUCE SHORTAGE
        // ----------------------------------------------------

        if (
          currentStock <
          requiredQty
        ) {

          const shortage =
            requiredQty -
            currentStock;


          const outputQty =
            Number(
              subRecipe.output_quantity || 1
            );


          // --------------------------------------------------
          // PRODUCE FULL BATCHES
          // --------------------------------------------------

          const batchesNeeded =
            Math.ceil(
              shortage /
              outputQty
            );


          const produceAmount =
            batchesNeeded *
            outputQty;


          const productionMultiplier =
            produceAmount /
            outputQty;


          console.log(
            "🏭 AUTO PRODUCING:",
            {
              recipeId:
                ing.ingredient_id,

              shortage,

              produceAmount,

              batchesNeeded,

              inventoryLocationId
            }
          );


          // --------------------------------------------------
          // RECURSIVELY PRODUCE FROM RAW
          // --------------------------------------------------

          await processRecipe(
            c,

            ing.ingredient_id,

            inventoryLocationId,

            productionMultiplier,

            "PRODUCTION",

            referenceId,

            visited,

            inventoryCache,

            recipeCache
          );


          // --------------------------------------------------
          // GET UPDATED RECIPE COST
          // --------------------------------------------------

          const recipeCost =
            await c.env.DB.prepare(`
              SELECT
                calculated_cost_per_unit
              FROM production_recipes
              WHERE id = ?
                AND location_id = ?
            `)
            .bind(
              ing.ingredient_id,
              inventoryLocationId
            )
            .first();


          const producedUnitCost =
            Number(
              recipeCost?.calculated_cost_per_unit ||
              0
            );


          // --------------------------------------------------
          // NEW STOCK
          // --------------------------------------------------

          const newStock =
            Number(
              (
                currentStock +
                produceAmount
              ).toFixed(4)
            );


          // --------------------------------------------------
          // WEIGHTED AVG COST
          // --------------------------------------------------

          let newAvgCost =
            0;


          if (
            currentStock <= 0
          ) {

            newAvgCost =
              producedUnitCost;

          }
          else {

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
              ) /
              newStock;

          }


          newAvgCost =
            Number(
              newAvgCost.toFixed(6)
            );


          // --------------------------------------------------
          // UPDATE INVENTORY
          // --------------------------------------------------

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
            subRecipe.inventory_item_id,
            inventoryLocationId
          )
          .run();


          // --------------------------------------------------
          // PRODUCTION MOVEMENT
          // --------------------------------------------------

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
            subRecipe.inventory_item_id,
            Number(
              produceAmount.toFixed(4)
            ),
            Number(
              producedUnitCost.toFixed(6)
            ),
            referenceId
          )
          .run();


          currentStock =
            newStock;


          currentAvgCost =
            newAvgCost;


          console.log(
            "✅ AUTO PRODUCTION COMPLETE:",
            {
              recipeId:
                ing.ingredient_id,

              produceAmount,

              newStock,

              newAvgCost,

              inventoryLocationId
            }
          );

        }


        // ----------------------------------------------------
        // DEDUCT SUB RECIPE STOCK
        // ----------------------------------------------------

        await c.env.DB.prepare(`
          UPDATE inventory_items
          SET
            stock_quantity =
              ROUND(
                stock_quantity - ?,
                4
              )
          WHERE id = ?
            AND location_id = ?
            AND is_deleted = 0
        `)
        .bind(
          requiredQty,
          subRecipe.inventory_item_id,
          inventoryLocationId
        )
        .run();


        // ----------------------------------------------------
        // MOVEMENT LOG
        // ----------------------------------------------------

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
            requiredQty.toFixed(4)
          ),
          Number(
            currentAvgCost.toFixed(6)
          ),
          referenceType,
          referenceId
        )
        .run();


        console.log(
          "🔻 SUB recipe deducted:",
          {
            recipeId:
              ing.ingredient_id,

            requiredQty,

            inventoryLocationId
          }
        );

      }

    }


    // ========================================================
    // CLEAN VISITED
    // ========================================================

    visited.delete(
      recipeId
    );


    console.log(
      "⬅ processRecipe END:",
      {
        recipeId,
        inventoryLocationId
      }
    );


    return true;


  }
  catch (err) {

    console.error(
      "🔥 processRecipe crash:",
      err
    );


    return false;

  }

}

/* ============================================================
   PRODUCE BATCH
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
