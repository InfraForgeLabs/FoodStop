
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
// + NORMAL MENU SECTIONS
// + COMBO SUPPORT
// + ADD-ON CARDS
// + ADD-ON FOOD COST
// + ADD-ON RECIPE
// =====================
async function loadMenu() {

  const res = await api("/api/menu");

  const list =
    document.getElementById("menuList");

  if (!list) return;

  list.innerHTML = "";

  if (!res || !res.items) {
    console.error("Failed to load menu");
    return;
  }


  // =====================
  // KEEP ALL ITEMS
  // =====================

  menuItems = res.items;


  // =====================
  // SEPARATE ADD-ONS
  // =====================

  const addonItems =
    res.items.filter(item =>
      item.section === "Add-ons" &&
      Number(item.is_active) === 1
    );


  // =====================
  // NORMAL MENU ITEMS
  // =====================

  const normalItems =
    res.items.filter(
      item => item.section !== "Add-ons"
    );


  // =====================
  // GROUP NORMAL ITEMS
  // BY SECTION
  // =====================

  const sections = {};

  normalItems.forEach(item => {

    const section =
      item.section || "Other";

    if (!sections[section]) {
      sections[section] = [];
    }

    sections[section].push(item);

  });


  // ==================================================
  // RENDER NORMAL MENU SECTIONS
  // ==================================================

  Object.keys(sections).forEach(section => {

    // =====================
    // SECTION WRAPPER
    // =====================

    const sectionWrapper =
      document.createElement("div");

    sectionWrapper.className =
      "menu-section";


    // =====================
    // SECTION TITLE
    // =====================

    const sectionTitle =
      document.createElement("h3");

    sectionTitle.innerText =
      section;

    sectionWrapper.appendChild(
      sectionTitle
    );


    // ==================================================
    // ONE GRID FOR ENTIRE SECTION
    // ==================================================

    const grid =
      document.createElement("div");

    grid.className =
      "menu-grid";


    // ==================================================
    // GROUP VARIANTS
    // ==================================================

    const variantGroups = {};

    sections[section].forEach(item => {

      let baseName =
        item.group_name ||
        item.item_name ||
        "Other";

      baseName =
        baseName.trim();


      if (!variantGroups[baseName]) {
        variantGroups[baseName] = [];
      }

      variantGroups[baseName].push(item);

    });


    // ==================================================
    // RENDER ALL GROUPS INTO SAME GRID
    // ==================================================

    Object.keys(variantGroups)
      .forEach(baseName => {

        const group =
          variantGroups[baseName];


        // =====================
        // SORT GROUP
        // =====================

        group.sort((a, b) =>
          a.item_name.localeCompare(
            b.item_name
          )
        );


        // =====================
        // GROUP TITLE
        // =====================

        if (group.length > 1) {

          const groupTitle =
            document.createElement("div");

          groupTitle.className =
            "menu-group-title";

          groupTitle.innerText =
            baseName;

          // Make title span entire row
          groupTitle.style.gridColumn =
            "1 / -1";

          grid.appendChild(
            groupTitle
          );

        }


        // =====================
        // RENDER CARDS
        // =====================

        group.forEach(item => {

          const card =
            createMenuCard(item);

          grid.appendChild(
            card
          );

        });

      });


    // =====================
    // ADD GRID TO SECTION
    // =====================

    sectionWrapper.appendChild(
      grid
    );


    // =====================
    // ADD SECTION TO MENU
    // =====================

    list.appendChild(
      sectionWrapper
    );

  });


  // ==================================================
  // ADD-ONS SECTION
  // ==================================================

  if (addonItems.length > 0) {

    const addonSection =
      document.createElement("div");

    addonSection.className =
      "menu-section";

    addonSection.style.marginTop =
      "30px";


    // =====================
    // ADD-ONS TITLE
    // =====================

    addonSection.innerHTML = `
      <h3
        style="
          color:#00e676;
          margin-bottom:15px;
        "
      >
        Add-ons
      </h3>
    `;


    // =====================
    // ADD-ON GRID
    // =====================

    const addonGrid =
      document.createElement("div");

    addonGrid.className =
      "menu-grid";


    // =====================
    // SORT ADD-ONS
    // =====================

    addonItems.sort((a, b) =>
      a.item_name.localeCompare(
        b.item_name
      )
    );


    // =====================
    // ADD-ON CARDS
    // =====================

    addonItems.forEach(addon => {

      const card =
        createMenuCard(addon);

      addonGrid.appendChild(
        card
      );

    });


    // =====================
    // ADD GRID TO SECTION
    // =====================

    addonSection.appendChild(
      addonGrid
    );


    // =====================
    // ADD SECTION TO MENU
    // =====================

    list.appendChild(
      addonSection
    );

  }

}

// ==================================================
// CREATE MENU CARD
// ==================================================

function createMenuCard(item) {

  const card =
    document.createElement("div");

  const cost =
    Number(
      item.cost_per_unit || 0
    );

  const price =
    Number(
      item.price || 0
    );

  const margin =
    Number(
      item.margin ??
      (price - cost)
    );

  const marginPercent =
    Number(
      item.margin_percent ??
      (
        price > 0
          ? Math.round(
              (margin / price) * 100
            )
          : 0
      )
    );


  const marginColor =
    margin > 0
      ? "#00e676"
      : margin < 0
        ? "#ff5252"
        : "#bbb";


  const recipe =
    finalRecipes.find(
      r =>
        Number(r.id) ===
        Number(item.recipe_id)
    );

  const recipeName =
    recipe
      ? recipe.name
      : "Not Linked";


  // ==================================================
  // PARSE COMBO ITEMS
  // ==================================================

  let comboDisplay = "";

  if (item.combo_items) {

    let comboIds = [];

    try {

      comboIds =
        Array.isArray(item.combo_items)
          ? item.combo_items
          : JSON.parse(
              item.combo_items
            );

    } catch {

      comboIds = [];

    }


    if (comboIds.length > 0) {

      const comboNames =
        comboIds.map(id => {

          const realId =
            typeof id === "object"
              ? id.id
              : id;

          const found =
            menuItems.find(
              m =>
                Number(m.id) ===
                Number(realId)
            );

          return found
            ? found.item_name
            : `Item ${realId}`;

        });


      comboDisplay = `
        <div
          style="
            margin-top:10px;
            color:#aaa;
            font-size:12px;
          "
        >
          <strong>
            Combo Items:
          </strong>

          <ul
            style="
              margin-top:5px;
              padding-left:18px;
            "
          >
            ${
              comboNames
                .map(
                  name =>
                    `<li>${name}</li>`
                )
                .join("")
            }
          </ul>
        </div>
      `;

    }

  }


  // ==================================================
  // CARD
  // ==================================================

  card.className =
    `menu-card ${
      margin < 0
        ? "loss-card"
        : ""
    }`;


  card.innerHTML = `

    <strong>
      ${item.item_name}
    </strong>


    <!-- ================= -->
    <!-- WALK-IN PRICE -->
    <!-- ================= -->

    <div
      style="
        margin-top:10px;
        font-size:12px;
        color:#aaa;
      "
    >
      Walk-in Price
    </div>

    <input
      type="number"
      id="price-${item.id}"
      value="${price}"
      style="
        width:100%;
        margin-top:4px;
      "
    >


    <!-- ================= -->
    <!-- ONLINE PRICE -->
    <!-- ================= -->

    <div
      style="
        margin-top:8px;
        font-size:12px;
        color:#aaa;
      "
    >
      Online Price
    </div>

    <input
      type="number"
      id="online-price-${item.id}"
      value="${
        item.online_price ?? ""
      }"
      placeholder="Optional"
      style="
        width:100%;
        margin-top:4px;
      "
    >


    <button
      class="secondary"
      onclick="
        updatePrices(${item.id})
      "
      style="
        margin-top:8px;
      "
    >
      Save Prices
    </button>


    <!-- ================= -->
    <!-- FOOD COST -->
    <!-- ================= -->

    <div
      style="
        margin-top:12px;
      "
    >
      Cost:
      <span>
        ₹${cost.toFixed(2)}
      </span>
    </div>


    <!-- ================= -->
    <!-- MARGIN -->
    <!-- ================= -->

    <div>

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

    </div>


    <!-- ================= -->
    <!-- RECIPE -->
    <!-- ================= -->

    <div
      style="
        margin-top:12px;
      "
    >

      <select
        id="recipe-${item.id}"
      >

        <option value="">
          -- No Recipe --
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


      <button
        class="secondary"
        onclick="
          updateRecipe(${item.id})
        "
        style="
          margin-top:6px;
        "
      >
        Save Recipe
      </button>

    </div>


    <!-- ================= -->
    <!-- COMBO -->
    <!-- ================= -->

    ${comboDisplay}


    <!-- ================= -->
    <!-- SECTION -->
    <!-- ================= -->

    <div
      style="
        margin-top:10px;
        font-size:12px;
        color:#888;
      "
    >
      Section:
      ${item.section}
    </div>


    <!-- ================= -->
    <!-- DELETE -->
    <!-- ================= -->

    <button
      class="secondary"
      onclick="
        deleteMenuItem(${item.id})
      "
      style="
        margin-top:8px;
        background:#b30000;
      "
    >
      Delete
    </button>


    <!-- ================= -->
    <!-- STOCK -->
    <!-- ================= -->

    <button
      class="secondary"
      onclick="
        toggleItem(${item.id})
      "
      style="
        margin-top:8px;
        background:${
          Number(item.is_active) === 1
            ? "#ff9800"
            : "#00b894"
        };
      "
    >
      ${
        Number(item.is_active) === 1
          ? "Out of Stock"
          : "Make Available"
      }
    </button>

  `;


  return card;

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
