console.log("🔥 BILLING JS FILE LOADED");

let cart = [];
let lastSalesValue = 0;
let seenPaymentOrders = new Set();
let recentBillsVisible = false;
let shiftOpen = false;

// =====================
// ON LOAD
// =====================
document.addEventListener("DOMContentLoaded", async () => {

  await loadShiftStatus();
  await loadMenu();
  await loadTodaySales();
  await loadPaymentQueue();

  lastSalesValue = parseInt(
    document.getElementById("todaySales")?.innerText
  ) || 0;

  document.getElementById("btnGenerateKOT")
    ?.addEventListener("click", generateKOT);

  // 🔥 TAKE ORDER BUTTON
  const takeOrderBtn = document.getElementById("takeOrderBtn");

  if (takeOrderBtn) {
    takeOrderBtn.addEventListener("click", () => {

      // reset order
      cart = [];
      renderCart();

      // open modal
      document.getElementById("cartModal").style.display = "flex";

      // scroll menu to top
      document.getElementById("modalMenuGrid")?.scrollTo(0, 0);
    });
  }

  const toggle = document.getElementById("autoPrintToggle");

  if (toggle) {

    toggle.checked = localStorage.getItem("autoPrint") === "true";

    toggle.addEventListener("change", () => {
      localStorage.setItem("autoPrint", toggle.checked);
    });

  }

  setInterval(liveSalesUpdater, 5000);

  setInterval(() => {

    let typing = false;

    document.querySelectorAll("#paymentQueue input")
      .forEach(input => {
        if (input === document.activeElement) {
          typing = true;
        }
      });

    if (!typing) {
      loadPaymentQueue();
    }

  }, 3000);

});

// =====================
// LOAD MENU (MODAL ONLY + SECTIONED + STOCK FILTER)
// =====================
async function loadMenu() {

  const res = await api("/api/menu");
  if (!res || !res.items) return;

  const modalGrid = document.getElementById("modalMenuGrid");
  const modalCategoryBar = document.getElementById("modalCategoryBar");

  if (!modalGrid) return;

  modalGrid.innerHTML = "";
  if (modalCategoryBar) modalCategoryBar.innerHTML = "";

  // only active items
  const activeItems = res.items.filter(i => i.is_active == 1);

  const grouped = {};

  activeItems.forEach(item => {

    const section = item.section || "Other";

    if (!grouped[section]) grouped[section] = [];

    grouped[section].push(item);

  });

  Object.keys(grouped).forEach(section => {

    // CATEGORY BUTTON
    if (modalCategoryBar) {

      const btn = document.createElement("div");
      btn.className = "category-btn";
      btn.innerText = section;

      btn.onclick = () => {
        document
          .getElementById(`modal-section-${section}`)
          ?.scrollIntoView({ behavior: "smooth" });
      };

      modalCategoryBar.appendChild(btn);
    }

    // SECTION
    const sectionDiv = document.createElement("div");
    sectionDiv.className = "menu-section";
    sectionDiv.id = `modal-section-${section}`;

    sectionDiv.innerHTML = `
      <div class="section-title">${section}</div>
      <div class="grid"></div>
    `;

    const grid = sectionDiv.querySelector(".grid");

    grouped[section].forEach(item => {

      const div = document.createElement("div");
      div.className = "menu-item";

      div.innerHTML = `
        <div class="menu-name">${item.item_name}</div>
        <div class="menu-price">₹${item.price}</div>
      `;

      div.onclick = () => {
        addToCart(item);
      };

      grid.appendChild(div);

    });

    modalGrid.appendChild(sectionDiv);

  });

}

// =====================
// MODAL CONTROL
// =====================
function openCart() {
  document.getElementById("cartModal").style.display = "flex";
}

function closeCart() {

  cart = [];
  renderCart();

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

  if (!shiftOpen) {
    alert("Shift is closed. Open shift first.");
    return;
  }

  if (cart.length === 0) {
    alert("Cart is empty");
    return;
  }

  const res = await api("/api/orders/create", "POST", {
    items: cart
  });

if (!res || !res.success) {
  alert(res?.error || "Failed to generate KOT");
  console.log("KOT ERROR RESPONSE:", res);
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
async function previewDiscount(orderId) {

  const codeInput = document.getElementById(`loyalty-${orderId}`);
  const previewBox = document.getElementById(`preview-${orderId}`);
  const totalSpan = document.getElementById(`total-${orderId}`);

  if (!totalSpan) return;

  const originalAmount = Number(totalSpan.dataset.original);
  const code = codeInput.value.trim();

  // 🔁 If empty → restore original
  if (!code) {
    totalSpan.innerText = originalAmount;
    totalSpan.style.color = "";
    previewBox.innerHTML = "";
    return;
  }

  const res = await api("/api/orders/preview-discount", "POST", {
    order_id: orderId,
    loyalty_code: code
  });

  if (!res || !res.success) {

    totalSpan.innerText = originalAmount;
    totalSpan.style.color = "";
    previewBox.innerHTML = `
      <span style="color:#ff4444;">
        ${res?.error || "Invalid Code"}
      </span>
    `;
    return;
  }

  // ✅ Apply Preview
  totalSpan.innerText = res.final_amount;
  totalSpan.style.color = "#00ff88";

  previewBox.innerHTML = `
    <div style="color:#00ff88;">
      Classic Shawarma Free (-₹${res.loyalty_discount})
    </div>
  `;
}
// =====================
// LOAD PAYMENT QUEUE
// =====================
async function loadPaymentQueue() {

  const res = await api("/api/orders/for-payment");
  if (!res || !res.orders) return;

  const container = document.getElementById("paymentQueue");
  if (!container) return;

  // 🔥 SAVE CURRENT INPUT VALUES
  const savedState = {};

  res.orders.forEach(order => {
    const loyaltyInput = document.getElementById(`loyalty-${order.id}`);
    const promoInput = document.getElementById(`promo-${order.id}`);
    const payTypeSelect = document.getElementById(`paytype-${order.id}`);

    savedState[order.id] = {
      loyalty: loyaltyInput ? loyaltyInput.value : "",
      promo: promoInput ? promoInput.value : "",
      paytype: payTypeSelect ? payTypeSelect.value : "Cash"
    };
  });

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

    const saved = savedState[order.id] || {};

card.innerHTML = `
  <h3>
    ${order.order_no || "KOT #" + order.kot_number}
    <small style="color:${
      order.status === "ready" ? "#00ff88" : "#ffaa00"
    };">
      ${order.status.toUpperCase()}
    </small>
  </h3>

<div style="margin:10px 0;">
  <strong>
    Total: ₹
      <span id="total-${order.id}"
            data-original="${order.final_amount ?? order.total_amount}">
        ${order.final_amount ?? order.total_amount}
      </span>
  </strong>
</div>

<div style="display:flex;flex-direction:column;gap:6px;">

<input id="loyalty-${order.id}" 
       placeholder="Loyalty Code"
       value="${saved.loyalty || ""}"
       oninput="previewDiscount(${order.id})">

<div id="preview-${order.id}" 
     style="margin-top:6px;font-size:13px;"></div>

<input id="promo-${order.id}" 
       placeholder="Promo Code"
       value="${saved.promo || ""}">

${
  order.money_collected == 0
    ? `
      <select id="paytype-${order.id}">
        <option value="Cash">Cash</option>
        <option value="UPI">UPI</option>
      </select>

      <button onclick="collectMoney(${order.id})">
        💰 Collect Payment
      </button>
    `
    : order.status !== "ready"
    ? `
      <div style="color:#ffaa00;font-weight:bold;text-align:center;">
        💰 Payment Collected (Waiting Kitchen)
      </div>
    `
    : `
      <button onclick="finalizeOrder(${order.id}, ${order.kot_number})">
        ✅ Finalize Order
      </button>
    `
}
</div>
`;
    container.appendChild(card);
  });
}

// =====================
// COLLECT MONEY
// =====================
async function collectMoney(orderId) {

  if (!shiftOpen) {
    alert("Shift is closed. Cannot collect payment.");
    return;
  }

  const paymentType =
    document.getElementById(`paytype-${orderId}`).value;

  const loyaltyCode =
    document.getElementById(`loyalty-${orderId}`)?.value.trim() || null;

  const customerMobile =
    document.getElementById(`mobile-${orderId}`)?.value.trim() || null;

  if (!confirm("Confirm money collected?")) return;

  const res = await api("/api/orders/collect-money", "POST", {
    order_id: orderId,
    payment_type: paymentType,
    loyalty_code: loyaltyCode,
  });

  if (!res?.success) {
    alert(res?.error || "Money collection failed");
    return;
  }

  alert(`Money collected | Final ₹${res.final_amount}`);
  await loadPaymentQueue();
}

// =====================
// FINALIZE ORDER
// =====================
async function finalizeOrder(orderId, kotNumber) {

  if (!shiftOpen) {
    alert("Shift is closed. Cannot finalize.");
    return;
  }

  const loyaltyCode =
    document.getElementById(`loyalty-${orderId}`).value.trim();

  const promoCode =
    document.getElementById(`promo-${orderId}`).value.trim();

  if (!confirm("Finalize order?")) return;

  const res = await api("/api/orders/pay", "POST", {
    order_id: orderId,
    loyalty_code: loyaltyCode || null,
    promo_code: promoCode || null
  });

  if (!res || !res.success) {
    alert(res?.error || "Finalize failed");
    return;
  }

  const finalAmount = res.final_amount;

  // 🔥 Bill number same as KOT
  const billNumber = kotNumber;

  if (localStorage.getItem("autoPrint") === "true") {
    await printBill(billNumber, kotNumber, finalAmount, "");
  }

  alert(`Bill ${billNumber} | ₹${finalAmount} Finalized`);
    await loadTodaySales();
    await loadPaymentQueue();
  }

// =====================
// SHIFT CONTROL
// =====================
async function loadShiftStatus() {

  const res = await api("/api/shift/status");
  shiftOpen = res?.is_open || false;
  updateShiftButton();
}

function updateShiftButton() {

  const btn = document.getElementById("shiftBtn");
  if (!btn) return;

  if (shiftOpen) {
    btn.innerText = "Shift Close";
    btn.style.background = "#b30000";
    btn.style.color = "white";
  } else {
    btn.innerText = "Shift Open";
    btn.style.background = "#00aa44";
    btn.style.color = "white";
  }

  btn.onclick = toggleShift;
}

async function toggleShift() {

  if (shiftOpen) {

    if (!confirm("Close shift? This will block KOT generation.")) return;

    const res = await api("/api/shift/close", "POST");
    if (!res?.success) {
      alert("Failed to close shift");
      return;
    }

    shiftOpen = false;
    alert("Shift Closed");

  } else {

    const res = await api("/api/shift/open", "POST");
    if (!res?.success) {
      alert("Failed to open shift");
      return;
    }

    shiftOpen = true;
    alert("Shift Opened");
  }

  updateShiftButton();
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

// =====================
// LIVE SALES UPDATER
// =====================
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

// =====================
// RECENT BILLS TOGGLE
// =====================
async function toggleRecentBills() {

  const container = document.getElementById("recentBillsContainer");
  const icon = document.getElementById("recentToggleIcon");

  if (!container || !icon) return;

  if (!recentBillsVisible) {

    const today = new Date().toLocaleDateString("en-CA", {
      timeZone: "Asia/Kolkata"
    });

    const res = await api(`/api/reports?from=${today}&to=${today}`);
    if (!res || !res.orders) return;

    container.innerHTML = "";

    res.orders.forEach(order => {

      const billTime = new Date(
        order.paid_at.replace(" ", "T")
      ).toLocaleString("en-IN", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: true
      });

      container.innerHTML += `
        <div class="bill-card">
          <h3>${order.bill_number}</h3>
          <div><strong>KOT #${order.kot_number}</strong></div>
          <div>Total: ₹${order.total_amount}</div>
          <div style="color:#00ff88;">${order.payment_type}</div>
          <div style="font-size:12px;color:#aaa;margin-top:6px;">
            ${billTime}
          </div>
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
