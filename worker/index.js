import { Hono } from "hono";

import authRoutes from "./auth.js";
import orderRoutes from "./orders.js";
import reportRoutes from "./reports.js";
import menuRoutes from "./menu.js";
import accountDeleteRoutes from "./accountDelete.js";
import shiftRoutes from "./shift.js";
import inventoryRoutes from "./inventory.js";
import productionRoutes from "./production.js";
import publicRoutes from "./public.js";
import loyaltyPromo from "./loyalty-promo.js";
import usersRoutes from "./users.js";
import gstRoutes from "./gst.js";
import financeRoutes from "./finance.js";
import deliveryPartners from "./delivery-partners.js";
import outletRoutes from "./outlets.js";
import growthRoutes from "./growth.js";
import instagramRoutes from "./instagram.js";

import { deleteLocationData } from "./cleanup.js";

const app = new Hono();

// =====================================
// GLOBAL CORS
// =====================================

const corsHeaders = {

  "Access-Control-Allow-Origin":
    "https://foodstop.infraforgelabs.in",

  "Access-Control-Allow-Methods":
    "GET, POST, PUT, PATCH, DELETE, OPTIONS",

  "Access-Control-Allow-Headers":
    "Content-Type, Authorization"

};

// =====================================
// GLOBAL MIDDLEWARE
// =====================================

app.use("*", async (c, next) => {

  // =====================================
  // PREFLIGHT
  // =====================================

  if (c.req.method === "OPTIONS") {

    return new Response(null, {

      status: 204,

      headers: corsHeaders

    });

  }

  await next();

  // =====================================
  // ATTACH CORS
  // =====================================

  Object.entries(corsHeaders)
    .forEach(([key, value]) => {

      c.res.headers.set(
        key,
        value
      );

    });

});

// =====================================
// ROUTES
// =====================================

app.route("/api", authRoutes);

app.route("/api", orderRoutes);

app.route("/api", reportRoutes);

app.route("/api", menuRoutes);

app.route("/api", accountDeleteRoutes);

app.route("/api", shiftRoutes);

app.route("/api", inventoryRoutes);

app.route("/api", productionRoutes);

app.route("/api", publicRoutes);

app.route("/api", loyaltyPromo);

app.route("/api", usersRoutes);

app.route("/api", gstRoutes);

app.route("/api", financeRoutes);

app.route("/api", deliveryPartners);

app.route("/api", outletRoutes);

app.route("/api", growthRoutes);

app.route("/api", instagramRoutes);

// =====================================
// EXPORT WORKER
// =====================================

export default {

  // =====================================
  // FETCH
  // =====================================

  async fetch(request, env, ctx) {

    return app.fetch(
      request,
      env,
      ctx
    );

  },

  // =====================================
  // CRON CLEANUP
  // =====================================

  async scheduled(event, env, ctx) {

    console.log(
      "🧹 Running cleanup job..."
    );

    try {

      const expired =
        await env.DB.prepare(`

          SELECT id

          FROM locations

          WHERE plan_expiry IS NOT NULL

          AND plan_expiry
          < datetime('now', '-8 days')

        `).all();

      // =====================================
      // NO EXPIRED
      // =====================================

      if (
        !expired.results?.length
      ) {

        console.log(
          "✅ No expired accounts"
        );

        return;

      }

      console.log(

        `🔥 Found ${expired.results.length} expired accounts`

      );

      // =====================================
      // DELETE ATTEMPT
      // =====================================

      const results =
        await Promise.allSettled(

          expired.results.map(row => {

            console.log(

              "🗑 Deleting location:",
              row.id

            );

            return deleteLocationData(
              env,
              row.id
            );

          })

        );

      // =====================================
      // COLLECT FAILURES
      // =====================================

      const failed = [];

      results.forEach((res, i) => {

        if (
          res.status === "rejected"
        ) {

          const id =
            expired.results[i].id;

          console.error(

            "❌ Failed:",
            id,
            res.reason

          );

          failed.push(id);

        }

      });

      // =====================================
      // RETRY
      // =====================================

      if (failed.length) {

        console.log(

          `🔁 Retrying ${failed.length} failed deletions...`

        );

        await new Promise(r =>
          setTimeout(r, 1000)
        );

        const retryResults =
          await Promise.allSettled(

            failed.map(id => {

              console.log(

                "🔁 Retry delete:",
                id

              );

              return deleteLocationData(
                env,
                id
              );

            })

          );

        retryResults.forEach((res, i) => {

          if (
            res.status === "rejected"
          ) {

            console.error(

              "❌ Retry failed:",
              failed[i],
              res.reason

            );

          } else {

            console.log(

              "✅ Retry success:",
              failed[i]

            );

          }

        });

      }

      console.log(
        "✅ Cleanup completed"
      );

    } catch (err) {

      console.error(
        "❌ Cleanup error:",
        err
      );

    }

  }

};
