import { Hono } from "hono";
import { processLoyalty, generateRewardCode } from "./loyalty.js";

const app = new Hono();


// =====================
// GET PUBLIC MENU
// =====================
app.get("/public/menu/:code", async (c) => {

  const code = c.req.param("code");

  const location = await c.env.DB.prepare(`
    SELECT
      id,
      location_name,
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


  const items = await c.env.DB.prepare(`
    SELECT id, item_name, price, section
    FROM menu_items
    WHERE location_id = ?
    AND is_active = 1
  `).bind(location.id).all();

  /* Check if shift is open */

  const shift = await c.env.DB.prepare(`
    SELECT id
    FROM shifts
    WHERE location_id = ?
    AND is_open = 1
    LIMIT 1
  `).bind(location.id).first();

  return c.json({
    location_name: location.location_name,
    latitude: location.latitude,
    longitude: location.longitude,
    google_review_url: location.google_review_url,
    google_map_url: location.google_map_url,
    shift_open: shift ? true : false,
    items: items.results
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
    WHERE expires_at < datetime('now','-10 days')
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
// CREATE PUBLIC ORDER (WITH OPTIONAL MOBILE + GEO VALIDATION)
// =====================
app.post("/public/order", async (c) => {

  const { location_code, items, mobile, session_token } = await c.req.json();

  if (!location_code || !items || items.length === 0) {
    return c.json({ error: "Invalid request" }, 400);
  }

  try {

    // =====================
    // GET LOCATION
    // =====================

    const location = await c.env.DB.prepare(`
      SELECT id, latitude, longitude
      FROM locations
      WHERE code = ?
    `)
    .bind(location_code)
    .first();

    if (!location) {
      return c.json({ error: "Invalid location" }, 404);
    }


    // =====================
    // SESSION
    // =====================

    const session = await c.env.DB.prepare(`
      SELECT id
      FROM public_sessions
      WHERE session_token = ?
      AND location_id = ?
      AND expires_at > datetime('now')
    `)
    .bind(session_token, location.id)
    .first();

    if (!session) {
      return c.json({
        success:false,
        error_code:"INVALID_SESSION"
      },400);
    }

    // =====================
    // CHECK OPEN SHIFT
    // =====================

    const shift = await c.env.DB.prepare(`
      SELECT id
      FROM shifts
      WHERE location_id = ?
      AND is_open = 1
      LIMIT 1
    `)
    .bind(location.id)
    .first();

    if (!shift) {
      return c.json({
        success: false,
        error_code: "CART_CLOSED"
      }, 400);
    }

    // =====================
    // VALIDATE ITEMS + TOTAL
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
      `)
      .bind(item.id, location.id)
      .first();

      if (!dbItem) continue;

      const qty = Number(item.quantity) || 1;

      total += dbItem.price * qty;

      finalItems.push({
        item_name: dbItem.item_name,
        price: dbItem.price,
        quantity: qty
      });
    }

    if (finalItems.length === 0) {
      return c.json({
        success: false,
        error_code: "INVALID_ITEMS"
      }, 400);
    }

    // =====================
    // ATOMIC KOT GENERATION
    // =====================

    const kotUpdate = await c.env.DB.prepare(`
      UPDATE shifts
      SET kot_counter = kot_counter + 1
      WHERE id = ?
      RETURNING kot_counter
    `)
    .bind(shift.id)
    .first();

    if (!kotUpdate) {
      return c.json({
        success: false,
        error_code: "KOT_FAILED"
      }, 500);
    }

    const nextKot = kotUpdate.kot_counter;

    // =====================
    // INSERT ORDER
    // =====================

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
      location.id,
      shift.id,
      nextKot,
      total,
      mobile || null
    )
    .run();

    const orderId = result.meta.last_row_id;

    // =====================
    // INSERT ORDER ITEMS
    // =====================

    await c.env.DB.batch(
      finalItems.map(item =>
        c.env.DB.prepare(`
          INSERT INTO order_items (
            order_id,
            item_name,
            price,
            quantity
          )
          VALUES (?, ?, ?, ?)
        `)
        .bind(orderId, item.item_name, item.price, item.quantity)
      )
    );

    // =====================
    // RESPONSE
    // =====================

    return c.json({
      success: true,
      order_no: `${location_code}-${String(nextKot).padStart(4,"0")}`,
      kot_number: nextKot,
      total
    });

  } catch (err) {

    console.error("PUBLIC ORDER ERROR:", err);

    return c.json({
      success: false,
      error_code: "SERVER_ERROR"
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

app.get("/public/customer-orders/:mobile", async (c) => {

  const mobile = c.req.param("mobile");

  try {

    const orders = await c.env.DB.prepare(`
      SELECT id, kot_number, status, created_at
      FROM orders
      WHERE customer_mobile = ?
      AND created_at >= datetime('now','-30 days')
      ORDER BY created_at DESC
    `)
    .bind(mobile)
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
  const { name, mobile } = await c.req.json();

  const exists = await c.env.DB.prepare(`
    SELECT id FROM loyalty_customers WHERE mobile = ?
  `).bind(mobile).first();

  if(!exists){
    await c.env.DB.prepare(`
      INSERT INTO loyalty_customers (name,mobile,visits,reward_status)
      VALUES (?, ?, 0, 'none')
    `).bind(name,mobile).run();
  }

  return c.json({ success:true });
});


app.get("/public/loyalty-status/:mobile", async (c) => {

  const mobile = c.req.param("mobile");

  const customer = await c.env.DB.prepare(`
    SELECT name, visits, reward_status, reward_code
    FROM loyalty_customers
    WHERE mobile = ?
  `)
  .bind(mobile)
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
    // FETCH CUSTOMER
    // =====================

    const customer = await c.env.DB.prepare(`
      SELECT * FROM loyalty_customers
      WHERE mobile = ?
    `).bind(mobile).first();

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
    // PROCESS LOYALTY
    // =====================

    await processLoyalty(c, mobile, lang);

    const updated = await c.env.DB.prepare(`
      SELECT visits, reward_status, reward_code, review_done, review_remind_at
      FROM loyalty_customers
      WHERE mobile = ?
    `).bind(mobile).first();

    const remindAt = updated.review_remind_at ?? 1;

    const show_review =
      (updated.review_done ?? 0) === 0 &&
      updated.visits >= remindAt;

    console.log("LOYALTY DEBUG:", {
      mobile,
      visits: updated.visits,
      reward_status: updated.reward_status,
      review_done: updated.review_done,
      review_remind_at: updated.review_remind_at,
      remindAt,
      show_review
    })

    return c.json({
      success:true,
      visits: updated.visits,
      reward_status: updated.reward_status,
      reward_code: updated.reward_code,
      review_done: updated.review_done ?? 0,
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

    const { mobile } = await c.req.json();

    if(!mobile){
      return c.json({ success:false });
    }

    await c.env.DB.prepare(`
      UPDATE loyalty_customers
      SET review_done = 1
      WHERE mobile = ?
    `)
    .bind(mobile)
    .run();

    return c.json({ success:true });

  } catch(err){

    console.error("REVIEW DONE ERROR:", err);

    return c.json({ success:false });

  }

});

app.post("/public/review-remind", async (c)=>{

  const {mobile, visits} = await c.req.json()

  if(!mobile){
    return c.json({success:false})
  }

  const remindAt = (visits || 0) + 5

  await c.env.DB.prepare(`
    UPDATE loyalty_customers
    SET review_remind_at = ?
    WHERE mobile = ?
  `).bind(remindAt, mobile).run()

  return c.json({success:true})
})

export default app;
