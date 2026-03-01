async function loadMenu() {
  const res = await api("/api/menu");
  const list = document.getElementById("menuList");
  list.innerHTML = "";

  res.items.forEach(item => {
    list.innerHTML += `
      <div class="menu-card">
        ${item.item_name} - ₹${item.price}
      </div>
    `;
  });
}

async function addMenuItem() {
  const name = document.getElementById("itemName").value;
  const price = document.getElementById("itemPrice").value;

  await api("/api/menu/add", "POST", { name, price });

  loadMenu();
}

loadMenu();
