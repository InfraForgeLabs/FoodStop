
let finalRecipes = [];
let menuItems = [];
let comboItems = [];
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
// + COMBO SUPPORT
// + ADD-ON DISPLAY
// + ADD-ON EDITING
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

  // Keep all menu items
  menuItems = res.items;


  // =====================
  // AVAILABLE ADD-ONS
  // =====================

  const availableAddons =
    res.items.filter(item =>
      item.section === "Add-ons" &&
      Number(item.is_active) === 1
    );


  // =====================
  // RENDER ITEMS
  // =====================

  res.items.forEach(item => {

    const recipeName =
      finalRecipes.find(
        r =>
          Number(r.id) ===
          Number(item.recipe_id)
      )?.name || "Not Linked";


    const cost =
      Number(item.cost_per_unit || 0);

    const margin =
      Number(item.margin || 0);

    const marginPercent =
      Number(item.margin_percent || 0);


    const marginColor =
      margin > 0
        ? "#00e676"
        : margin < 0
          ? "#ff5252"
          : "#bbb";


    const safeName =
      item.item_name
        .replace(/"/g, "&quot;");


    // =====================
    // PARSE ADD-ONS
    // =====================

    let addonIds = [];

    if (Array.isArray(item.addon_items)) {

      addonIds =
        item.addon_items
          .map(a =>
            typeof a === "object"
              ? Number(a.id)
              : Number(a)
          )
          .filter(Boolean);

    } else if (item.addon_items) {

      try {

        const parsed =
          JSON.parse(item.addon_items);

        if (Array.isArray(parsed)) {

          addonIds =
            parsed
              .map(a =>
                typeof a === "object"
                  ? Number(a.id)
                  : Number(a)
              )
              .filter(Boolean);

        }

      } catch {

        addonIds = [];

      }

    }


    // =====================
    // ADD-ON DISPLAY
    // =====================

    let addonDisplay = "";

    if (
      item.section !== "Add-ons" &&
      addonIds.length > 0
    ) {

      const selectedAddons =
        availableAddons.filter(
          addon =>
            addonIds.includes(
              Number(addon.id)
            )
        );


      addonDisplay = `
        <div style="
          margin-top:10px;
          padding:8px;
          background:#1b2421;
          border-left:3px solid #00d9a5;
          border-radius:6px;
          font-size:12px;
        ">

          <div style="
            color:#00d9a5;
            font-weight:bold;
            margin-bottom:5px;
          ">
            Add-ons
          </div>

          ${
            selectedAddons.length
              ? selectedAddons
                  .map(addon => `
                    <div style="
                      color:#ccc;
                      margin:3px 0;
                    ">
                      + ${addon.item_name}
                      <span style="
                        color:#888;
                        margin-left:5px;
                      ">
                        ₹${Number(
                          addon.price || 0
                        ).toFixed(2)}
                      </span>
                    </div>
                  `)
                  .join("")
              : `
                <span style="color:#777;">
                  No add-ons selected
                </span>
              `
          }

        </div>
      `;

    }


    // =====================
    // COMBO DISPLAY
    // =====================

    let comboDisplay = "";

    if (item.combo_items) {

      try {

        const comboIds =
          Array.isArray(item.combo_items)
            ? item.combo_items
            : JSON.parse(
                item.combo_items
              );


        const comboNames =
          comboIds.map(id => {

            const found =
              menuItems.find(
                m =>
                  Number(m.id) ===
                  Number(
                    typeof id === "object"
                      ? id.id
                      : id
                  )
              );

            return found
              ? found.item_name
              : `Item ${id}`;

          });


        comboDisplay = `
          <div style="
            margin-top:8px;
            color:#aaa;
            font-size:12px;
          ">
            <strong>Combo Items:</strong>

            <ul style="
              margin-top:4px;
              padding-left:18px;
            ">
              ${
                comboNames
                  .map(
                    n => `<li>${n}</li>`
                  )
                  .join("")
              }
            </ul>

          </div>
        `;

      } catch {

        comboDisplay =
          "Invalid combo data";

      }

    }


    // =====================
    // MENU CARD
    // =====================

    list.innerHTML += `

      <div class="menu-card">

        <!-- ================= -->
        <!-- VIEW -->
        <!-- ================= -->

        <div id="view-${item.id}">

          <strong>
            ${item.item_name}
          </strong>

          <br>

          Price:
          ₹${item.price}

          <br>

          Online Price:
          ${
            item.online_price
              ? `₹${item.online_price}`
              : `<span style="color:#888;">
                   Not Set
                 </span>`
          }

          <br>

          Cost:
          ₹${cost.toFixed(2)}

          <br>

          Margin:

          <span
            style="
              color:${marginColor};
              font-weight:bold;
            "
          >
            ₹${margin.toFixed(2)}
            (${marginPercent}%)
          </span>

          <br>

          Section:
          ${item.section}

          <br>

          Recipe:
          ${
            item.recipe_id
              ? recipeName
              : "None"
          }

          ${addonDisplay}

          ${comboDisplay}

          <br>

          <button
            onclick="startEdit(${item.id})"
          >
            Edit
          </button>

          <button
            onclick="deleteMenuItem(${item.id})"
            style="color:red;"
          >
            Delete
          </button>

        </div>


        <!-- ================= -->
        <!-- EDIT -->
        <!-- ================= -->

        <div
          id="edit-${item.id}"
          style="display:none;"
        >

          <input
            type="text"
            id="editName-${item.id}"
            value="${safeName}"
          />


          <input
            type="number"
            id="editPrice-${item.id}"
            value="${item.price}"
            placeholder="Price"
          />


          <input
            type="number"
            id="editOnlinePrice-${item.id}"
            value="${
              item.online_price || ""
            }"
            placeholder="Online Price (Optional)"
          />


          <!-- ================= -->
          <!-- RECIPE -->
          <!-- ================= -->

          <select
            id="editRecipe-${item.id}"
          >

            <option value="">
              -- Select Recipe --
            </option>

            ${
              finalRecipes
                .map(r => `
                  <option
                    value="${r.id}"
                    ${
                      Number(r.id) ===
                      Number(item.recipe_id)
                        ? "selected"
                        : ""
                    }
                  >
                    ${r.name}
                  </option>
                `)
                .join("")
            }

          </select>


          <!-- ================= -->
          <!-- ADD-ONS -->
          <!-- ================= -->

          ${
            item.section !== "Add-ons"
              ? `

                <div style="
                  margin-top:12px;
                  padding:10px;
                  background:#181818;
                  border:1px solid #333;
                  border-radius:8px;
                ">

                  <strong>
                    Add-ons
                  </strong>

                  <div style="
                    margin-top:8px;
                  ">

                    ${
                      availableAddons.length
                        ? availableAddons
                            .map(addon => {

                              const checked =
                                addonIds.includes(
                                  Number(addon.id)
                                );

                              return `
                                <label
                                  style="
                                    display:block;
                                    margin-bottom:6px;
                                    cursor:pointer;
                                  "
                                >

                                  <input
                                    type="checkbox"
                                    class="edit-addon-checkbox-${item.id}"
                                    value="${addon.id}"
                                    ${
                                      checked
                                        ? "checked"
                                        : ""
                                    }
                                  >

                                  ${addon.item_name}

                                  <span style="
                                    color:#888;
                                    margin-left:4px;
                                  ">
                                    ₹${Number(
                                      addon.price || 0
                                    ).toFixed(2)}
                                  </span>

                                </label>
                              `;

                            })
                            .join("")
                        : `
                          <div style="
                            color:#777;
                            font-size:12px;
                          ">
                            No add-ons available
                          </div>
                        `
                    }

                  </div>

                </div>

              `
              : ""
          }


          <br>

          <button
            onclick="saveEdit(${item.id})"
          >
            Save
          </button>

          <button
            onclick="cancelEdit(${item.id})"
          >
            Cancel
          </button>

        </div>

      </div>

    `;

  });

}

// =====================
// LOAD ADD-ON ITEMS
// =====================
async function loadAddonItems() {

  const res = await api("/api/menu");

  if (!res || !res.items) {
    console.error("Failed to load add-ons");
    return;
  }

  const container =
    document.getElementById("addonItemList");

  if (!container) return;

  container.innerHTML = "";

  const addons = res.items.filter(item =>
    item.section === "Add-ons" &&
    Number(item.is_active) === 1
  );

  if (addons.length === 0) {
    container.innerHTML =
      `<div style="color:#888;">
        No add-ons available
      </div>`;

    return;
  }

  addons.forEach(addon => {

    const div = document.createElement("div");

    div.innerHTML = `
      <label style="display:block;margin-bottom:6px;">
        <input
          type="checkbox"
          class="addon-item-checkbox"
          value="${addon.id}"
        >

        ${addon.item_name}
        — ₹${Number(addon.price || 0).toFixed(2)}
      </label>
    `;

    container.appendChild(div);
  });
}

// =====================
// ADD MENU ITEM
// =====================
async function addMenuItem() {

  const name =
    document.getElementById("itemName").value.trim();

  const price =
    parseFloat(
      document.getElementById("itemPrice").value
    );

  const onlinePrice =
    parseFloat(
      document.getElementById("itemOnlinePrice").value
    );

  const recipeId =
    document.getElementById("menuRecipeSelect").value;

  const section =
    document.getElementById("itemSection").value;


  // =====================
  // COMBO ITEMS
  // =====================

  let comboItems = [];

  if (section === "Combo") {

    const selected =
      document.querySelectorAll(
        ".combo-item-checkbox:checked"
      );

    comboItems =
      Array
        .from(selected)
        .map(el => Number(el.value));

    if (comboItems.length === 0) {

      alert(
        "Select at least one item for combo"
      );

      return;
    }
  }


  // =====================
  // ADD-ON ITEMS
  // =====================

  let addonItems = [];

  // Add-ons themselves cannot have add-ons
  if (section !== "Add-ons") {

    const selectedAddons =
      document.querySelectorAll(
        ".addon-item-checkbox:checked"
      );

    addonItems =
      Array
        .from(selectedAddons)
        .map(el => Number(el.value));
  }


  // =====================
  // VALIDATE NAME + PRICE
  // =====================

  if (
    !name ||
    isNaN(price) ||
    price <= 0
  ) {

    alert(
      "Valid item name and price required"
    );

    return;
  }


  // =====================
  // VALIDATE ONLINE PRICE
  // =====================

  if (
    !isNaN(onlinePrice) &&
    onlinePrice <= 0
  ) {

    alert(
      "Online price must be greater than 0"
    );

    return;
  }


  // =====================
  // SAVE MENU ITEM
  // =====================

  const res =
    await api(
      "/api/menu/add",
      "POST",
      {
        name,

        price,

        online_price:
          isNaN(onlinePrice)
            ? null
            : onlinePrice,

        section,

        recipe_id:
          recipeId
            ? Number(recipeId)
            : null,

        combo_items:
          section === "Combo"
            ? comboItems
            : null,

        addon_items:
          addonItems
      }
    );


  // =====================
  // CHECK RESPONSE
  // =====================

  if (
    !res ||
    !res.success
  ) {

    alert(
      "Failed to add item"
    );

    return;
  }


  // =====================
  // RESET INPUTS
  // =====================

  document.getElementById(
    "itemName"
  ).value = "";

  document.getElementById(
    "itemPrice"
  ).value = "";

  document.getElementById(
    "itemOnlinePrice"
  ).value = "";

  document.getElementById(
    "menuRecipeSelect"
  ).value = "";

  document.getElementById(
    "itemSection"
  ).value = "";


  // =====================
  // RESET COMBO SELECTIONS
  // =====================

  const comboCheckboxes =
    document.querySelectorAll(
      ".combo-item-checkbox"
    );

  if (comboCheckboxes.length) {

    comboCheckboxes.forEach(
      checkbox => {
        checkbox.checked = false;
      }
    );
  }


  // =====================
  // RESET ADD-ON SELECTIONS
  // =====================

  const addonCheckboxes =
    document.querySelectorAll(
      ".addon-item-checkbox"
    );

  if (addonCheckboxes.length) {

    addonCheckboxes.forEach(
      checkbox => {
        checkbox.checked = false;
      }
    );
  }


  // =====================
  // HIDE BUILDERS
  // =====================

  const comboBuilder =
    document.getElementById(
      "comboBuilder"
    );

  const addonBuilder =
    document.getElementById(
      "addonBuilder"
    );

  if (comboBuilder) {
    comboBuilder.style.display = "none";
  }

  if (addonBuilder) {
    addonBuilder.style.display = "none";
  }


  // =====================
  // RELOAD DATA
  // =====================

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
// + ADD-ONS
// =====================
async function saveEdit(id) {

  const name =
    document.getElementById(
      `editName-${id}`
    ).value.trim();


  const price =
    parseFloat(
      document.getElementById(
        `editPrice-${id}`
      ).value
    );


  const onlinePrice =
    parseFloat(
      document.getElementById(
        `editOnlinePrice-${id}`
      ).value
    );


  const recipeId =
    document.getElementById(
      `editRecipe-${id}`
    ).value;


  // =====================
  // ADD-ONS
  // =====================

  let addonItems = [];


  const addonCheckboxes =
    document.querySelectorAll(
      `.edit-addon-checkbox-${id}:checked`
    );


  addonItems =
    Array
      .from(addonCheckboxes)
      .map(
        el => Number(el.value)
      );


  // =====================
  // VALIDATE
  // =====================

  if (
    !name ||
    isNaN(price) ||
    price <= 0
  ) {

    alert(
      "Valid name and price required"
    );

    return;
  }


  if (
    !isNaN(onlinePrice) &&
    onlinePrice <= 0
  ) {

    alert(
      "Online price must be greater than 0"
    );

    return;
  }


  // =====================
  // SAVE
  // =====================

  const res =
    await api(
      "/api/menu/update",
      "POST",
      {
        id,

        name,

        price,

        online_price:
          isNaN(onlinePrice)
            ? null
            : onlinePrice,

        recipe_id:
          recipeId
            ? Number(recipeId)
            : null,

        addon_items:
          addonItems
      }
    );


  if (
    !res ||
    !res.success
  ) {

    alert(
      "Failed to update"
    );

    return;
  }


  await loadRecipeOptions();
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

function toggleComboUI() {

  const section = document.getElementById("itemSection").value;

  const recipeSelect = document.getElementById("menuRecipeSelect");
  const comboBuilder = document.getElementById("comboBuilder");

  if (section === "Combo") {
    recipeSelect.style.display = "none";
    comboBuilder.style.display = "block";
  } else {
    recipeSelect.style.display = "block";
    comboBuilder.style.display = "none";
  }
}

// =====================
// INIT
// =====================
(async function() {
  await loadRecipeOptions();
  await loadMenu();
})();
