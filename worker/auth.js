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
    location_name,
    latitude,
    longitude,
    google_review_url,
    google_map_url
  } = await c.req.json();

  if (!username || !password || !email || !location_name || !latitude || !longitude) {
    return c.json({ error: "All fields required" }, 400);
  }

  const hashed = await hashPassword(password);

  // ===== AUTO GENERATE LOCATION CODE =====
  // Take first 3 letters of location name (remove spaces)
  let baseCode = location_name
    .replace(/[^a-zA-Z]/g, "")   // remove spaces & special chars
    .substring(0, 3)
    .toUpperCase();

  if (baseCode.length < 3) {
    baseCode = (baseCode + "XXX").substring(0, 3);
  }

  // Ensure uniqueness (if same code exists, add number)
  let finalCode = baseCode;
  let counter = 1;

  while (true) {
    const existing = await c.env.DB.prepare(
      "SELECT id FROM locations WHERE code = ?"
    ).bind(finalCode).first();

    if (!existing) break;

    finalCode = baseCode + counter;
    counter++;
  }

  // ===== INSERT LOCATION =====
  const result = await c.env.DB.prepare(`
    INSERT INTO locations (
      location_name,
      admin_username,
      admin_email,
      password_hash,
      latitude,
      longitude,
      google_review_url,
      google_map_url,
      code
    )
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `)
    .bind(
      location_name,
      username,
      email,
      hashed,
      latitude,
      longitude,
      google_review_url || null,
      google_map_url || null,
      finalCode
    )
    .run();

  const token = await sign(
    {
      location_id: result.meta.last_row_id,
      location_name,
      location_code: finalCode,
      latitude: parseFloat(latitude),
      longitude: parseFloat(longitude),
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
      location_name: user.location_name,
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
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const location = await c.env.DB.prepare(`
    SELECT
    location_name,
    latitude,
    longitude,
    google_review_url,
    google_map_url
    FROM locations
    WHERE id = ?
  `)
    .bind(payload.location_id)
    .first();

  return c.json({
    success: true,
    ...location
  });
});

// =====================
// UPDATE LOCATION
// =====================
app.post("/location/update", async (c) => {

  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const { latitude, longitude } = await c.req.json();

  if (!latitude || !longitude) {
    return c.json({ error: "Latitude and longitude required" }, 400);
  }

  await c.env.DB.prepare(`
    UPDATE locations
    SET latitude = ?,
        longitude = ?,
        google_review_url = ?,
        google_map_url = ?
    WHERE id = ?  `)
    .bind(
      latitude,
      longitude,
      google_review_url || null,
      google_map_url || null,
      payload.location_id
    )
    .run();

  return c.json({ success: true });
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
export default app;
