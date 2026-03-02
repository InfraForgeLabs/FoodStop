let cart = [];
let currentOrderId = null;

document.addEventListener("DOMContentLoaded", async () => {
  console.log("Billing page loaded");
  console.log("Origin:", window.location.origin);

  const token = localStorage.getItem("token");
  console.log("Token on billing page:", token);

  // 🔍 DEBUG MODE — DO NOT AUTO REDIRECT
  if (!token) {
    alert("No token found. Please login again.");
    return;  // Stop here but do NOT redirect
  }

  setupNavigation();
  setupActions();

  await loadMenu();
});

// ============================
// NAVIGATION
// ============================
function setupNavigation() {
  const btnMenu = document.getElementById("btnMenu");
  const btnKOT = document.getElementById("btnKOT");
  const btnReports = document.getElementById("btnReports");
  const btnSettings = document.getElementById("btnSettings");
  const btnLogout = document.getElementById("btnLogout");

  if (btnMenu) {
    btnMenu.addEventListener("click", () => {
      window.location.href = "/admin-menu";
    });
  }

  if (btnKOT) {
    btnKOT.addEventListener("click", () => {
      window.location.href = "/admin-kot";
    });
  }

  if (btnReports) {
    btnReports.addEventListener("click", () => {
      window.location.href = "/admin-reports";
    });
  }

  if (btnSettings) {
    btnSettings.addEventListener("click", () => {
      window.location.href = "/admin-settings";
    });
  }

  if (btnLogout) {
    btnLogout.addEventListener("click", () => {
      localStorage.removeItem("token");
      window.location.href = "/";
    });
  }
}

// ============================
// ACTION BUTTONS
// ============================
function setupActions() {
  const btnGenerateKOT = document.getElementById("btnGenerateKOT");
  const btnPay = document.getElementById("btnPay");

  if (btnGenerateKOT) {
    btnGenerateKOT.addEventListener("click", generateKOT);
  }

  if (btnPay) {
    btnPay.addEventListener("click", () => {
      alert("Payment feature coming soon");
    });
  }
}

// ============================
// LOAD MENU
// ============================
async function loadMenu() {
  console.log("Calling /api/menu...");

  const res = await api("/api/menu");

  console.log("Menu API response:", res);

  if (!res || !res.items) {
    console.log("Menu failed or unauthorized");
    return;
  }

  const grid = document.getElementById("menuGrid");
  if (!grid) return;

  grid.innerHTML = "";

  res.items.forEach(item => {
    const card = document.createElement("div");
    card.className = "menu-card";
    card.innerHTML = `
      ${item.item_name}<br>
      ₹${item.price}
    `;

    card.addEventListener("click", () => addToCart(item));
    grid.appendChild(card);
  });
}

// ============================
// CART LOGIC
// ============================
function addToCart(item) {
  cart.push(item);
  renderCart();
}

function renderCart() {
  const cartList = document.getElementById("cartList");
  if (!cartList) return;

  cartList.innerHTML = "";

  let total = 0;

  cart.forEach((item, index) => {
    total += item.price;

    const row = document.createElement("div");
    row.innerHTML = `
      ${item.item_name} - ₹${item.price}
      <button data-index="${index}">❌</button>
    `;

    row.querySelector("button").addEventListener("click", () => {
      removeFromCart(index);
    });

    cartList.appendChild(row);
  });

  const totalDiv = document.createElement("div");
  totalDiv.innerHTML = `<hr><strong>Total: ₹${total}</strong>`;
  cartList.appendChild(totalDiv);
}

function removeFromCart(index) {
  cart.splice(index, 1);
  renderCart();
}

// ============================
// GENERATE KOT
// ============================
function generateKOT() {
  if (cart.length === 0) {
    alert("Cart is empty");
    return;
  }

  alert("KOT Generated (Demo Mode)");
}
