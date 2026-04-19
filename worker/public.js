import { Hono } from "hono";
import { processLoyalty, generateRewardCode, redeemPoints } from "./loyalty.js";

const app = new Hono();


// =====================
// GET PUBLIC MENU (FINAL FIXED - LOYALTY + POINTS)
// =====================
app.get("/public/menu/:code", async (c) => {

  const code = c.req.param("code");

  // =====================
  // 1️⃣ LOCATION
  // =====================
  const location = await c.env.DB.prepare(`
    SELECT
      id,
      location_name,
      brand_name,
      logo_url,
      latitude,
      longitude,
      google_review_url,
      google_map_url,
      instagram_handle
    FROM locations
    WHERE code = ?
  `).bind(code).first();

  if (!location) {
    return c.json({ error: "Invalid location" }, 404);
  }

  const locationId = location.id;

  // =====================
  // 2️⃣ MENU ITEMS
  // =====================
  const items = await c.env.DB.prepare(`
    SELECT id, item_name, price, section, combo_items
    FROM menu_items
    WHERE location_id = ?
    AND is_active = 1
  `).bind(locationId).all();

  const allItems = items.results || [];

  const itemMap = {};
  allItems.forEach(i => {
    itemMap[i.id] = i;
  });

  // =====================
  // 3️⃣ SHIFT STATUS
  // =====================
  const shift = await c.env.DB.prepare(`
    SELECT id
    FROM shifts
    WHERE location_id = ?
    AND is_open = 1
    LIMIT 1
  `).bind(locationId).first();

  // =====================
  // 4️⃣ 🔥 LOYALTY CONFIG (FIXED)
  // =====================
  const loyalty = await c.env.DB.prepare(`
    SELECT 
      enabled,
      type,
      visit_target,
      points_per_order,
      reward_type,
      reward_value,
      reward_item_name,
      reward_item_price
    FROM loyalty_configs
    WHERE location_id = ?
  `).bind(locationId).first();

  // =====================
  // 5️⃣ PROMO
  // =====================
  const promoExists = await c.env.DB.prepare(`
    SELECT id
    FROM promotions
    WHERE location_id = ?
    AND is_active = 1
    AND valid_until >= datetime('now','+5 hours','+30 minutes')
    LIMIT 1
  `).bind(locationId).first();

  // =====================
  // 6️⃣ POPULAR ITEMS
  // =====================
  const ranked = await c.env.DB.prepare(`
    SELECT
      oi.item_name,
      SUM(oi.quantity) as total_orders
    FROM order_items oi
    JOIN orders o ON oi.order_id = o.id
    WHERE o.location_id = ?
    AND o.created_at >= datetime('now','-7 days')
    GROUP BY oi.item_name
    ORDER BY total_orders DESC
  `).bind(locationId).all();

  const rankedList = ranked.results || [];
  const popularLimit = Math.floor(rankedList.length * 0.3);

  // =====================
  // 7️⃣ BUILD MENU
  // =====================
  const menuItems = allItems.map(item => {

    if (item.combo_items) {

      let ids = [];

      try {
        ids = JSON.parse(item.combo_items);
      } catch {
        ids = [];
      }

      item.type = "combo";

      item.combo_items = ids.map(id => ({
        item_name: itemMap[id]?.item_name || "Item"
      }));
    }

    const index = rankedList.findIndex(r => r.item_name === item.item_name);

    if (index === 0) {
      item.badge = "most_loved";
      item.badge_en = "👑 Most Loved";
      item.badge_mr = "👑 सर्वात आवडता";
    } else if (index > 0 && index <= 2) {
      item.badge = "bestseller";
      item.badge_en = "🔥 Bestseller";
      item.badge_mr = "🔥 सर्वाधिक विक्री";
    } else if (index > 2 && index <= popularLimit) {
      item.badge = "popular";
      item.badge_en = "⭐ Popular";
      item.badge_mr = "⭐ लोकप्रिय";
    }

    return item;
  });

  // =====================
  // 8️⃣ 🔥 FINAL LOYALTY RESPONSE (CLEAN)
  // =====================
  let loyaltyResponse = { enabled: false };

  if (loyalty && loyalty.enabled) {

    loyaltyResponse = {
      enabled: true,

      // 🔥 MODE
      type: loyalty.type || "visit_based",

      // 🎯 TARGET
      visit_target: loyalty.visit_target || 10,

      // 💰 POINTS
      points_per_order: loyalty.points_per_order || 0,

      // 🎁 REWARD
      reward_type: loyalty.reward_type || "free_item",
      reward_value: loyalty.reward_value || null,

      // ✅ IMPORTANT FIX
      reward_item_name: loyalty.reward_item_name || null,
      reward_item_price: loyalty.reward_item_price || null
    };

    // 🚫 REMOVE ITEM FOR POINTS MODE
    if (loyalty.type === "points_based") {
      loyaltyResponse.reward_item_name = null;
      loyaltyResponse.reward_item_price = null;
    }
  }

  // =====================
  // 9️⃣ RESPONSE
  // =====================
  return c.json({
    location_name: location.location_name,
    brand_name: location.brand_name || "FoodStop",
    logo_url: location.logo_url || "/logo.png",
    latitude: location.latitude,
    longitude: location.longitude,
    google_review_url: location.google_review_url,
    google_map_url: location.google_map_url,
    instagram_handle: location.instagram_handle,
    shift_open: !!shift,

    loyalty: loyaltyResponse,
    promo_enabled: !!promoExists,

    items: menuItems
  });

});

// =====================
// PUBLIC SHIFT STATUS
// =====================
app.get("/public/shift-status/:code", async (c) => {

  const code = c.req.param("code");

  try {

    const location = await c.env.DB.prepare(`
      SELECT id
      FROM locations
      WHERE code = ?
    `)
    .bind(code)
    .first();

    if (!location) {
      return c.json({ is_open: false });
    }

    const shift = await c.env.DB.prepare(`
      SELECT id
      FROM shifts
      WHERE location_id = ?
      AND is_open = 1
      LIMIT 1
    `)
    .bind(location.id)
    .first();

    return c.json({
      is_open: shift ? true : false
    });

  } catch (err) {
    return c.json({ is_open: false });
  }
});

// =====================
// PUBLIC QR SESSION
// =====================

app.post("/public/start-session/:code", async (c) => {

  const code = c.req.param("code");

  const location = await c.env.DB.prepare(`
    SELECT id
    FROM locations
    WHERE code = ?
  `).bind(code).first();

  if (!location) {
    return c.json({ error: "Invalid location" }, 404);
  }

  const token = crypto.randomUUID();

  /* cleanup sessions older than 10 days */
  await c.env.DB.prepare(`
    DELETE FROM public_sessions
    WHERE expires_at < datetime('now','+5 hours','+30 minutes')
  `).run();

  await c.env.DB.prepare(`
    INSERT INTO public_sessions (
      location_id,
      session_token,
      created_at,
      expires_at
    )
    VALUES (
      ?, ?, 
      datetime('now','+5 hours','+30 minutes'),
      datetime('now','+5 hours','+30 minutes','+2 hours')
    )
  `)
  .bind(location.id, token)
  .run();

  return c.json({
    session_token: token
  });

});

// =====================
// PUBLIC ORDER (FINAL - SECURE + CLEAN)
// =====================
app.post("/public/order", async (c) => {

  let body = {};

  try {
    body = await c.req.json();
  } catch {
    return c.json({ success: false, error: "Invalid JSON" }, 400);
  }

  // =====================
  // 🔥 INPUT SANITIZATION
  // =====================
  const location_code = String(body?.location_code || "").trim();
  const items = Array.isArray(body?.items) ? body.items : [];
  const mobile = String(body?.mobile || "").replace(/\D/g, "");
  const session_token = String(body?.session_token || "").trim();

  const orderMode = body?.order_mode === "TABLE" ? "TABLE" : "QUICK";

  let tableNo = null;

  if (orderMode === "TABLE") {
    tableNo = (body?.table_no || "").toString().trim().toUpperCase();
    if (!tableNo) tableNo = "TAKEAWAY";
  }

  // =====================
  // ❌ BASIC VALIDATION
  // =====================
  if (!location_code || items.length === 0) {
    return c.json({ success: false, error: "Invalid request" }, 400);
  }

  try {

    // =====================
    // 📍 LOCATION
    // =====================
    const location = await c.env.DB.prepare(`
      SELECT id, brand_name
      FROM locations
      WHERE code = ?
    `).bind(location_code).first();

    if (!location) {
      return c.json({ success: false, error: "Invalid location" }, 404);
    }

    const locationId = location.id;

    // =====================
    // 🔐 SESSION VALIDATION
    // =====================
    const session = await c.env.DB.prepare(`
      SELECT id FROM public_sessions
      WHERE session_token = ?
      AND location_id = ?
      AND expires_at > datetime('now','+5 hours','+30 minutes')
    `)
    .bind(session_token, locationId)
    .first();

    if (!session) {
      return c.json({ success: false, error: "INVALID_SESSION" }, 400);
    }

    // =====================
    // 🔥 SHIFT CHECK
    // =====================
    const shift = await c.env.DB.prepare(`
      SELECT id
      FROM shifts
      WHERE location_id = ?
      AND is_open = 1
      LIMIT 1
    `)
    .bind(locationId)
    .first();

    if (!shift) {
      return c.json({ success: false, error: "CART_CLOSED" }, 400);
    }

    const shiftId = shift.id;

    // =====================
    // 🔥 LOYALTY LINK
    // =====================
    let loyaltyCustomerId = null;

    if (mobile) {
      const customer = await c.env.DB.prepare(`
        SELECT id FROM loyalty_customers
        WHERE mobile = ?
        AND location_id = ?
      `)
      .bind(mobile, locationId)
      .first();

      if (customer) {
        loyaltyCustomerId = customer.id;
      } else {
        const newCustomer = await c.env.DB.prepare(`
          INSERT INTO loyalty_customers (
            mobile,
            location_id,
            visits,
            points,
            reward_status
          )
          VALUES (?, ?, 0, 0, 'none')
        `)
        .bind(mobile, locationId)
        .run();

        loyaltyCustomerId = newCustomer.meta.last_row_id;
      }
    }

    // =====================
    // 💰 TOTAL CALC
    // =====================
    const validItems = items.filter(i =>
      i && Number(i.price) >= 0 && Number(i.quantity) > 0
    );

    if (validItems.length === 0) {
      return c.json({ success: false, error: "Invalid items" }, 400);
    }

    const total = validItems.reduce(
      (sum, item) =>
        sum + (Number(item.price || 0) * Number(item.quantity || 1)),
      0
    );

    // =====================
    // 🔥 GENERATE KOT
    // =====================
    const kot = await c.env.DB.prepare(`
      UPDATE shifts
      SET kot_counter = kot_counter + 1
      WHERE id = ?
      RETURNING kot_counter
    `)
    .bind(shiftId)
    .first();

    if (!kot) {
      return c.json({ success: false, error: "KOT_FAILED" }, 500);
    }

    const kotNumber = kot.kot_counter;

    // =====================
    // 🧾 CREATE ORDER
    // =====================
    const result = await c.env.DB.prepare(`
      INSERT INTO orders (
        location_id,
        shift_id,
        kot_number,
        order_mode,
        table_no,
        total_amount,
        final_amount,
        customer_mobile,
        loyalty_customer_id,
        user_id,
        user_name,
        status,
        created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending',
        datetime('now','+5 hours','+30 minutes'))
    `)
    .bind(
      locationId,
      shiftId,
      kotNumber,
      orderMode,
      tableNo,
      total,
      total,
      mobile || null,
      loyaltyCustomerId,
      null, // QR → no user
      null
    )
    .run();

    const orderId = result.meta.last_row_id;

    // =====================
    // 🍽️ INSERT ITEMS
    // =====================
    const queries = [];

    for (const item of validItems) {

      const name = item.item_name || item.name || "Item";
      const price = Number(item.price || 0);
      const qty = Number(item.quantity || 1);

      if (item.combo_id && Array.isArray(item.items)) {

        queries.push(
          c.env.DB.prepare(`
            INSERT INTO order_items
            (order_id, item_name, price, quantity, kot_number, status)
            VALUES (?, ?, ?, ?, ?, 'pending')
          `).bind(orderId, name, price, qty, kotNumber)
        );

        for (const sub of item.items) {
          const subName = sub.name || sub.item_name || "Item";

          queries.push(
            c.env.DB.prepare(`
              INSERT INTO order_items
              (order_id, item_name, price, quantity, kot_number, status)
              VALUES (?, ?, 0, ?, ?, 'pending')
            `).bind(orderId, "  ↳ " + subName, qty, kotNumber)
          );
        }

      } else {

        queries.push(
          c.env.DB.prepare(`
            INSERT INTO order_items
            (order_id, item_name, price, quantity, kot_number, status)
            VALUES (?, ?, ?, ?, ?, 'pending')
          `).bind(orderId, name, price, qty, kotNumber)
        );
      }
    }

    await c.env.DB.batch(queries);

    // =====================
    // 📦 RESPONSE
    // =====================
    const brand = (location.brand_name || "FS")
      .replace(/[^a-zA-Z]/g, "")
      .substring(0, 3)
      .toUpperCase();

    return c.json({
      success: true,
      order_id: orderId,
      kot_number: kotNumber,
      order_no: `${brand}-${String(kotNumber).padStart(4, "0")}`,
      total_amount: total,
      order_mode: orderMode,
      table_no: tableNo,
      loyalty_customer_id: loyaltyCustomerId
    });

  } catch (err) {

    console.error("PUBLIC ORDER ERROR:", err);

    return c.json({
      success: false,
      error: "SERVER_ERROR"
    }, 500);
  }
});

// =====================
// PUBLIC ADD ITEMS (UPDATED)
// =====================
app.post("/public/add-items", async (c) => {

  let body = {};

  try {
    body = await c.req.json();
  } catch {
    return c.json({ success: false, error: "Invalid JSON" }, 400);
  }

  const order_id = Number(body?.order_id || 0);
  const items = Array.isArray(body?.items) ? body.items : [];
  const session_token = String(body?.session_token || "").trim();

  if (!order_id || !items.length) {
    return c.json({ success: false, error: "Invalid request" }, 400);
  }

  try {

    // =====================
    // GET ORDER (🔥 include table)
    // =====================
    const order = await c.env.DB.prepare(`
      SELECT id, location_id, shift_id, status, order_mode, table_no
      FROM orders
      WHERE id = ?
    `).bind(order_id).first();

    if (!order) {
      return c.json({ success: false, error: "Order not found" }, 404);
    }

    if (order.status === "paid") {
      return c.json({ success: false, error: "Order already paid" }, 400);
    }

    // =====================
    // SESSION VALIDATION
    // =====================
    const session = await c.env.DB.prepare(`
      SELECT id FROM public_sessions
      WHERE session_token = ?
      AND location_id = ?
      AND expires_at > datetime('now','+5 hours','+30 minutes')
    `)
    .bind(session_token, order.location_id)
    .first();

    if (!session) {
      return c.json({ success: false, error: "INVALID_SESSION" }, 400);
    }

    // =====================
    // CALCULATE TOTAL
    // =====================
    const total = items.reduce(
      (sum, item) =>
        sum + (Number(item.price || 0) * Number(item.quantity || 1)),
      0
    );

    // =====================
    // NEW KOT
    // =====================
    const kot = await c.env.DB.prepare(`
      UPDATE shifts
      SET kot_counter = kot_counter + 1
      WHERE id = ?
      RETURNING kot_counter
    `)
    .bind(order.shift_id)
    .first();

    const kotNumber = kot.kot_counter;

    const queries = [];

    // =====================
    // INSERT ITEMS
    // =====================
    for (const item of items) {

      const name = item.item_name || item.name || "Item";
      const price = Number(item.price || 0);
      const qty = Number(item.quantity || 1);

      if (item.combo_id && Array.isArray(item.items)) {

        // main combo
        queries.push(
          c.env.DB.prepare(`
            INSERT INTO order_items (
              order_id, item_name, price, quantity, kot_number, status
            )
            VALUES (?, ?, ?, ?, ?, 'pending')
          `).bind(order_id, name, price, qty, kotNumber)
        );

        // sub items
        for (const sub of item.items) {

          const subName = sub.name || sub.item_name || "Item";

          queries.push(
            c.env.DB.prepare(`
              INSERT INTO order_items (
                order_id, item_name, price, quantity, kot_number, status
              )
              VALUES (?, ?, 0, ?, ?, 'pending')
            `).bind(order_id, "  ↳ " + subName, qty, kotNumber)
          );
        }

      } else {

        queries.push(
          c.env.DB.prepare(`
            INSERT INTO order_items (
              order_id, item_name, price, quantity, kot_number, status
            )
            VALUES (?, ?, ?, ?, ?, 'pending')
          `).bind(order_id, name, price, qty, kotNumber)
        );
      }
    }

    await c.env.DB.batch(queries);

    // =====================
    // UPDATE TOTAL
    // =====================
    await c.env.DB.prepare(`
      UPDATE orders
      SET total_amount = total_amount + ?,
          final_amount = final_amount + ?
      WHERE id = ?
    `).bind(total, total, order_id).run();

    return c.json({
      success: true,
      order_id,
      kot_number: kotNumber,
      added_total: total,

      // 🔥 OPTIONAL CONTEXT (useful for UI)
      order_mode: order.order_mode,
      table_no: order.table_no
    });

  } catch (err) {

    console.error("PUBLIC ADD ITEMS ERROR:", err);

    return c.json({
      success: false,
      error: "SERVER_ERROR"
    }, 500);
  }
});


// =====================
// GET ITEMS BY KOT (UPDATED WITH TABLE INFO)
// =====================
app.get("/public/order-items/:kot", async (c) => {

  const kot = Number(c.req.param("kot"));

  if (!kot) {
    return c.json({ success: false, error: "Invalid KOT" }, 400);
  }

  try {

    // =====================
    // 🔥 GET ORDER CONTEXT
    // =====================
    const order = await c.env.DB.prepare(`
      SELECT id, order_mode, table_no
      FROM orders
      WHERE kot_number = ?
      LIMIT 1
    `)
    .bind(kot)
    .first();

    // =====================
    // 🔥 GET ITEMS
    // =====================
    const items = await c.env.DB.prepare(`
      SELECT item_name, quantity, status, kot_number
      FROM order_items
      WHERE kot_number = ?
      ORDER BY id ASC
    `)
    .bind(kot)
    .all();

    return c.json({
      success: true,
      kot_number: kot,

      // 🔥 IMPORTANT FIX
      order_mode: order?.order_mode || "QUICK",
      table_no: order?.table_no || null,

      items: items.results || []
    });

  } catch (err) {

    console.error("ORDER ITEMS ERROR:", err);

    return c.json({
      success: false,
      error: "SERVER_ERROR"
    }, 500);
  }
});

// =====================
// LOCATION ACTIVE ORDERS
// =====================

app.get("/public/location-active-orders/:code", async (c) => {

  const code = c.req.param("code");

  try {

    const location = await c.env.DB.prepare(`
      SELECT id
      FROM locations
      WHERE code = ?
    `)
    .bind(code)
    .first();

    if (!location) {
      return c.json({ orders: [] });
    }

    const orders = await c.env.DB.prepare(`
      SELECT kot_number, status
      FROM orders
      WHERE location_id = ?
      AND status IN ('pending','confirmed','ready','paid')
      ORDER BY id DESC
      LIMIT 20
    `)
    .bind(location.id)
    .all();

    return c.json({
      orders: orders.results || []
    });

  } catch (err) {

    console.error("LOCATION ACTIVE ORDERS ERROR:", err);

    return c.json({
      orders: []
    });

  }

});

// =====================
// ORDER STATUS (FINAL FIX)
// =====================
app.get("/public/order-status/:code/:kot", async (c) => {

  const kot = Number(c.req.param("kot"));

  if (!kot || isNaN(kot)) {
    return c.json({ error: "INVALID_KOT" }, 400);
  }

  try {

    const items = await c.env.DB.prepare(`
      SELECT status
      FROM order_items
      WHERE kot_number = ?
    `)
    .bind(kot)
    .all();

    if (!items.results || items.results.length === 0) {
      return c.json({ error: "NOT_FOUND" }, 404);
    }

    const statuses = items.results.map(i => i.status);

    let finalStatus = "pending";

    if (statuses.every(s => s === "ready")) {
      finalStatus = "ready";
    } 
    else if (statuses.some(s => s === "confirmed")) {
      finalStatus = "confirmed";
    }

    return c.json({
      success: true,
      status: finalStatus
    });

  } catch (err) {
    return c.json({ error: err.message }, 500);
  }

});

// =====================
// CUSTOMER ORDERS
// =====================

app.get("/public/customer-orders/:mobile/:code", async (c) => {

  const mobile = c.req.param("mobile");
  const code = c.req.param("code");

  // =====================
  // 📍 GET LOCATION
  // =====================
  const location = await c.env.DB.prepare(`
    SELECT id FROM locations WHERE code = ?
  `).bind(code).first();

  if (!location) {
    return c.json({ orders: [] });
  }

  // =====================
  // 🔥 FETCH KOT-LEVEL DATA
  // =====================
  const kots = await c.env.DB.prepare(`
    SELECT 
      oi.kot_number,
      o.id as order_id,
      o.created_at,

      CASE
        WHEN SUM(CASE WHEN oi.status = 'pending' THEN 1 ELSE 0 END) > 0 THEN 'pending'
        WHEN SUM(CASE WHEN oi.status = 'confirmed' THEN 1 ELSE 0 END) > 0 THEN 'confirmed'
        WHEN SUM(CASE WHEN oi.status = 'ready' THEN 1 ELSE 0 END) > 0 THEN 'ready'
        ELSE 'paid'
      END as status

    FROM order_items oi
    JOIN orders o ON o.id = oi.order_id

    WHERE o.customer_mobile = ?
    AND o.location_id = ?

    GROUP BY oi.kot_number

    ORDER BY oi.kot_number ASC   -- ✅ CRITICAL FIX
  `)
  .bind(mobile, location.id)
  .all();

  const result = [];

  // =====================
  // 🔥 TRACK LAST KOT PER ORDER (ADD-ON LOGIC)
  // =====================
  const lastKotPerOrder = {};

  for (const kot of kots.results || []) {

    let parent_kot = null;

    // =====================
    // ➕ ADD-ON DETECTION
    // =====================
    if (lastKotPerOrder[kot.order_id]) {
      parent_kot = lastKotPerOrder[kot.order_id];
    }

    // update last seen kot
    lastKotPerOrder[kot.order_id] = kot.kot_number;

    // =====================
    // 🔥 FETCH ITEMS FOR THIS KOT
    // =====================
    const items = await c.env.DB.prepare(`
      SELECT 
        item_name, 
        quantity, 
        price, 
        status
      FROM order_items
      WHERE kot_number = ?
    `)
    .bind(kot.kot_number)
    .all();

    result.push({
      order_id: kot.order_id,
      kot_number: kot.kot_number,
      status: kot.status,
      created_at: kot.created_at,
      parent_kot: parent_kot,   // ✅ GENERATED ADD-ON LINK
      items: items.results || []
    });
  }

  // =====================
  // 🔁 OPTIONAL: REVERSE FOR UI (LATEST ON TOP)
  // =====================
  result.reverse();

  return c.json({ orders: result });
});


app.get("/public/customer-order-history/:mobile/:code", async (c) => {

  const mobile = c.req.param("mobile");
  const code = c.req.param("code");

  const location = await c.env.DB.prepare(`
    SELECT id FROM locations WHERE code = ?
  `).bind(code).first();

  if (!location) {
    return c.json({ orders: [] });
  }

  // =====================
  // 🔥 GET ALL PAID ITEMS (STRICT)
  // =====================
  const rows = await c.env.DB.prepare(`
    SELECT 
      oi.order_id,
      oi.item_name,
      oi.quantity,
      oi.price,
      oi.kot_number
    FROM order_items oi
    JOIN orders o ON o.id = oi.order_id

    WHERE o.customer_mobile = ?
    AND o.location_id = ?
    AND oi.status = 'paid'

    ORDER BY oi.order_id DESC, oi.kot_number ASC
  `)
  .bind(mobile, location.id)
  .all();

  const grouped = {};

  for (const row of rows.results || []) {

    // ❌ SKIP BAD DATA
    if(!row || !row.item_name) continue;

    if(!grouped[row.order_id]){
      grouped[row.order_id] = {
        order_id: row.order_id,
        kot: row.kot_number,
        itemsMap: {},
        total: 0
      };
    }

    // ✅ ensure smallest KOT = parent
    if(row.kot_number < grouped[row.order_id].kot){
      grouped[row.order_id].kot = row.kot_number;
    }

    const key = row.item_name;

    if(!grouped[row.order_id].itemsMap[key]){
      grouped[row.order_id].itemsMap[key] = {
        item_name: row.item_name,
        quantity: 0
      };
    }

    const qty = Number(row.quantity || 1);
    const price = Number(row.price || 0);

    grouped[row.order_id].itemsMap[key].quantity += qty;
    grouped[row.order_id].total += price * qty;
  }

  // =====================
  // 🔥 FINAL CLEAN RESULT
  // =====================
  const result = Object.values(grouped)
    .map(o => {
      const items = Object.values(o.itemsMap);

      return {
        order_id: o.order_id,
        kot_number: o.kot,
        items,
        total: o.total,
        status: "paid"
      };
    })
    // ❌ CRITICAL FIX → REMOVE EMPTY ORDERS
    .filter(o => o.items && o.items.length > 0)
    // 🔥 SORT LATEST FIRST
    .sort((a, b) => b.order_id - a.order_id);

  return c.json({ orders: result });
});

// =====================
// LOCATION
// =====================
app.get("/public/locations", async (c) => {

  try {

    const locations = await c.env.DB.prepare(`
      SELECT location_name, code
      FROM locations
      ORDER BY location_name ASC
    `).all();

    return c.json({
      locations: locations.results
    });

  } catch (err) {

    console.error("PUBLIC LOCATIONS ERROR:", err);

    return c.json({
      locations: []
    });
  }
});


// =====================
// LOYALTY
// =====================

app.post("/public/loyalty-register", async (c) => {

  try {

    const body = await c.req.json();

    const name = String(body?.name || "").trim();
    const mobile = String(body?.mobile || "").trim();
    const location_code = String(body?.location_code || "").trim();

    // ✅ VALIDATION
    if (!mobile || !location_code) {
      return c.json({
        success:false,
        error:"MISSING_FIELDS"
      }, 400);
    }

    // =====================
    // GET LOCATION
    // =====================
    const location = await c.env.DB.prepare(`
      SELECT id FROM locations WHERE code = ?
    `)
    .bind(location_code)
    .first();

    if (!location || !location.id) {
      return c.json({
        success:false,
        error:"INVALID_LOCATION"
      }, 404);
    }

    // =====================
    // CHECK EXISTING
    // =====================
    const exists = await c.env.DB.prepare(`
      SELECT id FROM loyalty_customers 
      WHERE mobile = ? AND location_id = ?
    `)
    .bind(mobile, location.id)
    .first();

    // =====================
    // INSERT IF NOT EXISTS
    // =====================
    if (!exists) {

      await c.env.DB.prepare(`
        INSERT INTO loyalty_customers
        (name, mobile, location_id, visits, points, reward_status)
        VALUES (?, ?, ?, 0, 0, 'none')
      `)
      .bind(name || "Customer", mobile, location.id)
      .run();
    }

    return c.json({ success:true });

  } catch (err) {

    console.error("LOYALTY REGISTER ERROR:", err);

    return c.json({
      success:false,
      error:"SERVER_ERROR"
    }, 500);

  }

});


app.get("/public/loyalty-status/:mobile/:code", async (c) => {

  const mobile = c.req.param("mobile");
  const code = c.req.param("code");

  console.log("🔍 LOYALTY STATUS REQUEST:", { mobile, code });

  // =====================
  // 📍 LOCATION
  // =====================
  const location = await c.env.DB.prepare(`
    SELECT id FROM locations WHERE code = ?
  `).bind(code).first();

  if (!location) {
    console.log("❌ INVALID LOCATION");
    return c.json({ success: false, exists: false });
  }

  // =====================
  // 👤 CUSTOMER
  // =====================
  const customer = await c.env.DB.prepare(`
    SELECT name, visits, points, reward_status, reward_code, last_redeemed_at
    FROM loyalty_customers
    WHERE mobile = ? AND location_id = ?
  `)
  .bind(mobile, location.id)
  .first();

  if (!customer) {
    console.log("❌ CUSTOMER NOT FOUND");
    return c.json({ success: false, exists: false });
  }

  console.log("👤 CUSTOMER DATA:", customer);

  // =====================
  // ⏱️ COOLDOWN CHECK (FIXED)
  // =====================
  if (customer.last_redeemed_at) {

    console.log("⏱️ LAST REDEEMED AT:", customer.last_redeemed_at);

    const cooldown = await c.env.DB.prepare(`
      SELECT 
        CASE 
          WHEN datetime(last_redeemed_at, '+12 hours') > datetime('now','+5 hours','+30 minutes')
          THEN 1 ELSE 0 
        END as blocked,
        datetime(last_redeemed_at, '+12 hours') as next_time
      FROM loyalty_customers
      WHERE mobile = ? AND location_id = ?
    `)
    .bind(mobile, location.id)
    .first();

    console.log("🧪 COOLDOWN RESULT:", cooldown);

    if (cooldown?.blocked) {

      return c.json({
        success: false,
        error_code: "COOLDOWN_ACTIVE",
        message: `⏱️ Come back after ${cooldown.next_time}`,

        // 🔥 ADD THIS (CRITICAL FIX)
        exists: true,
        name: customer.name,
        visits: customer.visits || 0,
        points: customer.points || 0,
        reward_status: customer.reward_status,
        reward_code: customer.reward_code,
        last_redeemed_at: customer.last_redeemed_at
      });
    }
    console.log("✅ COOLDOWN EXPIRED");
  }

  // =====================
  // ✅ NORMAL RESPONSE
  // =====================
  console.log("✅ LOYALTY STATUS OK");

  return c.json({
    success: true,
    exists: true,
    name: customer.name,
    visits: customer.visits || 0,
    points: customer.points || 0,
    reward_status: customer.reward_status,
    reward_code: customer.reward_code,
    last_redeemed_at: customer.last_redeemed_at
  });
});

app.post("/public/redeem-points", async (c) => {

  try {
    const body = await c.req.json();

    const mobile = body.mobile;
    const locationCode = body.location_code;

    if (!mobile || !locationCode) {
      return c.json({
        success: false,
        message: "Missing mobile or location"
      }, 400);
    }

    // ✅ SAME LOGIC AS YOUR CURRENT ROUTE
    const location = await c.env.DB.prepare(`
      SELECT id FROM locations WHERE code = ?
    `).bind(locationCode).first();

    if (!location) {
      return c.json({
        success: false,
        message: "Invalid location"
      }, 400);
    }

    // ✅ CALL YOUR EXISTING FUNCTION
    const result = await redeemPoints(c, mobile, location.id);

    return c.json(result);

  } catch (err) {
    console.error("Redeem error:", err);

    return c.json({
      success: false,
      message: "Server error"
    }, 500);
  }

});

// =====================
// LOYALTY CHECK-IN (FINAL PRODUCTION PATCH)
// =====================

app.post("/public/loyalty-checkin", async (c) => {
  try {

    const { mobile, location_code, lang = "en", kot } = await c.req.json();

    console.log("🚀 CHECK-IN START:", { mobile, location_code, kot });

    if (!mobile || !location_code || !kot){
      return c.json({ success:false, error_code:"INVALID_REQUEST" }, 400);
    }

    // =====================
    // LOCATION
    // =====================
    const location = await c.env.DB.prepare(`
      SELECT id FROM locations WHERE code = ?
    `).bind(location_code).first();

    if (!location){
      return c.json({ success:false, error_code:"INVALID_LOCATION" }, 404);
    }

    // =====================
    // SHIFT CHECK
    // =====================
    const shift = await c.env.DB.prepare(`
      SELECT id FROM shifts
      WHERE location_id = ?
      AND is_open = 1
      LIMIT 1
    `).bind(location.id).first();

    if (!shift){
      return c.json({ success:false, error_code:"CART_CLOSED" }, 400);
    }

    // =====================
    // ORDER VALIDATION
    // =====================
    const order = await c.env.DB.prepare(`
      SELECT status, loyalty_given
      FROM orders
      WHERE kot_number = ?
      AND location_id = ?
      ORDER BY id DESC
      LIMIT 1
    `)
    .bind(kot, location.id)
    .first();

    if (!order){
      return c.json({ success:false, error_code:"ORDER_NOT_FOUND" }, 404);
    }

    if (order.status !== "ready" && order.status !== "paid"){
      return c.json({ success:false, error_code:"ORDER_NOT_READY" });
    }

    // =====================
    // ⏱️ COOLDOWN CHECK (KEEP BEFORE IDMP)
    // =====================
    const cooldown = await c.env.DB.prepare(`
      SELECT 
        CASE 
          WHEN datetime(last_visit_at, '+12 hours')
               > datetime('now','+5 hours','+30 minutes')
          THEN 1 ELSE 0 
        END as blocked,

        datetime(last_visit_at, '+5 hours', '+30 minutes', '+12 hours') as next_time_ist,
        datetime(last_visit_at, '+5 hours', '+30 minutes') as last_visit_ist,
        datetime('now','+5 hours','+30 minutes') as now_ist

      FROM loyalty_customers
      WHERE mobile = ? AND location_id = ?
      ORDER BY last_visit_at DESC
      LIMIT 1
    `)
    .bind(mobile, location.id)
    .first();

    if (cooldown?.blocked){

      const customer = await c.env.DB.prepare(`
        SELECT visits, points, reward_status, reward_code, last_redeemed_at
        FROM loyalty_customers
        WHERE mobile = ? AND location_id = ?
      `).bind(mobile, location.id).first();

      return c.json({
        success: false,
        error_code: "COOLDOWN_ACTIVE",
        message: `Check-in already done\n\n⏱️ Come back after ${cooldown.next_time_ist}`,
        visits: customer?.visits || 0,
        points: customer?.points || 0,
        reward_status: customer?.reward_status || "none",
        reward_code: customer?.reward_code || null,
        last_redeemed_at: customer?.last_redeemed_at || null
      });
    }

    // =====================
    // ✅ IDEMPOTENT FIX (CRITICAL)
    // =====================
    if (order.loyalty_given === 1){

      console.log("♻️ Already rewarded (idempotent):", kot);

      const existing = await c.env.DB.prepare(`
        SELECT visits, points, reward_status, reward_code, last_redeemed_at
        FROM loyalty_customers
        WHERE mobile = ? AND location_id = ?
      `).bind(mobile, location.id).first();

      return c.json({
        success: true,
        already_checked_in: true,
        visits: existing?.visits || 0,
        points: existing?.points || 0,
        reward_status: existing?.reward_status || "none",
        reward_code: existing?.reward_code || null,
        last_redeemed_at: existing?.last_redeemed_at || null
      });
    }

    // =====================
    // 🔥 PROCESS LOYALTY
    // =====================
    const result = await processLoyalty(
      c,
      mobile,
      location.id,
      lang
    );

    if (!result){
      return c.json({ success:false, error_code:"LOYALTY_FAILED" });
    }

    // =====================
    // 🔒 SAFE UPDATE (RACE CONDITION FIX)
    // =====================
    const updateResult = await c.env.DB.prepare(`
      UPDATE orders
      SET loyalty_given = 1
      WHERE kot_number = ?
      AND location_id = ?
      AND loyalty_given = 0
    `)
    .bind(kot, location.id)
    .run();

    // 🔥 If no rows updated → already processed by another request
    if (updateResult.meta.changes === 0){

      console.log("⚠️ Race condition handled:", kot);

      const existing = await c.env.DB.prepare(`
        SELECT visits, points, reward_status, reward_code, last_redeemed_at
        FROM loyalty_customers
        WHERE mobile = ? AND location_id = ?
      `).bind(mobile, location.id).first();

      return c.json({
        success: true,
        already_checked_in: true,
        visits: existing?.visits || 0,
        points: existing?.points || 0,
        reward_status: existing?.reward_status || "none",
        reward_code: existing?.reward_code || null,
        last_redeemed_at: existing?.last_redeemed_at || null
      });
    }

    console.log("✅ CHECK-IN SUCCESS:", kot);

    // =====================
    // FINAL STATE
    // =====================
    const updated = await c.env.DB.prepare(`
      SELECT visits, points, reward_status, reward_code, last_redeemed_at
      FROM loyalty_customers
      WHERE mobile = ? AND location_id = ?
    `).bind(mobile, location.id).first();

    return c.json({
      success: true,
      visits: updated?.visits || 0,
      points: updated?.points || 0,
      reward_status: updated?.reward_status || "none",
      reward_code: updated?.reward_code || null,
      last_redeemed_at: updated?.last_redeemed_at || null
    });

  } catch (err) {

    console.error("💥 LOYALTY CHECK-IN ERROR:", err);

    return c.json({
      success:false,
      error: err.message
    }, 500);
  }
});

// =====================
// MARK REVIEW COMPLETED
// =====================

app.post("/public/review-done", async (c) => {

  try {

    const { mobile, location_code } = await c.req.json();

    if(!mobile || !location_code){
      return c.json({ success:false });
    }

    const location = await c.env.DB.prepare(`
      SELECT id FROM locations WHERE code = ?
    `).bind(location_code).first();

    if (!location) {
      return c.json({ success:false });
    }

    await c.env.DB.prepare(`
      UPDATE loyalty_customers
      SET review_done = 1
      WHERE mobile = ? AND location_id = ?
    `)
    .bind(mobile, location.id)
    .run();

    return c.json({ success:true });

  } catch(err){

    console.error("REVIEW DONE ERROR:", err);

    return c.json({ success:false });

  }

});

app.post("/public/review-remind", async (c)=>{

  const { mobile, visits, location_code } = await c.req.json();

  if(!mobile || !location_code){
    return c.json({success:false});
  }

  const location = await c.env.DB.prepare(`
    SELECT id FROM locations WHERE code = ?
  `).bind(location_code).first();

  if (!location) {
    return c.json({ success:false });
  }

  const remindAt = (visits || 0) + 5;

  await c.env.DB.prepare(`
    UPDATE loyalty_customers
    SET review_remind_at = ?
    WHERE mobile = ? AND location_id = ?
  `)
  .bind(remindAt, mobile, location.id)
  .run();

  return c.json({success:true});
});

export default app;
