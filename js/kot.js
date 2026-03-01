async function loadKOT() {
  const res = await api("/api/order/pending");

  const div = document.getElementById("kotList");
  div.innerHTML = "";

  res.orders.forEach(order => {
    div.innerHTML += `
      <div class="kot-card">
        KOT #${order.kot_number}
      </div>
    `;
  });
}

setInterval(loadKOT, 3000);
loadKOT();
