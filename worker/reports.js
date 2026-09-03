import { Hono } from "hono";
import { authenticate } from "./auth.js";

const app = new Hono();

// =====================
// REPORTS
// SHARED / SEPARATE INVENTORY AWARE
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


  // =====================
  // DEFAULT DATE = TODAY
  // =====================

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

    from =
      today;

    to =
      today;

  }


  try {

    // =====================================================
    // EXCLUSIVE END DATE
    //
    // Example:
    //
    // from = 2026-09-01
    // to   = 2026-09-03
    //
    // Query:
    //
    // created_at >= 2026-09-01
    // AND
    // created_at < 2026-09-04
    //
    // This allows SQLite/D1 to use indexes efficiently.
    // =====================================================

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


    // =====================================================
    // LOCATION CONTEXT
    //
    // CURRENT OUTLET:
    //   Sales
    //   Orders
    //   Overheads
    //   Delivery
    //   Menu analytics
    //
    // INVENTORY LOCATION:
    //   SHARED   → MAIN
    //   SEPARATE → CURRENT OUTLET
    // =====================================================

    const locationId =
      payload.location_id;

    const inventoryLocationId =
      payload.inventory_location_id ||
      payload.location_id;


    console.log(
      "========== REPORTS =========="
    );

    console.log({

      location_id:
        locationId,

      inventory_location_id:
        inventoryLocationId,

      location_type:
        payload.location_type,

      inventory_mode:
        payload.inventory_mode,

      from,

      to,

      toExclusive

    });


    // =====================================================
    // SUMMARY
    // CURRENT OUTLET ONLY
    // =====================================================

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


          SUM(
            CASE

              WHEN loyalty_discount > 0
              THEN 1

              ELSE 0

            END
          ) AS loyalty_used,


          SUM(
            CASE

              WHEN promo_discount > 0
              THEN 1

              ELSE 0

            END
          ) AS promo_used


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


    // =====================================================
    // PAYMENT SPLIT
    // CURRENT OUTLET
    // =====================================================

    const paymentSplit =
      await c.env.DB.prepare(`

        SELECT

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


    // =====================================================
    // ORDER WASTAGE
    // CURRENT OUTLET
    // =====================================================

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


        FROM order_items oi


        JOIN orders o
          ON o.id = oi.order_id


        WHERE o.location_id = ?

        AND oi.status = 'wasted'

        AND o.created_at >= ?

        AND o.created_at < ?

      `)
      .bind(
        locationId,
        from,
        toExclusive
      )
      .first();


    // =====================================================
    // INVENTORY WASTAGE
    //
    // SHARED:
    //   MAIN inventory
    //
    // SEPARATE:
    //   CURRENT outlet inventory
    //
    // This MUST use inventoryLocationId.
    // =====================================================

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

          'WASTAGE_SUB_RECIPE'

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


    // =====================================================
    // BASIC TOTALS
    // =====================================================

    const totalSales =
      Number(
        summary?.total_sales || 0
      );


    const totalFoodCost =
      Number(
        summary?.total_food_cost || 0
      );


    const totalWastage =

      Number(
        orderWastage?.total || 0
      )

      +

      Number(
        invWastage?.total || 0
      );


    const grossProfit =
      Number(
        summary?.gross_profit || 0
      );


    // =====================================================
    // OVERHEADS
    // CURRENT OUTLET
    //
    // IMPORTANT:
    //
    // Your current database query uses expense_date,
    // so we keep expense_date here instead of changing
    // it to created_at.
    // =====================================================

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


    const totalOverheads =
      Number(
        overhead?.total_overheads || 0
      );


    // =====================================================
    // PERCENTAGES
    // =====================================================

    const foodCostPercent =

      totalSales > 0

        ? (
            (
              totalFoodCost /
              totalSales
            ) * 100
          ).toFixed(2)

        : "0.00";


    const grossMarginPercent =

      totalSales > 0

        ? (
            (
              grossProfit /
              totalSales
            ) * 100
          ).toFixed(2)

        : "0.00";


    // =====================================================
    // ORDERS
    // CURRENT OUTLET
    // =====================================================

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

          created_at AS paid_at


        FROM orders


        WHERE location_id = ?

        AND status = 'paid'

        AND created_at >= ?

        AND created_at < ?


        ORDER BY created_at ASC

      `)
      .bind(
        locationId,
        from,
        toExclusive
      )
      .all();


    const orders =
      ordersRes?.results || [];


    // =====================================================
    // ITEMS FOR ORDER DETAILS
    // CURRENT OUTLET
    // =====================================================

    const orderItemsRes =
      await c.env.DB.prepare(`

        SELECT

          order_id,

          item_name AS name,

          quantity,

          price


        FROM order_items


        WHERE status NOT IN (

          'cancelled',

          'wasted'

        )


        AND order_id IN (

          SELECT id

          FROM orders

          WHERE location_id = ?

          AND status = 'paid'

          AND created_at >= ?

          AND created_at < ?

        )


        ORDER BY order_id DESC

      `)
      .bind(
        locationId,
        from,
        toExclusive
      )
      .all();


    const itemsMap = {};


    (
      orderItemsRes?.results || []
    )
    .forEach(i => {

      if (
        !itemsMap[i.order_id]
      ) {

        itemsMap[i.order_id] = [];

      }


      itemsMap[i.order_id].push({

        name:
          i.name,


        qty:
          Number(
            i.quantity || 0
          ),


        price:
          Number(
            i.price || 0
          )

      });

    });


    // =====================================================
    // PRODUCT SALES ANALYTICS
    //
    // CURRENT OUTLET
    //
    // MAIN ITEM + ADD-ONS
    // =====================================================

    const analyticsRes =
      await c.env.DB.prepare(`

        WITH parent_items AS (

          SELECT

            oi.id,

            oi.item_name,

            oi.quantity,

            oi.price,

            oi.food_cost,

            oi.addon_group_id


          FROM order_items oi


          JOIN orders o
            ON o.id = oi.order_id


          WHERE o.location_id = ?

          AND o.status = 'paid'

          AND o.created_at >= ?

          AND o.created_at < ?


          AND oi.status NOT IN (

            'cancelled',

            'wasted'

          )


          AND oi.item_name NOT LIKE '↳%'

          AND oi.item_name NOT LIKE '->%'

          AND oi.item_name NOT LIKE '→%'

        ),


        addon_totals AS (

          SELECT

            addon_group_id,


            SUM(
              quantity *
              price
            ) AS addon_sales,


            SUM(
              COALESCE(
                food_cost,
                0
              )
            ) AS addon_food_cost


          FROM order_items


          WHERE addon_group_id
            IS NOT NULL


          AND (

            item_name LIKE '↳%'

            OR item_name LIKE '->%'

            OR item_name LIKE '→%'

          )


          AND status NOT IN (

            'cancelled',

            'wasted'

          )


          GROUP BY
            addon_group_id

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
      .map(a => {

        const sales =
          Number(
            a.total_sales || 0
          );


        const foodCost =
          Number(
            a.total_food_cost || 0
          );


        const itemGrossProfit =
          sales -
          foodCost;


        return {

          item_name:
            a.item_name,


          qty_sold:
            Number(
              a.total_qty || 0
            ),


          sales,


          food_cost:
            foodCost,


          gross_profit:
            itemGrossProfit,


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

      });


    // =====================================================
    // DELIVERY ANALYTICS
    // CURRENT OUTLET
    // =====================================================

    const deliveriesRes =
      await c.env.DB.prepare(`

        SELECT

          delivery_partner_name
            AS partner_name,


          COUNT(*)
            AS total_orders,


          COALESCE(
            SUM(
              final_amount
            ),
            0
          ) AS total_sales,


          COALESCE(
            SUM(

              final_amount *

              COALESCE(
                delivery_commission_percent,
                0
              )

              / 100

            ),
            0
          ) AS total_commission


        FROM orders


        WHERE location_id = ?

        AND status = 'paid'

        AND created_at >= ?

        AND created_at < ?

        AND delivery_partner_id
          IS NOT NULL


        GROUP BY

          delivery_partner_id,

          delivery_partner_name


        ORDER BY
          total_sales DESC

      `)
      .bind(
        locationId,
        from,
        toExclusive
      )
      .all();


    const deliveries =
      (
        deliveriesRes?.results || []
      )
      .map(d => ({

        partner_name:
          d.partner_name,


        total_orders:
          Number(
            d.total_orders || 0
          ),


        total_sales:
          Number(
            d.total_sales || 0
          ),


        total_commission:
          Number(
            d.total_commission || 0
          )

      }));


    // =====================================================
    // TOTAL DELIVERY COMMISSION
    // =====================================================

    const totalDeliveryCommission =
      deliveries.reduce(

        (sum, d) =>

          sum +
          d.total_commission,

        0

      );


    // =====================================================
    // NET PROFIT
    // =====================================================

    const netProfit =

      grossProfit

      -

      totalWastage

      -

      totalOverheads

      -

      totalDeliveryCommission;


    // =====================================================
    // FINAL RESPONSE
    // =====================================================

    return c.json({

      success: true,


      summary: {

        total_orders:
          Number(
            summary?.total_orders || 0
          ),


        total_sales:
          totalSales,


        cash_total:
          Number(
            paymentSplit?.cash_total || 0
          ),


        upi_total:
          Number(
            paymentSplit?.upi_total || 0
          ),


        // ONLINE DELIVERY PAYMENTS
        online_total:
          Number(
            paymentSplit?.online_total || 0
          ),


        total_food_cost:
          totalFoodCost,


        total_wastage:
          totalWastage,


        order_wastage:
          Number(
            orderWastage?.total || 0
          ),


        inventory_wastage:
          Number(
            invWastage?.total || 0
          ),


        gross_profit:
          grossProfit,


        net_profit:
          netProfit,


        total_delivery_commission:
          totalDeliveryCommission,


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


      analytics,


      deliveries,


      orders:

        orders.map(o => ({

          ...o,


          cash_amount:
            Number(
              o.cash_amount || 0
            ),


          upi_amount:
            Number(
              o.upi_amount || 0
            ),


          delivery_commission_percent:
            Number(
              o.delivery_commission_percent || 0
            ),


          items:
            itemsMap[o.id] || []

        }))

    });


  } catch (err) {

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
