let cart = [];
let currentOrderId = null;

// =====================
// Load Menu
// =====================
document.addEventListener("DOMContentLoaded", async () => {
  await loadMenu();

  document.getElementById("btnGenerateKOT")
    .addEventListener("click", generateKOT);

  document.getElementById("btnPay")
    .addEventListener("click", processPayment);
});

// =====================
// Load Menu
// =====================
async function loadMenu() {

  const res = await api("/api/menu");

  if (!res || !res.items) return;

  const grid = document.getElementById("menuGrid");
  grid.innerHTML = "";

  res.items.forEach(item => {

    const div = document.createElement("div");
    div.classList.add("menu-item");

    div.innerHTML = `
      <strong>${item.item_name}</strong><br>
      ₹${item.price}
    `;

    div.addEventListener("click", () => {
      addToCart(item);
    });

    grid.appendChild(div);
  });
}

// =====================
// Cart Logic
// =====================
function addToCart(item) {

  const existing = cart.find(i => i.id === item.id);

  if (existing) {
    existing.quantity++;
  } else {
    cart.push({ ...item, quantity: 1 });
  }

  renderCart();
}

function renderCart() {

  const cartList = document.getElementById("cartList");
  cartList.innerHTML = "";

  let total = 0;

  cart.forEach(item => {
    total += item.price * item.quantity;

    const div = document.createElement("div");
    div.innerHTML = `
      ${item.item_name} x ${item.quantity}
      - ₹${item.price * item.quantity}
    `;
    cartList.appendChild(div);
  });
}

// =====================
// Generate KOT
// =====================
async function generateKOT() {

  if (cart.length === 0) {
    alert("Cart is empty");
    return;
  }

  const res = await api("/api/orders/create", "POST", {
    items: cart
  });

  if (!res || !res.success) {
    alert("Failed to generate KOT");
    return;
  }

  currentOrderId = res.order_id;

  document.getElementById("paymentCard")
    .classList.remove("hidden");

  document.getElementById("kotNumber").innerText =
    res.kot_number;

  document.getElementById("totalAmount").innerText =
    res.total;

  alert("KOT Generated Successfully!");
}

// =====================
// Payment
// =====================
async function processPayment() {

  const paymentType =
    document.getElementById("paymentType").value;

  const res = await api("/api/orders/pay", "POST", {
    order_id: currentOrderId,
    payment_type: paymentType
  });

  if (!res || !res.success) {
    alert("Payment failed");
    return;
  }

  alert("Payment Successful!");

  cart = [];
  currentOrderId = null;

  document.getElementById("paymentCard")
    .classList.add("hidden");

  renderCart();
}
