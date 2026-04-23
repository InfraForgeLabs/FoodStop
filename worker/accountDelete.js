import { Hono } from "hono";
import { authenticate } from "./auth.js";
import { verifyPassword } from "./hash.js";
import { deleteLocationData } from "./cleanup.js";

const app = new Hono();

app.post("/account/delete", async (c) => {

  const payload = await authenticate(c);
  if (!payload) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const locationId = payload.location_id;

  const body = await c.req.json();
  const password = body.password?.trim();

  if (!password) {
    return c.json({ error: "Password required" }, 400);
  }

  try {

    const user = await c.env.DB.prepare(`
      SELECT password_hash FROM locations WHERE id = ?
    `).bind(locationId).first();

    if (!user) {
      return c.json({ error: "Account not found" }, 404);
    }

    const isValid = await verifyPassword(password, user.password_hash);

    if (!isValid) {
      return c.json({ error: "Invalid password" }, 401);
    }

    // 🔥 SINGLE CLEANUP CALL
    await deleteLocationData(c.env, locationId);

    return c.json({ success: true });

  } catch (err) {
    console.error("DELETE ACCOUNT ERROR:", err);
    return c.json({ error: err.message }, 500);
  }
});

export default app;
