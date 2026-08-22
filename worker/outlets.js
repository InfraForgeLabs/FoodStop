import { Hono } from "hono";
import { authenticate } from "./auth.js";
import { hashPassword } from "./hash.js";

const app = new Hono();


// ============================================================
// OUTLETS
//
// MAIN
//   parent_location_id = NULL
//   location_type      = MAIN
//
// OUTLET
//   parent_location_id = MAIN ID
//   location_type      = OUTLET
//
// inventory_mode
//   SHARED   = uses MAIN inventory/purchases/food-cost
//   SEPARATE = uses its own inventory/purchases/food-cost
//
// Maximum 3 outlets per MAIN.
// Only Business + Lifetime can create outlets.
// ============================================================


// ============================================================
// GET MAIN PARENT
// ============================================================

async function getParentLocation(db, locationId) {

  if (!locationId) {
    return null;
  }

  const location = await db.prepare(`
    SELECT
      id,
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
      location_type,
      inventory_mode
    FROM locations
    WHERE id = ?
    LIMIT 1
  `)
  .bind(locationId)
  .first();


  if (!location) {
    return null;
  }


  // MAIN
  if (!location.parent_location_id) {
    return location;
  }


  // OUTLET → resolve MAIN
  const parent = await db.prepare(`
    SELECT
      id,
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
      location_type,
      inventory_mode
    FROM locations
    WHERE id = ?
    LIMIT 1
  `)
  .bind(location.parent_location_id)
  .first();


  return parent || null;
}


// ============================================================
// GET PLAN FROM MAIN
// ============================================================

async function getParentPlan(db, parentLocation) {

  if (!parentLocation) {
    return "demo";
  }


  if (!parentLocation.license_key) {
    return "demo";
  }


  const license = await db.prepare(`
    SELECT plan_type
    FROM licenses
    WHERE license_key = ?
    LIMIT 1
  `)
  .bind(parentLocation.license_key)
  .first();


  return String(
    license?.plan_type || "paid"
  )
    .trim()
    .toLowerCase();
}


// ============================================================
// GET /api/outlets
// ============================================================

app.get("/outlets", async (c) => {

  const payload = await authenticate(c);

  if (!payload) {

    return c.json({
      success: false,
      error: "Unauthorized"
    }, 401);

  }


  try {

    const currentLocationId =
      payload.location_id;


    if (!currentLocationId) {

      return c.json({
        success: false,
        error: "Invalid location"
      }, 400);

    }


    const parent =
      await getParentLocation(
        c.env.DB,
        currentLocationId
      );


    if (!parent) {

      return c.json({
        success: false,
        error: "Parent location not found"
      }, 404);

    }


    const result =
      await c.env.DB.prepare(`
        SELECT
          id,
          location_name,
          code,
          parent_location_id,
          location_type,
          inventory_mode,
          latitude,
          longitude
        FROM locations
        WHERE parent_location_id = ?
          AND location_type = 'OUTLET'
        ORDER BY id ASC
      `)
      .bind(parent.id)
      .all();


    return c.json({

      success: true,

      parent: {
        id: parent.id,
        location_name: parent.location_name,
        code: parent.code
      },

      outlets:
        result.results || []

    });


  } catch (err) {

    console.error(
      "GET /outlets error:",
      err
    );


    return c.json({
      success: false,
      error: "Failed to load outlets"
    }, 500);

  }

});


// ============================================================
// POST /api/outlets/add
// ============================================================

app.post("/outlets/add", async (c) => {

  const payload =
    await authenticate(c);


  if (!payload) {

    return c.json({
      success: false,
      error: "Unauthorized"
    }, 401);

  }


  try {

    // ========================================================
    // INPUT
    // ========================================================

    const body =
      await c.req.json();


    const locationName =
      String(
        body?.location_name || ""
      ).trim();


    const locationCode =
      String(
        body?.location_code || ""
      )
      .trim()
      .toUpperCase();


    const username =
      String(
        body?.username || ""
      ).trim();


    const password =
      String(
        body?.password || ""
      );


    const inventoryMode =
      String(
        body?.inventory_mode || "SHARED"
      )
      .trim()
      .toUpperCase();


    // ========================================================
    // VALIDATION
    // ========================================================

    if (!locationName) {

      return c.json({
        success: false,
        error: "Outlet name is required"
      }, 400);

    }


    if (!locationCode) {

      return c.json({
        success: false,
        error: "Outlet code is required"
      }, 400);

    }


    if (!username) {

      return c.json({
        success: false,
        error: "Outlet username is required"
      }, 400);

    }


    if (!/^[a-zA-Z0-9._-]+$/.test(username)) {

      return c.json({
        success: false,
        error:
          "Username can contain letters, numbers, dots, underscores and hyphens."
      }, 400);

    }


    if (!password || password.length < 6) {

      return c.json({
        success: false,
        error:
          "Outlet password must be at least 6 characters."
      }, 400);

    }


    if (
      inventoryMode !== "SHARED" &&
      inventoryMode !== "SEPARATE"
    ) {

      return c.json({
        success: false,
        error:
          "Invalid inventory mode."
      }, 400);

    }


    // ========================================================
    // AUTH LOCATION
    // ========================================================

    const currentLocationId =
      payload.location_id;


    if (!currentLocationId) {

      return c.json({
        success: false,
        error: "Invalid location"
      }, 400);

    }


    // ========================================================
    // RESOLVE MAIN
    // ========================================================

    const parent =
      await getParentLocation(
        c.env.DB,
        currentLocationId
      );


    if (!parent) {

      return c.json({
        success: false,
        error: "Parent location not found"
      }, 404);

    }


    // ========================================================
    // ONLY MAIN CAN CREATE OUTLETS
    // ========================================================

    if (
      String(
        parent.location_type || "MAIN"
      ).toUpperCase() !== "MAIN"
    ) {

      return c.json({
        success: false,
        error: "Invalid parent location"
      }, 400);

    }


    // ========================================================
    // PLAN CHECK
    // ========================================================

    const plan =
      await getParentPlan(
        c.env.DB,
        parent
      );


    const allowed =
      plan === "business" ||
      plan === "lifetime";


    if (!allowed) {

      return c.json({

        success: false,

        error:
          "Multiple outlets are available only on Business and Lifetime plans.",

        upgrade_required: true,

        plan

      }, 403);

    }


    // ========================================================
    // PLAN EXPIRY
    // ========================================================

    if (
      parent.plan_expiry &&
      new Date(parent.plan_expiry) < new Date()
    ) {

      return c.json({

        success: false,

        error:
          "Your plan has expired. Please renew your license.",

        upgrade_required: true,

        plan

      }, 403);

    }


    // ========================================================
    // MAXIMUM 3 OUTLETS
    // ========================================================

    const outletCount =
      await c.env.DB.prepare(`
        SELECT COUNT(*) AS count
        FROM locations
        WHERE parent_location_id = ?
          AND location_type = 'OUTLET'
      `)
      .bind(parent.id)
      .first();


    const currentOutletCount =
      Number(
        outletCount?.count || 0
      );


    if (currentOutletCount >= 3) {

      return c.json({

        success: false,

        error:
          "You can have a maximum of 3 outlets on this account.",

        limit_reached: true,

        max_outlets: 3,

        current_outlets:
          currentOutletCount

      }, 403);

    }

    // ========================================================
    // NORMALIZE CODE
    // ========================================================

    const cleanCode =
      locationCode
        .replace(/[^A-Z0-9-]/g, "")
        .trim();


    if (!cleanCode) {

      return c.json({
        success: false,
        error: "Invalid outlet code"
      }, 400);

    }


    // ========================================================
    // UNIQUE CODE
    // ========================================================

    const existingCode =
      await c.env.DB.prepare(`
        SELECT id
        FROM locations
        WHERE code = ?
        LIMIT 1
      `)
      .bind(cleanCode)
      .first();


    if (existingCode) {

      return c.json({

        success: false,

        error:
          "This outlet code is already in use."

      }, 409);

    }


    // ========================================================
    // DUPLICATE OUTLET NAME
    // ========================================================

    const existingName =
      await c.env.DB.prepare(`
        SELECT id
        FROM locations
        WHERE parent_location_id = ?
          AND location_type = 'OUTLET'
          AND LOWER(location_name) = LOWER(?)
        LIMIT 1
      `)
      .bind(
        parent.id,
        locationName
      )
      .first();


    if (existingName) {

      return c.json({

        success: false,

        error:
          "An outlet with this name already exists."

      }, 409);

    }


    // ========================================================
    // USERNAME MUST BE UNIQUE
    // ========================================================

    const existingUsername =
      await c.env.DB.prepare(`
        SELECT id
        FROM locations
        WHERE LOWER(admin_username) = LOWER(?)
        LIMIT 1
      `)
      .bind(username)
      .first();


    if (existingUsername) {

      return c.json({

        success: false,

        error:
          "This username is already in use."

      }, 409);

    }


    // ========================================================
    // HASH OUTLET PASSWORD
    // ========================================================

    const hashedPassword =
      await hashPassword(password);


    // ========================================================
    // CREATE OUTLET
    // ========================================================

    const result =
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
          location_type,
          inventory_mode
        )
        VALUES (
          ?,
          ?,
          ?,
          ?,
          ?,
          ?,
          ?,
          ?,
          ?,
          ?,
          ?,
          ?,
          NULL,
          ?,
          ?,
          'OUTLET',
          ?
        )
      `)
      .bind(

        // Parent brand
        parent.brand_name,

        // Outlet
        locationName,

        // Outlet username
        username,

        // No separate email yet
        null,

        // Outlet password
        hashedPassword,

        // Use parent coordinates initially
        parent.latitude || null,

        parent.longitude || null,

        // Parent review URL initially
        parent.google_review_url || null,

        // Parent map URL initially
        parent.google_map_url || null,

        // Outlet code
        cleanCode,

        // Parent logo
        parent.logo_url || null,

        // Parent Instagram
        parent.instagram_handle || null,

        // Outlet uses parent's expiry
        parent.plan_expiry || null,

        // Parent ID
        parent.id,

        // SHARED / SEPARATE
        inventoryMode

      )
      .run();


    const outletId =
      result.meta.last_row_id;


    // ========================================================
    // RESPONSE
    // ========================================================

    return c.json({

      success: true,

      message:
        "Outlet created successfully.",

      outlet: {

        id:
          outletId,

        location_name:
          locationName,

        location_code:
          cleanCode,

        username,

        parent_location_id:
          parent.id,

        location_type:
          "OUTLET",

        inventory_mode:
          inventoryMode,

        inventory_location_id:
          inventoryMode === "SHARED"
            ? parent.id
            : outletId

      }

    });


  } catch (err) {

    console.error(
      "POST /outlets/add error:",
      err
    );


    return c.json({

      success: false,

      error:
        err?.message ||
        "Failed to create outlet"

    }, 500);

  }

});


export default app;
