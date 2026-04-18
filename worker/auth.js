import { Hono } from "hono";
import { sign, verify } from "hono/jwt";
import { verifyPassword, hashPassword } from "./hash.js";

const app = new Hono();

// =====================
// SIGNUP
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
    instagram_handle   // ✅ NEW (optional)
  } = await c.req.json();

  // =====================
  // ✅ VALIDATION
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
    return c.json({ error: "All fields required" }, 400);
  }

  const hashed = await hashPassword(password);

  // =========================
  // 🔥 AUTO GENERATE LOCATION CODE
  // =========================

  let brandCode = brand_name
    .replace(/[^a-zA-Z]/g, "")
    .substring(0, 3)
    .toUpperCase();

  let locationCode = location_name
    .replace(/[^a-zA-Z]/g, "")
    .substring(0, 3)
    .toUpperCase();

  // fallback safety
  if (brandCode.length < 3) {
    brandCode = (brandCode + "XXX").substring(0, 3);
  }

  if (locationCode.length < 3) {
    locationCode = (locationCode + "XXX").substring(0, 3);
  }

  let baseCode = `${brandCode}-${locationCode}`;

  // =========================
  // 🔁 ENSURE UNIQUE CODE
  // =========================

  let finalCode = baseCode;
  let counter = 1;

  while (true) {
    const existing = await c.env.DB.prepare(
      "SELECT id FROM locations WHERE code = ?"
    ).bind(finalCode).first();

    if (!existing) break;

    finalCode = `${baseCode}${counter}`;
    counter++;
  }

  // =========================
  // ✨ FORMAT INSTAGRAM HANDLE (optional)
  // =========================

  let formattedInstagram = null;

  if (instagram_handle) {
    formattedInstagram = instagram_handle.trim();

    // ensure starts with @
    if (formattedInstagram && !formattedInstagram.startsWith("@")) {
      formattedInstagram = "@" + formattedInstagram;
    }
  }

  // =========================
  // 💾 INSERT LOCATION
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
      instagram_handle
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
    formattedInstagram || null   // ✅ SAFE OPTIONAL
  )
  .run();

  // =========================
  // 🔐 TOKEN
  // =========================

  const token = await sign(
    {
      location_id: result.meta.last_row_id,
      brand_name,
      location_name,
      location_code: finalCode,
      latitude: parseFloat(latitude),
      longitude: parseFloat(longitude),
      instagram_handle: formattedInstagram || null, // ✅ optional in token
      exp: Math.floor(Date.now() / 1000) + (8 * 60 * 60)
    },
    c.env.JWT_SECRET
  );

  return c.json({ token });
});

// =====================
// LOGIN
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

  const token = await sign(
    {
      location_id: user.id,
      brand_name: user.brand_name,
      location_name: user.location_name,
      logo_url: user.logo_url,
      location_code: user.code,
      latitude: user.latitude,
      longitude: user.longitude,
      exp: Math.floor(Date.now() / 1000) + (8 * 60 * 60)
    },
    c.env.JWT_SECRET
  );

  return c.json({ token });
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

export default app;

