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
  localStorage.removeItem("currentUser");
  window.location.href = "/admin-login.html";
}

// =====================
// Navigation Setup
// =====================
document.addEventListener("DOMContentLoaded", () => {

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

  const allowed = user.permissions?.length
    ? user.permissions
    : ["menu","kot","reports","inventory_view","recipes","settings","loyalty","users","qr"];

  const path = window.location.pathname;

  // =====================
  // 💣 REMOVE OLD NAV
  // =====================
  document.querySelectorAll(".nav-bar, .nav-buttons").forEach(el => el.remove());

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
  `;

  // =====================
  // 📦 ENSURE CONTAINER
  // =====================
  let navContainer = document.getElementById("nav-container");

  if (!navContainer) {
    navContainer = document.createElement("div");
    navContainer.id = "nav-container";
  }

  // =====================
  // 🔥 PLACE BELOW HEADER (FINAL FIX)
  // =====================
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
  // 🔒 PERMISSION CONTROL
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

    btn.style.display = allowed.includes(key)
      ? "inline-block"
      : "none";
  });

  // ✅ ALWAYS SHOW LOGOUT (IMPORTANT FIX)
  const logoutBtn = document.getElementById("btnLogout");
  if (logoutBtn) logoutBtn.style.display = "inline-block";

  // =====================
  // 🔒 PAGE PROTECTION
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
