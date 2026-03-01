let cart = [];
let currentOrderId = null;

async function init() {
  console.log("Billing page loaded");
  console.log("Token value:", localStorage.getItem("token"));
  loadMenu();
}

async function loadMenu() {
  const res = await api("/api/menu", "GET");

  if (!res.items) {
    console.log("Menu failed", res);
    return;
  }

  const grid = document.getElementById("menuGrid");
  grid.innerHTML = "";

  res.items.forEach(item => {
    grid.innerHTML += `
      <div class="menu-card">
        ${item.item_name}<br>₹${item.price}
      </div>
    `;
  });
}

init();
