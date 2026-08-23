import { Hono } from "hono";
import { sign, verify } from "hono/jwt";
import { verifyPassword, hashPassword } from "./hash.js";
import { rolePermissions } from "./permissions.js";

const app = new Hono();

// =====================
// LOGO ROUTE
// =====================
app.get("/api/logo/:file", async (c) => {
  let file = c.req.param("file");

  if (file.includes("?")) {
    file = file.split("?")[0];
  }

  console.log("LOGO REQUEST:", file);

  const obj = await c.env.R2_BUCKET.get(file);

  if (!obj) {
    console.log("❌ NOT FOUND:", file);
    return c.text("Not found", 404);
  }

  return new Response(obj.body, {
    headers: {
      "Content-Type": obj.httpMetadata?.contentType || "image/png",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "public, max-age=31536000"
    }
  });
});

// ============================================================
// DEMO DATA CLONER
// Copies Location 12 template into a new demo location.
// Remaps inventory, recipes, recipe ingredients, menu,
// combo_items and addon_items.
// ============================================================

async function cloneDemoData(db, sourceLocationId, targetLocationId) {

  console.log(
    `🚀 Cloning demo data ${sourceLocationId} → ${targetLocationId}`
  );

  // ==========================================================
  // 1. LOAD SOURCE INVENTORY
  // ==========================================================

  const inventoryResult = await db.prepare(`
    SELECT
      id,
      name,
      unit,
      avg_cost_per_unit,
      is_deleted
    FROM inventory_items
    WHERE location_id = ?
      AND is_deleted = 0
    ORDER BY id
  `)
    .bind(sourceLocationId)
    .all();

  const sourceInventory = inventoryResult.results || [];

  const inventoryMap = new Map();

  // ==========================================================
  // 2. CLONE INVENTORY
  // ==========================================================

  for (const item of sourceInventory) {

    // Give demo inventory fresh starting stock.
    let demoStock = 1000;

    const unit = String(item.unit || "").toLowerCase();

    if (
      unit === "g" ||
      unit === "gm" ||
      unit === "ml"
    ) {
      demoStock = 10000;
    }

    if (
      unit === "kg" ||
      unit === "l" ||
      unit === "ltr"
    ) {
      demoStock = 10;
    }

    if (
      unit === "pcs" ||
      unit === "piece" ||
      unit === "pieces"
    ) {
      demoStock = 100;
    }

    const result = await db.prepare(`
      INSERT INTO inventory_items (
        location_id,
        name,
        unit,
        stock_quantity,
        avg_cost_per_unit,
        created_at,
        is_deleted,
        recipe_id
      )
      VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP, 0, NULL)
    `)
      .bind(
        targetLocationId,
        item.name,
        item.unit,
        demoStock,
        item.avg_cost_per_unit ?? 0
      )
      .run();

    const newInventoryId = result.meta.last_row_id;

    inventoryMap.set(
      Number(item.id),
      Number(newInventoryId)
    );
  }

  console.log(
    `✅ Inventory cloned: ${inventoryMap.size}`
  );

  // ==========================================================
  // 3. LOAD SOURCE RECIPES
  // ==========================================================

  const recipeResult = await db.prepare(`
    SELECT
      id,
      name,
      output_quantity,
      output_unit,
      calculated_cost_per_unit,
      created_at,
      recipe_type,
      inventory_item_id
    FROM production_recipes
    WHERE location_id = ?
    ORDER BY id
  `)
    .bind(sourceLocationId)
    .all();

  const sourceRecipes = recipeResult.results || [];

  const recipeMap = new Map();

  // ==========================================================
  // 4. CLONE RECIPES
  // ==========================================================

  for (const recipe of sourceRecipes) {

    let newInventoryItemId = null;

    if (recipe.inventory_item_id != null) {

      newInventoryItemId =
        inventoryMap.get(
          Number(recipe.inventory_item_id)
        ) || null;
    }

    const result = await db.prepare(`
      INSERT INTO production_recipes (
        location_id,
        name,
        output_quantity,
        output_unit,
        calculated_cost_per_unit,
        created_at,
        recipe_type,
        inventory_item_id
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `)
      .bind(
        targetLocationId,
        recipe.name,
        recipe.output_quantity,
        recipe.output_unit,
        recipe.calculated_cost_per_unit ?? 0,
        recipe.created_at || null,
        recipe.recipe_type || "sub",
        newInventoryItemId
      )
      .run();

    const newRecipeId = result.meta.last_row_id;

    recipeMap.set(
      Number(recipe.id),
      Number(newRecipeId)
    );
  }

  console.log(
    `✅ Recipes cloned: ${recipeMap.size}`
  );

  // ==========================================================
  // 5. UPDATE INVENTORY recipe_id
  //
  // Some inventory items may point back to their recipe.
  // ==========================================================

  for (const recipe of sourceRecipes) {

    if (recipe.inventory_item_id == null) {
      continue;
    }

    const newInventoryId =
      inventoryMap.get(
        Number(recipe.inventory_item_id)
      );

    const newRecipeId =
      recipeMap.get(
        Number(recipe.id)
      );

    if (!newInventoryId || !newRecipeId) {
      continue;
    }

    await db.prepare(`
      UPDATE inventory_items
      SET recipe_id = ?
      WHERE id = ?
        AND location_id = ?
    `)
      .bind(
        newRecipeId,
        newInventoryId,
        targetLocationId
      )
      .run();
  }

  // ==========================================================
  // 6. LOAD SOURCE RECIPE INGREDIENTS
  // ==========================================================

  const ingredientResult = await db.prepare(`
    SELECT
      recipe_id,
      ingredient_type,
      ingredient_id,
      quantity_required
    FROM production_ingredients
    WHERE location_id = ?
    ORDER BY id
  `)
    .bind(sourceLocationId)
    .all();

  const sourceIngredients =
    ingredientResult.results || [];

  // ==========================================================
  // 7. CLONE RECIPE INGREDIENTS
  // ==========================================================

  for (const ingredient of sourceIngredients) {

    const newRecipeId =
      recipeMap.get(
        Number(ingredient.recipe_id)
      );

    const newIngredientId =
      inventoryMap.get(
        Number(ingredient.ingredient_id)
      );

    if (!newRecipeId || !newIngredientId) {

      console.warn(
        "⚠️ Could not map recipe ingredient:",
        ingredient
      );

      continue;
    }

    await db.prepare(`
      INSERT INTO production_ingredients (
        location_id,
        recipe_id,
        ingredient_type,
        ingredient_id,
        quantity_required
      )
      VALUES (?, ?, ?, ?, ?)
    `)
      .bind(
        targetLocationId,
        newRecipeId,
        ingredient.ingredient_type,
        newIngredientId,
        ingredient.quantity_required
      )
      .run();
  }

  console.log(
    `✅ Recipe ingredients cloned: ${sourceIngredients.length}`
  );

  // ==========================================================
  // 8. LOAD SOURCE MENU
  // ==========================================================

  const menuResult = await db.prepare(`
    SELECT
      id,
      item_name,
      price,
      is_active,
      created_at,
      recipe_id,
      section,
      combo_items,
      addon_items,
      group_name,
      online_price
    FROM menu_items
    WHERE location_id = ?
    ORDER BY id
  `)
    .bind(sourceLocationId)
    .all();

  const sourceMenu =
    menuResult.results || [];

  const menuMap = new Map();

  // ==========================================================
  // 9. CLONE MENU
  //
  // combo_items/addon_items are temporarily NULL.
  // We remap them after ALL menu IDs exist.
  // ==========================================================

  for (const item of sourceMenu) {

    const newRecipeId =
      item.recipe_id == null
        ? null
        : (
            recipeMap.get(
              Number(item.recipe_id)
            ) || null
          );

    const result = await db.prepare(`
      INSERT INTO menu_items (
        location_id,
        item_name,
        price,
        is_active,
        created_at,
        recipe_id,
        section,
        combo_items,
        addon_items,
        group_name,
        online_price
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)
    `)
      .bind(
        targetLocationId,
        item.item_name,
        item.price,
        item.is_active ?? 1,
        item.created_at || null,
        newRecipeId,
        item.section || null,
        item.group_name || null,
        item.online_price ?? null
      )
      .run();

    const newMenuId = result.meta.last_row_id;

    menuMap.set(
      Number(item.id),
      Number(newMenuId)
    );
  }

  console.log(
    `✅ Menu cloned: ${menuMap.size}`
  );

  // ==========================================================
  // 10. REMAP COMBO + ADDON ITEMS
  // ==========================================================

  for (const item of sourceMenu) {

    const newMenuId =
      menuMap.get(
        Number(item.id)
      );

    if (!newMenuId) {
      continue;
    }

    // --------------------------
    // COMBO ITEMS
    // --------------------------

    let newComboItems = null;

    if (item.combo_items) {

      try {

        const oldCombo =
          JSON.parse(item.combo_items);

        if (Array.isArray(oldCombo)) {

          newComboItems =
            JSON.stringify(
              oldCombo
                .map(id =>
                  menuMap.get(Number(id))
                )
                .filter(Boolean)
            );
        }

      } catch (e) {

        console.warn(
          "⚠️ Invalid combo_items:",
          item.id,
          item.combo_items
        );
      }
    }

    // --------------------------
    // ADDON ITEMS
    // --------------------------

    let newAddonItems = null;

    if (item.addon_items) {

      try {

        const oldAddons =
          JSON.parse(item.addon_items);

        if (Array.isArray(oldAddons)) {

          newAddonItems =
            JSON.stringify(
              oldAddons
                .map(id =>
                  menuMap.get(Number(id))
                )
                .filter(Boolean)
            );
        }

      } catch (e) {

        console.warn(
          "⚠️ Invalid addon_items:",
          item.id,
          item.addon_items
        );
      }
    }

    await db.prepare(`
      UPDATE menu_items
      SET
        combo_items = ?,
        addon_items = ?
      WHERE id = ?
        AND location_id = ?
    `)
      .bind(
        newComboItems,
        newAddonItems,
        newMenuId,
        targetLocationId
      )
      .run();
  }

  console.log(
    `🎉 Demo data cloned successfully for location ${targetLocationId}`
  );

  return {
    inventory: inventoryMap.size,
    recipes: recipeMap.size,
    ingredients: sourceIngredients.length,
    menu: menuMap.size
  };
}

// ============================================================
// 🧹 DELETE DEMO DATA
// Removes only data created by cloneDemoData()
// Used when a DEMO account activates its first license.
// ============================================================

async function deleteDemoData(db, locationId) {

  console.log(
    `🧹 Removing demo data for location ${locationId}`
  );


  // ==========================================================
  // 1. DELETE RECIPE INGREDIENTS
  // ==========================================================
  // Must happen before recipes are deleted.

  const ingredients =
    await db.prepare(`
      DELETE FROM production_ingredients
      WHERE location_id = ?
    `)
    .bind(locationId)
    .run();


  console.log(
    `🧹 Demo recipe ingredients deleted: ${
      ingredients.meta?.changes || 0
    }`
  );


  // ==========================================================
  // 2. DELETE MENU ITEMS
  // ==========================================================

  const menu =
    await db.prepare(`
      DELETE FROM menu_items
      WHERE location_id = ?
    `)
    .bind(locationId)
    .run();


  console.log(
    `🧹 Demo menu items deleted: ${
      menu.meta?.changes || 0
    }`
  );


  // ==========================================================
  // 3. DELETE RECIPES
  // ==========================================================
  // Recipes reference inventory items,
  // so delete recipes before inventory.

  const recipes =
    await db.prepare(`
      DELETE FROM production_recipes
      WHERE location_id = ?
    `)
    .bind(locationId)
    .run();


  console.log(
    `🧹 Demo recipes deleted: ${
      recipes.meta?.changes || 0
    }`
  );


  // ==========================================================
  // 4. DELETE INVENTORY
  // ==========================================================

  const inventory =
    await db.prepare(`
      DELETE FROM inventory_items
      WHERE location_id = ?
    `)
    .bind(locationId)
    .run();


  console.log(
    `🧹 Demo inventory deleted: ${
      inventory.meta?.changes || 0
    }`
  );


  console.log(
    `✅ Demo data completely removed for location ${locationId}`
  );


  return {

    ingredients:
      ingredients.meta?.changes || 0,

    menu:
      menu.meta?.changes || 0,

    recipes:
      recipes.meta?.changes || 0,

    inventory:
      inventory.meta?.changes || 0

  };

}

// =====================
// SIGNUP
// CLEAN FINAL VERSION
// DEMO + PAID + LIFETIME
// =====================

app.post("/signup", async (c) => {

  try {

    // =====================================================
    // REQUEST BODY
    // =====================================================

    const {
      username,
      email,
      password,

      brand_name,
      location_name,

      latitude,
      longitude,

      google_review_url,
      google_map_url,

      logo_url,
      instagram_handle,

      license_key,

      // Explicit demo flag from frontend
      is_demo
    } = await c.req.json();


    // =====================================================
    // BASIC REQUIRED FIELD VALIDATION
    // =====================================================

    if (
      !username ||
      !password ||
      !email ||
      !brand_name ||
      !location_name ||
      latitude === undefined ||
      latitude === null ||
      longitude === undefined ||
      longitude === null
    ) {

      return c.json({
        success: false,
        error: "ALL_REQUIRED_FIELDS_MISSING"
      }, 400);

    }


    // =====================================================
    // NORMALIZE INPUT
    // =====================================================

    const normalizedEmail =
      String(email)
        .trim()
        .toLowerCase();

    const requestedUsername =
      String(username)
        .trim();

    const normalizedUsername =
      requestedUsername;


    // =====================================================
    // BASIC EMPTY CHECKS
    // =====================================================

    if (!normalizedEmail) {

      return c.json({
        success: false,
        error: "EMAIL_REQUIRED"
      }, 400);

    }


    if (!normalizedUsername) {

      return c.json({
        success: false,
        error: "USERNAME_REQUIRED"
      }, 400);

    }


    // =====================================================
    // EMAIL VALIDATION
    // =====================================================

    const emailRegex =
      /^[^\s@]+@[^\s@]+\.[^\s@]+$/;


    if (!emailRegex.test(normalizedEmail)) {

      return c.json({
        success: false,
        error: "INVALID_EMAIL"
      }, 400);

    }


    // =====================================================
    // DETERMINE DEMO MODE
    // =====================================================
    //
    // Frontend now sends:
    //
    //   is_demo: true
    //
    // For backwards compatibility:
    //
    //   no license key = demo
    //
    // Explicit false always means normal registration.
    //
    // =====================================================

    const hasLicenseKey =
      !!String(license_key || "").trim();

    const isDemo =
      is_demo === true ||
      (
        is_demo === undefined &&
        !hasLicenseKey
      );


    // =====================================================
    // INTERNAL ACCOUNT VALUES
    // =====================================================
    //
    // IMPORTANT:
    //
    // Demo users should NEVER store their real email
    // as locations.admin_email.
    //
    // Otherwise:
    //
    //   demo@gmail.com
    //
    // would conflict with an existing real account.
    //
    // We therefore create unique internal demo credentials.
    //
    // The user's entered email is only used to start
    // the demo and is NOT stored as admin_email.
    //
    // =====================================================

    let accountEmail =
      normalizedEmail;

    let accountUsername =
      normalizedUsername;


    if (isDemo) {

      const uniqueId =
        `${Date.now()}_${crypto
          .randomUUID()
          .replace(/-/g, "")
          .substring(0, 8)}`;

      accountEmail =
        `demo_${uniqueId}@demo.foodstop.local`;

      accountUsername =
        `demo_${uniqueId}`;

    }


    // =====================================================
    // DUPLICATE EMAIL CHECK
    // =====================================================
    //
    // ONLY NORMAL / PAID ACCOUNTS USE REAL EMAIL UNIQUENESS.
    //
    // Demo accounts use generated internal emails.
    //
    // =====================================================

    if (!isDemo) {

      const existingEmail =
        await c.env.DB.prepare(`
          SELECT
            id,
            brand_name,
            location_name,
            admin_email,
            location_type
          FROM locations
          WHERE LOWER(admin_email) = ?
          LIMIT 1
        `)
        .bind(accountEmail)
        .first();


      if (existingEmail) {

        return c.json({
          success: false,
          error: "EMAIL_ALREADY_REGISTERED",
          message:
            "An account with this email already exists.",
          location_id:
            existingEmail.id,
          location_name:
            existingEmail.location_name
        }, 409);

      }

    }


    // =====================================================
    // DUPLICATE USERNAME CHECK
    // =====================================================
    //
    // For normal accounts:
    //   User's username must be unique.
    //
    // For demo accounts:
    //   We generated a unique internal username above.
    //
    // =====================================================

    const existingUsername =
      await c.env.DB.prepare(`
        SELECT
          id,
          brand_name,
          location_name,
          admin_username
        FROM locations
        WHERE LOWER(admin_username) = ?
        LIMIT 1
      `)
      .bind(accountUsername.toLowerCase())
      .first();


    if (existingUsername) {

      return c.json({
        success: false,
        error: "USERNAME_ALREADY_REGISTERED",
        message:
          "This username is already registered."
      }, 409);

    }


    // =====================================================
    // HASH PASSWORD
    // =====================================================

    const hashed =
      await hashPassword(password);


    // =====================================================
    // LICENSE VALIDATION
    // =====================================================

    let license = null;


    if (!isDemo) {

      const normalizedLicenseKey =
        String(license_key).trim();


      // ---------------------------------------------------
      // FIND LICENSE
      // ---------------------------------------------------

      license =
        await c.env.DB.prepare(`
          SELECT *
          FROM licenses
          WHERE license_key = ?
          LIMIT 1
        `)
        .bind(normalizedLicenseKey)
        .first();


      // ---------------------------------------------------
      // LICENSE NOT FOUND
      // ---------------------------------------------------

      if (!license) {

        return c.json({
          success: false,
          error: "INVALID_LICENSE_KEY"
        }, 400);

      }


      // ---------------------------------------------------
      // LICENSE ALREADY USED
      // ---------------------------------------------------

      if (Number(license.is_used) === 1) {

        return c.json({
          success: false,
          error: "LICENSE_ALREADY_USED"
        }, 400);

      }


      // ---------------------------------------------------
      // LICENSE STATUS
      // ---------------------------------------------------

      if (
        String(license.status || "")
          .toLowerCase() !== "active"
      ) {

        return c.json({
          success: false,
          error: "LICENSE_INACTIVE"
        }, 400);

      }


      // ---------------------------------------------------
      // LIFETIME CHECK
      // ---------------------------------------------------

      const isLifetime =
        String(
          license.plan_type || ""
        )
          .toLowerCase() === "lifetime";


      // ---------------------------------------------------
      // EXPIRY CHECK
      // ---------------------------------------------------

      if (
        !isLifetime &&
        license.expiry_date
      ) {

        const expiry =
          new Date(
            license.expiry_date
          );


        if (
          Number.isNaN(
            expiry.getTime()
          )
        ) {

          return c.json({
            success: false,
            error: "INVALID_LICENSE_EXPIRY"
          }, 400);

        }


        if (
          expiry < new Date()
        ) {

          return c.json({
            success: false,
            error: "LICENSE_EXPIRED"
          }, 400);

        }

      }

    }


    // =====================================================
    // PLAN EXPIRY
    // =====================================================

    let planExpiry;


    if (isDemo) {

      // ---------------------------------------------------
      // DEMO = 7 DAYS
      // ---------------------------------------------------

      planExpiry =
        new Date(
          Date.now() +
          (7 * 24 * 60 * 60 * 1000)
        );

    } else {

      // ---------------------------------------------------
      // PAID / LIFETIME
      // ---------------------------------------------------

      const isLifetime =
        String(
          license?.plan_type || ""
        )
          .toLowerCase() === "lifetime";


      if (isLifetime) {

        planExpiry =
          new Date(
            "9999-12-31T23:59:59Z"
          );

      } else {

        planExpiry =
          new Date(
            license.expiry_date
          );

      }

    }


    const planExpiryISO =
      planExpiry.toISOString();


    // =====================================================
    // GENERATE LOCATION CODE
    // =====================================================

    let brandCode =
      String(brand_name)
        .replace(/[^a-zA-Z]/g, "")
        .substring(0, 3)
        .toUpperCase();


    let locationCode =
      String(location_name)
        .replace(/[^a-zA-Z]/g, "")
        .substring(0, 3)
        .toUpperCase();


    // =====================================================
    // GUARANTEE 3 CHARACTERS
    // =====================================================

    if (brandCode.length < 3) {

      brandCode =
        (
          brandCode +
          "XXX"
        )
        .substring(0, 3);

    }


    if (locationCode.length < 3) {

      locationCode =
        (
          locationCode +
          "XXX"
        )
        .substring(0, 3);

    }


    const baseCode =
      `${brandCode}-${locationCode}`;


    let finalCode =
      baseCode;

    let counter = 1;


    // =====================================================
    // ENSURE UNIQUE LOCATION CODE
    // =====================================================

    while (true) {

      const existingCode =
        await c.env.DB.prepare(`
          SELECT id
          FROM locations
          WHERE code = ?
          LIMIT 1
        `)
        .bind(finalCode)
        .first();


      if (!existingCode) {
        break;
      }


      finalCode =
        `${baseCode}${counter++}`;

    }


    // =====================================================
    // FORMAT INSTAGRAM
    // =====================================================

    let formattedInstagram =
      null;


    if (instagram_handle) {

      formattedInstagram =
        String(
          instagram_handle
        ).trim();


      if (
        formattedInstagram &&
        !formattedInstagram.startsWith("@")
      ) {

        formattedInstagram =
          "@" +
          formattedInstagram;

      }

    }


    // =====================================================
    // INSERT MAIN LOCATION
    // =====================================================
    //
    // Every signup creates a MAIN location.
    //
    // Demo:
    //   admin_email = generated internal email
    //   admin_username = generated internal username
    //   license_key = NULL
    //
    // Paid:
    //   admin_email = real email
    //   admin_username = requested username
    //   license_key = real license key
    //
    // =====================================================

    let locationRes;


    try {

      locationRes =
        await c.env.DB.prepare(`
          INSERT INTO locations (
            brand_name,
            location_name,
            admin_username,
            admin_email,
            password_hash,
            latitude,
            longitude,
            google_review_url,
            google_map_url,
            code,
            logo_url,
            instagram_handle,
            license_key,
            plan_expiry,
            parent_location_id,
            location_type
          )
          VALUES (
            ?, ?, ?, ?, ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?, NULL, 'MAIN'
          )
        `)
        .bind(
          brand_name,
          location_name,

          // Internal username for demo,
          // real username for paid.
          accountUsername,

          // Internal email for demo,
          // real email for paid.
          accountEmail,

          hashed,

          latitude,
          longitude,

          google_review_url || null,
          google_map_url || null,

          finalCode,

          logo_url || null,

          formattedInstagram || null,

          // Demo never consumes a license.
          isDemo
            ? null
            : String(license_key).trim(),

          planExpiryISO
        )
        .run();


    } catch (err) {

      console.error(
        "❌ Location INSERT failed:",
        err
      );


      // ---------------------------------------------------
      // PAID ACCOUNT EMAIL RACE CONDITION
      // ---------------------------------------------------

      if (
        !isDemo &&
        String(err.message || "")
          .includes(
            "UNIQUE constraint failed: locations.admin_email"
          )
      ) {

        return c.json({
          success: false,
          error: "EMAIL_ALREADY_REGISTERED",
          message:
            "An account with this email already exists."
        }, 409);

      }


      // ---------------------------------------------------
      // USERNAME RACE CONDITION
      // ---------------------------------------------------

      if (
        String(err.message || "")
          .includes(
            "UNIQUE constraint failed: locations.admin_username"
          )
      ) {

        return c.json({
          success: false,
          error: "USERNAME_ALREADY_REGISTERED",
          message:
            "This username is already registered."
        }, 409);

      }


      throw err;

    }


    // =====================================================
    // GET LOCATION ID
    // =====================================================

    const locationId =
      locationRes?.meta?.last_row_id;


    if (!locationId) {

      throw new Error(
        "LOCATION_ID_NOT_CREATED"
      );

    }


    // =====================================================
    // CREATE ADMIN USER
    // =====================================================

    let userRes;


    try {

      userRes =
        await c.env.DB.prepare(`
          INSERT INTO users (
            name,
            role,
            pin,
            location_id,
            is_active
          )
          VALUES (
            ?,
            'admin',
            ?,
            ?,
            1
          )
        `)
        .bind(
          accountUsername,
          hashed,
          locationId
        )
        .run();


    } catch (err) {

      console.error(
        "❌ Admin user INSERT failed:",
        err
      );


      // ---------------------------------------------------
      // CLEAN UP LOCATION IF ADMIN CREATION FAILED
      // ---------------------------------------------------

      try {

        await c.env.DB.prepare(`
          DELETE FROM locations
          WHERE id = ?
        `)
        .bind(locationId)
        .run();

      } catch (cleanupErr) {

        console.error(
          "❌ Failed to cleanup location:",
          cleanupErr
        );

      }


      return c.json({
        success: false,
        error: "ADMIN_USER_CREATION_FAILED",
        message:
          err.message
      }, 500);

    }


    // =====================================================
    // ADMIN USER ID
    // =====================================================

    const adminUserId =
      userRes?.meta?.last_row_id;


    if (!adminUserId) {

      throw new Error(
        "ADMIN_USER_ID_NOT_CREATED"
      );

    }


    // =====================================================
    // DEMO DATA
    // =====================================================
    //
    // Clone Street Feast template:
    //
    // Template location = 12
    // New location      = locationId
    //
    // =====================================================

    let demoData = null;


    if (isDemo) {

      try {

        demoData =
          await cloneDemoData(
            c.env.DB,
            12,
            locationId
          );


      } catch (err) {

        console.error(
          "❌ Demo data cloning failed:",
          err
        );


        return c.json({
          success: false,
          error:
            "DEMO_DATA_CLONE_FAILED",
          location_id:
            locationId,
          message:
            err.message
        }, 500);

      }

    }


    // =====================================================
    // MARK LICENSE USED
    // =====================================================

    if (!isDemo && license) {

      const licenseUpdate =
        await c.env.DB.prepare(`
          UPDATE licenses
          SET
            is_used = 1,
            location_id = ?
          WHERE id = ?
            AND is_used = 0
        `)
        .bind(
          locationId,
          license.id
        )
        .run();


      if (
        !licenseUpdate.meta ||
        licenseUpdate.meta.changes !== 1
      ) {

        console.error(
          "❌ License could not be marked as used"
        );


        return c.json({
          success: false,
          error:
            "LICENSE_ASSIGNMENT_FAILED",
          location_id:
            locationId
        }, 500);

      }

    }


    // =====================================================
    // PERMISSIONS
    // =====================================================

    const permissions =
      rolePermissions["admin"] || [];


    // =====================================================
    // CREATE JWT
    // =====================================================

    const token =
      await sign(
        {
          role: "admin",

          permissions,

          user_id:
            adminUserId,

          user_name:
            accountUsername,

          location_id:
            locationId,

          brand_name:
            brand_name,

          location_name:
            location_name,

          location_code:
            finalCode,

          latitude:
            parseFloat(latitude),

          longitude:
            parseFloat(longitude),

          // MAIN LOCATION
          parent_location_id:
            null,

          location_type:
            "MAIN",

          // PLAN
          is_demo:
            isDemo,

          plan_expiry:
            planExpiryISO,

          // TOKEN EXPIRY
          // 8 hours
          exp:
            Math.floor(
              Date.now() / 1000
            ) +
            (8 * 60 * 60)

        },
        c.env.JWT_SECRET
      );


    // =====================================================
    // SUCCESS
    // =====================================================

    return c.json({

      success: true,

      token,

      user: {

        id:
          adminUserId,

        name:
          accountUsername,

        role:
          "admin",

        permissions

      },


      // ===================================================
      // ACCOUNT
      // ===================================================

      is_demo:
        isDemo,

      plan_expiry:
        planExpiryISO,


      // ===================================================
      // LOCATION
      // ===================================================

      location_id:
        locationId,

      location_code:
        finalCode,

      location_name:
        location_name,

      parent_location_id:
        null,

      location_type:
        "MAIN",


      // ===================================================
      // DEMO DATA
      // ===================================================

      demo_data:
        demoData

    });


  } catch (err) {

    // =====================================================
    // GLOBAL ERROR HANDLER
    // =====================================================

    console.error(
      "❌ SIGNUP ERROR:",
      err
    );


    return c.json({

      success: false,

      error:
        err.message ||
        "SIGNUP_FAILED"

    }, 500);

  }

});

//===================
// LOGIN
// FINAL - OUTLET AWARE
// PLAN EXPIRY + RENEW MODAL
// SHARED / SEPARATE INVENTORY
// =====================

app.post("/login", async (c) => {

  const { username, password } =
    await c.req.json();


  if (!username || !password) {

    return c.json({
      error: "Username and password required"
    }, 400);

  }


  // =========================================================
  // 🔥 FIND LOCATION
  // =========================================================

  const location =
    await c.env.DB.prepare(`
      SELECT
        *
      FROM locations
      WHERE admin_username = ?
      LIMIT 1
    `)
    .bind(username)
    .first();


  if (!location) {

    return c.json({
      error: "Invalid credentials"
    }, 401);

  }


  // =========================================================
  // 🔐 VERIFY PASSWORD
  // =========================================================

  const valid =
    await verifyPassword(
      password,
      location.password_hash
    );


  if (!valid) {

    return c.json({
      error: "Invalid credentials"
    }, 401);

  }


  // =========================================================
  // 🔥 LOCATION CONTEXT
  // =========================================================

  const locationType =
    String(
      location.location_type || "MAIN"
    )
    .trim()
    .toUpperCase();


  const parentLocationId =
    location.parent_location_id || null;


  // =========================================================
  // 🍳 INVENTORY MODE
  //
  // MAIN
  //   Always uses its own inventory.
  //
  // OUTLET + SHARED
  //   Uses MAIN inventory.
  //
  // OUTLET + SEPARATE
  //   Uses its own inventory.
  // =========================================================

  const inventoryMode =
    locationType === "OUTLET"
      ? String(
          location.inventory_mode || "SHARED"
        )
        .trim()
        .toUpperCase()
      : "SHARED";


  const inventoryLocationId =
    locationType === "OUTLET" &&
    inventoryMode === "SHARED" &&
    parentLocationId
      ? parentLocationId
      : location.id;


  // =========================================================
  // 🔥 RESOLVE MAIN ACCOUNT / SUBSCRIPTION OWNER
  //
  // MAIN:
  //   accountLocation = current location
  //
  // OUTLET:
  //   accountLocation = parent MAIN location
  //
  // IMPORTANT:
  // Outlet does NOT need its own license.
  // MAIN owns the subscription.
  // =========================================================

  let accountLocation =
    location;


  if (
    locationType === "OUTLET" &&
    parentLocationId
  ) {

    accountLocation =
      await c.env.DB.prepare(`
        SELECT
          *
        FROM locations
        WHERE id = ?
        LIMIT 1
      `)
      .bind(parentLocationId)
      .first();


    if (!accountLocation) {

      return c.json({

        error:
          "Main account not found"

      }, 500);

    }

  }


  // =========================================================
  // 🔒 PLAN EXPIRY CHECK
  //
  // ALWAYS check MAIN subscription.
  // =========================================================

  const now =
    new Date();


  if (
    accountLocation.plan_expiry &&
    new Date(accountLocation.plan_expiry) < now
  ) {

    return c.json({

      expired: true,

      error:
        "Plan expired",

      message:
        "Please renew your license",

      location_id:
        location.id,

      brand_name:
        location.brand_name,

      location_name:
        location.location_name,

      current_license:
        accountLocation.license_key || null,

      expired_at:
        accountLocation.plan_expiry,

      location_type:
        locationType,

      parent_location_id:
        parentLocationId,

      inventory_mode:
        inventoryMode,

      inventory_location_id:
        inventoryLocationId,

      account_location_id:
        accountLocation.id

    }, 403);

  }


  // =========================================================
  // 🔥 FIND ADMIN USER
  // =========================================================

  let adminUser =
    await c.env.DB.prepare(`
      SELECT *
      FROM users
      WHERE location_id = ?
        AND role = 'admin'
      LIMIT 1
    `)
    .bind(location.id)
    .first();


  // =========================================================
  // 🔥 AUTO CREATE ADMIN
  // =========================================================

  if (!adminUser) {

    const insert =
      await c.env.DB.prepare(`
        INSERT INTO users (
          name,
          role,
          pin,
          location_id,
          is_active
        )
        VALUES (
          ?,
          'admin',
          ?,
          ?,
          1
        )
      `)
      .bind(
        location.admin_username,
        location.password_hash,
        location.id
      )
      .run();


    adminUser = {

      id:
        insert.meta.last_row_id,

      name:
        location.admin_username,

      role:
        "admin"

    };

  }


  // =========================================================
  // 🔥 MARK ACTIVE
  // =========================================================

  await c.env.DB.prepare(`
    UPDATE users
    SET is_active = 1
    WHERE id = ?
  `)
  .bind(adminUser.id)
  .run();


  // =========================================================
  // 🔥 PERMISSIONS
  // =========================================================

  const permissions =
    rolePermissions["admin"] || [];


  // =========================================================
  // 🔥 DEMO FLAG
  //
  // IMPORTANT:
  // NEVER check outlet license_key.
  //
  // MAIN owns the license.
  //
  // MAIN without license:
  //   is_demo = true
  //
  // OUTLET under demo MAIN:
  //   is_demo = true
  //
  // OUTLET under licensed MAIN:
  //   is_demo = false
  // =========================================================

  const isDemo =
    !accountLocation.license_key;


  // =========================================================
  // 🔥 PLAN EXPIRY
  // =========================================================

  const accountPlanExpiry =
    accountLocation.plan_expiry;


  // =========================================================
  // 🔥 PLAN TYPE
  //
  // Read from MAIN license.
  // =========================================================

  let plan =
    "demo";


  if (
    accountLocation.license_key
  ) {

    const license =
      await c.env.DB.prepare(`
        SELECT
          plan_type
        FROM licenses
        WHERE license_key = ?
        LIMIT 1
      `)
      .bind(
        accountLocation.license_key
      )
      .first();


    plan =
      String(
        license?.plan_type || "paid"
      )
      .trim()
      .toLowerCase();

  }


  // =========================================================
  // 🔐 JWT TOKEN
  // =========================================================

  const token =
    await sign(
      {

        role:
          "admin",

        permissions,


        // ======================================
        // USER
        // ======================================

        user_id:
          adminUser.id,

        user_name:
          adminUser.name,


        // ======================================
        // CURRENT LOCATION
        // ======================================

        location_id:
          location.id,

        location_name:
          location.location_name,

        location_code:
          location.code,

        location_type:
          locationType,


        // ======================================
        // PARENT LOCATION
        // ======================================

        parent_location_id:
          parentLocationId,


        // ======================================
        // 🍳 INVENTORY
        // ======================================

        inventory_mode:
          inventoryMode,

        inventory_location_id:
          inventoryLocationId,


        // ======================================
        // SUBSCRIPTION OWNER
        // ======================================

        account_location_id:
          accountLocation.id,

        account_location_name:
          accountLocation.location_name,


        // ======================================
        // BRAND
        // ======================================

        brand_name:
          location.brand_name,

        logo_url:
          location.logo_url,


        // ======================================
        // LOCATION
        // ======================================

        latitude:
          location.latitude,

        longitude:
          location.longitude,


        // ======================================
        // PLAN
        // ======================================

        is_demo:
          isDemo,

        plan:
          plan,

        plan_expiry:
          accountPlanExpiry,


        // ======================================
        // JWT EXPIRY
        // ======================================

        exp:
          Math.floor(
            Date.now() / 1000
          ) + (8 * 60 * 60)

      },
      c.env.JWT_SECRET
    );


  // =========================================================
  // ✅ SUCCESS RESPONSE
  // =========================================================

  return c.json({

    success: true,

    token,


    user: {

      id:
        adminUser.id,

      name:
        adminUser.name,

      role:
        "admin",

      permissions

    },


    // ======================================================
    // LOCATION CONTEXT
    // ======================================================

    location: {

      id:
        location.id,

      name:
        location.location_name,

      code:
        location.code,

      location_type:
        locationType,

      parent_location_id:
        parentLocationId,

      inventory_mode:
        inventoryMode,

      inventory_location_id:
        inventoryLocationId,


      // MAIN account that owns subscription

      account_location_id:
        accountLocation.id,

      account_location_name:
        accountLocation.location_name

    },


    // ======================================================
    // PLAN
    // ======================================================

    is_demo:
      isDemo,

    plan:
      plan,

    plan_expiry:
      accountPlanExpiry

  });

});

// =====================
// LOGOUT
// =====================

app.post("/logout", async (c) => {

  try {

    console.log("🔥 LOGOUT HIT");

    const auth = c.req.header("Authorization");
    console.log("AUTH HEADER:", auth);

    if (!auth) {
      return c.json({ error: "Unauthorized" }, 401);
    }

    const token = auth.replace("Bearer ", "");
    console.log("TOKEN:", token);

    const payload = await verify(token, c.env.JWT_SECRET, {
      alg: "HS256"
    });

    console.log("PAYLOAD:", payload);

    if (!payload) {
      return c.json({ error: "Invalid token" }, 401);
    }

    const userId = payload.user_id;

    // =========================
    // 🔥 SET is_active = 0
    // =========================
    await c.env.DB.prepare(`
      UPDATE users
      SET is_active = 0
      WHERE id = ?
    `)
    .bind(userId)
    .run();

    console.log("✅ USER LOGGED OUT:", userId);

    return c.json({ success: true });

  } catch (e) {

    console.error("❌ Logout error:", e);

    return c.json({ error: "Logout failed" }, 500);
  }
});

// =====================
// AUTHENTICATE (DEBUG VERSION)
// =====================
export async function authenticate(c) {

  console.log("=== AUTH CHECK START ===");
  console.log("SECRET EXISTS:", !!c.env.JWT_SECRET);

  const auth = c.req.header("Authorization");

  if (!auth) {
    console.log("NO AUTH HEADER");
    console.log("=== AUTH CHECK END ===");
    return null;
  }

  if (!auth.startsWith("Bearer ")) {
    console.log("INVALID AUTH FORMAT:", auth);
    console.log("=== AUTH CHECK END ===");
    return null;
  }

  const token = auth.split(" ")[1];

  try {
    const payload = await verify(token, c.env.JWT_SECRET, {
      alg: "HS256"
    });

    console.log("VERIFY SUCCESS:", payload);
    console.log("=== AUTH CHECK END ===");
    return payload;

  } catch (err) {
    console.log("VERIFY FAILED:", err.message);
    console.log("=== AUTH CHECK END ===");
    return null;
  }
}

// =====================
// GET LOCATION
// WITH GST + LANGUAGES
// + OUTLET INVENTORY CONTEXT
// =====================

app.get("/location/get", async (c) => {

  const payload =
    await authenticate(c);

  if (
    !payload ||
    !payload.location_id
  ) {

    return c.json({
      success: false
    }, 401);

  }


  // =====================================================
  // GET LOCATION
  // =====================================================

  const data =
    await c.env.DB.prepare(`
      SELECT

        l.id,
        l.code,
        l.brand_name,
        l.location_name,
        l.logo_url,
        l.latitude,
        l.longitude,
        l.google_review_url,
        l.google_map_url,
        l.languages,

        -- 🔥 LOCATION TYPE
        l.location_type,

        -- 🔥 MAIN PARENT
        l.parent_location_id,

        -- 🍳 INVENTORY MODE
        l.inventory_mode,

        -- 🔐 PIN SECRET
        l.location_secret,

        -- GST
        t.gst_enabled,
        t.gst_rate,
        t.gst_type,
        t.cgst,
        t.sgst,
        t.gst_number,
        t.legal_name,
        t.address AS gst_address

      FROM locations l

      LEFT JOIN location_tax_config t
        ON l.id = t.location_id

      WHERE l.id = ?

      LIMIT 1
    `)
    .bind(payload.location_id)
    .first();


  if (!data) {

    return c.json({
      success: false
    }, 404);

  }


  // =====================================================
  // 🧠 LOCATION TYPE
  // =====================================================

  const locationType =
    String(
      data.location_type || "MAIN"
    )
    .trim()
    .toUpperCase();


  // =====================================================
  // 🍳 INVENTORY MODE
  //
  // MAIN:
  //   always uses itself
  //
  // OUTLET + SHARED:
  //   uses MAIN location
  //
  // OUTLET + SEPARATE:
  //   uses itself
  // =====================================================

  const inventoryMode =
    locationType === "OUTLET"
      ? String(
          data.inventory_mode || "SHARED"
        )
        .trim()
        .toUpperCase()
      : "SHARED";


  const inventoryLocationId =
    locationType === "OUTLET" &&
    inventoryMode === "SHARED" &&
    data.parent_location_id
      ? data.parent_location_id
      : data.id;


  // =====================================================
  // 🧠 GST SAFE DEFAULTS
  // =====================================================

  const gst_enabled =
    data.gst_enabled ? 1 : 0;


  // =====================================================
  // 🌐 SAFE LANGUAGES
  // =====================================================

  let languages = ["en"];


  try {

    if (data.languages) {

      if (
        typeof data.languages === "string"
      ) {

        languages =
          JSON.parse(data.languages);

      } else {

        languages =
          data.languages;

      }

    }

  } catch (e) {

    languages = ["en"];

  }


  // =====================================================
  // 🌐 LANGUAGE VALIDATION
  // =====================================================

  if (!Array.isArray(languages)) {

    languages = ["en"];

  }


  // Always keep English

  if (
    !languages.includes("en")
  ) {

    languages.unshift("en");

  }


  // =====================================================
  // ✅ RESPONSE
  // =====================================================

  return c.json({

    success: true,


    // ===================================================
    // LOCATION
    // ===================================================

    location_id:
      data.id,

    location_code:
      data.code,


    // ===================================================
    // 🔥 LOCATION TYPE
    // ===================================================

    location_type:
      locationType,


    // ===================================================
    // 🔥 PARENT LOCATION
    // ===================================================

    parent_location_id:
      data.parent_location_id || null,


    // ===================================================
    // 🍳 INVENTORY
    // ===================================================

    inventory_mode:
      inventoryMode,

    inventory_location_id:
      inventoryLocationId,


    // ===================================================
    // BRAND
    // ===================================================

    brand_name:
      data.brand_name,


    location_name:
      data.location_name,


    logo_url:
      data.logo_url,


    latitude:
      data.latitude,


    longitude:
      data.longitude,


    google_review_url:
      data.google_review_url,


    google_map_url:
      data.google_map_url,


    // ===================================================
    // 🌐 LANGUAGES
    // ===================================================

    languages,


    // ===================================================
    // 🔐 SECRET
    // ===================================================

    location_secret:
      data.location_secret || null,


    // ===================================================
    // 💰 GST
    // ===================================================

    gst_enabled,

    gst_rate:
      data.gst_rate || 5,

    gst_type:
      data.gst_type || "inclusive",

    cgst:
      data.cgst || 2.5,

    sgst:
      data.sgst || 2.5,

    gst_number:
      data.gst_number || "",

    legal_name:
      data.legal_name || "",

    gst_address:
      data.gst_address || ""

  });

});

// =====================
// UPDATE LOCATION (FULL FLEX)
// =====================
app.post("/location/update", async (c) => {

  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const {
    latitude,
    longitude,
    google_review_url,
    google_map_url,
    logo_url,
    instagram_handle
  } = await c.req.json();

  try {

    // =====================
    // 🖼 HANDLE LOGO DELETE
    // =====================
    if (logo_url) {
      const existing = await c.env.DB.prepare(
        "SELECT logo_url FROM locations WHERE id = ?"
      ).bind(payload.location_id).first();

      if (existing?.logo_url) {
        const oldFile = existing.logo_url.split("/").pop();

        if (oldFile) {
          await c.env.R2_BUCKET.delete(oldFile);
          console.log("Old logo deleted:", oldFile);
        }
      }
    }

    // =====================
    // 📸 FORMAT INSTAGRAM
    // =====================
    let formattedInstagram = null;

    if (instagram_handle) {
      formattedInstagram = instagram_handle
        .replace(/^https?:\/\/(www\.)?instagram\.com\//, "")
        .replace(/\/$/, "")
        .trim();

      if (!formattedInstagram.startsWith("@")) {
        formattedInstagram = "@" + formattedInstagram;
      }
    }

    // =====================
    // 💾 UPDATE (PARTIAL SAFE)
    // =====================
    await c.env.DB.prepare(`
      UPDATE locations
      SET
        latitude = COALESCE(?, latitude),
        longitude = COALESCE(?, longitude),
        google_review_url = COALESCE(?, google_review_url),
        google_map_url = COALESCE(?, google_map_url),
        logo_url = COALESCE(?, logo_url),
        instagram_handle = COALESCE(?, instagram_handle)
      WHERE id = ?
    `)
    .bind(
      latitude ?? null,
      longitude ?? null,
      google_review_url ?? null,
      google_map_url ?? null,
      logo_url ?? null,
      formattedInstagram ?? null,
      payload.location_id
    )
    .run();

    return c.json({ success: true });

  } catch (e) {
    console.error("UPDATE ERROR:", e);
    return c.json({ error: "Update failed" }, 500);
  }
});

// =====================
// UPDATE ACCOUNT (EMAIL / PASSWORD PARTIAL)
// =====================
app.post("/account/update", async (c) => {

  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const { email, newPassword } = await c.req.json();

  // =====================
  // NOTHING TO UPDATE
  // =====================
  if (!email && !newPassword) {
    return c.json({ error: "Nothing to update" }, 400);
  }

  let updates = [];
  let values = [];

  // =====================
  // EMAIL UPDATE
  // =====================
  if (email) {

    const cleanEmail = email.trim().toLowerCase();

    // basic validation
    if (!cleanEmail.includes("@")) {
      return c.json({ error: "Invalid email" }, 400);
    }

    // =====================
    // 🔥 CHECK DUPLICATE EMAIL
    // =====================
    const exists = await c.env.DB.prepare(`
      SELECT id FROM locations 
      WHERE admin_email = ? AND id != ?
    `)
      .bind(cleanEmail, payload.location_id)
      .first();

    if (exists) {
      return c.json({ error: "Email already in use" }, 400);
    }

    updates.push("admin_email = ?");
    values.push(cleanEmail);
  }

  // =====================
  // PASSWORD UPDATE
  // =====================
  if (newPassword) {

    if (newPassword.length < 6) {
      return c.json({ error: "Password must be at least 6 characters" }, 400);
    }

    const newHash = await hashPassword(newPassword);

    updates.push("password_hash = ?");
    values.push(newHash);
  }

  // =====================
  // FINAL QUERY
  // =====================
  const query = `
    UPDATE locations
    SET ${updates.join(", ")}
    WHERE id = ?
  `;

  values.push(payload.location_id);

  await c.env.DB.prepare(query)
    .bind(...values)
    .run();

  return c.json({ success: true });
});

// =====================
// LOGO UPLOAD
// =====================
app.post("/upload-logo", async (c) => {

  const formData = await c.req.formData();
  const file = formData.get("file");

  if (!file) {
    return c.json({ error: "No file uploaded" }, 400);
  }

  if (file.size > 2 * 1024 * 1024) {
    return c.json({ error: "Max 2MB allowed" }, 400);
  }

  // ✅ FIX: get extension safely
  const ext = file.name?.split(".").pop() || "png";

  // ✅ clean structure (future ready)
  const fileName = `logo_${Date.now()}.${ext}`;

  await c.env.R2_BUCKET.put(fileName, file.stream(), {
    httpMetadata: {
      contentType: file.type,
      cacheControl: "public, max-age=31536000"
    }
  });

  const url = `https://pub-6548f60007e94e4196e75696ee2a76e0.r2.dev/${fileName}`;

  return c.json({ url });
});

// =====================
// LICENSE VALIDATE
// FINAL - OUTLET AWARE
// MAIN ACCOUNT OWNS LICENSE
// =====================
app.get("/license/validate", async (c) => {

  const payload = await authenticate(c);

  if (!payload) {
    return c.json({
      valid: false
    }, 401);
  }


  // =====================
  // GET CURRENT LOCATION
  // =====================

  const location =
    await c.env.DB.prepare(`
      SELECT
        id,
        location_name,
        location_type,
        parent_location_id,
        license_key,
        plan_expiry,
        created_at
      FROM locations
      WHERE id = ?
      LIMIT 1
    `)
    .bind(payload.location_id)
    .first();


  if (!location) {

    return c.json({
      valid: false,
      error: "Location not found"
    }, 404);

  }


  // =====================
  // LOCATION TYPE
  // =====================

  const locationType =
    String(
      location.location_type || "MAIN"
    ).toUpperCase();


  const parentLocationId =
    location.parent_location_id || null;


  // =====================================================
  // 🔥 RESOLVE SUBSCRIPTION OWNER
  // =====================================================
  //
  // MAIN:
  //   subscription = itself
  //
  // OUTLET:
  //   subscription = parent MAIN
  //
  // =====================================================

  let accountLocation =
    location;


  if (
    locationType === "OUTLET" &&
    parentLocationId
  ) {

    accountLocation =
      await c.env.DB.prepare(`
        SELECT
          id,
          location_name,
          location_type,
          license_key,
          plan_expiry,
          created_at
        FROM locations
        WHERE id = ?
        LIMIT 1
      `)
      .bind(parentLocationId)
      .first();


    if (!accountLocation) {

      return c.json({

        valid: false,

        error:
          "Main account not found"

      }, 404);

    }

  }


  // =====================
  // 🔒 PLAN EXPIRY
  // =====================

  const now =
    new Date();


  const expiry =
    accountLocation.plan_expiry
      ? new Date(
          accountLocation.plan_expiry
        )
      : null;


  const isValid =
    expiry
      ? expiry > now
      : false;


  // =====================================================
  // 🔥 DEMO FLAG
  // =====================================================
  //
  // IMPORTANT:
  // Check MAIN account license.
  //
  // Never check outlet.license_key.
  // =====================================================

  const isDemo =
    !accountLocation.license_key;


  // =====================================================
  // 🔥 PLAN TYPE
  // =====================================================

  let plan =
    "demo";


  if (
    accountLocation.license_key
  ) {

    const license =
      await c.env.DB.prepare(`
        SELECT
          plan_type,
          status,
          expiry_date
        FROM licenses
        WHERE license_key = ?
        LIMIT 1
      `)
      .bind(
        accountLocation.license_key
      )
      .first();


    if (license) {

      plan =
        String(
          license.plan_type || "paid"
        )
        .trim()
        .toLowerCase();

    }

  }


  // =====================
  // RESPONSE
  // =====================

  return c.json({

    valid:
      isValid,

    is_demo:
      isDemo,

    expiry:
      accountLocation.plan_expiry,

    demo_start:
      accountLocation.created_at,

    plan:


      plan,


    // =========================
    // CURRENT LOCATION
    // =========================

    location_id:
      location.id,

    location_type:
      locationType,

    parent_location_id:
      parentLocationId,


    // =========================
    // SUBSCRIPTION OWNER
    // =========================

    account_location_id:
      accountLocation.id,

    account_location_name:
      accountLocation.location_name,

    has_license:
      !!accountLocation.license_key

  });

});

// =====================
// LICENSE UPDATE
// SUPPORTS:
// ✅ Logged-in users
// ✅ Expired accounts
// ✅ Demo upgrades
// ✅ License renewals
// =====================

app.post("/license/update", async (c) => {

  // =========================
  // 🔐 TRY NORMAL AUTH
  // =========================
  const payload = await authenticate(c);

  // =========================
  // 📥 INPUT
  // =========================
  const {
    license_key,
    username,
    password
  } = await c.req.json();

  let locationId = null;

  // =========================
  // ✅ NORMAL AUTH FLOW
  // =========================
  if (payload?.location_id) {

    locationId = payload.location_id;
  }

  // =========================
  // 🔥 EXPIRED ACCOUNT FLOW
  // =========================
  else {

    if (!username || !password) {

      return c.json({
        error: "Unauthorized"
      }, 401);
    }

    // =========================
    // 🔥 FIND LOCATION
    // =========================
    const location = await c.env.DB.prepare(`
      SELECT *
      FROM locations
      WHERE admin_username = ?
    `)
    .bind(username)
    .first();

    if (!location) {

      return c.json({
        error: "Invalid account"
      }, 401);
    }

    // =========================
    // 🔐 VERIFY PASSWORD
    // =========================
    const valid = await verifyPassword(
      password,
      location.password_hash
    );

    if (!valid) {

      return c.json({
        error: "Invalid password"
      }, 401);
    }

    locationId = location.id;
  }

  // =========================
  // ❌ LICENSE REQUIRED
  // =========================
  if (!license_key) {

    return c.json({
      error: "License key required"
    }, 400);
  }

  // =========================
  // 🔥 GET NEW LICENSE
  // =========================
  const newLicense = await c.env.DB.prepare(`
    SELECT *
    FROM licenses
    WHERE license_key = ?
  `)
  .bind(license_key)
  .first();

  if (!newLicense) {

    return c.json({
      error: "Invalid license key"
    }, 400);
  }

  // =========================
  // 🔒 LICENSE ALREADY USED
  // =========================
  if (
    newLicense.is_used &&
    newLicense.location_id !== locationId
  ) {

    return c.json({
      error: "License already used"
    }, 400);
  }

  // =========================
  // ❌ INACTIVE LICENSE
  // =========================
  if (newLicense.status !== "active") {

    return c.json({
      error: "License inactive"
    }, 400);
  }

  const now = new Date();

  // =========================
  // 🔥 LIFETIME CHECK
  // =========================
  const isLifetime =
    newLicense.plan_type &&
    newLicense.plan_type.toLowerCase() === "lifetime";

  // =========================
  // ❌ EXPIRED LICENSE
  // =========================
  if (
    !isLifetime &&
    new Date(newLicense.expiry_date) < now
  ) {

    return c.json({
      error: "License expired"
    }, 400);
  }

  // =========================
  // 🔥 CALCULATE PLAN EXPIRY
  // =========================
  let planExpiry;

  if (isLifetime) {

    // lifetime expiry
    planExpiry =
      new Date("9999-12-31T23:59:59Z");
  }
  else {

    // normal expiry
    planExpiry =
      new Date(newLicense.expiry_date);
  }

  const planExpiryISO =
    planExpiry.toISOString();

  // =========================
  // 🔥 GET OLD LICENSE
  // =========================
  const location =
    await c.env.DB.prepare(`
      SELECT license_key
      FROM locations
      WHERE id = ?
    `)
    .bind(locationId)
    .first();

  const oldLicenseKey =
    location?.license_key || null;


  // =========================================================
  // 🔥 DETECT DEMO ACCOUNT
  // =========================================================
  //
  // Demo accounts have NO license_key.
  //
  // Therefore:
  //
  // oldLicenseKey === null
  //        ↓
  // this is DEMO → PAID activation
  //
  // Existing paid accounts have a license_key,
  // so their data will NOT be deleted.
  //
  // =========================================================

  const wasDemo =
    !oldLicenseKey;


  // =========================================================
  // 🔄 FREE OLD LICENSE
  // =========================================================
  //
  // Only applicable when replacing an existing license.
  //
  // Demo accounts have no old license, so nothing happens.
  //
  // =========================================================

  if (
    oldLicenseKey &&
    oldLicenseKey !== license_key
  ) {

    await c.env.DB.prepare(`
      UPDATE licenses
      SET
        is_used = 0,
        location_id = NULL
      WHERE license_key = ?
    `)
    .bind(oldLicenseKey)
    .run();
  }


  // =========================================================
  // 🔥 UPDATE LOCATION
  // =========================================================

  await c.env.DB.prepare(`
    UPDATE locations
    SET
      license_key = ?,
      plan_expiry = ?
    WHERE id = ?
  `)
  .bind(
    license_key,
    planExpiryISO,
    locationId
  )
  .run();


  // =========================================================
  // 🔥 MARK NEW LICENSE USED
  // =========================================================

  await c.env.DB.prepare(`
    UPDATE licenses
    SET
      is_used = 1,
      location_id = ?
    WHERE license_key = ?
  `)
  .bind(
    locationId,
    license_key
  )
  .run();


  // =========================================================
  // 🧹 DELETE DEMO DATA
  // =========================================================
  //
  // ONLY runs when:
  //
  //     DEMO → PAID
  //
  // It does NOT run for:
  //
  //     PAID → RENEWAL
  //     PAID → NEW LICENSE
  //     PAID → LIFETIME
  //
  // The demo signup cloned:
  //
  //     inventory_items
  //     production_recipes
  //     production_ingredients
  //     menu_items
  //
  // So remove exactly those records for this location.
  //
  // =========================================================

  if (wasDemo) {

    console.log(
      `🧹 DEMO → PAID: deleting demo data for location ${locationId}`
    );


    // =======================================================
    // 1. DELETE RECIPE INGREDIENTS
    // =======================================================
    //
    // Must happen before recipes/inventory.
    //
    await c.env.DB.prepare(`
      DELETE FROM production_ingredients
      WHERE location_id = ?
    `)
    .bind(locationId)
    .run();


    // =======================================================
    // 2. DELETE MENU ITEMS
    // =======================================================
    //
    // Menu references recipes.
    //
    await c.env.DB.prepare(`
      DELETE FROM menu_items
      WHERE location_id = ?
    `)
    .bind(locationId)
    .run();


    // =======================================================
    // 3. DELETE PRODUCTION RECIPES
    // =======================================================

    await c.env.DB.prepare(`
      DELETE FROM production_recipes
      WHERE location_id = ?
    `)
    .bind(locationId)
    .run();


    // =======================================================
    // 4. DELETE INVENTORY
    // =======================================================

    await c.env.DB.prepare(`
      DELETE FROM inventory_items
      WHERE location_id = ?
    `)
    .bind(locationId)
    .run();


    console.log(
      `✅ Demo data deleted successfully for location ${locationId}`
    );
  }


  // =========================
  // ✅ RESPONSE
  // =========================
  return c.json({
    success: true,
    plan_expiry: planExpiryISO
  });
});

// =====================
// UPDATE LOCATION LANGUAGES
// =====================
app.post("/location/update-languages", async (c) => {

  // 🔐 AUTH
  const payload = await authenticate(c);

  if (!payload || !payload.location_id) {
    return c.json({ success: false }, 401);
  }

  // 📥 INPUT
  const body = await c.req.json();
  let { languages } = body;

  // =====================
  // ❌ VALIDATION
  // =====================
  if (!Array.isArray(languages) || languages.length === 0) {
    return c.json({ success: false, error: "Invalid languages" }, 400);
  }

  // =====================
  // 🧹 CLEAN INPUT
  // =====================
  languages = languages
    .map(l => String(l).toLowerCase().trim())
    .filter(Boolean);

  // remove duplicates
  languages = [...new Set(languages)];

  // =====================
  // 🇬🇧 ENSURE ENGLISH
  // =====================
  if (!languages.includes("en")) {
    languages.unshift("en");
  }

  // =====================
  // 🚫 OPTIONAL: LIMIT LANG COUNT (SAFETY)
  // =====================
  if (languages.length > 10) {
    return c.json({
      success: false,
      error: "Too many languages selected"
    }, 400);
  }

  // =====================
  // 💾 SAVE TO DB
  // =====================
  await c.env.DB.prepare(`
    UPDATE locations
    SET languages = ?
    WHERE id = ?
  `)
  .bind(JSON.stringify(languages), payload.location_id)
  .run();

  // =====================
  // ✅ RESPONSE
  // =====================
  return c.json({
    success: true,
    languages
  });

});

export default app;

