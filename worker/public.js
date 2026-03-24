import { Hono } from "hono";
import { processLoyalty, generateRewardCode } from "./loyalty.js";

const app = new Hono();


// =====================
// GET PUBLIC MENU (WITH BRANDING + COMBO + LOYALTY)
// =====================
app.get("/public/menu/:code", async (c) => {

  const code = c.req.param("code");

  // =====================
  // LOAD LOCATION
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
  // LOAD MENU ITEMS
  // =====================
  const items = await c.env.DB.prepare(`
    SELECT id, item_name, price, section, combo_items
    FROM menu_items
    WHERE location_id = ?
    AND is_active = 1
  `).bind(locationId).all();

  const allItems = items.results || [];

  // =====================
  // ITEM MAP
  // =====================
  const itemMap = {};
  allItems.forEach(i => {
    itemMap[i.id] = i;
  });

  // =====================
  // SHIFT STATUS
  // =====================
  const shift = await c.env.DB.prepare(`
    SELECT id
    FROM shifts
    WHERE location_id = ?
    AND is_open = 1
    LIMIT 1
  `).bind(locationId).first();

  // =====================
  // 🔥 LOAD LOYALTY CONFIG (NEW)
  // =====================
  const loyalty = await c.env.DB.prepare(`
    SELECT enabled, type, visit_target,
           reward_type, reward_value
    FROM loyalty_configs
    WHERE location_id = ?
  `).bind(locationId).first();

  // =====================
  // 🔥 CHECK PROMO ENABLED (NEW)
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
  // POPULAR ITEMS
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
  // BUILD MENU
  // =====================
  const menuItems = allItems.map(item => {

    if (item.combo_items) {

      let ids = [];

      try {
        ids = JSON.parse(item.combo_items);
      } catch (e) {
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
  // 🔥 BUILD LOYALTY RESPONSE (SAFE)
  // =====================
  let loyaltyResponse = { enabled: false };

  if (loyalty && loyalty.enabled) {

    let rewardText = "";

    if (loyalty.reward_type === "discount") {
      rewardText = `Get ₹${loyalty.reward_value} OFF`;
    }

    if (loyalty.reward_type === "free_item") {
      rewardText = "Free Item Reward";
    }

    loyaltyResponse = {
      enabled: true,
      type: loyalty.type,
      visit_target: loyalty.visit_target,
      reward_type: loyalty.reward_type,
      reward_value: loyalty.reward_value,
      reward_text: rewardText
    };
  }

  // =====================
  // RESPONSE
  // =====================
  return c.json({
    location_name: location.location_name,
    brand_name: location.brand_name || "FoodStop",
    logo_url: location.logo_url || "/logo.png",
    latitude: location.latitude,
    longitude: location.longitude,
    google_review_url: location.google_review_url,
    google_map_url: location.google_map_url,
    shift_open: shift ? true : false,

    // 🔥 NEW
    loyalty: loyaltyResponse,
    promo_enabled: promoExists ? true : false,

    // existing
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
// CREATE PUBLIC ORDER (FINAL - WITH BRAND ORDER ID)
// =====================
app.post("/public/order", async (c) => {

  let body = {};

  try {
    body = await c.req.json();
  } catch (err) {
    console.log("❌ JSON PARSE ERROR:", err);
    return c.json({ error: "Invalid JSON" }, 400);
  }

  const location_code = String(body?.location_code || "").trim();
  const items = Array.isArray(body?.items) ? body.items : [];
  const mobile = body?.mobile;
  const session_token = String(body?.session_token || "").trim();

  if (!location_code || items.length === 0) {
    return c.json({ error: "Invalid request" }, 400);
  }

  try {

    // =====================
    // 1️⃣ LOCATION (UPDATED)
    // =====================
    const location = await c.env.DB.prepare(`
      SELECT id, code, brand_name
      FROM locations
      WHERE code = ?
      LIMIT 1
    `)
    .bind(location_code)
    .first();

    console.log("🔥 LOCATION FROM DB:", location);

    if (!location || !location.id) {
      return c.json({ error: "Invalid location" }, 404);
    }

    const locationId = Number(location.id);

    // =====================
    // 2️⃣ SESSION
    // =====================
    const session = await c.env.DB.prepare(`
      SELECT id
      FROM public_sessions
      WHERE session_token = ?
      AND location_id = ?
      AND expires_at > datetime('now','+5 hours','+30 minutes')
    `)
    .bind(session_token, locationId)
    .first();

    if (!session) {
      return c.json({ success:false, error_code:"INVALID_SESSION" },400);
    }

    // =====================
    // 3️⃣ SHIFT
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

    if (!shift || !shift.id) {
      return c.json({ success:false, error_code:"CART_CLOSED" },400);
    }

    const shiftId = Number(shift.id);

    // =====================
    // 4️⃣ PROCESS ITEMS
    // =====================
    let total = 0;
    const finalItems = [];

    for (const item of items) {

      // 🔥 COMBO
      if (item?.combo_id && Array.isArray(item?.items)) {

        const comboName = String(item?.item_name || "Combo");
        const comboPrice = Number(item?.price || 0);
        const qty = Number(item?.quantity || 1);

        total += comboPrice * qty;

        finalItems.push({
          item_name: comboName,
          price: comboPrice,
          quantity: qty
        });

        for (const sub of item.items) {
          finalItems.push({
            item_name: "  ↳ " + String(sub?.name || "Item"),
            price: 0,
            quantity: qty
          });
        }

        continue;
      }

      // 🔹 NORMAL ITEM
      if (item?.is_addon || item?.type === "addon") continue;

      const dbItem = await c.env.DB.prepare(`
        SELECT id, item_name, price
        FROM menu_items
        WHERE id = ?
        AND location_id = ?
        AND is_active = 1
      `)
      .bind(Number(item?.id || 0), locationId)
      .first();

      if (!dbItem) continue;

      const qty = Number(item?.quantity || 1);

      let itemPrice = Number(dbItem.price || 0);
      let addonNames = [];

      // 🔥 ADDONS
      if (Array.isArray(item?.addons)) {
        for (const addon of item.addons) {

          const dbAddon = await c.env.DB.prepare(`
            SELECT id, item_name, price
            FROM menu_items
            WHERE id = ?
            AND location_id = ?
            AND is_active = 1
          `)
          .bind(Number(addon?.id || 0), locationId)
          .first();

          if (!dbAddon) continue;

          itemPrice += Number(dbAddon.price || 0);
          addonNames.push(dbAddon.item_name);
        }
      }

      total += itemPrice * qty;

      const finalName = addonNames.length
        ? `${dbItem.item_name} (${addonNames.join(", ")})`
        : dbItem.item_name;

      finalItems.push({
        item_name: finalName,
        price: itemPrice,
        quantity: qty
      });
    }

    if (finalItems.length === 0) {
      return c.json({ success:false, error_code:"INVALID_ITEMS" },400);
    }

    // =====================
    // 5️⃣ KOT
    // =====================
    const kotUpdate = await c.env.DB.prepare(`
      UPDATE shifts
      SET kot_counter = kot_counter + 1
      WHERE id = ?
      RETURNING kot_counter
    `)
    .bind(shiftId)
    .first();

    if (!kotUpdate) {
      return c.json({ success:false, error_code:"KOT_FAILED" },500);
    }

    const nextKot = Number(kotUpdate.kot_counter || 0);

    // =====================
    // 6️⃣ INSERT ORDER
    // =====================
    const safeMobile =
      (typeof mobile === "string" && mobile.trim())
        ? mobile.trim()
        : "";

    const result = await c.env.DB.prepare(`
      INSERT INTO orders (
        location_id,
        shift_id,
        kot_number,
        total_amount,
        customer_mobile,
        status,
        created_at
      )
      VALUES (?, ?, ?, ?, ?, 'pending',
        datetime('now', '+5 hours', '+30 minutes')
      )
    `)
    .bind(
      locationId,
      shiftId,
      nextKot,
      Number(total || 0),
      safeMobile
    )
    .run();

    const orderId = Number(result?.meta?.last_row_id || 0);

    if (!orderId) {
      throw new Error("Order insert failed");
    }

    // =====================
    // 7️⃣ INSERT ITEMS
    // =====================
    const queries = finalItems.map(item =>
      c.env.DB.prepare(`
        INSERT INTO order_items (
          order_id,
          item_name,
          price,
          quantity
        )
        VALUES (?, ?, ?, ?)
      `).bind(orderId, item.item_name, item.price, item.quantity)
    );

    await c.env.DB.batch(queries);

    // =====================
    // 8️⃣ BRAND ORDER NUMBER 🔥
    // =====================
    // ✅ SAFE BRAND NAME
    console.log("🔥 BRAND NAME:", location.brand_name);

    const brandName = (location && location.brand_name && location.brand_name.trim())
      ? location.brand_name
      : "FoodStop";

    // ✅ GENERATE SHORT CODE
    const shortBrand = brandName
      .replace(/[^a-zA-Z]/g, "")
      .substring(0,3)
      .toUpperCase();

    return c.json({
      success: true,
      order_no: `${shortBrand}-${String(nextKot).padStart(4,"0")}`,
      kot_number: nextKot,
      total: Number(total || 0)
    });

  } catch (err) {

    console.error("💥 ORDER ERROR:", err);

    return c.json({
      success:false,
      error_code:"SERVER_ERROR"
    },500);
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
      AND status IN ('pending','confirmed','ready')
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
  const kot = c.req.param("kot");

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
        (name, mobile, location_id, visits, reward_status)
        VALUES (?, ?, ?, 0, 'none')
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

  // ✅ get location
  const location = await c.env.DB.prepare(`
    SELECT id FROM locations WHERE code = ?
  `).bind(code).first();

  if (!location) {
    return c.json({ exists: false });
  }

  const customer = await c.env.DB.prepare(`
    SELECT name, visits, reward_status, reward_code
    FROM loyalty_customers
    WHERE mobile = ? AND location_id = ?
  `)
  .bind(mobile, location.id)
  .first();

  if (!customer) {
    return c.json({ exists: false });
  }

  return c.json({
    exists: true,
    name: customer.name,
    visits: customer.visits || 0,
    reward_status: customer.reward_status,
    reward_code: customer.reward_code
  });
});

// =====================
// LOYALTY CHECK-IN (QR FLOW + GEO VALIDATION)
// =====================

app.post("/public/loyalty-checkin", async (c) => {

  try {

    const { mobile, location_code, lang = "en" } = await c.req.json();

    if (!mobile || !location_code)
      return c.json({
        success:false,
        error_code:"INVALID_REQUEST"
      }, 400);

    const location = await c.env.DB.prepare(`
      SELECT id, latitude, longitude
      FROM locations
      WHERE code = ?
    `).bind(location_code).first();

    if (!location)
      return c.json({
        success:false,
        error_code:"INVALID_LOCATION"
      }, 404);

    // =====================
    // CHECK SHIFT OPEN
    // =====================

    const shift = await c.env.DB.prepare(`
      SELECT id FROM shifts
      WHERE location_id = ?
      AND is_open = 1
      LIMIT 1
    `).bind(location.id).first();

    if (!shift)
      return c.json({
        success:false,
        error_code:"CART_CLOSED"
      }, 400);

    // =====================
    // FETCH CUSTOMER (FIXED)
    // =====================

    const customer = await c.env.DB.prepare(`
      SELECT * FROM loyalty_customers
      WHERE mobile = ? AND location_id = ?
    `).bind(mobile, location.id).first();

    if (!customer)
      return c.json({
        success:false,
        error_code:"CUSTOMER_NOT_FOUND"
      }, 404);

    if (customer.reward_status === "available")
      return c.json({
        success:false,
        error_code:"REWARD_AVAILABLE"
      });

    // =====================
    // 12-HOUR CHECK
    // =====================

    const eligible = await c.env.DB.prepare(`
      SELECT id FROM loyalty_customers
      WHERE id = ?
      AND (
        last_visit_at IS NULL OR
        last_visit_at <= datetime('now', '+5 hours', '+30 minutes', '-12 hours')
      )
    `).bind(customer.id).first();

    if (!eligible) {

      const nextVisit = await c.env.DB.prepare(`
        SELECT datetime(last_visit_at,'+12 hours') AS next_time
        FROM loyalty_customers
        WHERE id = ?
      `)
      .bind(customer.id)
      .first();

      return c.json({
        success:false,
        error_code:"VISIT_LIMIT",
        next_visit_at: nextVisit?.next_time
      });
    }

    // =====================
    // PROCESS LOYALTY (FIXED)
    // =====================

    await processLoyalty(c, mobile, location.id, lang);

    // =====================
    // FETCH UPDATED (FIXED)
    // =====================

    const updated = await c.env.DB.prepare(`
      SELECT visits, reward_status, reward_code, review_done, review_remind_at
      FROM loyalty_customers
      WHERE mobile = ? AND location_id = ?
    `).bind(mobile, location.id).first();

    const remindAt = updated?.review_remind_at ?? 1;

    const show_review =
      (updated?.review_done ?? 0) === 0 &&
      (updated?.visits ?? 0) >= remindAt;

    console.log("LOYALTY DEBUG:", {
      mobile,
      visits: updated?.visits,
      reward_status: updated?.reward_status,
      review_done: updated?.review_done,
      review_remind_at: updated?.review_remind_at,
      remindAt,
      show_review
    });

    return c.json({
      success:true,
      visits: updated?.visits ?? 0,
      reward_status: updated?.reward_status,
      reward_code: updated?.reward_code,
      review_done: updated?.review_done ?? 0,
      review_remind_at: remindAt,
      show_review
    });

  } catch (err) {

    console.error("LOYALTY CHECKIN ERROR:", err);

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
