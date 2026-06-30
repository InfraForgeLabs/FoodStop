import { Hono } from "hono";
import { authenticate } from "./auth.js";

const app = new Hono();

// =====================
// GET DELIVERY PARTNERS
// =====================
app.get("/delivery-partners", async (c) => {
  const payload = await authenticate(c);

  console.log("AUTH PAYLOAD:", payload);

  const result = await c.env.DB.prepare(`
    SELECT
      id,
      name,
      commission_percent,
      is_active,
      created_at
    FROM delivery_partners
    WHERE location_id = ?
    ORDER BY name
  `)
  .bind(payload.location_id)
  .all();

  console.log("LOCATION:", payload.location_id);
  console.log("RESULT:", result.results);

  return c.json({
    success: true,
    partners: result.results || []
  });
});

// =====================
// GET ACTIVE DELIVERY PARTNERS
// =====================
app.get("/delivery-partners/active", async (c) => {

  const payload = await authenticate(c);

  if (!payload) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const result = await c.env.DB.prepare(`
    SELECT
      id,
      name,
      commission_percent
    FROM delivery_partners
    WHERE location_id = ?
    AND is_active = 1
    ORDER BY name
  `)
  .bind(payload.location_id)
  .all();

  return c.json({
    success: true,
    partners: result.results || []
  });

});


// =====================
// ADD DELIVERY PARTNER
// =====================
app.post("/delivery-partners/add", async (c) => {

  const payload = await authenticate(c);

  if (!payload) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  let {
    name,
    commission_percent
  } = await c.req.json();

  name = (name || "").trim();

  if (!name) {
    return c.json({
      error: "Partner name required"
    }, 400);
  }

  commission_percent =
    Number(commission_percent || 0);

  if (
    isNaN(commission_percent) ||
    commission_percent < 0
  ) {
    return c.json({
      error: "Invalid commission"
    }, 400);
  }

  const exists =
    await c.env.DB.prepare(`
      SELECT id
      FROM delivery_partners
      WHERE location_id = ?
      AND LOWER(name) = LOWER(?)
      LIMIT 1
    `)
    .bind(
      payload.location_id,
      name
    )
    .first();

  if (exists) {
    return c.json({
      error: "Partner already exists"
    }, 400);
  }

  await c.env.DB.prepare(`
    INSERT INTO delivery_partners (
      location_id,
      name,
      commission_percent,
      is_active,
      created_at
    )
    VALUES (
      ?, ?, ?, 1,
      datetime(
        'now',
        '+5 hours',
        '+30 minutes'
      )
    )
  `)
  .bind(
    payload.location_id,
    name,
    commission_percent
  )
  .run();

  return c.json({
    success: true
  });

});


// =====================
// UPDATE DELIVERY PARTNER
// =====================
app.post("/delivery-partners/update", async (c) => {

  const payload = await authenticate(c);

  if (!payload) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  let {
    id,
    name,
    commission_percent
  } = await c.req.json();

  if (!id) {
    return c.json({
      error: "Invalid partner"
    }, 400);
  }

  name = (name || "").trim();

  if (!name) {
    return c.json({
      error: "Partner name required"
    }, 400);
  }

  commission_percent =
    Number(commission_percent || 0);

  if (
    isNaN(commission_percent) ||
    commission_percent < 0
  ) {
    return c.json({
      error: "Invalid commission"
    }, 400);
  }

  await c.env.DB.prepare(`
    UPDATE delivery_partners
    SET
      name = ?,
      commission_percent = ?
    WHERE id = ?
    AND location_id = ?
  `)
  .bind(
    name,
    commission_percent,
    id,
    payload.location_id
  )
  .run();

  return c.json({
    success: true
  });

});


// =====================
// DELETE DELIVERY PARTNER
// =====================
app.post("/delivery-partners/delete", async (c) => {

  const payload = await authenticate(c);

  if (!payload) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const { id } = await c.req.json();

  if (!id) {
    return c.json({
      error: "Invalid partner"
    }, 400);
  }

  await c.env.DB.prepare(`
    UPDATE delivery_partners
    SET is_active = 0
    WHERE id = ?
    AND location_id = ?
  `)
  .bind(
    id,
    payload.location_id
  )
  .run();

  return c.json({
    success: true
  });

});

export default app;
