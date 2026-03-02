// ==========================================
// FILE LOAD CHECK
// ==========================================
console.log("🔥 KOT JS FILE LOADED");

// ==========================================
// GLOBALS
// ==========================================
let currentFilter = "pending";
let printedOrders = new Set();


// ==========================================
// INIT
// ==========================================
document.addEventListener("DOMContentLoaded", () => {
  console.log("✅ DOM READY");
  updateTodayDate();
  loadKOT();
  setInterval(loadKOT, 5000);
});


// ==========================================
// UPDATE TODAY DATE (IST)
// ==========================================
function updateTodayDate() {
  const now = new Date();
  const formatted = now.toLocaleDateString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "2-digit",
    year: "numeric"
  });

  document.getElementById("todayDate").innerText =
    `Today: ${formatted}`;
}


// ==========================================
// FILTER
// ==========================================
function setFilter(type) {
  currentFilter = type;

  document.querySelectorAll(".queue-box").forEach(el =>
    el.classList.remove("active-filter")
  );

  document.getElementById(`filter-${type === "today" ? "total" : type}`)
    .classList.add("active-filter");

  loadKOT();
}


// ==========================================
// LOAD KOT DATA
// ==========================================
async function loadKOT() {

  console.log("📡 Loading Orders...");

  const todayRes = await api("/api/orders/today");

  if (!todayRes || !todayRes.orders) return;

  const allTodayOrders = todayRes.orders;

  // COUNTS
  document.getElementById("totalCount").innerText =
    allTodayOrders.length;

  const pendingCount =
    allTodayOrders.filter(o => o.status === "pending").length;

  const readyCount =
    allTodayOrders.filter(o => o.status === "ready").length;

  document.getElementById("pendingCount").innerText = pendingCount;
  document.getElementById("readyCount").innerText = readyCount;

  // FILTER
  let displayOrders = allTodayOrders;

  if (currentFilter === "pending") {
    displayOrders = allTodayOrders.filter(o => o.status === "pending");
  }

  if (currentFilter === "ready") {
    displayOrders = allTodayOrders.filter(o => o.status === "ready");
  }

  const div = document.getElementById("kotList");
  div.innerHTML = "";

  if (displayOrders.length === 0) {
    div.innerHTML =
      "<p style='text-align:center;color:#888;'>No orders</p>";
    return;
  }

  displayOrders.forEach(order => {

    const card = document.createElement("div");

    const orderTime = new Date(order.created_at + "Z")
      .toLocaleString("en-IN", {
        timeZone: "Asia/Kolkata",
        hour: "2-digit",
        minute: "2-digit",
        hour12: true
      });

    const itemsHtml = (order.items || []).map(item => `
      <div style="
        display:flex;
        justify-content:space-between;
        padding:4px 0;
        font-size:15px;
      ">
        <span>${item.item_name}</span>
        <strong>x${item.quantity}</strong>
      </div>
    `).join("");

    card.innerHTML = `
      <div style="
        background: linear-gradient(135deg,#14142b,#1e1e3f);
        border-radius:16px;
        padding:20px;
        margin-bottom:20px;
        box-shadow:0 10px 30px rgba(0,0,0,0.4);
      ">

        <div style="display:flex; justify-content:space-between;">
          <h3 style="margin:0;">
            KOT #${order.kot_number}
          </h3>
          <small>${orderTime}</small>
        </div>

        <hr style="opacity:0.1; margin:12px 0;">

        ${itemsHtml}

        <hr style="opacity:0.1; margin:12px 0;">

        <div style="display:flex; justify-content:space-between; align-items:center;">
          <strong style="font-size:16px;">
            ₹${order.total_amount}
          </strong>

          ${order.status === "pending" ? `
            <button onclick="markReady(${order.id})"
              style="
                background:linear-gradient(90deg,#00c853,#64dd17);
                border:none;
                padding:8px 14px;
                border-radius:8px;
                cursor:pointer;
                font-weight:bold;
              ">
              ✓ Mark Ready
            </button>
          ` : `
            <span style="color:#00e676;font-weight:bold;">
              ✓ Ready
            </span>
          `}
        </div>

      </div>
    `;

    div.appendChild(card);
  });
}


// ==========================================
// MARK READY
// ==========================================
async function markReady(orderId) {

  await api(
    "/api/orders/mark-ready",
    "POST",
    { order_id: orderId }
  );

  loadKOT();
}


// ==========================================
// PRINT
// ==========================================
function manualPrint(orderId) {
  window.print();
}
