let printedOrders = new Set();

// =====================
// LOAD KOT (Pending)
// =====================
async function loadKOT() {

  const res = await api("/api/orders/pending");
  if (!res || !res.orders) return;

  const div = document.getElementById("kotList");
  div.innerHTML = "";

  // Update pending counter
  document.getElementById("pendingCount").innerText =
    res.orders.length;

  res.orders.forEach(order => {

    const card = document.createElement("div");
    card.classList.add("kot-card");

    let itemsHTML = "";

    order.items.forEach(item => {
      itemsHTML += `
        <div>
          ${item.item_name} x ${item.quantity}
        </div>
      `;
    });

    card.innerHTML = `
      <h3>KOT #${order.kot_number}</h3>
      ${itemsHTML}
      <div style="margin-top:10px;">
        <button onclick="manualPrint(${order.id})">
          🖨 Print
        </button>
        <button onclick="markReady(${order.id})">
          ✅ Mark Ready
        </button>
      </div>
    `;

    div.appendChild(card);

    // 🔥 AUTO PRINT IF ENABLED
    if (
      localStorage.getItem("autoPrint") === "true" &&
      !printedOrders.has(order.id)
    ) {
      autoPrint(order);
      printedOrders.add(order.id);
    }
  });

  loadReadyCount();
}

// =====================
// LOAD READY COUNT
// =====================
async function loadReadyCount() {

  const res = await api("/api/orders/ready");
  if (!res || !res.orders) return;

  document.getElementById("readyCount").innerText =
    res.orders.length;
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
      <hr>
  `;

  order.items.forEach(item => {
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
// AUTO REFRESH EVERY 3s
// =====================
setInterval(loadKOT, 3000);
loadKOT();
