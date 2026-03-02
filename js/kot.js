async function loadKOT() {

  const res = await api("/api/orders/pending");

  if (!res || !res.orders) return;

  const div = document.getElementById("kotList");
  div.innerHTML = "";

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
      <button onclick="markReady(${order.id})">
        Mark Ready
      </button>
    `;

    div.appendChild(card);
  });
}

async function markReady(orderId) {

  await api("/api/orders/ready", "POST", {
    order_id: orderId
  });

  loadKOT();
}

// Auto refresh every 3 seconds
setInterval(loadKOT, 3000);
loadKOT();
