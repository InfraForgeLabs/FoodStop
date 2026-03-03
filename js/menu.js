let finalRecipes = [];
let editingItemId = null;

// =====================
// LOAD FINAL RECIPES INTO DROPDOWN
// =====================
async function loadRecipeOptions() {

  const res = await api("/api/production/recipes?type=final");

  if (!res || !res.recipes) {
    console.error("Failed to load recipes");
    return;
  }

  finalRecipes = res.recipes;

  const select = document.getElementById("menuRecipeSelect");
  if (!select) return;

  const options = finalRecipes.map(r =>
    `<option value="${r.id}">${r.name}</option>`
  ).join("");

  select.innerHTML = `
    <option value="">-- Select Recipe (Optional) --</option>
    ${options}
  `;
}


// =====================
// LOAD MENU
// =====================
async function loadMenu() {

  const res = await api("/api/menu");
  const list = document.getElementById("menuList");

  if (!list) return;
  list.innerHTML = "";

  if (!res || !res.items) {
    console.error("Failed to load menu");
    return;
  }

  res.items.forEach(item => {

    const recipeName =
      finalRecipes.find(r => Number(r.id) === Number(item.recipe_id))?.name
      || "Not Linked";

    const cost = Number(item.cost_per_unit || 0);
    const margin = Number(item.margin || 0);
    const marginPercent = Number(item.margin_percent || 0);

    const marginColor =
      margin > 0 ? "#00e676" :
      margin < 0 ? "#ff5252" :
      "#bbb";

    // 🔥 Prevent quote breaking in edit button
    const safeName = item.item_name.replace(/'/g, "\\'");

    list.innerHTML += `
      <div class="menu-card">
        <div id="view-${item.id}">
          <strong>${item.item_name}</strong> - ₹${item.price}
          <br>
          Cost: ₹${cost.toFixed(2)}
          <br>
          Margin:
          <span style="color:${marginColor}; font-weight:bold;">
            ₹${margin.toFixed(2)} (${marginPercent}%)
          </span>
          <br>
          Recipe: ${recipeName}
          <br><br>

          <button onclick="startEdit(${item.id})">
            Edit
          </button>

          <button onclick="deleteMenuItem(${item.id})" style="color:red;">
            Delete
          </button>
        </div>

        <div id="edit-${item.id}" style="display:none;">
          <input type="text"
                 id="editName-${item.id}"
                 value="${safeName}" />

          <input type="number"
                 id="editPrice-${item.id}"
                 value="${item.price}" />

          <select id="editRecipe-${item.id}">
            <option value="">-- Select Recipe --</option>
            ${finalRecipes.map(r => `
              <option value="${r.id}"
                ${Number(r.id) === Number(item.recipe_id) ? "selected" : ""}>
                ${r.name}
              </option>
            `).join("")}
          </select>

          <br><br>
          <button onclick="saveEdit(${item.id})">Save</button>
          <button onclick="cancelEdit(${item.id})">Cancel</button>
        </div>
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

  await loadRecipeOptions();
  await loadMenu();
}


// =====================
// START EDIT
// =====================
function startEdit(id) {
  document.getElementById(`view-${id}`).style.display = "none";
  document.getElementById(`edit-${id}`).style.display = "block";
}


// =====================
// CANCEL EDIT
// =====================
function cancelEdit(id) {
  document.getElementById(`view-${id}`).style.display = "block";
  document.getElementById(`edit-${id}`).style.display = "none";
}


// =====================
// SAVE EDIT
// =====================
async function saveEdit(id) {

  const name = document.getElementById(`editName-${id}`).value.trim();
  const price = parseFloat(document.getElementById(`editPrice-${id}`).value);
  const recipeId = document.getElementById(`editRecipe-${id}`).value;

  if (!name || isNaN(price)) {
    alert("Valid name and price required");
    return;
  }

  const res = await api("/api/menu/update", "POST", {
    id,
    name,
    price,
    recipe_id: recipeId ? Number(recipeId) : null
  });

  if (!res || !res.success) {
    alert("Failed to update");
    return;
  }

  await loadMenu();
}


// =====================
// DELETE MENU ITEM
// =====================
async function deleteMenuItem(id) {

  if (!confirm("Are you sure you want to delete this item?")) return;

  const res = await api("/api/menu/delete", "POST", { id });

  if (!res || !res.success) {
    alert("Failed to delete");
    return;
  }

  await loadMenu();
}


// =====================
// INIT
// =====================
(async function() {
  await loadRecipeOptions();
  await loadMenu();
})();
