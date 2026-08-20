import { Hono } from "hono";
import { authenticate } from "./auth.js";

const app = new Hono();


// =====================
// GET SHIFT STATUS
// =====================
app.get("/shift/status", async (c) => {

  const payload = await authenticate(c);
  if (!payload) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const locationId = payload.location_id;

  try {

    const shift = await c.env.DB.prepare(`
      SELECT id
      FROM shifts
      WHERE location_id = ?
      AND is_open = 1
      LIMIT 1
    `)
    .bind(locationId)
    .first();

    return c.json({
      is_open: !!shift
    });

  } catch (err) {
    console.error("SHIFT STATUS ERROR:", err);
    return c.json({ error: err.message }, 500);
  }
});


// =====================
// OPEN SHIFT
// =====================

app.post("/shift/open", async (c) => {

  const payload = await authenticate(c);

  if (!payload) {
    return c.json({
      error: "Unauthorized"
    }, 401);
  }

  const locationId =
    payload.location_id;

  try {

    // =====================
    // 🔥 GET LOCATION
    // =====================

    const location =
      await c.env.DB.prepare(`
        SELECT
          license_key
        FROM locations
        WHERE id = ?
      `)
      .bind(locationId)
      .first();


    // =====================
    // 🟢 DEMO MODE
    // =====================

    if (
      !location ||
      !location.license_key
    ) {

      console.log(
        "🧪 Demo account → skipping license check"
      );

    } else {

      // =====================
      // 🔥 VALIDATE LICENSE
      // =====================

      const license =
        await c.env.DB.prepare(`
          SELECT *
          FROM licenses
          WHERE license_key = ?
        `)
        .bind(
          location.license_key
        )
        .first();

      if (!license) {

        return c.json({
          error: "Invalid license"
        }, 403);

      }

      const now =
        new Date();

      const isLifetime =
        license.plan_type &&
        license.plan_type
          .toLowerCase() === "lifetime";

      if (
        license.status !== "active" ||
        (
          !isLifetime &&
          new Date(
            license.expiry_date
          ) < now
        )
      ) {

        return c.json({
          error:
            "License expired. Please renew."
        }, 403);
      }
    }


    // =====================
    // 🔁 CHECK EXISTING SHIFT
    // =====================

    const existing =
      await c.env.DB.prepare(`
        SELECT
          id
        FROM shifts
        WHERE location_id = ?
        AND is_open = 1
        LIMIT 1
      `)
      .bind(locationId)
      .first();

    if (existing) {

      return c.json({
        success: false,
        error: "Shift already open"
      }, 400);

    }


    // =====================
    // 🚀 OPEN NEW SHIFT
    // =====================
    // KOT counter starts from 0
    // BILL counter starts from 0
    //
    // First KOT  -> 1
    // First BILL -> 1
    //
    // Every new shift gets
    // its own independent bill sequence.

    await c.env.DB.prepare(`
      INSERT INTO shifts (
        location_id,
        opened_at,
        is_open,
        current_kot,
        kot_counter,
        bill_counter
      )
      VALUES (
        ?,
        datetime(
          'now',
          '+5 hours',
          '+30 minutes'
        ),
        1,
        0,
        0,
        0
      )
    `)
    .bind(
      locationId
    )
    .run();


    // =====================
    // 🔎 GET NEW SHIFT
    // =====================

    const newShift =
      await c.env.DB.prepare(`
        SELECT
          id,
          location_id,
          opened_at,
          is_open,
          current_kot,
          kot_counter,
          bill_counter
        FROM shifts
        WHERE location_id = ?
        AND is_open = 1
        ORDER BY id DESC
        LIMIT 1
      `)
      .bind(locationId)
      .first();


    // =====================
    // ✅ SUCCESS
    // =====================

    console.log(
      "🟢 SHIFT OPENED:",
      {
        shift_id: newShift?.id,
        location_id: locationId,
        kot_counter:
          newShift?.kot_counter || 0,
        bill_counter:
          newShift?.bill_counter || 0
      }
    );

    return c.json({

      success: true,

      shift_id:
        newShift?.id,

      kot_counter:
        Number(
          newShift?.kot_counter || 0
        ),

      bill_counter:
        Number(
          newShift?.bill_counter || 0
        )

    });


  } catch (err) {

    console.error(
      "SHIFT OPEN ERROR:",
      err
    );

    return c.json({

      success: false,

      error:
        err.message ||
        "Failed to open shift"

    }, 500);
  }
});

// =====================
// CLOSE SHIFT (SPLIT SUPPORT - FINAL)
// =====================
app.post("/shift/close", async (c) => {

  const payload = await authenticate(c);
  if (!payload) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const locationId = payload.location_id;

  try {

    // =====================
    // GET OPEN SHIFT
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
      return c.json({
        success: false,
        error: "No open shift found"
      }, 400);
    }

    const shiftId = shift.id;

    // =====================
    // 🟢 NOT COOKED → CANCELLED (ORDERS)
    // =====================
    await c.env.DB.prepare(`
      UPDATE orders
      SET status = 'cancelled'
      WHERE shift_id = ?
      AND status IN ('pending', 'confirmed', 'preparing')
      AND money_collected = 0
    `)
    .bind(shiftId)
    .run();

    // =====================
    // 🟢 NOT COOKED → CANCELLED (ITEMS)
    // =====================
    await c.env.DB.prepare(`
      UPDATE order_items
      SET status = 'cancelled'
      WHERE order_id IN (
        SELECT id FROM orders
        WHERE shift_id = ?
        AND status = 'cancelled'
      )
    `)
    .bind(shiftId)
    .run();

    // =====================
    // 🔥 COOKED → WASTED (ORDERS)
    // =====================
    await c.env.DB.prepare(`
      UPDATE orders
      SET status = 'wasted',
          wasted_reason = 'shift_close_unpaid'
      WHERE shift_id = ?
      AND status = 'ready'
      AND money_collected = 0
    `)
    .bind(shiftId)
    .run();

    // =====================
    // 🔥 COOKED → WASTED (ITEMS)
    // =====================
    await c.env.DB.prepare(`
      UPDATE order_items
      SET status = 'wasted'
      WHERE order_id IN (
        SELECT id FROM orders
        WHERE shift_id = ?
        AND status = 'wasted'
      )
    `)
    .bind(shiftId)
    .run();

    // =====================
    // 💰 SHIFT SUMMARY (SPLIT-AWARE)
    // =====================
    const summary = await c.env.DB.prepare(`
      SELECT
        COUNT(*) as total_kot,
        SUM(final_amount) as total_sales,

        -- 🔥 CASH (Cash + Split)
        SUM(
          CASE 
            WHEN payment_type = 'Cash' THEN final_amount
            WHEN payment_type = 'Split' THEN COALESCE(cash_amount, 0)
            ELSE 0
          END
        ) as cash_total,

        -- 🔥 UPI (UPI + Split)
        SUM(
          CASE 
            WHEN payment_type = 'UPI' THEN final_amount
            WHEN payment_type = 'Split' THEN COALESCE(upi_amount, 0)
            ELSE 0
          END
        ) as upi_total,

        -- 🔥 DISCOUNTS
        SUM(
          COALESCE(loyalty_discount,0) + 
          COALESCE(promo_discount,0)
        ) as total_discounts

      FROM orders
      WHERE shift_id = ?
      AND money_collected = 1
      AND status != 'cancelled'
    `)
    .bind(shiftId)
    .first();

    const totalKOT = summary?.total_kot || 0;
    const totalSales = summary?.total_sales || 0;
    const cashTotal = summary?.cash_total || 0;
    const upiTotal = summary?.upi_total || 0;
    const totalDiscounts = summary?.total_discounts || 0;

    // =====================
    // 🔒 CLOSE SHIFT
    // =====================
    await c.env.DB.prepare(`
      UPDATE shifts
      SET is_open = 0,
          closed_at = datetime('now', '+5 hours', '+30 minutes')
      WHERE id = ?
    `)
    .bind(shiftId)
    .run();

    // =====================
    // ✅ RESPONSE
    // =====================
    return c.json({
      success: true,
      reset_print_memory: true,
      summary: {
        total_kot: totalKOT,
        total_sales: totalSales,
        cash_total: cashTotal,
        upi_total: upiTotal,
        total_discounts: totalDiscounts
      }
    });

  } catch (err) {

    console.error("SHIFT CLOSE ERROR:", err);

    return c.json({
      success: false,
      error: err.message
    }, 500);

  }

});

export default app;
