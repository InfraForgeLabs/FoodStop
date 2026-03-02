let cart = [];
let currentOrderId = null;

// ============================
// INIT
// ============================
async function init() {
  console.log("Billing page loaded");

  const token = localStorage.getItem("token");

  if (!token) {
    console.log("No token found, redirecting to login");
    window.location.replace("/");
    return;
  }

  await loadMenu();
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

    card.onclick = () => addToCart(item);

    grid.appendChild(card);
  });
}

// ============================
// ADD TO CART
// ============================
function addToCart(item) {
  cart.push(item);
  renderCart();
}

// ============================
// RENDER CART
// ============================
function renderCart() {
  const cartList = document.getElementById("cartList");
  cartList.innerHTML = "";

  let total = 0;

  cart.forEach((item, index) => {
    total += item.price;

    cartList.innerHTML += `
      <div>
        ${item.item_name} - ₹${item.price}
        <button onclick="removeFromCart(${index})">❌</button>
      </div>
    `;
  });

  cartList.innerHTML += `<hr><strong>Total: ₹${total}</strong>`;
}

// ============================
// REMOVE FROM CART
// ============================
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

  alert("KOT Generated (Demo)");
}

// ============================
// NAVIGATION
// ============================
function go(path) {
  window.location.href = path;
}

// ============================
// LOGOUT
// ============================
function logout() {
  localStorage.removeItem("token");
  window.location.replace("/");
}

// ============================
init();
