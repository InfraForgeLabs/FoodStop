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
let customerMobile = "";
let lastSalesValue = 0;

let seenPaymentOrders = new Set();
let recentBillsVisible = false;
let shiftOpen = false;
let creatingOrder = false;
let availablePromos = [];
window.paymentOrders = [];
let searching = false;

let orderMode = "QUICK";   // QUICK or TABLE
let selectedTable = null;

let selectedDeliveryPartner = null;
let deliveryPartners = [];

let editingOrderId = null;
let paymentLock = new Set();
let editingBillId = null;

let showMyOrdersOnly = false;
let manageMode = false;
const loyaltyCheckedMap = new Set();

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

    const res = await api("/api/license/validate");
    if (!res) return;

    // =====================
    // 🔥 DEMO MODE (FROM BACKEND)
    // =====================
    if (res.is_demo) {

      const start = new Date(res.demo_start).getTime();
      const now = Date.now();

      let daysPassed = Math.floor(
        (now - start) / (1000 * 60 * 60 * 24)
      );

      let daysLeft = 7 - daysPassed;
      if (daysLeft < 0) daysLeft = 0;

      console.log("Demo Days Left:", daysLeft);

      // 🔴 EXPIRED
      if (daysLeft === 0) {

        const message = "❌ Demo expired. Please activate license.";

        window.licenseExpired = true;

        if (!window.licenseLocked) {
          applyLicenseRestrictions();
          window.licenseLocked = true;
        }

        showLicenseBanner(message, "#ff4444");

        const todayKey = new Date().toDateString();
        const lastShown = localStorage.getItem("demoPopup");

        if (lastShown !== todayKey) {
          alert(message);
          localStorage.setItem("demoPopup", todayKey);
        }

        return;
      }

      // 🟠 RUNNING
      let message = `🚀 Demo Mode • ${daysLeft} day(s) left`;
      let color = "#ffaa00";

      if (daysLeft <= 2) {
        message = `⚠ Demo ending in ${daysLeft} day(s)!`;
        color = "#ff8800";
      }

      window.licenseExpired = false;

      showLicenseBanner(message, color);
      return;
    }

    // =====================
    // 🔥 LICENSE MODE
    // =====================

    const expiryDate = new Date(res.expiry);
    const today = new Date();

    expiryDate.setHours(0,0,0,0);
    today.setHours(0,0,0,0);

    let daysLeft = Math.ceil(
      (expiryDate - today) / (1000 * 60 * 60 * 24)
    );

    if (daysLeft < 0) daysLeft = 0;

    console.log("License Days Left:", daysLeft);

    let message = "";
    let color = "#ffaa00";

    // 🔴 EXPIRED
    if (daysLeft === 0) {

      message = "❌ License expired. Please renew.";

      window.licenseExpired = true;

      if (!window.licenseLocked) {
        applyLicenseRestrictions();
        window.licenseLocked = true;
      }

      color = "#ff4444";
    }

    // 🟠 URGENT
    else if (daysLeft <= 7) {
      message = `🚨 License expires in ${daysLeft} day(s)!`;
      color = "#ff8800";
    }

    // 🟡 WARNING
    else if (daysLeft <= 15) {
      message = `⚠ License expires in ${daysLeft} days`;
      color = "#ffaa00";
    }

    else {
      return;
    }

    showLicenseBanner(message, color);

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
  // 🔥 LOAD USER
  // =====================
  const storedUser = localStorage.getItem("currentUser");
  const user = storedUser ? JSON.parse(storedUser) : null;


  // =====================
  // 🔥 INITIAL LOAD
  // =====================
  await loadLocationData();
  await loadTodayPin();
  await checkLicenseStatus();
  await loadShiftStatus();
  await loadMenu();
  await loadDeliveryPartners();
  await loadPromos();
  await loadTodaySales();
  await loadPaymentQueue();

  // =====================
  // 🔥 MY ORDERS TOGGLE
  // =====================
  const myOrdersToggle = document.getElementById("myOrdersToggle");

  if (myOrdersToggle) {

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
  // 🔥 MANAGE MODE BUTTON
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
      if (myOrdersToggle) myOrdersToggle.checked = false;

      if (manageMode) {
        manageBtn.innerText = "Exit";
        manageBtn.style.background = "#ff4444";
        document.querySelector(".card")?.classList.add("manage-mode");
      } else {
        manageBtn.innerText = "Manage";
        manageBtn.style.background = "#ffaa00";
        document.querySelector(".card")?.classList.remove("manage-mode");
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

  document.getElementById("takeOrderBtn")
    ?.addEventListener("click", startOrder);

  // =====================
  // 🔥 AUTO PRINT
  // =====================
  const autoPrintToggle = document.getElementById("autoPrintToggle");

  if (autoPrintToggle) {
    autoPrintToggle.checked = localStorage.getItem("autoPrint") === "true";

    autoPrintToggle.addEventListener("change", () => {
      localStorage.setItem("autoPrint", autoPrintToggle.checked);
    });
  }

  // =====================
  // 🔄 LIVE SALES
  // =====================
  setInterval(liveSalesUpdater, 5000);

  // =====================
  // 🔄 AUTO REFRESH QUEUE (🔥 FIXED)
  // =====================
  setInterval(() => {

    // ❌ STOP during editing
    if (editingOrderId || manageMode) return;

    // ❌ STOP during search
    if (searching) return;

    // ❌ STOP during payment / finalize / preview
    if (paymentLock.size > 0) return;
  
    // ❌ STOP if user typing/selecting
    const interacting = [...document.querySelectorAll("#paymentQueue input, #paymentQueue select")]
      .some(el => el === document.activeElement);

    if (interacting) return;

    // ✅ SAFE TO REFRESH
    loadPaymentQueue();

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
        `https://foodstop.infraforgelabs.in/?action=buy&loc=${locationCode}`,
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

function handleOrderTypeChange() {

  const orderType =
    document.getElementById("orderType")?.value;

  const tableInput =
    document.getElementById("tableInput");

  const partnerBox =
    document.getElementById("deliveryPartnerBox");

  if (!tableInput) return;

  // 🪑 DINE IN
  if (orderType === "DINE_IN") {
    tableInput.style.display = "block";

    if (partnerBox) {
      partnerBox.style.display = "none";
    }
  }

  // 🚚 DELIVERY
  else if (orderType === "DELIVERY") {
    tableInput.style.display = "none";
    tableInput.value = "";
    selectedTable = null;

    if (partnerBox) {
      partnerBox.style.display = "block";
    }
  }

  // 🥡 TAKEAWAY
  else {
    tableInput.style.display = "none";
    tableInput.value = "";
    selectedTable = null;

    if (partnerBox) {
      partnerBox.style.display = "none";
    }
  }

  // =====================
  // 🔄 REFRESH MENU PRICES
  // =====================
  const activeBtn =
    document.querySelector(
      "#modalCategoryBar .category-btn.active"
    );

  if (activeBtn) {
    activeBtn.click();
  }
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

  // 🔥 NEW: handle dropdown behavior
  if (mode === "TABLE") {
    setTimeout(handleOrderTypeChange, 0);
  }
}

function startOrder(){

  cart = [];
  customerMobile = "";
  renderCart();

  // reset state
  orderMode = "QUICK";
  selectedTable = null;

  const modal = document.getElementById("cartModal");
  if (modal) modal.style.display = "flex";

  // default mode
  if(typeof setOrderMode === "function"){
    setOrderMode("QUICK");
  }

  // 🔥 IMPORTANT: reset dropdown + input visibility
  const orderTypeEl = document.getElementById("orderType");
  if (orderTypeEl) {
    orderTypeEl.value = "DINE_IN";   // default
  }

  handleOrderTypeChange(); // 🔥 FORCE APPLY

  document.getElementById("modalMenuGrid")?.scrollTo(0,0);

  setTimeout(() => {
    const firstCategory = document.querySelector(".category-btn");
    if (firstCategory) firstCategory.click();
  }, 100);
}

// =====================
// LOAD MENU
// MODAL ONLY + SECTIONED + GROUPED VARIANTS
// + PER-ITEM ADD-ONS
// =====================
async function loadMenu() {

  const res = await api("/api/menu");

  if (!res || !res.items) return;

  // =====================
  // NORMALIZE MENU DATA
  // =====================
  res.items.forEach(item => {

    // Combo items
    if (!Array.isArray(item.combo_items)) {
      item.combo_items = [];
    }

    // Add-on items
    if (!Array.isArray(item.addon_items)) {
      item.addon_items = [];
    }

  });

  const modalGrid =
    document.getElementById("modalMenuGrid");

  const modalCategoryBar =
    document.getElementById("modalCategoryBar");

  if (!modalGrid) return;

  modalGrid.innerHTML = "";

  if (modalCategoryBar) {
    modalCategoryBar.innerHTML = "";
  }

  // =====================
  // ONLY ACTIVE ITEMS
  // =====================
  // Add-on items should NOT appear
  // as their own POS category.
  const activeItems =
    res.items.filter(item =>
      item.is_active == 1 &&
      item.section !== "Add-ons"
    );

  // =====================
  // GROUP BY SECTION
  // =====================
  const sections = {};

  activeItems.forEach(item => {

    const section =
      item.section || "Other";

    if (!sections[section]) {
      sections[section] = [];
    }

    sections[section].push(item);

  });

  let first = true;

  // =====================
  // CREATE CATEGORY BUTTONS
  // =====================
  Object.keys(sections).forEach(section => {

    const btn =
      document.createElement("div");

    btn.className =
      "category-btn";

    btn.innerText =
      section;

    btn.onclick = () => {

      document
        .querySelectorAll(
          "#modalCategoryBar .category-btn"
        )
        .forEach(b =>
          b.classList.remove("active")
        );

      btn.classList.add("active");

      renderSection(section);
    };

    if (modalCategoryBar) {
      modalCategoryBar.appendChild(btn);
    }

    // Open first category automatically
    if (first) {

      btn.classList.add("active");

      renderSection(section);

      first = false;
    }

  });


  // =====================
  // RENDER SECTION
  // =====================
  function renderSection(section) {

    modalGrid.innerHTML = "";

    const groups = {};
    const singleItems = [];

    // =====================
    // CURRENT DISPLAY MODE
    // =====================
    const orderType =
      document
        .getElementById("orderType")
        ?.value;

    // =====================
    // DISPLAY PRICE
    // =====================
    const getDisplayPrice = item => {

      return orderType === "DELIVERY"
        ? Number(
            item.online_price ??
            item.price ??
            0
          )
        : Number(
            item.price ??
            0
          );

    };


    // =====================
    // SPLIT ITEMS
    // =====================
    sections[section].forEach(item => {

      // No group
      if (!item.group_name) {

        singleItems.push(item);

        return;
      }

      const base =
        item.group_name
          .trim()
          .toLowerCase();

      if (!groups[base]) {
        groups[base] = [];
      }

      groups[base].push(item);

    });


    // =====================
    // RENDER SINGLE ITEMS
    // =====================
    singleItems.forEach(item => {

      const div =
        document.createElement("div");

      div.className =
        "menu-item";

      const displayPrice =
        getDisplayPrice(item);

      // =====================
      // COMBO
      // =====================
      const isCombo =
        Array.isArray(item.combo_items) &&
        item.combo_items.length > 0;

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

            <b style="color:#00ffaa">
              Includes:
            </b>

            <br>

            ${item.combo_items
              .map(c =>
                `• ${c.item_name}`
              )
              .join("<br>")}

          </div>
        `;
      }

      // =====================
      // ADD-ON INDICATOR
      // =====================
      const hasAddons =
        Array.isArray(item.addon_items) &&
        item.addon_items.length > 0;

      const addonHTML =
        hasAddons
          ? `
            <div style="
              margin-top:6px;
              font-size:11px;
              color:#00d9a5;
            ">
              + Add-ons available
            </div>
          `
          : "";

      // =====================
      // ITEM HTML
      // =====================
      div.innerHTML = `

        <div class="menu-name">
          ${item.item_name}
        </div>

        <div class="menu-price">
          ₹${displayPrice}
        </div>

        ${addonHTML}

        ${comboHTML}

      `;

      // =====================
      // CLICK
      // =====================
      div.onclick = () =>
        addToCart(item);

      modalGrid.appendChild(div);

    });


    // =====================
    // RENDER GROUPS
    // =====================
    Object.entries(groups)
      .forEach(([base, items]) => {

        // =====================
        // ONLY ONE ITEM
        // =====================
        if (items.length < 2) {

          const item =
            items[0];

          const div =
            document.createElement("div");

          div.className =
            "menu-item";

          const displayPrice =
            getDisplayPrice(item);

          const hasAddons =
            Array.isArray(item.addon_items) &&
            item.addon_items.length > 0;

          const addonHTML =
            hasAddons
              ? `
                <div style="
                  margin-top:6px;
                  font-size:11px;
                  color:#00d9a5;
                ">
                  + Add-ons available
                </div>
              `
              : "";

          div.innerHTML = `

            <div class="menu-name">
              ${item.item_name}
            </div>

            <div class="menu-price">
              ₹${displayPrice}
            </div>

            ${addonHTML}

          `;

          div.onclick = () =>
            addToCart(item);

          modalGrid.appendChild(div);

          return;
        }


        // =====================
        // GROUP TITLE
        // =====================
        const title =
          document.createElement("div");

        title.className =
          "menu-group-title";

        title.innerText =
          items[0]
            .group_name
            .trim();

        modalGrid.appendChild(title);


        // =====================
        // SORT VARIANTS
        // =====================
        items.sort((a, b) => {

          const aRumali =
            a.item_name.includes("Rumali");

          const bRumali =
            b.item_name.includes("Rumali");

          if (
            aRumali &&
            !bRumali
          ) {
            return -1;
          }

          if (
            !aRumali &&
            bRumali
          ) {
            return 1;
          }

          return a.item_name.localeCompare(
            b.item_name
          );

        });


        // =====================
        // RENDER VARIANTS
        // =====================
        items.forEach(item => {

          let displayName =
            item.item_name;

          // =====================
          // REMOVE (...) FOR
          // VARIANT DISPLAY
          // =====================
          const match =
            item.item_name.match(
              /\((.*?)\)/
            );

          if (match) {

            displayName =
              match[1].trim();

          }


          const div =
            document.createElement("div");

          div.className =
            "menu-item";


          const displayPrice =
            getDisplayPrice(item);


          // =====================
          // COMBO
          // =====================
          const isCombo =
            Array.isArray(item.combo_items) &&
            item.combo_items.length > 0;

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

                <b style="color:#00ffaa">
                  Includes:
                </b>

                <br>

                ${item.combo_items
                  .map(c =>
                    `• ${c.item_name}`
                  )
                  .join("<br>")}

              </div>
            `;

          }


          // =====================
          // ADD-ON INDICATOR
          // =====================
          const hasAddons =
            Array.isArray(item.addon_items) &&
            item.addon_items.length > 0;

          const addonHTML =
            hasAddons
              ? `
                <div style="
                  margin-top:6px;
                  font-size:11px;
                  color:#00d9a5;
                ">
                  + Add-ons available
                </div>
              `
              : "";


          // =====================
          // ITEM HTML
          // =====================
          div.innerHTML = `

            <div class="menu-name">

              ${displayName}

              ${
                displayName.includes("Rumali")
                  ? "★"
                  : ""
              }

            </div>

            <div class="menu-price">
              ₹${displayPrice}
            </div>

            ${addonHTML}

            ${comboHTML}

          `;


          // =====================
          // CLICK ITEM
          // =====================
          div.onclick = () =>
            addToCart(item);


          modalGrid.appendChild(div);

        });

      });

  }

}

// =====================
// MODAL CONTROL
// =====================
function openCart() {
  const modal = document.getElementById("cartModal");
  if (modal) modal.style.display = "flex";
}

function closeCart() {

  cart = [];
  customerMobile = "";

  renderCart();

  const modal =
    document.getElementById("cartModal");

  if (modal) {
    modal.style.display = "none";
  }
}

/* =========================================
   MOBILE CURRENT ORDER VIEW
   ========================================= */

function openMobileOrder() {

  // Desktop remains unchanged
  if (window.innerWidth > 700) {
    return;
  }

  const orderPanel =
    document.querySelector(".order-right");

  if (!orderPanel) return;

  orderPanel.classList.add(
    "mobile-order-expanded"
  );

}


function closeMobileOrder() {

  // Desktop remains unchanged
  if (window.innerWidth > 700) {
    return;
  }

  const orderPanel =
    document.querySelector(".order-right");

  if (!orderPanel) return;

  /*
    IMPORTANT:
    Do not clear the cart.
    Only close the expanded mobile view.
  */

  orderPanel.classList.remove(
    "mobile-order-expanded"
  );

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

// =====================
// ADD ITEM TO CART
// + PER-ITEM ADD-ONS
// =====================
function addToCart(item) {

  // =====================
  // DELIVERY PRICE
  // =====================
  const orderType =
    document.getElementById("orderType")?.value;

  const isDelivery =
    orderType === "DELIVERY";

  const sellingPrice = isDelivery
    ? Number(
        item.online_price ??
        item.price ??
        0
      )
    : Number(
        item.price ??
        0
      );


  // =====================
  // NORMALIZE ADD-ONS
  // =====================
  const addonItems =
    Array.isArray(item.addon_items)
      ? item.addon_items
      : [];


  // =====================
  // COMBO
  // =====================
  const isCombo =
    Array.isArray(item.combo_items) &&
    item.combo_items.length > 0;


  // =====================
  // ITEM HAS ADD-ONS
  // =====================
  if (addonItems.length > 0) {

    showAddonSelector(
      item,
      sellingPrice,
      addonItems,
      isCombo
    );

    return;
  }


  // =====================
  // NO ADD-ONS
  // ADD DIRECTLY
  // =====================
  addItemToCartDirect(
    item,
    sellingPrice,
    [],
    isCombo
  );
}

// =====================
// SHOW PER-ITEM ADD-ONS
// =====================
function showAddonSelector(
  item,
  sellingPrice,
  addonItems,
  isCombo
) {

  // Remove previous popup
  document
    .getElementById("addonSelectorModal")
    ?.remove();


  // =====================
  // OVERLAY
  // =====================
  const overlay =
    document.createElement("div");

  overlay.id =
    "addonSelectorModal";

  overlay.style.cssText = `
    position:fixed;
    inset:0;
    background:rgba(0,0,0,0.75);
    z-index:99999;
    display:flex;
    align-items:center;
    justify-content:center;
    padding:20px;
  `;


  // =====================
  // MODAL
  // =====================
  const box =
    document.createElement("div");

  box.style.cssText = `
    width:min(500px,95vw);
    max-height:85vh;
    overflow-y:auto;
    background:#151515;
    border:1px solid #333;
    border-radius:14px;
    padding:20px;
    box-shadow:0 10px 40px rgba(0,0,0,0.6);
  `;


  box.innerHTML = `

    <div style="
      font-size:20px;
      font-weight:bold;
      margin-bottom:5px;
    ">
      ${escapeHtml(item.item_name)}
    </div>

    <div style="
      color:#aaa;
      font-size:13px;
      margin-bottom:18px;
    ">
      Base Price:
      ₹${sellingPrice.toFixed(2)}
    </div>

    <div style="
      font-size:16px;
      font-weight:bold;
      margin-bottom:10px;
    ">
      Select Add-ons
    </div>

    <div id="addonSelectorList">
    </div>

    <div
      id="addonSelectorTotal"
      style="
        margin-top:18px;
        padding-top:12px;
        border-top:1px solid #333;
        font-size:18px;
        font-weight:bold;
      "
    >
      Total:
      ₹${sellingPrice.toFixed(2)}
    </div>

    <div style="
      display:flex;
      gap:10px;
      margin-top:18px;
    ">

      <button
        id="addonCancelBtn"
        style="
          flex:1;
          padding:12px;
          border:none;
          border-radius:8px;
          background:#333;
          color:#fff;
          cursor:pointer;
        "
      >
        Cancel
      </button>

      <button
        id="addonConfirmBtn"
        style="
          flex:1;
          padding:12px;
          border:none;
          border-radius:8px;
          background:#00b894;
          color:#fff;
          font-weight:bold;
          cursor:pointer;
        "
      >
        Add to Cart
      </button>

    </div>
  `;


  overlay.appendChild(box);

  document.body.appendChild(overlay);


  // =====================
  // ADD-ON LIST
  // =====================
  const list =
    document.getElementById(
      "addonSelectorList"
    );


  addonItems.forEach(addon => {

    const addonPrice =
      Number(addon.price || 0);


    const row =
      document.createElement("label");


    row.style.cssText = `
      display:flex;
      align-items:center;
      justify-content:space-between;
      gap:10px;
      padding:12px;
      margin-bottom:8px;
      background:#1e1e1e;
      border:1px solid #333;
      border-radius:8px;
      cursor:pointer;
    `;


    row.innerHTML = `

      <div style="
        display:flex;
        align-items:center;
        gap:10px;
      ">

        <input
          type="checkbox"
          class="selected-addon"
          value="${addon.id}"
          data-name="${escapeHtml(
            addon.item_name
          )}"
          data-price="${addonPrice}"
          style="
            width:18px;
            height:18px;
          "
        >

        <span>
          ${escapeHtml(
            addon.item_name
          )}
        </span>

      </div>

      <strong>
        +₹${addonPrice.toFixed(2)}
      </strong>

    `;


    list.appendChild(row);

  });


  // =====================
  // UPDATE TOTAL
  // =====================
  function updateAddonTotal() {

    let total =
      Number(sellingPrice || 0);


    document
      .querySelectorAll(
        "#addonSelectorList .selected-addon:checked"
      )
      .forEach(checkbox => {

        total +=
          Number(
            checkbox.dataset.price || 0
          );

      });


    const totalElement =
      document.getElementById(
        "addonSelectorTotal"
      );


    if (totalElement) {

      totalElement.textContent =
        `Total: ₹${total.toFixed(2)}`;

    }

  }


  document
    .querySelectorAll(
      "#addonSelectorList .selected-addon"
    )
    .forEach(checkbox => {

      checkbox.addEventListener(
        "change",
        updateAddonTotal
      );

    });


  // =====================
  // CANCEL
  // =====================
  document
    .getElementById(
      "addonCancelBtn"
    )
    .onclick = () => {

      overlay.remove();

    };


  // =====================
  // CONFIRM
  // =====================
  document
    .getElementById(
      "addonConfirmBtn"
    )
    .onclick = () => {

      const selectedAddons =
        Array.from(
          document.querySelectorAll(
            "#addonSelectorList .selected-addon:checked"
          )
        )
        .map(checkbox => ({

          id:
            Number(
              checkbox.value
            ),

          item_name:
            checkbox.dataset.name,

          price:
            Number(
              checkbox.dataset.price || 0
            )

        }));


      overlay.remove();


      addItemToCartDirect(
        item,
        sellingPrice,
        selectedAddons,
        isCombo
      );

    };

}

// =====================
// ADD TO CART DIRECTLY
// =====================
function addItemToCartDirect(
  item,
  sellingPrice,
  selectedAddons = [],
  isCombo = false
) {

  // =====================
  // ADD-ON TOTAL
  // =====================
  const addonTotal =
    selectedAddons.reduce(
      (sum, addon) =>
        sum +
        Number(
          addon.price || 0
        ),
      0
    );


  // =====================
  // FINAL UNIT PRICE
  // =====================
  const finalUnitPrice =
    Number(sellingPrice || 0) +
    addonTotal;


  // =====================
  // COMBO
  // =====================
  if (isCombo) {

    const existing =
      cart.find(i =>
        i.combo_id === item.id &&
        JSON.stringify(
          i.addons || []
        ) ===
        JSON.stringify(
          selectedAddons
        )
      );


    if (existing) {

      existing.quantity++;

    } else {

      cart.push({

        combo_id:
          item.id,

        isCombo:
          true,

        item_name:
          item.item_name,

        price:
          finalUnitPrice,

        base_price:
          Number(
            sellingPrice || 0
          ),

        addon_total:
          addonTotal,

        quantity:
          1,

        section:
          item.section,

        isExisting:
          false,

        addons:
          selectedAddons,

        items:
          item.combo_items.map(c => ({

            id:
              c.id,

            name:
              c.item_name,

            section:
              c.section ||
              item.section

          }))

      });

    }


    renderCart();

    return;
  }


  // =====================
  // NORMAL ITEM
  // =====================
  const existing =
    cart.find(i =>
      i.id === item.id &&
      !i.combo_id &&
      JSON.stringify(
        i.addons || []
      ) ===
      JSON.stringify(
        selectedAddons
      )
    );


  if (existing) {

    existing.quantity++;

  } else {

    cart.push({

      id:
        item.id,

      item_name:
        item.item_name,

      price:
        finalUnitPrice,

      base_price:
        Number(
          sellingPrice || 0
        ),

      addon_total:
        addonTotal,

      quantity:
        1,

      section:
        item.section,

      isExisting:
        false,

      addons:
        selectedAddons

    });

  }


  console.log(
    "🧾 Item added:",
    item.item_name,
    "Base:",
    sellingPrice,
    "Add-ons:",
    selectedAddons,
    "Final:",
    finalUnitPrice
  );


  renderCart();

}

// =====================
// ESCAPE HTML
// =====================
function escapeHtml(value) {

  return String(
    value ?? ""
  )
    .replace(
      /&/g,
      "&amp;"
    )
    .replace(
      /</g,
      "&lt;"
    )
    .replace(
      />/g,
      "&gt;"
    )
    .replace(
      /"/g,
      "&quot;"
    )
    .replace(
      /'/g,
      "&#039;"
    );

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

  const cartList =
    document.getElementById("cartList");

  const totalBox =
    document.getElementById("modalTotal");


  /* =========================================
     MOBILE ORDER SUMMARY
     ========================================= */

  const mobileOrderCount =
    document.getElementById(
      "mobileOrderCount"
    );

  const mobileOrderTotal =
    document.getElementById(
      "mobileOrderTotal"
    );


  if (!cartList) return;


  cartList.innerHTML = "";


  let subtotal = 0;


  // =====================
  // 🔥 GST CONFIG
  // =====================

  const gstEnabled =
    localStorage.getItem("gst_enabled") === "1";


  const gstRate =
    Number(
      localStorage.getItem("gst_rate") || 5
    );


  const gstType =
    localStorage.getItem("gst_type") ||
    "exclusive";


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
        border-radius:10px;
      ">
        Cart is empty
      </div>
    `;


    if (totalBox) {

      totalBox.innerText =
        "Total: ₹0";

    }


    /* =====================================
       UPDATE MOBILE SUMMARY - EMPTY CART
       ===================================== */

    if (mobileOrderCount) {

      mobileOrderCount.textContent =
        "🛒 0 items";

    }


    if (mobileOrderTotal) {

      mobileOrderTotal.textContent =
        "₹0.00";

    }


    return;

  }


  // =====================
  // 🔥 RENDER ITEMS
  // =====================

  cart.forEach((item, index) => {

    const itemTotal =
      Number(item.price || 0) *
      Number(item.quantity || 1);


    subtotal += itemTotal;


    const div =
      document.createElement("div");


    div.classList.add("cart-row");


    // =====================
    // 🔥 COMBO ITEMS
    // =====================

    const comboHTML =
      item.combo_id &&
      Array.isArray(item.items)

        ? `
          <div style="
            font-size:12px;
            color:#aaa;
            margin-top:4px;
            line-height:1.5;
          ">
            ${item.items
              .map(i =>
                `↳ ${i.name}`
              )
              .join("<br>")}
          </div>
        `

        : "";


    // =====================
    // 🔥 SELECTED ADD-ONS
    // =====================

    const addonHTML =
      Array.isArray(item.addons) &&
      item.addons.length > 0

        ? `
          <div style="
            font-size:12px;
            color:#00d9a5;
            margin-top:5px;
            line-height:1.5;
          ">

            ${item.addons
              .map(addon => `
                <div>

                  ↳ + ${addon.item_name}

                  <span style="
                    color:#888;
                    margin-left:4px;
                  ">
                    ₹${Number(
                      addon.price || 0
                    ).toFixed(0)}
                  </span>

                </div>
              `)
              .join("")}

          </div>
        `

        : "";


    // =====================
    // 🔥 CART HTML
    // =====================

    div.innerHTML = `

      <div>

        <div>
          ${item.item_name} x ${item.quantity}
        </div>

        ${comboHTML}

        ${addonHTML}

        <div style="
          margin-top:4px;
        ">
          ₹${itemTotal}
        </div>

      </div>


      <div class="cart-actions">

        ${
          item.isExisting

            ? `
              <span style="
                color:#888;
                font-size:12px;
                padding:6px;
              ">
                Locked
              </span>
            `

            : `
              <button
                onclick="decreaseItem(${index})">
                -
              </button>

              <button
                onclick="increaseItem(${index})">
                +
              </button>

              <button
                onclick="removeItem(${index})">
                🗑
              </button>
            `
        }

      </div>

    `;


    cartList.appendChild(div);

  });


  // =====================
  // 🔥 GST CALCULATION
  // =====================

  let gstAmount = 0;


  let finalTotal =
    subtotal;


  if (gstEnabled) {

    if (gstType === "inclusive") {

      // GST already included in price

      gstAmount =
        subtotal -
        (
          subtotal /
          (1 + gstRate / 100)
        );


      finalTotal =
        subtotal;

    } else {

      // GST added on top

      gstAmount =
        (subtotal * gstRate) /
        100;


      finalTotal =
        subtotal +
        gstAmount;

    }

  }


  // =====================
  // 🔥 UPDATE MOBILE SUMMARY
  // =====================

  const totalItems =
    cart.reduce(
      (sum, item) => {

        return (
          sum +
          Number(item.quantity || 0)
        );

      },
      0
    );


  if (mobileOrderCount) {

    mobileOrderCount.textContent =
      `🛒 ${totalItems} ${
        totalItems === 1
          ? "item"
          : "items"
      }`;

  }


  if (mobileOrderTotal) {

    mobileOrderTotal.textContent =
      `₹${finalTotal.toFixed(2)}`;

  }


  // =====================
  // 🔥 UI UPDATE
  // =====================

  if (totalBox) {

    totalBox.innerHTML = `

      <!-- ===================== -->
      <!-- 📱 CUSTOMER MOBILE -->
      <!-- ===================== -->

      <div style="
        margin-bottom:14px;
        padding-bottom:12px;
        border-bottom:1px solid #333;
        text-align:left;
      ">

        <div style="
          font-size:13px;
          color:#aaa;
          margin-bottom:6px;
        ">

          Customer Mobile

          <span style="
            color:#666;
          ">
            (Optional)
          </span>

        </div>


        <input
          id="customerMobileInput"
          type="tel"
          inputmode="numeric"
          maxlength="10"
          placeholder="Enter 10-digit mobile number"
          value="${escapeHtml(
            customerMobile || ""
          )}"
          style="
            width:100%;
            box-sizing:border-box;
            padding:10px;
            border:1px solid #444;
            border-radius:8px;
            background:#1a1a1a;
            color:#fff;
            font-size:15px;
          "
        >

      </div>


      <!-- ===================== -->
      <!-- 💰 SUBTOTAL -->
      <!-- ===================== -->

      <div>

        Subtotal:
        ₹${subtotal.toFixed(2)}

      </div>


      <!-- ===================== -->
      <!-- 🧾 GST -->
      <!-- ===================== -->

      ${
        gstEnabled

          ? `
            <div style="
              font-size:13px;
              color:#00c853;
            ">

              GST (${gstRate}%):
              ₹${gstAmount.toFixed(2)}

            </div>
          `

          : ""

      }


      <!-- ===================== -->
      <!-- 🧾 INCLUSIVE GST -->
      <!-- ===================== -->

      ${
        gstEnabled &&
        gstType === "inclusive"

          ? `
            <div style="
              font-size:11px;
              color:#888;
            ">

              (Inclusive GST)

            </div>
          `

          : ""

      }


      <!-- ===================== -->
      <!-- 💰 FINAL TOTAL -->
      <!-- ===================== -->

      <div style="
        font-size:18px;
        font-weight:bold;
        margin-top:5px;
      ">

        Estimated Total:
        ₹${finalTotal.toFixed(2)}

      </div>

    `;


    // =====================
    // 📱 CUSTOMER MOBILE INPUT
    // =====================

    const mobileInput =
      document.getElementById(
        "customerMobileInput"
      );


    if (mobileInput) {

      mobileInput.addEventListener(
        "input",
        () => {

          customerMobile =
            mobileInput.value
              .replace(/\D/g, "")
              .slice(0, 10);


          mobileInput.value =
            customerMobile;

        }
      );

    }

  }

}

function syncPaymentState(orderId) {

  const order = paymentOrders.find(o => o.id === orderId);
  if (!order) return;

  const total = Number(order.final_amount || order.total_amount || 0);

  const modeEl = document.getElementById(`paymode-${orderId}`);
  const cashEl = document.getElementById(`cash-${orderId}`);
  const upiEl = document.getElementById(`upi-${orderId}`);

  if (!modeEl) return;

  const mode = modeEl.value;

  // 🎁 ZERO BILL
  if (total === 0) {

    if (cashEl) {
      cashEl.value = 0;
      cashEl.disabled = true;
    }

    if (upiEl) {
      upiEl.value = 0;
      upiEl.disabled = true;
    }

    modeEl.value = "Cash";
    modeEl.disabled = true;

    // 🔥 STORE STATE
    order.cash_amount = 0;
    order.upi_amount = 0;
    order.payment_type = "FREE";

    return;
  }

  // enable inputs
  if (cashEl) cashEl.disabled = false;
  if (upiEl) upiEl.disabled = false;
  modeEl.disabled = false;

  // 💵 CASH
  if (mode === "Cash") {

    if (cashEl) cashEl.value = total;
    if (upiEl) upiEl.value = "";

    // 🔥 STORE STATE (CRITICAL)
    order.cash_amount = total;
    order.upi_amount = 0;
    order.payment_type = "Cash";
  }

  // 📱 UPI
  else if (mode === "UPI") {

    if (upiEl) upiEl.value = total;
    if (cashEl) cashEl.value = "";

    // 🔥 STORE STATE (CRITICAL)
    order.upi_amount = total;
    order.cash_amount = 0;
    order.payment_type = "UPI";
  }

  // 🔀 SPLIT
  else if (mode === "Split") {

    if (cashEl && upiEl) {
      cashEl.value = "";
      upiEl.value = "";
    }

    // 🔥 RESET STATE
    order.cash_amount = 0;
    order.upi_amount = 0;
    order.payment_type = "Split";

    setTimeout(() => autoFillSplit(orderId), 50);
  }
}


const previewLock = new Set();

async function previewDiscount(orderId) {

  let orderObj = paymentOrders.find(o => o.id === orderId);

  // =====================
  // ❌ STOP CONDITIONS
  // =====================
  if (!orderObj) return;
  if (orderObj.money_collected == 1) return;
  if (orderObj.discount_locked) return;

  const loyaltyCode =
    document.getElementById(`loyalty-${orderId}`)?.value.trim() || null;

  const promoCode =
    document.getElementById(`promo-${orderId}`)?.value.trim() || null;

  const previewBox = document.getElementById(`preview-${orderId}`);
  const totalSpan = document.getElementById(`total-${orderId}`);

  const original = Number(orderObj?.total_amount || 0);

  const card = totalSpan?.closest(".kot-card");

  const cashEl = document.getElementById(`cash-${orderId}`);
  const upiEl = document.getElementById(`upi-${orderId}`);
  const modeEl = document.getElementById(`paymode-${orderId}`);

  // =====================
  // 🔄 RESET STATE
  // =====================
  if (!loyaltyCode && !promoCode) {

    loyaltyCheckedMap.delete(orderId);

    if (previewBox) previewBox.innerHTML = "";
    if (totalSpan) totalSpan.innerText = original.toFixed(2);

    orderObj.loyalty_error = null;
    orderObj.loyalty_code = null;
    orderObj.promo_code = null;
    orderObj.loyalty_discount = 0;
    orderObj.promo_discount = 0;
    orderObj.final_amount = original;

    if (card) {
      card.removeAttribute("data-loyalty-error");
      card.querySelector(".loyalty-error-box")?.remove();
    }

    if (cashEl) {
      cashEl.value = "";
      cashEl.disabled = false;
    }

    if (upiEl) {
      upiEl.value = "";
      upiEl.disabled = false;
    }

    if (modeEl) modeEl.disabled = false;

    // 🔥 IMPORTANT → sync reset
    syncPaymentState(orderId);

    return;
  }

  // =====================
  // ❌ PREVENT SPAM
  // =====================
  if (previewLock.has(orderId)) return;
  previewLock.add(orderId);

  let res;

  try {
    res = await api("/api/orders/preview-discount", "POST", {
      order_id: orderId,
      loyalty_code: loyaltyCode,
      promo_code: promoCode
    });
  } catch (err) {
    console.warn("Preview API failed:", err);
  } finally {
    previewLock.delete(orderId);
  }

  // =====================
  // ❌ ERROR
  // =====================
  if (!res || !res.success) {

    const errorMsg = res?.error || "Invalid code";

    orderObj.loyalty_error = errorMsg;
    orderObj.final_amount = original;
    orderObj.total_amount = original;

    if (previewBox) {
      previewBox.innerHTML = `
        <div style="
          background:#2b0000;
          border:1px solid #ff4444;
          color:#ff4444;
          padding:8px;
          border-radius:8px;
          text-align:center;
          font-weight:bold;
        ">
          ❌ ${errorMsg}
        </div>
      `;
    }

    if (totalSpan) totalSpan.innerText = original.toFixed(2);

    // 🔥 IMPORTANT → reset payment sync
    syncPaymentState(orderId);

    return;
  }

  // =====================
  // ✅ SUCCESS
  // =====================
  const finalAmount = Number(res.final_amount ?? original);
  const originalAmount = Number(res.original_amount ?? original);

  orderObj.loyalty_error = null;
  orderObj.loyalty_code = loyaltyCode;
  orderObj.promo_code = promoCode;

  orderObj.loyalty_discount = res.loyalty_discount || 0;
  orderObj.promo_discount = res.promo_discount || 0;

  orderObj.final_amount = finalAmount;
  orderObj.total_amount = originalAmount;

  loyaltyCheckedMap.add(orderId);

  // =====================
  // 🎨 UI
  // =====================
  const html = `
    <div style="color:#ccc;">
      Original: ₹${originalAmount}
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
      Final: ₹${finalAmount}
    </div>
  `;

  if (previewBox) previewBox.innerHTML = html;
  if (totalSpan) totalSpan.innerText = finalAmount.toFixed(2);

  // =====================
  // 🔥 CRITICAL FIX
  // =====================
  syncPaymentState(orderId);
}

// =====================
// GENERATE KOT (FINAL FIXED - ADMIN SAFE)
// + ADD ITEMS ADD-ON SUPPORT
// =====================
async function generateKOT() {

  if (creatingOrder) return;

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

    // =====================================================
    // 🔥 ADD ITEMS FLOW
    // =====================================================
    if (editingOrderId) {

      const orderId = editingOrderId;

      // =================================================
      // 🔥 PREPARE ONLY NEW ITEMS
      // =================================================
      const newItems = cart
        .filter(i => !i.isExisting)
        .map(item => {

          // =============================================
          // 🍱 COMBO ITEM
          // =============================================
          if (item.combo_id) {

            return {
              combo_id:
                item.combo_id,

              isCombo:
                true,

              item_name:
                item.item_name,

              // Final selling price
              price:
                Number(item.price || 0),

              // Keep base/addon breakdown
              base_price:
                Number(
                  item.base_price ||
                  0
                ),

              addon_total:
                Number(
                  item.addon_total ||
                  0
                ),

              quantity:
                Number(
                  item.quantity || 1
                ),

              section:
                item.section,

              // Combo children
              items:
                Array.isArray(item.items)
                  ? item.items
                  : [],

              // 🔥 CRITICAL:
              // PRESERVE SELECTED ADD-ONS
              addons:
                Array.isArray(item.addons)
                  ? item.addons
                  : []
            };
          }


          // =============================================
          // 🍔 NORMAL ITEM
          // =============================================

          return {

            id:
              item.id,

            item_name:
              item.item_name,

            // Final selling price
            price:
              Number(item.price || 0),

            // Keep base/addon breakdown
            base_price:
              Number(
                item.base_price ||
                0
              ),

            addon_total:
              Number(
                item.addon_total ||
                0
              ),

            quantity:
              Number(
                item.quantity || 1
              ),

            section:
              item.section,

            // 🔥 CRITICAL:
            // PRESERVE SELECTED ADD-ONS
            addons:
              Array.isArray(item.addons)
                ? item.addons
                : []
          };

        });


      // =================================================
      // ❌ NO NEW ITEMS
      // =================================================
      if (newItems.length === 0) {

        alert(
          "No new items added"
        );

        creatingOrder = false;

        return;
      }


      // =================================================
      // 🔍 DEBUG PAYLOAD
      // =================================================
      console.log(
        "🔥 ADD ITEMS PAYLOAD:",
        JSON.stringify(
          {
            order_id: orderId,
            items: newItems
          },
          null,
          2
        )
      );


      // =================================================
      // 🚀 ADD ITEMS API
      // =================================================
      res = await api(
        "/api/orders/add-items",
        "POST",
        {
          order_id:
            orderId,

          items:
            newItems
        }
      );


      // =================================================
      // ❌ API ERROR
      // =================================================
      if (!res?.success) {

        alert(
          res?.error ||
          "Failed to add items"
        );

        creatingOrder = false;

        return;
      }


      // =================================================
      // 🖨️ PRINT ADD-ITEM KOT
      // =================================================
      if (
        localStorage.getItem(
          "autoPrint"
        ) === "true"
      ) {

        await printKOT(
          res.kot_number,
          newItems,
          true
        );
      }


      // =================================================
      // 🔄 UPDATE LOCAL PAYMENT ORDER
      // =================================================
      const order =
        paymentOrders.find(
          o =>
            Number(o.id) ===
            Number(orderId)
        );


      if (order) {

        order.total_amount =
          res.total_amount ??
          res.new_total ??
          order.total_amount;


        order.final_amount =
          res.final_amount ??
          order.final_amount;


        // =============================================
        // 🔥 ADD NEW ITEMS TO LOCAL ORDER
        // =============================================
        newItems.forEach(item => {

          order.items.push({

            id:
              Date.now() +
              Math.random(),

            item_name:
              item.item_name,

            quantity:
              item.quantity,

            price:
              item.price,

            // 🔥 PRESERVE ADD-ONS LOCALLY TOO
            addons:
              Array.isArray(
                item.addons
              )
                ? item.addons
                : [],

            base_price:
              Number(
                item.base_price ||
                0
              ),

            addon_total:
              Number(
                item.addon_total ||
                0
              )

          });

        });


        // Reload from backend
        await loadPaymentQueue();
      }


      // =================================================
      // 🔥 RESET EDIT MODE
      // =================================================
      editingOrderId = null;

    }


    // =====================================================
    // 🆕 NEW ORDER
    // =====================================================
    else {

      let tableValue = null;

      let deliveryPartnerId = null;
      let deliveryPartnerName = null;
      let deliveryCommissionPercent = 0;


      const orderTypeEl =
        document.getElementById(
          "orderType"
        );


      const orderType =
        orderTypeEl?.value ||
        "DINE_IN";


      // =================================================
      // 🪑 TABLE MODE
      // =================================================
      if (
        orderMode === "TABLE"
      ) {

        const input =
          document.getElementById(
            "tableInput"
          );


        const tableInputValue =
          input?.value.trim();


        // =============================================
        // 🪑 DINE IN
        // =============================================
        if (
          orderType ===
          "DINE_IN"
        ) {

          if (!tableInputValue) {

            alert(
              "Please enter table number"
            );

            creatingOrder = false;

            return;
          }

          tableValue =
            `T${tableInputValue}`;
        }


        // =============================================
        // 🥡 TAKEAWAY
        // =============================================
        else if (
          orderType ===
          "TAKEAWAY"
        ) {

          tableValue =
            "TAKEAWAY";
        }


        // =============================================
        // 🚚 DELIVERY
        // =============================================
        else if (
          orderType ===
          "DELIVERY"
        ) {

          const partner =
            document.getElementById(
              "deliveryPartner"
            );


          if (
            !partner ||
            !partner.value
          ) {

            alert(
              "Select delivery partner"
            );

            creatingOrder = false;

            return;
          }


          tableValue =
            "DELIVERY";


          const selectedPartner =
            deliveryPartners.find(
              p =>
                Number(p.id) ===
                Number(
                  partner.value
                )
            );


          if (!selectedPartner) {

            alert(
              "Invalid delivery partner"
            );

            creatingOrder = false;

            return;
          }


          deliveryPartnerId =
            selectedPartner.id;


          deliveryPartnerName =
            selectedPartner.name;


          deliveryCommissionPercent =
            Number(
              selectedPartner
                .commission_percent ||
              0
            );
        }
      }


      // =================================================
      // ⚡ QUICK MODE
      // =================================================
      else {

        // =============================================
        // 🥡 TAKEAWAY
        // =============================================
        if (
          orderType ===
          "TAKEAWAY"
        ) {

          tableValue =
            "TAKEAWAY";
        }


        // =============================================
        // 🚚 DELIVERY
        // =============================================
        else if (
          orderType ===
          "DELIVERY"
        ) {

          const partner =
            document.getElementById(
              "deliveryPartner"
            );


          if (
            !partner ||
            !partner.value
          ) {

            alert(
              "Select delivery partner"
            );

            creatingOrder = false;

            return;
          }


          tableValue =
            "DELIVERY";


          const selectedPartner =
            deliveryPartners.find(
              p =>
                Number(p.id) ===
                Number(
                  partner.value
                )
            );


          if (!selectedPartner) {

            alert(
              "Invalid delivery partner"
            );

            creatingOrder = false;

            return;
          }


          deliveryPartnerId =
            selectedPartner.id;


          deliveryPartnerName =
            selectedPartner.name;


          deliveryCommissionPercent =
            Number(
              selectedPartner
                .commission_percent ||
              0
            );
        }
      }

// =================================================
// 📱 OPTIONAL CUSTOMER MOBILE
// =================================================

customerMobile =
  String(customerMobile || "")
    .replace(/\D/g, "")
    .trim();

if (
  customerMobile &&
  customerMobile.length !== 10
) {

  alert(
    "Please enter a valid 10-digit mobile number."
  );

  creatingOrder = false;

  return;
}
      
      // =================================================
      // 🚀 CREATE NEW ORDER
      // =================================================
      res = await api(
        "/api/orders/create",
        "POST",
        {

          // 🔥 IMPORTANT:
          // Send complete cart.
          // This already contains addons.
          items:
            cart,

          order_mode:
            orderMode,

          table_no:
            tableValue,

          customer_mobile: customerMobile || null,

          delivery_partner_id:
            deliveryPartnerId,

          delivery_partner_name:
            deliveryPartnerName,

          delivery_commission_percent:
            deliveryCommissionPercent

        }
      );


      // =================================================
      // ❌ CREATE ERROR
      // =================================================
      if (!res?.success) {

        alert(
          res?.error ||
          "Failed to generate KOT"
        );

        creatingOrder = false;

        return;
      }


      // =================================================
      // 🖨️ PRINT NEW ORDER KOT
      // =================================================
      if (
        localStorage.getItem(
          "autoPrint"
        ) === "true"
      ) {

        await printKOT(
          res.kot_number,
          cart
        );
      }


      // =================================================
      // 🔄 REFRESH PAYMENT QUEUE
      // =================================================
      await loadPaymentQueue();
    }


    // =====================================================
    // ✅ COMMON CLEANUP
    // =====================================================

    cart = [];

    renderCart();

    closeCart();


  }
  catch (err) {

    console.error(
      "KOT ERROR:",
      err
    );

    alert(
      "Failed to generate order"
    );

  }
  finally {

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

  const user = window.currentUser;

  if (showMyOrdersOnly && user && user.role !== "admin") {
    newOrders = newOrders.filter(order => {
      if (order.customer_mobile) return true;
      return Number(order.user_id) === Number(user.id);
    });
  }

  newOrders.forEach(o => {
    const existing = paymentOrders.find(p => p.id === o.id);
    if (existing) {

      // 🔥 DETECT ORDER CHANGE → RESET LOYALTY CACHE
      const oldTotal = Number(existing.total_amount || 0);
      const newTotal = Number(o.total_amount || 0);

      const oldItems = existing.items?.length || 0;
      const newItems = o.items?.length || 0;

      if (
        oldTotal !== newTotal ||
        oldItems !== newItems ||
        existing.reward_code !== o.reward_code
      ) {
        loyaltyCheckedMap.delete(o.id);
     }

     // =====================
     // EXISTING MERGE LOGIC
     // =====================

     o.loyalty_error = existing.loyalty_error || null;

     o.promo_code = existing.promo_code || null;
     o.discount_locked = existing.discount_locked || false;
     o.payment_type = existing.payment_type || null;

     o.loyalty_discount = existing.loyalty_discount || 0;
     o.promo_discount = existing.promo_discount || 0;

     if (paymentLock.has(o.id)) {
       o.final_amount = existing.final_amount;
       o.total_amount = existing.total_amount;
       o.money_collected = existing.money_collected;
     }
    }

    // 🔥 ADD: KOT GROUPING
    const kotMap = {};
    (o.items || []).forEach(item => {
      if (!kotMap[item.kot_number]) {
        kotMap[item.kot_number] = [];
      }
      kotMap[item.kot_number].push(item);
    });

    o.kot_summary = Object.keys(kotMap).map(kot => {
      const items = kotMap[kot];
      const allReady = items.every(i => i.status === "ready");
      return {
        kot_number: kot,
        ready: allReady
      };
    });

    o.all_items_ready = o.kot_summary.every(k => k.ready);
  });

  paymentOrders = newOrders.map(o => {
    const existing = paymentOrders.find(p => p.id === o.id);

    if (!existing) return o;

    return {
      ...o,

      // 🔥 PRESERVE CRITICAL STATE
      money_collected:
        existing.money_collected === 1 ? 1 : o.money_collected,
      payment_type: existing.payment_type || o.payment_type,
      cash_amount: existing.cash_amount || o.cash_amount,
      upi_amount: existing.upi_amount || o.upi_amount,

      loyalty_code: existing.loyalty_code || o.loyalty_code,
      promo_code: existing.promo_code || o.promo_code,
  
      final_amount:
        existing.final_amount !== undefined
          ? existing.final_amount
          : o.final_amount,

     total_amount:
       existing.total_amount !== undefined
         ? existing.total_amount
         : o.total_amount,

    loyalty_discount:
      existing.loyalty_discount !== undefined
        ? existing.loyalty_discount
        : o.loyalty_discount,

    promo_discount:
      existing.promo_discount !== undefined
        ? existing.promo_discount
        : o.promo_discount
    };
  });

  const container = document.getElementById("paymentQueue");
  if (!container) return;

  container.innerHTML = "";

  paymentOrders.forEach(order => {

    const card = document.createElement("div");
    card.classList.add("kot-card");
    card.dataset.kot = formatKOT(order.kot_number);

    if (user && Number(order.user_id) === Number(user.id)) {
      card.style.border = "2px solid #00ffaa";
    }

    if (manageMode) {
      card.style.border = "2px solid #ffaa00";
    }

    const displayTotal = Number(order.final_amount ?? order.total_amount ?? 0);

    const gstEnabled = Number(order.gst_enabled) === 1;
    const gstRate = Number(order.gst_rate || 0);
    const gstAmount = Number(order.gst_amount || 0);
    const subtotal = displayTotal - gstAmount;

    const orderObj = paymentOrders.find(o => o.id === order.id) || {};

    const loyaltyValue =
      order.loyalty_code ||
      (order.reward_status === "available" ? order.reward_code : "") ||
      "";
    const promoValue = orderObj.promo_code || "";
    const error = orderObj.loyalty_error;
    const locked = orderObj.discount_locked || false;

    const hasDiscount =
      (order.points_discount > 0) ||
      (loyaltyValue && loyaltyValue.length > 0) ||
      (promoValue && promoValue.length > 0);

    const isDeliveryOrder =
      order.table_no === "DELIVERY";

    // 🔥 ADD: KOT STATUS UI
    const kotBlock = `
      <div style="margin-top:6px;">
        ${(order.kot_summary || []).map(k => `
          <div style="font-size:12px;">
            KOT #${k.kot_number} ${k.ready ? "✅ ready" : "❌ pending"}
          </div>
        `).join("")}
      </div>
    `;

    const manageBlock = manageMode ? `
      <div style="margin-top:10px;border-top:1px solid #333;padding-top:8px;">

        <div style="font-size:12px;color:#ffaa00;margin-bottom:6px;font-weight:bold;">
          🛠 Manage Mode
        </div>

        ${
          (order.items || [])
            .filter(item =>
              !['cancelled','wasted'].includes(item.status) &&
              Number(item.price) > 0
            )
            .map(item => `
            <div style="
              display:flex;
              justify-content:space-between;
              align-items:center;
              padding:6px 8px;
              margin-bottom:4px;
              background:#1a1a1a;
              border-radius:6px;
              font-size:13px;
            ">

              <div style="flex:1;display:flex;align-items:center;gap:6px;">
                <input 
                  type="checkbox" 
                  id="split-${order.id}-${item.id}"
                  onchange="previewSplit(${order.id})"
                >

                <div style="flex:1;">
                  ${item.item_name}
                  <span style="color:#888;">x ${item.quantity}</span> 
                </div>

                ${
                   !item.combo_group_id ? `
                   <input
                     type="number"
                     min="1"
                     max="${item.quantity}"
                     value="${item.quantity}"
                     id="split-qty-${order.id}-${item.id}"
                     style="width:50px;"
                     oninput="previewSplit(${order.id})"
                   >
                ` : `
                 <span style="color:#ffaa00;font-size:11px;">Combo</span>
                `
               }
              </div>

              <div style="display:flex;gap:5px;">

                ${
                  item.quantity > 1 ? `
                    <button onclick="decreaseOrderItem(${order.id}, ${item.id})">-</button>
                  ` : ""
                }

                <button onclick="removeOrderItem(${order.id}, ${item.id})">✕</button>

              </div>
            </div>
          `).join("") || ""
        }

        <div id="split-preview-${order.id}" style="
          font-size:12px;
          margin-top:6px;
          color:#ccc;
        "></div>
          <button onclick="splitOrder(${order.id})">✂ Split Bill</button>
          <button onclick="deleteOrder(${order.id})">🗑 Delete</button>
        </div>

      </div>
    ` : "";

    const actionBlock = !manageMode
  ? (
      order.money_collected == 0
        ? (
            isDeliveryOrder
              ? `
                  <select
                    id="promo-${order.id}"
                    onchange="previewDiscount(${order.id})"
                  >
                    <option value="">Promo Code</option>
                    ${
                      availablePromos.map(p => `
                        <option value="${p.code}"
                          ${promoValue === p.code ? "selected" : ""}>
                          ${p.title || p.code}
                        </option>
                      `).join("")
                    }
                   </select>

                   <div
                       id="preview-${order.id}"
                       style="font-size:13px;"
                   ></div>

                  <button
                    onclick="collectDeliveryPayment(${order.id})"
                     style="
                       background:#00aa44;
                       color:#fff;
                       border:none;
                       padding:12px;
                       border-radius:8px;
                       font-weight:bold;
                      "
                   >
                     💰 Collect Online
                   </button>
                 `
              : `
                  <button onclick="addMoreItems(${order.id})">
                    ➕ Add Items
                  </button>

                  <input
                    id="loyalty-${order.id}"
                    value="${loyaltyValue}"
                    placeholder="Loyalty Code"
                    maxlength="10"
                    style="text-transform: uppercase;"
                    onfocus="prefillPrefix(this)"
                    oninput="this.dataset.manual='1'; formatRewardCode(this); previewDiscount(${order.id})"
                  >

                  <div id="preview-${order.id}" style="font-size:13px;"></div>

                  <select id="promo-${order.id}" onchange="previewDiscount(${order.id})">
                    <option value="">Promo</option>
                    ${
                      availablePromos.map(p => `
                        <option value="${p.code}"
                          ${promoValue === p.code ? "selected" : ""}>
                          ${p.title || p.code}
                        </option>
                      `).join("")
                    }
                  </select>

                  <select
                    id="paymode-${order.id}"
                    onchange="toggleSplit(${order.id})"
                  >
                    <option value="Cash">Cash</option>
                    <option value="UPI">UPI</option>
                    <option value="Split">Split</option>
                  </select>

                  <div
                    id="split-${order.id}"
                    style="
                      display:${
                        order.payment_type === "Split"
                          ? "flex"
                          : "none"
                      };
                      gap:5px;
                    "
                  >
                    <input
                      type="number"
                      placeholder="Cash ₹"
                      id="cash-${order.id}"
                      value="${order.cash_amount || ""}"
                      style="width:48%;"
                    >

                    <input
                      type="number"
                      placeholder="UPI ₹"
                      id="upi-${order.id}"
                      value="${order.upi_amount || ""}"
                      style="width:48%;"
                    >
                  </div>

                  <button
                    onclick="collectMoney(${order.id})"
                  >
                    💰 Collect
                  </button>
                `
          )
        : !order.all_items_ready
        ? `<div style="color:#ffaa00;text-align:center;">
            👨‍🍳 Waiting for KOT
          </div>`
        : `
            ${hasDiscount
              ? `<div style="color:#00ff88;text-align:center;">
                  🔒 Discount Applied
                </div>`
              : ""}

            <button
              onclick="finalizeOrder(${order.id}, ${order.kot_number})"
            >
              ✅ Finalize
            </button>
          `
    )
  : "";

    // 🔥 ONLY MODIFIED UI BLOCK
    card.innerHTML = `
      <h3>
        <div>
          ${
            order.table_no
              ? order.table_no === "TAKEAWAY"
                ? "🥡 Takeaway"
                : order.table_no === "DELIVERY"
                  ? `🚚 Delivery ${order.delivery_partner_name ? `- ${order.delivery_partner_name}` : ""}`
                  : `🪑 Table: ${order.table_no}`
              : (
                 order.order_source === "ONLINE"
                  ? "📱 Online"
                  : "💻 POS"
                )
          } 
        </div>
        ${
          (order.user_name && order.user_name !== "null")
            ? `
              <div style="font-size:12px;color:#aaa;">
                👤 ${order.user_name}
              </div>
            `
           : (order.customer_name
               ? `
                 <div style="font-size:12px;color:#aaa;">
                   👤 ${order.customer_name}
                 </div>
                 <div style="font-size:11px;color:#666;">
                   📱 ${order.customer_mobile}
                 </div>
        `
                 : (order.customer_mobile
                     ? `
                       <div style="font-size:12px;color:#aaa;">
                         📱 ${order.customer_mobile}
                       </div>
                     `
                     : ""
                    )
                 )
            }
      </h3>

      ${kotBlock}

      <div style="margin:10px 0;">
        ${
          gstEnabled
            ? `
              <div style="font-size:12px;color:#aaa;">
                Subtotal: ₹ ${subtotal.toFixed(2)}
              </div>
              <div style="font-size:12px;color:#00c853;">
                GST (${gstRate}%): ₹ ${gstAmount.toFixed(2)}
              </div>
              <div style="font-size:16px;font-weight:bold;margin-top:4px;">
                Total: ₹ ${displayTotal.toFixed(2)}
              </div>
            `
            : `<strong>Total: ₹ ${displayTotal.toFixed(2)}</strong>`
        }
      </div>

      ${manageBlock}

      <div style="display:flex;flex-direction:column;gap:6px;">
        ${actionBlock}
      </div>
    `;

    container.appendChild(card);
    syncPaymentState(order.id);

    if (order.payment_type === "Split") {
      setTimeout(() => autoFillSplit(order.id), 100);
    }

    setTimeout(async () => {

      const input = document.getElementById(`loyalty-${order.id}`);

      // =====================
      // ❌ HARD STOPS (CRITICAL)
      // =====================
      if (order.order_source !== "ONLINE") return;           // only online
      if (order.money_collected == 1) return;      // already paid
      if (paymentLock.has(order.id)) return;       // in progress

      // =====================
      // ❌ PREVENT RECHECK
      // =====================
      if (loyaltyCheckedMap.has(order.id)) {
        updatePreviewFromState(order.id);
        return;
      }

      // =====================
      // ❌ INVALID STATE
      // =====================
      if (!input || input.dataset.manual === "1") {
        updatePreviewFromState(order.id);
        return;
      }

      // =====================
      // 🎁 AUTO / MANUAL PREVIEW (FINAL FIX)
      // =====================
      const loyaltyCode = order.loyalty_code || loyaltyValue || null;
      const promoCode = promoValue || null;

      if (!locked && (loyaltyCode || promoCode)) {

        try {

          const res = await api("/api/orders/preview-discount", "POST", {
            order_id: order.id,
            loyalty_code: loyaltyCode,
            promo_code: promoCode
          });

          if (res?.success) {

            // 🔥 UPDATE STATE
            order.final_amount = Number(res.final_amount || 0);
            order.total_amount = Number(res.original_amount || 0);

            order.loyalty_discount = res.loyalty_discount || 0;
            order.promo_discount = res.promo_discount || 0;

            // 🔥 SAVE BACK (CRITICAL)
            order.loyalty_code = loyaltyCode;
            order.promo_code = promoCode;

            // 🔥 LOCK
            loyaltyCheckedMap.add(order.id);

           // 🔥 SYNC UI
          syncPaymentState(order.id);
         }

       } catch (e) {
          console.warn("Preview failed:", e);
       }
      }
      // =====================
      // ✅ ALWAYS RENDER FROM STATE
      // =====================
      updatePreviewFromState(order.id);

    }, 100);
  });
}

function updatePreviewFromState(orderId) {
  const order = paymentOrders.find(o => o.id === orderId);
  if (!order) return;

  const preview = document.getElementById(`preview-${orderId}`);
  if (!preview) return;

  preview.innerHTML = `
    <div style="color:#aaa;">Original: ₹${Number(order.total_amount || 0).toFixed(2)}</div>
    ${order.promo_discount ? `<div style="color:#ffaa00;">Promo: -₹${order.promo_discount}</div>` : ""}
    ${order.loyalty_discount ? `<div style="color:#00bcd4;">Loyalty: -₹${order.loyalty_discount}</div>` : ""}
    <div style="color:#00ff88;font-weight:bold;">
      Final: ₹${Number(order.final_amount || 0).toFixed(2)}
    </div>
  `;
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
  const isQROrder =
    order.order_source === "ONLINE";
  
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

function updateOrderUI(orderId) {

  const order = paymentOrders.find(o => o.id === orderId);
  if (!order) return;

  // 🔥 UPDATE TOTAL
  const totalEl = document.getElementById(`total-${orderId}`);
  if (totalEl) {
    totalEl.innerText = Number(order.final_amount ?? order.total_amount).toFixed(2);
  }

  // 🔥 UPDATE ITEMS (MANAGE MODE ONLY)
  if (!manageMode) return;

  const container = totalEl.closest(".kot-card");
  if (!container) return;

  const list = container.querySelector("div[style*='Manage Mode']");
  if (!list) return;

  list.innerHTML = order.items.map(item => `
    <div style="
      display:flex;
      justify-content:space-between;
      align-items:center;
      padding:6px 8px;
      margin-bottom:4px;
      background:#1a1a1a;
      border-radius:6px;
      font-size:13px;
    ">
      <div style="flex:1;">
        ${item.item_name}
        <span style="color:#888;">x ${item.quantity}</span>
      </div>

      <div style="display:flex;gap:5px;">
        ${
          item.quantity > 1 ? `
          <button onclick="decreaseOrderItem(${order.id}, ${item.id})"
            style="background:#ffaa00;border:none;color:#000;padding:4px 8px;border-radius:4px;">
            -
          </button>` : ""
        }

        <button onclick="removeOrderItem(${order.id}, ${item.id})"
          style="background:#ff4444;border:none;color:#fff;padding:4px 8px;border-radius:4px;">
          ✕
        </button>
      </div>
    </div>
  `).join("");
}

function toggleSplit(orderId){

  const mode = document.getElementById(`paymode-${orderId}`).value;
  const div = document.getElementById(`split-${orderId}`);

  const cashEl = document.getElementById(`cash-${orderId}`);
  const upiEl = document.getElementById(`upi-${orderId}`);

  if(mode === "Split"){
    div.style.display = "flex";
  } else {
    div.style.display = "none";

    // 🔥 RESET VALUES
    if (cashEl) cashEl.value = "";
    if (upiEl) upiEl.value = "";
  }

  // =====================
  // 🔥 CRITICAL FIX
  // =====================
  syncPaymentState(orderId);
}

async function decreaseOrderItem(orderId, itemId) {

  const res = await api("/api/orders/decrease-item", "POST", {
    order_id: orderId,
    item_id: itemId
  });

  if (!res?.success) {
    alert(res?.error || "Failed to decrease");
    return;
  }

  // ❗ DO NOT TRUST LOCAL STATE
  // 🔥 ALWAYS RELOAD FROM SERVER
  await loadPaymentQueue();
}

async function removeOrderItem(orderId, itemId) {

  if (!confirm("Remove item completely?")) return;

  const res = await api("/api/orders/remove-item", "POST", {
    order_id: orderId,
    item_id: itemId
  });

  if (!res?.success) {
    alert(res?.error || "Failed");
    return;
  }

  // =====================
  // 🔥 ONLY UPDATE TOTAL (NO LOCAL ITEM DELETE)
  // =====================
  const order = paymentOrders.find(o => o.id === orderId);

  if (order) {
    order.total_amount = res.total_amount;
    order.final_amount = res.final_amount;
  }

  // =====================
  // 🔥 FORCE FULL REFRESH (SOURCE OF TRUTH)
  // =====================
  await loadPaymentQueue();
}

async function deleteOrder(orderId) {

  const confirmMsg = `
Delete entire order?

⚠ Logic:
• If ANY item is ready → WASTED
• If all pending → CANCELLED
`;

  if (!confirm(confirmMsg)) return;

  try {

    const res = await api("/api/orders/delete", "POST", {
      order_id: orderId
    });

    if (!res?.success) {
      alert(res?.error || "Failed to delete order");
      return;
    }

    // ✅ refresh UI
    await loadPaymentQueue();

  } catch (err) {
    console.error(err);
    alert("Error deleting order");
  }
}

async function collectDeliveryPayment(orderId) {

  if (!shiftOpen) {
    alert("Shift is closed. Cannot collect payment.");
    return;
  }

  if (paymentLock.has(orderId)) return;

  paymentLock.add(orderId);

  const order =
    paymentOrders.find(o => o.id === orderId);

  if (!order) {
    paymentLock.delete(orderId);
    return;
  }

  try {

    // =====================
    // 🎟️ PROMO / LOYALTY
    // =====================
    const promoCode =
      order.promo_code || null;

    const loyaltyCode =
      order.loyalty_code || null;

    // =====================
    // 💰 FINAL AMOUNT
    // =====================
    const total =
      Number(
        order.final_amount ??
        order.total_amount ??
        0
      );

    // =====================
    // ❌ INVALID DISCOUNT
    // =====================
    if (order.loyalty_error) {
      throw new Error(order.loyalty_error);
    }

    // =====================
    // 🚀 COLLECT ONLINE PAYMENT
    // =====================
    const res = await api(
      "/api/orders/collect-money",
      "POST",
      {
        order_id: orderId,

        loyalty_code: loyaltyCode,
        promo_code: promoCode,

        payment_type: "Online",

        cash_amount: 0,
        upi_amount: 0,

        final_amount: total
      }
    );

    // =====================
    // ❌ PAYMENT FAILED
    // =====================
    if (!res?.success) {
      throw new Error(
        res?.error || "Payment failed"
      );
    }

    // =====================
    // 🔒 LOCK PAYMENT STATE
    // =====================
    order.money_collected = 1;

    order.total_amount =
      Number(res.original_amount ?? total);

    order.final_amount =
      Number(res.final_amount ?? total);

    order.payment_type = "Online";
    order.cash_amount = 0;
    order.upi_amount = 0;

    order.discount_locked = true;

    loyaltyCheckedMap.add(orderId);

    // =====================
    // 🔒 LOCK PROMO FIELD
    // =====================
    document
      .getElementById(`promo-${orderId}`)
      ?.setAttribute("disabled", true);

    // =====================
    // ✅ DONE
    // =====================
    alert(
      `✅ Payment Done\nFinal Paid: ₹${res.final_amount}`
    );

    await loadPaymentQueue();

  } catch (err) {

    console.error(
      "❌ DELIVERY PAYMENT ERROR:",
      err
    );

    alert(
      err.message || "Payment failed"
    );

  } finally {

    paymentLock.delete(orderId);

  }
}

function previewSplit(orderId) {

  const order = paymentOrders.find(o => o.id === orderId);
  if (!order) return;

  let newTotal = 0;

  order.items.forEach(item => {

    const cb = document.getElementById(`split-${orderId}-${item.id}`);
    if (!cb?.checked) return;

    let qty = Number(
      document.getElementById(`split-qty-${orderId}-${item.id}`)?.value || item.quantity
    );

    // combo = force full
    if (item.combo_group_id) {
      qty = item.quantity;
    }

    newTotal += qty * Number(item.price || 0);
  });

  const original = Number(order.final_amount || order.total_amount || 0);

  const box = document.getElementById(`split-preview-${orderId}`);

  if (box) {
    box.innerHTML = `
      Remaining: ₹${original - newTotal}<br>
      <span style="color:#00ffaa;">New Order: ₹${newTotal}</span>
    `;
  }
}

async function splitOrder(orderId) {

  const order = paymentOrders.find(o => o.id === orderId);
  if (!order) return;

  const selectedItems = [];
  let totalSelected = 0;

  for (const item of order.items) {

    const cb = document.getElementById(`split-${orderId}-${item.id}`);
    const qtyEl = document.getElementById(`split-qty-${orderId}-${item.id}`);

    if (!cb?.checked) continue;

    const maxQty = Number(item.quantity || 1);
    let qty = Number(qtyEl?.value || maxQty);

    // 🔥 clamp safety
    if (qty <= 0) continue;
    if (qty > maxQty) qty = maxQty;

    selectedItems.push({
      item_id: item.id,
      quantity: qty
    });

    totalSelected += qty * Number(item.price || 0);
  }

  if (selectedItems.length === 0) {
    alert("Select items to split");
    return;
  }

  // =====================
  // 🔥 PREVIEW CONFIRM
  // =====================
  const originalTotal = Number(order.final_amount || order.total_amount || 0);
  const remaining = originalTotal - totalSelected;

  const confirmSplit = confirm(
`Split Preview

New Order: ₹${totalSelected}
Remaining: ₹${remaining}

Proceed?`
  );

  if (!confirmSplit) return;

  // =====================
  // 🔥 API CALL
  // =====================
  const res = await api("/api/orders/split", "POST", {
    order_id: orderId,
    items: selectedItems
  });

  if (!res?.success) {
    alert(res?.error || "Split failed");
    return;
  }

  alert(`✅ New Order Created: ${formatKOT(res.new_kot_number)}`);
  await loadPaymentQueue();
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
  
async function collectMoney(orderId) {

  if (!shiftOpen) {
    alert("Shift is closed. Cannot collect payment.");
    return;
  }

  // 🔒 PREVENT DOUBLE CLICK
  if (paymentLock.has(orderId)) {
    console.warn("🚫 Payment already in progress:", orderId);
    return;
  }
  paymentLock.add(orderId);

  let orderObj = paymentOrders.find(o => o.id === orderId);

  try {

    const modeEl = document.getElementById(`paymode-${orderId}`);
    const mode = modeEl ? modeEl.value : "Cash";

    const loyaltyCode = orderObj?.loyalty_code || null;
    const promoCode = orderObj?.promo_code || null;

    const previewBox = document.getElementById(`preview-${orderId}`);

    // ❌ VALIDATIONS
    if (orderObj?.loyalty_error) {
      throw new Error("Invalid loyalty code");
    }

    if (previewBox && previewBox.innerText.includes("Add")) {
      throw new Error("Add reward item to apply loyalty");
    }

    // =====================
    // 🔥 TRUST FINAL AMOUNT
    // =====================
    const total = Number(
      orderObj?.final_amount ??
      orderObj?.total_amount ??
      0
    );

    if (total < 0) {
      throw new Error("Invalid total. Try refreshing.");
    }

    console.log("🧾 USING FINAL TOTAL:", total);

    // =====================
    // 🎁 ZERO BILL
    // =====================
    if (total === 0) {

      const payload = {
        order_id: orderId,
        loyalty_code: loyaltyCode,
        promo_code: promoCode,
        payment_type: "FREE",
        cash_amount: 0,
        upi_amount: 0,
        final_amount: 0
      };

      const res = await api("/api/orders/collect-money", "POST", payload);

      if (!res?.success) {
        throw new Error(res?.error || "Payment failed");
      }

      if (orderObj) {
        orderObj.money_collected = 1;
        orderObj.payment_type = "FREE";
        orderObj.discount_locked = true;
      }

      loyaltyCheckedMap.add(orderId);

      alert(`🎁 Fully Redeemed\nFinal Paid: ₹0`);
      return;
    }

    // =====================
    // 🔥 BASE PAYLOAD
    // =====================
    let payload = {
      order_id: orderId,
      loyalty_code: loyaltyCode,
      promo_code: promoCode,
      payment_type: mode,
      final_amount: total
    };

    // =====================
    // 🔀 SPLIT (FIXED CORE)
    // =====================
    if (mode === "Split") {

      const cashInput = document.getElementById(`cash-${orderId}`);
      const upiInput = document.getElementById(`upi-${orderId}`);

      const cash = Number(cashInput?.value || 0);
      const upi = Number(upiInput?.value || 0);

      // 🔥 SAVE STATE
      orderObj.cash_amount = cash;
      orderObj.upi_amount = upi;

      if (cash <= 0 && upi <= 0) {
        throw new Error("Enter payment amounts");
      }

      const entered = Number((cash + upi).toFixed(2));
      const expected = Number(total.toFixed(2));

      if (entered !== expected) {
        throw new Error(`Split mismatch\nTotal: ₹${expected}\nEntered: ₹${entered}`);
      }

      payload.cash_amount = cash;
      payload.upi_amount = upi;
    }

    // =====================
    // 💵 CASH
    // =====================
    else if (mode === "Cash") {
      payload.cash_amount = total;
      payload.upi_amount = 0;

      orderObj.cash_amount = total;
      orderObj.upi_amount = 0;
    }

    // =====================
    // 📱 UPI
    // =====================
    else if (mode === "UPI") {
      payload.cash_amount = 0;
      payload.upi_amount = total;

      orderObj.cash_amount = 0;
      orderObj.upi_amount = total;
    }

    // =====================
    // 🚀 API CALL
    // =====================
    const res = await api("/api/orders/collect-money", "POST", payload);

    if (!res?.success) {
      throw new Error(res?.error || "Money collection failed");
    }

    // =====================
    // 🔥 FINAL STATE LOCK
    // =====================
    if (orderObj) {
      orderObj.money_collected = 1;
      orderObj.total_amount = Number(res.original_amount ?? total);
      orderObj.final_amount = Number(res.final_amount ?? total);
      orderObj.payment_type = payload.payment_type;
      orderObj.cash_amount = payload.cash_amount || 0;
      orderObj.upi_amount = payload.upi_amount || 0;
      orderObj.discount_locked = true;
    }

    // 🔥 PREVENT RE-PREVIEW
    loyaltyCheckedMap.add(orderId);

    // 🔒 LOCK INPUTS
    document.getElementById(`loyalty-${orderId}`)?.setAttribute("disabled", true);
    document.getElementById(`promo-${orderId}`)?.setAttribute("disabled", true);
    document.getElementById(`paymode-${orderId}`)?.setAttribute("disabled", true);
    document.getElementById(`cash-${orderId}`)?.setAttribute("disabled", true);
    document.getElementById(`upi-${orderId}`)?.setAttribute("disabled", true);

    alert(`✅ Payment Done\nFinal Paid: ₹${res.final_amount}`);

  } catch (err) {

    console.error("❌ PAYMENT ERROR:", err);
    alert(err.message || "Payment failed");

  } finally {

    paymentLock.delete(orderId);
  }
}

// =====================
// FINALIZE ORDER (PRODUCTION SAFE)
// =====================
async function finalizeOrder(orderId, kotNumber) {

  if (!shiftOpen) {
    alert("Shift is closed. Cannot finalize.");
    return;
  }

  const orderObj = paymentOrders.find(o => o.id === orderId);

  // =====================
  // 🔥 HARD VALIDATION
  // =====================
  if (!orderObj || Number(orderObj.money_collected) !== 1) {
    alert("⚠️ Collect payment first");
    return;
  }

  // =====================
  // 🔒 PREVENT DOUBLE CALL
  // =====================
  if (paymentLock.has(orderId)) {
    console.warn("🚫 Finalize already in progress:", orderId);
    return;
  }
  paymentLock.add(orderId);

  try {

    const loyaltyCode = orderObj?.loyalty_code || null;
    const promoCode = orderObj?.promo_code || null;

    // =====================
    // 🔥 PAYMENT DATA (CRITICAL FIX)
    // =====================
    const paymentType = orderObj.payment_type;
    const cashAmount = Number(orderObj.cash_amount || 0);
    const upiAmount = Number(orderObj.upi_amount || 0);

    // 🔥 SAFETY VALIDATION
    if (paymentType === "Cash" && cashAmount <= 0) {
      throw new Error("Invalid Cash amount");
    }

    if (paymentType === "UPI" && upiAmount <= 0) {
      throw new Error("Invalid UPI amount");
    }

    if (paymentType === "Split") {
      const total = Number(orderObj.final_amount || 0);
      if ((cashAmount + upiAmount) !== total) {
        throw new Error("Split mismatch");
      }
    }

    // =====================
    // 🔥 API CALL (FIXED)
    // =====================
    const res = await api("/api/orders/pay", "POST", {
      order_id: orderId,
      loyalty_code: loyaltyCode,
      promo_code: promoCode,

      // ✅ THIS WAS MISSING
      payment_type: paymentType,
      cash_amount: cashAmount,
      upi_amount: upiAmount
    });

    if (!res || !res.success) {
      throw new Error(res?.error || "Finalize failed");
    }

    const finalAmount = Number(res.final_amount || 0);
    const billNumber = res.bill_number || kotNumber;

    // =====================
    // 🖨 PRINT
    // =====================
    if (localStorage.getItem("autoPrint") === "true") {
      await printBill(billNumber, kotNumber, finalAmount, orderObj);
    }

    // =====================
    // 📊 SUMMARY
    // =====================
    const subtotal = Number(orderObj?.total_amount || finalAmount);
    const loyalty = Number(orderObj?.loyalty_discount || 0);
    const promo = Number(orderObj?.promo_discount || 0);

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

  } catch (err) {

    console.error("❌ FINALIZE ERROR:", err);
    alert(err.message || "Finalize failed");

  } finally {
    paymentLock.delete(orderId);
  }
}

function autoFillSplit(orderId) {

  const orderObj = paymentOrders.find(o => o.id === orderId);
  if (!orderObj) return;

  const cashEl = document.getElementById(`cash-${orderId}`);
  const upiEl = document.getElementById(`upi-${orderId}`);

  if (!cashEl || !upiEl) return;

  // 🔥 REMOVE OLD LISTENERS
  const newCash = cashEl.cloneNode(true);
  const newUpi = upiEl.cloneNode(true);

  cashEl.parentNode.replaceChild(newCash, cashEl);
  upiEl.parentNode.replaceChild(newUpi, upiEl);

  let activeField = null;

  newCash.addEventListener("focus", () => activeField = "cash");
  newUpi.addEventListener("focus", () => activeField = "upi");

  // =====================
  // 💵 CASH INPUT
  // =====================
  newCash.addEventListener("input", () => {

    const total = Number(orderObj.final_amount || orderObj.total_amount || 0);
    let cash = Number(newCash.value || 0);

    if (activeField !== "cash") return;

    if (cash > total) cash = total;
    if (cash < 0) cash = 0;

    const upi = Number((total - cash).toFixed(2));

    newCash.value = cash;
    newUpi.value = upi;

    orderObj.cash_amount = cash;
    orderObj.upi_amount = upi;
  });

  // =====================
  // 📱 UPI INPUT
  // =====================
  newUpi.addEventListener("input", () => {

    const total = Number(orderObj.final_amount || orderObj.total_amount || 0);
    let upi = Number(newUpi.value || 0);

    if (activeField !== "upi") return;

    if (upi > total) upi = total;
    if (upi < 0) upi = 0;

    const cash = Number((total - upi).toFixed(2));

    newUpi.value = upi;
    newCash.value = cash;

    orderObj.cash_amount = cash;
    orderObj.upi_amount = upi;
  });

  // =====================
  // 🔥 SAFE INITIAL SYNC (FIXED)
  // =====================
  const total = Number(orderObj.final_amount || orderObj.total_amount || 0);

  // 👉 ONLY set default if EMPTY
  if (!orderObj.cash_amount && !orderObj.upi_amount) {
    newCash.value = total;
    newUpi.value = 0;

    orderObj.cash_amount = total;
    orderObj.upi_amount = 0;
  } else {
    newCash.value = orderObj.cash_amount || 0;
    newUpi.value = orderObj.upi_amount || 0;
  }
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

    // =====================
    // 🔥 CRITICAL: RESET PRINT MEMORY
    // =====================
    if (res.reset_print_memory) {
      localStorage.removeItem("printedKOTs");
      localStorage.removeItem("printedKOTs_date");
    }

    shiftOpen = false;

    // =====================
    // 🔥 CLEAR UI STATE
    // =====================
    cart = [];
    renderCart();

    document.getElementById("paymentQueue").innerHTML = "";
    seenPaymentOrders.clear();

    // 🔥 also reset edit mode
    editingOrderId = null;

    // =====================
    // 📊 SUMMARY
    // =====================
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
      alert(res?.error || "Failed to open shift");
      return;
    }

    shiftOpen = true;

    // =====================
    // 🔥 OPTIONAL SAFETY RESET (GOOD PRACTICE)
    // =====================
    localStorage.removeItem("printedKOTs");
    localStorage.removeItem("printedKOTs_date");

    await loadMenu();
    await loadPaymentQueue();
    await loadTodaySales();

    alert("Shift Opened");
  }

  updateShiftButton();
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

async function loadDeliveryPartners() {
  const res = await api("/api/delivery-partners");

  deliveryPartners = res?.partners || [];

  console.log("DELIVERY PARTNERS:", deliveryPartners);

  const select = document.getElementById("deliveryPartner");
  if (!select) return;

  select.innerHTML = `
    <option value="">Select Delivery Partner</option>
  `;

  deliveryPartners.forEach(p => {
    select.innerHTML += `
      <option value="${p.id}">
        ${p.name}
      </option>
    `;
  });
}

async function loadTodaySales() {
  const today = new Date().toLocaleDateString("en-CA", {
    timeZone: "Asia/Kolkata"
  });

  const res = await api(`/api/reports?from=${today}&to=${today}`);
  if (!res || !res.summary) return;

  const total = res.summary.total_sales || 0;

  const el = document.getElementById("todaySales");
  if (el) el.innerText = total;

  lastSalesValue = total;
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

    // EMPTY STATE
    if (res.orders.length === 0) {

      container.innerHTML = `
        <div style="
          text-align:center;
          padding:30px;
          color:#777;
          border:1px dashed #333;
          border-radius:12px;
          margin-top:10px;
          font-size:14px;
        ">
          No bills yet
        </div>
      `;

      container.style.display = "block";
      icon.innerText = "▼";
      recentBillsVisible = true;
      return;
    }

    // DEDUPE
    const billMap = new Map();

    res.orders.forEach(order => {
      if (!billMap.has(order.bill_number)) {
        billMap.set(order.bill_number, order);
      }
    });

    const uniqueOrders = Array.from(billMap.values());

    // SORT LATEST FIRST
    uniqueOrders.sort(
      (a, b) =>
        new Date(b.paid_at) - new Date(a.paid_at)
    );

    // RENDER
    uniqueOrders.forEach((order, index) => {

      const isTop = index === 0;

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
        <div class="bill-card" style="
          border:1px solid ${isTop ? "#00ff88" : "#333"};
          border-radius:12px;
          padding:${isTop ? "16px" : "12px"};
          margin-bottom:10px;
          background:${isTop ? "#151515" : "#111"};
        ">

          <h3 style="
            margin-bottom:6px;
            font-size:${isTop ? "20px" : "16px"};
            color:${isTop ? "#00ff88" : "#fff"};
          ">
            ${order.bill_number}
          </h3>

          <div style="font-weight:bold;">
            Total: ₹${Number(order.total_amount).toFixed(2)}
          </div>

          <div style="
            color:#00ff88;
            margin-top:4px;
            margin-bottom:6px;
          ">
            ${order.payment_type || "Cash"}
          </div>

          <!-- ACTION BUTTONS -->
          <div style="
            display:flex;
            gap:6px;
            align-items:center;
            margin-top:4px;
            margin-bottom:6px;
          ">

            <button
              onclick="viewRecentBill(${order.id})"
              style="
                display:inline-block;
                padding:4px 8px;
                background:#2196f3;
                color:#fff;
                border:none;
                border-radius:6px;
                font-size:11px;
                font-weight:bold;
                cursor:pointer;
              "
            >
              📋 View Order
            </button>

            ${
              window.currentUser?.role === "admin"
                ? `
                  <button
                    onclick="openPaymentEdit(
                      ${order.id},
                      '${order.payment_type || "Cash"}',
                      ${order.total_amount}
                    )"
                    style="
                      display:inline-block;
                      padding:4px 8px;
                      background:#ffaa00;
                      color:#000;
                      border:none;
                      border-radius:6px;
                      font-size:11px;
                      font-weight:bold;
                      cursor:pointer;
                    "
                  >
                    💳 Change Payment
                  </button>
                `
                : ""
            }

          </div>

          <div style="
            font-size:11px;
            color:#777;
          ">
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

function openPaymentEdit(
  orderId,
  paymentType,
  totalAmount
){

  document.getElementById("paymentEditModal")
    .style.display = "flex";

  document.getElementById("editOrderId")
    .value = orderId;

  document.getElementById("editBillTotal")
    .value = totalAmount;

  document.getElementById("editPaymentType")
    .value = paymentType || "Cash";

  togglePaymentEditSplit();
}

function closePaymentEditModal(){

  const modal = document.getElementById("paymentEditModal");

  if(modal){
    modal.style.display = "none";
  }
}

function togglePaymentEditSplit() {

  const mode =
    document.getElementById("editPaymentType")?.value;

  const splitBox =
    document.getElementById("paymentEditSplit");

  if (!splitBox) {
    console.error("paymentEditSplit not found");
    return;
  }

  splitBox.style.display =
    mode === "Split"
      ? "block"
      : "none";
}

async function saveRecentBillPayment() {

  const orderId =
    document.getElementById("editOrderId").value;

  const total =
    Number(document.getElementById("editBillTotal").value);

  const paymentType =
    document.getElementById("editPaymentType").value;

  let cash = 0;
  let upi = 0;

  // =====================
  // CASH
  // =====================
  if (paymentType === "Cash") {
    cash = total;
  }

  // =====================
  // UPI
  // =====================
  else if (paymentType === "UPI") {
    upi = total;
  }

  // =====================
  // SPLIT
  // =====================
  else {

    cash = Number(
      document.getElementById("editCashAmount").value || 0
    );

    upi = Number(
      document.getElementById("editUpiAmount").value || 0
    );

    if ((cash + upi) !== total) {
      alert(
        `Split mismatch\nTotal ₹${total}\nEntered ₹${cash + upi}`
      );
      return;
    }
  }

  const res = await api(
    "/api/orders/change-payment-mode",
    "POST",
    {
      order_id: orderId,
      payment_type: paymentType,
      cash_amount: cash,
      upi_amount: upi
    }
  );

  if (!res?.success) {
    alert(res?.error || "Failed");
    return;
  }

  alert("✅ Payment mode updated");

  closePaymentEditModal();

  recentBillsVisible = false;
  toggleRecentBills();
}

async function viewRecentBill(orderId) {

  try {

    const res = await api(
      `/api/orders/${orderId}/items`
    );

    if (!res?.success) {

      alert(res?.error || "Order not found");
      return;

    }

    let html = "";

    (res.items || []).forEach(item => {

      html += `
        <div style="
          display:flex;
          justify-content:space-between;
          padding:8px 0;
          border-bottom:1px solid #333;
        ">
          <div>
            ${item.item_name}

            <div style="
              font-size:11px;
              color:#888;
            ">
              Qty: ${item.quantity}
            </div>
          </div>

          <div>
            ₹${(
              Number(item.price || 0) *
              Number(item.quantity || 0)
            ).toFixed(2)}
          </div>
        </div>
      `;

    });

    document.getElementById(
      "recentBillViewBody"
    ).innerHTML = html || `
      <div style="
        text-align:center;
        color:#777;
        padding:20px;
      ">
        No items found
      </div>
    `;

    document.getElementById(
      "recentBillViewModal"
    ).style.display = "flex";

  } catch (err) {

    console.error(err);

    alert("Failed to load order");

  }

}

function formatKOT(num) {
  let prefix = localStorage.getItem("location_code");

  // ✅ Take only first 3 letters before dash
  prefix = prefix.split("-")[0].substring(0, 3).toUpperCase();

  return `${prefix}-${String(num).padStart(4, "0")}`;
}

import { getBrand } from "/js/branding.js";

// =====================
// 🧾 PRINT BILL (FINAL)
// =====================
async function printBill(billNumber, kotNumber, finalAmount, order = {}) {

  // =====================
  // 🔥 GET BRAND (DYNAMIC)
  // =====================
  let brandData;
  try {
    brandData = await getBrand();
  } catch {
    brandData = {
      brand_name: localStorage.getItem("brand_name") || "FoodStop",
      logo_url: "/logo.png"
    };
  }

  const brand = brandData.brand_name || "FoodStop";
  const logoUrl = brandData.logo_url || "/logo.png";

  const gstEnabled = localStorage.getItem("gst_enabled") === "1";
  const gstRate = Number(localStorage.getItem("gst_rate") || 5);

  const items = order.items || [];

  // =====================
  // 🔥 ALIGNMENT FUNCTION
  // =====================
  function line(left, right) {
    const totalWidth = 32; // 58mm safe
    left = left.toString();
    right = right.toString();

    if (left.length + right.length >= totalWidth) {
      return left + " " + right;
    }

    return left + " ".repeat(totalWidth - left.length - right.length) + right;
  }

  // =====================
  // 🔥 ITEMS + SUBTOTAL
  // =====================
  let subtotal = 0;

  const itemsText = items.map(item => {
    const total = item.price * item.quantity;
    subtotal += total;

    return line(`${item.item_name} x${item.quantity}`, `₹${total}`);
  }).join("\n");

  // =====================
  // 🔥 GST LOGIC
  // =====================
  let gstAmount = 0;
  let finalTotal = finalAmount;

  if (gstEnabled) {
    gstAmount = (subtotal * gstRate) / 100;
    finalTotal = subtotal + gstAmount;
  }

  // =====================
  // 🔥 LOGO BLOCK (SAFE)
  // =====================
  const logoHTML = `
    <div style="text-align:center;">
      <img src="${logoUrl}" style="max-width:80px;" />
    </div>
  `;

  // =====================
  // 🖨 PRINT WINDOW
  // =====================
  const printWindow = window.open("", "", "width=320,height=600");

  printWindow.document.write(`
    <html>
      <head>
        <title>Bill</title>
        <style>
          body {
            font-family: monospace;
            white-space: pre;
            padding: 10px;
          }

          .center {
            text-align: center;
            display: block;
          }

          img {
            display: block;
            margin: 0 auto 5px auto;
          }
        </style>
      </head>
      <body>

${logoHTML}

<span class="center">${brand}</span>
<span class="center">Bill: ${billNumber}</span>
<span class="center">${new Date().toLocaleString()}</span>

----------------------------
${itemsText || "No items"}
----------------------------
${line("Subtotal", "₹" + subtotal)}
${gstEnabled ? line(`GST (${gstRate}%)`, "₹" + gstAmount.toFixed(0)) : ""}
----------------------------
${line("TOTAL", "₹" + finalTotal.toFixed(0))}
----------------------------

<span class="center">Thank You </span>

      </body>
    </html>
  `);

  printWindow.document.close();
  printWindow.focus();
  printWindow.print();
  printWindow.close();
}

// =====================
// 🍽 PRINT KOT (CLEAN)
// =====================
async function printKOT(kotNumber, items = [], isAddOn = false) {

  const brand = localStorage.getItem("brand_name") || "FoodStop";
  const now = new Date().toLocaleString();

  // =====================
  // ALIGNMENT
  // =====================
  function line(name, qty) {
    const totalWidth = 32;

    const left = name;
    const right = "x" + qty;

    if (left.length + right.length >= totalWidth) {
      return left + " " + right;
    }

    return left + " ".repeat(totalWidth - left.length - right.length) + right;
  }

  // =====================
  // ITEMS
  // =====================
  const itemsText = items.map(item => {
    return line(item.item_name, item.quantity);
  }).join("\n");

  // =====================
  // PRINT
  // =====================
  const printWindow = window.open("", "", "width=300,height=500");

  printWindow.document.write(`
    <html>
      <head>
        <title>KOT</title>
        <style>
          body {
            font-family: monospace;
            white-space: pre;
            padding: 10px;
            font-size: 14px;
          }

          .center {
            text-align: center;
            display: block;
            font-weight: bold;
          }

          .big {
            font-size: 18px;
          }
        </style>
      </head>
      <body>

<span class="center">${brand}</span>
<span class="center big">KOT: ${formatKOT(kotNumber)}</span>
<span class="center">${now}</span>

${isAddOn ? `
============================
        ADD-ON KOT
============================
` : ""}

----------------------------
${itemsText}
----------------------------

      </body>
    </html>
  `);

  printWindow.document.close();
  printWindow.focus();
  printWindow.print();
  printWindow.close();
}

// =====================
// 🔐 GENERATE DAILY PIN
// =====================
async function generateDailyPin(locationSecret){

  const today =
    new Date().toISOString().slice(0,10);

  const raw =
    locationSecret + today;

  const encoder =
    new TextEncoder();

  const data =
    encoder.encode(raw);

  const hashBuffer =
    await crypto.subtle.digest(
      "SHA-256",
      data
    );

  const hashArray =
    Array.from(
      new Uint8Array(hashBuffer)
    );

  const hashHex =
    hashArray
      .map(b =>
        b.toString(16).padStart(2,"0")
      )
      .join("");

  const numbers =
    hashHex.replace(/\D/g,"");

  return numbers.slice(0,4);
}

// =====================
// 🔐 SHOW STAFF PIN
// =====================
async function loadTodayPin(){

  try{

    const res =
      await api("/api/location/get");

    if(
      !res ||
      !res.location_secret
    ){
      return;
    }

    const pin =
      await generateDailyPin(
        res.location_secret
      );

    const el =
      document.getElementById(
        "todayPinValue"
      );

    if(el){
      el.innerText = pin;
    }

    console.log(
      "🔐 Today's PIN:",
      pin
    );

  }catch(e){

    console.error(
      "PIN LOAD ERROR:",
      e
    );
  }
}


async function updatePaymentMode(
  orderId,
  paymentType,
  cashAmount,
  upiAmount
) {

  const res = await api(
    "/api/orders/change-payment-mode",
    "POST",
    {
      order_id: orderId,
      payment_type: paymentType,
      cash_amount: cashAmount,
      upi_amount: upiAmount
    }
  );

  if (!res?.success) {
    alert(res?.error || "Update failed");
    return;
  }

  alert("✅ Payment mode updated");

  await loadPaymentQueue();
}


// =====================
// 🔥 GLOBAL EXPORTS (FIX)
// =====================
window.openCart = openCart;
window.closeCart = closeCart;
window.deleteOrder = deleteOrder;
window.removeOrderItem = removeOrderItem;
window.decreaseOrderItem = decreaseOrderItem;

window.addMoreItems = addMoreItems;
window.collectMoney = collectMoney;
window.finalizeOrder = finalizeOrder;

window.previewDiscount = previewDiscount;
window.formatRewardCode = formatRewardCode;
window.prefillPrefix = prefillPrefix;
window.filterPaymentQueue = filterPaymentQueue;
window.setOrderMode = setOrderMode;
window.toggleRecentBills = toggleRecentBills;

window.increaseItem = increaseItem;
window.decreaseItem = decreaseItem;
window.removeItem = removeItem;
window.printKOT = printKOT;
window.toggleSplit = toggleSplit;
window.splitOrder = splitOrder;
window.previewSplit = previewSplit;
window.handleOrderTypeChange = handleOrderTypeChange;

window.openPaymentEdit = openPaymentEdit;
window.closePaymentEditModal = closePaymentEditModal;
window.togglePaymentEditSplit = togglePaymentEditSplit;
window.saveRecentBillPayment = saveRecentBillPayment;
window.viewRecentBill = viewRecentBill;
window.deliveryPartners = deliveryPartners;
window.collectDeliveryPayment = collectDeliveryPayment;

window.openMobileOrder = openMobileOrder;
window.closeMobileOrder = closeMobileOrder;
