import { Hono } from "hono";
import { authenticate } from "./auth.js";

const app = new Hono();

// =========================================
// AUTH
// =========================================

app.use("/finance/*", async (c, next) => {

  const user = await authenticate(c);

  if (!user) {

    return c.json({
      error: "Unauthorized"
    }, 401);

  }

  c.set("user", user);

  await next();

});

// =========================================
// FINANCE SUMMARY
// SHARED / SEPARATE INVENTORY AWARE
// INDEX OPTIMIZED
// =========================================

app.get("/finance/summary", async (c) => {

  try {

    const user =
      c.get("user");


    // =====================================
    // CURRENT LOCATION
    // =====================================

    const location_id =
      user.location_id;

    const locationType =
      String(
        user.location_type || "MAIN"
      ).toUpperCase();

    const inventoryMode =
      String(
        user.inventory_mode || "SEPARATE"
      ).toUpperCase();


    // =====================================
    // INVENTORY LOCATION
    // =====================================

    const inventory_location_id =
      user.inventory_location_id ||
      location_id;


    // =====================================
    // LOCATION TYPE
    // =====================================

    let financePurchaseLocationId =
      location_id;


    const isSharedOutlet =
      locationType === "OUTLET" &&
      inventoryMode === "SHARED";


    const isMain =
      locationType === "MAIN";


    const isSeparateOutlet =
      locationType === "OUTLET" &&
      inventoryMode === "SEPARATE";


    // =====================================
    // SHARED OUTLET
    //
    // Shared outlets do not include
    // MAIN kitchen purchases.
    // =====================================

    if (isSharedOutlet) {

      financePurchaseLocationId =
        null;

    }


    // =====================================
    // DATE RANGE
    // =====================================

    const to =
      c.req.query("to");


    const endDate =
      to ||
      new Date()
        .toISOString()
        .split("T")[0];


    // =====================================
    // BUSINESS START DATE
    // =====================================

    const opening =
      await c.env.DB.prepare(`

        SELECT
          created_at

        FROM finance_transactions

        WHERE location_id = ?

        AND type = 'Manual'

        ORDER BY created_at ASC

        LIMIT 1

      `)
      .bind(
        location_id
      )
      .first();


    const startDate =
      opening?.created_at
        ? String(
            opening.created_at
          ).split(" ")[0]
        : endDate;


    // =====================================
    // NEXT DAY
    //
    // We use:
    //
    // created_at >= startDate
    // created_at < nextDay
    //
    // instead of DATE(created_at)
    //
    // This allows indexes to work.
    // =====================================

    const endDateObject =
      new Date(
        `${endDate}T00:00:00Z`
      );


    endDateObject.setUTCDate(
      endDateObject.getUTCDate() + 1
    );


    const nextDay =
      endDateObject
        .toISOString()
        .split("T")[0];


    // =====================================
    // SALES
    //
    // INDEX:
    // idx_orders_location_created_at
    // =====================================

    const sales =
      await c.env.DB.prepare(`

        SELECT

          COALESCE(
            SUM(cash_amount),
            0
          ) AS cash_sales,

          COALESCE(
            SUM(upi_amount),
            0
          ) AS upi_sales

        FROM orders

        WHERE location_id = ?

        AND created_at >= ?

        AND created_at < ?

      `)
      .bind(
        location_id,
        startDate,
        nextDay
      )
      .first();


    // =====================================
    // PURCHASES
    //
    // MAIN:
    // Own purchases
    //
    // SEPARATE OUTLET:
    // Own purchases
    //
    // SHARED OUTLET:
    // Zero purchases
    //
    // INDEX:
    // idx_inventory_purchases_location_purchased_at
    // =====================================

    let purchases = {

      cash_purchase: 0,

      upi_purchase: 0

    };


    if (
      isMain ||
      isSeparateOutlet
    ) {

      const purchaseResult =
        await c.env.DB.prepare(`

          SELECT

            COALESCE(
              SUM(cash_amount),
              0
            ) AS cash_purchase,

            COALESCE(
              SUM(upi_amount),
              0
            ) AS upi_purchase

          FROM inventory_purchases

          WHERE location_id = ?

          AND purchased_at >= ?

          AND purchased_at < ?

        `)
        .bind(
          financePurchaseLocationId,
          startDate,
          nextDay
        )
        .first();


      purchases = {

        cash_purchase:
          Number(
            purchaseResult?.cash_purchase || 0
          ),

        upi_purchase:
          Number(
            purchaseResult?.upi_purchase || 0
          )

      };

    }


    // =====================================
    // OVERHEAD EXPENSES
    //
    // INDEX:
    // idx_overhead_expenses_location_created_at
    // =====================================

    const expenses =
      await c.env.DB.prepare(`

        SELECT

          COALESCE(
            SUM(cash_amount),
            0
          ) AS cash_expense,

          COALESCE(
            SUM(upi_amount),
            0
          ) AS upi_expense

        FROM overhead_expenses

        WHERE location_id = ?

        AND created_at >= ?

        AND created_at < ?

      `)
      .bind(
        location_id,
        startDate,
        nextDay
      )
      .first();


    // =====================================
    // MANUAL FINANCE
    //
    // INDEX:
    // idx_finance_transactions_location_created_at
    // =====================================

    const manual =
      await c.env.DB.prepare(`

        SELECT

          COALESCE(
            SUM(
              CASE

                WHEN wallet = 'CASH'

                AND type = 'Manual'

                THEN amount

                ELSE 0

              END
            ),
            0
          ) AS cash_add,


          COALESCE(
            SUM(
              CASE

                WHEN wallet = 'UPI'

                AND type IN (
                  'Manual',
                  'delivery_settlement'
                )

                THEN amount

                ELSE 0

              END
            ),
            0
          ) AS upi_add,


          COALESCE(
            SUM(
              CASE

                WHEN wallet = 'CASH'

                AND type = 'manual_expense'

                THEN amount

                ELSE 0

              END
            ),
            0
          ) AS cash_manual_expense,


          COALESCE(
            SUM(
              CASE

                WHEN wallet = 'UPI'

                AND type = 'manual_expense'

                THEN amount

                ELSE 0

              END
            ),
            0
          ) AS upi_manual_expense

        FROM finance_transactions

        WHERE location_id = ?

        AND created_at >= ?

        AND created_at < ?

      `)
      .bind(
        location_id,
        startDate,
        nextDay
      )
      .first();


    // =====================================
    // PENDING ONLINE
    //
    // ALWAYS CURRENT OUTLET
    // =====================================

    const pendingOnline =
      await c.env.DB.prepare(`

        SELECT

          COALESCE(
            SUM(final_amount),
            0
          ) AS total

        FROM orders

        WHERE location_id = ?

        AND payment_type = 'Online'

      `)
      .bind(
        location_id
      )
      .first();


    // =====================================
    // CASH BALANCE
    // =====================================

    const cash_balance =

      Number(
        sales?.cash_sales || 0
      )

      +

      Number(
        manual?.cash_add || 0
      )

      -

      Number(
        purchases?.cash_purchase || 0
      )

      -

      Number(
        expenses?.cash_expense || 0
      )

      -

      Number(
        manual?.cash_manual_expense || 0
      );


    // =====================================
    // UPI BALANCE
    // =====================================

    const upi_balance =

      Number(
        sales?.upi_sales || 0
      )

      +

      Number(
        manual?.upi_add || 0
      )

      -

      Number(
        purchases?.upi_purchase || 0
      )

      -

      Number(
        expenses?.upi_expense || 0
      )

      -

      Number(
        manual?.upi_manual_expense || 0
      );


    // =====================================
    // TOTAL BALANCE
    // =====================================

    const total_balance =

      cash_balance +

      upi_balance;


    // =====================================
    // DEBUG
    // =====================================

    console.log(
      "========== FINANCE SUMMARY =========="
    );


    console.log({

      location_id,

      location_type:
        locationType,

      inventory_mode:
        inventoryMode,

      inventory_location_id,

      finance_purchase_location_id:
        financePurchaseLocationId,

      is_main:
        isMain,

      is_shared_outlet:
        isSharedOutlet,

      is_separate_outlet:
        isSeparateOutlet,

      startDate,

      endDate,

      nextDay

    });


    console.log(
      "SALES:",
      sales
    );


    console.log(
      "PURCHASES:",
      purchases
    );


    console.log(
      "EXPENSES:",
      expenses
    );


    console.log(
      "MANUAL:",
      manual
    );


    console.log(
      "PENDING ONLINE:",
      pendingOnline?.total
    );


    console.log({

      cash_balance,

      upi_balance,

      total_balance

    });


    console.log(
      "===================================="
    );


    // =====================================
    // RESPONSE
    // =====================================

    return c.json({

      cash_balance,

      upi_balance,

      total_balance,


      pending_online:

        Number(
          pendingOnline?.total || 0
        ),


      business_start_date:
        startDate,


      // ===================================
      // FRONTEND CONTEXT
      // ===================================

      location_id,

      inventory_location_id,


      location_type:
        locationType,


      inventory_mode:
        inventoryMode,


      // ===================================
      // FINANCE CONTEXT
      // ===================================

      finance_purchase_location_id:
        financePurchaseLocationId,


      shared_kitchen_purchases_excluded:
        isSharedOutlet

    });


  } catch (err) {

    console.error(
      "Finance summary error:",
      err
    );


    return c.json(

      {

        error:
          "Summary failed"

      },

      500

    );

  }

});

// =========================================
// ADD MANUAL ENTRY
// =========================================

app.post("/finance/add", async (c) => {

  try {

    const body =
      await c.req.json();

    const user =
      c.get("user");

    // =====================================
    // VALIDATION
    // =====================================

    if (

      !body.type ||

      !body.wallet ||

      !body.amount

    ) {

      return c.json({

        error:
          "Missing required fields"

      }, 400);

    }

    // =====================================
    // IST TIME
    // =====================================

    const istTime =
      new Date().toLocaleString(

        "sv-SE",

        {
          timeZone:
            "Asia/Kolkata"
        }

      );

    // =====================================
    // INSERT
    // =====================================

    await c.env.DB.prepare(`

      INSERT INTO finance_transactions (

        location_id,
        type,
        wallet,
        amount,
        note,
        created_by,
        created_at

      )

      VALUES (

        ?, ?, ?, ?, ?, ?, ?

      )

    `)

    .bind(

      user.location_id,

      body.type,

      body.wallet,

      Number(body.amount),

      body.note || "",

      user.user_id,

      istTime

    )

    .run();

    // =====================================
    // RESPONSE
    // =====================================

    return c.json({

      success: true,

      message:
        "Transaction added successfully"

    });

  } catch (err) {

    console.error(

      "Finance add error:",

      err

    );

    return c.json({

      error:
        "Add failed"

    }, 500);

  }

});

// =========================================
// TRANSACTIONS
// SHARED / SEPARATE INVENTORY AWARE
// OPTIMIZED FOR INDEXED DATE RANGE QUERIES
// =========================================

app.get("/finance/transactions", async (c) => {

  try {

    const user =
      c.get("user");


    // =====================================
    // CURRENT OUTLET
    // =====================================

    const location_id =
      user.location_id;


    // =====================================
    // INVENTORY LOCATION
    //
    // SHARED:
    //   MAIN
    //
    // SEPARATE:
    //   CURRENT OUTLET
    // =====================================

    const inventory_location_id =
      user.inventory_location_id ||
      location_id;


    // =====================================
    // DATE RANGE
    // =====================================

    const from =
      c.req.query("from");

    const to =
      c.req.query("to");

    const filter =
      c.req.query("filter") || "all";


    // =====================================
    // VALIDATE DATE RANGE
    // =====================================

    if (!from || !to) {

      return c.json(
        {
          error:
            "from and to dates are required"
        },
        400
      );

    }


    // =====================================
    // INDEX-FRIENDLY DATE RANGE
    //
    // Example:
    //
    // from = 2026-01-01
    // to   = 2026-09-03
    //
    // Query:
    //
    // >= 2026-01-01
    // <  2026-09-04
    //
    // This allows SQLite / D1
    // to use composite indexes.
    // =====================================

    const toDate =
      new Date(
        `${to}T00:00:00`
      );

    toDate.setDate(
      toDate.getDate() + 1
    );

    const nextDay =
      toDate
        .toISOString()
        .split("T")[0];


    // =====================================
    // SALES
    //
    // ALWAYS CURRENT OUTLET
    // =====================================

    const orders =
      await c.env.DB.prepare(`

        SELECT

          'SALE' AS source,

          created_at,

          COALESCE(
            cash_amount,
            0
          ) AS cash_amount,

          COALESCE(
            upi_amount,
            0
          ) AS upi_amount,

          CASE

            WHEN payment_type = 'Online'
            THEN final_amount

            ELSE
              COALESCE(
                cash_amount,
                0
              )
              +
              COALESCE(
                upi_amount,
                0
              )

          END AS total_amount,

          'Order Payment'
          AS note

        FROM orders

        WHERE location_id = ?

        AND created_at >= ?

        AND created_at < ?

      `)
      .bind(

        location_id,

        from,

        nextDay

      )
      .all();


    // =====================================
    // PURCHASES
    //
    // IMPORTANT:
    //
    // SHARED:
    //   MAIN inventory purchases
    //
    // SEPARATE:
    //   OUTLET inventory purchases
    //
    // =====================================

    const purchases =
      await c.env.DB.prepare(`

        SELECT

          'PURCHASE' AS source,

          purchased_at
          AS created_at,

          COALESCE(
            cash_amount,
            0
          ) AS cash_amount,

          COALESCE(
            upi_amount,
            0
          ) AS upi_amount,

          total_purchase_cost
          AS total_amount,

          'Inventory Purchase'
          AS note

        FROM inventory_purchases

        WHERE location_id = ?

        AND purchased_at >= ?

        AND purchased_at < ?

      `)
      .bind(

        inventory_location_id,

        from,

        nextDay

      )
      .all();


    // =====================================
    // OVERHEAD EXPENSES
    //
    // ALWAYS CURRENT OUTLET
    // =====================================

    const expenses =
      await c.env.DB.prepare(`

        SELECT

          'EXPENSE'
          AS source,

          created_at,

          COALESCE(
            cash_amount,
            0
          ) AS cash_amount,

          COALESCE(
            upi_amount,
            0
          ) AS upi_amount,

          amount
          AS total_amount,

          name
          AS note

        FROM overhead_expenses

        WHERE location_id = ?

        AND created_at >= ?

        AND created_at < ?

      `)
      .bind(

        location_id,

        from,

        nextDay

      )
      .all();


    // =====================================
    // FINANCE TRANSACTIONS
    //
    // ALWAYS CURRENT OUTLET
    // =====================================

    const manual =
      await c.env.DB.prepare(`

        SELECT

          type AS source,

          created_at,

          CASE

            WHEN wallet = 'CASH'
            THEN amount

            ELSE 0

          END AS cash_amount,

          CASE

            WHEN wallet = 'UPI'
            THEN amount

            ELSE 0

          END AS upi_amount,

          amount AS total_amount,

          note

        FROM finance_transactions

        WHERE location_id = ?

        AND created_at >= ?

        AND created_at < ?

      `)
      .bind(

        location_id,

        from,

        nextDay

      )
      .all();


    // =====================================
    // FILTERS
    // =====================================

    let rows = [];


    // =====================================
    // FINANCE ONLY
    // =====================================

    if (
      filter === "finance"
    ) {

      rows =
        (
          manual?.results || []
        )
        .filter(
          row =>

            row.source !==
            "delivery_expense"

            &&

            row.source !==
            "delivery_settlement"
        );

    }


    // =====================================
    // DELIVERY ONLY
    // =====================================

    else if (
      filter === "delivery"
    ) {

      rows =
        (
          manual?.results || []
        )
        .filter(
          row =>

            row.source ===
            "delivery_expense"

            ||

            row.source ===
            "delivery_settlement"
        );

    }


    // =====================================
    // ALL TRANSACTIONS
    // =====================================

    else {

      rows = [

        ...(orders?.results || []),

        ...(purchases?.results || []),

        ...(expenses?.results || []),

        ...(manual?.results || [])

      ];

    }


    // =====================================
    // SORT
    //
    // Newest transaction first
    // =====================================

    rows.sort(
      (a, b) =>

        new Date(
          b.created_at
        )
        -
        new Date(
          a.created_at
        )
    );


    // =====================================
    // DEBUG
    // =====================================

    console.log(
      "========== FINANCE TRANSACTIONS =========="
    );

    console.log({

      location_id,

      inventory_location_id,

      location_type:
        user.location_type,

      inventory_mode:
        user.inventory_mode,

      filter,

      from,

      to,

      next_day:
        nextDay,

      sales_count:
        orders?.results?.length || 0,

      purchase_count:
        purchases?.results?.length || 0,

      expense_count:
        expenses?.results?.length || 0,

      manual_count:
        manual?.results?.length || 0,

      total_rows:
        rows.length

    });

    console.log(
      "=========================================="
    );


    // =====================================
    // RESPONSE
    // =====================================

    return c.json(
      rows
    );


  }
  catch (err) {

    console.error(
      "Finance transactions error:",
      err
    );


    return c.json(
      {
        error:
          "Transactions failed"
      },
      500
    );

  }

});


async function getDeliveryPending(DB, locationId, partnerName) {
  const partner = await DB.prepare(`
    SELECT id, name
    FROM delivery_partners
    WHERE location_id = ?
      AND LOWER(name) = LOWER(?)
      AND is_active = 1
    LIMIT 1
  `).bind(locationId, partnerName).first();

  if (!partner) return null;

  const sales = await DB.prepare(`
    SELECT COALESCE(SUM(final_amount), 0) AS total
    FROM orders
    WHERE location_id = ?
      AND payment_type = 'Online'
      AND delivery_partner_id = ?
  `).bind(locationId, partner.id).first();

  const commission = await DB.prepare(`
    SELECT COALESCE(SUM(amount), 0) AS total
    FROM finance_transactions
    WHERE location_id = ?
      AND type = 'delivery_expense'
      AND note = ?
  `).bind(
    locationId,
    `Delivery Commission - ${partner.name}`
  ).first();

  const ads = await DB.prepare(`
    SELECT COALESCE(SUM(amount), 0) AS total
    FROM finance_transactions
    WHERE location_id = ?
      AND type = 'delivery_expense'
      AND note = ?
  `).bind(
    locationId,
    `Ads Payment - ${partner.name}`
  ).first();

  const settlements = await DB.prepare(`
    SELECT COALESCE(SUM(amount), 0) AS total
    FROM finance_transactions
    WHERE location_id = ?
      AND type = 'delivery_settlement'
      AND note = ?
  `).bind(locationId, partner.name).first();

  const pending =
    Number(sales?.total || 0) -
    Number(commission?.total || 0) -
    Number(ads?.total || 0) -
    Number(settlements?.total || 0);

  return {
    partner,
    pending: Math.max(0, Math.round(pending * 100) / 100)
  };
}


async function insertDeliveryDeductionIfPending(
  DB,
  {
    locationId,
    partnerName,
    amount,
    type,
    wallet,
    notePrefix,
    createdBy,
    createdAt = null
  }
) {
  const amountCents = Math.round(amount * 100);

  const result = await DB.prepare(`
    INSERT INTO finance_transactions (
      location_id,
      type,
      wallet,
      amount,
      note,
      created_by,
      created_at
    )
    SELECT
      dp.location_id,
      ?,
      ?,
      ?,
      ? || dp.name,
      ?,
      COALESCE(?, datetime('now'))
    FROM delivery_partners dp
    WHERE dp.location_id = ?
      AND LOWER(dp.name) = LOWER(?)
      AND dp.is_active = 1
      AND ? <= (
        ROUND((
          SELECT COALESCE(SUM(o.final_amount), 0)
          FROM orders o
          WHERE o.location_id = dp.location_id
            AND o.payment_type = 'Online'
            AND o.delivery_partner_id = dp.id
        ) * 100)
        -
        ROUND((
          SELECT COALESCE(SUM(ft.amount), 0)
          FROM finance_transactions ft
          WHERE ft.location_id = dp.location_id
            AND ft.type = 'delivery_expense'
            AND ft.note = 'Delivery Commission - ' || dp.name
        ) * 100)
        -
        ROUND((
          SELECT COALESCE(SUM(ft.amount), 0)
          FROM finance_transactions ft
          WHERE ft.location_id = dp.location_id
            AND ft.type = 'delivery_expense'
            AND ft.note = 'Ads Payment - ' || dp.name
        ) * 100)
        -
        ROUND((
          SELECT COALESCE(SUM(ft.amount), 0)
          FROM finance_transactions ft
          WHERE ft.location_id = dp.location_id
            AND ft.type = 'delivery_settlement'
            AND ft.note = dp.name
        ) * 100)
      )
    LIMIT 1
  `)
    .bind(
      type,
      wallet,
      amountCents / 100,
      notePrefix,
      createdBy,
      createdAt,
      locationId,
      partnerName,
      amountCents
    )
    .run();

  return Number(result.meta?.changes || 0) > 0;
}


// =========================================
// DELIVERY
// =========================================

app.get(
  "/finance/delivery-settlements",
  async (c) => {

    const user = c.get("user");

    const partners =
      await c.env.DB.prepare(`

        SELECT
          id,
          name
        FROM delivery_partners
        WHERE location_id = ?
        AND is_active = 1

      `)
      .bind(user.location_id)
      .all();

    const rows = [];

    for (const p of partners.results) {

      // =====================
      // Total Online Sales
      // =====================

      const sales =
        await c.env.DB.prepare(`

          SELECT
            COALESCE(
              SUM(final_amount),
              0
            ) AS total

          FROM orders

          WHERE location_id = ?
          AND payment_type = 'Online'
          AND delivery_partner_id = ?

        `)
        .bind(
          user.location_id,
          p.id
        )
        .first();


      // =====================
      // Delivery Commission
      // =====================

      const commission =
        await c.env.DB.prepare(`

          SELECT
            COALESCE(
              SUM(amount),
              0
            ) AS total

          FROM finance_transactions

          WHERE location_id = ?
          AND type = 'delivery_expense'
          AND note = ?

        `)
        .bind(
          user.location_id,
          `Delivery Commission - ${p.name}`
        )
        .first();


      // =====================
      // Ads Payment
      // =====================

      const adsPayment =
        await c.env.DB.prepare(`

          SELECT
            COALESCE(
              SUM(amount),
              0
            ) AS total

          FROM finance_transactions

          WHERE location_id = ?
          AND type = 'delivery_expense'
          AND note = ?

        `)
        .bind(
          user.location_id,
          `Ads Payment - ${p.name}`
        )
        .first();


      // =====================
      // Already Settled
      // =====================

      const settled =
        await c.env.DB.prepare(`

          SELECT
            COALESCE(
              SUM(amount),
              0
            ) AS total

          FROM finance_transactions

          WHERE location_id = ?
          AND type = 'delivery_settlement'
          AND note = ?

        `)
        .bind(
          user.location_id,
          p.name
        )
        .first();


      // =====================
      // Calculate Pending
      // =====================

      const totalSales =
        Number(sales?.total || 0);

      const totalCommission =
        Number(commission?.total || 0);

      const totalAdsPayment =
        Number(adsPayment?.total || 0);

      const totalSettled =
        Number(settled?.total || 0);

      const pending =

        totalSales
        -
        totalCommission
        -
        totalAdsPayment
        -
        totalSettled;


      // =====================
      // Response
      // =====================

      rows.push({

        partner_id:
          p.id,

        partner_name:
          p.name,

        total_sales:
          totalSales,

        commission:
          totalCommission,

        ads_payment:
          totalAdsPayment,

        settled:
          totalSettled,

        pending:
          Math.max(
            0,
            pending
          )

      });

    }

    return c.json(rows);

  }
);


app.post(
  "/finance/settle-delivery",
  async (c) => {
    try {
      const body = await c.req.json();
      const user = c.get("user");

      const amount = Number(body.amount);
      const partnerName = String(
        body.partner_name || ""
      ).trim();

      if (
        !Number.isFinite(amount) ||
        amount <= 0 ||
        !partnerName
      ) {
        return c.json({
          success: false,
          error: "Enter a valid settlement amount and delivery partner."
        }, 400);
      }

      const roundedAmount =
        Math.round((amount + Number.EPSILON) * 100) / 100;

      if (roundedAmount <= 0) {
        return c.json({
          success: false,
          error: "Settlement amount must be greater than zero."
        }, 400);
      }

      const balance = await getDeliveryPending(
        c.env.DB,
        user.location_id,
        partnerName
      );

      if (!balance) {
        return c.json({
          success: false,
          error: "Delivery partner not found or inactive."
        }, 404);
      }

      if (roundedAmount > balance.pending) {
        return c.json({
          success: false,
          error: `Settlement exceeds pending balance of ₹${balance.pending.toFixed(2)}.`,
          pending: balance.pending
        }, 400);
      }

      const inserted = await insertDeliveryDeductionIfPending(
        c.env.DB,
        {
          locationId: user.location_id,
          partnerName,
          amount: roundedAmount,
          type: "delivery_settlement",
          wallet: "UPI",
          notePrefix: "Delivery Settlement - ",
          createdBy: user.user_id
        }
      );

      if (!inserted) {
        const latestBalance = await getDeliveryPending(
          c.env.DB,
          user.location_id,
          partnerName
        );

        if (!latestBalance) {
          return c.json({
            success: false,
            error: "Delivery partner not found or inactive."
          }, 404);
        }

        return c.json({
          success: false,
          error: `Settlement exceeds pending balance of ₹${latestBalance.pending.toFixed(2)}.`,
          pending: latestBalance.pending
        }, 400);
      }

      const latestBalance = await getDeliveryPending(
        c.env.DB,
        user.location_id,
        partnerName
      );

      return c.json({
        success: true,
        message: "Delivery settlement recorded successfully.",
        settled_amount: roundedAmount,
        remaining_pending: latestBalance?.pending ?? 0
      });

    } catch (err) {
      console.error("Delivery settlement error:", err);

      return c.json({
        success: false,
        error: "Delivery settlement failed."
      }, 500);
    }
  }
);


app.post(
  "/finance/add-delivery-commission",
  async (c) => {
    try {
      const body = await c.req.json();
      const user = c.get("user");

      const amount = Number(body.amount);
      const partnerName = String(
        body.partner_name || ""
      ).trim();
      const commissionDate = String(
        body.commission_date || ""
      ).trim();

      if (
        !Number.isFinite(amount) ||
        amount <= 0 ||
        !partnerName ||
        !commissionDate
      ) {
        return c.json({
          success: false,
          error: "Invalid commission amount, partner, or date."
        }, 400);
      }

      // Validate date safely
      const parsedDate = new Date(
        `${commissionDate}T00:00:00Z`
      );

      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(commissionDate) ||
        !Number.isFinite(parsedDate.getTime()) ||
        parsedDate.toISOString().slice(0, 10) !== commissionDate
      ) {
        return c.json({
          success: false,
          error: "Invalid commission date."
        }, 400);
      }

      const roundedAmount =
        Math.round((amount + Number.EPSILON) * 100) / 100;

      if (roundedAmount <= 0) {
        return c.json({
          success: false,
          error: "Commission amount must be greater than zero."
        }, 400);
      }

      const balance = await getDeliveryPending(
        c.env.DB,
        user.location_id,
        partnerName
      );

      if (!balance) {
        return c.json({
          success: false,
          error: "Delivery partner not found or inactive."
        }, 404);
      }

      if (roundedAmount > balance.pending) {
        return c.json({
          success: false,
          error: `Commission exceeds pending balance of ₹${balance.pending.toFixed(2)}.`,
          pending: balance.pending
        }, 400);
      }

      const istTime = new Date().toLocaleTimeString(
        "en-GB",
        {
          timeZone: "Asia/Kolkata",
          hour12: false
        }
      );

      const createdAt = `${commissionDate} ${istTime}`;

      const inserted = await insertDeliveryDeductionIfPending(
        c.env.DB,
        {
          locationId: user.location_id,
          partnerName,
          amount: roundedAmount,
          type: "delivery_expense",
          wallet: "ONLINE",
          notePrefix: "Delivery Commission - ",
          createdBy: user.user_id,
          createdAt
        }
      );

      if (!inserted) {
        const latestBalance = await getDeliveryPending(
          c.env.DB,
          user.location_id,
          partnerName
        );

        if (!latestBalance) {
          return c.json({
            success: false,
            error: "Delivery partner not found or inactive."
          }, 404);
        }

        return c.json({
          success: false,
          error: `Commission exceeds pending balance of ₹${latestBalance.pending.toFixed(2)}.`,
          pending: latestBalance.pending
        }, 400);
      }

      const latestBalance = await getDeliveryPending(
        c.env.DB,
        user.location_id,
        partnerName
      );

      return c.json({
        success: true,
        message: "Delivery commission added successfully.",
        commission_date: commissionDate,
        commission_amount: roundedAmount,
        remaining_pending: latestBalance?.pending ?? 0
      });

    } catch (err) {
      console.error("Delivery commission error:", err);

      return c.json({
        success: false,
        error: "Commission addition failed."
      }, 500);
    }
  }
);


app.post(
  "/finance/add-delivery-ads",
  async (c) => {
    try {
      const body = await c.req.json();
      const user = c.get("user");

      const amount = Number(body.amount);
      const partnerName = String(
        body.partner_name || ""
      ).trim();
      const adsDate = String(
        body.ads_date || ""
      ).trim();

      if (
        !Number.isFinite(amount) ||
        amount <= 0 ||
        !partnerName ||
        !adsDate
      ) {
        return c.json({
          success: false,
          error: "Invalid ads payment amount, partner, or date."
        }, 400);
      }

      // Validate date safely
      const parsedDate = new Date(
        `${adsDate}T00:00:00Z`
      );

      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(adsDate) ||
        !Number.isFinite(parsedDate.getTime()) ||
        parsedDate.toISOString().slice(0, 10) !== adsDate
      ) {
        return c.json({
          success: false,
          error: "Invalid ads payment date."
        }, 400);
      }

      const roundedAmount =
        Math.round((amount + Number.EPSILON) * 100) / 100;

      if (roundedAmount <= 0) {
        return c.json({
          success: false,
          error: "Ads payment amount must be greater than zero."
        }, 400);
      }

      const balance = await getDeliveryPending(
        c.env.DB,
        user.location_id,
        partnerName
      );

      if (!balance) {
        return c.json({
          success: false,
          error: "Delivery partner not found or inactive."
        }, 404);
      }

      if (roundedAmount > balance.pending) {
        return c.json({
          success: false,
          error: `Ads payment exceeds pending balance of ₹${balance.pending.toFixed(2)}.`,
          pending: balance.pending
        }, 400);
      }

      const istTime = new Date().toLocaleTimeString(
        "en-GB",
        {
          timeZone: "Asia/Kolkata",
          hour12: false
        }
      );

      const createdAt = `${adsDate} ${istTime}`;

      const inserted = await insertDeliveryDeductionIfPending(
        c.env.DB,
        {
          locationId: user.location_id,
          partnerName,
          amount: roundedAmount,
          type: "delivery_expense",
          wallet: "ONLINE",
          notePrefix: "Ads Payment - ",
          createdBy: user.user_id,
          createdAt
        }
      );

      if (!inserted) {
        const latestBalance = await getDeliveryPending(
          c.env.DB,
          user.location_id,
          partnerName
        );

        if (!latestBalance) {
          return c.json({
            success: false,
            error: "Delivery partner not found or inactive."
          }, 404);
        }

        return c.json({
          success: false,
          error: `Ads payment exceeds pending balance of ₹${latestBalance.pending.toFixed(2)}.`,
          pending: latestBalance.pending
        }, 400);
      }

      const latestBalance = await getDeliveryPending(
        c.env.DB,
        user.location_id,
        partnerName
      );

      return c.json({
        success: true,
        message: "Delivery ads payment added successfully.",
        ads_date: adsDate,
        ads_amount: roundedAmount,
        remaining_pending: latestBalance?.pending ?? 0
      });

    } catch (err) {
      console.error("Delivery ads payment error:", err);

      return c.json({
        success: false,
        error: "Ads payment addition failed."
      }, 500);
    }
  }
);


export default app;
