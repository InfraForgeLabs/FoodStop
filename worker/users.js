import { Hono } from "hono";
import { authenticate } from "./auth.js";
import { hashPassword, verifyPassword } from "./hash.js";
import { sign } from "hono/jwt";
import { rolePermissions } from "./permissions.js"; // ✅ NEW

const app = new Hono();

// =====================
// LIST USERS
// CURRENT OUTLET ONLY
// =====================
app.get("/admin/users/list", async (c) => {

  const payload =
    await authenticate(c);

  if (!payload) {

    return c.json(
      { error: "Unauthorized" },
      401
    );

  }


  // =====================================================
  // ADMIN ONLY
  // =====================================================

  if (payload.role !== "admin") {

    return c.json(
      { error: "Access denied" },
      403
    );

  }


  try {

    // =====================================================
    // LIST USERS
    //
    // Users belong to the CURRENT OUTLET.
    // =====================================================

    const result =
      await c.env.DB.prepare(`
        SELECT
          id,
          name,
          role,
          is_active

        FROM users

        WHERE location_id = ?

        ORDER BY id DESC
      `)
      .bind(
        payload.location_id
      )
      .all();


    return c.json({

      users:
        result.results || []

    });


  } catch (err) {

    console.error(
      "LIST USERS ERROR:",
      err
    );

    return c.json(
      {
        error:
          "Failed to load users",

        details:
          err.message
      },
      500
    );

  }

});

// =====================================================
// CREATE USER
// CURRENT OUTLET ONLY
// =====================================================
app.post("/admin/users/create", async (c) => {

  const payload =
    await authenticate(c);


  // =====================================================
  // AUTHENTICATION
  // =====================================================

  if (!payload) {

    return c.json(
      {
        error:
          "Unauthorized"
      },
      401
    );

  }


  // =====================================================
  // ADMIN ONLY
  // =====================================================

  if (payload.role !== "admin") {

    return c.json(
      {
        error:
          "Access denied"
      },
      403
    );

  }


  try {

    const body =
      await c.req.json();


    // =====================================================
    // NORMALIZE VALUES
    // =====================================================

    const name =
      String(
        body.name || ""
      )
      .trim();


    const role =
      String(
        body.role || ""
      )
      .trim()
      .toLowerCase();


    const pin =
      String(
        body.pin || ""
      )
      .trim();


    // =====================================================
    // REQUIRED FIELDS
    // =====================================================

    if (
      !name ||
      !role ||
      !pin
    ) {

      return c.json(
        {
          error:
            "Missing required fields"
        },
        400
      );

    }


    // =====================================================
    // ROLE VALIDATION
    // =====================================================

    const allowedRoles = [

      "captain",

      "waiter",

      "chef",

      "accountant",

      "management"

    ];


    if (
      !allowedRoles.includes(
        role
      )
    ) {

      return c.json(
        {
          error:
            "Invalid role"
        },
        400
      );

    }


    // =====================================================
    // PIN VALIDATION
    //
    // PIN must contain only digits.
    // =====================================================

    if (
      !/^\d{4,}$/.test(
        pin
      )
    ) {

      return c.json(
        {
          error:
            "PIN must contain at least 4 digits"
        },
        400
      );

    }


    // =====================================================
    // HASH PIN
    //
    // Never log the raw PIN.
    // =====================================================

    const hashedPin =
      await hashPassword(
        pin
      );


    // =====================================================
    // CREATE USER
    //
    // User belongs to CURRENT OUTLET.
    //
    // New users are inactive by default.
    // =====================================================

    const result =
      await c.env.DB.prepare(`
        INSERT INTO users (
          name,
          role,
          pin,
          location_id,
          is_active
        )
        VALUES (
          ?, ?, ?, ?, 0
        )
      `)
      .bind(
        name,
        role,
        hashedPin,
        payload.location_id
      )
      .run();


    // =====================================================
    // SUCCESS
    // =====================================================

    return c.json({

      success:
        true,

      user_id:
        result.meta?.last_row_id ||
        null

    });


  } catch (err) {

    console.error(
      "CREATE USER ERROR:",
      err
    );


    return c.json(
      {
        error:
          "Failed to create user",

        details:
          err.message
      },
      500
    );

  }

});


// =====================================================
// DELETE USER
// CURRENT OUTLET ONLY
// =====================================================
app.post("/admin/users/delete", async (c) => {

  const payload =
    await authenticate(c);


  // =====================================================
  // AUTHENTICATION
  // =====================================================

  if (!payload) {

    return c.json(
      {
        error:
          "Unauthorized"
      },
      401
    );

  }


  // =====================================================
  // ADMIN ONLY
  // =====================================================

  if (
    payload.role !== "admin"
  ) {

    return c.json(
      {
        error:
          "Access denied"
      },
      403
    );

  }


  try {

    const body =
      await c.req.json();


    const id =
      Number(
        body.id
      );


    // =====================================================
    // VALIDATE USER ID
    // =====================================================

    if (
      !Number.isInteger(id) ||
      id <= 0
    ) {

      return c.json(
        {
          error:
            "Invalid user ID"
        },
        400
      );

    }


    // =====================================================
    // PREVENT SELF DELETION
    //
    // If authenticate() exposes the logged-in
    // user's ID, do not allow that admin to delete
    // their own account.
    // =====================================================

    if (
      payload.user_id &&
      Number(payload.user_id) === id
    ) {

      return c.json(
        {
          error:
            "You cannot delete your own account"
        },
        403
      );

    }


    // =====================================================
    // VERIFY USER
    //
    // User must belong to CURRENT OUTLET.
    // =====================================================

    const user =
      await c.env.DB.prepare(`
        SELECT
          id,
          role

        FROM users

        WHERE id = ?

        AND location_id = ?

        LIMIT 1
      `)
      .bind(
        id,
        payload.location_id
      )
      .first();


    if (!user) {

      return c.json(
        {
          error:
            "User not found"
        },
        404
      );

    }


    // =====================================================
    // PROTECT ADMIN USERS
    // =====================================================

    if (
      String(
        user.role
      )
      .toLowerCase() ===
      "admin"
    ) {

      return c.json(
        {
          error:
            "Cannot delete admin user"
        },
        403
      );

    }


    // =====================================================
    // DELETE USER
    //
    // CURRENT OUTLET ONLY.
    // =====================================================

    const result =
      await c.env.DB.prepare(`
        DELETE FROM users

        WHERE id = ?

        AND location_id = ?
      `)
      .bind(
        id,
        payload.location_id
      )
      .run();


    // =====================================================
    // VERIFY DELETE
    // =====================================================

    if (
      Number(
        result.meta?.changes || 0
      ) === 0
    ) {

      return c.json(
        {
          error:
            "User could not be deleted"
        },
        404
      );

    }


    // =====================================================
    // SUCCESS
    // =====================================================

    return c.json({

      success:
        true,

      deleted_user_id:
        id

    });


  } catch (err) {

    console.error(
      "DELETE USER ERROR:",
      err
    );


    return c.json(
      {
        error:
          "Failed to delete user",

        details:
          err.message
      },
      500
    );

  }

});

// =====================
// PIN LOGIN
// FINAL - OUTLET AWARE
// MAIN ACCOUNT OWNS PLAN
// SHARED / SEPARATE INVENTORY
//
// IMPORTANT:
//
// is_active is NOT a login permission flag.
//
// It represents whether the user is currently
// logged in / active.
//
// Therefore:
//
// User login lookup does NOT check is_active.
//
// After successful login:
//
// is_active = 1
// =====================

app.post("/pin-login", async (c) => {

  try {

    // =====================================================
    // REQUEST BODY
    // =====================================================

    const body =
      await c.req.json();


    const username =
      String(
        body.username || ""
      )
      .trim();


    const pin =
      String(
        body.pin || ""
      )
      .trim();


    const location_code =
      String(
        body.location_code || ""
      )
      .trim();


    // =====================================================
    // VALIDATION
    // =====================================================

    if (
      !username ||
      !pin ||
      !location_code
    ) {

      return c.json(
        {
          error:
            "Missing fields"
        },
        400
      );

    }


    // =====================================================
    // GET CURRENT LOCATION
    // =====================================================

    const location =
      await c.env.DB.prepare(`
        SELECT

          id,

          location_name,

          code,

          parent_location_id,

          location_type,

          inventory_mode,

          brand_name,

          logo_url,

          latitude,

          longitude

        FROM locations

        WHERE code = ?

        LIMIT 1
      `)
      .bind(
        location_code
      )
      .first();


    if (!location) {

      return c.json(
        {
          error:
            "Invalid location"
        },
        400
      );

    }


    // =====================================================
    // NORMALIZE LOCATION TYPE
    // =====================================================

    const locationType =
      String(
        location.location_type ||
        "MAIN"
      )
      .trim()
      .toUpperCase();


    const parentLocationId =
      location.parent_location_id ||
      null;


    // =====================================================
    // INVENTORY MODE
    //
    // MAIN
    //   → Own inventory
    //
    // OUTLET + SHARED
    //   → Uses MAIN inventory
    //
    // OUTLET + SEPARATE
    //   → Uses own inventory
    // =====================================================

    const inventoryMode =
      locationType === "OUTLET"

        ? String(
            location.inventory_mode ||
            "SHARED"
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


    // =====================================================
    // RESOLVE MAIN ACCOUNT
    //
    // MAIN:
    //
    //   Current location owns account.
    //
    // OUTLET:
    //
    //   Parent MAIN owns account.
    //
    // License and subscription always belong
    // to the MAIN account.
    // =====================================================

    let accountLocation;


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

            plan_expiry

          FROM locations

          WHERE id = ?

          LIMIT 1
        `)
        .bind(
          parentLocationId
        )
        .first();

    }
    else {

      accountLocation =
        await c.env.DB.prepare(`
          SELECT

            id,

            location_name,

            location_type,

            license_key,

            plan_expiry

          FROM locations

          WHERE id = ?

          LIMIT 1
        `)
        .bind(
          location.id
        )
        .first();

    }


    if (!accountLocation) {

      return c.json(
        {
          error:
            "Main account not found"
        },
        500
      );

    }


    // =====================================================
    // PLAN EXPIRY CHECK
    //
    // Always check MAIN account.
    // =====================================================

    const now =
      new Date();


    if (
      accountLocation.plan_expiry
    ) {

      const expiryDate =
        new Date(
          accountLocation.plan_expiry
        );


      if (
        !Number.isNaN(
          expiryDate.getTime()
        ) &&
        expiryDate < now
      ) {

        return c.json(
          {

            expired:
              true,

            error:
              "Plan expired",

            message:
              "Please renew your license",


            // ==========================================
            // CURRENT LOCATION
            // ==========================================

            location_id:
              location.id,

            location_name:
              location.location_name,

            location_type:
              locationType,

            parent_location_id:
              parentLocationId,


            // ==========================================
            // INVENTORY
            // ==========================================

            inventory_mode:
              inventoryMode,

            inventory_location_id:
              inventoryLocationId,


            // ==========================================
            // ACCOUNT
            // ==========================================

            account_location_id:
              accountLocation.id,

            current_license:
              accountLocation.license_key ||
              null,

            expired_at:
              accountLocation.plan_expiry

          },
          403
        );

      }

    }


    // =====================================================
    // GET USER
    //
    // IMPORTANT:
    //
    // DO NOT CHECK is_active HERE.
    //
    // is_active only represents session/activity state.
    //
    // A user with is_active = 0 must still
    // be able to log in.
    // =====================================================

    const user =
      await c.env.DB.prepare(`
        SELECT

          id,

          name,

          role,

          pin,

          is_active

        FROM users

        WHERE location_id = ?

        AND name = ?

        LIMIT 1
      `)
      .bind(
        location.id,
        username
      )
      .first();


    if (!user) {

      return c.json(
        {
          error:
            "User not found"
        },
        404
      );

    }


    // =====================================================
    // VERIFY PIN
    // =====================================================

    const isValid =
      await verifyPassword(
        pin,
        user.pin
      );


    if (!isValid) {

      return c.json(
        {
          error:
            "Invalid PIN"
        },
        401
      );

    }


    // =====================================================
    // MARK USER AS CURRENTLY ACTIVE
    //
    // This happens ONLY AFTER successful login.
    //
    // is_active is NOT a permission check.
    // =====================================================

    await c.env.DB.prepare(`
      UPDATE users

      SET
        is_active = 1

      WHERE id = ?

      AND location_id = ?
    `)
    .bind(
      user.id,
      location.id
    )
    .run();


    // =====================================================
    // PERMISSIONS
    // =====================================================

    const permissions =
      rolePermissions[
        user.role
      ] || [];


    // =====================================================
    // DEMO FLAG
    //
    // Never use outlet license_key.
    //
    // MAIN account owns subscription.
    // =====================================================

    const isDemo =
      !accountLocation.license_key;


    // =====================================================
    // GET PLAN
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

            status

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
          license?.plan_type ||
          "paid"
        )
        .trim()
        .toLowerCase();

    }


    // =====================================================
    // JWT PAYLOAD
    // =====================================================

    const tokenPayload = {

      // ================================================
      // USER
      // ================================================

      user_id:
        user.id,

      user_name:
        user.name,

      role:
        user.role,

      permissions,


      // ================================================
      // CURRENT LOCATION
      // ================================================

      location_id:
        location.id,

      location_name:
        location.location_name,

      location_code:
        location.code,

      location_type:
        locationType,


      // ================================================
      // PARENT LOCATION
      // ================================================

      parent_location_id:
        parentLocationId,


      // ================================================
      // INVENTORY
      // ================================================

      inventory_mode:
        inventoryMode,

      inventory_location_id:
        inventoryLocationId,


      // ================================================
      // ACCOUNT OWNER
      // ================================================

      account_location_id:
        accountLocation.id,

      account_location_name:
        accountLocation.location_name,


      // ================================================
      // BRAND
      // ================================================

      brand_name:
        location.brand_name,

      logo_url:
        location.logo_url,


      // ================================================
      // LOCATION DATA
      // ================================================

      latitude:
        location.latitude,

      longitude:
        location.longitude,


      // ================================================
      // PLAN
      // ================================================

      is_demo:
        isDemo,

      plan:
        plan,

      plan_expiry:
        accountLocation.plan_expiry ||
        null,


      // ================================================
      // JWT EXPIRY
      // ================================================

      exp:
        Math.floor(
          Date.now() / 1000
        ) +
        (
          8 *
          60 *
          60
        )

    };


    // =====================================================
    // CREATE JWT
    // =====================================================

    const token =
      await sign(
        tokenPayload,
        c.env.JWT_SECRET
      );


    // =====================================================
    // SUCCESS RESPONSE
    // =====================================================

    return c.json({

      success:
        true,

      token,


      // ================================================
      // USER
      // ================================================

      user: {

        id:
          user.id,

        name:
          user.name,

        role:
          user.role,

        permissions,

        is_active:
          true

      },


      // ================================================
      // LOCATION
      // ================================================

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

        account_location_id:
          accountLocation.id,

        account_location_name:
          accountLocation.location_name

      },


      // ================================================
      // PLAN
      // ================================================

      is_demo:
        isDemo,

      plan:
        plan,

      plan_expiry:
        accountLocation.plan_expiry ||
        null

    });


  } catch (err) {

    console.error(
      "PIN LOGIN ERROR:",
      err
    );


    return c.json(
      {

        error:
          "Login failed",

        details:
          err.message

      },
      500
    );

  }

});

// =====================
// UPDATE USER PIN
// =====================
app.post("/admin/users/update-pin", async (c) => {

  // =====================
  // AUTHENTICATE
  // =====================

  const payload =
    await authenticate(c);

  if (!payload) {

    return c.json(
      {
        error:
          "Unauthorized"
      },
      401
    );

  }


  // =====================
  // ADMIN ONLY
  // =====================

  if (payload.role !== "admin") {

    return c.json(
      {
        error:
          "Access denied"
      },
      403
    );

  }


  try {

    // =====================
    // REQUEST BODY
    // =====================

    const body =
      await c.req.json();


    const id =
      Number(body.id);


    const pin =
      String(
        body.pin || ""
      ).trim();


    // =====================
    // VALIDATE USER ID
    // =====================

    if (
      !Number.isInteger(id) ||
      id <= 0
    ) {

      return c.json(
        {
          error:
            "Valid user ID required"
        },
        400
      );

    }


    // =====================
    // VALIDATE PIN
    // =====================

    if (!pin) {

      return c.json(
        {
          error:
            "PIN required"
        },
        400
      );

    }


    // =====================
    // EXACTLY 4 DIGITS
    // =====================

    if (
      !/^\d{4}$/.test(pin)
    ) {

      return c.json(
        {
          error:
            "PIN must be exactly 4 digits"
        },
        400
      );

    }


    // =====================
    // VERIFY USER
    //
    // User must belong to the
    // CURRENT LOGGED-IN LOCATION.
    // =====================

    const user =
      await c.env.DB.prepare(`
        SELECT
          id,
          role

        FROM users

        WHERE id = ?

        AND location_id = ?

        LIMIT 1
      `)
      .bind(
        id,
        payload.location_id
      )
      .first();


    if (!user) {

      return c.json(
        {
          error:
            "User not found"
        },
        404
      );

    }


    // =====================
    // PROTECT ADMIN PIN
    //
    // Admin PIN should not be reset
    // through this employee endpoint.
    // =====================

    if (
      String(
        user.role || ""
      )
      .trim()
      .toLowerCase() === "admin"
    ) {

      return c.json(
        {
          error:
            "Cannot reset admin PIN"
        },
        403
      );

    }


    // =====================
    // HASH NEW PIN
    // =====================

    const hashedPin =
      await hashPassword(
        pin
      );


    // =====================
    // UPDATE PIN
    //
    // IMPORTANT:
    // is_active is NOT changed here.
    //
    // It represents session/activity state,
    // not login permission.
    // =====================

    await c.env.DB.prepare(`
      UPDATE users

      SET
        pin = ?

      WHERE id = ?

      AND location_id = ?
    `)
    .bind(
      hashedPin,
      id,
      payload.location_id
    )
    .run();


    // =====================
    // SUCCESS
    // =====================

    return c.json({

      success:
        true,

      message:
        "PIN updated successfully"

    });


  } catch (err) {

    console.error(
      "UPDATE USER PIN ERROR:",
      err
    );


    return c.json(
      {
        error:
          "Failed to update PIN",

        details:
          err.message
      },
      500
    );

  }

});

export default app;
