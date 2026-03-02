let cart = [];
let currentOrderId = null;

document.addEventListener("DOMContentLoaded", async () => {
  console.log("Billing page loaded");

  const token = localStorage.getItem("token");

  if (!token) {
    window.location.replace("/");
    return;
  }

  setupNavigation();
  setupActions();

  await loadMenu();
});

// ============================
// NAVIGATION
// ============================
function setupNavigation() {
  document.getElementById("btnMenu").addEventListener("click", () => {
    window.location.href = "/admin-menu";
  });

  document.getElementById("btnKOT").addEventListener("click", () => {
    window.location.href = "/admin-kot";
  });

  document.getElementById("btnReports").addEventListener("click", () => {
    window.location.href = "/admin-reports";
  });

  document.getElementById("btnSettings").addEventListener("click", () => {
    window.location.href = "/admin-settings";
  });

  document.getElementById("btnLogout").addEventListener("click", () => {
    localStorage.removeItem("token");
    window.location.replace("/");
  });
}

// ============================
// ACTION BUTTONS
// ============================
function setupActions() {
  document.getElementById("btnGenerateKOT").addEventListener("click", generateKOT);

  const payBtn = document.getElementById("btnPay");
  if (payBtn) {
    payBtn.addEventListener("click", () => {
      alert("Payment feature coming soon");
    });
  }
}

// ============================
// LOAD MENU
// ============================
async function loadMenu() {
  const res = await api("/api/menu");

  if (!res || !res.items) {
    console.log("Menu failed", res);
    return;
  }

  const grid = document.getElementById("menuGrid");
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
