console.log("🔥 BILLING JS FILE LOADED");

let cart = [];
let lastSalesValue = 0;
let seenPaymentOrders = new Set();

// =====================
// ON LOAD
// =====================
document.addEventListener("DOMContentLoaded", async () => {

  await loadMenu();
  await loadTodaySales();
  await loadPaymentQueue();

  lastSalesValue = parseInt(
    document.getElementById("todaySales")?.innerText
  ) || 0;

  document.getElementById("btnGenerateKOT")
    ?.addEventListener("click", generateKOT);

  const toggle = document.getElementById("autoPrintToggle");
  if (toggle) {
    toggle.checked = localStorage.getItem("autoPrint") === "true";

    toggle.addEventListener("change", () => {
      localStorage.setItem("autoPrint", toggle.checked);
    });
  }

  setInterval(liveSalesUpdater, 5000);
  setInterval(loadPaymentQueue, 3000);
});


// =====================
// LOAD MENU (FIXED)
// =====================
async function loadMenu() {

  const res = await api("/api/menu");
  if (!res || !res.items) return;

  const mainGrid = document.getElementById("menuGrid");
  const modalGrid = document.getElementById("modalMenuGrid");

  if (mainGrid) mainGrid.innerHTML = "";
  if (modalGrid) modalGrid.innerHTML = "";

  res.items.forEach(item => {

    // Create element for modal
    const modalDiv = document.createElement("div");
    modalDiv.classList.add("menu-item");

    modalDiv.innerHTML = `
      <div class="menu-name">${item.item_name}</div>
      <div class="menu-price">₹${item.price}</div>
    `;

    modalDiv.addEventListener("click", () => {
      addToCart(item);
      openCart();
    });

    // Clone for main grid
    const mainDiv = modalDiv.cloneNode(true);
    mainDiv.addEventListener("click", () => {
      addToCart(item);
      openCart();
    });

    if (mainGrid) mainGrid.appendChild(mainDiv);
    if (modalGrid) modalGrid.appendChild(modalDiv);
  });
}


// =====================
// MODAL CONTROL
// =====================
function openCart() {
  document.getElementById("cartModal").style.display = "flex";
}

function closeCart() {
  document.getElementById("cartModal").style.display = "none";
}


// =====================
// CART LOGIC
// =====================
function addToCart(item) {

  const existing = cart.find(i => i.id === item.id);

  if (existing) existing.quantity++;
  else cart.push({ ...item, quantity: 1 });

  renderCart();
}

function increaseItem(index) {
  cart[index].quantity++;
  renderCart();
}

function decreaseItem(index) {
  if (cart[index].quantity > 1)
    cart[index].quantity--;
  else
    cart.splice(index, 1);

  renderCart();
}

function removeItem(index) {
  cart.splice(index, 1);
  renderCart();
}

function renderCart() {

  const cartList = document.getElementById("cartList");
  const totalBox = document.getElementById("modalTotal");

  if (!cartList) return;

  cartList.innerHTML = "";

  let total = 0;

  if (cart.length === 0) {
    cartList.innerHTML = `
      <div style="
        text-align:center;
        color:#777;
        padding:20px;
        border:1px dashed #333;
        border-radius:10px;">
        Cart is empty
      </div>
    `;
    if (totalBox) totalBox.innerText = "Total: ₹0";
    return;
  }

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

  if (totalBox)
    totalBox.innerText = "Total: ₹" + total;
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

  if (localStorage.getItem("autoPrint") === "true") {
    await printKOT(res.kot_number, cart);
  }

  cart = [];
  renderCart();
  closeCart();
  await loadPaymentQueue();
}


// =====================
// LOAD PAYMENT QUEUE
// =====================
async function loadPaymentQueue() {

  const res = await api("/api/orders/for-payment");
  if (!res || !res.orders) return;

  const container = document.getElementById("paymentQueue");
  if (!container) return;

  container.innerHTML = "";

  res.orders.forEach(order => {

    const card = document.createElement("div");
    card.classList.add("kot-card");

    if (!seenPaymentOrders.has(order.id)) {
      card.classList.add("payment-new");
      seenPaymentOrders.add(order.id);

      setTimeout(() => {
        card.classList.remove("payment-new");
      }, 6000);
    }

    card.innerHTML = `
      <h3>
        KOT #${order.kot_number}
        <small style="color:#00ff88;">READY</small>
      </h3>

      <div style="margin:10px 0;">
        <strong>Total: ₹${order.total_amount}</strong>
      </div>

      <div style="display:flex;flex-direction:column;gap:6px;">
        <input id="loyalty-${order.id}" placeholder="Loyalty Code">
        <input id="promo-${order.id}" placeholder="Promo Code">

        <select id="paytype-${order.id}">
          <option value="Cash">Cash</option>
          <option value="UPI">UPI</option>
        </select>

        <button onclick="payOrder(${order.id}, ${order.kot_number})">
          Pay Now
        </button>
      </div>
    `;

    container.appendChild(card);
  });
}


// =====================
// PAY ORDER
// =====================
async function payOrder(orderId, kotNumber) {

  const paymentType =
    document.getElementById(`paytype-${orderId}`).value;

  const loyaltyCode =
    document.getElementById(`loyalty-${orderId}`).value.trim();

  const promoCode =
    document.getElementById(`promo-${orderId}`).value.trim();

  if (!confirm("Confirm payment?")) return;

  const res = await api("/api/orders/pay", "POST", {
    order_id: orderId,
    payment_type: paymentType,
    loyalty_code: loyaltyCode || null,
    promo_code: promoCode || null
  });

  if (!res || !res.success) {
    alert(res?.error || "Payment failed");
    return;
  }

  const finalAmount = res.final_amount;

  if (localStorage.getItem("autoPrint") === "true") {
    await printBill(res.bill_number, kotNumber, finalAmount, paymentType);
  }

  const billNumber = res.bill_number;

  alert(`Bill ${billNumber} | ₹${finalAmount} Paid`);

  await loadTodaySales();
  await loadPaymentQueue();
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
    content += `<div>${item.item_name} x ${item.quantity}</div>`;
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
async function printBill(billNumber, kotNumber, total, paymentType) {

  const w = window.open("", "", "width=300,height=600");

  let content = `
    <div style="font-family:monospace;font-size:14px;">
      <center><strong>FoodStop</strong></center>
      <hr>
      BILL #${billNumber}
      <br>
      KOT #${kotNumber}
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
// SALES (IST SAFE)
// =====================
async function loadTodaySales() {

  const today = new Date().toLocaleDateString("en-CA", {
    timeZone: "Asia/Kolkata"
  });

  const res = await api(`/api/reports?from=${today}&to=${today}`);
  if (!res || !res.summary) return;

  document.getElementById("todaySales").innerText =
    res.summary.total_sales || 0;
}

async function liveSalesUpdater() {

  const today = new Date().toLocaleDateString("en-CA", {
    timeZone: "Asia/Kolkata"
  });

  const res = await api(`/api/reports?from=${today}&to=${today}`);
  if (!res || !res.summary) return;

  const newTotal = res.summary.total_sales || 0;

  if (newTotal !== lastSalesValue) {
    lastSalesValue = newTotal;
    document.getElementById("todaySales").innerText = newTotal;
  }
}

let recentBillsVisible = false;

async function toggleRecentBills() {

  const container = document.getElementById("recentBillsContainer");
  const icon = document.getElementById("recentToggleIcon");

  if (!recentBillsVisible) {

    const today = new Date().toLocaleDateString("en-CA", {
      timeZone: "Asia/Kolkata"
    });

    const res = await api(`/api/reports?from=${today}&to=${today}`);
    if (!res || !res.orders) return;

    container.innerHTML = "";

    res.orders.forEach(order => {
      container.innerHTML += `
        <div style="
          padding:10px;
          border-bottom:1px solid #333;
          display:flex;
          justify-content:space-between;
          font-size:14px;">
          
          <span>
            <strong>${order.bill_number}</strong>
            | KOT #${order.kot_number}
          </span>

          <span>
            ₹${order.total_amount}
            (${order.payment_type})
          </span>

        </div>
      `;
    });

    container.style.display = "block";
    icon.innerText = "▼";
    recentBillsVisible = true;

  } else {

    container.style.display = "none";
    icon.innerText = "▶";
    recentBillsVisible = false;
  }
}
