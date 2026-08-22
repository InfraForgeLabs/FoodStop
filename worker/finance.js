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
    //
    // This is ONLY for inventory operations.
    //
    // SHARED:
    //   MAIN inventory
    //
    // SEPARATE:
    //   Current outlet inventory
    // =====================================

    const inventory_location_id =
      user.inventory_location_id ||
      location_id;


    // =====================================
    // FINANCE PURCHASE LOCATION
    //
    // IMPORTANT:
    //
    // MAIN:
    //   MAIN pays for MAIN purchases
    //
    // SHARED OUTLET:
    //   Does NOT pay for MAIN kitchen
    //   purchases.
    //
    // SEPARATE OUTLET:
    //   Pays for its own purchases.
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
    // Do NOT include MAIN purchases
    // in outlet wallet.
    // =====================================

    if (isSharedOutlet) {

      financePurchaseLocationId =
        null;

    }


    // =====================================
    // DATE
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
    //
    // Finance belongs to CURRENT LOCATION.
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
      opening?.created_at ||
      endDate;


    // =====================================
    // SALES
    //
    // ALWAYS CURRENT LOCATION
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

        AND DATE(created_at)
        BETWEEN DATE(?) AND DATE(?)

      `)
      .bind(
        location_id,
        startDate,
        endDate
      )
      .first();


    // =====================================
    // PURCHASES
    //
    // MAIN:
    //   MAIN purchases
    //
    // SEPARATE OUTLET:
    //   Own purchases
    //
    // SHARED OUTLET:
    //   ZERO
    //
    // IMPORTANT:
    // Shared outlet uses MAIN inventory,
    // but MAIN purchases do NOT reduce
    // the outlet wallet.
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

          AND DATE(purchased_at)
          BETWEEN DATE(?) AND DATE(?)

        `)
        .bind(
          financePurchaseLocationId,
          startDate,
          endDate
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
    // ALWAYS CURRENT LOCATION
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

        AND DATE(created_at)
        BETWEEN DATE(?) AND DATE(?)

      `)
      .bind(
        location_id,
        startDate,
        endDate
      )
      .first();


    // =====================================
    // MANUAL FINANCE
    //
    // ALWAYS CURRENT LOCATION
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

        AND DATE(created_at)
        BETWEEN DATE(?) AND DATE(?)

      `)
      .bind(
        location_id,
        startDate,
        endDate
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
    // TOTAL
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

      endDate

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


    const from =
      c.req.query("from");

    const to =
      c.req.query("to");

    const filter =
      c.req.query("filter") || "all";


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
              COALESCE(cash_amount, 0)
              +
              COALESCE(upi_amount, 0)

          END AS total_amount,

          'Order Payment'
          AS note

        FROM orders

        WHERE location_id = ?

        AND DATE(created_at)
        BETWEEN DATE(?) AND DATE(?)

      `)
      .bind(
        location_id,
        from,
        to
      )
      .all();


    // =====================================
    // PURCHASES
    //
    // IMPORTANT:
    //
    // SHARED:
    //   MAIN purchases
    //
    // SEPARATE:
    //   OUTLET purchases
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

        AND DATE(purchased_at)
        BETWEEN DATE(?) AND DATE(?)

      `)
      .bind(
        inventory_location_id,
        from,
        to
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

        AND DATE(created_at)
        BETWEEN DATE(?) AND DATE(?)

      `)
      .bind(
        location_id,
        from,
        to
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

        AND DATE(created_at)
        BETWEEN DATE(?) AND DATE(?)

      `)
      .bind(
        location_id,
        from,
        to
      )
      .all();


    // =====================================
    // FILTERS
    // =====================================

    let rows = [];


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

    const body =
      await c.req.json();

    const user =
      c.get("user");

    await c.env.DB.prepare(`

      INSERT INTO
      finance_transactions (

        location_id,
        type,
        wallet,
        amount,
        note,
        created_by,
        created_at

      )

      VALUES (

        ?,
        'delivery_settlement',
        'UPI',
        ?,
        ?,
        ?,
        datetime('now')

      )

    `)
    .bind(

      user.location_id,
      body.amount,
      body.partner_name,
      user.user_id

    )
    .run();

    return c.json({
      success:true
    });

});

// =========================================
// ADD DELIVERY COMMISSION
// =========================================

app.post(
  "/finance/add-delivery-commission",
  async (c) => {

    try {

      const body = await c.req.json();
      const user = c.get("user");

      const amount = Number(body.amount);
      const partnerName = body.partner_name;

      // ==============================
      // VALIDATION
      // ==============================

      if (
        !amount ||
        amount <= 0 ||
        !partnerName
      ) {

        return c.json({
          error: "Invalid commission amount"
        }, 400);

      }

      // ==============================
      // IST TIME
      // ==============================

      const istTime =
        new Date().toLocaleString(
          "sv-SE",
          {
            timeZone: "Asia/Kolkata"
          }
        );

      // ==============================
      // INSERT COMMISSION
      // ==============================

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

          ?,
          'delivery_expense',
          'UPI',
          ?,
          ?,
          ?,
          ?

        )

      `)

      .bind(

        user.location_id,

        amount,

        `Delivery Commission - ${partnerName}`,

        user.user_id,

        istTime

      )

      .run();

      // ==============================
      // RESPONSE
      // ==============================

      return c.json({

        success: true,

        message:
          "Delivery commission added successfully"

      });

    } catch (err) {

      console.error(
        "Delivery commission error:",
        err
      );

      return c.json({

        error:
          "Commission addition failed"

      }, 500);

    }

  }
);

// =========================================
// ADD DELIVERY ADS PAYMENT
// =========================================

app.post(
  "/finance/add-delivery-ads",
  async (c) => {

    try {

      const body =
        await c.req.json();

      const user =
        c.get("user");

      const amount =
        Number(body.amount);

      const partnerName =
        body.partner_name;

      // ==============================
      // VALIDATION
      // ==============================

      if (
        !amount ||
        amount <= 0 ||
        !partnerName
      ) {

        return c.json({

          error:
            "Invalid ads payment amount"

        }, 400);

      }

      // ==============================
      // IST TIME
      // ==============================

      const istTime =
        new Date().toLocaleString(
          "sv-SE",
          {
            timeZone:
              "Asia/Kolkata"
          }
        );

      // ==============================
      // INSERT
      // ==============================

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

          ?,
          'delivery_expense',
          'UPI',
          ?,
          ?,
          ?,
          ?

        )

      `)

      .bind(

        user.location_id,

        amount,

        `Ads Payment - ${partnerName}`,

        user.user_id,

        istTime

      )

      .run();

      // ==============================
      // RESPONSE
      // ==============================

      return c.json({

        success: true,

        message:
          "Ads payment added successfully"

      });

    } catch (err) {

      console.error(
        "Delivery ads payment error:",
        err
      );

      return c.json({

        error:
          "Ads payment addition failed"

      }, 500);

    }

  }
);

export default app;
