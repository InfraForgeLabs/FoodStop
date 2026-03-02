async function loadKOT() {

  const res = await api("/api/orders/pending");
  if (!res || !res.orders) return;

  const div = document.getElementById("kotList");
  div.innerHTML = "";

  // Update queue count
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
        <button onclick="printKOT(${order.id})">
          🖨 Print
        </button>
        <button onclick="markReady(${order.id})">
          ✅ Mark Ready
        </button>
      </div>
    `;

    div.appendChild(card);
  });

  loadReadyCount();
}

async function loadReadyCount() {

  const res = await api("/api/orders/ready");
  if (!res || !res.orders) return;

  document.getElementById("readyCount").innerText =
    res.orders.length;
}

async function markReady(orderId) {

  await api("/api/orders/mark-ready", "POST", {
    order_id: orderId
  });

  loadKOT();
}
