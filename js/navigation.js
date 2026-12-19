// =====================
// JWT Decode
// =====================
function decodeJWT(token) {
  try {
    const base64Url = token.split('.')[1];
    const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(
      base64.length + (4 - base64.length % 4) % 4,
      '='
    );
    return JSON.parse(atob(padded));
  } catch {
    return null;
  }
}

// =====================
// Logout
// =====================
async function logout() {
  try {

    const token = localStorage.getItem("token");

    if (!token) {
      window.location.href = "./admin-login.html";
      return;
    }

    console.log("🔄 Logging out...");

    const res = await fetch(API_BASE + "/api/logout", {
      method: "POST",
      headers: {
        "Authorization": "Bearer " + token,
        "Content-Type": "application/json"
      }
    });

    const text = await res.text();

    console.log("Logout status:", res.status);
    console.log("Logout response:", text);

    // ❌ STOP if backend failed
    if (!res.ok) {
      alert("❌ Logout failed. Please try again.");
      return;
    }

    // ✅ SUCCESS → NOW clear + redirect
    console.log("✅ Logout success → clearing session");

    localStorage.removeItem("token");
    localStorage.removeItem("currentUser");

    window.location.href = "./admin-login.html";

  } catch (e) {
    console.error("❌ Logout error:", e);
    alert("❌ Network error during logout");
  }
}

// =====================
// Navigation Setup
// =====================
document.addEventListener("headerReady", () => {

  // =====================
  // 🔐 AUTH CHECK
  // =====================
  const token = localStorage.getItem("token");
  const storedUser = localStorage.getItem("currentUser");

  if (!token || !storedUser) {
    logout();
    return;
  }

  const user = JSON.parse(storedUser);

  // ✅ Use backend permissions ONLY
  const allowed = user.permissions || [];

  const path = window.location.pathname;

  // =====================
  // 🧠 PAGE MAP
  // =====================
  const routes = {
    menu: { id: "btnMenu", label: "Menu", path: "/admin-menu.html" },
    kot: { id: "btnKOT", label: "KDS", path: "/admin-kot.html" },
    billing: { id: "btnBilling", label: "Billing", path: "/admin-billing.html" },
    reports: { id: "btnReports", label: "Reports", path: "/admin-reports.html" },
    inventory_view: { id: "btnInventory", label: "Inventory", path: "/admin-inventory.html" },
    recipes: { id: "btnRecipes", label: "Recipes", path: "/admin-recipes.html" },
    loyalty: { id: "btnLoyalty", label: "Loyalty & Promotions", path: "/admin-loyalty-promo.html" },
    users: { id: "btnUsers", label: "Users Management", path: "/admin-users.html" },
    qr: { id: "btnQR", label: "QR Setup", path: "/qr-generator.html" },
    settings: { id: "btnSettings", label: "Settings", path: "/admin-settings.html" },
    wallet: { id: "btnWallet", label: "Wallet", path: "/admin-finance.html" },
    growth: { id: "btnGrowth", label: "Growth", path: "/admin-growth.html" },
  };

  // =====================
  // 💣 REMOVE OLD NAV
  // =====================
  document.querySelectorAll("#nav-container").forEach(el => el.innerHTML = "");

  // =====================
  // 🎯 BUILD BUTTONS (FIXED ORDER)
  // =====================
  let buttonsHTML = "";

  const order = [
    "billing",
    "menu",
    "kot",
    "reports",
    "wallet",
    "inventory_view",
    "recipes",
    "loyalty",
    "growth",
    "users",
    "qr",
    "settings",
  ];

  order.forEach(permission => {
    if (!allowed.includes(permission)) return;

    const route = routes[permission];
    if (!route) return;

    // ❌ HIDE CURRENT PAGE BUTTON
    const currentPath = window.location.pathname.split("/").pop().replace(/\.html$/, "");
const routePath = route.path.split("/").pop().replace(/\.html$/, "");

    if (currentPath === routePath) return;

    buttonsHTML += `
      <button id="${route.id}">
        ${route.label}
      </button>
    `;
  });

  // =====================
  // 🧱 NAVBAR UI
  // =====================
  const navHTML = `
    <div style="
      display:flex;
      justify-content:space-between;
      align-items:center;
      padding:12px 20px;
      background:#111;
      border-bottom:1px solid #333;
      flex-wrap:wrap;
      gap:10px;
    ">
      
      <!-- LEFT -->
      <div style="display:flex;gap:10px;flex-wrap:wrap;">
        ${buttonsHTML}
      </div>

      <!-- RIGHT -->
      <div style="
        display:flex;
        align-items:center;
        gap:12px;
        flex-wrap:wrap;
      ">

        <!-- 👤 USER BADGE -->
        <div style="
          background:#000;
          border-radius:10px;
          padding:6px 12px;
          display:flex;
          align-items:center;
          gap:8px;
          border:1px solid #222;
        ">
          <span>👤</span>
          <div style="line-height:1.2;">
            <div style="font-size:13px;">
              ${user.name || user.username || "User"}
            </div>
            <div style="font-size:11px;color:#00ff88;font-weight:bold;">
              ${(user.role || "").toUpperCase()}
            </div>
          </div>
        </div>

        <!-- LOGOUT -->
        <button id="btnLogout" style="
          background:#b30000;
          color:#fff;
          border:none;
          padding:8px 14px;
          border-radius:6px;
          font-weight:bold;
          cursor:pointer;
        ">
          Logout
        </button>

      </div>
    </div>
  `;

  // =====================
  // 📦 ENSURE CONTAINER
  // =====================
  let navContainer = document.getElementById("nav-container");

  if (!navContainer) {
    navContainer = document.createElement("div");
    navContainer.id = "nav-container";
  }

  const header =
    document.querySelector(".top-bar") ||
    document.querySelector("header");

  if (header) {
    header.insertAdjacentElement("afterend", navContainer);
  } else {
    document.body.prepend(navContainer);
  }

  navContainer.innerHTML = navHTML;

  // =====================
  // 🚀 NAVIGATION ACTIONS
  // =====================
  order.forEach(permission => {
    if (!allowed.includes(permission)) return;

    const route = routes[permission];
    if (!route) return;

    document.getElementById(route.id)?.addEventListener("click", () => {

      const loc =
        new URLSearchParams(window.location.search)
          .get("loc") || "";

      window.location.href =
  `.${route.path}?loc=${encodeURIComponent(loc)}`;

    });
  });

  document.getElementById("btnLogout")?.addEventListener("click", logout);

});
