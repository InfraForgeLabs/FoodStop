import { Hono } from "hono";
import { authenticate } from "./auth.js";

const app = new Hono();


app.get("/admin/loyalty-config", async (c) => {

  const payload = await authenticate(c);

  try {

    const config = await c.env.DB.prepare(`
      SELECT

        enabled,

        type,

        -- 🔥 NEW
        trigger_mode,

        visit_target,

        points_per_order,

        reward_type,

        reward_value,

        reward_item_name,

        reward_item_price

      FROM loyalty_configs

      WHERE location_id = ?

    `)
    .bind(payload.location_id)
    .first();

    // ✅ RETURN NULL IF NOT CONFIGURED
    return c.json({
      config: config || null
    });

  } catch (err) {

    console.error(
      "GET LOYALTY ERROR:",
      err
    );

    return c.json({
      config: null
    });

  }

});

// =====================
// 🔥 ADMIN: SAVE LOYALTY CONFIG
// =====================
app.post("/admin/loyalty-config", async (c) => {

  const payload = await authenticate(c);

  const body = await c.req.json();

  const enabled =
    body.enabled ? 1 : 0;

  const type =
    body.type;

  // 🔥 NEW
  const trigger_mode =
    body.trigger_mode || "order";

  const visit_target =
    Number(body.visit_target);

  const points_per_order =
    Number(body.points_per_order || 0);

  const reward_type =
    "free_item";

  const reward_value =
    body.reward_value || null;

  // =====================
  // ✅ VALIDATION
  // =====================

  if (!type) {
    return c.json(
      { error: "Type required" },
      400
    );
  }

  // 🔥 NEW VALIDATION
  if (
    !["order", "visit"].includes(trigger_mode)
  ) {
    return c.json(
      { error: "Invalid trigger mode" },
      400
    );
  }

  if (
    !visit_target ||
    visit_target <= 0
  ) {
    return c.json(
      { error: "Target required" },
      400
    );
  }

  if (
    type === "points_based" &&
    points_per_order <= 0
  ) {
    return c.json(
      { error: "Points per order required" },
      400
    );
  }

  if (
    type === "visit_based" &&
    !reward_value
  ) {
    return c.json(
      { error: "Reward item required" },
      400
    );
  }

  // =====================
  // 🔥 FETCH REWARD ITEM
  // =====================

  let item = null;

  if (reward_value) {

    item = await c.env.DB.prepare(`
      SELECT
        item_name,
        price
      FROM menu_items
      WHERE id = ?
      AND location_id = ?
    `)
    .bind(
      reward_value,
      payload.location_id
    )
    .first();

  }

  // =====================
  // 🔥 UPSERT CONFIG
  // =====================

  await c.env.DB.prepare(`
    INSERT INTO loyalty_configs (

      location_id,
      enabled,
      type,

      trigger_mode,

      visit_target,
      points_per_order,

      reward_type,
      reward_value,

      reward_item_name,
      reward_item_price,

      created_at,
      updated_at

    )
    VALUES (

      ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,

      datetime('now', '+5 hours', '+30 minutes'),

      datetime('now', '+5 hours', '+30 minutes')

    )

    ON CONFLICT(location_id)
    DO UPDATE SET

      enabled = excluded.enabled,

      type = excluded.type,

      trigger_mode = excluded.trigger_mode,

      visit_target = excluded.visit_target,

      points_per_order = excluded.points_per_order,

      reward_type = excluded.reward_type,

      reward_value = excluded.reward_value,

      reward_item_name = excluded.reward_item_name,

      reward_item_price = excluded.reward_item_price,

      updated_at =
        datetime('now', '+5 hours', '+30 minutes')

  `)
  .bind(

    payload.location_id,

    enabled,

    type,

    trigger_mode, // 🔥 NEW

    visit_target,

    points_per_order,

    reward_type,

    reward_value,

    item?.item_name || null,

    item?.price || null

  )
  .run();

  return c.json({
    success: true
  });

});

// =====================
// 🔥 ADMIN: CREATE / UPDATE PROMO (FINAL - FIXED)
// =====================
app.post("/admin/promotions", async (c) => {
  const payload = await authenticate(c);
  const body = await c.req.json();

  const code = body.code?.toUpperCase().trim();
  const type = ["flat", "percent", "b2g1"].includes(body.type)
    ? body.type
    : "flat";

  const value = Number(body.value || 0);
  const title = body.title?.trim() || code;

  // ✅ NEW: SECTION SUPPORT
  const section = body.section || null;

  if (!code) {
    return c.json({ error: "Promo code required" }, 400);
  }

  // ❗ B2G1 does not need value
  if (type !== "b2g1" && value <= 0) {
    return c.json({ error: "Invalid discount value" }, 400);
  }

  // ✅ NULL = NO EXPIRY
  let valid_until = null;

  if (body.valid_until && body.valid_until.includes("T")) {
    valid_until = body.valid_until.replace("T", " ") + ":00";
  }

  try {
    await c.env.DB.prepare(`
      INSERT INTO promotions (
        location_id,
        code,
        title,
        discount_type,
        discount_value,
        section,
        valid_until,
        is_active
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, 1)
      ON CONFLICT(code, location_id) DO UPDATE SET
        title = excluded.title,
        discount_type = excluded.discount_type,
        discount_value = excluded.discount_value,
        section = excluded.section,
        valid_until = excluded.valid_until,
        is_active = 1
    `)
    .bind(
      payload.location_id,
      code,
      title,
      type,
      value,
      section,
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
// 🔥 ADMIN: GET PROMOS (FINAL)
// =====================
app.get("/admin/promotions", async (c) => {
  const payload = await authenticate(c);

  if (!payload || !payload.location_id) {
    return c.json({ promotions: [] }, 401);
  }

  try {
    const promos = await c.env.DB.prepare(`
      SELECT
        id,
        code,
        title,
        discount_type,
        discount_value,
        section,        -- ✅ include section
        valid_until,
        is_active
      FROM promotions
      WHERE location_id = ?
      ORDER BY id DESC
    `)
    .bind(payload.location_id)
    .all();

    return c.json({ promotions: promos.results || [] });

  } catch (err) {
    console.error("GET PROMOS ERROR:", err);
    return c.json({ promotions: [] });
  }
});

// =====================
// 🔥 BILLING: ACTIVE PROMOS
// =====================
app.get("/admin/promotions/active", async (c) => {

  const location_id = Number(c.req.query("location_id"));

  const promos = await c.env.DB.prepare(`
    SELECT
      id,
      code,
      discount_type,
      discount_value,
      section
    FROM promotions
    WHERE location_id = ?
    AND is_active = 1
    AND (valid_until IS NULL OR valid_until >= datetime('now', '+5 hours', '+30 minutes'))
  `)
  .bind(location_id)
  .all();

  return c.json({ promotions: promos.results || [] });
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
// 🔥 APPLY PROMO (FINAL)
// =====================
export async function applyPromo(DB, location_id, promo_code, total, items) {

  if (!promo_code) return 0;

  const promo = await DB.prepare(`
    SELECT *
    FROM promotions
    WHERE code = ?
    AND location_id = ?
    AND is_active = 1
    AND (valid_until IS NULL OR valid_until >= datetime('now', '+5 hours', '+30 minutes'))
  `)
  .bind(promo_code, location_id)
  .first();

  if (!promo) return 0;

  // =====================
  // 🔹 FLAT
  // =====================
  if (promo.discount_type === "flat") {
    return Number(promo.discount_value || 0);
  }

  // =====================
  // 🔹 PERCENT
  // =====================
  if (promo.discount_type === "percent") {
    return Math.round((total * promo.discount_value) / 100);
  }

  // =====================
  // 🔹 B2G1 (SECTION SUPPORT)
  // =====================
  if (promo.discount_type === "b2g1") {

    if (!items || items.length === 0) return 0;

    // ✅ FILTER BY SECTION
    let eligible = items;

    if (promo.section) {
      eligible = items.filter(i => i.section === promo.section);
    }

    // expand quantities
    let expanded = [];

    eligible.forEach(item => {
      const qty = Number(item.quantity || 1);
      const price = Number(item.price || 0);

      for (let i = 0; i < qty; i++) {
        expanded.push(price);
      }
    });

    if (expanded.length < 3) return 0;

    // sort ascending (cheapest first)
    expanded.sort((a, b) => a - b);

    const freeItems = Math.floor(expanded.length / 3);

    let discount = 0;

    for (let i = 0; i < freeItems; i++) {
      discount += expanded[i];
    }

    return discount;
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
  total,
  items
) {

  let loyaltyDiscount = 0;
  let promoDiscount = 0;

  const loyalty = await applyLoyalty(DB, location_id, mobile);

  if (loyalty?.loyaltyDiscount) {
    loyaltyDiscount = loyalty.loyaltyDiscount;
  }

  promoDiscount = await applyPromo(DB, location_id, promo_code, total, items);

  return {
    loyaltyDiscount,
    promoDiscount,
    finalDiscount: loyaltyDiscount + promoDiscount
  };
}

// =====================
// 🔥 TOGGLE PROMO (SAFE)
// =====================
app.patch("/admin/promotions/:id", async (c) => {
  const payload = await authenticate(c);
  const id = Number(c.req.param("id"));
  const body = await c.req.json();

  if (![0, 1].includes(body.is_active)) {
    return c.json({ error: "Invalid status" }, 400);
  }

  const res = await c.env.DB.prepare(`
    UPDATE promotions
    SET is_active = ?
    WHERE id = ? AND location_id = ?
  `)
  .bind(body.is_active, id, payload.location_id)
  .run();

  if (res.meta.changes === 0) {
    return c.json({ error: "Promo not found" }, 404);
  }

  return c.json({ success: true });
});

// =====================
// 🔥 DELETE PROMO (SAFE)
// =====================
app.delete("/admin/promotions/:id", async (c) => {
  const payload = await authenticate(c);
  const id = Number(c.req.param("id"));

  const res = await c.env.DB.prepare(`
    DELETE FROM promotions
    WHERE id = ? AND location_id = ?
  `)
  .bind(id, payload.location_id)
  .run();

  if (res.meta.changes === 0) {
    return c.json({ error: "Promo not found" }, 404);
  }

  return c.json({ success: true });
});

// =====================
// 🔥 GET MENU ITEMS
// =====================
app.get("/admin/menu-items", async (c) => {
  const payload = await authenticate(c);

  try {
    const items = await c.env.DB.prepare(`
      SELECT id, item_name, price, section
      FROM menu_items
      WHERE location_id = ?
      AND is_active = 1
    `)
    .bind(payload.location_id)
    .all();

    return c.json({ items: items.results || [] });

  } catch (err) {
    console.error("MENU ERROR:", err);
    return c.json({ items: [] });
  }
});

// =====================
// 🔥 ADMIN: GET LOYALTY CUSTOMERS (UPDATED)
// =====================

app.get("/admin/loyalty-customers", async (c) => {

  const payload = await authenticate(c);

  try {

    // =====================
    // 🔥 QUERY PARAMS
    // =====================
    const page = Number(c.req.query("page") || 1);
    const limit = Number(c.req.query("limit") || 20);
    const offset = (page - 1) * limit;

    // =====================
    // 🔥 MAIN DATA QUERY
    // =====================
    const customers = await c.env.DB.prepare(`
      SELECT 
        id,
        name,
        mobile,
        visits,
        points,
        reward_status,
        reward_code,
        rewards_redeemed,
        reward_claimed_at,
        last_visit_at
      FROM loyalty_customers
      WHERE location_id = ?
      ORDER BY last_visit_at DESC
      LIMIT ? OFFSET ?
    `)
    .bind(payload.location_id, limit, offset)
    .all();

    // =====================
    // 🔥 TOTAL COUNT QUERY
    // =====================
    const totalRes = await c.env.DB.prepare(`
      SELECT COUNT(*) as total
      FROM loyalty_customers
      WHERE location_id = ?
    `)
    .bind(payload.location_id)
    .first();

    // =====================
    // ✅ RESPONSE
    // =====================
    return c.json({
      customers: customers.results || [],
      page,
      limit,
      total: totalRes?.total || 0
    });

  } catch (err) {

    console.error("GET CUSTOMERS ERROR:", err);

    return c.json({
      customers: [],
      page: 1,
      limit: 20,
      total: 0
    });
  }

});

export default app;
