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

const app = new Hono();

// =====================
// CORS (FIXED PROPERLY)
// =====================
app.use("*", async (c, next) => {

  const headers = {
    "Access-Control-Allow-Origin": "https://foodstop.infraforgelabs.in",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization"
  };

  // Proper 204 with null body
  if (c.req.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers
    });
  }

  await next();

  // Attach headers to normal responses
  Object.entries(headers).forEach(([key, value]) => {
    c.res.headers.set(key, value);
  });
});

// ROUTES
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

export default app;
