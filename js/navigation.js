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
  // 🧱 CREATE NAVBAR UI
  // =====================
  const navHTML = `
    <div style="display:flex; gap:10px; flex-wrap:wrap; padding:10px; background:#111; color:#fff;">
      <button id="btnMenu">Menu</button>
      <button id="btnKOT">KOT</button>
      <button id="btnReports">Reports</button>
      <button id="btnInventory">Inventory</button>
      <button id="btnRecipes">Recipes</button>
      <button id="btnSettings">Settings</button>
      <button id="btnLoyalty">Loyalty</button>
      <button id="btnUsers">Users</button>
      <button id="btnQR">QR</button>
      <button id="btnLogout">Logout</button>
    </div>
  `;

  const navContainer = document.getElementById("nav-container");
  if (navContainer) {
    navContainer.innerHTML = navHTML;
  }

  // =====================
  // 🔐 AUTH CHECK
  // =====================
  const token = localStorage.getItem("token");

  if (!token) {
    window.location.href = "/admin-login.html";
    return;
  }

  const storedUser = localStorage.getItem("currentUser");

  if (!storedUser) {
    logout();
    return;
  }

  const user = JSON.parse(storedUser);
  const path = window.location.pathname;

  // ✅ SAFE PERMISSIONS
  const allowed = Array.isArray(user.permissions) ? user.permissions : [];

  // =====================
  // 🔥 SMART BLOCK ACCESS
  // =====================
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

  // =====================
  // 🔥 BUTTON CONFIG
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

  // =====================
  // 🔥 APPLY UI CONTROL
  // =====================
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
  // 🧠 HEADER TITLE
  // =====================
  const header = document.getElementById("headerTitle");

  if (header) {
    const locationName = localStorage.getItem("brand_name") || "FoodStop";
    const pageName = getPageName();

    header.innerText = `FoodStop ${pageName} - ${locationName}`;
  }

  // =====================
  // 🚀 NAVIGATION ACTIONS
  // =====================
  document.getElementById("btnMenu")
    ?.addEventListener("click", () => {
      window.location.href = "/admin-menu.html";
    });

  document.getElementById("btnKOT")
    ?.addEventListener("click", () => {
      window.location.href = "/admin-kot.html";
    });

  document.getElementById("btnReports")
    ?.addEventListener("click", () => {
      window.location.href = "/admin-reports.html";
    });

  document.getElementById("btnInventory")
    ?.addEventListener("click", () => {
      window.location.href = "/admin-inventory.html";
    });

  document.getElementById("btnRecipes")
    ?.addEventListener("click", () => {
      window.location.href = "/admin-recipes.html";
    });

  document.getElementById("btnSettings")
    ?.addEventListener("click", () => {
      window.location.href = "/admin-settings.html";
    });

  document.getElementById("btnLoyalty")
    ?.addEventListener("click", () => {
      window.location.href = "/admin-loyalty-promo.html";
    });

  document.getElementById("btnQR")
    ?.addEventListener("click", () => {
      const loc = new URLSearchParams(window.location.search).get("loc") || "";
      window.location.href = `/qr-generator.html?loc=${loc}`;
    });

  document.getElementById("btnUsers")
    ?.addEventListener("click", () => {
      window.location.href = "/admin-users.html";
    });

  document.getElementById("btnLogout")
    ?.addEventListener("click", logout);
});
