import { Hono } from "hono";
import { authenticate } from "./auth.js";

const app = new Hono();


// =====================
// GET MENU ITEMS
// SAFE + COMBO SUPPORT
// + ONLINE PRICE
// + ADD-ON SUPPORT
// + ADD-ON FOOD COST
//
// IMPORTANT:
// Add-ons ARE returned as normal
// menu items so they appear in
// Admin → Menu.
//
// Their IDs are also resolved
// inside each item's addon_items.
// =====================
app.get("/menu", async (c) => {

  const payload = await authenticate(c);

  if (!payload) {
    return c.json(
      { error: "Unauthorized" },
      401
    );
  }

  try {

    // =====================
    // LOAD MENU ITEMS
    // =====================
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
                  ) / m.price
                ) * 100
              )
            ELSE 0
          END AS margin_percent

        FROM menu_items m

        LEFT JOIN production_recipes r
          ON m.recipe_id = r.id
          AND m.location_id = r.location_id

        WHERE m.location_id = ?

        ORDER BY m.id DESC
      `)
      .bind(payload.location_id)
      .all();


    const items =
      result.results || [];


    // =====================================================
    // PROCESS COMBOS
    // =====================================================
    for (const item of items) {

      if (!item.combo_items) {

        item.combo_items = null;

        continue;
      }


      let comboIds = [];

      try {

        comboIds =
          JSON.parse(
            item.combo_items
          );

      } catch {

        item.combo_items = [];

        continue;
      }


      if (
        !Array.isArray(comboIds) ||
        comboIds.length === 0
      ) {

        item.combo_items = [];

        continue;
      }


      const placeholders =
        comboIds
          .map(() => "?")
          .join(",");


      // =====================
      // FETCH COMBO ITEMS
      // =====================
      let comboRows = {
        results: []
      };


      try {

        comboRows =
          await c.env.DB.prepare(`
            SELECT
              id,
              item_name,
              price,
              online_price,
              section,
              is_active
            FROM menu_items
            WHERE id IN (${placeholders})
            AND location_id = ?
          `)
          .bind(
            ...comboIds,
            payload.location_id
          )
          .all();

      } catch (err) {

        console.error(
          "COMBO FETCH ERROR:",
          err
        );

        item.combo_items = [];

        continue;
      }


      item.combo_items =
        comboRows.results || [];


      // =====================
      // CALCULATE COMBO COST
      // =====================
      let comboCostRow = {
        cost: 0
      };


      try {

        comboCostRow =
          await c.env.DB.prepare(`
            SELECT
              SUM(
                IFNULL(
                  r.calculated_cost_per_unit,
                  0
                )
              ) AS cost

            FROM menu_items m

            LEFT JOIN production_recipes r
              ON m.recipe_id = r.id
              AND m.location_id = r.location_id

            WHERE m.id IN (${placeholders})
            AND m.location_id = ?
          `)
          .bind(
            ...comboIds,
            payload.location_id
          )
          .first();

      } catch (err) {

        console.error(
          "COMBO COST ERROR:",
          err
        );
      }


      const cost =
        Number(
          comboCostRow?.cost || 0
        );


      item.cost_per_unit =
        cost;


      item.margin =
        Number(item.price || 0) -
        cost;


      item.margin_percent =
        Number(item.price || 0) > 0
          ? Math.round(
              (
                item.margin /
                Number(item.price)
              ) * 100
            )
          : 0;

    }


    // =====================================================
    // PROCESS ADD-ONS
    // =====================================================
    //
    // Each normal menu item can have:
    //
    // addon_items = [136, 135]
    //
    // We resolve those IDs into the
    // actual Add-on menu records.
    //
    // =====================================================
    for (const item of items) {

      if (!item.addon_items) {

        item.addon_items = [];

        continue;
      }


      let addonIds = [];


      try {

        addonIds =
          JSON.parse(
            item.addon_items
          );

      } catch {

        item.addon_items = [];

        continue;
      }


      if (
        !Array.isArray(addonIds) ||
        addonIds.length === 0
      ) {

        item.addon_items = [];

        continue;
      }


      const placeholders =
        addonIds
          .map(() => "?")
          .join(",");


      // =====================
      // FETCH ADD-ONS
      // WITH RECIPE + COST
      // =====================
      let addonRows = {
        results: []
      };


      try {

        addonRows =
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
                      ) / m.price
                    ) * 100
                  )
                ELSE 0
              END AS margin_percent

            FROM menu_items m

            LEFT JOIN production_recipes r
              ON m.recipe_id = r.id
              AND m.location_id = r.location_id

            WHERE m.id IN (${placeholders})

            AND m.location_id = ?

            AND m.section = 'Add-ons'

            ORDER BY m.id DESC
          `)
          .bind(
            ...addonIds,
            payload.location_id
          )
          .all();

      } catch (err) {

        console.error(
          "ADD-ON FETCH ERROR:",
          err
        );

        item.addon_items = [];

        continue;
      }


      item.addon_items =
        addonRows.results || [];

    }


    // =====================================================
    // RETURN EVERYTHING
    // =====================================================
    //
    // IMPORTANT:
    // We DO NOT remove Add-ons here.
    //
    // Admin Menu needs them visible.
    //
    // =====================================================
    return c.json({
      items
    });


  } catch (err) {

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
// UPDATED WITH:
// - ONLINE PRICE
// - GROUP NAME
// - COMBO ITEMS
// - ADD-ON ITEMS
// =====================
app.post("/menu/add", async (c) => {

  const payload = await authenticate(c);

  if (!payload) {
    return c.json(
      { error: "Unauthorized" },
      401
    );
  }

  let {
    name,
    price,
    online_price,
    section,
    recipe_id,
    combo_items,
    addon_items
  } = await c.req.json();

  // =====================
  // BASIC VALUES
  // =====================

  name = name?.trim();
  price = Number(price);

  online_price =
    online_price === null ||
    online_price === undefined ||
    online_price === ""
      ? null
      : Number(online_price);

  // =====================
  // REQUIRED FIELDS
  // =====================

  if (!name || !price || !section) {
    return c.json(
      {
        error: "Missing required fields"
      },
      400
    );
  }

  // =====================
  // VALIDATE ONLINE PRICE
  // =====================

  if (
    online_price !== null &&
    (isNaN(online_price) || online_price <= 0)
  ) {
    return c.json(
      {
        error: "Invalid online price"
      },
      400
    );
  }

  // =====================
  // AUTO GROUP NAME
  // =====================

  let group_name = null;

  if (name.includes("(")) {

    const match =
      name.match(/^(.+?)\s*\(/);

    if (match) {
      group_name = match[1].trim();
    }
  }

  // =====================
  // VALIDATE RECIPE
  // =====================

  if (recipe_id) {

    const recipe =
      await c.env.DB.prepare(`
        SELECT id
        FROM production_recipes
        WHERE id = ?
        AND location_id = ?
        AND recipe_type = 'final'
      `)
      .bind(
        recipe_id,
        payload.location_id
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

  // =====================
  // VALIDATE COMBO ITEMS
  // =====================

  if (combo_items) {

    if (!Array.isArray(combo_items)) {
      return c.json(
        {
          error:
            "combo_items must be an array"
        },
        400
      );
    }

    if (combo_items.length === 0) {
      combo_items = null;
    }

    // Combos cannot have a recipe
    recipe_id = null;
  }

  // =====================
  // VALIDATE ADD-ON ITEMS
  // =====================

  if (addon_items) {

    if (!Array.isArray(addon_items)) {
      return c.json(
        {
          error:
            "addon_items must be an array"
        },
        400
      );
    }

    if (addon_items.length === 0) {
      addon_items = null;
    }
  }

  // =====================
  // INSERT MENU ITEM
  // =====================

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
    payload.location_id,
    name,
    price,
    online_price,
    section,
    group_name,
    recipe_id || null,

    combo_items
      ? JSON.stringify(combo_items)
      : null,

    addon_items
      ? JSON.stringify(addon_items)
      : null
  )
  .run();

  // =====================
  // SUCCESS
  // =====================

  return c.json({
    success: true
  });

});

// =====================
// UPDATE MENU ITEM
// + ONLINE PRICE
// + RECIPE
// + ADD-ONS
// =====================
app.post("/menu/update", async (c) => {

  const payload = await authenticate(c);

  if (!payload) {
    return c.json(
      { error: "Unauthorized" },
      401
    );
  }

  try {

    const body = await c.req.json();

    let {
      id,
      name,
      price,
      online_price,
      section,
      recipe_id,
      addon_items
    } = body;


    // =====================
    // BASIC VALIDATION
    // =====================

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


    // =====================
    // ONLINE PRICE
    // =====================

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


    // =====================
    // NORMALIZE SECTION
    // =====================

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


    // =====================
    // GET CURRENT ITEM
    // =====================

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
        payload.location_id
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


    // =====================
    // VALIDATE RECIPE
    // =====================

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
          payload.location_id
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


    // =====================
    // NORMALIZE ADD-ONS
    // =====================

    if (!Array.isArray(addon_items)) {
      addon_items = [];
    }


    // =====================
    // ADD-ONS CANNOT HAVE
    // THEIR OWN ADD-ONS
    // =====================

    if (section === "Add-ons") {

      addon_items = [];

    }


    // =====================
    // VALIDATE ADD-ON IDS
    // =====================

    if (
      section !== "Add-ons" &&
      addon_items.length > 0
    ) {

      const uniqueAddonIds =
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


      // =====================
      // VERIFY ADD-ONS
      // BELONG TO LOCATION
      // AND ARE ACTUALLY ADD-ONS
      // =====================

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
          payload.location_id
        )
        .all();


      const validIds =
        new Set(
          (addonRows.results || [])
            .map(row =>
              Number(row.id)
            )
        );


      const invalidIds =
        uniqueAddonIds.filter(
          addonId =>
            !validIds.has(addonId)
        );


      if (invalidIds.length > 0) {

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


      // Use unique validated IDs
      addon_items =
        uniqueAddonIds;

    } else {

      addon_items = [];

    }


    // =====================
    // UPDATE MENU ITEM
    // =====================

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
        ? JSON.stringify(addon_items)
        : null,

      id,

      payload.location_id

    )
    .run();


    // =====================
    // SUCCESS
    // =====================

    return c.json({
      success: true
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
// =====================
app.post("/menu/update-recipe", async (c) => {

  const payload = await authenticate(c);
  if (!payload) return c.json({ error: "Unauthorized" }, 401);

  const { menu_id, recipe_id } = await c.req.json();

  if (!menu_id) {
    return c.json({ error: "Menu ID required" }, 400);
  }

  // 🔥 Validate recipe if provided
  if (recipe_id) {

    const recipe = await c.env.DB.prepare(`
      SELECT id
      FROM production_recipes
      WHERE id = ?
      AND location_id = ?
      AND recipe_type = 'final'
    `)
    .bind(recipe_id, payload.location_id)
    .first();

    if (!recipe) {
      return c.json({ error: "Invalid final recipe selected" }, 400);
    }
  }

  await c.env.DB.prepare(`
    UPDATE menu_items
    SET recipe_id = ?
    WHERE id = ?
    AND location_id = ?
    AND is_active = 1
  `)
  .bind(
    recipe_id || null,
    menu_id,
    payload.location_id
  )
  .run();

  return c.json({ success: true });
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
