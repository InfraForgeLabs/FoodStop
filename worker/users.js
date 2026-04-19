import { Hono } from "hono";
import { authenticate } from "./auth.js";
import { hashPassword, verifyPassword } from "./hash.js";
import { sign } from "hono/jwt";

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
    SELECT id, name, role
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
// CREATE USER (HASHED PIN)
// =====================
app.post("/admin/users/create", async (c) => {

  const payload = await authenticate(c);
  if (!payload) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  if (payload.role !== "admin") {
    return c.json({ error: "Access denied" }, 403);
  }

  const body = await c.req.json();

  const name = (body.name || "").trim();
  const role = body.role;
  const pin = (body.pin || "").trim();

  // =====================
  // VALIDATION
  // =====================
  if (!name || !role || !pin) {
    return c.json({ error: "Missing fields" }, 400);
  }

  if (!["captain", "waiter"].includes(role)) {
    return c.json({ error: "Only captain or waiter allowed" }, 400);
  }

  if (pin.length < 4) {
    return c.json({ error: "PIN must be at least 4 digits" }, 400);
  }

  // =====================
  // 🔐 HASH PIN
  // =====================
  const hashedPin = await hashPassword(pin);

  // =====================
  // INSERT USER
  // =====================
  await c.env.DB.prepare(`
    INSERT INTO users (name, role, pin, location_id)
    VALUES (?, ?, ?, ?)
  `)
  .bind(name, role, hashedPin, payload.location_id)
  .run();

  return c.json({ success: true });
});


// =====================
// DELETE USER (ADMIN PROTECTED)
// =====================
app.post("/admin/users/delete", async (c) => {

  const payload = await authenticate(c);
  if (!payload) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  // 🔒 Only admin can delete
  if (payload.role !== "admin") {
    return c.json({ error: "Access denied" }, 403);
  }

  const body = await c.req.json();
  const id = body.id;

  if (!id) {
    return c.json({ error: "Missing user id" }, 400);
  }

  // =====================
  // 🔍 CHECK USER
  // =====================
  const user = await c.env.DB.prepare(`
    SELECT id, role FROM users
    WHERE id = ? AND location_id = ?
  `)
  .bind(id, payload.location_id)
  .first();

  if (!user) {
    return c.json({ error: "User not found" }, 404);
  }

  // 🔒 PROTECT ADMIN
  if (user.role === "admin") {
    return c.json({ error: "Cannot delete admin user" }, 403);
  }

  // =====================
  // DELETE USER
  // =====================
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
// =====================

app.post("/pin-login", async (c) => {

  const body = await c.req.json();

  const username = (body.username || "").trim();
  const pin = (body.pin || "").trim();
  const location_code = body.location_code;

  if (!username || !pin || !location_code) {
    return c.json({ error: "Missing fields" }, 400);
  }

  // =====================
  // GET LOCATION
  // =====================
  const location = await c.env.DB.prepare(`
    SELECT id, location_name
    FROM locations
    WHERE code = ?
    LIMIT 1
  `)
  .bind(location_code)
  .first();

  if (!location) {
    return c.json({ error: "Invalid location" }, 400);
  }

  // =====================
  // GET USER
  // =====================
  const user = await c.env.DB.prepare(`
    SELECT id, name, role, pin
    FROM users
    WHERE location_id = ?
    AND name = ?
    AND is_active = 1
    LIMIT 1
  `)
  .bind(location.id, username)
  .first();

  if (!user) {
    return c.json({ error: "User not found" }, 404);
  }

  // =====================
  // VERIFY PIN
  // =====================
  const isValid = await verifyPassword(pin, user.pin);

  if (!isValid) {
    return c.json({ error: "Invalid PIN" }, 401);
  }

  // =====================
  // CREATE JWT
  // =====================
  const payload = {
    user_id: user.id,
    user_name: user.name,
    role: user.role,
    location_id: location.id,
    location_name: location.location_name,
    location_code
  };

  const token = await sign(payload, c.env.JWT_SECRET);

  return c.json({
    success: true,
    token,
    user: {
      id: user.id,
      name: user.name,
      role: user.role
    }
  });
});

// =====================
// UPDATE USER PIN
// =====================
app.post("/admin/users/update-pin", async (c) => {

  const payload = await authenticate(c);
  if (!payload) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  // 🔒 Only admin allowed
  if (payload.role !== "admin") {
    return c.json({ error: "Access denied" }, 403);
  }

  const body = await c.req.json();

  const id = body.id;
  const pin = (body.pin || "").trim();

  // =====================
  // VALIDATION
  // =====================
  if (!id || !pin) {
    return c.json({ error: "Missing fields" }, 400);
  }

  if (!/^\d{4}$/.test(pin)) {
    return c.json({ error: "PIN must be exactly 4 digits" }, 400);
  }

  // =====================
  // CHECK USER EXISTS + SAME LOCATION
  // =====================
  const user = await c.env.DB.prepare(`
    SELECT id, role FROM users
    WHERE id = ? AND location_id = ?
  `)
  .bind(id, payload.location_id)
  .first();

  if (!user) {
    return c.json({ error: "User not found" }, 404);
  }

  // 🔒 Prevent admin PIN reset (optional but recommended)
  if (user.role === "admin") {
    return c.json({ error: "Cannot reset admin PIN" }, 403);
  }

  // =====================
  // 🔐 HASH PIN
  // =====================
  const hashedPin = await hashPassword(pin);

  // =====================
  // UPDATE PIN
  // =====================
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
