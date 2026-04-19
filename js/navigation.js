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
  if (path.includes("admin-loyalty-promo")) return "Loyalty & Promo"; // ✅ NEW

  return "Billing";
}

// =====================
// Navigation Setup
// =====================
document.addEventListener("DOMContentLoaded", () => {

  const token = localStorage.getItem("token");

  if (!token) {
    window.location.href = "/admin-login.html";
    return;
  }

  const payload = decodeJWT(token);

  if (!payload) {
    logout();
    return;
  }

  // =====================
  // Header Title
  // =====================
  const header = document.getElementById("headerTitle");

  if (header && payload.location_name) {
    const pageName = getPageName();
    header.innerText =
      `FoodStop ${pageName} - ${payload.location_name}`;
  }

  // =====================
  // Navigation Buttons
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

  // ✅ LOYALTY
  document.getElementById("btnLoyalty")
    ?.addEventListener("click", () => {
      window.location.href = "/admin-loyalty-promo.html";
    });

  // ✅ QR GENERATOR NAV
  document.getElementById("btnQR")
    ?.addEventListener("click", () => {

      const payload = decodeJWT(localStorage.getItem("token"));

      const loc = payload?.location_code || "";

      window.location.href = `/qr-generator.html?loc=${loc}`;
  });
     

  document.getElementById("btnLogout")
    ?.addEventListener("click", logout);
});
