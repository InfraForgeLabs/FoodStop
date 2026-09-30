import { Hono } from "hono";
import { authenticate } from "./auth.js";

const app = new Hono();


// =====================
// REPORTS
// OPTIMIZED
// =====================
app.get("/reports", async (c) => {

  const payload =
    await authenticate(c);

  if (!payload) {
    return c.json(
      {
        error: "Unauthorized"
      },
      401
    );
  }


  let from =
    c.req.query("from");

  let to =
    c.req.query("to");


  // =========================================
  // DEFAULT = TODAY IN IST
  // =========================================
  if (
    !from ||
    !to
  ) {

    const today =
      new Date().toLocaleDateString(
        "en-CA",
        {
          timeZone:
            "Asia/Kolkata"
        }
      );

    from = today;
    to = today;

  }


  try {

    // =========================================
    // EXCLUSIVE END DATE
    // =========================================
    const endDate =
      new Date(
        `${to}T00:00:00`
      );

    endDate.setDate(
      endDate.getDate() + 1
    );

    const toExclusive =
      endDate
        .toISOString()
        .split("T")[0];


    // =========================================
    // LOCATION CONTEXT
    // =========================================
    const locationId =
      payload.location_id;

    const inventoryLocationId =
      payload.inventory_location_id ||
      payload.location_id;


    // =========================================
    // FETCH SUMMARY + PAYMENT
    //
    // ONE SCAN OF FILTERED ORDERS
    // =========================================
    const summary =
      await c.env.DB.prepare(`
        SELECT

          COUNT(*) AS total_orders,

          COALESCE(
            SUM(final_amount),
            0
          ) AS total_sales,

          COALESCE(
            SUM(
              COALESCE(
                food_cost,
                0
              )
            ),
            0
          ) AS total_food_cost,

          COALESCE(
            SUM(
              final_amount -
              COALESCE(
                food_cost,
                0
              )
            ),
            0
          ) AS gross_profit,

          COALESCE(
            SUM(
              COALESCE(
                loyalty_discount,
                0
              )
            ),
            0
          ) AS total_loyalty_discount,

          COALESCE(
            SUM(
              COALESCE(
                promo_discount,
                0
              )
            ),
            0
          ) AS total_promo_discount,

          COALESCE(
            SUM(
              CASE
                WHEN loyalty_discount > 0
                THEN 1
                ELSE 0
              END
            ),
            0
          ) AS loyalty_used,

          COALESCE(
            SUM(
              CASE
                WHEN promo_discount > 0
                THEN 1
                ELSE 0
              END
            ),
            0
          ) AS promo_used,


          -- ===============================
          -- PAYMENT SPLIT
          -- ===============================

          COALESCE(
            SUM(
              CASE

                WHEN payment_type = 'Cash'
                THEN final_amount

                WHEN payment_type = 'Split'
                THEN COALESCE(
                  cash_amount,
                  0
                )

                ELSE 0

              END
            ),
            0
          ) AS cash_total,


          COALESCE(
            SUM(
              CASE

                WHEN payment_type = 'UPI'
                THEN final_amount

                WHEN payment_type = 'Split'
                THEN COALESCE(
                  upi_amount,
                  0
                )

                ELSE 0

              END
            ),
            0
          ) AS upi_total,


          COALESCE(
            SUM(
              CASE

                WHEN payment_type = 'Online'
                THEN final_amount

                ELSE 0

              END
            ),
            0
          ) AS online_total


        FROM orders


        WHERE location_id = ?

        AND status = 'paid'

        AND created_at >= ?

        AND created_at < ?

      `)
      .bind(
        locationId,
        from,
        toExclusive
      )
      .first();


    // =========================================
    // ORDER WASTAGE
    //
    // FIRST FILTER ORDERS
    // THEN FETCH THEIR ITEMS
    // =========================================
    const orderWastage =
      await c.env.DB.prepare(`
        SELECT

          COALESCE(
            SUM(
              COALESCE(
                oi.food_cost,
                0
              )
            ),
            0
          ) AS total


        FROM orders o


        JOIN order_items oi
          ON oi.order_id = o.id


        WHERE o.location_id = ?

        AND o.created_at >= ?

        AND o.created_at < ?

        AND oi.status = 'wasted'

      `)
      .bind(
        locationId,
        from,
        toExclusive
      )
      .first();


    // =========================================
    // INVENTORY WASTAGE
    // =========================================
    const invWastage =
      await c.env.DB.prepare(`
        SELECT

          COALESCE(
            SUM(
              quantity *
              cost_per_unit
            ),
            0
          ) AS total


        FROM inventory_movements


        WHERE location_id = ?

        AND reference_type IN (
          'WASTAGE',
          'WASTAGE_SUB_RECIPE',
          'WASTAGE_AUTO_PRODUCTION'
        )

        AND created_at >= ?

        AND created_at < ?

      `)
      .bind(
        inventoryLocationId,
        from,
        toExclusive
      )
      .first();


    // =========================================
    // OVERHEADS
    // =========================================
    const overhead =
      await c.env.DB.prepare(`
        SELECT

          COALESCE(
            SUM(amount),
            0
          ) AS total_overheads


        FROM overhead_expenses


        WHERE location_id = ?

        AND expense_date >= ?

        AND expense_date < ?

      `)
      .bind(
        locationId,
        from,
        toExclusive
      )
      .first();


    // =========================================
    // PAID ORDERS
    //
    // Used for:
    // - Order details
    // - Items
    // =========================================
    const ordersRes =
      await c.env.DB.prepare(`
        SELECT

          id,

          bill_number,

          kot_number,


          final_amount
            AS total_amount,


          COALESCE(
            food_cost,
            0
          ) AS food_cost,


          (
            final_amount -
            COALESCE(
              food_cost,
              0
            )
          ) AS profit,


          payment_type,

          cash_amount,

          upi_amount,


          loyalty_discount,

          promo_discount,


          delivery_partner_id,

          delivery_partner_name,

          delivery_commission_percent,


          created_at
            AS paid_at


        FROM orders


        WHERE location_id = ?

        AND status = 'paid'

        AND created_at >= ?

        AND created_at < ?


        ORDER BY
          created_at ASC

      `)
      .bind(
        locationId,
        from,
        toExclusive
      )
      .all();


    const orders =
      ordersRes?.results || [];


    // =========================================
    // ORDER ITEMS
    //
    // JOIN ONLY FILTERED ORDERS
    // =========================================
    const orderItemsRes =
      await c.env.DB.prepare(`
        SELECT

          oi.order_id,

          oi.item_name
            AS name,

          oi.quantity,

          oi.price


        FROM orders o


        JOIN order_items oi
          ON oi.order_id = o.id


        WHERE o.location_id = ?

        AND o.status = 'paid'

        AND o.created_at >= ?

        AND o.created_at < ?

        AND oi.status NOT IN (
          'cancelled',
          'wasted'
        )


        ORDER BY
          oi.order_id DESC

      `)
      .bind(
        locationId,
        from,
        toExclusive
      )
      .all();


    // =========================================
    // GROUP ITEMS
    // =========================================
    const itemsMap =
      new Map();


    for (
      const item
      of (
        orderItemsRes?.results || []
      )
    ) {

      let orderItems =
        itemsMap.get(
          item.order_id
        );


      if (!orderItems) {

        orderItems = [];

        itemsMap.set(
          item.order_id,
          orderItems
        );

      }


      orderItems.push({

        name:
          item.name,


        qty:
          Number(
            item.quantity || 0
          ),


        price:
          Number(
            item.price || 0
          )

      });

    }


    // =========================================
    // PRODUCT SALES ANALYTICS
    //
    // CRITICAL OPTIMIZATION:
    //
    // Both parent items AND add-ons
    // are restricted to the same
    // filtered report orders.
    // =========================================
    const analyticsRes =
      await c.env.DB.prepare(`

        WITH filtered_orders AS (

          SELECT
            id

          FROM orders

          WHERE location_id = ?

          AND status = 'paid'

          AND created_at >= ?

          AND created_at < ?

        ),


        parent_items AS (

          SELECT

            oi.item_name,

            oi.quantity,

            oi.price,

            oi.food_cost,

            oi.addon_group_id


          FROM order_items oi


          JOIN filtered_orders o
            ON o.id = oi.order_id


          WHERE oi.status NOT IN (
            'cancelled',
            'wasted'
          )


          AND oi.item_name NOT LIKE '↳%'

          AND oi.item_name NOT LIKE '->%'

          AND oi.item_name NOT LIKE '→%'

        ),


        addon_totals AS (

          SELECT

            oi.addon_group_id,


            SUM(
              oi.quantity *
              oi.price
            ) AS addon_sales,


            SUM(
              COALESCE(
                oi.food_cost,
                0
              )
            ) AS addon_food_cost


          FROM order_items oi


          JOIN filtered_orders o
            ON o.id = oi.order_id


          WHERE oi.addon_group_id
            IS NOT NULL


          AND (

            oi.item_name LIKE '↳%'

            OR oi.item_name LIKE '->%'

            OR oi.item_name LIKE '→%'

          )


          AND oi.status NOT IN (
            'cancelled',
            'wasted'
          )


          GROUP BY
            oi.addon_group_id

        )


        SELECT

          p.item_name,


          SUM(
            p.quantity
          ) AS total_qty,


          SUM(
            p.quantity *
            p.price
          )

          +

          COALESCE(
            SUM(
              a.addon_sales
            ),
            0
          ) AS total_sales,


          SUM(
            COALESCE(
              p.food_cost,
              0
            )
          )

          +

          COALESCE(
            SUM(
              a.addon_food_cost
            ),
            0
          ) AS total_food_cost


        FROM parent_items p


        LEFT JOIN addon_totals a
          ON a.addon_group_id =
             p.addon_group_id


        GROUP BY
          p.item_name


        ORDER BY
          total_qty DESC

      `)
      .bind(
        locationId,
        from,
        toExclusive
      )
      .all();


    const analytics =
      (
        analyticsRes?.results || []
      )
      .map(
        item => {

          const sales =
            Number(
              item.total_sales || 0
            );


          const foodCost =
            Number(
              item.total_food_cost || 0
            );


          return {

            item_name:
              item.item_name,


            qty_sold:
              Number(
                item.total_qty || 0
              ),


            sales,


            food_cost:
              foodCost,


            gross_profit:
              sales -
              foodCost,


            food_cost_percent:

              sales > 0

                ? (
                    (
                      foodCost /
                      sales
                    ) * 100
                  ).toFixed(2)

                : "0.00"

          };

        }
      );


    // =========================================
    // DELIVERY ANALYTICS
    //
    // COMMISSION + ADS SPENT
    //
    // IMPORTANT:
    //
    // Commission is now read from
    // finance_transactions.
    //
    // Ads is also read from
    // finance_transactions.
    //
    // Both use the selected report date.
    //
    // Commission transaction:
    //
    // type:
    // delivery_expense
    //
    // note:
    // Delivery Commission - Zomato
    //
    // Ads transaction:
    //
    // type:
    // delivery_expense
    //
    // note:
    // Ads Payment - Zomato
    // =========================================

    const deliveriesRes =
      await c.env.DB.prepare(`

        WITH delivery_data AS (

          SELECT

            delivery_partner_id,

            delivery_partner_name
              AS partner_name,


            COUNT(*) AS total_orders,


            COALESCE(
              SUM(final_amount),
              0
            ) AS total_sales,


            COALESCE(
              SUM(
                COALESCE(
                  food_cost,
                  0
                )
              ),
              0
            ) AS total_food_cost,


            COALESCE(
              SUM(
                final_amount -
                COALESCE(
                  food_cost,
                  0
                )
              ),
              0
            ) AS gross_profit


          FROM orders


          WHERE location_id = ?

          AND status = 'paid'

          AND created_at >= ?

          AND created_at < ?

          AND delivery_partner_id IS NOT NULL


          GROUP BY

            delivery_partner_id,

            delivery_partner_name

        ),


        commission_data AS (

          SELECT

            TRIM(
              SUBSTR(
                note,
                LENGTH(
                  'Delivery Commission - '
                ) + 1
              )
            ) AS partner_name,


            COALESCE(
              SUM(amount),
              0
            ) AS commission_spent


          FROM finance_transactions


          WHERE location_id = ?

          AND type = 'delivery_expense'

          AND note LIKE
            'Delivery Commission - %'

          AND created_at >= ?

          AND created_at < ?


          GROUP BY

            TRIM(
              SUBSTR(
                note,
                LENGTH(
                  'Delivery Commission - '
                ) + 1
              )
            )

        ),


        ads_data AS (

          SELECT

            TRIM(
              SUBSTR(
                note,
                LENGTH(
                  'Ads Payment - '
                ) + 1
              )
            ) AS partner_name,


            COALESCE(
              SUM(amount),
              0
            ) AS ads_spent


          FROM finance_transactions


          WHERE location_id = ?

          AND type = 'delivery_expense'

          AND note LIKE
            'Ads Payment - %'

          AND created_at >= ?

          AND created_at < ?


          GROUP BY

            TRIM(
              SUBSTR(
                note,
                LENGTH(
                  'Ads Payment - '
                ) + 1
              )
            )

        )


        SELECT

          d.partner_name,


          d.total_orders,


          d.total_sales,


          d.total_food_cost,


          d.gross_profit,


          COALESCE(
            c.commission_spent,
            0
          ) AS total_commission,


          COALESCE(
            a.ads_spent,
            0
          ) AS ads_spent,


          (
            COALESCE(
              c.commission_spent,
              0
            )

            +

            COALESCE(
              a.ads_spent,
              0
            )
          ) AS commission_and_ads_spent,


          (
            d.gross_profit

            -

            COALESCE(
              c.commission_spent,
              0
            )

            -

            COALESCE(
              a.ads_spent,
              0
            )
          ) AS profit


        FROM delivery_data d


        LEFT JOIN commission_data c

          ON LOWER(
            TRIM(
              d.partner_name
            )
          )

          =

          LOWER(
            TRIM(
              c.partner_name
            )
          )


        LEFT JOIN ads_data a

          ON LOWER(
            TRIM(
              d.partner_name
            )
          )

          =

          LOWER(
            TRIM(
              a.partner_name
            )
          )


        ORDER BY
          d.total_sales DESC

      `)
      .bind(

        // =====================================
        // DELIVERY ORDERS
        // =====================================
        locationId,
        from,
        toExclusive,


        // =====================================
        // COMMISSION TRANSACTIONS
        // =====================================
        locationId,
        from,
        toExclusive,


        // =====================================
        // ADS TRANSACTIONS
        // =====================================
        locationId,
        from,
        toExclusive

      )
      .all();


    // =========================================
    // NORMALIZE DELIVERY DATA
    // =========================================
    const deliveries =
      (
        deliveriesRes?.results || []
      ).map(
        delivery => ({

          partner_name:
            delivery.partner_name,


          total_orders:
            Number(
              delivery.total_orders || 0
            ),


          total_sales:
            Number(
              delivery.total_sales || 0
            ),


          total_food_cost:
            Number(
              delivery.total_food_cost || 0
            ),


          gross_profit:
            Number(
              delivery.gross_profit || 0
            ),


          total_commission:
            Number(
              delivery.total_commission || 0
            ),


          ads_spent:
            Number(
              delivery.ads_spent || 0
            ),


          commission_and_ads_spent:
            Number(
              delivery.commission_and_ads_spent || 0
            ),


          profit:
            Number(
              delivery.profit || 0
            )

        })
      );


    // =========================================
    // TOTALS
    // =========================================

    const totalSales =
      Number(
        summary?.total_sales || 0
      );


    const totalFoodCost =
      Number(
        summary?.total_food_cost || 0
      );


    const orderWastageTotal =
      Number(
        orderWastage?.total || 0
      );


    const inventoryWastageTotal =
      Number(
        invWastage?.total || 0
      );


    const totalWastage =
      orderWastageTotal +
      inventoryWastageTotal;


    const grossProfit =
      Number(
        summary?.gross_profit || 0
      );


    const totalOverheads =
      Number(
        overhead?.total_overheads || 0
      );


    // =========================================
    // DELIVERY COMMISSION
    // =========================================
    const totalDeliveryCommission =
      deliveries.reduce(
        (
          sum,
          delivery
        ) =>
          sum +
          Number(
            delivery.total_commission || 0
          ),
        0
      );


    // =========================================
    // DELIVERY ADS
    // =========================================
    const totalDeliveryAds =
      deliveries.reduce(
        (
          sum,
          delivery
        ) =>
          sum +
          Number(
            delivery.ads_spent || 0
          ),
        0
      );


    // =========================================
    // DELIVERY COMMISSION + ADS
    //
    // THIS IS THE VALUE TO DISPLAY
    //
    // Delivery Commission & Ads Spent
    // =========================================
    const totalDeliveryCommissionAndAds =
      totalDeliveryCommission +
      totalDeliveryAds;


    // =========================================
    // NET PROFIT
    //
    // Gross Profit
    // - Delivery Commission & Ads
    // - Overheads
    // - Wastage
    // =========================================
    const netProfit =

      grossProfit

      -

      totalDeliveryCommissionAndAds

      -

      totalOverheads

      -

      totalWastage;


    // =========================================
    // FOOD COST %
    // =========================================
    const foodCostPercent =

      totalSales > 0

        ? (
            (
              totalFoodCost /
              totalSales
            ) * 100
          ).toFixed(2)

        : "0.00";


    // =========================================
    // GROSS MARGIN %
    // =========================================
    const grossMarginPercent =

      totalSales > 0

        ? (
            (
              grossProfit /
              totalSales
            ) * 100
          ).toFixed(2)

        : "0.00";


    // =========================================
    // FINAL RESPONSE
    // =========================================
    return c.json({

      success: true,


      // =======================================
      // SUMMARY
      // =======================================
      summary: {

        total_orders:
          Number(
            summary?.total_orders || 0
          ),


        total_sales:
          totalSales,


        cash_total:
          Number(
            summary?.cash_total || 0
          ),


        upi_total:
          Number(
            summary?.upi_total || 0
          ),


        online_total:
          Number(
            summary?.online_total || 0
          ),


        total_food_cost:
          totalFoodCost,


        total_wastage:
          totalWastage,


        order_wastage:
          orderWastageTotal,


        inventory_wastage:
          inventoryWastageTotal,


        gross_profit:
          grossProfit,


        // =====================================
        // NET PROFIT
        // =====================================
        net_profit:
          netProfit,


        // =====================================
        // DELIVERY EXPENSE
        //
        // Individual values are returned
        // for flexibility.
        // =====================================
        total_delivery_commission:
          totalDeliveryCommission,


        total_delivery_ads:
          totalDeliveryAds,


        // =====================================
        // THIS IS THE MAIN VALUE FOR UI
        //
        // Commission + Ads
        // =====================================
        total_delivery_commission_and_ads:
          totalDeliveryCommissionAndAds,


        // Keep this too for compatibility
        total_delivery_expenses:
          totalDeliveryCommissionAndAds,


        food_cost_percent:
          foodCostPercent,


        gross_margin_percent:
          grossMarginPercent,


        total_overheads:
          totalOverheads,


        total_loyalty_discount:
          Number(
            summary?.total_loyalty_discount || 0
          ),


        total_promo_discount:
          Number(
            summary?.total_promo_discount || 0
          ),


        loyalty_used:
          Number(
            summary?.loyalty_used || 0
          ),


        promo_used:
          Number(
            summary?.promo_used || 0
          )

      },


      // =======================================
      // PRODUCT ANALYTICS
      // =======================================
      analytics,


      // =======================================
      // DELIVERY ANALYTICS
      // =======================================
      deliveries,


      // =======================================
      // ORDERS
      // =======================================
      orders:

        orders.map(
          order => ({

            ...order,


            cash_amount:
              Number(
                order.cash_amount || 0
              ),


            upi_amount:
              Number(
                order.upi_amount || 0
              ),


            delivery_commission_percent:
              Number(
                order.delivery_commission_percent || 0
              ),


            items:
              itemsMap.get(
                order.id
              ) || []

          })
        )

    });


  }


  catch (err) {

    console.error(
      "REPORT ERROR:",
      err.message
    );


    return c.json(
      {
        error:
          err.message
      },
      500
    );

  }

});

export default app;
