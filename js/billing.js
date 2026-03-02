let cart = [];
let lastSalesValue = 0;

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

  // Auto print toggle
  const toggle = document.getElementById("autoPrintToggle");
  if (toggle) {
    toggle.checked = localStorage.getItem("autoPrint") === "true";

    toggle.addEventListener("change", () => {
      localStorage.setItem("autoPrint", toggle.checked);
    });
  }

  // Live updates
  setInterval(liveSalesUpdater, 5000);
  setInterval(loadPaymentQueue, 3000);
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

  // 🔥 AUTO PRINT KOT
  if (localStorage.getItem("autoPrint") === "true") {
    try {
      await printKOT(res.kot_number, cart);
    } catch {
      console.log("Printer not available.");
    }
  }

  cart = [];
  renderCart();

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

    const isReady = order.status?.toLowerCase() === "ready";

    const card = document.createElement("div");
    card.classList.add("payment-row");

    card.innerHTML = `
      <div>
        <strong>KOT #${order.kot_number}</strong>
        <div>Total: ₹${order.total_amount}</div>
        <div>Status: 
          ${isReady
            ? '<span style="color:#00ff88;">READY</span>'
            : '<span style="color:orange;">Preparing...</span>'
          }
        </div>
      </div>

      ${isReady ? `
        <div class="payment-controls">

          <input id="loyalty-${order.id}" placeholder="Loyalty Code">
          <input id="promo-${order.id}" placeholder="Promo Code">

          <select id="paytype-${order.id}">
            <option value="Cash">Cash</option>
            <option value="UPI">UPI</option>
          </select>

          <button onclick="payOrder(${order.id}, ${order.total_amount}, ${order.kot_number})">
            Pay
          </button>

        </div>
      ` : ''}
    `;

    container.appendChild(card);
  });
}

// =====================
// PAY ORDER
// =====================
async function payOrder(orderId, originalAmount, kotNumber) {

  const paymentType =
    document.getElementById(`paytype-${orderId}`).value;

  const loyaltyCode =
    document.getElementById(`loyalty-${orderId}`).value;

  const promoCode =
    document.getElementById(`promo-${orderId}`).value;

  let loyaltyDiscount = 0;
  let promoDiscount = 0;

  if (loyaltyCode) {
    const res = await api("/api/loyalty/redeem", "POST", { code: loyaltyCode });
    if (res?.success) loyaltyDiscount = res.discount;
    else return alert("Invalid loyalty code");
  }

  if (promoCode) {
    const res = await api("/api/promo/apply", "POST", { code: promoCode });
    if (res?.success) promoDiscount = res.discount;
    else return alert("Invalid promo code");
  }

  const finalAmount =
    originalAmount - loyaltyDiscount - promoDiscount;

  const confirmPay = confirm(`Final Amount: ₹${finalAmount}`);
  if (!confirmPay) return;

  const res = await api("/api/orders/pay", "POST", {
    order_id: orderId,
    payment_type: paymentType,
    loyalty_used: loyaltyDiscount,
    promo_used: promoDiscount,
    final_amount: finalAmount
  });

  if (!res || !res.success) {
    alert("Payment failed");
    return;
  }

  // 🔥 AUTO PRINT BILL
  if (localStorage.getItem("autoPrint") === "true") {
    try {
      await printBill(kotNumber, finalAmount, paymentType);
    } catch {
      console.log("Printer not available.");
    }
  }

  alert("Payment Successful!");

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
