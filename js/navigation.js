// =====================
// JWT Decode
// =====================
function decodeJWT(token) {
  try {
    const base64Url = token.split('.')[1];
    const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(base64.length + (4 - base64.length % 4) % 4, '=');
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

  // Show location name in header
  const header = document.getElementById("headerTitle");
  if (header && payload.location_name) {
    header.innerText = `FoodStop Billing - ${payload.location_name}`;
  }

  // Navigation buttons
  document.getElementById("btnMenu")?.addEventListener("click", () => {
    window.location.href = "/admin-billing.html";
  });

  document.getElementById("btnKOT")?.addEventListener("click", () => {
    window.location.href = "/admin-kot.html";
  });

  document.getElementById("btnReports")?.addEventListener("click", () => {
    window.location.href = "/admin-reports.html";
  });

  document.getElementById("btnSettings")?.addEventListener("click", () => {
    window.location.href = "/admin-settings.html";
  });

  document.getElementById("btnLogout")?.addEventListener("click", logout);
});
