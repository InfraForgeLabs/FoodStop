let cart = [];
let currentOrderId = null;
let savedLat = null;
let savedLng = null;

// ==========================
// LOAD MENU + CHECK LOCATION
// ==========================
async function init() {
  await loadSavedLocation();
  checkRadius();
  loadMenu();
}

// ==========================
// LOAD SAVED LOCATION
// ==========================
async function loadSavedLocation() {
  const res = await api("/api/location/get", "GET");

  if (res.unauthorized) {
    localStorage.removeItem("token");
    window.location.href = "admin-login.html";
    return;
  }

  if (res.success) {
    savedLat = parseFloat(res.latitude);
    savedLng = parseFloat(res.longitude);
  }
}

// ==========================
// CHECK 50M RADIUS
// ==========================
function checkRadius() {

  if (!navigator.geolocation || !savedLat || !savedLng) {
    return;
  }

  navigator.geolocation.getCurrentPosition(
    function(position) {

      const currentLat = position.coords.latitude;
      const currentLng = position.coords.longitude;

      const distance = getDistanceMeters(
        savedLat,
        savedLng,
        currentLat,
        currentLng
      );

      if (distance > 50) {
        alert(
          "⚠️ Warning: Cart is outside 50m radius of saved location.\n\nDistance: " +
          Math.round(distance) + " meters"
        );
      }

    },
    function() {
      console.log("Location permission denied");
    }
  );
}

// ==========================
// HAVERSINE DISTANCE
// ==========================
function getDistanceMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000; // Earth radius in meters
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * Math.PI / 180) *
    Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLon / 2) *
    Math.sin(dLon / 2);

  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return R * c;
}

// ==========================
// LOAD MENU
// ==========================
async function loadMenu() {
  const res = await api("/api/menu", "GET");

  if (res.unauthorized) {
    localStorage.removeItem("token");
    window.location.href = "admin-login.html";
    return;
  }

  if (!res.items) {
    console.log("Menu load failed");
    return;
  }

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

// ==========================
// ADD TO CART
// ==========================
function addToCart(id, name, price) {

  const existing = cart.find(i => i.id === id);

  if (existing) {
    existing.qty += 1;
  } else {
    cart.push({ id, name, price, qty: 1 });
  }

  renderCart();
}

// ==========================
// RENDER CART
// ==========================
function renderCart() {
  const cartDiv = document.getElementById("cartList");
  cartDiv.innerHTML = "";

  let total = 0;

  cart.forEach(item => {
    total += item.price * item.qty;

    cartDiv.innerHTML += `
      ${item.name} x${item.qty} - ₹${item.price * item.qty}
      <br>
    `;
  });

  document.getElementById("cartTotal").innerText = total;
}

// ==========================
// GENERATE KOT
// ==========================
async function generateKOT() {

  if (cart.length === 0) {
    alert("Cart empty");
    return;
  }

  const res = await api("/api/order/create", "POST", { items: cart });

  if (res.unauthorized) {
    localStorage.removeItem("token");
    window.location.href = "admin-login.html";
    return;
  }

  if (!res.orderId) {
    alert("Failed to create order");
    return;
  }

  currentOrderId = res.orderId;

  document.getElementById("kotNumber").innerText = res.kot_number;
  document.getElementById("totalAmount").innerText = res.total;

  document.getElementById("paymentCard").classList.remove("hidden");
}

// ==========================
// PAY ORDER
// ==========================
async function payOrder() {

  if (!currentOrderId) {
    alert("No active order");
    return;
  }

  const paymentType = document.getElementById("paymentType").value;

  const res = await api("/api/order/pay", "POST", {
    orderId: currentOrderId,
    paymentType
  });

  if (res.unauthorized) {
    localStorage.removeItem("token");
    window.location.href = "admin-login.html";
    return;
  }

  if (!res.success) {
    alert("Payment failed");
    return;
  }

  alert("Payment successful");

  cart = [];
  currentOrderId = null;
  renderCart();

  document.getElementById("paymentCard").classList.add("hidden");
}

// ==========================
// INIT
// ==========================
init();
