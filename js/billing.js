let cart = [];
let currentOrderId = null;

// =====================
// On Load
// =====================
document.addEventListener("DOMContentLoaded", async () => {

  await loadMenu();
  await loadTodaySales();

  document.getElementById("btnGenerateKOT")
    ?.addEventListener("click", generateKOT);

  document.getElementById("btnPay")
    ?.addEventListener("click", processPayment);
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
      <div class="menu-name">${item.item_name}</div>
      <div class="menu-price">₹${item.price}</div>
    `;

    div.addEventListener("click", () => addToCart(item));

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

function increaseItem(index) {
  cart[index].quantity++;
  renderCart();
}

function decreaseItem(index) {
  if (cart[index].quantity > 1) {
    cart[index].quantity--;
  } else {
    cart.splice(index, 1);
  }
  renderCart();
}

function removeItem(index) {
  cart.splice(index, 1);
  renderCart();
}

function renderCart() {

  const cartList = document.getElementById("cartList");
  cartList.innerHTML = "";

  let total = 0;

  cart.forEach((item, index) => {

    const itemTotal = item.price * item.quantity;
    total += itemTotal;

    const div = document.createElement("div");
    div.classList.add("cart-row");

    div.innerHTML = `
      <div>
        ${item.item_name} x ${item.quantity}
        <br>₹${itemTotal}
      </div>
      <div class="cart-actions">
        <button onclick="decreaseItem(${index})">-</button>
        <button onclick="increaseItem(${index})">+</button>
        <button onclick="removeItem(${index})">🗑</button>
      </div>
    `;

    cartList.appendChild(div);
  });

  if (cart.length > 0) {
    const totalDiv = document.createElement("div");
    totalDiv.classList.add("cart-total");
    totalDiv.innerHTML = `<strong>Total: ₹${total}</strong>`;
    cartList.appendChild(totalDiv);
  }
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

  // Show payment section
  document.getElementById("paymentCard")
    .classList.remove("hidden");

  document.getElementById("kotNumber").innerText =
    res.kot_number;

  document.getElementById("totalAmount").innerText =
    res.total;

  // 🔥 IMPORTANT: CLEAR CART IMMEDIATELY
  cart = [];
  renderCart();

  alert("KOT Generated! Ready for next order.");
}

// =====================
// Process Payment
// =====================
async function processPayment() {

  if (!currentOrderId) {
    alert("No active order");
    return;
  }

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

  // Reset system
  currentOrderId = null;

  document.getElementById("paymentCard")
    .classList.add("hidden");

  await loadTodaySales();
}

// =====================
// Load Today's Sales
// =====================
async function loadTodaySales() {

  const today = new Date().toISOString().split("T")[0];

  const res = await api(`/api/reports?from=${today}&to=${today}`);

  if (!res || !res.summary) return;

  document.getElementById("todaySales").innerText =
    res.summary.total_sales || 0;
}
