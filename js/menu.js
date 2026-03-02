// =====================
// LOAD RECIPES INTO DROPDOWN
// =====================
async function loadRecipeOptions() {

  const res = await api("/api/production/recipes");
  if (!res || !res.recipes) return;

  const select = document.getElementById("menuRecipeSelect");

  select.innerHTML = `<option value="">-- Select Recipe (Optional) --</option>`;

  res.recipes.forEach(r => {
    select.innerHTML += `
      <option value="${r.id}">
        ${r.name}
      </option>
    `;
  });
}

// =====================
// LOAD MENU
// =====================
async function loadMenu() {

  const res = await api("/api/menu");
  const list = document.getElementById("menuList");
  list.innerHTML = "";

  if (!res || !res.items) return;

  res.items.forEach(item => {

    list.innerHTML += `
      <div class="menu-card">
        <strong>${item.item_name}</strong> - ₹${item.price}
        <br>
        Recipe: ${item.recipe_id ? item.recipe_id : "Not Linked"}
      </div>
    `;
  });
}

// =====================
// ADD MENU ITEM
// =====================
async function addMenuItem() {

  const name = document.getElementById("itemName").value.trim();
  const price = document.getElementById("itemPrice").value.trim();
  const recipeId = document.getElementById("menuRecipeSelect").value;

  if (!name || !price) {
    alert("Item name and price required");
    return;
  }

  await api("/api/menu/add", "POST", {
    name,
    price,
    recipe_id: recipeId || null
  });

  document.getElementById("itemName").value = "";
  document.getElementById("itemPrice").value = "";
  document.getElementById("menuRecipeSelect").value = "";

  loadMenu();
}

// INIT
loadRecipeOptions();
loadMenu();
