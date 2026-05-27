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
// =========================================

app.get("/finance/summary", async (c) => {

  try {

    const user = c.get("user");

    const location_id =
      user.location_id;

    const to =
      c.req.query("to");

    // =====================================
    // DEFAULT TODAY
    // =====================================

    const endDate =

      to ||

      new Date()
        .toISOString()
        .split("T")[0];

    // =====================================
    // BUSINESS START DATE
    // FIRST MANUAL ENTRY
    // =====================================

    const opening = await c.env.DB.prepare(`

      SELECT created_at

      FROM finance_transactions

      WHERE location_id = ?

      AND type = 'Manual'

      ORDER BY created_at ASC

      LIMIT 1

    `)

    .bind(location_id)

    .first();

    const startDate =

      opening?.created_at ||

      endDate;

    // =====================================
    // SALES
    // =====================================

    const sales = await c.env.DB.prepare(`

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
    // =====================================

    const purchases = await c.env.DB.prepare(`

      SELECT

        COALESCE(

          SUM(

            CASE

              WHEN payment_method = 'CASH'

              THEN total_purchase_cost

              ELSE 0

            END

          ),

          0

        ) AS cash_purchase,

        COALESCE(

          SUM(

            CASE

              WHEN payment_method = 'UPI'

              THEN total_purchase_cost

              ELSE 0

            END

          ),

          0

        ) AS upi_purchase

      FROM inventory_purchases

      WHERE location_id = ?

      AND DATE(purchased_at)

      BETWEEN DATE(?) AND DATE(?)

    `)

    .bind(

      location_id,

      startDate,

      endDate

    )

    .first();

    // =====================================
    // EXPENSES
    // =====================================

    const expenses = await c.env.DB.prepare(`

      SELECT

        COALESCE(

          SUM(

            CASE

              WHEN payment_method = 'CASH'

              THEN amount

              ELSE 0

            END

          ),

          0

        ) AS cash_expense,

        COALESCE(

          SUM(

            CASE

              WHEN payment_method = 'UPI'

              THEN amount

              ELSE 0

            END

          ),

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
    // MANUAL
    // =====================================

    const manual = await c.env.DB.prepare(`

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
              AND type = 'Manual'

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
    // FINAL
    // =====================================

    const cash_balance =

      Number(sales?.cash_sales || 0)

      +

      Number(manual?.cash_add || 0)

      -

      Number(purchases?.cash_purchase || 0)

      -

      Number(expenses?.cash_expense || 0)

      -

      Number(manual?.cash_manual_expense || 0);

    const upi_balance =

      Number(sales?.upi_sales || 0)

      +

      Number(manual?.upi_add || 0)

      -

      Number(purchases?.upi_purchase || 0)

      -

      Number(expenses?.upi_expense || 0)

      -

      Number(manual?.upi_manual_expense || 0);

    return c.json({

      cash_balance,

      upi_balance,

      total_balance:
        cash_balance + upi_balance,

      business_start_date:
        startDate

    });

  } catch (err) {

    console.error(
      "Finance summary error:",
      err
    );

    return c.json({

      error: "Summary failed"

    }, 500);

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
// =========================================

app.get("/finance/transactions", async (c) => {

  try {

    const user =
      c.get("user");

    const location_id =
      user.location_id;

    const from =
      c.req.query("from");

    const to =
      c.req.query("to");

    // =====================================
    // SALES
    // =====================================

    const orders = await c.env.DB.prepare(`

      SELECT

        'SALE' AS source,

        created_at,

        cash_amount,

        upi_amount,

        (
          cash_amount + upi_amount
        ) AS total_amount,

        'Order Payment'
        AS note

      FROM orders

      WHERE location_id = ?

      AND DATE(created_at)

      BETWEEN DATE(?) AND DATE(?)

    `)

    .bind(location_id, from, to)
    .all();

    // =====================================
    // PURCHASES
    // =====================================

    const purchases = await c.env.DB.prepare(`

      SELECT

        'PURCHASE' AS source,

        purchased_at AS created_at,

        CASE

          WHEN payment_method = 'CASH'

          THEN total_purchase_cost

          ELSE 0

        END AS cash_amount,

        CASE

          WHEN payment_method = 'UPI'

          THEN total_purchase_cost

          ELSE 0

        END AS upi_amount,

        total_purchase_cost
        AS total_amount,

        'Inventory Purchase'
        AS note

      FROM inventory_purchases

      WHERE location_id = ?

      AND DATE(purchased_at)

      BETWEEN DATE(?) AND DATE(?)

    `)

    .bind(location_id, from, to)
    .all();

    // =====================================
    // EXPENSES
    // =====================================

    const expenses = await c.env.DB.prepare(`

      SELECT

        'EXPENSE' AS source,

        created_at,

        CASE

          WHEN payment_method = 'CASH'

          THEN amount

          ELSE 0

        END AS cash_amount,

        CASE

          WHEN payment_method = 'UPI'

          THEN amount

          ELSE 0

        END AS upi_amount,

        amount AS total_amount,

        name AS note

      FROM overhead_expenses

      WHERE location_id = ?

      AND DATE(created_at)

      BETWEEN DATE(?) AND DATE(?)

    `)

    .bind(location_id, from, to)
    .all();

    // =====================================
    // MANUAL ENTRIES
    // =====================================

    const manual = await c.env.DB.prepare(`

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

    .bind(location_id, from, to)
    .all();

    // =====================================
    // MERGE
    // =====================================

    const rows = [

      ...(orders?.results || []),

      ...(purchases?.results || []),

      ...(expenses?.results || []),

      ...(manual?.results || [])

    ];

    // =====================================
    // SORT DESC
    // =====================================

    rows.sort((a, b) => {

      return (

        new Date(b.created_at)

        -

        new Date(a.created_at)

      );

    });

    return c.json(rows);

  } catch (err) {

    console.error(
      "Finance transactions error:",
      err
    );

    return c.json({

      error: "Transactions failed"

    }, 500);

  }

});

export default app;
