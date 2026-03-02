document.addEventListener("DOMContentLoaded", async () => {
  await loadMenu();
});

// =====================
// Load Menu
// =====================
async function loadMenu() {

  const res = await api("/api/menu");

  if (!res) {
    localStorage.removeItem("token");
    window.location.href = "/admin-login.html";
    return;
  }

  if (!res.items) {
    console.log("No menu items found");
    return;
  }

  const grid = document.getElementById("menuGrid");
  grid.innerHTML = "";

  res.items.forEach(item => {

    const div = document.createElement("div");
    div.classList.add("menu-item");

    div.innerHTML = `
      <strong>${item.item_name}</strong>
      <br>
      ₹${item.price}
    `;

    // Add to cart click
    div.addEventListener("click", () => {
      addToCart(item);
    });

    grid.appendChild(div);
  });
}

// =====================
// Cart Logic
// =====================
let cart = [];

function addToCart(item) {
  cart.push(item);
  renderCart();
}

function renderCart() {

  const cartList = document.getElementById("cartList");
  cartList.innerHTML = "";

  cart.forEach((item, index) => {
    const div = document.createElement("div");
    div.innerHTML = `${item.item_name} - ₹${item.price}`;
    cartList.appendChild(div);
  });
}
