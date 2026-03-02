async function loadKOT() {

  updateTodayDate();

  // Always get today's full list
  const todayRes = await api("/api/orders/today");
  if (!todayRes || !todayRes.orders) return;

  const allTodayOrders = todayRes.orders;

  // Update TOTAL count (all statuses)
  document.getElementById("totalCount").innerText =
    allTodayOrders.length;

  // Count pending and ready separately
  const pendingCount =
    allTodayOrders.filter(o => o.status === "pending").length;

  const readyCount =
    allTodayOrders.filter(o => o.status === "ready").length;

  document.getElementById("pendingCount").innerText = pendingCount;
  document.getElementById("readyCount").innerText = readyCount;

  // Now filter for display
  let displayOrders = allTodayOrders;

  if (currentFilter === "pending") {
    displayOrders = allTodayOrders.filter(o => o.status === "pending");
  }

  if (currentFilter === "ready") {
    displayOrders = allTodayOrders.filter(o => o.status === "ready");
  }

  const div = document.getElementById("kotList");
  div.innerHTML = "";

  displayOrders.forEach(order => {

    const card = document.createElement("div");
    card.classList.add("kot-card");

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
