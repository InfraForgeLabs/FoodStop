let printedOrders = new Set();
let currentFilter = "pending"; // default filter

// =====================
// INITIAL LOAD
// =====================
document.addEventListener("DOMContentLoaded", () => {
  updateTodayDate();
  loadKOT();
  setInterval(loadKOT, 3000);
});

// =====================
// UPDATE TODAY DATE
// =====================
function updateTodayDate() {
  const now = new Date();
  document.getElementById("todayDate").innerText =
    now.toLocaleDateString() + " | " + now.toLocaleTimeString();
}

// =====================
// SET FILTER
// =====================
function setFilter(type) {
  currentFilter = type;

  // remove active class
  document.getElementById("filter-pending").classList.remove("active-filter");
  document.getElementById("filter-ready").classList.remove("active-filter");
  document.getElementById("filter-total").classList.remove("active-filter");

  // add active to selected
  document.getElementById(`filter-${type}`).classList.add("active-filter");

  loadKOT();
}

// =====================
// LOAD KOT BASED ON FILTER
// =====================
async function loadKOT() {

  updateTodayDate();

  let endpoint = "/api/orders/pending";

  if (currentFilter === "ready") {
    endpoint = "/api/orders/ready";
  }

  if (currentFilter === "today") {
    endpoint = "/api/orders/today";
  }

  const res = await api(endpoint);
  if (!res || !res.orders) return;

  const div = document.getElementById("kotList");
  div.innerHTML = "";

  // Update counts
  if (currentFilter === "pending") {
    document.getElementById("pendingCount").innerText = res.orders.length;
  }

  if (currentFilter === "ready") {
    document.getElementById("readyCount").innerText = res.orders.length;
  }

  if (currentFilter === "today") {
    document.getElementById("totalCount").innerText = res.orders.length;
  }

  // Always update total count separately
  const totalRes = await api("/api/orders/today");
  if (totalRes?.orders) {
    document.getElementById("totalCount").innerText =
      totalRes.orders.length;
  }

  res.orders.forEach(order => {

    const card = document.createElement("div");
    card.classList.add("kot-card");

    const orderTime = new Date(order.created_at).toLocaleTimeString();

    let itemsHTML = "";
    if (order.items) {
      order.items.forEach(item => {
        itemsHTML += `
          <div>
            ${item.item_name} x ${item.quantity}
          </div>
        `;
      });
    }

    card.innerHTML = `
      <h3>
        KOT #${order.kot_number}
        <small style="font-size:12px;">(${orderTime})</small>
      </h3>

      <div><strong>Total: ₹${order.total_amount}</strong></div>

      ${itemsHTML}

      <div style="margin-top:10px;">
        ${order.status === "pending" ? `
          <button onclick="manualPrint(${order.id})">🖨 Print</button>
          <button onclick="markReady(${order.id})">✅ Mark Ready</button>
        ` : ""}
      </div>
    `;

    div.appendChild(card);

    // AUTO PRINT for pending only
    if (
      currentFilter === "pending" &&
      localStorage.getItem("autoPrint") === "true" &&
      !printedOrders.has(order.id)
    ) {
      autoPrint(order);
      printedOrders.add(order.id);
    }
  });
}

// =====================
// MARK READY
// =====================
async function markReady(orderId) {

  await api("/api/orders/mark-ready", "POST", {
    order_id: orderId
  });

  loadKOT();
}

// =====================
// AUTO PRINT
// =====================
function autoPrint(order) {
  try {
    printKOTContent(order);
  } catch {
    console.log("Printer not available.");
  }
}

// =====================
// MANUAL PRINT
// =====================
async function manualPrint(orderId) {

  const res = await api("/api/orders/pending");
  if (!res || !res.orders) return;

  const order = res.orders.find(o => o.id === orderId);
  if (!order) return;

  printKOTContent(order);
}

// =====================
// PRINT CONTENT
// =====================
function printKOTContent(order) {

  const w = window.open("", "", "width=300,height=600");

  let content = `
    <div style="font-family:monospace;font-size:14px;">
      <center><strong>FoodStop</strong></center>
      <hr>
      KOT #${order.kot_number}
      <br>
      ${new Date(order.created_at).toLocaleString()}
      <hr>
  `;

  if (order.items) {
    order.items.forEach(item => {
      content += `
        <div>
          ${item.item_name} x ${item.quantity}
        </div>
      `;
    });
  }

  content += `
      <hr>
      Total: ₹${order.total_amount}
      <hr>
    </div>
  `;

  w.document.write(content);
  w.document.close();

  setTimeout(() => {
    w.print();
    w.close();
  }, 300);
}
