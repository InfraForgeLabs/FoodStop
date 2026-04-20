console.log("🔥 BILLING JS FILE LOADED");

window.licenseExpired = false;
window.licenseLocked = false;

// =====================
// 🔥 LOAD CURRENT USER
// =====================
const storedUser = localStorage.getItem("currentUser");

if (storedUser) {
  window.currentUser = JSON.parse(storedUser);
} else {
  alert("Session expired. Please login.");
  window.location.href = "/admin-login.html";
}


let cart = [];
let lastSalesValue = 0;
let seenPaymentOrders = new Set();
let recentBillsVisible = false;
let shiftOpen = false;
let creatingOrder = false;
let availablePromos = [];
let paymentOrders = [];
let searching = false;

let orderMode = "QUICK";   // QUICK or TABLE
let selectedTable = null;

let editingOrderId = null;

let showMyOrdersOnly = false;
let manageMode = false;

async function loadLocationData() {
  const res = await api("/api/location/get");

  if (res?.success) {

    // =====================
    // ✅ BASIC DATA
    // =====================
    localStorage.setItem("brand_name", res.brand_name);
    localStorage.setItem("location_code", res.location_code);

    // =====================
    // 🔥 GST CONFIG (CRITICAL)
    // =====================
    localStorage.setItem("gst_enabled", res.gst_enabled ? "1" : "0");
    localStorage.setItem("gst_rate", res.gst_rate || "5");
    localStorage.setItem("gst_type", res.gst_type || "inclusive");

    console.log("✅ Brand + GST loaded:", {
      brand: res.brand_name,
      gst_enabled: res.gst_enabled,
      gst_rate: res.gst_rate,
      gst_type: res.gst_type
    });

  } else {
    console.log("❌ Failed to load location");
  }
}

// =====================
// 🔥 LICENSE CHECK SYSTEM
// =====================
async function checkLicenseStatus() {

  try {

    const isDemo = localStorage.getItem("is_demo") === "1";

    // =====================
    // 🔥 DEMO MODE LOGIC
    // =====================
    if (isDemo) {

      let start = localStorage.getItem("demo_start");

      // first time set
      if (!start) {
        start = Date.now();
        localStorage.setItem("demo_start", start);
      }

      start = Number(start);
      const now = Date.now();

      let daysPassed = Math.floor(
        (now - start) / (1000 * 60 * 60 * 24)
      );

      let daysLeft = 7 - daysPassed;

      if (daysLeft < 0) daysLeft = 0;

      console.log("Demo Days Left:", daysLeft);

      // =====================
      // 🔴 DEMO EXPIRED (FULL BLOCK)
      // =====================
      if (daysLeft === 0 && !window.licenseLocked) {

        const message = "❌ Demo expired. Please activate license to continue.";

        window.licenseExpired = true;

        if (!window.licenseLocked) {
          applyLicenseRestrictions();   // 🔥 FULL BLOCK
          window.licenseLocked = true;
        }

        showLicenseBanner(message, "#ff4444");

        // popup once per day
        const todayKey = new Date().toDateString();
        const lastShown = localStorage.getItem("demoPopup");

        if (lastShown !== todayKey) {
          alert(message);
          localStorage.setItem("demoPopup", todayKey);
        }

        return; // ⛔ stop here
      }

      // =====================
      // 🟠 DEMO RUNNING
      // =====================
      let message = `🚀 Demo Mode • ${daysLeft} day(s) left`;
      let color = "#ffaa00";

      if (daysLeft <= 2) {
        message = `⚠ Demo ending in ${daysLeft} day(s)! Activate license soon.`;
        color = "#ff8800";
      }

      window.licenseExpired = false;
      window.systemLocked = false;

      showLicenseBanner(message, color);

      return; // ⛔ skip license API
    }

    // =====================
    // 🔥 NORMAL LICENSE FLOW
    // =====================

    const res = await api("/api/license/validate");

    if (!res) return;

    // skip lifetime
    if (res.plan === "lifetime") return;

    const expiryDate = new Date(res.expiry);
    const today = new Date();

    expiryDate.setHours(0,0,0,0);
    today.setHours(0,0,0,0);

    let daysLeft = Math.ceil(
      (expiryDate - today) / (1000 * 60 * 60 * 24)
    );

    console.log("License Days Left:", daysLeft);

    if (daysLeft < 0) daysLeft = 0;

    let message = "";
    let color = "#ffaa00";

    // =====================
    // 🔴 EXPIRED
    // =====================
    if (daysLeft === 0) {

      message = "❌ Your license has expired. Limited access. Please renew immediately.";
      color = "#ff4444";

      window.licenseExpired = true;

      if (!window.licenseLocked) {
        applyLicenseRestrictions();   // 🔥 SAME BLOCK SYSTEM
        window.licenseLocked = true;
      }
    }

    // =====================
    // 🟠 URGENT
    // =====================
    else if (daysLeft <= 7) {

      message = `🚨 Your license expires in ${daysLeft} day(s)! Renew now to avoid interruption.`;
      color = "#ff8800";

    }

    // =====================
    // 🟡 WARNING
    // =====================
    else if (daysLeft <= 15) {

      message = `⚠ Your license will expire in ${daysLeft} days. Please plan renewal.`;
      color = "#ffaa00";

    }

    else {
      return;
    }

    // =====================
    // 🔥 SHOW BANNER
    // =====================
    showLicenseBanner(message, color);

    // =====================
    // 🔥 POPUP ONCE PER DAY
    // =====================
    const todayKey = new Date().toDateString();
    const lastShown = localStorage.getItem("licensePopup");

    if (lastShown !== todayKey) {
      alert(message);
      localStorage.setItem("licensePopup", todayKey);
    }

  } catch (e) {
    console.log("License check failed");
  }
}

document.addEventListener("DOMContentLoaded", async () => {

  // =====================
  // 🔥 SHOW LOGGED USER
  // =====================
  const storedUser = localStorage.getItem("currentUser");
  const user = storedUser ? JSON.parse(storedUser) : null;

  if (user) {
    const userBox = document.createElement("div");

    userBox.style.position = "fixed";
    userBox.style.top = "10px";
    userBox.style.right = "10px";
    userBox.style.background = "#111";
    userBox.style.color = "#fff";
    userBox.style.padding = "8px 12px";
    userBox.style.borderRadius = "8px";
    userBox.style.border = "1px solid #333";
    userBox.style.fontSize = "13px";
    userBox.style.zIndex = "9999";

    userBox.innerHTML = `
      👤 ${user.name}<br>
      <span style="color:#00ffaa;">${user.role.toUpperCase()}</span>
    `;

    document.body.appendChild(userBox);
  }

  // =====================
  // 🔥 INITIAL LOAD
  // =====================
  await loadLocationData();
  await checkLicenseStatus();
  await loadShiftStatus();
  await loadMenu();
  await loadPromos();
  await loadTodaySales();
  await loadPaymentQueue();

  // =====================
  // 🔥 MY ORDERS TOGGLE
  // =====================
  const myOrdersToggle = document.getElementById("myOrdersToggle");

  if (myOrdersToggle) {

    // default ON for waiter
    if (user?.role === "waiter") {
      showMyOrdersOnly = true;
      myOrdersToggle.checked = true;
    }

    myOrdersToggle.addEventListener("change", () => {
      showMyOrdersOnly = myOrdersToggle.checked;
      loadPaymentQueue();
    });
  }

  // =====================
  // 🔥 MANAGE BILLS BUTTON
  // =====================
  const manageBtn = document.getElementById("btnManageBills");

  if (manageBtn) {

    // hide for waiter
    if (user?.role === "waiter") {
      manageBtn.style.display = "none";
    }

    manageBtn.addEventListener("click", () => {

      manageMode = !manageMode;

      // disable my orders filter
      showMyOrdersOnly = false;

      if (myOrdersToggle) {
        myOrdersToggle.checked = false;
      }

      if (manageMode) {
        alert("🛠 Manage Mode ON\nYou can edit ALL orders");
        manageBtn.innerText = "Exit Manage Mode";
        manageBtn.style.background = "#ff4444";
      } else {
        alert("✅ Back to normal mode");
        manageBtn.innerText = "Manage Bills";
        manageBtn.style.background = "#ffaa00";
      }

      loadPaymentQueue();
    });
  }

  // =====================
  // 🔥 SALES INIT
  // =====================
  lastSalesValue = parseInt(
    document.getElementById("todaySales")?.innerText
  ) || 0;

  // =====================
  // 🔥 BUTTON EVENTS
  // =====================
  document.getElementById("btnGenerateKOT")
    ?.addEventListener("click", generateKOT);

  const takeOrderBtn = document.getElementById("takeOrderBtn");

  if (takeOrderBtn) {
    takeOrderBtn.addEventListener("click", startOrder);
  }

  // =====================
  // 🔥 AUTO PRINT TOGGLE
  // =====================
  const autoPrintToggle = document.getElementById("autoPrintToggle");

  if (autoPrintToggle) {
    autoPrintToggle.checked = localStorage.getItem("autoPrint") === "true";

    autoPrintToggle.addEventListener("change", () => {
      localStorage.setItem("autoPrint", autoPrintToggle.checked);
    });
  }

  // =====================
  // 🔄 LIVE SALES UPDATE
  // =====================
  setInterval(liveSalesUpdater, 5000);

  // =====================
  // 🔄 AUTO REFRESH PAYMENT QUEUE
  // =====================
  setInterval(() => {

    if (searching) return;

    let interacting = false;

    document
      .querySelectorAll("#paymentQueue input, #paymentQueue select")
      .forEach(el => {
        if (el === document.activeElement) {
          interacting = true;
        }
      });

    if (!interacting) {
      loadPaymentQueue();
    }

  }, 3000);

});

function showLicenseBanner(message, color="#ffaa00") {

  let banner = document.getElementById("licenseBanner");

  if (!banner) {
    banner = document.createElement("div");
    banner.id = "licenseBanner";

    banner.style.position = "fixed";
    banner.style.top = "0";
    banner.style.left = "0";
    banner.style.width = "100%";
    banner.style.padding = "10px 15px";
    banner.style.fontWeight = "bold";
    banner.style.zIndex = "9999";

    banner.style.display = "flex";
    banner.style.justifyContent = "space-between";
    banner.style.alignItems = "center";
    banner.style.flexWrap = "wrap";
    banner.style.gap = "10px";

    banner.style.boxShadow = "0 2px 10px rgba(0,0,0,0.4)";
  }

  const isDemo = localStorage.getItem("is_demo") === "1";
  const locationCode = localStorage.getItem("location_code") || "unknown";

  banner.style.background = color;
  banner.style.color = "#000";

  banner.innerHTML = `
    <span style="flex:1; min-width:220px; line-height:1.4;">
      ${message}
      ${
        isDemo
          ? `<br><span style="font-size:12px;">Demo account • Upgrade to continue</span>`
          : ``
      }
    </span>

    <div style="display:flex; gap:10px;">

      <button id="renewBtn" style="
        background:#000;
        color:#fff;
        border:none;
        padding:6px 12px;
        border-radius:6px;
        cursor:pointer;
        font-weight:bold;
      ">
        ${isDemo ? "Activate License" : "Renew Now"}
      </button>

      <button id="contactBtn" style="
        background:#222;
        color:#fff;
        border:none;
        padding:6px 12px;
        border-radius:6px;
        cursor:pointer;
        font-weight:bold;
      ">
        Contact Sales
      </button>

    </div>
  `;

  // ensure banner is attached
  if (!document.body.contains(banner)) {
    document.body.appendChild(banner);
  }

  // =====================
  // 🔥 BUTTON ACTIONS
  // =====================

  const renewBtn = document.getElementById("renewBtn");
  const contactBtn = document.getElementById("contactBtn");

  if (renewBtn) {
    renewBtn.onclick = () => {
      window.open(
        `https://foodstop.infraforgelabs.in/?action=renew&loc=${locationCode}`,
        "_blank"
      );
    };
  }

  if (contactBtn) {
    contactBtn.onclick = () => {
      window.open(
        `https://foodstop.infraforgelabs.in/?action=contact&loc=${locationCode}`,
        "_blank"
      );
    };
  }
}

// =====================
// 🔥 APPLY LICENSE RESTRICTIONS
// =====================
function applyLicenseRestrictions() {

  const isDemo = localStorage.getItem("is_demo") === "1";

  const msg = isDemo
    ? "⚠ Demo expired. Please activate license."
    : "⚠ License expired. Please renew.";

  console.log("🚫 System locked → applying restrictions");

  // =====================
  // 🔒 GLOBAL LOCK FLAG
  // =====================
  window.systemLocked = true;

  // =====================
  // ❌ BLOCK TAKE ORDER BUTTON
  // =====================
  const takeOrderBtn = document.getElementById("takeOrderBtn");

  if (takeOrderBtn) {
    takeOrderBtn.disabled = true;
    takeOrderBtn.innerText = "Access Locked";
    takeOrderBtn.style.background = "#555";
    takeOrderBtn.style.cursor = "not-allowed";
  }

  // =====================
  // ❌ BLOCK START ORDER
  // =====================
  window.startOrder = function () {
    alert(msg);
  };

  // =====================
  // ❌ BLOCK KOT
  // =====================
  window.generateKOT = async function () {
    alert(msg);
  };

  // =====================
  // ❌ BLOCK ADD ITEMS
  // =====================
  window.addMoreItems = function () {
    alert(msg);
  };

  // =====================
  // ❌ BLOCK PAYMENT
  // =====================
  window.collectMoney = async function () {
    alert(msg);
  };

  // =====================
  // ❌ BLOCK FINALIZE ORDER
  // =====================
  window.finalizeOrder = async function () {
    alert(msg);
  };

  // =====================
  // ❌ BLOCK CART ACTIONS
  // =====================
  window.addToCart = function () {
    alert(msg);
  };

  window.increaseItem = function () {
    alert(msg);
  };

  window.decreaseItem = function () {
    alert(msg);
  };

  window.removeItem = function () {
    alert(msg);
  };

  // =====================
  // ❌ BLOCK SHIFT OPEN (ALLOW CLOSE)
  // =====================
  const originalToggleShift = window.toggleShift;

  window.toggleShift = async function () {

    // allow closing shift
    if (shiftOpen) {
      return originalToggleShift.apply(this, arguments);
    }

    alert(msg);
    return;
  };

}

function setOrderMode(mode){
  orderMode = mode;

  const tableSection = document.getElementById("tableSection");
  const quickBtn = document.getElementById("quickBtn");
  const tableBtn = document.getElementById("tableBtn");

  if (tableSection) {
    tableSection.style.display = mode === "TABLE" ? "block" : "none";
  }

  // 🔥 highlight active
  if (quickBtn && tableBtn) {
    quickBtn.style.background = mode === "QUICK" ? "#00aa44" : "#333";
    tableBtn.style.background = mode === "TABLE" ? "#00aa44" : "#333";
  }

  if (mode === "QUICK") {
    selectedTable = null;
  }
}

function startOrder(){

  cart = [];
  renderCart();

  // ✅ NEW: reset mode + table
  orderMode = "QUICK";
  selectedTable = null;

  const modal = document.getElementById("cartModal");
  if (modal) modal.style.display = "flex";

  // ✅ NEW: default UI state
  if(typeof setOrderMode === "function"){
    setOrderMode("QUICK");
  }

  document.getElementById("modalMenuGrid")?.scrollTo(0,0);

  // wait for categories to exist
  setTimeout(() => {
    const firstCategory = document.querySelector(".category-btn");
    if (firstCategory) firstCategory.click();
  }, 100);

}

// =====================
// LOAD MENU (MODAL ONLY + SECTIONED + GROUPED VARIANTS)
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

  // group by section
  const sections = {};

  activeItems.forEach(item => {

    const section = item.section || "Other";

    if (!sections[section]) sections[section] = [];

    sections[section].push(item);

  });

  let first = true;

  Object.keys(sections).forEach(section => {

    // =====================
    // CATEGORY BUTTON
    // =====================
    const btn = document.createElement("div");
    btn.className = "category-btn";
    btn.innerText = section;

    btn.onclick = () => {

      document.querySelectorAll("#modalCategoryBar .category-btn")
        .forEach(b => b.classList.remove("active"));

      btn.classList.add("active");

      renderSection(section);
    };

    if (modalCategoryBar) modalCategoryBar.appendChild(btn);

    if (first) {
      btn.classList.add("active");
      renderSection(section);
      first = false;
    }

  });

// =====================
// RENDER SECTION (FINAL FIXED)
// =====================
function renderSection(section) {

  modalGrid.innerHTML = "";

  const groups = {};
  const singleItems = [];

  // =====================
  // ✅ SPLIT ITEMS
  // =====================
  sections[section].forEach(item => {

    if(!item.group_name){
      singleItems.push(item);
      return;
    }

    const base = item.group_name.trim().toLowerCase();

    if(!groups[base]) groups[base] = [];

    groups[base].push(item);

  });

  // =====================
  // ✅ 1. SINGLE ITEMS FIRST
  // =====================
  singleItems.forEach(item => {

    const div = document.createElement("div");
    div.className = "menu-item";

    const isCombo = item.combo_items && item.combo_items.length;

    let comboHTML = "";

    if (isCombo) {
      comboHTML = `
        <div style="
          margin-top:8px;
          font-size:11px;
          color:#bbb;
          line-height:1.4;
          text-align:left;
          background:#1f1f1f;
          border:1px dashed #444;
          padding:6px;
          border-radius:8px;
        ">
          <b style="color:#00ffaa">Includes:</b><br>
          ${item.combo_items.map(c => `• ${c.item_name}`).join("<br>")}
        </div>
      `;
    }

    div.innerHTML = `
      <div class="menu-name">${item.item_name}</div>
      <div class="menu-price">₹${item.price}</div>
      ${comboHTML}
    `;

    div.onclick = () => addToCart(item);

    modalGrid.appendChild(div);

  });


  // =====================
  // ✅ 2. GROUPS BELOW
  // =====================
  Object.entries(groups).forEach(([base, items]) => {

    if(items.length < 2){
      // treat as single
      const item = items[0];

      const div = document.createElement("div");
      div.className = "menu-item";

      div.innerHTML = `
        <div class="menu-name">${item.item_name}</div>
        <div class="menu-price">₹${item.price}</div>
      `;

      div.onclick = () => addToCart(item);

      modalGrid.appendChild(div);
      return;
    }

    // ✅ GROUP TITLE
    const title = document.createElement("div");
    title.className = "menu-group-title";
    title.innerText = items[0].group_name.trim();

    modalGrid.appendChild(title);

    // SORT
    items.sort((a,b)=>{

      const aRumali = a.item_name.includes("Rumali");
      const bRumali = b.item_name.includes("Rumali");

      if(aRumali && !bRumali) return -1;
      if(!aRumali && bRumali) return 1;

      return a.item_name.localeCompare(b.item_name);
    });

    // RENDER VARIANTS
    items.forEach(item => {

      let displayName = item.item_name;

      const match = item.item_name.match(/\((.*?)\)/);
      if(match){
        displayName = match[1].trim();
      }

      const div = document.createElement("div");
      div.className = "menu-item";

      const isCombo = item.combo_items && item.combo_items.length;

      let comboHTML = "";

      if (isCombo) {
        comboHTML = `
          <div style="
            margin-top:8px;
            font-size:11px;
            color:#bbb;
            line-height:1.4;
            text-align:left;
            background:#1f1f1f;
            border:1px dashed #444;
            padding:6px;
            border-radius:8px;
          ">
            <b style="color:#00ffaa">Includes:</b><br>
            ${item.combo_items.map(c => `• ${c.item_name}`).join("<br>")}
          </div>
        `;
      }

      div.innerHTML = `
        <div class="menu-name">
          ${displayName}
          ${displayName.includes("Rumali") ? "★" : ""}
        </div>
        <div class="menu-price">₹${item.price}</div>
        ${comboHTML}
      `;

      div.onclick = () => addToCart(item);

      modalGrid.appendChild(div);

    });

  });

}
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
// LOAD PROMOS
// =====================
async function loadPromos() {

  const locationId = localStorage.getItem("location_id");

  const res = await api(`/api/admin/promotions/active?location_id=${locationId}`);

  console.log("PROMOS:", res);

  if (!res || !res.promotions) return;

  availablePromos = res.promotions;
}

function addToCart(item) {

  const isCombo = item.combo_items && item.combo_items.length;

  // =====================
  // 🔥 COMBO (NEW STRUCTURE)
  // =====================
  if (isCombo) {

    const existing = cart.find(i => i.combo_id === item.id);

    if (existing) {
      existing.quantity++;
    } else {

      cart.push({
        combo_id: item.id,
        item_name: item.item_name,
        price: Number(item.price || 0),
        quantity: 1,
        section: item.section,
        isExisting: false,

        // 🔥 IMPORTANT: send sub items
        items: item.combo_items.map(c => ({
          id: c.id,
          name: c.item_name,
          section: c.section || item.section
        }))
      });
    }

    renderCart();
    return;
  }

  // =====================
  // NORMAL ITEM
  // =====================
  const existing = cart.find(i => i.id === item.id && !i.combo_id);

  if (existing) {
    existing.quantity++;
  } else {
    cart.push({
      id: item.id,
      item_name: item.item_name,
      price: Number(item.price || 0),
      quantity: 1,
      section: item.section,
      isExisting: false
    });
  }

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

  let subtotal = 0;

  // =====================
  // 🔥 GST FLAG (UI ONLY)
  // =====================
  const gstEnabled = localStorage.getItem("gst_enabled") === "1";

  // =====================
  // 🔥 EMPTY CART
  // =====================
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

  // =====================
  // 🔥 RENDER ITEMS
  // =====================
  cart.forEach((item, index) => {

    const itemTotal = item.price * item.quantity;
    subtotal += itemTotal;

    const div = document.createElement("div");
    div.classList.add("cart-row");

    div.innerHTML = `
      <div>
       ${item.item_name} x ${item.quantity}

       ${
         item.combo_id && item.items
          ? `<div style="font-size:12px;color:#aaa;margin-top:4px;">
              ${item.items.map(i => `↳ ${i.name}`).join("<br>")}
             </div>`
          : ""
      }
        <br>₹${itemTotal}
      </div>
      <div class="cart-actions">
        ${
          item.isExisting
            ? `<span style="color:#888;font-size:12px;padding:6px;">Locked</span>`
            : `
             <button onclick="decreaseItem(${index})">-</button>
             <button onclick="increaseItem(${index})">+</button>
             <button onclick="removeItem(${index})">🗑</button>
      `
         }
      </div>
    `;

    cartList.appendChild(div);
  });

  // =====================
  // 🔥 GST NOTE (CONDITIONAL)
  // =====================
  let gstNote = "";

  if (gstEnabled) {
    gstNote = `
      <div style="font-size:12px;color:#00c853;">
        + GST will be added at billing
      </div>
    `;
  }

  // =====================
  // 🔥 UI UPDATE
  // =====================
  if (totalBox) {

    totalBox.innerHTML = `
      <div>Subtotal: ₹${subtotal.toFixed(2)}</div>

      ${gstNote}

      <div style="font-size:18px;font-weight:bold;margin-top:5px;">
        Estimated Total: ₹${subtotal.toFixed(2)}
      </div>
    `;
  }
}

// =====================
// PREVIEW DISCOUNT (UPDATED)
// =====================
async function previewDiscount(orderId) {

  const loyaltyCode =
    document.getElementById(`loyalty-${orderId}`)?.value.trim() || null;

  const promoCode =
    document.getElementById(`promo-${orderId}`)?.value.trim() || null;

  const previewBox = document.getElementById(`preview-${orderId}`);
  const totalSpan = document.getElementById(`total-${orderId}`);
  const original = Number(totalSpan?.dataset?.original || 0);

  const card = totalSpan?.closest(".kot-card");

  let orderObj = paymentOrders.find(o => o.id === orderId);

  // =====================
  // RESET STATE
  // =====================
  if (!loyaltyCode && !promoCode) {

    if (previewBox) previewBox.innerHTML = "";

    if (totalSpan) totalSpan.innerText = original;

    if (orderObj) {
      orderObj.loyalty_error = null;

      // 🔥 CLEAR STORED VALUES
      orderObj.loyalty_code = null;
      orderObj.promo_code = null;
    }

    if (card) {
      card.removeAttribute("data-loyalty-error");
      const oldError = card.querySelector(".loyalty-error-box");
      if (oldError) oldError.remove();
    }

    return;
  }

  // =====================
  // API CALL
  // =====================
  const res = await api("/api/orders/preview-discount", "POST", {
    order_id: orderId,
    loyalty_code: loyaltyCode,
    promo_code: promoCode
  });

  // =====================
  // ❌ ERROR CASE
  // =====================
  if (!res || !res.success) {

    const errorMsg = res?.error || "Invalid loyalty code";

    if (orderObj) {
      orderObj.loyalty_error = errorMsg;

      // ❌ DO NOT SAVE INVALID CODES
      orderObj.loyalty_code = null;
      orderObj.promo_code = null;
    }

    if (previewBox)
      previewBox.innerHTML = `
        <div style="
          background:#2b0000;
          border:1px solid #ff4444;
          color:#ff4444;
          padding:8px;
          border-radius:8px;
          text-align:center;
          font-weight:bold;
          font-size:13px;
        ">
          ❌ ${errorMsg}
        </div>
      `;

    if (totalSpan) {
      totalSpan.innerText = original;
    }

    if (card) {

      card.setAttribute("data-loyalty-error", errorMsg);

      let errorBox = card.querySelector(".loyalty-error-box");

      if (!errorBox) {
        errorBox = document.createElement("div");
        errorBox.className = "loyalty-error-box";
        errorBox.style.marginTop = "6px";
        errorBox.style.padding = "6px";
        errorBox.style.background = "#2b0000";
        errorBox.style.border = "1px solid #ff4444";
        errorBox.style.borderRadius = "6px";
        errorBox.style.color = "#ff4444";
        errorBox.style.fontSize = "12px";
        errorBox.style.textAlign = "center";
        errorBox.style.fontWeight = "bold";

        totalSpan.parentElement.appendChild(errorBox);
      }

      errorBox.innerText = `❌ ${errorMsg}`;
    }

    return;
  }

  // =====================
  // ✅ SUCCESS CASE
  // =====================

  if (orderObj) {
    orderObj.loyalty_error = null;

    // ✅ SAVE VALID VALUES (CRITICAL FIX)
    orderObj.loyalty_code = loyaltyCode;
    orderObj.promo_code = promoCode;
  }

  if (card) {
    card.removeAttribute("data-loyalty-error");

    const oldError = card.querySelector(".loyalty-error-box");
    if (oldError) oldError.remove();
  }

  const html = `
    <div style="color:#ccc;">
      Original: ₹${res.original_amount}
    </div>

    ${res.points_discount > 0 ? `
      <div style="color:#00ffaa;">
        Points: -₹${res.points_discount}
      </div>` : ""}

    ${res.loyalty_discount > 0 ? `
      <div style="color:#ffaa00;">
        Loyalty: -₹${res.loyalty_discount}
      </div>` : ""}

    ${res.promo_discount > 0 ? `
      <div style="color:#ffaa00;">
        Promo: -₹${res.promo_discount}
      </div>` : ""}

    <div style="font-weight:bold;margin-top:6px;color:#00ff88;">
      Final: ₹${res.final_amount}
    </div>
  `;

  if (previewBox) previewBox.innerHTML = html;

  if (totalSpan) {
    totalSpan.innerText = res.final_amount;
  }
}

// =====================
// GENERATE KOT (FINAL - NEW ITEMS ONLY + COMBO SAFE)
// =====================
// =====================
// GENERATE KOT (FINAL FIXED - ADMIN SAFE)
// =====================
async function generateKOT() {

  if (creatingOrder) {
    console.log("Order already being created...");
    return;
  }

  if (!shiftOpen) {
    alert("Shift is closed. Open shift first.");
    return;
  }

  if (cart.length === 0) {
    alert("Cart is empty");
    return;
  }

  creatingOrder = true;

  try {

    let res;

    // =====================
    // 🔥 ADD ITEMS FLOW
    // =====================
    if (editingOrderId) {

      const newItems = cart
        .filter(i => !i.isExisting)
        .map(item => {

          // ✅ COMBO
          if (item.combo_id) {
            return {
              combo_id: item.combo_id,
              item_name: item.item_name,
              price: Number(item.price || 0),
              quantity: Number(item.quantity || 1),
              section: item.section,
              items: item.items || []
            };
          }

          // ✅ NORMAL ITEM
          return {
            id: item.id,
            item_name: item.item_name,
            price: Number(item.price || 0),
            quantity: Number(item.quantity || 1),
            section: item.section
          };
        });

      if (newItems.length === 0) {
        alert("No new items added");
        creatingOrder = false;
        return;
      }

      res = await api("/api/orders/add-items", "POST", {
        order_id: editingOrderId,
        items: newItems
      });

      if (!res || !res.success) {
        alert(res?.error || "Failed to add items");
        console.log("ADD ITEMS ERROR:", res);
        creatingOrder = false;
        return;
      }

      if (localStorage.getItem("autoPrint") === "true") {
        await printKOT(res.kot_number, newItems, true);
      }

      editingOrderId = null;

    } else {

      // =====================
      // ✅ TABLE VALIDATION
      // =====================
      if (orderMode === "TABLE" && !selectedTable) {
        alert("Please enter table or TAKEAWAY");
        creatingOrder = false;
        return;
      }

      // =====================
      // 🆕 NEW ORDER FLOW (FIXED)
      // =====================
      res = await api("/api/orders/create", "POST", {
        items: cart,
        order_mode: orderMode,
        table_no: orderMode === "TABLE" ? selectedTable : null
      });

      if (!res || !res.success) {
        alert(res?.error || "Failed to generate KOT");
        console.log("KOT ERROR RESPONSE:", res);
        creatingOrder = false;
        return;
      }

      if (localStorage.getItem("autoPrint") === "true") {
        await printKOT(res.kot_number, cart);
      }
    }

    // =====================
    // ✅ SUCCESS FLOW
    // =====================
    cart = [];
    renderCart();
    closeCart();

    await loadPaymentQueue();

  } catch (err) {

    console.error("KOT GENERATION ERROR:", err);
    alert("Failed to generate order");

  } finally {

    creatingOrder = false;
  }
}


// =====================
// LOAD PAYMENT QUEUE
// =====================
async function loadPaymentQueue() {

  const res = await api("/api/orders/for-payment");
  if (!res || !res.orders) return;

  let newOrders = res.orders.sort((a,b) => b.id - a.id);

  // =====================
  // 🔥 CURRENT USER
  // =====================
  const user = window.currentUser;

  // =====================
  // 🔥 FILTER: MY ORDERS TOGGLE (FIXED)
  // =====================
  if (showMyOrdersOnly && user && user.role !== "admin") {

    newOrders = newOrders.filter(order => {

      // ✅ Always allow QR (optional)
      if (order.customer_mobile) return true;

      // 🔥 FIX: safe comparison (number/string mismatch fix)
      const orderUserId = Number(order.user_id);
      const currentUserId = Number(user.id);

      return orderUserId === currentUserId;
    });

  }

  // =====================
  // 🔥 MERGE OLD STATE
  // =====================
  newOrders.forEach(o => {
    const existing = paymentOrders.find(p => p.id === o.id);

    if (existing) {
      o.loyalty_error = existing.loyalty_error || null;
      o.loyalty_code = existing.loyalty_code || null;
      o.promo_code = existing.promo_code || null;
      o.discount_locked = existing.discount_locked || false;
      o.payment_type = existing.payment_type || null;

      o.loyalty_discount = existing.loyalty_discount || 0;
      o.promo_discount = existing.promo_discount || 0;
      o.final_amount = existing.final_amount ?? o.final_amount;
      o.total_amount = existing.total_amount ?? o.total_amount;
    }
  });

  paymentOrders = newOrders;

  const container = document.getElementById("paymentQueue");
  if (!container) return;

  container.innerHTML = "";

  // =====================
  // ✅ RENDER
  // =====================
  newOrders.forEach(order => {

    const card = document.createElement("div");
    card.classList.add("kot-card");
    card.dataset.kot = formatKOT(order.kot_number);

    // =====================
    // 🔥 HIGHLIGHT OWN ORDER (FIXED)
    // =====================
    if (user && Number(order.user_id) === Number(user.id)) {
      card.style.border = "2px solid #00ffaa";
    }

    // STATUS
    if (order.status === "wasted") {
      card.classList.add("kot-wasted");
    }
    else if (order.all_items_ready) {
      card.classList.add("kot-ready");
    }
    else if (order.money_collected == 0) {
      card.classList.add("kot-payment");
    }
    else {
      card.classList.add("kot-waiting");
    }

    // NEW ANIMATION
    if (!seenPaymentOrders.has(order.id)) {
      card.classList.add("payment-new");
      seenPaymentOrders.add(order.id);
      setTimeout(() => card.classList.remove("payment-new"), 6000);
    }

    const orderObj = paymentOrders.find(o => o.id === order.id) || {};

    const error = orderObj.loyalty_error;
    const loyaltyValue = orderObj.loyalty_code || "";
    const promoValue = orderObj.promo_code || "";
    const locked = orderObj.discount_locked || false;

    const hasDiscount =
      (orderObj.loyalty_discount > 0) ||
      (orderObj.promo_discount > 0) ||
      (order.points_discount > 0);

    // =====================
    // 🔥 USER LABEL (FIXED)
    // =====================
    let userLabel;

    if (order.customer_mobile) {
      userLabel = "📱 QR Order";
    } 
    else if (user && Number(order.user_id) === Number(user.id)) {
      userLabel = "👤 You";
    } 
    else {
      userLabel = `👤 ${order.user_name || "Admin"}`;
    }

    // KOT STATUS
    let kotStatusHTML = "";
    if (order.kot_status) {
      kotStatusHTML = Object.entries(order.kot_status).map(([kot, s]) => {
        const done = s.ready === s.total;
        return `
          <div style="font-size:11px;color:${done ? '#00ff88' : '#ffaa00'};">
            KOT #${kot} → ${done ? "✅ Ready" : `⏳ ${s.ready}/${s.total}`}
          </div>
        `;
      }).join("");
    }

    const headerTitle = order.order_mode === "TABLE"
      ? (order.table_no === "TAKEAWAY"
          ? `🛍️ Takeaway`
          : `🪑 Table: ${order.table_no || "N/A"}`)
      : `⚡ Quick Order`;

    const displayTotal =
      orderObj?.final_amount != null
        ? orderObj.final_amount
        : (order.final_amount != null
            ? order.final_amount
            : order.total_amount);

    const gstBlock = order.gst_enabled
      ? `
        <div style="font-size:13px;color:#aaa;">
          Subtotal: ₹${Number(order.total_amount || 0).toFixed(2)}
        </div>

        <div style="font-size:13px;color:#ffaa00;">
          GST (${order.gst_rate}%): ₹${Number(order.gst_amount || 0).toFixed(2)}
        </div>

        <div style="font-size:16px;font-weight:bold;margin-top:4px;">
          Total: ₹
          <span id="total-${order.id}"
                data-original="${displayTotal}">
            ${Number(displayTotal).toFixed(2)}
          </span>
        </div>
      `
      : `
        <strong>
          Total: ₹
          <span id="total-${order.id}"
                data-original="${displayTotal}">
            ${Number(displayTotal).toFixed(2)}
          </span>
        </strong>
      `;

    card.innerHTML = `
      <h3>
        <div style="font-size:16px;font-weight:bold;">
          ${headerTitle}
        </div>

        <div style="font-size:14px;color:#ccc;">
          ${formatKOT(order.kot_number)}
        </div>

        <div style="font-size:12px;color:#aaa;">
          ${userLabel}
        </div>

        ${
          order.money_collected == 0
            ? `<div style="font-size:11px;color:#00ffaa;">🟢 RUNNING BILL</div>`
            : ""
        }

        <small style="color:${
          order.all_items_ready ? "#00ff88" :
          order.status === "wasted" ? "#ff4444" :
          "#ffaa00"
        };">
          ${order.all_items_ready ? "READY" : order.status.toUpperCase()}
        </small>
      </h3>

      ${kotStatusHTML}

      <div style="margin:10px 0;">
        ${gstBlock}

        ${
          hasDiscount
            ? `<div style="margin-top:6px;padding:6px;background:#002b1a;border:1px solid #00ff88;border-radius:6px;color:#00ff88;font-size:12px;text-align:center;font-weight:bold;">
                🎯 Discount Applied
              </div>`
            : ""
        }

        ${
          error
            ? `<div style="margin-top:6px;padding:6px;background:#2b0000;border:1px solid #ff4444;border-radius:6px;color:#ff4444;font-size:12px;text-align:center;font-weight:bold;">
                ❌ ${error}
              </div>`
            : ""
        }
      </div>

      <div style="display:flex;flex-direction:column;gap:6px;">

        ${
          order.money_collected == 0
            ? `
              <button onclick="addMoreItems(${order.id})">➕ Add Items</button>

              <input 
                id="loyalty-${order.id}" 
                value="${loyaltyValue}"
                placeholder="Loyalty Code"
                maxlength="10"
                onfocus="prefillPrefix(this)"
                oninput="formatRewardCode(this); previewDiscount(${order.id})"
              >

              <div id="preview-${order.id}" style="margin-top:6px;font-size:13px;"></div>

              <select id="promo-${order.id}" onchange="previewDiscount(${order.id})">
                <option value="">Promo</option>
                ${
                  availablePromos.map(p => `
                    <option value="${p.code}" ${promoValue === p.code ? "selected" : ""}>
                      ${p.title || p.code}
                    </option>
                  `).join("")
                }
              </select>

              <select id="paytype-${order.id}">
                <option value="Cash">Cash</option>
                <option value="UPI">UPI</option>
              </select>

              <button onclick="collectMoney(${order.id})">💰 Collect Payment</button>
            `
            : !order.all_items_ready
            ? `<div style="color:#ffaa00;text-align:center;">👨‍🍳 Waiting for all KOTs</div>`
            : `<button onclick="finalizeOrder(${order.id}, ${order.kot_number})">
                ✅ Finalize Order
              </button>`
        }
      </div>
    `;

    container.appendChild(card);

    setTimeout(() => {
      if (!locked && (loyaltyValue || promoValue)) {
        previewDiscount(order.id);
      }
    }, 50);
  });
}

function addMoreItems(orderId) {

  const order = paymentOrders.find(o => o.id === orderId);
  if (!order) return;

  // =====================
  // 🔥 CURRENT USER
  // =====================
  const user = window.currentUser || {
    id: 1,
    role: "admin"
  };

  // =====================
  // 🔥 ROLE PERMISSION CHECK
  // =====================
  const isQROrder = !!order.customer_mobile;

  if (
    user.role === "waiter" &&
    !isQROrder &&
    order.user_id !== user.id
  ) {
    alert("❌ Cannot edit others order");
    return;
  }

  // =====================
  // 🔒 PAYMENT LOCK
  // =====================
  if (order.money_collected == 1) {
    alert("❌ Cannot add items after payment");
    return;
  }

  editingOrderId = orderId;

  // =====================
  // 🔥 LOAD EXISTING ITEMS INTO CART
  // =====================
  cart = [];

  if (order.items && order.items.length > 0) {

    order.items.forEach(item => {

      // =====================
      // ✅ NORMAL ITEM
      // =====================
      if (!item.combo_items) {

        cart.push({
          id: item.id,
          item_name: item.item_name,
          price: Number(item.price || 0),
          quantity: item.quantity,
          section: item.section,
          isExisting: true
        });

      } 
      
      // =====================
      // ✅ COMBO ITEM
      // =====================
      else {

        cart.push({
          combo_id: item.id,
          item_name: item.item_name,
          price: Number(item.price || 0),
          quantity: item.quantity,
          section: item.section,
          isExisting: true,
          items: item.combo_items.map(c => ({
            id: c.id,
            name: c.item_name,
            section: c.section
          }))
        });

      }

    });

  }

  renderCart();

  // =====================
  // 🔥 RESET DISCOUNT
  // =====================
  const orderObj = paymentOrders.find(o => o.id === orderId);
  if (orderObj) {
    orderObj.discount_locked = false;
    orderObj.loyalty_code = null;
    orderObj.promo_code = null;
  }

  openCart();
}


function filterPaymentQueue(){

  const searchInput = document.getElementById("kotSearch");
  const search = searchInput?.value.trim();

  searching = search.length > 0;

  const cards = document.querySelectorAll("#paymentQueue .kot-card");

  cards.forEach(card => {

    const kotNumber = card.dataset.kot || "";

    if (!search || kotNumber.includes(search)) {
      card.style.display = "";
    } else {
      card.style.display = "none";
    }

  });

}
  
// =====================
// COLLECT MONEY (FINAL - NO CONFIRM)
// =====================
async function collectMoney(orderId) {

  if (!shiftOpen) {
    alert("Shift is closed. Cannot collect payment.");
    return;
  }

  let orderObj = paymentOrders.find(o => o.id === orderId);

  const paymentType =
    document.getElementById(`paytype-${orderId}`).value;

  const loyaltyCode = orderObj?.loyalty_code || null;
  const promoCode = orderObj?.promo_code || null;

  const previewBox = document.getElementById(`preview-${orderId}`);

  // 🔥 VALIDATION
  if (orderObj?.loyalty_error) {
    alert("⚠️ Invalid loyalty code");
    return;
  }

  if (previewBox && previewBox.innerText.includes("Add")) {
    alert("⚠️ Add reward item to apply loyalty");
    return;
  }

  // 🔥 API CALL (DIRECT)
  const res = await api("/api/orders/collect-money", "POST", {
    order_id: orderId,
    payment_type: paymentType,
    loyalty_code: loyaltyCode,
    promo_code: promoCode
  });

  if (!res?.success) {
    alert(`❌ ${res?.error || "Money collection failed"}`);
    return;
  }

  // =====================
  // ✅ SAVE FULL STATE
  // =====================
  if (orderObj) {
    orderObj.loyalty_code = loyaltyCode;
    orderObj.promo_code = promoCode;
    orderObj.payment_type = paymentType;
    orderObj.discount_locked = true;

    orderObj.loyalty_discount = res.loyalty_discount || 0;
    orderObj.promo_discount = res.promo_discount || 0;
    orderObj.total_amount = res.original_amount || orderObj.total_amount;
    orderObj.final_amount = res.final_amount;
  }

  // 🔒 LOCK UI
  const loyaltyInput = document.getElementById(`loyalty-${orderId}`);
  const promoSelect = document.getElementById(`promo-${orderId}`);
  const payTypeSelect = document.getElementById(`paytype-${orderId}`);

  if (loyaltyInput) loyaltyInput.disabled = true;
  if (promoSelect) promoSelect.disabled = true;
  if (payTypeSelect) payTypeSelect.disabled = true;

  // 🔥 CLEAN RESULT MESSAGE
  alert(
`Payment Done

Subtotal: ₹${orderObj?.total_amount || res.original_amount || 0}
Loyalty: -₹${res.loyalty_discount || 0}
Promo: -₹${res.promo_discount || 0}

Final Paid: ₹${res.final_amount}`
  );

  await loadPaymentQueue();
}

// =====================
// FINALIZE ORDER (FINAL - NO CONFIRM)
// =====================
async function finalizeOrder(orderId, kotNumber) {

  if (!shiftOpen) {
    alert("Shift is closed. Cannot finalize.");
    return;
  }

  const orderObj = paymentOrders.find(o => o.id === orderId);

  // 🔥 SAFETY
  if (!orderObj?.discount_locked && !orderObj?.payment_type) {
    alert("⚠️ Collect payment first");
    return;
  }

  const loyaltyCode = orderObj?.loyalty_code || null;
  const promoCode = orderObj?.promo_code || null;

  // 🔥 DIRECT API CALL
  const res = await api("/api/orders/pay", "POST", {
    order_id: orderId,
    loyalty_code: loyaltyCode,
    promo_code: promoCode
  });

  if (!res || !res.success) {
    alert(res?.error || "Finalize failed");
    return;
  }

  const finalAmount = res.final_amount;
  const billNumber = res.bill_number || kotNumber;

  if (localStorage.getItem("autoPrint") === "true") {
    await printBill(billNumber, kotNumber, finalAmount, "");
  }

  const subtotal = orderObj?.total_amount || finalAmount;
  const loyalty = orderObj?.loyalty_discount || 0;
  const promo = orderObj?.promo_discount || 0;

  // 🎁 REWARD CASE
  if (finalAmount === 0 && loyalty > 0) {
    alert(
`🎁 Reward Redeemed!

Bill ${billNumber}

Subtotal: ₹${subtotal}
Loyalty: -₹${loyalty}

Final Paid: ₹0`
    );
  } else {
    alert(
`Bill ${billNumber} Finalized

Subtotal: ₹${subtotal}
Loyalty: -₹${loyalty}
Promo: -₹${promo}

Final Paid: ₹${finalAmount}`
    );
  }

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

  const isDemo = localStorage.getItem("is_demo") === "1";

  // =====================
  // 🔒 BLOCK IF SYSTEM LOCKED
  // =====================
  if (!shiftOpen && (window.licenseExpired || window.systemLocked)) {

    const msg = isDemo
      ? "⚠ Demo expired. Please activate license to continue."
      : "⚠ License expired. Please renew to continue.";

    alert(msg);
    return;
  }

  // =====================
  // 🔴 CLOSE SHIFT
  // =====================
  if (shiftOpen) {

    if (!confirm(
`Close shift?

Unpaid orders will be handled as:

• Not prepared → Cancelled  
• Prepared → Wasted`
    )) return;

    const res = await api("/api/shift/close", "POST");

    if (!res?.success) {
      alert(res?.error || "Failed to close shift");
      return;
    }

    shiftOpen = false;

    // 🔥 CLEAR UI
    cart = [];
    renderCart();

    document.getElementById("paymentQueue").innerHTML = "";
    seenPaymentOrders.clear();

    const s = res.summary || {};

    alert(
`Shift Closed

Total KOT: ${s.total_kot || 0}
Total Sales: ₹${s.total_sales || 0}

Cash: ₹${s.cash_total || 0}
UPI: ₹${s.upi_total || 0}

Discounts: ₹${s.total_discounts || 0}`
    );

  }

  // =====================
  // 🟢 OPEN SHIFT
  // =====================
  else {

    const res = await api("/api/shift/open", "POST");

    if (!res?.success) {
      alert(res?.error || "Failed to open shift"); // 🔥 FIXED
      return;
    }

    shiftOpen = true;

    await loadMenu();
    await loadPaymentQueue();
    await loadTodaySales();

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

function formatRewardCode(input) {

  let prefix = getBrandPrefix();

  // remove invalid chars
  let value = input.value.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();

  // remove prefix if user typed again
  if (value.startsWith(prefix.replace("-", ""))) {
    value = value.substring(3);
  }

  // limit to 6 chars after prefix
  value = value.substring(0, 6);

  input.value = prefix + value;
}

function getBrandPrefix() {
  const brand = localStorage.getItem("brand_name");

  if (!brand) return ""; // ❌ DO NOT SHOW XXX

  let code = brand
    .replace(/[^a-zA-Z]/g, "")
    .substring(0, 3)
    .toUpperCase();

  if (code.length < 3) {
    code = (code + "XXX").substring(0, 3);
  }

  return code + "-";
}

function prefillPrefix(input) {

  const prefix = getBrandPrefix();

  if (!prefix) return; // wait until loaded

  if (!input.value) {
    input.value = prefix;
  }
}


//=====================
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
          <div><strong>${formatKOT(order.kot_number)}</strong></div>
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

function formatKOT(num) {
  let prefix = localStorage.getItem("location_code");

  // ✅ Take only first 3 letters before dash
  prefix = prefix.split("-")[0].substring(0, 3).toUpperCase();

  return `${prefix}-${String(num).padStart(4, "0")}`;
}
