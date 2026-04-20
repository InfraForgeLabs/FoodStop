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
function logout() {
  localStorage.removeItem("token");
  window.location.href = "/admin-login.html";
}

// =====================
// Detect Page Name
// =====================
function getPageName() {
  const path = window.location.pathname;

  if (path.includes("admin-menu")) return "Menu";
  if (path.includes("admin-kot")) return "KOT";
  if (path.includes("admin-reports")) return "Reports";
  if (path.includes("admin-settings")) return "Settings";
  if (path.includes("admin-inventory")) return "Inventory";
  if (path.includes("admin-recipes")) return "Recipes";
  if (path.includes("admin-loyalty-promo")) return "Loyalty & Promo";
  if (path.includes("admin-users")) return "Users";

  return "Billing";
}

// =====================
// Navigation Setup
// =====================
document.addEventListener("DOMContentLoaded", () => {

  // =====================
  // 🔐 AUTH CHECK FIRST
  // =====================
  const token = localStorage.getItem("token");
  const storedUser = localStorage.getItem("currentUser");

  if (!token || !storedUser) {
    localStorage.removeItem("token");
    window.location.href = "/admin-login.html";
    return;
  }

  const user = JSON.parse(storedUser);
  const allowed = Array.isArray(user.permissions) ? user.permissions : [];
  const path = window.location.pathname;

  // =====================
  // 💣 FORCE NAV OVERRIDE
  // =====================
  document.querySelectorAll(".nav-bar, .nav-buttons").forEach(el => el.remove());

  const oldHeader = document.querySelector("header");
  if (oldHeader) oldHeader.remove();

  // =====================
  // 🧱 NAVBAR UI (ONLY SOURCE)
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
      
      <div style="display:flex;gap:10px;flex-wrap:wrap;">
        <button id="btnMenu">Menu</button>
        <button id="btnKOT">KOT</button>
        <button id="btnReports">Reports</button>
        <button id="btnInventory">Inventory</button>
        <button id="btnRecipes">Recipes</button>
        <button id="btnSettings">Settings</button>
        <button id="btnLoyalty">Loyalty</button>
        <button id="btnUsers">Users</button>
        <button id="btnQR">QR</button>
      </div>

      <button id="btnLogout" style="background:#b30000;color:#fff;">
        Logout
      </button>
    </div>
  `;

  // =====================
  // 📦 ENSURE CONTAINER
  // =====================
  let navContainer = document.getElementById("nav-container");

  if (!navContainer) {
    navContainer = document.createElement("div");
    navContainer.id = "nav-container";
    document.body.prepend(navContainer);
  }

  // 🔥 FORCE INJECT
  navContainer.innerHTML = navHTML;

  // =====================
  // 🔒 BUTTON PERMISSIONS
  // =====================
  const buttons = {
    menu: "btnMenu",
    kot: "btnKOT",
    reports: "btnReports",
    inventory_view: "btnInventory",
    recipes: "btnRecipes",
    settings: "btnSettings",
    loyalty: "btnLoyalty",
    users: "btnUsers",
    qr: "btnQR"
  };

  Object.entries(buttons).forEach(([key, id]) => {
    const btn = document.getElementById(id);
    if (!btn) return;

    if (allowed.includes(key)) {
      btn.style.display = "inline-block";
    } else {
      btn.style.display = "none";

      btn.addEventListener("click", (e) => {
        e.preventDefault();
        alert("❌ Access denied");
      });
    }
  });

  // =====================
  // 🔒 PAGE ACCESS CONTROL
  // =====================
  const pageMap = {
    "admin-menu": "menu",
    "admin-kot": "kot",
    "admin-reports": "reports",
    "admin-inventory": "inventory_view",
    "admin-recipes": "recipes",
    "admin-settings": "settings",
    "admin-loyalty-promo": "loyalty",
    "admin-users": "users"
  };

  function blockAccess() {
    alert("❌ Access denied");

    if (user.role === "chef") {
      window.location.href = "/admin-menu.html";
    } else if (user.role === "accountant") {
      window.location.href = "/admin-reports.html";
    } else {
      window.location.href = "/admin-billing.html";
    }
  }

  for (const key in pageMap) {
    if (path.includes(key)) {
      const required = pageMap[key];

      if (!allowed.includes(required)) {
        blockAccess();
        return;
      }
    }
  }

  // =====================
  // 🚀 NAVIGATION ACTIONS
  // =====================
  const routes = {
    btnMenu: "/admin-menu.html",
    btnKOT: "/admin-kot.html",
    btnReports: "/admin-reports.html",
    btnInventory: "/admin-inventory.html",
    btnRecipes: "/admin-recipes.html",
    btnSettings: "/admin-settings.html",
    btnLoyalty: "/admin-loyalty-promo.html",
    btnUsers: "/admin-users.html"
  };

  Object.entries(routes).forEach(([id, url]) => {
    document.getElementById(id)?.addEventListener("click", () => {
      window.location.href = url;
    });
  });

  document.getElementById("btnQR")
    ?.addEventListener("click", () => {
      const loc = new URLSearchParams(window.location.search).get("loc") || "";
      window.location.href = `/qr-generator.html?loc=${loc}`;
    });

  document.getElementById("btnLogout")
    ?.addEventListener("click", logout);

});
