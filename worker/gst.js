import { Hono } from "hono";
import { authenticate } from "./auth.js";

const app = new Hono();

// =====================
// GET GST SETTINGS
// =====================
app.get("/gst/get", async (c) => {

  const payload = await authenticate(c);
  if (!payload) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const data = await c.env.DB.prepare(`
    SELECT *
    FROM location_tax_config
    WHERE location_id = ?
  `)
  .bind(payload.location_id)
  .first();

  // 👉 No config = GST OFF
  if (!data) {
    return c.json({
      success: true,
      gst_enabled: 0
    });
  }

  return c.json({
    success: true,
    ...data
  });
});


// =====================
// SAVE / UPDATE GST (EXCLUSIVE ONLY)
// =====================
app.post("/gst/update", async (c) => {

  const payload = await authenticate(c);
  if (!payload) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const body = await c.req.json();

  const gst_enabled = body.gst_enabled ? 1 : 0;
  const gst_rate = Number(body.gst_rate || 5);

  // 🔥 FORCE EXCLUSIVE
  const gst_type = "exclusive";

  const cgst = Number((gst_rate / 2).toFixed(2));
  const sgst = Number((gst_rate / 2).toFixed(2));

  const gst_number = (body.gst_number || "").trim();
  const legal_name = (body.legal_name || "").trim();
  const address = (body.address || "").trim();

  await c.env.DB.prepare(`
    INSERT INTO location_tax_config
    (
      location_id,
      gst_enabled,
      gst_rate,
      gst_type,
      cgst,
      sgst,
      gst_number,
      legal_name,
      address,
      updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)

    ON CONFLICT(location_id) DO UPDATE SET
      gst_enabled = excluded.gst_enabled,
      gst_rate = excluded.gst_rate,
      gst_type = 'exclusive',
      cgst = excluded.cgst,
      sgst = excluded.sgst,
      gst_number = excluded.gst_number,
      legal_name = excluded.legal_name,
      address = excluded.address,
      updated_at = CURRENT_TIMESTAMP
  `)
  .bind(
    payload.location_id,
    gst_enabled,
    gst_rate,
    gst_type,
    cgst,
    sgst,
    gst_number,
    legal_name,
    address
  )
  .run();

  return c.json({ success: true });
});

export default app;
