// ==========================================
// 🔥 FILE LOAD CHECK
// ==========================================
console.log("🔥🔥🔥 KOT JS FILE LOADED 🔥🔥🔥");


// ==========================================
// GLOBALS
// ==========================================
let currentFilter = "pending";
let printedOrders = new Set();


// ==========================================
// INIT
// ==========================================
document.addEventListener("DOMContentLoaded", () => {
  console.log("✅ DOM CONTENT LOADED");
  console.log("Current Filter:", currentFilter);

  loadKOT();
  setInterval(loadKOT, 5000);
});


// ==========================================
// FILTER BUTTON HANDLER
// ==========================================
function setFilter(type) {
  console.log("Filter changed to:", type);
  currentFilter = type;
  loadKOT();
}


// ==========================================
// LOAD KOT DATA
// ==========================================
async function loadKOT() {

  console.log("🚀 loadKOT() RUNNING");

  try {

    if (typeof api !== "function") {
      console.error("❌ API function NOT FOUND");
      return;
    }

    console.log("📡 Calling /api/orders/today ...");

    const todayRes = await api("/api/orders/today");

    console.log("📥 API Response:", todayRes);

    if (!todayRes || !todayRes.orders) {
      console.warn("⚠ No orders returned");
      return;
    }

    const allTodayOrders = todayRes.orders;

    console.log("📊 Orders Count:", allTodayOrders.length);

    // TOTAL
    document.getElementById("totalCount").innerText =
      allTodayOrders.length;

    // COUNT BY STATUS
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
      div.innerHTML = "<p style='text-align:center;'>No orders found</p>";
      return;
    }

    displayOrders.forEach(order => {

      const card = document.createElement("div");
      card.classList.add("kot-card");

      // IST TIME
      const orderTime = new Date(order.created_at + "Z")
        .toLocaleString("en-IN", {
          timeZone: "Asia/Kolkata",
          day: "2-digit",
          month: "2-digit",
          year: "numeric",
          hour: "2-digit",
          minute: "2-digit",
          hour12: true
        });

      card.innerHTML = `
        <h3>
          KOT #${order.kot_number}
          <small style="font-size:12px;">(${orderTime})</small>
        </h3>

        <div><strong>Total: ₹${order.total_amount}</strong></div>

        <div style="margin-top:10px;">
          ${order.status === "pending" ? `
            <button onclick="manualPrint(${order.id})">🖨 Print</button>
            <button onclick="markReady(${order.id})">✅ Mark Ready</button>
          ` : ""}
        </div>
      `;

      div.appendChild(card);
    });

  } catch (err) {
    console.error("❌ ERROR inside loadKOT:", err);
  }
}


// ==========================================
// MARK READY
// ==========================================
async function markReady(orderId) {
  console.log("Mark Ready clicked:", orderId);

  try {
    await api("/api/orders/mark-ready", {
      method: "POST",
      body: JSON.stringify({ order_id: orderId })
    });

    loadKOT();
  } catch (err) {
    console.error("❌ Error marking ready:", err);
  }
}


// ==========================================
// MANUAL PRINT
// ==========================================
function manualPrint(orderId) {
  console.log("Printing order:", orderId);
  window.print();
}
