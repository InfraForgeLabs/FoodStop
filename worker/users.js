import { Hono } from "hono";
import { authenticate } from "./auth.js";
import { hashPassword, verifyPassword } from "./hash.js";
import { sign } from "hono/jwt";
import { rolePermissions } from "./permissions.js"; // ✅ NEW

const app = new Hono();

// =====================
// LIST USERS
// =====================
app.get("/admin/users/list", async (c) => {

  const payload = await authenticate(c);
  if (!payload) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  if (payload.role !== "admin") {
    return c.json({ error: "Access denied" }, 403);
  }

  const result = await c.env.DB.prepare(`
    SELECT id, name, role, is_active   -- 🔥 ADDED
    FROM users
    WHERE location_id = ?
    ORDER BY id DESC
  `)
  .bind(payload.location_id)
  .all();

  return c.json({
    users: result.results || []
  });
});

// =====================
// CREATE USER
// =====================
app.post("/admin/users/create", async (c) => {

  console.log("=== CREATE USER START ===");

  const payload = await authenticate(c);
  console.log("AUTH PAYLOAD:", payload);

  if (!payload) {
    console.log("❌ Unauthorized");
    return c.json({ error: "Unauthorized" }, 401);
  }

  if (payload.role !== "admin") {
    console.log("❌ Access denied for role:", payload.role);
    return c.json({ error: "Access denied" }, 403);
  }

  const body = await c.req.json();
  console.log("REQUEST BODY:", body);

  const name = (body.name || "").trim();
  const roleRaw = body.role;
  const role = (body.role || "").toLowerCase().trim(); // ✅ FIX
  const pin = (body.pin || "").trim();

  console.log("PARSED VALUES:", {
    name,
    roleRaw,
    roleNormalized: role,
    pin
  });

  if (!name || !role || !pin) {
    console.log("❌ Missing fields");
    return c.json({ error: "Missing fields" }, 400);
  }

  // =====================
  // ROLE VALIDATION
  // =====================
  const allowedRoles = ["captain", "waiter", "chef", "accountant", "management"];

  if (!allowedRoles.includes(role)) {
    console.log("❌ Invalid role:", role);
    return c.json({ error: "Invalid role" }, 400);
  }

  if (pin.length < 4) {
    console.log("❌ Invalid PIN length");
    return c.json({ error: "PIN must be at least 4 digits" }, 400);
  }

  try {

    const hashedPin = await hashPassword(pin);
    console.log("PIN HASHED");

    const result = await c.env.DB.prepare(`
      INSERT INTO users (name, role, pin, location_id, is_active)
      VALUES (?, ?, ?, ?, 0)
    `)
    .bind(name, role, hashedPin, payload.location_id)
    .run();

    console.log("✅ USER CREATED:", result);

    return c.json({ success: true });

  } catch (err) {

    console.error("🔥 DB ERROR:", err);

    return c.json({
      error: "DB error",
      details: err.message
    }, 500);
  }
});

// =====================
// DELETE USER
// =====================
app.post("/admin/users/delete", async (c) => {

  const payload = await authenticate(c);
  if (!payload) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  if (payload.role !== "admin") {
    return c.json({ error: "Access denied" }, 403);
  }

  const body = await c.req.json();
  const id = body.id;

  if (!id) {
    return c.json({ error: "Missing user id" }, 400);
  }

  const user = await c.env.DB.prepare(`
    SELECT id, role FROM users
    WHERE id = ? AND location_id = ?
  `)
  .bind(id, payload.location_id)
  .first();

  if (!user) {
    return c.json({ error: "User not found" }, 404);
  }

  if (user.role === "admin") {
    return c.json({ error: "Cannot delete admin user" }, 403);
  }

  await c.env.DB.prepare(`
    DELETE FROM users
    WHERE id = ? AND location_id = ?
  `)
  .bind(id, payload.location_id)
  .run();

  return c.json({ success: true });
});


// =====================
// PIN LOGIN
// FINAL - OUTLET AWARE
// MAIN ACCOUNT OWNS PLAN
// SHARED / SEPARATE INVENTORY
// =====================
app.post("/pin-login", async (c) => {

  const body = await c.req.json();

  const username =
    (body.username || "").trim();

  const pin =
    (body.pin || "").trim();

  const location_code =
    (body.location_code || "").trim();


  // =====================
  // VALIDATION
  // =====================

  if (
    !username ||
    !pin ||
    !location_code
  ) {

    return c.json({
      error: "Missing fields"
    }, 400);

  }


  // =====================
  // GET CURRENT LOCATION
  // =====================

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
    .bind(location_code)
    .first();


  if (!location) {

    return c.json({
      error: "Invalid location"
    }, 400);

  }


  // =====================
  // NORMALIZE LOCATION TYPE
  // =====================

  const locationType =
    String(
      location.location_type || "MAIN"
    )
    .trim()
    .toUpperCase();


  const parentLocationId =
    location.parent_location_id || null;


  // =====================================================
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
  // =====================================================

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


  // =====================================================
  // 🔥 RESOLVE MAIN ACCOUNT
  // =====================================================
  //
  // MAIN:
  //   accountLocation = current location
  //
  // OUTLET:
  //   accountLocation = parent MAIN
  //
  // License / plan always belongs to MAIN.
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
          plan_expiry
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
  else {

    // MAIN location needs its
    // subscription fields too.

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
      .bind(location.id)
      .first();


    if (!accountLocation) {

      return c.json({

        error:
          "Account location not found"

      }, 500);

    }

  }


  // =====================
  // 🔒 PLAN EXPIRY CHECK
  // =====================
  //
  // IMPORTANT:
  // Check MAIN account expiry.
  // =====================

  const now =
    new Date();


  if (
    accountLocation.plan_expiry &&
    new Date(
      accountLocation.plan_expiry
    ) < now
  ) {

    return c.json({

      expired: true,

      error:
        "Plan expired",

      message:
        "Please renew your license",

      location_id:
        location.id,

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


  // =====================
  // 🔥 GET USER
  // =====================

  const user =
    await c.env.DB.prepare(`
      SELECT
        id,
        name,
        role,
        pin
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

    return c.json({
      error: "User not found"
    }, 404);

  }


  // =====================
  // 🔐 VERIFY PIN
  // =====================

  const isValid =
    await verifyPassword(
      pin,
      user.pin
    );


  if (!isValid) {

    return c.json({
      error: "Invalid PIN"
    }, 401);

  }


  // =====================
  // 🔥 MARK USER ACTIVE
  // =====================

  await c.env.DB.prepare(`
    UPDATE users
    SET is_active = 1
    WHERE id = ?
  `)
  .bind(user.id)
  .run();


  // =====================
  // 🔥 PERMISSIONS
  // =====================

  const permissions =
    rolePermissions[user.role] || [];


  // =====================================================
  // 🔥 DEMO FLAG
  // =====================================================
  //
  // NEVER check outlet.license_key.
  //
  // Subscription belongs to MAIN.
  // =====================================================

  const isDemo =
    !accountLocation.license_key;


  // =====================================================
  // 🔥 GET PLAN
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
        license?.plan_type || "paid"
      )
      .trim()
      .toLowerCase();

  }


  // =====================================================
  // 🔐 JWT
  // =====================================================

  const tokenPayload = {

    user_id:
      user.id,

    user_name:
      user.name,

    role:
      user.role,

    permissions,


    // ==========================================
    // CURRENT LOCATION
    // ==========================================

    location_id:
      location.id,

    location_name:
      location.location_name,

    location_code:
      location.code,

    location_type:
      locationType,


    // ==========================================
    // PARENT LOCATION
    // ==========================================

    parent_location_id:
      parentLocationId,


    // ==========================================
    // 🍳 INVENTORY
    // ==========================================

    inventory_mode:
      inventoryMode,

    inventory_location_id:
      inventoryLocationId,


    // ==========================================
    // SUBSCRIPTION OWNER
    // ==========================================

    account_location_id:
      accountLocation.id,

    account_location_name:
      accountLocation.location_name,


    // ==========================================
    // BRAND
    // ==========================================

    brand_name:
      location.brand_name,

    logo_url:
      location.logo_url,


    // ==========================================
    // LOCATION
    // ==========================================

    latitude:
      location.latitude,

    longitude:
      location.longitude,


    // ==========================================
    // PLAN
    // ==========================================

    is_demo:
      isDemo,

    plan:
      plan,

    plan_expiry:
      accountLocation.plan_expiry || null,


    // ==========================================
    // JWT EXPIRY
    // ==========================================

    exp:
      Math.floor(
        Date.now() / 1000
      ) + (8 * 60 * 60)

  };


  const token =
    await sign(
      tokenPayload,
      c.env.JWT_SECRET
    );


  // =====================
  // RESPONSE
  // =====================

  return c.json({

    success: true,

    token,


    user: {

      id:
        user.id,

      name:
        user.name,

      role:
        user.role,

      permissions

    },


    // ======================================
    // LOCATION CONTEXT
    // ======================================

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


    // ======================================
    // PLAN
    // ======================================

    is_demo:
      isDemo,

    plan:
      plan,

    plan_expiry:
      accountLocation.plan_expiry || null

  });

});

// =====================
// UPDATE PIN
// =====================
app.post("/admin/users/update-pin", async (c) => {

  const payload = await authenticate(c);
  if (!payload) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  if (payload.role !== "admin") {
    return c.json({ error: "Access denied" }, 403);
  }

  const body = await c.req.json();

  const id = body.id;
  const pin = (body.pin || "").trim();

  if (!id || !pin) {
    return c.json({ error: "Missing fields" }, 400);
  }

  if (!/^\d{4}$/.test(pin)) {
    return c.json({ error: "PIN must be exactly 4 digits" }, 400);
  }

  const user = await c.env.DB.prepare(`
    SELECT id, role FROM users
    WHERE id = ? AND location_id = ?
  `)
  .bind(id, payload.location_id)
  .first();

  if (!user) {
    return c.json({ error: "User not found" }, 404);
  }

  if (user.role === "admin") {
    return c.json({ error: "Cannot reset admin PIN" }, 403);
  }

  const hashedPin = await hashPassword(pin);

  await c.env.DB.prepare(`
    UPDATE users
    SET pin = ?
    WHERE id = ? AND location_id = ?
  `)
  .bind(hashedPin, id, payload.location_id)
  .run();

  return c.json({ success: true });
});

export default app;
