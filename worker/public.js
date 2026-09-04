import { Hono } from "hono";
import { processLoyalty, generateRewardCode, redeemPoints } from "./loyalty.js";

const app = new Hono();

// =====================
// GET PUBLIC MENU
// + COMBO SUPPORT
// + ADD-ON SUPPORT
// + BADGES
// + LOYALTY
// =====================

app.get("/public/menu/:code", async (c) => {

  const code = c.req.param("code");

  try {

    // =====================================================
    // 1. LOCATION
    // =====================================================

    const location = await c.env.DB.prepare(`
      SELECT
        id,
        location_name,
        brand_name,
        logo_url,
        latitude,
        longitude,
        google_review_url,
        google_map_url,
        instagram_handle,
        languages,
        location_secret
      FROM locations
      WHERE code = ?
    `)
    .bind(code)
    .first();

    if (!location) {
      return c.json({
        error: "Invalid location"
      }, 404);
    }

    const locationId = location.id;


    // =====================================================
    // 2. LANGUAGES
    // =====================================================

    let languages = ["en"];

    try {

      if (location.languages) {
        languages = JSON.parse(location.languages);
      }

    } catch {

      languages = ["en"];

    }


    // =====================================================
    // 3. LOAD ALL ACTIVE MENU ITEMS
    // =====================================================
    //
    // We load Add-ons too.
    //
    // They will NOT be displayed as a normal menu section.
    // They are only used to resolve addon_items.
    //
    // =====================================================

    const itemsResult = await c.env.DB.prepare(`
      SELECT
        id,
        item_name,
        price,
        online_price,
        section,
        group_name,
        is_active,
        recipe_id,
        combo_items,
        addon_items
      FROM menu_items
      WHERE location_id = ?
      AND is_active = 1
      ORDER BY id ASC
    `)
    .bind(locationId)
    .all();

    const allItems =
      itemsResult.results || [];


    // =====================================================
    // 4. CREATE ITEM MAP
    // =====================================================

    const itemMap = {};

    allItems.forEach(item => {
      itemMap[item.id] = item;
    });


    // =====================================================
    // 5. SHIFT STATUS
    // =====================================================

    const shift = await c.env.DB.prepare(`
      SELECT id
      FROM shifts
      WHERE location_id = ?
      AND is_open = 1
      LIMIT 1
    `)
    .bind(locationId)
    .first();


    // =====================================================
    // 6. LOYALTY CONFIG
    // =====================================================

    const loyalty = await c.env.DB.prepare(`
      SELECT
        enabled,
        type,
        visit_target,
        points_per_order,
        reward_type,
        reward_value,
        reward_item_name,
        reward_item_price,
        trigger_mode
      FROM loyalty_configs
      WHERE location_id = ?
    `)
    .bind(locationId)
    .first();


    // =====================================================
    // 7. PROMO
    // =====================================================

    const promoExists = await c.env.DB.prepare(`
      SELECT id
      FROM promotions
      WHERE location_id = ?
      AND is_active = 1
      AND valid_until >= datetime(
        'now',
        '+5 hours',
        '+30 minutes'
      )
      LIMIT 1
    `)
    .bind(locationId)
    .first();


    // =====================================================
    // 8. BESTSELLER - 30 DAYS
    // =====================================================

    const bestsellerData = await c.env.DB.prepare(`
      SELECT
        oi.item_name,
        SUM(oi.quantity) AS total_orders
      FROM order_items oi
      JOIN orders o
        ON oi.order_id = o.id
      WHERE o.location_id = ?
      AND o.created_at >= datetime(
        'now',
        '-30 days'
      )
      AND oi.item_name NOT LIKE '↳%'
      GROUP BY oi.item_name
      ORDER BY total_orders DESC
      LIMIT 1
    `)
    .bind(locationId)
    .all();

    const bestsellerList =
      bestsellerData.results || [];


    // =====================================================
    // 9. POPULAR - 7 DAYS
    // =====================================================

    const popularData = await c.env.DB.prepare(`
      SELECT
        oi.item_name,
        SUM(oi.quantity) AS total_orders
      FROM order_items oi
      JOIN orders o
        ON oi.order_id = o.id
      WHERE o.location_id = ?
      AND o.created_at >= datetime(
        'now',
        '-7 days'
      )
      AND oi.item_name NOT LIKE '↳%'
      GROUP BY oi.item_name
      ORDER BY total_orders DESC
      LIMIT 3
    `)
    .bind(locationId)
    .all();

    const popularList =
      popularData.results || [];


    // =====================================================
    // 10. MOST LOVED
    // =====================================================

    const lovedData = await c.env.DB.prepare(`
      SELECT
        oi.item_name,

        COUNT(
          DISTINCT COALESCE(
            o.customer_mobile,
            o.id
          )
        ) AS repeat_customers

      FROM order_items oi

      JOIN orders o
        ON oi.order_id = o.id

      WHERE o.location_id = ?

      AND oi.item_name NOT LIKE '↳%'

      GROUP BY oi.item_name

      HAVING repeat_customers >= 2

      ORDER BY repeat_customers DESC

      LIMIT 2
    `)
    .bind(locationId)
    .all();

    const lovedList =
      lovedData.results || [];


    // =====================================================
    // 11. BUILD PUBLIC MENU
    // =====================================================

    const menuItems = [];


    for (const originalItem of allItems) {

      // ===================================================
      // ADD-ON ITEMS
      // ===================================================
      //
      // Add-ons should NOT appear as normal menu cards.
      //
      // They remain in itemMap so other products can reference
      // them through addon_items.
      //
      // ===================================================

      if (
        originalItem.section === "Add-ons"
      ) {
        continue;
      }


      // Make a clean copy
      const item = {
        id: originalItem.id,
        item_name: originalItem.item_name,
        price: Number(originalItem.price || 0),
        online_price:
          originalItem.online_price !== null &&
          originalItem.online_price !== undefined
            ? Number(originalItem.online_price)
            : null,

        section:
          originalItem.section,

        group_name:
          originalItem.group_name || null,

        is_active:
          originalItem.is_active,

        recipe_id:
          originalItem.recipe_id || null,

        combo_items: [],

        addon_items: []
      };


      // ===================================================
      // COMBO SUPPORT
      // ===================================================

      if (originalItem.combo_items) {

        let comboIds = [];

        try {

          comboIds =
            JSON.parse(
              originalItem.combo_items
            );

        } catch {

          comboIds = [];

        }

        if (
          Array.isArray(comboIds) &&
          comboIds.length > 0
        ) {

          item.type = "combo";

          item.combo_items =
            comboIds
              .map(id => {

                const comboItem =
                  itemMap[id];

                if (!comboItem) {
                  return null;
                }

                return {
                  id: comboItem.id,
                  item_name:
                    comboItem.item_name,
                  price:
                    Number(
                      comboItem.price || 0
                    ),
                  online_price:
                    comboItem.online_price !== null &&
                    comboItem.online_price !== undefined
                      ? Number(
                          comboItem.online_price
                        )
                      : null,
                  section:
                    comboItem.section || null,
                  is_active:
                    comboItem.is_active
                };

              })
              .filter(Boolean);
        }
      }


      // ===================================================
      // ADD-ON SUPPORT
      // ===================================================

      if (originalItem.addon_items) {

        let addonIds = [];

        try {

          addonIds =
            JSON.parse(
              originalItem.addon_items
            );

        } catch {

          addonIds = [];

        }

        if (
          Array.isArray(addonIds) &&
          addonIds.length > 0
        ) {

          item.addon_items =
            addonIds
              .map(id => {

                const addon =
                  itemMap[id];

                if (!addon) {
                  return null;
                }

                // Safety:
                // only return actual Add-ons
                if (
                  addon.section !== "Add-ons"
                ) {
                  return null;
                }

                return {
                  id: addon.id,

                  item_name:
                    addon.item_name,

                  price:
                    Number(
                      addon.price || 0
                    ),

                  online_price:
                    addon.online_price !== null &&
                    addon.online_price !== undefined
                      ? Number(
                          addon.online_price
                        )
                      : null,

                  section:
                    addon.section,

                  is_active:
                    addon.is_active
                };

              })
              .filter(Boolean);
        }
      }


      // ===================================================
      // BADGES
      // ===================================================

      const bestsellerIndex =
        bestsellerList.findIndex(
          r =>
            r.item_name ===
            originalItem.item_name
        );

      const popularIndex =
        popularList.findIndex(
          r =>
            r.item_name ===
            originalItem.item_name
        );

      const lovedIndex =
        lovedList.findIndex(
          r =>
            r.item_name ===
            originalItem.item_name
        );


      // ===================================================
      // MOST LOVED
      // =====================================================

      if (
        lovedIndex >= 0 &&
        lovedIndex <= 2
      ) {

        item.badge =
          "most_loved";

      }

      // ===================================================
      // BESTSELLER
      // =====================================================

      else if (
        bestsellerIndex >= 0 &&
        bestsellerIndex <= 2
      ) {

        item.badge =
          "bestseller";

      }

      // ===================================================
      // POPULAR
      // =====================================================

      else if (
        popularIndex >= 0 &&
        popularIndex <= 4
      ) {

        item.badge =
          "popular";

      }


      // ===================================================
      // ADD TO PUBLIC MENU
      // ===================================================

      menuItems.push(item);
    }


    // =====================================================
    // 12. LOYALTY RESPONSE
    // =====================================================

    let loyaltyResponse = {
      enabled: false
    };

    if (
      loyalty &&
      loyalty.enabled
    ) {

      loyaltyResponse = {

        enabled: true,

        type:
          loyalty.type ||
          "visit_based",

        visit_target:
          loyalty.visit_target || 10,

        points_per_order:
          loyalty.points_per_order || 0,

        reward_type:
          loyalty.reward_type ||
          "free_item",

        reward_value:
          loyalty.reward_value || null,

        reward_item_name:
          loyalty.reward_item_name || null,

        reward_item_price:
          loyalty.reward_item_price || null,

        trigger_mode:
          loyalty.trigger_mode ||
          "order"
      };


      // =================================================
      // POINTS MODE
      // =================================================

      if (
        loyalty.type ===
        "points_based"
      ) {

        loyaltyResponse
          .reward_item_name = null;

        loyaltyResponse
          .reward_item_price = null;
      }
    }


    console.log(
      "🎯 PUBLIC LOYALTY CONFIG:",
      loyaltyResponse
    );


    // =====================================================
    // DEBUG ADD-ONS
    // =====================================================

    console.log(
      "🧀 PUBLIC MENU ADD-ON CHECK:"
    );

    menuItems.forEach(item => {

      if (
        Array.isArray(
          item.addon_items
        ) &&
        item.addon_items.length > 0
      ) {

        console.log(
          `➕ ${item.item_name}:`,
          item.addon_items
        );

      }

    });


    // =====================================================
    // 13. RESPONSE
    // =====================================================

    return c.json({

      location_name:
        location.location_name,

      brand_name:
        location.brand_name ||
        "FoodStop",

      logo_url:
        location.logo_url ||
        "/logo.png",

      latitude:
        location.latitude,

      longitude:
        location.longitude,

      google_review_url:
        location.google_review_url,

      google_map_url:
        location.google_map_url,

      instagram_handle:
        location.instagram_handle,

      location_secret:
        location.location_secret,

      shift_open:
        !!shift,

      // 🌐 LANGUAGES
      languages,

      // 🎯 LOYALTY
      loyalty:
        loyaltyResponse,

      // 🎁 PROMOS
      promo_enabled:
        !!promoExists,

      // 🍔 MENU
      items:
        menuItems

    });

  } catch (err) {

    console.error(
      "🔥 PUBLIC MENU ERROR:",
      err
    );

    return c.json({

      success: false,

      error:
        err.message ||
        "Failed to load public menu"

    }, 500);
  }

});

// =====================
// PUBLIC ORDER
// DB PRICE + COMBO + ADD-ON + FOOD COST
// SHIFT / KOT SAFE
// =====================

app.post("/public/order", async (c) => {

  console.log("🔥 [ORDER API] HIT");

  let body = {};

  try {

    body = await c.req.json();

  } catch {

    return c.json({
      success: false,
      error: "Invalid JSON"
    }, 400);

  }


  // =====================================================
  // REQUEST DATA
  // =====================================================

  const location_code =
    String(
      body?.location_code || ""
    ).trim();

  const items =
    Array.isArray(body?.items)
      ? body.items
      : [];

  const mobile =
    String(
      body?.mobile || ""
    ).replace(/\D/g, "");

  const tableNo =
    body?.table_no || null;


  if (
    !location_code ||
    items.length === 0
  ) {

    return c.json({
      success: false,
      error: "Invalid request"
    }, 400);

  }


  try {

    // =====================================================
    // LOCATION
    // =====================================================

    const location =
      await c.env.DB.prepare(`
        SELECT
          id
        FROM locations
        WHERE code = ?
        LIMIT 1
      `)
      .bind(
        location_code
      )
      .first();


    if (!location) {

      return c.json({
        success: false,
        error: "Invalid location"
      }, 404);

    }


    const locationId =
      Number(location.id);


    // =====================================================
    // ACTIVE SHIFT
    // =====================================================

    const shift =
      await c.env.DB.prepare(`
        SELECT
          id,
          kot_counter,
          bill_counter
        FROM shifts
        WHERE location_id = ?
        AND is_open = 1
        LIMIT 1
      `)
      .bind(
        locationId
      )
      .first();


    if (!shift) {

      return c.json({
        success: false,
        error: "NO_ACTIVE_SHIFT"
      }, 400);

    }


    // =====================================================
    // NEXT KOT
    // =====================================================

    const kotUpdate =
      await c.env.DB.prepare(`
        UPDATE shifts
        SET
          kot_counter =
            COALESCE(
              kot_counter,
              0
            ) + 1
        WHERE id = ?
        AND location_id = ?
        AND is_open = 1
        RETURNING
          kot_counter
      `)
      .bind(
        shift.id,
        locationId
      )
      .first();


    if (!kotUpdate) {

      return c.json({
        success: false,
        error: "Unable to generate KOT"
      }, 400);

    }


    const kotNumber =
      Number(
        kotUpdate.kot_counter
      );


    // =====================================================
    // GST CONFIG
    // =====================================================

    const tax =
      await c.env.DB.prepare(`
        SELECT
          gst_enabled,
          gst_rate,
          gst_type
        FROM location_tax_config
        WHERE location_id = ?
        LIMIT 1
      `)
      .bind(
        locationId
      )
      .first();


    const gstEnabled =
      Number(
        tax?.gst_enabled || 0
      ) === 1;


    const gstRate =
      Number(
        tax?.gst_rate || 0
      );


    const gstType =
      tax?.gst_type ||
      "exclusive";


    // =====================================================
    // CREATE EMPTY ORDER
    //
    // IMPORTANT:
    // We create the order first with 0 totals.
    //
    // Final totals are calculated from the actual
    // order_items inserted below.
    // =====================================================

    const result =
      await c.env.DB.prepare(`
        INSERT INTO orders (
          location_id,
          shift_id,
          kot_number,

          total_amount,
          final_amount,

          gst_enabled,
          gst_rate,
          gst_amount,

          customer_mobile,

          status,
          created_at,

          table_no,
          order_source
        )

        VALUES (
          ?, ?, ?,

          0, 0,

          ?, ?, 0,

          ?,

          'pending',

          datetime(
            'now',
            '+5 hours',
            '+30 minutes'
          ),

          ?,
          'ONLINE'
        )
      `)
      .bind(

        locationId,

        shift.id,

        kotNumber,

        gstEnabled ? 1 : 0,

        gstRate,

        mobile || null,

        tableNo

      )
      .run();


    const orderId =
      Number(
        result.meta.last_row_id
      );


    if (!orderId) {

      return c.json({
        success: false,
        error: "Failed to create order"
      }, 500);

    }


    // =====================================================
    // BATCH QUERIES
    // =====================================================

    const queries = [];


    // =====================================================
    // PROCESS ITEMS
    // =====================================================

    for (
      const item of items
    ) {

      const name =
        String(
          item?.item_name ||
          item?.name ||
          ""
        ).trim();


      const qty =
        Number(
          item?.quantity || 1
        );


      if (
        !name ||
        qty <= 0
      ) {
        continue;
      }


      // ===================================================
      // NORMALIZE ADD-ONS
      // ===================================================

      const addons =
        Array.isArray(
          item?.addons
        )
          ? item.addons
          : [];


      // ===================================================
      // FIND REAL MAIN MENU ITEM
      //
      // NEVER TRUST FRONTEND PRICE
      // ===================================================

      let menuItem = null;


      const itemId =
        Number(
          item?.id || 0
        );


      // ---------------------------------------------------
      // FIRST: FIND BY ID
      // ---------------------------------------------------

      if (itemId) {

        menuItem =
          await c.env.DB.prepare(`
            SELECT
              id,
              item_name,
              price,
              online_price,
              recipe_id,
              combo_items,
              section,
              is_active
            FROM menu_items
            WHERE id = ?
            AND location_id = ?
            AND is_active = 1
            LIMIT 1
          `)
          .bind(
            itemId,
            locationId
          )
          .first();

      }


      // ---------------------------------------------------
      // FALLBACK: FIND BY NAME
      // ---------------------------------------------------

      if (!menuItem) {

        menuItem =
          await c.env.DB.prepare(`
            SELECT
              id,
              item_name,
              price,
              online_price,
              recipe_id,
              combo_items,
              section,
              is_active
            FROM menu_items
            WHERE item_name = ?
            AND location_id = ?
            AND is_active = 1
            LIMIT 1
          `)
          .bind(
            name,
            locationId
          )
          .first();

      }


      if (!menuItem) {

        console.warn(
          "⚠️ MENU ITEM NOT FOUND:",
          name,
          itemId
        );

        continue;

      }


      // ===================================================
      // REAL SELLING PRICE
      //
      // PUBLIC ORDER = ONLINE PRICE
      //
      // Fallback to normal price if online_price
      // is NULL / unavailable.
      // ===================================================

      const price =
        Number(
          menuItem.online_price ??
          menuItem.price ??
          0
        );


      // ===================================================
      // IS COMBO
      // ===================================================

      const isCombo =
        Boolean(
          item?.isCombo
        ) &&
        Array.isArray(
          item?.items
        ) &&
        item.items.length > 0;


      // ===================================================
      // MAIN ITEM FOOD COST
      // ===================================================

      let mainFoodCost = 0;


      if (
        !isCombo &&
        menuItem.recipe_id
      ) {

        const recipe =
          await c.env.DB.prepare(`
            SELECT
              calculated_cost_per_unit
            FROM production_recipes
            WHERE id = ?
            AND location_id = ?
            LIMIT 1
          `)
          .bind(
            menuItem.recipe_id,
            locationId
          )
          .first();


        mainFoodCost =
          Number(
            recipe?.calculated_cost_per_unit ||
            0
          );

      }


      // =====================================================
      // COMBO
      // =====================================================

      if (isCombo) {

        const comboId =
          `cmb_${Date.now()}_${Math.random()
            .toString(36)
            .slice(2, 8)}`;


        // =================================================
        // COMBO PARENT
        // =================================================

        let comboFoodCost =
          0;


        queries.push(

          c.env.DB.prepare(`
            INSERT INTO order_items (

              order_id,
              item_name,

              price,
              quantity,

              kot_number,
              status,

              combo_group_id,
              addon_group_id,

              food_cost

            )

            VALUES (

              ?, ?, ?, ?,

              ?,
              'pending',

              ?, ?,

              ?

            )
          `)
          .bind(

            orderId,

            menuItem.item_name,

            price,

            qty,

            kotNumber,

            comboId,

            null,

            0

          )

        );


        // =================================================
        // COMBO CHILDREN
        // =================================================

        for (
          const sub of item.items
        ) {

          const subName =
            String(
              sub?.name ||
              sub?.item_name ||
              ""
            ).trim();


          const subQty =
            Number(
              sub?.quantity ||
              qty ||
              1
            );


          if (!subName) {
            continue;
          }


          // ===============================================
          // FIND CHILD MENU ITEM
          // ===============================================

          let subMenuItem =
            null;


          const subId =
            Number(
              sub?.id || 0
            );


          if (subId) {

            subMenuItem =
              await c.env.DB.prepare(`
                SELECT
                  id,
                  item_name,
                  recipe_id
                FROM menu_items
                WHERE id = ?
                AND location_id = ?
                AND is_active = 1
                LIMIT 1
              `)
              .bind(
                subId,
                locationId
              )
              .first();

          }


          if (!subMenuItem) {

            subMenuItem =
              await c.env.DB.prepare(`
                SELECT
                  id,
                  item_name,
                  recipe_id
                FROM menu_items
                WHERE item_name = ?
                AND location_id = ?
                AND is_active = 1
                LIMIT 1
              `)
              .bind(
                subName,
                locationId
              )
              .first();

          }


          // ===============================================
          // CHILD FOOD COST
          // ===============================================

          let childFoodCost =
            0;


          if (
            subMenuItem?.recipe_id
          ) {

            const subRecipe =
              await c.env.DB.prepare(`
                SELECT
                  calculated_cost_per_unit
                FROM production_recipes
                WHERE id = ?
                AND location_id = ?
                LIMIT 1
              `)
              .bind(
                subMenuItem.recipe_id,
                locationId
              )
              .first();


            childFoodCost =
              Number(
                subRecipe?.calculated_cost_per_unit ||
                0
              );

          }


          comboFoodCost +=
            childFoodCost *
            subQty;


          // ===============================================
          // COMBO CHILD LINE
          // ===============================================

          queries.push(

            c.env.DB.prepare(`
              INSERT INTO order_items (

                order_id,
                item_name,

                price,
                quantity,

                kot_number,
                status,

                combo_group_id,
                addon_group_id,

                food_cost

              )

              VALUES (

                ?, ?,

                0,
                ?,

                ?,
                'pending',

                ?,
                ?,

                ?

              )
            `)
            .bind(

              orderId,

              "↳ " + subName,

              subQty,

              kotNumber,

              comboId,

              null,

              childFoodCost * subQty

            )

          );

        }


        // =================================================
        // SAVE COMBO PARENT FOOD COST
        // =================================================

        queries.push(

          c.env.DB.prepare(`
            UPDATE order_items
            SET
              food_cost = ?
            WHERE order_id = ?
            AND combo_group_id = ?
            AND item_name = ?
            AND price > 0
          `)
          .bind(

            comboFoodCost,

            orderId,

            comboId,

            menuItem.item_name

          )

        );


        // =================================================
        // COMBO ADD-ONS
        // =================================================

        if (
          addons.length > 0
        ) {

          const addonGroupId =
            `add_${Date.now()}_${Math.random()
              .toString(36)
              .slice(2, 8)}`;


          // -------------------------------------------------
          // LINK ADD-ON GROUP TO COMBO PARENT
          // -------------------------------------------------

          queries.push(

            c.env.DB.prepare(`
              UPDATE order_items
              SET addon_group_id = ?
              WHERE order_id = ?
              AND combo_group_id = ?
              AND item_name = ?
              AND price > 0
            `)
            .bind(

              addonGroupId,

              orderId,

              comboId,

              menuItem.item_name

            )

          );


          for (
            const addon of addons
          ) {

            const addonName =
              String(
                addon?.item_name ||
                addon?.name ||
                ""
              ).trim();


            const addonId =
              Number(
                addon?.id || 0
              );


            if (!addonName) {
              continue;
            }


            // =============================================
            // FIND ADD-ON
            // =============================================

            let addonMenuItem =
              null;


            // ---------------------------------------------
            // FIRST: FIND BY ID
            // ---------------------------------------------

            if (addonId) {

              addonMenuItem =
                await c.env.DB.prepare(`
                  SELECT
                    id,
                    item_name,
                    price,
                    online_price,
                    recipe_id
                  FROM menu_items
                  WHERE id = ?
                  AND location_id = ?
                  AND section = 'Add-ons'
                  AND is_active = 1
                  LIMIT 1
                `)
                .bind(
                  addonId,
                  locationId
                )
                .first();

            }


            // ---------------------------------------------
            // FALLBACK: FIND BY NAME
            // ---------------------------------------------

            if (!addonMenuItem) {

              addonMenuItem =
                await c.env.DB.prepare(`
                  SELECT
                    id,
                    item_name,
                    price,
                    online_price,
                    recipe_id
                  FROM menu_items
                  WHERE item_name = ?
                  AND location_id = ?
                  AND section = 'Add-ons'
                  AND is_active = 1
                  LIMIT 1
                `)
                .bind(
                  addonName,
                  locationId
                )
                .first();

            }


            if (!addonMenuItem) {

              console.warn(
                "⚠️ ADD-ON MENU ITEM NOT FOUND:",
                addonName,
                addonId
              );

              continue;

            }


            // =============================================
            // REAL ADD-ON PRICE
            // =============================================

            const addonPrice =
              Number(
                addonMenuItem.online_price ??
                addonMenuItem.price ??
                0
              );


            const addonQty =
              Number(
                addon?.quantity || 1
              );


            // =============================================
            // ADD-ON FOOD COST
            // =============================================

            let addonUnitCost =
              0;


            if (
              addonMenuItem.recipe_id
            ) {

              const addonRecipe =
                await c.env.DB.prepare(`
                  SELECT
                    calculated_cost_per_unit
                  FROM production_recipes
                  WHERE id = ?
                  AND location_id = ?
                  LIMIT 1
                `)
                .bind(
                  addonMenuItem.recipe_id,
                  locationId
                )
                .first();


              addonUnitCost =
                Number(
                  addonRecipe?.calculated_cost_per_unit ||
                  0
                );

            }


            const addonFoodCost =
              addonUnitCost *
              addonQty *
              qty;


            console.log(
              "➕ PUBLIC COMBO ADD-ON:",
              {
                orderId,
                addonName,
                addonPrice,
                addonQty,
                addonFoodCost,
                kotNumber
              }
            );


            // =============================================
            // INSERT COMBO ADD-ON
            // =============================================

            queries.push(

              c.env.DB.prepare(`
                INSERT INTO order_items (

                  order_id,
                  item_name,

                  price,
                  quantity,

                  kot_number,
                  status,

                  combo_group_id,
                  addon_group_id,

                  food_cost

                )

                VALUES (

                  ?, ?, ?, ?,

                  ?,
                  'pending',

                  ?,
                  ?,

                  ?

                )
              `)
              .bind(

                orderId,

                "↳ + " +
                addonMenuItem.item_name,

                addonPrice,

                addonQty * qty,

                kotNumber,

                comboId,

                addonGroupId,

                addonFoodCost

              )

            );

          }

        }

      }


      // =====================================================
      // NORMAL ITEM
      // =====================================================

      else {

        let addonGroupId =
          null;


        if (
          addons.length > 0
        ) {

          addonGroupId =
            `add_${Date.now()}_${Math.random()
              .toString(36)
              .slice(2, 8)}`;

        }


        // =================================================
        // MAIN ITEM
        // =================================================

        queries.push(

          c.env.DB.prepare(`
            INSERT INTO order_items (

              order_id,
              item_name,

              price,
              quantity,

              kot_number,
              status,

              combo_group_id,
              addon_group_id,

              food_cost

            )

            VALUES (

              ?, ?, ?, ?,

              ?,
              'pending',

              NULL,
              ?,

              ?

            )
          `)
          .bind(

            orderId,

            menuItem.item_name,

            price,

            qty,

            kotNumber,

            addonGroupId,

            mainFoodCost

          )

        );


        // =================================================
        // NORMAL ITEM ADD-ONS
        // =================================================

        for (
          const addon of addons
        ) {

          const addonName =
            String(
              addon?.item_name ||
              addon?.name ||
              ""
            ).trim();


          const addonId =
            Number(
              addon?.id || 0
            );


          if (!addonName) {
            continue;
          }


          // ===============================================
          // FIND ADD-ON
          // ===============================================

          let addonMenuItem =
            null;


          // -----------------------------------------------
          // FIRST: FIND BY ID
          // -----------------------------------------------

          if (addonId) {

            addonMenuItem =
              await c.env.DB.prepare(`
                SELECT
                  id,
                  item_name,
                  price,
                  online_price,
                  recipe_id
                FROM menu_items
                WHERE id = ?
                AND location_id = ?
                AND section = 'Add-ons'
                AND is_active = 1
                LIMIT 1
              `)
              .bind(
                addonId,
                locationId
              )
              .first();

          }


          // -----------------------------------------------
          // FALLBACK: FIND BY NAME
          // -----------------------------------------------

          if (!addonMenuItem) {

            addonMenuItem =
              await c.env.DB.prepare(`
                SELECT
                  id,
                  item_name,
                  price,
                  online_price,
                  recipe_id
                FROM menu_items
                WHERE item_name = ?
                AND location_id = ?
                AND section = 'Add-ons'
                AND is_active = 1
                LIMIT 1
              `)
              .bind(
                addonName,
                locationId
              )
              .first();

          }


          if (!addonMenuItem) {

            console.warn(
              "⚠️ ADD-ON MENU ITEM NOT FOUND:",
              addonName,
              addonId
            );

            continue;

          }


          // ===============================================
          // REAL ADD-ON PRICE
          // ===============================================

          const addonPrice =
            Number(
              addonMenuItem.online_price ??
              addonMenuItem.price ??
              0
            );


          const addonQty =
            Number(
              addon?.quantity || 1
            );


          // ===============================================
          // ADD-ON FOOD COST
          // ===============================================

          let addonUnitCost =
            0;


          if (
            addonMenuItem.recipe_id
          ) {

            const addonRecipe =
              await c.env.DB.prepare(`
                SELECT
                  calculated_cost_per_unit
                FROM production_recipes
                WHERE id = ?
                AND location_id = ?
                LIMIT 1
              `)
              .bind(
                addonMenuItem.recipe_id,
                locationId
              )
              .first();


            addonUnitCost =
              Number(
                addonRecipe?.calculated_cost_per_unit ||
                0
              );

          }


          const addonFoodCost =
            addonUnitCost *
            addonQty *
            qty;


          console.log(
            "➕ PUBLIC ADD-ON:",
            {
              orderId,
              addonName,
              addonPrice,
              addonQty,
              addonFoodCost,
              kotNumber
            }
          );


          // ===============================================
          // INSERT ADD-ON
          // ===============================================

          queries.push(

            c.env.DB.prepare(`
              INSERT INTO order_items (

                order_id,
                item_name,

                price,
                quantity,

                kot_number,
                status,

                combo_group_id,
                addon_group_id,

                food_cost

              )

              VALUES (

                ?, ?, ?, ?,

                ?,
                'pending',

                NULL,
                ?,

                ?

              )
            `)
            .bind(

              orderId,

              "↳ + " +
              addonMenuItem.item_name,

              addonPrice,

              addonQty * qty,

              kotNumber,

              addonGroupId,

              addonFoodCost

            )

          );

        }

      }

    }


    // =====================================================
    // EXECUTE BATCH
    // =====================================================

    if (
      queries.length > 0
    ) {

      await c.env.DB.batch(
        queries
      );

    }


    // =====================================================
    // VERIFY ITEMS
    // =====================================================

    const itemCount =
      await c.env.DB.prepare(`
        SELECT
          COUNT(*) AS count
        FROM order_items
        WHERE order_id = ?
      `)
      .bind(
        orderId
      )
      .first();


    if (
      Number(
        itemCount?.count || 0
      ) === 0
    ) {

      await c.env.DB.prepare(`
        DELETE FROM orders
        WHERE id = ?
        AND location_id = ?
      `)
      .bind(
        orderId,
        locationId
      )
      .run();


      return c.json({
        success: false,
        error: "No valid menu items were added"
      }, 400);

    }


    // =====================================================
    // RECALCULATE SUBTOTAL FROM DATABASE
    //
    // combo children have price = 0
    // main items count
    // normal items count
    // add-ons count
    // =====================================================

    const totalResult =
      await c.env.DB.prepare(`
        SELECT
          COALESCE(
            SUM(
              price * quantity
            ),
            0
         ) AS total
        FROM order_items
        WHERE order_id = ?
        AND status NOT IN (
          'cancelled',
          'wasted'
        )
        AND combo_group_id IS NULL
      `)
      .bind(
        orderId
      )
      .first();


    let subtotal =
      Number(
        totalResult?.total || 0
      );

    // =====================================================
    // GST
    // =====================================================

    let gstAmount = 0;

    let finalTotal =
      subtotal;


    if (
      gstEnabled &&
      gstRate > 0
    ) {

      // ---------------------------------------------------
      // GST INCLUSIVE
      // ---------------------------------------------------

      if (
        gstType === "inclusive"
      ) {

        gstAmount =
          subtotal -
          (
            subtotal /
            (
              1 +
              gstRate / 100
            )
          );


        finalTotal =
          subtotal;

      }


      // ---------------------------------------------------
      // GST EXCLUSIVE
      // ---------------------------------------------------

      else {

        gstAmount =
          (
            subtotal *
            gstRate
          ) / 100;


        finalTotal =
          subtotal +
          gstAmount;

      }

    }


    subtotal =
      Number(
        subtotal.toFixed(2)
      );


    gstAmount =
      Number(
        gstAmount.toFixed(2)
      );


    finalTotal =
      Number(
        finalTotal.toFixed(2)
      );


    // =====================================================
    // UPDATE ORDER TOTALS
    // =====================================================

    await c.env.DB.prepare(`
      UPDATE orders
      SET
        total_amount = ?,
        final_amount = ?,
        gst_amount = ?,
        gst_enabled = ?,
        gst_rate = ?
      WHERE id = ?
      AND location_id = ?
    `)
    .bind(

      subtotal,

      finalTotal,

      gstAmount,

      gstEnabled ? 1 : 0,

      gstRate,

      orderId,

      locationId

    )
    .run();


    // =====================================================
    // RESPONSE
    // =====================================================

    return c.json({

      success: true,

      order_id:
        orderId,

      kot:
        kotNumber,

      shift_id:
        shift.id,

      total:
        subtotal,

      final_total:
        finalTotal,

      gst:
        gstAmount

    });


  } catch (err) {

    console.error(
      "PUBLIC ORDER ERROR:",
      err
    );


    return c.json({

      success: false,

      error:
        err.message ||
        "Internal Server Error"

    }, 500);

  }

});

// =====================
// PUBLIC ADD ITEMS
// DB PRICE + COMBO + ADD-ON + FOOD COST
// SAME ORDER / NEW KOT
// =====================

app.post("/public/add-items", async (c) => {

  console.log("🔥 [ADD ITEMS API] HIT");

  let body = {};

  try {

    body = await c.req.json();

  } catch {

    return c.json({
      success: false,
      error: "Invalid JSON"
    }, 400);

  }


  // =====================================================
  // REQUEST
  // =====================================================

  const order_id =
    Number(
      body?.order_id || 0
    );

  const items =
    Array.isArray(body?.items)
      ? body.items
      : [];

  const mobile =
    String(
      body?.mobile || ""
    ).replace(/\D/g, "");


  if (
    !order_id ||
    items.length === 0
  ) {

    return c.json({
      success: false,
      error: "Invalid request"
    }, 400);

  }


  try {

    // =====================================================
    // GET EXISTING ORDER
    // =====================================================

    const order =
      await c.env.DB.prepare(`
        SELECT
          id,
          location_id,
          shift_id,
          status,
          customer_mobile
        FROM orders
        WHERE id = ?
        LIMIT 1
      `)
      .bind(
        order_id
      )
      .first();


    if (!order) {

      return c.json({
        success: false,
        error: "Order not found"
      }, 404);

    }


    const locationId =
      Number(
        order.location_id
      );


    // =====================================================
    // CUSTOMER OWNERSHIP
    //
    // If mobile is supplied, verify it belongs to order.
    // This keeps compatibility with existing frontend
    // while preventing another customer from modifying
    // a known order_id.
    // =====================================================

    if (mobile) {

      const orderMobile =
        String(
          order.customer_mobile || ""
        ).replace(/\D/g, "");


      if (
        orderMobile &&
        orderMobile !== mobile
      ) {

        console.warn(
          "⚠️ ADD ITEMS MOBILE MISMATCH:",
          {
            order_id,
            requestMobile: mobile,
            orderMobile
          }
        );


        return c.json({
          success: false,
          error: "ORDER_ACCESS_DENIED"
        }, 403);

      }

    }


    // =====================================================
    // DON'T ALLOW ADDING TO CANCELLED / PAID ORDER
    // =====================================================

    if (
      order.status === "cancelled"
    ) {

      return c.json({
        success: false,
        error: "Order is cancelled"
      }, 400);

    }


    if (
      order.status === "paid"
    ) {

      return c.json({
        success: false,
        error: "Order is already paid"
      }, 400);

    }


    // =====================================================
    // VERIFY SHIFT
    // =====================================================

    const shift =
      await c.env.DB.prepare(`
        SELECT
          id,
          kot_counter
        FROM shifts
        WHERE id = ?
        AND location_id = ?
        AND is_open = 1
        LIMIT 1
      `)
      .bind(
        order.shift_id,
        locationId
      )
      .first();


    if (!shift) {

      return c.json({
        success: false,
        error: "NO_ACTIVE_SHIFT"
      }, 400);

    }


    // =====================================================
    // GST CONFIG
    // =====================================================

    const tax =
      await c.env.DB.prepare(`
        SELECT
          gst_enabled,
          gst_rate,
          gst_type
        FROM location_tax_config
        WHERE location_id = ?
        LIMIT 1
      `)
      .bind(
        locationId
      )
      .first();


    const gstEnabled =
      Number(
        tax?.gst_enabled || 0
      ) === 1;


    const gstRate =
      Number(
        tax?.gst_rate || 0
      );


    const gstType =
      tax?.gst_type ||
      "exclusive";


    // =====================================================
    // NEXT KOT
    //
    // IMPORTANT:
    // ADD-ITEMS = SAME ORDER + NEW KOT
    // =====================================================

    const kotUpdate =
      await c.env.DB.prepare(`
        UPDATE shifts

        SET
          kot_counter =
            COALESCE(
              kot_counter,
              0
            ) + 1

        WHERE id = ?
        AND location_id = ?
        AND is_open = 1

        RETURNING
          kot_counter
      `)
      .bind(
        order.shift_id,
        locationId
      )
      .first();


    if (!kotUpdate) {

      return c.json({
        success: false,
        error: "Unable to generate KOT"
      }, 400);

    }


    const kotNumber =
      Number(
        kotUpdate.kot_counter
      );


    // =====================================================
    // BATCH QUERIES
    // =====================================================

    const queries = [];


    // =====================================================
    // INSERT ITEMS
    // =====================================================

    for (
      const item of items
    ) {

      const name =
        String(
          item?.item_name ||
          item?.name ||
          ""
        ).trim();


      const qty =
        Number(
          item?.quantity || 1
        );


      if (
        !name ||
        qty <= 0
      ) {
        continue;
      }


      // ===================================================
      // ADD-ONS
      // ===================================================

      const addons =
        Array.isArray(
          item?.addons
        )
          ? item.addons
          : [];


      // ===================================================
      // FIND REAL MAIN MENU ITEM
      //
      // 1. ID
      // 2. NAME FALLBACK
      // ===================================================

      let menuItem =
        null;


      const itemId =
        Number(
          item?.id || 0
        );


      // ---------------------------------------------------
      // FIND BY ID
      // ---------------------------------------------------

      if (itemId) {

        menuItem =
          await c.env.DB.prepare(`
            SELECT
              id,
              item_name,
              price,
              online_price,
              recipe_id,
              combo_items,
              section,
              is_active
            FROM menu_items
            WHERE id = ?
            AND location_id = ?
            AND is_active = 1
            LIMIT 1
          `)
          .bind(
            itemId,
            locationId
          )
          .first();

      }


      // ---------------------------------------------------
      // FALLBACK BY NAME
      // ---------------------------------------------------

      if (!menuItem) {

        menuItem =
          await c.env.DB.prepare(`
            SELECT
              id,
              item_name,
              price,
              online_price,
              recipe_id,
              combo_items,
              section,
              is_active
            FROM menu_items
            WHERE item_name = ?
            AND location_id = ?
            AND is_active = 1
            LIMIT 1
          `)
          .bind(
            name,
            locationId
          )
          .first();

      }


      if (!menuItem) {

        console.warn(
          "⚠️ ADD ITEMS MENU ITEM NOT FOUND:",
          {
            name,
            itemId,
            order_id,
            kotNumber
          }
        );

        continue;

      }


      // ===================================================
      // REAL ONLINE PRICE
      // ===================================================

      const price =
        Number(
          menuItem.online_price ??
          menuItem.price ??
          0
        );


      // ===================================================
      // IS COMBO
      // ===================================================

      const isCombo =
        Boolean(
          item?.isCombo
        ) &&
        Array.isArray(
          item?.items
        ) &&
        item.items.length > 0;


      // ===================================================
      // MAIN FOOD COST
      // ===================================================

      let mainUnitFoodCost =
        0;


      if (
        !isCombo &&
        menuItem.recipe_id
      ) {

        const recipe =
          await c.env.DB.prepare(`
            SELECT
              calculated_cost_per_unit
            FROM production_recipes
            WHERE id = ?
            AND location_id = ?
            LIMIT 1
          `)
          .bind(
            menuItem.recipe_id,
            locationId
          )
          .first();


        mainUnitFoodCost =
          Number(
            recipe?.calculated_cost_per_unit ||
            0
          );

      }


      const mainFoodCost =
        mainUnitFoodCost *
        qty;


      // =====================================================
      // COMBO
      // =====================================================

      if (isCombo) {

        const comboId =
          `cmb_${Date.now()}_${Math.random()
            .toString(36)
            .slice(2, 8)}`;


        let comboFoodCost =
          0;


        // =================================================
        // COMBO ADDON GROUP
        // =================================================

        let addonGroupId =
          null;


        if (
          addons.length > 0
        ) {

          addonGroupId =
            `add_${Date.now()}_${Math.random()
              .toString(36)
              .slice(2, 8)}`;

        }


        // =================================================
        // COMBO PARENT
        // =================================================

        queries.push(

          c.env.DB.prepare(`
            INSERT INTO order_items (

              order_id,
              item_name,

              price,
              quantity,

              kot_number,
              status,

              combo_group_id,
              addon_group_id,

              food_cost

            )

            VALUES (

              ?, ?, ?, ?,

              ?,
              'pending',

              ?, ?,

              ?

            )
          `)
          .bind(

            order_id,

            menuItem.item_name,

            price,

            qty,

            kotNumber,

            comboId,

            addonGroupId,

            0

          )

        );


        // =================================================
        // COMBO CHILDREN
        // =================================================

        for (
          const sub of item.items
        ) {

          const subName =
            String(
              sub?.name ||
              sub?.item_name ||
              ""
            ).trim();


          const subQty =
            Number(
              sub?.quantity ||
              1
            );


          if (
            !subName ||
            subQty <= 0
          ) {
            continue;
          }


          // ===============================================
          // FIND CHILD MENU ITEM
          // ===============================================

          let subMenuItem =
            null;


          const subId =
            Number(
              sub?.id || 0
            );


          if (subId) {

            subMenuItem =
              await c.env.DB.prepare(`
                SELECT
                  id,
                  item_name,
                  recipe_id
                FROM menu_items
                WHERE id = ?
                AND location_id = ?
                AND is_active = 1
                LIMIT 1
              `)
              .bind(
                subId,
                locationId
              )
              .first();

          }


          if (!subMenuItem) {

            subMenuItem =
              await c.env.DB.prepare(`
                SELECT
                  id,
                  item_name,
                  recipe_id
                FROM menu_items
                WHERE item_name = ?
                AND location_id = ?
                AND is_active = 1
                LIMIT 1
              `)
              .bind(
                subName,
                locationId
              )
              .first();

          }


          // ===============================================
          // CHILD FOOD COST
          // ===============================================

          let childUnitCost =
            0;


          if (
            subMenuItem?.recipe_id
          ) {

            const subRecipe =
              await c.env.DB.prepare(`
                SELECT
                  calculated_cost_per_unit
                FROM production_recipes
                WHERE id = ?
                AND location_id = ?
                LIMIT 1
              `)
              .bind(
                subMenuItem.recipe_id,
                locationId
              )
              .first();


            childUnitCost =
              Number(
                subRecipe?.calculated_cost_per_unit ||
                0
              );

          }


          const childFoodCost =
            childUnitCost *
            subQty *
            qty;


          comboFoodCost +=
            childFoodCost;


          // ===============================================
          // COMBO CHILD
          // ===============================================

          queries.push(

            c.env.DB.prepare(`
              INSERT INTO order_items (

                order_id,
                item_name,

                price,
                quantity,

                kot_number,
                status,

                combo_group_id,
                addon_group_id,

                food_cost

              )

              VALUES (

                ?, ?,

                0,
                ?,

                ?,
                'pending',

                ?,
                NULL,

                ?

              )
            `)
            .bind(

              order_id,

              "↳ " + subMenuItem?.item_name ||
              ("↳ " + subName),

              subQty * qty,

              kotNumber,

              comboId,

              childFoodCost

            )

          );

        }


        // =================================================
        // UPDATE COMBO PARENT FOOD COST
        // =================================================

        queries.push(

          c.env.DB.prepare(`
            UPDATE order_items
            SET
              food_cost = ?
            WHERE order_id = ?
            AND kot_number = ?
            AND combo_group_id = ?
            AND price > 0
          `)
          .bind(

            comboFoodCost,

            order_id,

            kotNumber,

            comboId

          )

        );


        // =================================================
        // COMBO ADD-ONS
        // =================================================

        if (
          addons.length > 0
        ) {

          for (
            const addon of addons
          ) {

            const addonName =
              String(
                addon?.item_name ||
                addon?.name ||
                ""
              ).trim();


            const addonId =
              Number(
                addon?.id || 0
              );


            if (!addonName) {
              continue;
            }


            // =============================================
            // FIND ADD-ON
            // =============================================

            let addonMenuItem =
              null;


            if (addonId) {

              addonMenuItem =
                await c.env.DB.prepare(`
                  SELECT
                    id,
                    item_name,
                    price,
                    online_price,
                    recipe_id
                  FROM menu_items
                  WHERE id = ?
                  AND location_id = ?
                  AND section = 'Add-ons'
                  AND is_active = 1
                  LIMIT 1
                `)
                .bind(
                  addonId,
                  locationId
                )
                .first();

            }


            if (!addonMenuItem) {

              addonMenuItem =
                await c.env.DB.prepare(`
                  SELECT
                    id,
                    item_name,
                    price,
                    online_price,
                    recipe_id
                  FROM menu_items
                  WHERE item_name = ?
                  AND location_id = ?
                  AND section = 'Add-ons'
                  AND is_active = 1
                  LIMIT 1
                `)
                .bind(
                  addonName,
                  locationId
                )
                .first();

            }


            if (!addonMenuItem) {

              console.warn(
                "⚠️ COMBO ADD-ON NOT FOUND:",
                addonName
              );

              continue;

            }


            const addonPrice =
              Number(
                addonMenuItem.online_price ??
                addonMenuItem.price ??
                0
              );


            const addonQty =
              Number(
                addon?.quantity || 1
              );


            // =============================================
            // ADD-ON FOOD COST
            // =============================================

            let addonUnitCost =
              0;


            if (
              addonMenuItem.recipe_id
            ) {

              const addonRecipe =
                await c.env.DB.prepare(`
                  SELECT
                    calculated_cost_per_unit
                  FROM production_recipes
                  WHERE id = ?
                  AND location_id = ?
                  LIMIT 1
                `)
                .bind(
                  addonMenuItem.recipe_id,
                  locationId
                )
                .first();


              addonUnitCost =
                Number(
                  addonRecipe?.calculated_cost_per_unit ||
                  0
                );

            }


            const addonFoodCost =
              addonUnitCost *
              addonQty *
              qty;


            console.log(
              "➕ PUBLIC COMBO ADD-ON:",
              {
                order_id,
                kotNumber,
                addonName:
                  addonMenuItem.item_name,
                addonPrice,
                addonQty,
                addonFoodCost
              }
            );


            // =============================================
            // INSERT COMBO ADD-ON
            // =============================================

            queries.push(

              c.env.DB.prepare(`
                INSERT INTO order_items (

                  order_id,
                  item_name,

                  price,
                  quantity,

                  kot_number,
                  status,

                  combo_group_id,
                  addon_group_id,

                  food_cost

                )

                VALUES (

                  ?, ?, ?, ?,

                  ?,
                  'pending',

                  ?,
                  ?,

                  ?

                )
              `)
              .bind(

                order_id,

                "↳ + " +
                addonMenuItem.item_name,

                addonPrice,

                addonQty * qty,

                kotNumber,

                comboId,

                addonGroupId,

                addonFoodCost

              )

            );

          }

        }

      }


      // =====================================================
      // NORMAL ITEM
      // =====================================================

      else {

        // ---------------------------------------------------
        // CREATE ADDON GROUP
        // ---------------------------------------------------

        let addonGroupId =
          null;


        if (
          addons.length > 0
        ) {

          addonGroupId =
            `add_${Date.now()}_${Math.random()
              .toString(36)
              .slice(2, 8)}`;

        }


        // =================================================
        // MAIN ITEM
        // =================================================

        queries.push(

          c.env.DB.prepare(`
            INSERT INTO order_items (

              order_id,
              item_name,

              price,
              quantity,

              kot_number,
              status,

              combo_group_id,
              addon_group_id,

              food_cost

            )

            VALUES (

              ?, ?, ?, ?,

              ?,
              'pending',

              NULL,
              ?,

              ?

            )
          `)
          .bind(

            order_id,

            menuItem.item_name,

            price,

            qty,

            kotNumber,

            addonGroupId,

            mainFoodCost

          )

        );


        // =================================================
        // NORMAL ITEM ADD-ONS
        // =================================================

        for (
          const addon of addons
        ) {

          const addonName =
            String(
              addon?.item_name ||
              addon?.name ||
              ""
            ).trim();


          const addonId =
            Number(
              addon?.id || 0
            );


          if (!addonName) {
            continue;
          }


          // ===============================================
          // FIND ADD-ON
          // ===============================================

          let addonMenuItem =
            null;


          if (addonId) {

            addonMenuItem =
              await c.env.DB.prepare(`
                SELECT
                  id,
                  item_name,
                  price,
                  online_price,
                  recipe_id
                FROM menu_items
                WHERE id = ?
                AND location_id = ?
                AND section = 'Add-ons'
                AND is_active = 1
                LIMIT 1
              `)
              .bind(
                addonId,
                locationId
              )
              .first();

          }


          if (!addonMenuItem) {

            addonMenuItem =
              await c.env.DB.prepare(`
                SELECT
                  id,
                  item_name,
                  price,
                  online_price,
                  recipe_id
                FROM menu_items
                WHERE item_name = ?
                AND location_id = ?
                AND section = 'Add-ons'
                AND is_active = 1
                LIMIT 1
              `)
              .bind(
                addonName,
                locationId
              )
              .first();

          }


          if (!addonMenuItem) {

            console.warn(
              "⚠️ ADD-ON MENU ITEM NOT FOUND:",
              {
                addonName,
                addonId,
                order_id,
                kotNumber
              }
            );

            continue;

          }


          // ===============================================
          // REAL ADD-ON PRICE
          // ===============================================

          const addonPrice =
            Number(
              addonMenuItem.online_price ??
              addonMenuItem.price ??
              0
            );


          const addonQty =
            Number(
              addon?.quantity || 1
            );


          if (
            addonQty <= 0
          ) {
            continue;
          }


          // ===============================================
          // ADD-ON FOOD COST
          // ===============================================

          let addonUnitCost =
            0;


          if (
            addonMenuItem.recipe_id
          ) {

            const addonRecipe =
              await c.env.DB.prepare(`
                SELECT
                  calculated_cost_per_unit
                FROM production_recipes
                WHERE id = ?
                AND location_id = ?
                LIMIT 1
              `)
              .bind(
                addonMenuItem.recipe_id,
                locationId
              )
              .first();


            addonUnitCost =
              Number(
                addonRecipe?.calculated_cost_per_unit ||
                0
              );

          }


          const addonFoodCost =
            addonUnitCost *
            addonQty *
            qty;


          console.log(
            "➕ PUBLIC ADD-ON:",
            {
              order_id,
              kotNumber,
              addonName:
                addonMenuItem.item_name,
              addonPrice,
              addonQty,
              mainQty: qty,
              addonFoodCost
            }
          );


          // ===============================================
          // INSERT ADD-ON
          //
          // DB FORMAT:
          //
          // ↳ + Cheese Sauce
          //
          // Same addon_group_id as parent.
          // ===============================================

          queries.push(

            c.env.DB.prepare(`
              INSERT INTO order_items (

                order_id,
                item_name,

                price,
                quantity,

                kot_number,
                status,

                combo_group_id,
                addon_group_id,

                food_cost

              )

              VALUES (

                ?, ?, ?, ?,

                ?,
                'pending',

                NULL,
                ?,

                ?

              )
            `)
            .bind(

              order_id,

              "↳ + " +
              addonMenuItem.item_name,

              addonPrice,

              addonQty * qty,

              kotNumber,

              addonGroupId,

              addonFoodCost

            )

          );

        }

      }

    }


    // =====================================================
    // EXECUTE ALL INSERTS
    // =====================================================

    if (
      queries.length > 0
    ) {

      await c.env.DB.batch(
        queries
      );

    }


    // =====================================================
    // VERIFY ITEMS
    // =====================================================

    const itemCount =
      await c.env.DB.prepare(`
        SELECT
          COUNT(*) AS count
        FROM order_items
        WHERE order_id = ?
        AND kot_number = ?
      `)
      .bind(
        order_id,
        kotNumber
      )
      .first();


    if (
      Number(
        itemCount?.count || 0
      ) === 0
    ) {

      return c.json({
        success: false,
        error: "No valid items were added"
      }, 400);

    }


    // =====================================================
    // RECALCULATE ENTIRE ORDER TOTAL
    //
    // combo_group_id IS NULL:
    //
    // main item     = included
    // normal item   = included
    // addon         = included
    // combo child   = excluded
    // =====================================================

    const totalResult =
      await c.env.DB.prepare(`
        SELECT
          COALESCE(
            SUM(
              price * quantity
            ),
            0
          ) AS total
        FROM order_items
        WHERE order_id = ?
        AND status NOT IN (
          'cancelled',
          'wasted'
        )
        AND combo_group_id IS NULL
      `)
      .bind(
        order_id
      )
      .first();


    let subtotal =
      Number(
        totalResult?.total || 0
      );


    subtotal =
      Number(
        subtotal.toFixed(2)
      );


    // =====================================================
    // GST
    // =====================================================

    let gstAmount =
      0;


    let finalTotal =
      subtotal;


    if (
      gstEnabled &&
      gstRate > 0
    ) {

      // ---------------------------------------------------
      // GST INCLUSIVE
      // ---------------------------------------------------

      if (
        gstType === "inclusive"
      ) {

        gstAmount =
          subtotal -
          (
            subtotal /
            (
              1 +
              gstRate / 100
            )
          );


        finalTotal =
          subtotal;

      }


      // ---------------------------------------------------
      // GST EXCLUSIVE
      // ---------------------------------------------------

      else {

        gstAmount =
          (
            subtotal *
            gstRate
          ) / 100;


        finalTotal =
          subtotal +
          gstAmount;

      }

    }


    gstAmount =
      Number(
        gstAmount.toFixed(2)
      );


    finalTotal =
      Number(
        finalTotal.toFixed(2)
      );


    // =====================================================
    // UPDATE ORDER TOTALS
    // =====================================================

    await c.env.DB.prepare(`
      UPDATE orders

      SET
        total_amount = ?,
        final_amount = ?,
        gst_amount = ?

      WHERE id = ?
      AND location_id = ?
    `)
    .bind(

      subtotal,

      finalTotal,

      gstAmount,

      order_id,

      locationId

    )
    .run();


    // =====================================================
    // RESPONSE
    // =====================================================

    console.log(
      "✅ PUBLIC ADD ITEMS SUCCESS:",
      {
        order_id,
        kotNumber,
        subtotal,
        gstAmount,
        finalTotal
      }
    );


    return c.json({

      success: true,

      order_id:
        order_id,

      kot:
        kotNumber,

      total_amount:
        subtotal,

      final_amount:
        finalTotal,

      gst_amount:
        gstAmount

    });


  } catch (err) {

    console.error(
      "PUBLIC ADD ITEMS ERROR:",
      err
    );


    return c.json({

      success: false,

      error:
        err.message ||
        "Internal Server Error"

    }, 500);

  }

});

// =====================
// PUBLIC SHIFT STATUS
// =====================
app.get("/public/shift-status/:code", async (c) => {

  const code =
    c.req.param("code")?.trim();

  if (!code) {
    return c.json({
      is_open: false
    });
  }


  try {

    const result =
      await c.env.DB.prepare(`
        SELECT EXISTS(
          SELECT 1
          FROM shifts s
          INNER JOIN locations l
            ON l.id = s.location_id
          WHERE l.code = ?
            AND s.is_open = 1
        ) AS is_open
      `)
      .bind(code)
      .first();


    return c.json({
      is_open:
        Number(
          result?.is_open || 0
        ) === 1
    });

  } catch (err) {

    console.error(
      "[PUBLIC SHIFT STATUS]",
      err
    );

    return c.json({
      is_open: false
    });

  }

});

// =====================
// PUBLIC QR SESSION
// =====================

app.post("/public/start-session/:code", async (c) => {

  const code =
    c.req.param("code")?.trim();

  if (!code) {
    return c.json(
      {
        error: "Invalid location"
      },
      404
    );
  }


  // =====================================================
  // GET LOCATION
  // =====================================================

  const location =
    await c.env.DB.prepare(`
      SELECT id
      FROM locations
      WHERE code = ?
      LIMIT 1
    `)
    .bind(code)
    .first();


  if (!location) {

    return c.json(
      {
        error: "Invalid location"
      },
      404
    );

  }


  // =====================================================
  // CREATE SESSION
  // =====================================================

  const token =
    crypto.randomUUID();


  await c.env.DB.prepare(`
    INSERT INTO public_sessions (
      location_id,
      session_token,
      created_at,
      expires_at
    )
    VALUES (
      ?,
      ?,
      datetime('now','+5 hours','+30 minutes'),
      datetime(
        'now',
        '+5 hours',
        '+30 minutes',
        '+2 hours'
      )
    )
  `)
  .bind(
    location.id,
    token
  )
  .run();


  return c.json({
    session_token: token
  });

});

// =====================
// GET ITEMS BY ORDER + KOT
// ONE QUERY + PRESERVES ORDER CONTEXT
// =====================
app.get("/public/order-items/:order_id/:kot", async (c) => {

  const orderId =
    Number(c.req.param("order_id"));

  const kotNumber =
    Number(c.req.param("kot"));


  if (
    !Number.isInteger(orderId) ||
    orderId <= 0 ||
    !Number.isInteger(kotNumber) ||
    kotNumber <= 0
  ) {

    return c.json(
      {
        success: false,
        error: "Invalid order_id or KOT"
      },
      400
    );

  }


  try {

    const result =
      await c.env.DB.prepare(`
        SELECT
          o.order_mode,
          o.table_no,

          oi.item_name,
          oi.quantity,
          oi.status,
          oi.kot_number,
          oi.id AS order_item_id

        FROM orders o

        LEFT JOIN order_items oi
          ON oi.order_id = o.id
          AND oi.kot_number = ?

        WHERE o.id = ?

        ORDER BY oi.id ASC
      `)
      .bind(
        kotNumber,
        orderId
      )
      .all();


    const rows =
      result.results || [];


    if (!rows.length) {

      return c.json(
        {
          success: false,
          error: "Order not found"
        },
        404
      );

    }


    const firstRow =
      rows[0];


    return c.json({

      success: true,

      order_id:
        orderId,

      kot_number:
        kotNumber,


      order_mode:
        firstRow.order_mode ||
        "QUICK",


      table_no:
        firstRow.table_no ||
        null,


      items:

        rows
          .filter(
            row =>
              row.order_item_id !== null
          )
          .map(
            row => ({

              item_name:
                row.item_name,

              quantity:
                row.quantity,

              status:
                row.status,

              kot_number:
                row.kot_number

            })
          )

    });

  } catch (err) {

    console.error(
      "[PUBLIC ORDER ITEMS]",
      err
    );

    return c.json(
      {
        success: false,
        error: "SERVER_ERROR"
      },
      500
    );

  }

});

// =====================
// LOCATION ACTIVE ORDERS
// OPTIMIZED - SINGLE QUERY
// =====================

app.get(
  "/public/location-active-orders/:code",
  async (c) => {

    const code =
      c.req.param("code");

    try {

      const orders =
        await c.env.DB.prepare(`
          SELECT
            o.kot_number,
            o.status

          FROM orders o

          INNER JOIN locations l
            ON l.id = o.location_id

          WHERE l.code = ?

          AND o.status IN (
            'pending',
            'confirmed',
            'ready',
            'paid'
          )

          ORDER BY
            o.id DESC

          LIMIT 20
        `)
        .bind(code)
        .all();


      return c.json({
        orders:
          orders.results || []
      });

    } catch (err) {

      console.error(
        "LOCATION ACTIVE ORDERS ERROR:",
        err
      );

      return c.json({
        orders: []
      });

    }

  }
);

// =====================
// ORDER STATUS (FINAL FIX)
// =====================
app.get("/public/order-status/:code/:kot", async (c) => {

  const kot = Number(c.req.param("kot"));

  if (!kot || isNaN(kot)) {
    return c.json({ error: "INVALID_KOT" }, 400);
  }

  try {

    const items = await c.env.DB.prepare(`
      SELECT status
      FROM order_items
      WHERE kot_number = ?
    `)
    .bind(kot)
    .all();

    if (!items.results || items.results.length === 0) {
      return c.json({ error: "NOT_FOUND" }, 404);
    }

    const statuses = items.results.map(i => i.status);

    let finalStatus = "pending";

    if (statuses.every(s => s === "ready")) {
      finalStatus = "ready";
    } 
    else if (statuses.some(s => s === "confirmed")) {
      finalStatus = "confirmed";
    }

    return c.json({
      success: true,
      status: finalStatus
    });

  } catch (err) {
    return c.json({ error: err.message }, 500);
  }

});

// =====================
// CUSTOMER ORDERS
// OPTIMIZED
// =====================

app.get(
  "/public/customer-orders/:mobile/:code",
  async (c) => {

    const mobile =
      c.req.param("mobile");

    const code =
      c.req.param("code");


    try {

      // ==========================================
      // 1. GET LOCATION
      // ==========================================

      const location =
        await c.env.DB.prepare(`
          SELECT id
          FROM locations
          WHERE code = ?
          LIMIT 1
        `)
        .bind(code)
        .first();


      if (!location) {

        return c.json({
          orders: []
        });

      }


      // ==========================================
      // 2. GET ALL CUSTOMER ORDERS + KOTS + ITEMS
      //
      // One query instead of:
      //
      // 1 query for KOTs
      // +
      // N queries for items
      //
      // ==========================================

      const rows =
        await c.env.DB.prepare(`
          SELECT

            o.id AS order_id,

            o.created_at,

            oi.kot_number,

            oi.item_name,

            oi.quantity,

            oi.price,

            oi.status AS item_status

          FROM orders o

          JOIN order_items oi
            ON oi.order_id = o.id

          WHERE
            o.location_id = ?
            AND o.customer_mobile = ?

          ORDER BY
            o.id ASC,
            oi.kot_number ASC,
            oi.id ASC
        `)
        .bind(
          location.id,
          mobile
        )
        .all();


      const grouped =
        new Map();


      // ==========================================
      // 3. GROUP ITEMS INTO KOTS
      // ==========================================

      for (
        const row of
        rows.results || []
      ) {

        const key =
          `${row.order_id}:${row.kot_number}`;


        if (
          !grouped.has(key)
        ) {

          grouped.set(
            key,
            {

              order_id:
                row.order_id,

              kot_number:
                row.kot_number,

              created_at:
                row.created_at,

              items: []

            }
          );

        }


        grouped
          .get(key)
          .items
          .push({

            item_name:
              row.item_name,

            quantity:
              row.quantity,

            price:
              row.price,

            status:
              row.item_status

          });

      }


      // ==========================================
      // 4. CALCULATE KOT STATUS
      //
      // Priority:
      //
      // pending
      // confirmed
      // ready
      // paid
      //
      // ==========================================

      const orders =
        Array.from(
          grouped.values()
        );


      for (
        const kot of orders
      ) {

        const statuses =
          kot.items.map(
            item =>
              item.status
          );


        if (
          statuses.includes(
            "pending"
          )
        ) {

          kot.status =
            "pending";

        }
        else if (
          statuses.includes(
            "confirmed"
          )
        ) {

          kot.status =
            "confirmed";

        }
        else if (
          statuses.includes(
            "ready"
          )
        ) {

          kot.status =
            "ready";

        }
        else {

          kot.status =
            "paid";

        }

      }


      // ==========================================
      // 5. PARENT KOT
      //
      // Preserve your existing behavior.
      // Since results are ASC by KOT number,
      // previous KOT becomes parent.
      // ==========================================

      const lastKotPerOrder =
        new Map();


      for (
        const kot of orders
      ) {

        kot.parent_kot =
          lastKotPerOrder.get(
            kot.order_id
          ) || null;


        lastKotPerOrder.set(
          kot.order_id,
          kot.kot_number
        );

      }


      // ==========================================
      // 6. RETURN LATEST FIRST
      //
      // Original endpoint called reverse().
      // ==========================================

      orders.reverse();


      return c.json({

        orders

      });


    }
    catch (err) {

      console.error(
        "CUSTOMER ORDERS ERROR:",
        err
      );


      return c.json(
        {

          orders: []

        },
        500
      );

    }

  }
);

// =====================
// CUSTOMER ORDER HISTORY
// FINAL OPTIMIZED
// =====================

app.get(
  "/public/customer-order-history/:mobile/:code",
  async (c) => {

    const mobile =
      c.req.param("mobile");

    const code =
      c.req.param("code");


    try {

      // ==========================================
      // ONE DATABASE QUERY
      // ==========================================

      const rows =
        await c.env.DB.prepare(`
          SELECT
            oi.order_id,
            oi.item_name,
            oi.quantity,
            oi.price,
            oi.kot_number

          FROM locations l

          JOIN orders o
            ON o.location_id = l.id

          JOIN order_items oi
            ON oi.order_id = o.id
            AND oi.status = 'paid'

          WHERE
            l.code = ?
            AND o.customer_mobile = ?

          ORDER BY
            oi.order_id DESC,
            oi.kot_number ASC,
            oi.id ASC
        `)
        .bind(
          code,
          mobile
        )
        .all();


      // ==========================================
      // GROUP BY ORDER
      // ==========================================

      const grouped =
        new Map();


      for (
        const row of
        rows.results || []
      ) {

        // Skip invalid items
        if (
          !row ||
          !row.item_name
        ) {
          continue;
        }


        let order =
          grouped.get(
            row.order_id
          );


        if (!order) {

          order = {

            order_id:
              row.order_id,

            kot_number:
              row.kot_number,

            items:
              new Map(),

            total:
              0

          };


          grouped.set(
            row.order_id,
            order
          );

        }


        // ========================================
        // KEEP SMALLEST KOT NUMBER
        // ========================================

        if (
          Number(row.kot_number) <
          Number(order.kot_number)
        ) {

          order.kot_number =
            row.kot_number;

        }


        // ========================================
        // GROUP SAME ITEMS
        // ========================================

        let item =
          order.items.get(
            row.item_name
          );


        if (!item) {

          item = {

            item_name:
              row.item_name,

            quantity:
              0

          };


          order.items.set(
            row.item_name,
            item
          );

        }


        const quantity =
          Number(
            row.quantity || 1
          );


        const price =
          Number(
            row.price || 0
          );


        item.quantity +=
          quantity;


        order.total +=
          price * quantity;

      }


      // ==========================================
      // BUILD FINAL RESPONSE
      // ==========================================

      const orders =
        Array.from(
          grouped.values()
        )

        .map(
          order => ({

            order_id:
              order.order_id,

            kot_number:
              order.kot_number,

            items:
              Array.from(
                order.items.values()
              ),

            total:
              order.total,

            status:
              "paid"

          })
        );


      return c.json({

        orders

      });


    }
    catch (err) {

      console.error(
        "CUSTOMER ORDER HISTORY ERROR:",
        err
      );


      return c.json(
        {

          orders: []

        },
        500
      );

    }

  }
);

// =====================
// PUBLIC LOCATIONS
// =====================

app.get("/public/locations", async (c) => {

  try {

    const result =
      await c.env.DB.prepare(`
        SELECT
          location_name,
          code
        FROM locations
        ORDER BY
          location_name ASC
      `)
      .all();


    return c.json({

      locations:
        result.results || []

    });

  }
  catch (err) {

    console.error(
      "PUBLIC LOCATIONS ERROR:",
      err
    );


    return c.json({

      locations: []

    });

  }

});

// =====================
// LOYALTY REGISTER
// OPTIMIZED
// =====================

app.post("/public/loyalty-register", async (c) => {

  try {

    const body =
      await c.req.json();

    const name =
      String(
        body?.name || ""
      ).trim();

    const mobile =
      String(
        body?.mobile || ""
      ).trim();

    const locationCode =
      String(
        body?.location_code || ""
      ).trim();


    // =====================
    // VALIDATION
    // =====================

    if (
      !mobile ||
      !locationCode
    ) {

      return c.json({
        success: false,
        error: "MISSING_FIELDS"
      }, 400);

    }


    // =====================
    // LOCATION LOOKUP
    //
    // Uses idx_locations_code
    // =====================

    const location =
      await c.env.DB.prepare(`
        SELECT id
        FROM locations
        WHERE code = ?
        LIMIT 1
      `)
      .bind(locationCode)
      .first();


    if (
      !location?.id
    ) {

      return c.json({
        success: false,
        error: "INVALID_LOCATION"
      }, 404);

    }


    // =====================
    // INSERT IF NEW
    //
    // Unique index:
    // (location_id, mobile)
    //
    // No SELECT required.
    // =====================

    const result =
      await c.env.DB.prepare(`
        INSERT INTO loyalty_customers
        (
          name,
          mobile,
          location_id,
          visits,
          points,
          reward_status,
          reward_code,
          last_visit_at,
          review_done,
          review_remind_at,
          last_redeemed_at
        )
        VALUES
        (
          ?,
          ?,
          ?,
          0,
          0,
          'none',
          NULL,
          NULL,
          0,
          NULL,
          NULL
        )
        ON CONFLICT (
          location_id,
          mobile
        )
        DO NOTHING
      `)
      .bind(
        name || "Customer",
        mobile,
        location.id
      )
      .run();


    // =====================
    // RESPONSE
    //
    // meta.changes:
    //
    // 1 = newly created
    // 0 = already existed
    // =====================

    const created =
      Number(
        result.meta?.changes || 0
      ) > 0;


    return c.json({

      success: true,

      mobile,

      location_id:
        location.id,

      existing:
        !created

    });


  } catch (err) {

    console.error(
      "LOYALTY REGISTER ERROR:",
      err
    );

    return c.json({

      success: false,

      error:
        "SERVER_ERROR"

    }, 500);

  }

});

// =====================
// LOYALTY STATUS
// OPTIMIZED
// =====================

app.get(
  "/public/loyalty-status/:mobile/:code",
  async (c) => {

    const mobile =
      String(
        c.req.param("mobile") || ""
      ).trim();

    const code =
      String(
        c.req.param("code") || ""
      ).trim();


    // =====================
    // BASIC VALIDATION
    // =====================

    if (
      !mobile ||
      !code
    ) {

      return c.json({
        success: false,
        exists: false,
        error: "MISSING_FIELDS"
      }, 400);

    }


    try {

      // ==========================================
      // 📍 GET LOCATION
      // ==========================================

      const location =
        await c.env.DB.prepare(`
          SELECT id
          FROM locations
          WHERE code = ?
          LIMIT 1
        `)
        .bind(code)
        .first();


      if (!location) {

        return c.json({
          success: false,
          exists: false,
          error: "INVALID_LOCATION"
        }, 404);

      }


      // ==========================================
      // 👤 GET CUSTOMER
      //
      // Cooldown is calculated in this same query.
      // No second loyalty_customers query.
      // ==========================================

      const customer =
        await c.env.DB.prepare(`
          SELECT

            name,

            visits,

            points,

            reward_status,

            reward_code,

            last_redeemed_at,


            CASE

              WHEN
                last_redeemed_at IS NOT NULL

                AND datetime(
                  last_redeemed_at,
                  '+12 hours'
                ) > datetime(
                  'now',
                  '+5 hours',
                  '+30 minutes'
                )

              THEN 1

              ELSE 0

            END AS cooldown_active,


            CASE

              WHEN
                last_redeemed_at IS NOT NULL

              THEN datetime(
                last_redeemed_at,
                '+12 hours'
              )

              ELSE NULL

            END AS next_redeem_time


          FROM loyalty_customers

          WHERE
            mobile = ?
            AND location_id = ?

          LIMIT 1
        `)
        .bind(
          mobile,
          location.id
        )
        .first();


      // ==========================================
      // CUSTOMER NOT FOUND
      // ==========================================

      if (!customer) {

        return c.json({

          success: false,

          exists: false

        });

      }


      // ==========================================
      // ⏱️ COOLDOWN ACTIVE
      // ==========================================

      if (
        Number(
          customer.cooldown_active
        ) === 1
      ) {

        return c.json({

          success: false,

          exists: true,

          error_code:
            "COOLDOWN_ACTIVE",

          message:
            `⏱️ Come back after ${customer.next_redeem_time}`,


          name:
            customer.name,


          visits:
            Number(
              customer.visits || 0
            ),


          points:
            Number(
              customer.points || 0
            ),


          reward_status:
            customer.reward_status,


          reward_code:
            customer.reward_code,


          last_redeemed_at:
            customer.last_redeemed_at,


          next_redeem_time:
            customer.next_redeem_time

        });

      }


      // ==========================================
      // ✅ NORMAL RESPONSE
      // ==========================================

      return c.json({

        success: true,

        exists: true,


        name:
          customer.name,


        visits:
          Number(
            customer.visits || 0
          ),


        points:
          Number(
            customer.points || 0
          ),


        reward_status:
          customer.reward_status,


        reward_code:
          customer.reward_code,


        last_redeemed_at:
          customer.last_redeemed_at


      });


    } catch (err) {

      console.error(
        "LOYALTY STATUS ERROR:",
        err
      );


      return c.json({

        success: false,

        exists: false,

        error:
          "SERVER_ERROR"

      }, 500);

    }

  }
);

// =====================
// REDEEM POINTS
// PUBLIC
// =====================

app.post(
  "/public/redeem-points",
  async (c) => {

    try {

      const body =
        await c.req.json();


      // =====================
      // INPUT
      // =====================

      const mobile =
        String(
          body?.mobile || ""
        ).trim();


      const locationCode =
        String(
          body?.location_code || ""
        ).trim();


      // =====================
      // VALIDATION
      // =====================

      if (
        !mobile ||
        !locationCode
      ) {

        return c.json({

          success: false,

          message:
            "Missing mobile or location"

        }, 400);

      }


      // =====================
      // GET LOCATION
      // =====================

      const location =
        await c.env.DB.prepare(`
          SELECT id
          FROM locations
          WHERE code = ?
          LIMIT 1
        `)
        .bind(locationCode)
        .first();


      if (!location) {

        return c.json({

          success: false,

          message:
            "Invalid location"

        }, 400);

      }


      // =====================
      // REDEEM POINTS
      // =====================

      const result =
        await redeemPoints(
          c,
          mobile,
          location.id
        );


      return c.json(result);


    } catch (err) {

      console.error(
        "PUBLIC REDEEM POINTS ERROR:",
        err
      );


      return c.json({

        success: false,

        message:
          "Server error"

      }, 500);

    }

  }
);

// =====================
// 🔥 PUBLIC LOYALTY CHECK-IN
// OPTIMIZED
// =====================

app.post("/public/loyalty-checkin", async (c) => {

  try {

    const body =
      await c.req.json();


    const mobile =
      String(
        body?.mobile || ""
      ).trim();


    const location_code =
      String(
        body?.location_code || ""
      ).trim();


    const lang =
      body?.lang || "en";


    const kot =
      body?.kot;


    const pin =
      String(
        body?.pin || ""
      ).trim();


    const trigger_mode =
      body?.trigger_mode || "order";


    // =====================
    // 🔐 DAILY PIN GENERATOR
    // =====================

    async function generateDailyPin(
      locationSecret
    ) {

      const today =
        new Date()
          .toISOString()
          .slice(0, 10);


      const raw =
        locationSecret + today;


      const data =
        new TextEncoder()
          .encode(raw);


      const hashBuffer =
        await crypto.subtle.digest(
          "SHA-256",
          data
        );


      const hashArray =
        Array.from(
          new Uint8Array(
            hashBuffer
          )
        );


      const hashHex =
        hashArray
          .map(
            b =>
              b
                .toString(16)
                .padStart(2, "0")
          )
          .join("");


      const numbers =
        hashHex.replace(
          /\D/g,
          ""
        );


      return numbers.slice(
        0,
        4
      );

    }


    // =====================
    // VALIDATION
    // =====================

    if (
      !mobile ||
      !location_code
    ) {

      return c.json({

        success: false,

        error_code:
          "INVALID_REQUEST",

        message:
          "Invalid request",

        type:
          "error"

      }, 400);

    }


    // =================================================
    // 📍 LOCATION + LOYALTY CONFIG
    //
    // Previously:
    // 1 query for location
    // 1 query for loyalty config
    //
    // Now:
    // 1 query
    // =================================================

    const context =
      await c.env.DB.prepare(`
        SELECT

          l.id,

          l.location_secret,

          lc.enabled
            AS loyalty_enabled,

          lc.type
            AS loyalty_type,

          lc.trigger_mode
            AS loyalty_trigger_mode


        FROM locations l


        LEFT JOIN loyalty_configs lc
          ON lc.location_id = l.id


        WHERE l.code = ?


        LIMIT 1
      `)
      .bind(
        location_code
      )
      .first();


    // =====================
    // INVALID LOCATION
    // =====================

    if (!context) {

      return c.json({

        success: false,

        error_code:
          "INVALID_LOCATION",

        message:
          "Invalid location",

        type:
          "error"

      }, 404);

    }


    const locationId =
      context.id;


    // =====================
    // LOYALTY DISABLED
    // =====================

    if (
      !context.loyalty_enabled
    ) {

      return c.json({

        success: false,

        error_code:
          "LOYALTY_DISABLED",

        message:
          "Loyalty disabled",

        type:
          "disabled"

      });

    }


    // =====================
    // TRIGGER VALIDATION
    // =====================

    if (
      context.loyalty_trigger_mode !==
      trigger_mode
    ) {

      return c.json({

        success: false,

        error_code:
          "TRIGGER_MODE_MISMATCH",

        message:
          "Trigger mode mismatch",

        type:
          "mismatch"

      });

    }


    // =================================================
    // 👤 CUSTOMER + COOLDOWN
    //
    // One query.
    // =================================================

    const customer =
      await c.env.DB.prepare(`
        SELECT

          visits,

          points,

          reward_status,

          reward_code,

          last_visit_at,


          CASE

            WHEN
              last_visit_at IS NOT NULL

              AND datetime(
                last_visit_at,
                '+12 hours'
              ) > datetime(
                'now',
                '+5 hours',
                '+30 minutes'
              )

            THEN 1

            ELSE 0

          END
          AS cooldown_active,


          CASE

            WHEN
              last_visit_at IS NOT NULL

            THEN datetime(
              last_visit_at,
              '+5 hours',
              '+30 minutes',
              '+12 hours'
            )

            ELSE NULL

          END
          AS next_time_ist


        FROM loyalty_customers


        WHERE
          mobile = ?
          AND location_id = ?


        LIMIT 1
      `)
      .bind(
        mobile,
        locationId
      )
      .first();


    // =====================
    // COOLDOWN ACTIVE
    // =====================

    if (
      Number(
        customer?.cooldown_active
      ) === 1
    ) {

      return c.json({

        success: false,

        error_code:
          "COOLDOWN_ACTIVE",

        message:
          lang === "mr"

            ? `तुमची भेट आधीच नोंदवली आहे\n\n⏱️ पुन्हा या: ${customer.next_time_ist}`

            : `Already checked in\n\n⏱️ Come back after: ${customer.next_time_ist}`,


        type:
          "cooldown"

      });

    }


    // =================================================
    // 🧾 ORDER MODE
    // =================================================

    if (
      trigger_mode === "order"
    ) {

      // =====================
      // KOT REQUIRED
      // =====================

      if (!kot) {

        return c.json({

          success: false,

          error_code:
            "INVALID_KOT",

          message:
            "KOT required",

          type:
            "error"

        }, 400);

      }


      // ===============================================
      // GET ORDER ITEM + ORDER STATUS
      //
      // Previously:
      // Query 1 → order_items
      // Query 2 → orders
      //
      // Now:
      // ONE query
      //
      // Also verifies location ownership.
      // ===============================================

      const orderContext =
        await c.env.DB.prepare(`
          SELECT

            oi.order_id,

            oi.status
              AS item_status,

            oi.loyalty_given
              AS item_loyalty_given,

            o.loyalty_given
              AS order_loyalty_given


          FROM order_items oi


          JOIN orders o
            ON o.id = oi.order_id


          WHERE
            oi.kot_number = ?

            AND o.location_id = ?


          LIMIT 1
        `)
        .bind(
          kot,
          locationId
        )
        .first();


      // =====================
      // ORDER NOT FOUND
      // =====================

      if (!orderContext) {

        return c.json({

          success: false,

          error_code:
            "ORDER_NOT_FOUND",

          message:
            "Order not found",

          type:
            "error"

        }, 404);

      }


      // =====================
      // ORDER NOT READY
      // =====================

      if (
        orderContext.item_status !== "ready" &&
        orderContext.item_status !== "paid"
      ) {

        return c.json({

          success: false,

          error_code:
            "ORDER_NOT_READY",

          message:
            lang === "mr"

              ? "ऑर्डर अजून तयार नाही ⏳"

              : "Order is not ready yet ⏳",


          type:
            "not_ready"

        });

      }


      // =====================
      // ALREADY CHECKED IN
      // =====================

      if (
        Number(
          orderContext.order_loyalty_given
        ) === 1
      ) {

        return c.json({

          success: true,

          already_checked_in:
            true,


          message:
            lang === "mr"

              ? "ही ऑर्डर आधीच नोंदवली आहे ✅"

              : "This order is already checked-in ✅",


          type:
            "duplicate"

        });

      }


      // =====================
      // 🎯 PROCESS LOYALTY
      // =====================

      const result =
        await processLoyalty(
          c,
          mobile,
          locationId,
          lang
        );


      if (!result) {

        return c.json({

          success: false,

          error_code:
            "LOYALTY_FAILED",

          message:
            "Failed to process loyalty",

          type:
            "error"

        });

      }


      // ===============================================
      // MARK ORDER AS LOYALTY GIVEN
      //
      // Keep these updates together.
      // ===============================================

      await c.env.DB.batch([

        c.env.DB.prepare(`
          UPDATE order_items

          SET loyalty_given = 1

          WHERE
            order_id = ?
            AND kot_number = ?
        `)
        .bind(
          orderContext.order_id,
          kot
        ),


        c.env.DB.prepare(`
          UPDATE orders

          SET loyalty_given = 1

          WHERE
            id = ?
        `)
        .bind(
          orderContext.order_id
        )

      ]);

    }


    // =================================================
    // 📍 VISIT MODE
    // =================================================

    else if (
      trigger_mode === "visit"
    ) {

      // =====================
      // PIN REQUIRED
      // =====================

      if (!pin) {

        return c.json({

          success: false,

          error_code:
            "PIN_REQUIRED",

          message:
            lang === "mr"

              ? "आजचा PIN टाका 🔐"

              : "Enter today's PIN 🔐",


          type:
            "pin_required"

        }, 400);

      }


      // =====================
      // SECRET REQUIRED
      // =====================

      if (
        !context.location_secret
      ) {

        return c.json({

          success: false,

          error_code:
            "SECRET_NOT_SET",

          message:
            "Location secret missing",

          type:
            "error"

        }, 500);

      }


      // =====================
      // GENERATE DAILY PIN
      // =====================

      const expectedPin =
        await generateDailyPin(
          context.location_secret
        );


      // =====================
      // INVALID PIN
      // =====================

      if (
        pin !== expectedPin
      ) {

        return c.json({

          success: false,

          error_code:
            "INVALID_PIN",

          message:
            lang === "mr"

              ? "चुकीचा PIN ❌"

              : "Invalid PIN ❌",


          type:
            "invalid_pin"

        }, 403);

      }


      // =====================
      // PROCESS LOYALTY
      // =====================

      const result =
        await processLoyalty(
          c,
          mobile,
          locationId,
          lang
        );


      if (!result) {

        return c.json({

          success: false,

          error_code:
            "LOYALTY_FAILED",

          message:
            "Failed to process loyalty",

          type:
            "error"

        });

      }

    }


    // =================================================
    // FINAL CUSTOMER STATE
    // =================================================

    const updated =
      await c.env.DB.prepare(`
        SELECT

          visits,

          points,

          reward_status,

          reward_code,

          last_visit_at


        FROM loyalty_customers


        WHERE
          mobile = ?
          AND location_id = ?


        LIMIT 1
      `)
      .bind(
        mobile,
        locationId
      )
      .first();


    // =====================
    // SUCCESS
    // =====================

    return c.json({

      success: true,


      message:
        lang === "mr"

          ? "तुमचा भेट नोंदवली गेली आहे 🎉"

          : "Visit recorded successfully 🎉",


      visits:
        Number(
          updated?.visits || 0
        ),


      points:
        Number(
          updated?.points || 0
        ),


      reward_status:
        updated?.reward_status || "none",


      reward_code:
        updated?.reward_code || null,


      type:
        "success"

    });


  } catch (err) {

    console.error(
      "PUBLIC LOYALTY CHECK-IN ERROR:",
      err
    );


    return c.json({

      success: false,

      error:
        "SERVER_ERROR",

      type:
        "error"

    }, 500);

  }

});

// =====================
// MARK REVIEW COMPLETED
// OPTIMIZED - SINGLE DB QUERY
// =====================

app.post("/public/review-done", async (c) => {

  try {

    const body = await c.req.json();

    const mobile =
      String(body?.mobile || "").trim();

    const locationCode =
      String(body?.location_code || "").trim();


    // =====================
    // VALIDATION
    // =====================

    if (!mobile || !locationCode) {

      return c.json({
        success: false,
        error: "MISSING_FIELDS"
      }, 400);

    }


    // =====================
    // SINGLE QUERY
    // =====================
    //
    // Find location internally
    // and update customer directly.
    //
    // No separate SELECT query needed.
    // =====================

    const result =
      await c.env.DB.prepare(`
        UPDATE loyalty_customers

        SET review_done = 1

        WHERE mobile = ?

        AND location_id = (
          SELECT id
          FROM locations
          WHERE code = ?
          LIMIT 1
        )
      `)
      .bind(
        mobile,
        locationCode
      )
      .run();


    // =====================
    // RESPONSE
    // =====================

    return c.json({

      success: true,

      updated:
        result.meta?.changes > 0

    });

  } catch (err) {

    console.error(
      "REVIEW DONE ERROR:",
      err
    );

    return c.json({

      success: false,

      error: "SERVER_ERROR"

    }, 500);

  }

});

// =====================
// REVIEW REMIND
// OPTIMIZED - SINGLE DB QUERY
// =====================

app.post("/public/review-remind", async (c) => {

  try {

    const body = await c.req.json();

    const mobile =
      String(body?.mobile || "").trim();

    const locationCode =
      String(body?.location_code || "").trim();

    const visits =
      Number(body?.visits || 0);


    // =====================
    // VALIDATION
    // =====================

    if (!mobile || !locationCode) {

      return c.json({
        success: false,
        error: "MISSING_FIELDS"
      }, 400);

    }


    // =====================
    // CALCULATE REMINDER
    // =====================

    const remindAt =
      visits + 5;


    // =====================
    // SINGLE DB QUERY
    // =====================

    const result =
      await c.env.DB.prepare(`
        UPDATE loyalty_customers

        SET review_remind_at = ?

        WHERE mobile = ?

        AND location_id = (
          SELECT id
          FROM locations
          WHERE code = ?
          LIMIT 1
        )
      `)
      .bind(
        remindAt,
        mobile,
        locationCode
      )
      .run();


    // =====================
    // RESPONSE
    // =====================

    return c.json({

      success: true,

      updated:
        result.meta?.changes > 0

    });

  } catch (err) {

    console.error(
      "REVIEW REMIND ERROR:",
      err
    );

    return c.json({

      success: false,

      error: "SERVER_ERROR"

    }, 500);

  }

});

// =====================
// VERIFY VISIT PIN
// IST TIMEZONE
// OPTIMIZED
// =====================

app.post("/public/verify-visit-pin", async (c) => {

  try {

    const body =
      await c.req.json();

    const locationCode =
      String(body?.location_code || "").trim();

    const pin =
      String(body?.pin || "").trim();


    // =====================
    // VALIDATION
    // =====================

    if (!locationCode || !pin) {

      return c.json({
        success: false,
        error: "MISSING_FIELDS"
      }, 400);

    }


    // =====================
    // GET LOCATION SECRET
    //
    // Uses locations(code) index
    // =====================

    const location =
      await c.env.DB.prepare(`
        SELECT location_secret
        FROM locations
        WHERE code = ?
        LIMIT 1
      `)
      .bind(locationCode)
      .first();


    if (!location) {

      return c.json({
        success: false,
        error: "INVALID_LOCATION"
      }, 404);

    }


    // =====================
    // VALIDATE SECRET
    // =====================

    if (!location.location_secret) {

      console.error(
        "LOCATION SECRET MISSING:",
        locationCode
      );

      return c.json({
        success: false,
        error: "LOCATION_SECRET_MISSING"
      }, 500);

    }


    // =====================
    // GET TODAY'S DATE IN IST
    //
    // PIN changes at 12:00 AM
    // India Standard Time
    // =====================

    const today =
      new Intl.DateTimeFormat(
        "en-CA",
        {
          timeZone: "Asia/Kolkata",
          year: "numeric",
          month: "2-digit",
          day: "2-digit"
        }
      )
      .format(new Date());


    // =====================
    // GENERATE RAW VALUE
    // =====================

    const raw =
      `${location.location_secret}${today}`;


    const data =
      new TextEncoder()
        .encode(raw);


    // =====================
    // SHA-256 HASH
    // =====================

    const hashBuffer =
      await crypto.subtle.digest(
        "SHA-256",
        data
      );


    const hashHex =
      Array.from(
        new Uint8Array(hashBuffer)
      )
      .map(
        byte =>
          byte
            .toString(16)
            .padStart(2, "0")
      )
      .join("");


    // =====================
    // GENERATE 4 DIGIT PIN
    // =====================

    const expectedPin =
      hashHex
        .replace(/\D/g, "")
        .slice(0, 4);


    // =====================
    // VALIDATE PIN
    // =====================

    if (pin !== expectedPin) {

      return c.json({
        success: false,
        error: "INVALID_PIN"
      }, 401);

    }


    // =====================
    // SUCCESS
    // =====================

    return c.json({
      success: true
    });

  } catch (err) {

    console.error(
      "VERIFY VISIT PIN ERROR:",
      err
    );

    return c.json({
      success: false,
      error: "SERVER_ERROR"
    }, 500);

  }

});

export default app;

