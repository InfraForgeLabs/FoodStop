let cart = [];
let currentOrderId = null;
let lastSalesValue = 0;

// =====================
// ON LOAD
// =====================
document.addEventListener("DOMContentLoaded", async () => {

  await loadMenu();
  await loadTodaySales();

  lastSalesValue = parseInt(
    document.getElementById("todaySales")?.innerText
  ) || 0;

  document.getElementById("btnGenerateKOT")
    ?.addEventListener("click", generateKOT);

  document.getElementById("btnPay")
    ?.addEventListener("click", processPayment);

  // Auto print toggle
  const toggle = document.getElementById("autoPrintToggle");
  if (toggle) {
    toggle.checked = localStorage.getItem("autoPrint") === "true";

    toggle.addEventListener("change", () => {
      localStorage.setItem("autoPrint", toggle.checked);
    });
  }

  // Start live sales polling
  setInterval(liveSalesUpdater, 5000);
});

// =====================
// LOAD MENU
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
// CART LOGIC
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
// GENERATE KOT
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
    ?.classList.remove("hidden");

  document.getElementById("kotNumber").innerText =
    res.kot_number;

  document.getElementById("totalAmount").innerText =
    res.total;

  // 🔥 SMART AUTO PRINT (KOT)
  if (localStorage.getItem("autoPrint") === "true") {
    try {
      await printKOT(res.kot_number, cart);
    } catch {
      console.log("Printer not available.");
    }
  }

  cart = [];
  renderCart();
}

// =====================
// PROCESS PAYMENT
// =====================
async function processPayment() {

  if (!currentOrderId) {
    alert("No active order");
    return;
  }

  const paymentType =
    document.getElementById("paymentType").value;

  const total =
    document.getElementById("totalAmount").innerText;

  const kotNumber =
    document.getElementById("kotNumber").innerText;

  const res = await api("/api/orders/pay", "POST", {
    order_id: currentOrderId,
    payment_type: paymentType
  });

  if (!res || !res.success) {
    alert("Payment failed");
    return;
  }

  // 🔥 SMART AUTO PRINT (BILL)
  if (localStorage.getItem("autoPrint") === "true") {
    try {
      await printBill(kotNumber, total, paymentType);
    } catch {
      console.log("Printer not available.");
    }
  }

  currentOrderId = null;

  document.getElementById("paymentCard")
    ?.classList.add("hidden");

  await loadTodaySales();
  await liveSalesUpdater();
}

// =====================
// PRINT KOT
// =====================
async function printKOT(kotNumber, items) {

  const w = window.open("", "", "width=300,height=600");

  let content = `
    <div style="font-family:monospace;font-size:14px;">
      <center><strong>FoodStop</strong></center>
      <hr>
      KOT #${kotNumber}
      <hr>
  `;

  items.forEach(item => {
    content += `
      <div>
        ${item.item_name} x ${item.quantity}
      </div>
    `;
  });

  content += `<hr></div>`;

  w.document.write(content);
  w.document.close();

  setTimeout(() => {
    w.print();
    w.close();
  }, 300);
}

// =====================
// PRINT BILL
// =====================
async function printBill(kotNumber, total, paymentType) {

  const w = window.open("", "", "width=300,height=600");

  let content = `
    <div style="font-family:monospace;font-size:14px;">
      <center><strong>FoodStop</strong></center>
      <hr>
      BILL - KOT #${kotNumber}
      <hr>
      Total: ₹${total}
      <br>
      Payment: ${paymentType}
      <hr>
      Thank You!
    </div>
  `;

  w.document.write(content);
  w.document.close();

  setTimeout(() => {
    w.print();
    w.close();
  }, 300);
}

// =====================
// LIVE SALES
// =====================
async function loadTodaySales() {

  const today = new Date().toISOString().split("T")[0];
  const res = await api(`/api/reports?from=${today}&to=${today}`);

  if (!res || !res.summary) return;

  document.getElementById("todaySales").innerText =
    res.summary.total_sales || 0;
}

async function liveSalesUpdater() {

  const today = new Date().toISOString().split("T")[0];
  const res = await api(`/api/reports?from=${today}&to=${today}`);

  if (!res || !res.summary) return;

  const newTotal = res.summary.total_sales || 0;

  if (newTotal !== lastSalesValue) {
    lastSalesValue = newTotal;
    document.getElementById("todaySales").innerText = newTotal;
  }
}
