async function loadKOT() {
  const res = await api("/api/order/pending");
  document.getElementById("kotList").innerHTML =
    res.orders.map(o => `KOT #${o.kot_number}`).join("<br>");
}

setInterval(loadKOT, 3000);
loadKOT();
