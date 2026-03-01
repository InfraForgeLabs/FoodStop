let cart = [];
let currentOrderId = null;

async function loadMenu() {
  const res = await api("/api/menu");
  const grid = document.getElementById("menuGrid");
  grid.innerHTML = "";

  res.items.forEach(item => {
    grid.innerHTML += `
      <div class="menu-card" onclick="addToCart(${item.id}, '${item.item_name}', ${item.price})">
        ${item.item_name}
        <br>
        ₹${item.price}
      </div>
    `;
  });
}

function addToCart(id, name, price) {
  cart.push({ id, name, price, qty: 1 });
  renderCart();
}

function renderCart() {
  const cartDiv = document.getElementById("cartList");
  cartDiv.innerHTML = "";

  cart.forEach(item => {
    cartDiv.innerHTML += `
      ${item.name} x${item.qty} - ₹${item.price}
      <br>
    `;
  });
}

async function generateKOT() {
  if (cart.length === 0) {
    alert("Cart empty");
    return;
  }

  const res = await api("/api/order/create", "POST", { items: cart });

  currentOrderId = res.orderId;

  document.getElementById("kotNumber").innerText = res.kot_number;
  document.getElementById("totalAmount").innerText = res.total;

  document.getElementById("paymentCard").classList.remove("hidden");
}

async function payOrder() {
  const paymentType = document.getElementById("paymentType").value;

  await api("/api/order/pay", "POST", {
    orderId: currentOrderId,
    paymentType
  });

  alert("Payment successful");

  cart = [];
  renderCart();
  document.getElementById("paymentCard").classList.add("hidden");
}

loadMenu();
