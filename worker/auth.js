import { Hono } from "hono";
import { sign, verify } from "hono/jwt";
import { verifyPassword, hashPassword } from "./hash.js";

const app = new Hono();

// =====================
// SIGNUP (LICENSE + DEMO SUPPORT)
// =====================
app.post("/signup", async (c) => {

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
    license_key
  } = await c.req.json();

  // =====================
  // VALIDATION
  // =====================
  if (
    !username ||
    !password ||
    !email ||
    !brand_name ||
    !location_name ||
    !latitude ||
    !longitude
  ) {
    return c.json({ error: "All required fields missing" }, 400);
  }

  const isDemo = !license_key;
  const hashed = await hashPassword(password);

  // =========================
  // 🔥 LICENSE VALIDATION (ONLY IF NOT DEMO)
  // =========================

  let license = null;

  if (!isDemo) {

    license = await c.env.DB.prepare(`
      SELECT *
      FROM licenses
      WHERE license_key = ?
      LIMIT 1
    `)
    .bind(license_key)
    .first();

    if (!license) {
      return c.json({ error: "Invalid license key" }, 400);
    }

    if (license.is_used) {
      return c.json({ error: "License already used" }, 400);
    }

    if (license.status !== "active") {
      return c.json({ error: "License inactive" }, 400);
    }

    const now = new Date();
    if (new Date(license.expiry_date) < now) {
      return c.json({ error: "License expired" }, 400);
    }
  }

  // =========================
  // 🔥 GENERATE LOCATION CODE
  // =========================

  let brandCode = brand_name.replace(/[^a-zA-Z]/g, "").substring(0, 3).toUpperCase();
  let locationCode = location_name.replace(/[^a-zA-Z]/g, "").substring(0, 3).toUpperCase();

  if (brandCode.length < 3) brandCode = (brandCode + "XXX").substring(0, 3);
  if (locationCode.length < 3) locationCode = (locationCode + "XXX").substring(0, 3);

  let baseCode = `${brandCode}-${locationCode}`;
  let finalCode = baseCode;
  let counter = 1;

  // ✅ Only same brand + same location will increment
  while (true) {

    const existing = await c.env.DB.prepare(`
      SELECT id FROM locations WHERE code = ?
    `)
    .bind(finalCode)
    .first();

    if (!existing) break;

    finalCode = `${baseCode}${counter}`;
    counter++;
  }

  // =========================
  // FORMAT INSTAGRAM
  // =========================

  let formattedInstagram = null;

  if (instagram_handle) {
    formattedInstagram = instagram_handle.trim();
    if (!formattedInstagram.startsWith("@")) {
      formattedInstagram = "@" + formattedInstagram;
    }
  }

  // =========================
  // INSERT LOCATION
  // =========================

  const result = await c.env.DB.prepare(`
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
      license_key
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  .bind(
    brand_name,
    location_name,
    username,
    email,
    hashed,
    latitude,
    longitude,
    google_review_url || null,
    google_map_url || null,
    finalCode,
    logo_url || null,
    formattedInstagram || null,
    license_key || null
  )
  .run();

  const locationId = result.meta.last_row_id;

  // =========================
  // 🔥 MARK LICENSE USED
  // =========================

  if (!isDemo && license) {
    await c.env.DB.prepare(`
      UPDATE licenses
      SET is_used = 1,
          location_id = ?
      WHERE id = ?
    `)
    .bind(locationId, license.id)
    .run();
  }

  // =========================
  // 🔐 TOKEN
  // =========================

  const token = await sign(
    {
      location_id: locationId,
      brand_name,
      location_name,
      location_code: finalCode,
      latitude: parseFloat(latitude),
      longitude: parseFloat(longitude),
      is_demo: isDemo,
      exp: Math.floor(Date.now() / 1000) + (8 * 60 * 60)
    },
    c.env.JWT_SECRET
  );

  // =========================
  // ✅ RESPONSE
  // =========================

  return c.json({
    token,
    is_demo: isDemo
  });

});

// =====================
// LOGIN (WITH DEMO SUPPORT)
// =====================
app.post("/login", async (c) => {

  const { username, password } = await c.req.json();

  if (!username || !password) {
    return c.json({ error: "Username and password required" }, 400);
  }

  const user = await c.env.DB.prepare(
    "SELECT * FROM locations WHERE admin_username = ?"
  ).bind(username).first();

  if (!user) {
    return c.json({ error: "Invalid credentials" }, 401);
  }

  const valid = await verifyPassword(password, user.password_hash);

  if (!valid) {
    return c.json({ error: "Invalid credentials" }, 401);
  }

  // =========================
  // 🔥 DEMO CHECK
  // =========================

  let isDemo = !user.license_key;

  // =========================
  // 🔥 LICENSE VALIDATION (ONLY FOR PAID USERS)
  // =========================

  if (!isDemo) {

    const license = await c.env.DB.prepare(`
      SELECT *
      FROM licenses
      WHERE license_key = ?
      LIMIT 1
    `)
    .bind(user.license_key)
    .first();

    if (!license) {
      return c.json({ error: "Invalid license" }, 403);
    }

    const now = new Date();

    // auto-expire if needed
    if (new Date(license.expiry_date) < now && license.status === "active") {
      await c.env.DB.prepare(`
        UPDATE licenses
        SET status = 'expired'
        WHERE id = ?
      `).bind(license.id).run();
    }

    const isLifetime = license.plan_type === "lifetime";

    if (
      license.status !== "active" ||
      (!isLifetime && new Date(license.expiry_date) < now)
    ) {
      return c.json({ error: "License expired. Please renew." }, 403);
    }
  }

  // =========================
  // 🔥 TOKEN
  // =========================

  const token = await sign(
    {
      location_id: user.id,
      brand_name: user.brand_name,
      location_name: user.location_name,
      logo_url: user.logo_url,
      location_code: user.code,
      latitude: user.latitude,
      longitude: user.longitude,
      is_demo: isDemo, // 🔥 include in token
      exp: Math.floor(Date.now() / 1000) + (8 * 60 * 60)
    },
    c.env.JWT_SECRET
  );

  // =========================
  // 🔥 RESPONSE
  // =========================

  return c.json({
    token,
    is_demo: isDemo   // 🔥 REQUIRED for frontend
  });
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
// =====================
app.get("/location/get", async (c) => {

  const payload = await authenticate(c);

  if (!payload || !payload.location_id) {
    return c.json({ success: false }, 401);
  }

  const location = await c.env.DB.prepare(`
    SELECT
      id,
      code,
      brand_name,
      location_name,
      logo_url,
      latitude,
      longitude,
      google_review_url,
      google_map_url
    FROM locations
    WHERE id = ?
  `)
  .bind(payload.location_id)
  .first();

  // 🔥 IMPORTANT FIX
  if (!location) {
    return c.json({ success: false });
  }

  return c.json({
    success: true,
    location_id: location.id,
    location_code: location.code,
    brand_name: location.brand_name,
    location_name: location.location_name,
    logo_url: location.logo_url,
    latitude: location.latitude,
    longitude: location.longitude,
    google_review_url: location.google_review_url,
    google_map_url: location.google_map_url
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
// CHANGE PASSWORD
// =====================
app.post("/change-password", async (c) => {

  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const { newPassword } = await c.req.json();

  if (!newPassword) {
    return c.json({ error: "New password required" }, 400);
  }

  const newHash = await hashPassword(newPassword);

  await c.env.DB.prepare(`
    UPDATE locations
    SET password_hash = ?
    WHERE id = ?
  `)
    .bind(newHash, payload.location_id)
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
// SERVE LOGO (NO CORS)
// =====================
app.get("/api/logo/:file", async (c) => {
  let file = c.req.param("file");

  // remove query params
  if (file.includes("?")) {
    file = file.split("?")[0];
  }

  const obj = await c.env.R2_BUCKET.get(file);

  if (!obj) return c.text("Not found", 404);

  return new Response(obj.body, {
    headers: {
      "Content-Type": obj.httpMetadata?.contentType || "image/png",

      // 🔥 FULL CORS FIX
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "*",

      // 🔥 PERFORMANCE
      "Cache-Control": "public, max-age=31536000"
    }
  });
});

// =====================
// LICENSE VALIDATE
// =====================

app.get("/license/validate", async (c) => {

  const payload = await authenticate(c);
  if (!payload) return c.json({ valid: false }, 401);

  const locationId = payload.location_id;

  const location = await c.env.DB.prepare(`
    SELECT license_key FROM locations WHERE id = ?
  `).bind(locationId).first();

  if (!location || !location.license_key) {
    return c.json({ valid: false });
  }

  const license = await c.env.DB.prepare(`
    SELECT * FROM licenses WHERE license_key = ?
  `).bind(location.license_key).first();

  if (!license) {
    return c.json({ valid: false });
  }

  const now = new Date();

  const isLifetime =
    license.plan_type &&
    license.plan_type.toLowerCase() === "lifetime";

  const isValid =
    license.status === "active" &&
    (isLifetime || new Date(license.expiry_date) > now);

  return c.json({
    valid: isValid,
    plan: license.plan_type,
    expiry: license.expiry_date
  });
});

// =====================
// LICENSE UPDATE
// =====================

app.post("/license/update", async (c) => {

  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const locationId = payload.location_id;

  const { license_key } = await c.req.json();

  if (!license_key) {
    return c.json({ error: "License key required" }, 400);
  }

  const newLicense = await c.env.DB.prepare(`
    SELECT * FROM licenses WHERE license_key = ?
  `).bind(license_key).first();

  if (!newLicense) {
    return c.json({ error: "Invalid license key" }, 400);
  }

  if (newLicense.is_used) {
    return c.json({ error: "License already used" }, 400);
  }

  if (newLicense.status !== "active") {
    return c.json({ error: "License inactive" }, 400);
  }

  const now = new Date();

  const isLifetime =
    newLicense.plan_type &&
    newLicense.plan_type.toLowerCase() === "lifetime";

  if (!isLifetime && new Date(newLicense.expiry_date) < now) {
    return c.json({ error: "License expired" }, 400);
  }

  const location = await c.env.DB.prepare(`
    SELECT license_key FROM locations WHERE id = ?
  `).bind(locationId).first();

  const oldLicenseKey = location?.license_key;

  // optional: free old license
  if (oldLicenseKey) {
    await c.env.DB.prepare(`
      UPDATE licenses
      SET is_used = 0,
          location_id = NULL
      WHERE license_key = ?
    `).bind(oldLicenseKey).run();
  }

  await c.env.DB.prepare(`
    UPDATE locations
    SET license_key = ?
    WHERE id = ?
  `).bind(license_key, locationId).run();

  await c.env.DB.prepare(`
    UPDATE licenses
    SET is_used = 1,
        location_id = ?
    WHERE license_key = ?
  `).bind(locationId, license_key).run();

  return c.json({ success: true });
});

export default app;

