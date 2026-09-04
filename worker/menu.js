import { Hono } from "hono";
import { authenticate } from "./auth.js";

const app = new Hono();


// =====================
// GET MENU ITEMS
// SHARED / SEPARATE RECIPE AWARE
// + COMBO SUPPORT
// + ONLINE PRICE
// + ADD-ON SUPPORT
// + ADD-ON FOOD COST
//
// OPTIMIZED:
// - No database queries inside loops
// - All combo items loaded in one query
// - All add-on items loaded in one query
// =====================

app.get("/menu", async (c) => {

  const payload =
    await authenticate(c);


  if (!payload) {

    return c.json(
      {
        error:
          "Unauthorized"
      },
      401
    );

  }


  try {

    // =====================================================
    // LOCATION CONTEXT
    // =====================================================

    const menuLocationId =
      payload.location_id;


    const recipeLocationId =
      payload.inventory_location_id ||
      payload.location_id;


    console.log(
      "🍽️ GET MENU",
      {
        menu_location_id:
          menuLocationId,

        recipe_location_id:
          recipeLocationId,

        location_type:
          payload.location_type,

        inventory_mode:
          payload.inventory_mode
      }
    );


    // =====================================================
    // QUERY 1
    // LOAD MAIN MENU ITEMS
    //
    // MENU:
    //   current outlet
    //
    // RECIPE:
    //   inventory location
    // =====================================================

    const result =
      await c.env.DB.prepare(`
        SELECT

          m.id,
          m.item_name,
          m.price,
          m.online_price,
          m.section,
          m.group_name,
          m.is_active,
          m.recipe_id,
          m.combo_items,
          m.addon_items,

          r.name AS recipe_name,

          IFNULL(
            r.calculated_cost_per_unit,
            0
          ) AS cost_per_unit,

          (
            m.price -
            IFNULL(
              r.calculated_cost_per_unit,
              0
            )
          ) AS margin,

          CASE

            WHEN m.price > 0 THEN

              ROUND(
                (
                  (
                    m.price -
                    IFNULL(
                      r.calculated_cost_per_unit,
                      0
                    )
                  )
                  / m.price
                ) * 100
              )

            ELSE 0

          END AS margin_percent


        FROM menu_items m


        LEFT JOIN production_recipes r

          ON m.recipe_id = r.id

          AND r.location_id = ?


        WHERE m.location_id = ?


        ORDER BY m.id DESC

      `)
      .bind(
        recipeLocationId,
        menuLocationId
      )
      .all();


    const items =
      result.results || [];


    // =====================================================
    // COLLECT ALL COMBO IDS
    //
    // Parse once and store temporarily.
    // =====================================================

    const allComboIds =
      new Set();


    for (
      const item of items
    ) {

      item._comboIds =
        [];


      if (
        !item.combo_items
      ) {

        continue;

      }


      try {

        const comboIds =
          JSON.parse(
            item.combo_items
          );


        if (
          !Array.isArray(
            comboIds
          )
        ) {

          continue;

        }


        const validComboIds =
          comboIds
            .map(
              id =>
                Number(id)
            )
            .filter(
              id =>
                Number.isInteger(id) &&
                id > 0
            );


        item._comboIds =
          validComboIds;


        for (
          const id of validComboIds
        ) {

          allComboIds.add(
            id
          );

        }

      }
      catch {

        item._comboIds =
          [];

      }

    }


    // =====================================================
    // QUERY 2
    // FETCH ALL COMBO ITEMS + RECIPE COSTS
    //
    // One query for every combo in the menu.
    //
    // MENU:
    //   current outlet
    //
    // RECIPE:
    //   inventory location
    // =====================================================

    const comboMap =
      new Map();


    const comboIdList =
      [
        ...allComboIds
      ];


    if (
      comboIdList.length > 0
    ) {

      const placeholders =
        comboIdList
          .map(
            () => "?"
          )
          .join(",");


      const comboResult =
        await c.env.DB.prepare(`
          SELECT

            m.id,
            m.item_name,
            m.price,
            m.online_price,
            m.section,
            m.is_active,

            m.recipe_id,

            r.name AS recipe_name,

            IFNULL(
              r.calculated_cost_per_unit,
              0
            ) AS cost_per_unit,

            (
              m.price -
              IFNULL(
                r.calculated_cost_per_unit,
                0
              )
            ) AS margin,

            CASE

              WHEN m.price > 0 THEN

                ROUND(
                  (
                    (
                      m.price -
                      IFNULL(
                        r.calculated_cost_per_unit,
                        0
                      )
                    )
                    / m.price
                  ) * 100
                )

              ELSE 0

            END AS margin_percent


          FROM menu_items m


          LEFT JOIN production_recipes r

            ON m.recipe_id = r.id

            AND r.location_id = ?


          WHERE m.id IN (${placeholders})

          AND m.location_id = ?

        `)
        .bind(
          recipeLocationId,
          ...comboIdList,
          menuLocationId
        )
        .all();


      for (
        const comboItem of
        (
          comboResult.results ||
          []
        )
      ) {

        comboMap.set(
          Number(comboItem.id),
          comboItem
        );

      }

    }


    // =====================================================
    // ATTACH COMBO ITEMS
    // + CALCULATE COMBO COST
    //
    // No additional database queries.
    // =====================================================

    for (
      const item of items
    ) {

      if (
        !item._comboIds ||
        item._comboIds.length === 0
      ) {

        if (
          item.combo_items
        ) {

          item.combo_items =
            [];

        }
        else {

          item.combo_items =
            null;

        }


        delete item._comboIds;

        continue;

      }


      const comboItems =
        [];


      let comboCost =
        0;


      for (
        const comboId of
        item._comboIds
      ) {

        const comboItem =
          comboMap.get(
            comboId
          );


        if (
          !comboItem
        ) {

          continue;

        }


        comboItems.push(
          comboItem
        );


        comboCost +=
          Number(
            comboItem.cost_per_unit ||
            0
          );

      }


      item.combo_items =
        comboItems;


      const cost =
        Number(
          comboCost.toFixed(6)
        );


      item.cost_per_unit =
        cost;


      item.margin =
        Number(
          Number(
            item.price || 0
          ) -
          cost
        );


      item.margin_percent =
        Number(
          item.price || 0
        ) > 0

          ? Math.round(
              (
                item.margin /
                Number(item.price)
              ) * 100
            )

          : 0;


      delete item._comboIds;

    }


    // =====================================================
    // COLLECT ALL ADD-ON IDS
    //
    // Parse once and store temporarily.
    // =====================================================

    const allAddonIds =
      new Set();


    for (
      const item of items
    ) {

      item._addonIds =
        [];


      if (
        !item.addon_items
      ) {

        continue;

      }


      try {

        const addonIds =
          JSON.parse(
            item.addon_items
          );


        if (
          !Array.isArray(
            addonIds
          )
        ) {

          continue;

        }


        const validAddonIds =
          addonIds
            .map(
              id =>
                Number(id)
            )
            .filter(
              id =>
                Number.isInteger(id) &&
                id > 0
            );


        item._addonIds =
          validAddonIds;


        for (
          const id of validAddonIds
        ) {

          allAddonIds.add(
            id
          );

        }

      }
      catch {

        item._addonIds =
          [];

      }

    }


    // =====================================================
    // QUERY 3
    // FETCH ALL ADD-ONS + RECIPE COSTS
    //
    // One query for every add-on in the menu.
    //
    // MENU:
    //   current outlet
    //
    // RECIPE:
    //   inventory location
    // =====================================================

    const addonMap =
      new Map();


    const addonIdList =
      [
        ...allAddonIds
      ];


    if (
      addonIdList.length > 0
    ) {

      const placeholders =
        addonIdList
          .map(
            () => "?"
          )
          .join(",");


      const addonResult =
        await c.env.DB.prepare(`
          SELECT

            m.id,
            m.item_name,
            m.price,
            m.online_price,
            m.section,
            m.is_active,

            m.recipe_id,

            r.name AS recipe_name,

            IFNULL(
              r.calculated_cost_per_unit,
              0
            ) AS cost_per_unit,

            (
              m.price -
              IFNULL(
                r.calculated_cost_per_unit,
                0
              )
            ) AS margin,

            CASE

              WHEN m.price > 0 THEN

                ROUND(
                  (
                    (
                      m.price -
                      IFNULL(
                        r.calculated_cost_per_unit,
                        0
                      )
                    )
                    / m.price
                  ) * 100
                )

              ELSE 0

            END AS margin_percent


          FROM menu_items m


          LEFT JOIN production_recipes r

            ON m.recipe_id = r.id

            AND r.location_id = ?


          WHERE m.id IN (${placeholders})

          AND m.location_id = ?

          AND m.section = 'Add-ons'


          ORDER BY m.id DESC

        `)
        .bind(
          recipeLocationId,
          ...addonIdList,
          menuLocationId
        )
        .all();


      for (
        const addonItem of
        (
          addonResult.results ||
          []
        )
      ) {

        addonMap.set(
          Number(addonItem.id),
          addonItem
        );

      }

    }


    // =====================================================
    // ATTACH ADD-ONS
    //
    // No additional database queries.
    // =====================================================

    for (
      const item of items
    ) {

      if (
        !item._addonIds ||
        item._addonIds.length === 0
      ) {

        item.addon_items =
          [];


        delete item._addonIds;

        continue;

      }


      const addonItems =
        [];


      for (
        const addonId of
        item._addonIds
      ) {

        const addonItem =
          addonMap.get(
            addonId
          );


        if (
          addonItem
        ) {

          addonItems.push(
            addonItem
          );

        }

      }


      item.addon_items =
        addonItems;


      delete item._addonIds;

    }


    // =====================================================
    // RETURN
    // =====================================================

    return c.json({
      items
    });


  }
  catch (err) {

    console.error(
      "MENU API ERROR:",
      err
    );


    return c.json(
      {
        error:
          "Failed to load menu",

        details:
          err.message
      },
      500
    );

  }

});

// =====================
// ADD MENU ITEM
// SHARED / SEPARATE RECIPE AWARE
//
// MENU ITEM:
//   Always belongs to CURRENT OUTLET
//
// FINAL RECIPE:
//   SHARED   → MAIN recipe
//   SEPARATE → CURRENT OUTLET recipe
//
// COMBOS / ADD-ONS:
//   Always belong to CURRENT OUTLET
// =====================
app.post("/menu/add", async (c) => {

  const payload =
    await authenticate(c);

  if (!payload) {

    return c.json(
      { error: "Unauthorized" },
      401
    );
  }

  try {

    let {
      name,
      price,
      online_price,
      section,
      recipe_id,
      combo_items,
      addon_items
    } = await c.req.json();


    // =====================================================
    // LOCATION CONTEXT
    // =====================================================

    const menuLocationId =
      payload.location_id;

    const recipeLocationId =
      payload.inventory_location_id ||
      payload.location_id;


    // =====================================================
    // BASIC VALUES
    // =====================================================

    name =
      name?.trim();

    price =
      Number(price);

    online_price =
      online_price === null ||
      online_price === undefined ||
      online_price === ""
        ? null
        : Number(online_price);


    // =====================================================
    // REQUIRED FIELDS
    // =====================================================

    if (
      !name ||
      !price ||
      !section
    ) {

      return c.json(
        {
          error:
            "Missing required fields"
        },
        400
      );
    }


    // =====================================================
    // VALIDATE ONLINE PRICE
    // =====================================================

    if (
      online_price !== null &&
      (
        isNaN(online_price) ||
        online_price <= 0
      )
    ) {

      return c.json(
        {
          error:
            "Invalid online price"
        },
        400
      );
    }


    // =====================================================
    // AUTO GROUP NAME
    // =====================================================

    let group_name =
      null;

    if (
      name.includes("(")
    ) {

      const match =
        name.match(
          /^(.+?)\s*\(/
        );

      if (match) {

        group_name =
          match[1].trim();

      }

    }


    // =====================================================
    // VALIDATE RECIPE
    //
    // IMPORTANT:
    //
    // Menu belongs to current outlet.
    //
    // Recipe belongs to:
    //
    // SHARED:
    //   MAIN
    //
    // SEPARATE:
    //   CURRENT OUTLET
    // =====================================================

    if (recipe_id) {

      const recipe =
        await c.env.DB.prepare(`
          SELECT
            id
          FROM production_recipes
          WHERE id = ?
          AND location_id = ?
          AND recipe_type = 'final'
        `)
        .bind(
          recipe_id,
          recipeLocationId
        )
        .first();


      if (!recipe) {

        return c.json(
          {
            error:
              "Invalid final recipe selected"
          },
          400
        );

      }

    }


    // =====================================================
    // VALIDATE COMBO ITEMS
    //
    // Combo items are menu items belonging
    // to the CURRENT OUTLET.
    // =====================================================

    if (
      combo_items
    ) {

      if (
        !Array.isArray(
          combo_items
        )
      ) {

        return c.json(
          {
            error:
              "combo_items must be an array"
          },
          400
        );

      }


      if (
        combo_items.length === 0
      ) {

        combo_items =
          null;

      }


      // Combos cannot have a recipe
      recipe_id =
        null;

    }


    // =====================================================
    // VALIDATE ADD-ON ITEMS
    //
    // Add-ons are menu items belonging
    // to CURRENT OUTLET.
    // =====================================================

    if (
      addon_items
    ) {

      if (
        !Array.isArray(
          addon_items
        )
      ) {

        return c.json(
          {
            error:
              "addon_items must be an array"
          },
          400
        );

      }


      if (
        addon_items.length === 0
      ) {

        addon_items =
          null;

      }

    }


    // =====================================================
    // INSERT MENU ITEM
    //
    // IMPORTANT:
    // location_id = CURRENT OUTLET
    //
    // NOT inventory_location_id.
    // =====================================================

    await c.env.DB.prepare(`
      INSERT INTO menu_items (
        location_id,
        item_name,
        price,
        online_price,
        section,
        group_name,
        recipe_id,
        combo_items,
        addon_items,
        is_active,
        created_at
      )
      VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?, ?, 1,
        datetime(
          'now',
          '+5 hours',
          '+30 minutes'
        )
      )
    `)
    .bind(
      menuLocationId,

      name,

      price,

      online_price,

      section,

      group_name,

      recipe_id || null,

      combo_items
        ? JSON.stringify(
            combo_items
          )
        : null,

      addon_items
        ? JSON.stringify(
            addon_items
          )
        : null
    )
    .run();


    // =====================================================
    // SUCCESS
    // =====================================================

    return c.json({

      success:
        true

    });


  } catch (err) {

    console.error(
      "MENU ADD ERROR:",
      err
    );

    return c.json(
      {
        error:
          err.message ||
          "Failed to add menu item"
      },
      500
    );

  }

});

// =====================
// UPDATE MENU ITEM
// SHARED / SEPARATE RECIPE AWARE
//
// MENU ITEM:
//   Always belongs to CURRENT OUTLET
//
// FINAL RECIPE:
//   SHARED   → MAIN recipe
//   SEPARATE → CURRENT OUTLET recipe
//
// ADD-ONS:
//   Always belong to CURRENT OUTLET
// =====================
app.post("/menu/update", async (c) => {

  const payload =
    await authenticate(c);

  if (!payload) {

    return c.json(
      { error: "Unauthorized" },
      401
    );
  }

  try {

    const body =
      await c.req.json();

    let {
      id,
      name,
      price,
      online_price,
      section,
      recipe_id,
      addon_items
    } = body;


    // =====================================================
    // LOCATION CONTEXT
    // =====================================================

    const menuLocationId =
      payload.location_id;

    const recipeLocationId =
      payload.inventory_location_id ||
      payload.location_id;


    // =====================================================
    // BASIC VALIDATION
    // =====================================================

    if (
      !id ||
      !name ||
      typeof price !== "number"
    ) {

      return c.json(
        {
          error:
            "Invalid input data"
        },
        400
      );

    }


    // =====================================================
    // ONLINE PRICE
    // =====================================================

    if (
      online_price !== null &&
      online_price !== undefined &&
      typeof online_price !== "number"
    ) {

      return c.json(
        {
          error:
            "Invalid online price"
        },
        400
      );

    }


    // =====================================================
    // NORMALIZE SECTION
    // =====================================================

    section =
      section?.trim();


    if (!section) {

      return c.json(
        {
          error:
            "Section is required"
        },
        400
      );

    }


    // =====================================================
    // GET CURRENT MENU ITEM
    //
    // MENU ITEM MUST BELONG TO
    // CURRENT OUTLET
    // =====================================================

    const currentItem =
      await c.env.DB.prepare(`
        SELECT
          id,
          section
        FROM menu_items

        WHERE id = ?

        AND location_id = ?

        AND is_active = 1
      `)
      .bind(
        id,
        menuLocationId
      )
      .first();


    if (!currentItem) {

      return c.json(
        {
          error:
            "Menu item not found"
        },
        404
      );

    }


    // =====================================================
    // VALIDATE FINAL RECIPE
    //
    // SHARED:
    //   MAIN recipe
    //
    // SEPARATE:
    //   Current outlet recipe
    // =====================================================

    if (recipe_id) {

      const recipe =
        await c.env.DB.prepare(`
          SELECT
            id
          FROM production_recipes

          WHERE id = ?

          AND location_id = ?

          AND recipe_type = 'final'
        `)
        .bind(
          recipe_id,
          recipeLocationId
        )
        .first();


      if (!recipe) {

        return c.json(
          {
            error:
              "Invalid final recipe selected"
          },
          400
        );

      }

    }


    // =====================================================
    // NORMALIZE ADD-ONS
    // =====================================================

    if (
      !Array.isArray(
        addon_items
      )
    ) {

      addon_items = [];

    }


    // =====================================================
    // ADD-ONS CANNOT HAVE
    // THEIR OWN ADD-ONS
    // =====================================================

    if (
      section === "Add-ons"
    ) {

      addon_items = [];

    }


    // =====================================================
    // VALIDATE ADD-ON IDS
    //
    // ADD-ONS ARE MENU ITEMS,
    // SO THEY MUST BELONG TO
    // CURRENT OUTLET.
    // =====================================================

    if (
      section !== "Add-ons" &&
      addon_items.length > 0
    ) {

      const uniqueAddonIds =
        [
          ...new Set(
            addon_items
              .map(
                addonId =>
                  Number(addonId)
              )
              .filter(
                addonId =>
                  Number.isInteger(
                    addonId
                  ) &&
                  addonId > 0
              )
          )
        ];


      // =================================================
      // VALIDATE ID LIST
      // =================================================

      if (
        uniqueAddonIds.length !==
        addon_items.length
      ) {

        return c.json(
          {
            error:
              "Invalid add-on IDs"
          },
          400
        );

      }


      const placeholders =
        uniqueAddonIds
          .map(() => "?")
          .join(",");


      // =================================================
      // VERIFY ADD-ONS
      //
      // CURRENT OUTLET ONLY
      // =================================================

      const addonRows =
        await c.env.DB.prepare(`
          SELECT
            id

          FROM menu_items

          WHERE id IN (${placeholders})

          AND location_id = ?

          AND section = 'Add-ons'

          AND is_active = 1
        `)
        .bind(
          ...uniqueAddonIds,
          menuLocationId
        )
        .all();


      const validIds =
        new Set(
          (
            addonRows.results ||
            []
          )
          .map(
            row =>
              Number(row.id)
          )
        );


      const invalidIds =
        uniqueAddonIds.filter(
          addonId =>
            !validIds.has(
              addonId
            )
        );


      if (
        invalidIds.length > 0
      ) {

        return c.json(
          {
            error:
              "One or more selected add-ons are invalid or inactive",

            invalid_addon_ids:
              invalidIds
          },
          400
        );

      }


      // =================================================
      // USE UNIQUE VALIDATED IDS
      // =================================================

      addon_items =
        uniqueAddonIds;

    }
    else {

      addon_items = [];

    }


    // =====================================================
    // UPDATE MENU ITEM
    //
    // location_id stays CURRENT OUTLET.
    // =====================================================

    await c.env.DB.prepare(`
      UPDATE menu_items

      SET

        item_name = ?,

        price = ?,

        online_price = ?,

        section = ?,

        recipe_id = ?,

        addon_items = ?

      WHERE id = ?

      AND location_id = ?

      AND is_active = 1
    `)
    .bind(

      name.trim(),

      price,

      online_price ?? null,

      section,

      recipe_id || null,

      addon_items.length > 0
        ? JSON.stringify(
            addon_items
          )
        : null,

      id,

      menuLocationId

    )
    .run();


    // =====================================================
    // SUCCESS
    // =====================================================

    return c.json({

      success:
        true

    });


  } catch (err) {

    console.error(
      "UPDATE MENU ITEM ERROR:",
      err
    );

    return c.json(
      {
        error:
          "Failed to update menu item",

        details:
          err.message
      },
      500
    );

  }

});

// =====================
// UPDATE RECIPE LINK ONLY
// SHARED / SEPARATE AWARE
//
// MENU ITEM:
//   Always belongs to CURRENT OUTLET
//
// RECIPE:
//   SHARED   → MAIN recipe
//   SEPARATE → CURRENT OUTLET recipe
// =====================
app.post("/menu/update-recipe", async (c) => {

  const payload =
    await authenticate(c);

  if (!payload) {
    return c.json(
      { error: "Unauthorized" },
      401
    );
  }

  try {

    const {
      menu_id,
      recipe_id
    } = await c.req.json();


    // =====================================================
    // LOCATION CONTEXT
    // =====================================================

    const menuLocationId =
      payload.location_id;

    const recipeLocationId =
      payload.inventory_location_id ||
      payload.location_id;


    // =====================================================
    // VALIDATE MENU ID
    // =====================================================

    if (!menu_id) {

      return c.json(
        {
          error:
            "Menu ID required"
        },
        400
      );

    }


    // =====================================================
    // VALIDATE MENU ITEM
    //
    // Menu belongs to CURRENT OUTLET.
    // =====================================================

    const menuItem =
      await c.env.DB.prepare(`
        SELECT
          id
        FROM menu_items

        WHERE id = ?

        AND location_id = ?

        AND is_active = 1
      `)
      .bind(
        menu_id,
        menuLocationId
      )
      .first();


    if (!menuItem) {

      return c.json(
        {
          error:
            "Menu item not found"
        },
        404
      );

    }


    // =====================================================
    // VALIDATE FINAL RECIPE
    //
    // SHARED:
    //   MAIN recipe
    //
    // SEPARATE:
    //   Current outlet recipe
    //
    // If recipe_id is null/empty,
    // we allow unlinking the recipe.
    // =====================================================

    if (recipe_id) {

      const recipe =
        await c.env.DB.prepare(`
          SELECT
            id
          FROM production_recipes

          WHERE id = ?

          AND location_id = ?

          AND recipe_type = 'final'
        `)
        .bind(
          recipe_id,
          recipeLocationId
        )
        .first();


      if (!recipe) {

        return c.json(
          {
            error:
              "Invalid final recipe selected"
          },
          400
        );

      }

    }


    // =====================================================
    // UPDATE MENU ITEM
    //
    // IMPORTANT:
    // Menu remains in CURRENT OUTLET.
    //
    // Only the recipe reference changes.
    // =====================================================

    await c.env.DB.prepare(`
      UPDATE menu_items

      SET
        recipe_id = ?

      WHERE id = ?

      AND location_id = ?

      AND is_active = 1
    `)
    .bind(
      recipe_id || null,
      menu_id,
      menuLocationId
    )
    .run();


    // =====================================================
    // SUCCESS
    // =====================================================

    return c.json({

      success:
        true,

      menu_id,

      recipe_id:
        recipe_id || null,

      menu_location_id:
        menuLocationId,

      recipe_location_id:
        recipeLocationId

    });


  } catch (err) {

    console.error(
      "UPDATE RECIPE LINK ERROR:",
      err
    );

    return c.json(
      {
        error:
          "Failed to update recipe",

        details:
          err.message
      },
      500
    );

  }

});

// =====================
// DELETE MENU ITEM (PERMANENT)
// =====================
app.post("/menu/delete", async (c) => {

  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const { id } = await c.req.json();

  if (!id) {
    return c.json({ error: "Menu ID required" }, 400);
  }

  await c.env.DB.prepare(`
    DELETE FROM menu_items
    WHERE id = ?
    AND location_id = ?
  `)
  .bind(id, payload.location_id)
  .run();

  return c.json({ success: true });
});

// =====================
// TOGGLE MENU ITEM ACTIVE STATUS
// =====================
app.post("/menu/toggle-active", async (c) => {

  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const { id } = await c.req.json();

  if (!id) {
    return c.json({ error: "Menu ID required" }, 400);
  }

  // get current status
  const item = await c.env.DB.prepare(`
    SELECT is_active
    FROM menu_items
    WHERE id = ?
    AND location_id = ?
  `)
  .bind(id, payload.location_id)
  .first();

  if (!item) {
    return c.json({ error: "Menu item not found" }, 404);
  }

  const newStatus = item.is_active ? 0 : 1;

  await c.env.DB.prepare(`
    UPDATE menu_items
    SET is_active = ?
    WHERE id = ?
    AND location_id = ?
  `)
  .bind(newStatus, id, payload.location_id)
  .run();

  return c.json({
    success: true,
    is_active: newStatus
  });
});

app.post("/menu/update-prices", async (c) => {

  const payload = await authenticate(c);
  if (!payload) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const {
    id,
    price,
    online_price
  } = await c.req.json();

  await c.env.DB.prepare(`
    UPDATE menu_items
    SET
      price = ?,
      online_price = ?
    WHERE id = ?
    AND location_id = ?
  `)
  .bind(
    price,
    online_price ?? null,
    id,
    payload.location_id
  )
  .run();

  return c.json({
    success: true
  });
});

// =====================
// UPDATE MENU ITEM ADD-ONS
// =====================
app.post("/menu/update-addons", async (c) => {

  const payload =
    await authenticate(c);

  if (!payload) {
    return c.json(
      { error: "Unauthorized" },
      401
    );
  }

  try {

    const {
      id,
      addon_items
    } = await c.req.json();


    // =====================
    // VALIDATE
    // =====================

    if (!id) {

      return c.json(
        {
          error:
            "Menu item ID required"
        },
        400
      );
    }


    if (!Array.isArray(addon_items)) {

      return c.json(
        {
          error:
            "addon_items must be an array"
        },
        400
      );
    }


    // =====================
    // REMOVE DUPLICATES
    // =====================

    const cleanAddonIds =
      [
        ...new Set(
          addon_items
            .map(id => Number(id))
            .filter(
              id =>
                Number.isInteger(id) &&
                id > 0
            )
        )
      ];


    // =====================
    // VERIFY MENU ITEM
    // =====================

    const menuItem =
      await c.env.DB.prepare(`
        SELECT id
        FROM menu_items
        WHERE id = ?
        AND location_id = ?
      `)
      .bind(
        id,
        payload.location_id
      )
      .first();


    if (!menuItem) {

      return c.json(
        {
          error:
            "Menu item not found"
        },
        404
      );
    }


    // =====================
    // VERIFY ADD-ONS
    // =====================

    if (cleanAddonIds.length > 0) {

      const placeholders =
        cleanAddonIds
          .map(() => "?")
          .join(",");


      const addonRows =
        await c.env.DB.prepare(`
          SELECT id
          FROM menu_items
          WHERE id IN (${placeholders})
          AND location_id = ?
          AND section = 'Add-ons'
          AND is_active = 1
        `)
        .bind(
          ...cleanAddonIds,
          payload.location_id
        )
        .all();


      const validIds =
        (addonRows.results || [])
          .map(row => Number(row.id));


      const invalidIds =
        cleanAddonIds.filter(
          id =>
            !validIds.includes(id)
        );


      if (invalidIds.length > 0) {

        return c.json(
          {
            error:
              "One or more invalid add-ons selected",
            invalid_ids:
              invalidIds
          },
          400
        );
      }
    }


    // =====================
    // SAVE
    // =====================

    await c.env.DB.prepare(`
      UPDATE menu_items
      SET addon_items = ?
      WHERE id = ?
      AND location_id = ?
    `)
    .bind(
      JSON.stringify(
        cleanAddonIds
      ),
      id,
      payload.location_id
    )
    .run();


    return c.json({
      success: true,
      addon_items:
        cleanAddonIds
    });


  } catch (err) {

    console.error(
      "UPDATE ADD-ONS ERROR:",
      err
    );

    return c.json(
      {
        error:
          "Failed to update add-ons",
        details:
          err.message
      },
      500
    );
  }

});

export default app;
