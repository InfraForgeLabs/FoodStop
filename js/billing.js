let cart = [];

function addItem() {
  const name = itemName.value;
  const qty = parseInt(qty.value);
  const price = parseFloat(price.value);

  cart.push({ name, qty, price });
  renderCart();
}

function renderCart() {
  cartDiv = document.getElementById("cart");
  cartDiv.innerHTML = cart.map(i =>
    `${i.name} x${i.qty} - ₹${i.price}`
  ).join("<br>");
}

async function generateKOT() {
  const paymentType = document.getElementById("paymentType").value;

  if (!paymentType) {
    alert("Select payment type");
    return;
  }

  const res = await api("/api/order/create", "POST", { items: cart });

  if (res.success) {
    alert("KOT Generated");
    cart = [];
    renderCart();
  }
}
