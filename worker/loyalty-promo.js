import { Hono } from "hono";
import { authenticate } from "./auth.js";

const app = new Hono();


// =====================
// 🔥 ADMIN: GET LOYALTY CONFIG (POINTS VERSION)
// =====================
app.get("/admin/loyalty-config", async (c) => {
  const payload = await authenticate(c);

  const config = await c.env.DB.prepare(`
    SELECT 
      enabled,
      type,
      visit_target,
      points_per_visit,
      reward_type,
      reward_value,
      reward_item_name,
      reward_item_price
    FROM loyalty_configs
    WHERE location_id = ?
  `)
  .bind(payload.location_id)
  .first();

  return c.json({
    config: config || {
      enabled: 0,
      type: "points_based",
      visit_target: 50,
      points_per_visit: 5,
      reward_type: "free_item",
      reward_value: null,
      reward_item_name: null,
      reward_item_price: null
    }
  });
});

// =====================
// 🔥 ADMIN: SAVE LOYALTY CONFIG (POINTS VERSION)
// =====================
app.post("/admin/loyalty-config", async (c) => {
  const payload = await authenticate(c);
  const body = await c.req.json();

  const enabled = body.enabled ? 1 : 0;
  const type = body.type || "visit_based"; // 🔥 OWNER CHOICE
  const visit_target = Number(body.visit_target || 10);
  const points_per_visit = Number(body.points_per_visit || 1);
  const reward_type = body.reward_type || "free_item";
  const reward_value = body.reward_value || null;

  let item = null;

  if (reward_type === "free_item" && reward_value) {
    item = await c.env.DB.prepare(`
      SELECT item_name, price
      FROM menu_items
      WHERE id = ? AND location = ?
    `)
    .bind(reward_value, payload.location_id)
    .first();
  }

  await c.env.DB.prepare(`
    INSERT INTO loyalty_configs (
      location_id,
      enabled,
      type,
      visit_target,
      points_per_visit,
      reward_type,
      reward_value,
      reward_item_name,
      reward_item_price,
      created_at,
      updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', '+5 hours', '+30 minutes'), datetime('now', '+5 hours', '+30 minutes'))
    ON CONFLICT(location_id) DO UPDATE SET
      enabled = excluded.enabled,
      type = excluded.type,
      visit_target = excluded.visit_target,
      points_per_visit = excluded.points_per_visit,
      reward_type = excluded.reward_type,
      reward_value = excluded.reward_value,
      reward_item_name = excluded.reward_item_name,
      reward_item_price = excluded.reward_item_price,
      updated_at = datetime('now', '+5 hours', '+30 minutes')
  `)
  .bind(
    payload.location_id,
    enabled,
    type,
    visit_target,
    points_per_visit,
    reward_type,
    reward_value,
    item?.item_name || null,
    item?.price || null
  )
  .run();

  return c.json({ success: true });
});


// =====================
// 🔥 ADMIN: CREATE / UPDATE PROMO (FINAL FIX)
// =====================
app.post("/admin/promotions", async (c) => {
  const payload = await authenticate(c);
  const body = await c.req.json();

  const code = body.code?.toUpperCase().trim();
  const type = body.type || "flat";
  const value = Number(body.value || 0);

  if (!code) {
    return c.json({ error: "Promo code required" }, 400);
  }

  // 🔥 FORMAT IST DATETIME
  let valid_until;
  if (body.valid_until && body.valid_until.includes("T")) {
    valid_until = body.valid_until.replace("T", " ") + ":00";
  } else {
    valid_until = "2099-12-31 23:59:59";
  }

  try {
    await c.env.DB.prepare(`
      INSERT INTO promotions (
        location_id,
        code,
        discount_type,
        discount_value,
        valid_until,
        is_active
      )
      VALUES (?, ?, ?, ?, ?, 1)
      ON CONFLICT(code, location_id) DO UPDATE SET
        discount_type = excluded.discount_type,
        discount_value = excluded.discount_value,
        valid_until = excluded.valid_until,
        is_active = 1
    `)
    .bind(
      payload.location_id,
      code,
      type,
      value,
      valid_until
    )
    .run();

    return c.json({ success: true });

  } catch (err) {
    console.error("PROMO ERROR:", err);
    return c.json({ error: err.message }, 500);
  }
});

// =====================
// 🔥 ADMIN: GET PROMOS
// =====================
app.get("/admin/promotions", async (c) => {
  const payload = await authenticate(c);

  const promos = await c.env.DB.prepare(`
    SELECT * FROM promotions
    WHERE location_id = ?
    ORDER BY id DESC
  `)
  .bind(payload.location_id)
  .all();

  return c.json({ promotions: promos.results });
});


// =====================
// 🔥 PUBLIC: GET LOYALTY CONFIG
// =====================
export async function getLoyaltyConfig(DB, location_id) {
  const config = await DB.prepare(`
    SELECT enabled, type, visit_target,
           reward_type, reward_value
    FROM loyalty_configs
    WHERE location_id = ?
  `).bind(location_id).first();

  return config || { enabled: 0 };
}


// =====================
// 🔥 APPLY LOYALTY
// =====================
export async function applyLoyalty(DB, location_id, mobile) {

  const config = await DB.prepare(`
    SELECT * FROM loyalty_configs
    WHERE location_id = ?
  `).bind(location_id).first();

  if (!config || !config.enabled) return null;

  const customer = await DB.prepare(`
    SELECT visits, reward_status
    FROM loyalty_customers
    WHERE mobile = ?
    AND location_id = ?
  `).bind(mobile, location_id).first();

  if (!customer) return null;

  // VISIT BASED
  if (config.type === "visit_based") {

    if (customer.visits >= config.visit_target &&
        customer.reward_status === "available") {

      if (config.reward_type === "discount") {
        return { loyaltyDiscount: Number(config.reward_value) };
      }

      if (config.reward_type === "free_item") {
        return { freeItemId: config.reward_value };
      }
    }
  }

  return null;
}


// =====================
// 🔥 APPLY PROMO
// =====================
export async function applyPromo(DB, location_id, promo_code, total) {

  if (!promo_code) return 0;

  const promo = await DB.prepare(`
    SELECT * FROM promotions
    WHERE code = ?
    AND location_id = ?
    AND is_active = 1
    AND valid_until >= datetime('now', '+5 hours', '+30 minutes')
  `)
  .bind(promo_code, location_id)
  .first();

  if (!promo) return 0;

  // FLAT
  if (promo.discount_type === "flat") {
    return Number(promo.discount_value || 0);
  }

  // PERCENT
  if (promo.discount_type === "percent") {
    return Math.round(total * promo.discount_value / 100);
  }

  // B2G1 (basic)
  if (promo.discount_type === "b2g1") {
    return 0; // (you already handle this logic elsewhere)
  }

  return 0;
}


// =====================
// 🔥 COMBINED DISCOUNT ENGINE
// =====================
export async function calculateFinalDiscount(
  DB,
  location_id,
  mobile,
  promo_code,
  total
) {

  let loyaltyDiscount = 0;
  let promoDiscount = 0;

  const loyalty = await applyLoyalty(DB, location_id, mobile);

  if (loyalty?.loyaltyDiscount) {
    loyaltyDiscount = loyalty.loyaltyDiscount;
  }

  promoDiscount = await applyPromo(DB, location_id, promo_code, total);

  return {
    loyaltyDiscount,
    promoDiscount,
    finalDiscount: loyaltyDiscount + promoDiscount
  };
}

// TOGGLE PROMO
app.patch("/admin/promotions/:id", async (c) => {
  const payload = await authenticate(c);
  const id = c.req.param("id");
  const body = await c.req.json();

  await c.env.DB.prepare(`
    UPDATE promotions
    SET is_active = ?
    WHERE id = ? AND location_id = ?
  `)
  .bind(body.is_active, id, payload.location_id)
  .run();

  return c.json({ success: true });
});

// DELETE PROMO
app.delete("/admin/promotions/:id", async (c) => {
  const payload = await authenticate(c);
  const id = c.req.param("id");

  await c.env.DB.prepare(`
    DELETE FROM promotions
    WHERE id = ? AND location_id = ?
  `)
  .bind(id, payload.location_id)
  .run();

  return c.json({ success: true });
});

// =====================
// 🔥 GET MENU ITEMS FOR LOYALTY DROPDOWN
// =====================
app.get("/admin/menu-items", async (c) => {
  const payload = await authenticate(c);

  const items = await c.env.DB.prepare(`
    SELECT id, item_name, price
    FROM menu_items
    WHERE location = ?
    AND is_active = 1
    ORDER BY item_name ASC
  `)
  .bind(payload.location_id)
  .all();

  return c.json({ items: items.results });
});

export default app;
