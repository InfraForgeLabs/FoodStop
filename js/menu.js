let finalRecipes = [];

// =====================
// LOAD FINAL RECIPES INTO DROPDOWN
// =====================
async function loadRecipeOptions() {

  const res = await api("/api/production/recipes?type=final");
  if (!res || !res.recipes) return;

  finalRecipes = res.recipes;

  const select = document.getElementById("menuRecipeSelect");

  select.innerHTML = `<option value="">-- Select Recipe (Optional) --</option>`;

  finalRecipes.forEach(r => {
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

    const recipeName =
      finalRecipes.find(r => Number(r.id) === Number(item.recipe_id))?.name
      || "Not Linked";

    list.innerHTML += `
      <div class="menu-card">
        <strong>${item.item_name}</strong> - ₹${item.price}
        <br>
        Recipe: ${recipeName}
      </div>
    `;
  });
}


// =====================
// ADD MENU ITEM
// =====================
async function addMenuItem() {

  const name = document.getElementById("itemName").value.trim();
  const price = parseFloat(document.getElementById("itemPrice").value);
  const recipeId = document.getElementById("menuRecipeSelect").value;

  if (!name || isNaN(price)) {
    alert("Valid item name and price required");
    return;
  }

  const res = await api("/api/menu/add", "POST", {
    name,
    price,
    recipe_id: recipeId ? Number(recipeId) : null
  });

  if (!res || !res.success) {
    alert("Failed to add item");
    return;
  }

  document.getElementById("itemName").value = "";
  document.getElementById("itemPrice").value = "";
  document.getElementById("menuRecipeSelect").value = "";

  await loadMenu();
}


// =====================
// INIT
// =====================
(async function() {
  await loadRecipeOptions();
  await loadMenu();
})();
