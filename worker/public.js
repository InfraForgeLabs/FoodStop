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
      google_map_url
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
    shift_open: !!shift,

    // 🔥 FIXED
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
// CREATE PUBLIC ORDER (FINAL WITH POINTS STORAGE)
// =====================
app.post("/public/order", async (c) => {

  let body = {};

  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }

  const location_code = String(body?.location_code || "").trim();
  const items = Array.isArray(body?.items) ? body.items : [];
  const mobile = body?.mobile || "";
  const session_token = String(body?.session_token || "").trim();

  const discount = Number(body?.discount || 0);

  if (!location_code || items.length === 0) {
    return c.json({ error: "Invalid request" }, 400);
  }

  try {

    const location = await c.env.DB.prepare(`
      SELECT id, brand_name
      FROM locations
      WHERE code = ?
    `).bind(location_code).first();

    if (!location) return c.json({ error: "Invalid location" }, 404);

    const locationId = location.id;

    const session = await c.env.DB.prepare(`
      SELECT id FROM public_sessions
      WHERE session_token = ?
      AND location_id = ?
      AND expires_at > datetime('now','+5 hours','+30 minutes')
    `).bind(session_token, locationId).first();

    if (!session) return c.json({ error: "INVALID_SESSION" }, 400);

    const shift = await c.env.DB.prepare(`
      SELECT id FROM shifts
      WHERE location_id = ?
      AND is_open = 1
      LIMIT 1
    `).bind(locationId).first();

    if (!shift) return c.json({ error: "CART_CLOSED" }, 400);

    const shiftId = shift.id;

    // =====================
    // CALCULATE TOTAL
    // =====================
    let total = 0;
    const finalItems = [];

    for (const item of items) {

      const dbItem = await c.env.DB.prepare(`
        SELECT id, item_name, price
        FROM menu_items
        WHERE id = ?
        AND location_id = ?
        AND is_active = 1
      `).bind(item.id, locationId).first();

      if (!dbItem) continue;

      const qty = Number(item.quantity || 1);
      const price = Number(dbItem.price || 0);

      total += price * qty;

      finalItems.push({
        item_name: dbItem.item_name,
        price,
        quantity: qty
      });
    }

    if (!finalItems.length) {
      return c.json({ error: "INVALID_ITEMS" }, 400);
    }

    // =====================
    // 🔥 VALIDATE POINTS (UNCHANGED LOGIC + FIXED COOLDOWN)
    // =====================
    let requiredPoints = 0;
    let canUsePoints = false;

    if (discount > 0 && mobile) {

      const config = await c.env.DB.prepare(`
        SELECT visit_target, reward_item_price
        FROM loyalty_configs
        WHERE location_id = ?
      `).bind(locationId).first();

      const customer = await c.env.DB.prepare(`
        SELECT id, points, last_redeemed_at
        FROM loyalty_customers
        WHERE mobile = ? AND location_id = ?
      `).bind(mobile, locationId).first();

      if (!config || !customer) {
        return c.json({ error: "INVALID_LOYALTY" }, 400);
      }

      requiredPoints = config?.visit_target || 50;
      const rewardValue = config?.reward_item_price || 50;

      // ❌ INVALID DISCOUNT (ANTI-TAMPER)
      if (discount !== rewardValue) {
        return c.json({ error: "INVALID_DISCOUNT" }, 400);
      }

      // ❌ NOT ENOUGH POINTS
      if ((customer.points || 0) < requiredPoints) {
        return c.json({ error: "NOT_ENOUGH_POINTS" }, 400);
      }

      // 🔥 FIXED COOLDOWN (SQL BASED)
      const cooldown = await c.env.DB.prepare(`
        SELECT 
          CASE 
            WHEN datetime(last_redeemed_at, '+12 hours') > datetime('now','+5 hours','+30 minutes')
            THEN 1 ELSE 0 
          END as blocked
        FROM loyalty_customers
        WHERE mobile = ? AND location_id = ?
      `).bind(mobile, locationId).first();

      if (cooldown?.blocked) {
        return c.json({ error: "COOLDOWN_ACTIVE" }, 400);
      }

      canUsePoints = true;
    }

    // =====================
    // APPLY DISCOUNT
    // =====================
    const appliedDiscount = Math.min(discount, total);

    const originalTotal = total;
    const finalTotal = total - appliedDiscount;

    // =====================
    // KOT
    // =====================
    const kot = await c.env.DB.prepare(`
      UPDATE shifts
      SET kot_counter = kot_counter + 1
      WHERE id = ?
      RETURNING kot_counter
    `).bind(shiftId).first();

    const kotNumber = kot.kot_counter;

    // =====================
    // INSERT ORDER
    // =====================
    const result = await c.env.DB.prepare(`
      INSERT INTO orders (
        location_id,
        shift_id,
        kot_number,
        total_amount,
        final_amount,
        points_discount,
        customer_mobile,
        status,
        created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', datetime('now','+5 hours','+30 minutes'))
    `)
    .bind(
      locationId,
      shiftId,
      kotNumber,
      originalTotal,
      finalTotal,
      appliedDiscount,
      mobile
    )
    .run();

    const orderId = result.meta.last_row_id;

    await c.env.DB.batch(
      finalItems.map(i =>
        c.env.DB.prepare(`
          INSERT INTO order_items (order_id,item_name,price,quantity)
          VALUES (?,?,?,?)
        `).bind(orderId, i.item_name, i.price, i.quantity)
      )
    );

    // =====================
    // 🔥 DEDUCT POINTS (UNCHANGED)
    // =====================
    if (canUsePoints && appliedDiscount > 0) {

      await c.env.DB.prepare(`
        UPDATE loyalty_customers
        SET points = points - ?,
            last_redeemed_at = datetime('now','+5 hours','+30 minutes')
        WHERE mobile = ? AND location_id = ?
      `)
      .bind(requiredPoints, mobile, locationId)
      .run();

    }

    const brand = (location.brand_name || "FS")
      .replace(/[^a-zA-Z]/g, "")
      .substring(0,3)
      .toUpperCase();

    return c.json({
      success: true,
      order_no: `${brand}-${String(kotNumber).padStart(4,"0")}`,
      kot_number: kotNumber,
      total: finalTotal,
      original_total: originalTotal,
      points_discount: appliedDiscount
    });

  } catch (err) {
    console.error("ORDER ERROR:", err);
    return c.json({ error: "SERVER_ERROR" }, 500);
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
// ORDER STATUS
// =====================
app.get("/public/order-status/:code/:kot", async (c) => {

  const code = c.req.param("code");
  const kot = Number(c.req.param("kot"))

  if(!kot || isNaN(kot)){
    return c.json({ error: "INVALID_KOT" }, 400)
  }

  try {

    const location = await c.env.DB.prepare(`
      SELECT id
      FROM locations
      WHERE code = ?
    `)
    .bind(code)
    .first();

    if (!location) {
      return c.json({
        success: false,
        error_code: "INVALID_LOCATION"
      }, 404);
    }

    const order = await c.env.DB.prepare(`
      SELECT status
      FROM orders
      WHERE location_id = ?
      AND kot_number = ?
      ORDER BY id DESC
      LIMIT 1
    `)
    .bind(location.id, kot)
    .first();

    if (!order) {
      return c.json({ error: "Order not found" }, 404);
    }

    return c.json({
      status: order.status
    });

  } catch (err) {
    return c.json({ error: err.message }, 500);
  }
});

app.get("/public/customer-orders/:mobile/:code", async (c) => {

  const mobile = c.req.param("mobile");
  const code = c.req.param("code");

  try {

    // =====================
    // GET LOCATION ID
    // =====================
    const location = await c.env.DB.prepare(`
      SELECT id
      FROM locations
      WHERE code = ?
    `)
    .bind(code)
    .first();

    if(!location){
      return c.json({ orders: [] });
    }

    // =====================
    // FETCH ORDERS (FILTERED)
    // =====================
    const orders = await c.env.DB.prepare(`
      SELECT id, kot_number, status, created_at
      FROM orders
      WHERE customer_mobile = ?
      AND location_id = ?
      AND created_at >= datetime('now','-30 days')
      ORDER BY created_at DESC
    `)
    .bind(mobile, location.id)
    .all();

    const result = [];

    for (const order of orders.results || []) {

      const items = await c.env.DB.prepare(`
        SELECT item_name, quantity, price
        FROM order_items
        WHERE order_id = ?
      `)
      .bind(order.id)
      .all();

      result.push({
        kot_number: order.kot_number,
        status: order.status,
        created_at: order.created_at,
        items: items.results || []
      });

    }

    return c.json({
      orders: result
    });

  } catch (err) {

    console.error("CUSTOMER ORDERS ERROR:", err);

    return c.json({ orders: [] });

  }

});

// =====================
// CUSTOMER ACTIVE ORDERS
// =====================

app.get("/public/customer-active-orders/:mobile/:code", async (c) => {

  const mobile = c.req.param("mobile");
  const code = c.req.param("code");

  try {

    const location = await c.env.DB.prepare(`
      SELECT id
      FROM locations
      WHERE code = ?
    `)
    .bind(code)
    .first();

    if(!location){
      return c.json({orders:[]})
    }

    const orders = await c.env.DB.prepare(`
      SELECT kot_number, status
      FROM orders
      WHERE customer_mobile = ?
      AND location_id = ?
      AND status IN ('pending','confirmed','ready')
      ORDER BY id DESC
    `)
    .bind(mobile, location.id)
    .all();

    return c.json({
      orders: orders.results || []
    });

  } catch (err) {

    console.error("CUSTOMER ACTIVE ORDERS ERROR:", err);

    return c.json({ orders: [] });

  }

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
// LOYALTY CHECK-IN (PURE IST - FINAL FIXED)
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

    if (order.loyalty_given === 1){
      return c.json({ success:false, error_code:"ALREADY_REWARDED" });
    }

    // =====================
    // ⏱️ 12 HOUR COOLDOWN (PURE IST)
    // =====================
    const cooldown = await c.env.DB.prepare(`
      SELECT 
        CASE 
          WHEN datetime(last_visit_at, '+5 hours', '+30 minutes', '+12 hours') 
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

    console.log("⏱️ COOLDOWN CHECK:", cooldown);

    // =====================
    // ❌ COOLDOWN ACTIVE → RETURN STATE
    // =====================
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

        // 🔥 IMPORTANT: SEND CURRENT STATE
        visits: customer?.visits || 0,
        points: customer?.points || 0,
        reward_status: customer?.reward_status || "none",
        reward_code: customer?.reward_code || null,
        last_redeemed_at: customer?.last_redeemed_at || null,

        debug: {
          last_visit_ist: cooldown.last_visit_ist,
          now_ist: cooldown.now_ist
        }
      });
    }

    // =====================
    // 🔥 CALL LOYALTY ENGINE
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
    // MARK ORDER AS REWARDED
    // =====================
    await c.env.DB.prepare(`
      UPDATE orders
      SET loyalty_given = 1
      WHERE kot_number = ?
      AND location_id = ?
    `)
    .bind(kot, location.id)
    .run();

    console.log("✅ CHECK-IN SUCCESS:", kot);

    // =====================
    // 🔥 FETCH UPDATED STATE
    // =====================
    const updated = await c.env.DB.prepare(`
      SELECT visits, points, reward_status, reward_code, last_redeemed_at
      FROM loyalty_customers
      WHERE mobile = ? AND location_id = ?
    `).bind(mobile, location.id).first();

    // =====================
    // ✅ FINAL RESPONSE
    // =====================
    return c.json({
      success: true,

      // 🔥 ALWAYS RETURN FULL STATE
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
