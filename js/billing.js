document.addEventListener("DOMContentLoaded", async () => {

  console.log("Billing page loaded");

  const token = localStorage.getItem("token");

  if (!token) {
    alert("No token found. Please login first.");
    return;   // STOP. DO NOT REDIRECT.
  }

  document.getElementById("btnLogout").addEventListener("click", () => {
    localStorage.removeItem("token");
    window.location.href = "/admin-login.html";
  });

  await loadMenu();
});

async function loadMenu() {

  console.log("Fetching menu...");

  const res = await api("/api/menu");

  console.log("Menu response:", res);

  if (!res || !res.items) {
    alert("Failed to load menu");
    return;
  }

  const grid = document.getElementById("menuGrid");
  grid.innerHTML = "";

  res.items.forEach(item => {

    const div = document.createElement("div");
    div.innerHTML = `${item.item_name} - ₹${item.price}`;

    grid.appendChild(div);
  });
}
