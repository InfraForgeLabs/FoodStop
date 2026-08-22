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

  const code = c.req.param("code");

  try {

    const location = await c.env.DB.prepare(`
      SELECT id
      FROM locations
      WHERE code = ?
    `)
    .bind(code)
    .first();

    if (!location) {
      return c.json({ is_open: false });
    }

    const shift = await c.env.DB.prepare(`
      SELECT id
      FROM shifts
      WHERE location_id = ?
      AND is_open = 1
      LIMIT 1
    `)
    .bind(location.id)
    .first();

    return c.json({
      is_open: shift ? true : false
    });

  } catch (err) {
    return c.json({ is_open: false });
  }
});

// =====================
// PUBLIC QR SESSION
// =====================

app.post("/public/start-session/:code", async (c) => {

  const code = c.req.param("code");

  const location = await c.env.DB.prepare(`
    SELECT id
    FROM locations
    WHERE code = ?
  `).bind(code).first();

  if (!location) {
    return c.json({ error: "Invalid location" }, 404);
  }

  const token = crypto.randomUUID();

  /* cleanup sessions older than 10 days */
  await c.env.DB.prepare(`
    DELETE FROM public_sessions
    WHERE expires_at < datetime('now','+5 hours','+30 minutes')
  `).run();

  await c.env.DB.prepare(`
    INSERT INTO public_sessions (
      location_id,
      session_token,
      created_at,
      expires_at
    )
    VALUES (
      ?, ?, 
      datetime('now','+5 hours','+30 minutes'),
      datetime('now','+5 hours','+30 minutes','+2 hours')
    )
  `)
  .bind(location.id, token)
  .run();

  return c.json({
    session_token: token
  });

});



// =====================
// GET ITEMS BY ORDER + KOT (FIXED)
// =====================
app.get("/public/order-items/:order_id/:kot", async (c) => {

  const order_id = Number(c.req.param("order_id"));
  const kot = Number(c.req.param("kot"));

  if (!order_id || !kot) {
    return c.json(
      { success: false, error: "Invalid order_id or KOT" },
      400
    );
  }

  try {

    // =====================
    // 🔥 GET ORDER CONTEXT
    // =====================
    const order = await c.env.DB.prepare(`
      SELECT id, order_mode, table_no
      FROM orders
      WHERE id = ?
      LIMIT 1
    `)
    .bind(order_id)
    .first();

    // =====================
    // 🔥 GET ITEMS (FIXED)
    // =====================
    const items = await c.env.DB.prepare(`
      SELECT item_name, quantity, status, kot_number
      FROM order_items
      WHERE order_id = ? AND kot_number = ?
      ORDER BY id ASC
    `)
    .bind(order_id, kot)
    .all();

    return c.json({
      success: true,
      order_id,
      kot_number: kot,

      order_mode: order?.order_mode || "QUICK",
      table_no: order?.table_no || null,

      items: items.results || []
    });

  } catch (err) {

    console.error("ORDER ITEMS ERROR:", err);

    return c.json({
      success: false,
      error: "SERVER_ERROR"
    }, 500);
  }
});

// =====================
// LOCATION ACTIVE ORDERS
// =====================

app.get("/public/location-active-orders/:code", async (c) => {

  const code = c.req.param("code");

  try {

    const location = await c.env.DB.prepare(`
      SELECT id
      FROM locations
      WHERE code = ?
    `)
    .bind(code)
    .first();

    if (!location) {
      return c.json({ orders: [] });
    }

    const orders = await c.env.DB.prepare(`
      SELECT kot_number, status
      FROM orders
      WHERE location_id = ?
      AND status IN ('pending','confirmed','ready','paid')
      ORDER BY id DESC
      LIMIT 20
    `)
    .bind(location.id)
    .all();

    return c.json({
      orders: orders.results || []
    });

  } catch (err) {

    console.error("LOCATION ACTIVE ORDERS ERROR:", err);

    return c.json({
      orders: []
    });

  }

});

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
// =====================

app.get("/public/customer-orders/:mobile/:code", async (c) => {

  const mobile = c.req.param("mobile");
  const code = c.req.param("code");

  // =====================
  // 📍 GET LOCATION
  // =====================
  const location = await c.env.DB.prepare(`
    SELECT id FROM locations WHERE code = ?
  `).bind(code).first();

  if (!location) {
    return c.json({ orders: [] });
  }

  // =====================
  // 🔥 FETCH KOT-LEVEL DATA
  // =====================
  const kots = await c.env.DB.prepare(`
    SELECT 
      oi.kot_number,
      o.id as order_id,
      o.created_at,

      CASE
        WHEN SUM(CASE WHEN oi.status = 'pending' THEN 1 ELSE 0 END) > 0 THEN 'pending'
        WHEN SUM(CASE WHEN oi.status = 'confirmed' THEN 1 ELSE 0 END) > 0 THEN 'confirmed'
        WHEN SUM(CASE WHEN oi.status = 'ready' THEN 1 ELSE 0 END) > 0 THEN 'ready'
        ELSE 'paid'
      END as status

    FROM order_items oi
    JOIN orders o ON o.id = oi.order_id

    WHERE o.customer_mobile = ?
      AND o.location_id = ?

    GROUP BY oi.order_id, oi.kot_number   -- ✅ FIX
    ORDER BY oi.order_id DESC, oi.kot_number ASC
  `)
  .bind(mobile, location.id)
  .all();

  const result = [];

  // =====================
  // 🔥 TRACK LAST KOT PER ORDER
  // =====================
  const lastKotPerOrder = {};

  for (const kot of kots.results || []) {

    let parent_kot = null;

    if (lastKotPerOrder[kot.order_id]) {
      parent_kot = lastKotPerOrder[kot.order_id];
    }

    lastKotPerOrder[kot.order_id] = kot.kot_number;

    // =====================
    // 🔥 FETCH ITEMS (FIXED)
    // =====================
    const items = await c.env.DB.prepare(`
      SELECT 
        item_name, 
        quantity, 
        price, 
        status
      FROM order_items
      WHERE order_id = ? AND kot_number = ?   -- ✅ FIX
    `)
    .bind(kot.order_id, kot.kot_number)
    .all();

    result.push({
      order_id: kot.order_id,
      kot_number: kot.kot_number,
      status: kot.status,
      created_at: kot.created_at,
      parent_kot,
      items: items.results || []
    });
  }

  result.reverse();

  return c.json({ orders: result });
});

app.get("/public/customer-order-history/:mobile/:code", async (c) => {

  const mobile = c.req.param("mobile");
  const code = c.req.param("code");

  const location = await c.env.DB.prepare(`
    SELECT id FROM locations WHERE code = ?
  `).bind(code).first();

  if (!location) {
    return c.json({ orders: [] });
  }

  // =====================
  // 🔥 GET ALL PAID ITEMS (STRICT)
  // =====================
  const rows = await c.env.DB.prepare(`
    SELECT 
      oi.order_id,
      oi.item_name,
      oi.quantity,
      oi.price,
      oi.kot_number
    FROM order_items oi
    JOIN orders o ON o.id = oi.order_id

    WHERE o.customer_mobile = ?
    AND o.location_id = ?
    AND oi.status = 'paid'

    ORDER BY oi.order_id DESC, oi.kot_number ASC
  `)
  .bind(mobile, location.id)
  .all();

  const grouped = {};

  for (const row of rows.results || []) {

    // ❌ SKIP BAD DATA
    if(!row || !row.item_name) continue;

    if(!grouped[row.order_id]){
      grouped[row.order_id] = {
        order_id: row.order_id,
        kot: row.kot_number,
        itemsMap: {},
        total: 0
      };
    }

    // ✅ ensure smallest KOT = parent
    if(row.kot_number < grouped[row.order_id].kot){
      grouped[row.order_id].kot = row.kot_number;
    }

    const key = row.item_name;

    if(!grouped[row.order_id].itemsMap[key]){
      grouped[row.order_id].itemsMap[key] = {
        item_name: row.item_name,
        quantity: 0
      };
    }

    const qty = Number(row.quantity || 1);
    const price = Number(row.price || 0);

    grouped[row.order_id].itemsMap[key].quantity += qty;
    grouped[row.order_id].total += price * qty;
  }

  // =====================
  // 🔥 FINAL CLEAN RESULT
  // =====================
  const result = Object.values(grouped)
    .map(o => {
      const items = Object.values(o.itemsMap);

      return {
        order_id: o.order_id,
        kot_number: o.kot,
        items,
        total: o.total,
        status: "paid"
      };
    })
    // ❌ CRITICAL FIX → REMOVE EMPTY ORDERS
    .filter(o => o.items && o.items.length > 0)
    // 🔥 SORT LATEST FIRST
    .sort((a, b) => b.order_id - a.order_id);

  return c.json({ orders: result });
});

// =====================
// LOCATION
// =====================
app.get("/public/locations", async (c) => {

  try {

    const locations = await c.env.DB.prepare(`
      SELECT location_name, code
      FROM locations
      ORDER BY location_name ASC
    `).all();

    return c.json({
      locations: locations.results
    });

  } catch (err) {

    console.error("PUBLIC LOCATIONS ERROR:", err);

    return c.json({
      locations: []
    });
  }
});


// =====================
// LOYALTY
// =====================

app.post("/public/loyalty-register", async (c) => {

  try {

    const body = await c.req.json();

    const name =
      String(body?.name || "").trim();

    const mobile =
      String(body?.mobile || "").trim();

    const location_code =
      String(body?.location_code || "").trim();

    // =====================
    // ✅ VALIDATION
    // =====================
    if(
      !mobile ||
      !location_code
    ){

      return c.json({

        success:false,

        error:"MISSING_FIELDS"

      },400);
    }

    // =====================
    // 📍 GET LOCATION
    // =====================
    const location =
      await c.env.DB.prepare(`
        SELECT id
        FROM locations
        WHERE code = ?
      `)
      .bind(location_code)
      .first();

    if(
      !location ||
      !location.id
    ){

      return c.json({

        success:false,

        error:"INVALID_LOCATION"

      },404);
    }

    // =====================
    // 🔍 CHECK EXISTING
    // =====================
    const exists =
      await c.env.DB.prepare(`
        SELECT
          id,
          visits,
          points,
          last_visit_at
        FROM loyalty_customers
        WHERE mobile = ?
        AND location_id = ?
      `)
      .bind(
        mobile,
        location.id
      )
      .first();

    // =====================
    // 🆕 INSERT CUSTOMER
    // =====================
    if(!exists){

      console.log(
        "🆕 Creating loyalty customer"
      );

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

          ?, ?, ?,

          0,

          0,

          'none',

          NULL,

          NULL,

          0,

          NULL,

          NULL

        )
      `)
      .bind(

        name || "Customer",

        mobile,

        location.id

      )
      .run();

      console.log(
        "✅ loyalty_customers row created"
      );

    }else{

      console.log(
        "♻️ Existing loyalty customer:",
        exists
      );
    }

    // =====================
    // ✅ RESPONSE
    // =====================
    return c.json({

      success:true,

      mobile,

      location_id: location.id,

      existing: !!exists,

      debug:"LOYALTY_REGISTER_V3"

    });

  } catch(err){

    console.error(
      "💥 LOYALTY REGISTER ERROR:",
      err
    );

    return c.json({

      success:false,

      error:"SERVER_ERROR",

      message:err.message

    },500);

  }

});

app.get("/public/loyalty-status/:mobile/:code", async (c) => {

  const mobile = c.req.param("mobile");
  const code = c.req.param("code");

  console.log("🔍 LOYALTY STATUS REQUEST:", { mobile, code });

  // =====================
  // 📍 LOCATION
  // =====================
  const location = await c.env.DB.prepare(`
    SELECT id FROM locations WHERE code = ?
  `).bind(code).first();

  if (!location) {
    console.log("❌ INVALID LOCATION");
    return c.json({ success: false, exists: false });
  }

  // =====================
  // 👤 CUSTOMER
  // =====================
  const customer = await c.env.DB.prepare(`
    SELECT name, visits, points, reward_status, reward_code, last_redeemed_at
    FROM loyalty_customers
    WHERE mobile = ? AND location_id = ?
  `)
  .bind(mobile, location.id)
  .first();

  if (!customer) {
    console.log("❌ CUSTOMER NOT FOUND");
    return c.json({ success: false, exists: false });
  }

  console.log("👤 CUSTOMER DATA:", customer);

  // =====================
  // ⏱️ COOLDOWN CHECK (FIXED)
  // =====================
  if (customer.last_redeemed_at) {

    console.log("⏱️ LAST REDEEMED AT:", customer.last_redeemed_at);

    const cooldown = await c.env.DB.prepare(`
      SELECT 
        CASE 
          WHEN datetime(last_redeemed_at, '+12 hours') > datetime('now','+5 hours','+30 minutes')
          THEN 1 ELSE 0 
        END as blocked,
        datetime(last_redeemed_at, '+12 hours') as next_time
      FROM loyalty_customers
      WHERE mobile = ? AND location_id = ?
    `)
    .bind(mobile, location.id)
    .first();

    console.log("🧪 COOLDOWN RESULT:", cooldown);

    if (cooldown?.blocked) {

      return c.json({
        success: false,
        error_code: "COOLDOWN_ACTIVE",
        message: `⏱️ Come back after ${cooldown.next_time}`,

        // 🔥 ADD THIS (CRITICAL FIX)
        exists: true,
        name: customer.name,
        visits: customer.visits || 0,
        points: customer.points || 0,
        reward_status: customer.reward_status,
        reward_code: customer.reward_code,
        last_redeemed_at: customer.last_redeemed_at
      });
    }
    console.log("✅ COOLDOWN EXPIRED");
  }

  // =====================
  // ✅ NORMAL RESPONSE
  // =====================
  console.log("✅ LOYALTY STATUS OK");

  return c.json({
    success: true,
    exists: true,
    name: customer.name,
    visits: customer.visits || 0,
    points: customer.points || 0,
    reward_status: customer.reward_status,
    reward_code: customer.reward_code,
    last_redeemed_at: customer.last_redeemed_at
  });
});

app.post("/public/redeem-points", async (c) => {

  try {
    const body = await c.req.json();

    const mobile = body.mobile;
    const locationCode = body.location_code;

    if (!mobile || !locationCode) {
      return c.json({
        success: false,
        message: "Missing mobile or location"
      }, 400);
    }

    // ✅ SAME LOGIC AS YOUR CURRENT ROUTE
    const location = await c.env.DB.prepare(`
      SELECT id FROM locations WHERE code = ?
    `).bind(locationCode).first();

    if (!location) {
      return c.json({
        success: false,
        message: "Invalid location"
      }, 400);
    }

    // ✅ CALL YOUR EXISTING FUNCTION
    const result = await redeemPoints(c, mobile, location.id);

    return c.json(result);

  } catch (err) {
    console.error("Redeem error:", err);

    return c.json({
      success: false,
      message: "Server error"
    }, 500);
  }

});

// =====================
// LOYALTY CHECK-IN (FINAL PRODUCTION)
// =====================

// =====================
// 🔥 PUBLIC LOYALTY CHECK-IN
// =====================
app.post("/public/loyalty-checkin", async (c) => {

  try {

    const body = await c.req.json();

    const {
      mobile,
      location_code,
      lang = "en",
      kot,
      pin,
      trigger_mode = "order"
    } = body;

    console.log(
      "🚀 CHECK-IN START:",
      {
        mobile,
        location_code,
        kot,
        trigger_mode
      }
    );

    // =====================
    // 🔐 DAILY PIN GENERATOR
    // =====================
    async function generateDailyPin(
      locationSecret
    ){

      const today =
        new Date()
          .toISOString()
          .slice(0,10);

      const raw =
        locationSecret + today;

      const encoder =
        new TextEncoder();

      const data =
        encoder.encode(raw);

      const hashBuffer =
        await crypto.subtle.digest(
          "SHA-256",
          data
        );

      const hashArray =
        Array.from(
          new Uint8Array(hashBuffer)
        );

      const hashHex =
        hashArray
          .map(b =>
            b.toString(16)
             .padStart(2,"0")
          )
          .join("");

      const numbers =
        hashHex.replace(/\D/g,"");

      return numbers.slice(0,4);
    }

    // =====================
    // ✅ VALIDATION
    // =====================
    if(
      !mobile ||
      !location_code
    ){

      return c.json({

        success:false,

        error_code:"INVALID_REQUEST",

        message:"Invalid request",

        type:"error"

      },400);
    }

    // =====================
    // 📍 LOCATION
    // =====================
    const location =
      await c.env.DB.prepare(`
        SELECT
          id,
          location_secret
        FROM locations
        WHERE code = ?
      `)
      .bind(location_code)
      .first();

    if(!location){

      return c.json({

        success:false,

        error_code:"INVALID_LOCATION",

        message:"Invalid location",

        type:"error"

      },404);
    }

    console.log(
      "📍 LOCATION:",
      location
    );

    // =====================
    // 🔥 LOYALTY CONFIG
    // =====================
    const loyaltyConfig =
      await c.env.DB.prepare(`
        SELECT
          enabled,
          type,
          trigger_mode
        FROM loyalty_configs
        WHERE location_id = ?
      `)
      .bind(location.id)
      .first();

    console.log(
      "⚙️ CONFIG:",
      loyaltyConfig
    );

    if(
      !loyaltyConfig ||
      !loyaltyConfig.enabled
    ){

      return c.json({

        success:false,

        error_code:"LOYALTY_DISABLED",

        message:"Loyalty disabled",

        type:"disabled"

      });
    }

    // =====================
    // 🔥 TRIGGER VALIDATION
    // =====================
    if(
      loyaltyConfig.trigger_mode !== trigger_mode
    ){

      console.log(
        "⛔ TRIGGER MISMATCH",
        {
          config:
            loyaltyConfig.trigger_mode,

          incoming:
            trigger_mode
        }
      );

      return c.json({

        success:false,

        error_code:"TRIGGER_MODE_MISMATCH",

        message:"Trigger mode mismatch",

        type:"mismatch"

      });
    }

    // =====================
    // ⏱️ COOLDOWN CHECK
    // =====================
    const cooldown =
      await c.env.DB.prepare(`
        SELECT

          CASE
            WHEN
              last_visit_at IS NOT NULL
              AND
              datetime(
                last_visit_at,
                '+12 hours'
              ) > datetime(
                'now',
                '+5 hours',
                '+30 minutes'
              )
            THEN 1
            ELSE 0
          END as blocked,

          last_visit_at,

          datetime(
            last_visit_at,
            '+5 hours',
            '+30 minutes',
            '+12 hours'
          ) as next_time_ist

        FROM loyalty_customers

        WHERE mobile = ?
        AND location_id = ?

        ORDER BY last_visit_at DESC

        LIMIT 1
      `)
      .bind(
        mobile,
        location.id
      )
      .first();

    console.log(
      "⏱️ COOLDOWN:",
      cooldown
    );

    if(cooldown?.blocked){

      console.log(
        "⛔ COOLDOWN BLOCKED"
      );

      return c.json({

        success:false,

        error_code:"COOLDOWN_ACTIVE",

        message:
          lang === "mr"
            ? `तुमची भेट आधीच नोंदवली आहे\n\n⏱️ पुन्हा या: ${cooldown.next_time_ist}`
            : `Already checked in\n\n⏱️ Come back after: ${cooldown.next_time_ist}`,

        type:"cooldown"
      });
    }

    // =====================
    // 🔥 ORDER MODE
    // =====================
    if(trigger_mode === "order"){

      console.log(
        "🧾 ORDER MODE"
      );

      if(!kot){

        return c.json({

          success:false,

          error_code:"INVALID_KOT",

          message:"KOT required",

          type:"error"

        },400);
      }

      const item =
        await c.env.DB.prepare(`
          SELECT
            order_id,
            status,
            loyalty_given
          FROM order_items
          WHERE kot_number = ?
          LIMIT 1
        `)
        .bind(kot)
        .first();

      console.log(
        "🔍 ITEM:",
        item
      );

      if(!item){

        return c.json({

          success:false,

          error_code:"ORDER_NOT_FOUND",

          message:"Order not found",

          type:"error"

        },404);
      }

      if(
        item.status !== "ready" &&
        item.status !== "paid"
      ){

        return c.json({

          success:false,

          error_code:"ORDER_NOT_READY",

          message:
            lang==="mr"
              ? "ऑर्डर अजून तयार नाही ⏳"
              : "Order is not ready yet ⏳",

          type:"not_ready"
        });
      }

      const orderCheck =
        await c.env.DB.prepare(`
          SELECT loyalty_given
          FROM orders
          WHERE id = ?
        `)
        .bind(item.order_id)
        .first();

      if(orderCheck?.loyalty_given === 1){

        return c.json({

          success:true,

          already_checked_in:true,

          message:
            lang==="mr"
              ? "ही ऑर्डर आधीच नोंदवली आहे ✅"
              : "This order is already checked-in ✅",

          type:"duplicate"
        });
      }

      // =====================
      // 🎯 PROCESS LOYALTY
      // =====================
      const result =
        await processLoyalty(
          c,
          mobile,
          location.id,
          lang
        );

      console.log(
        "🎯 PROCESS RESULT:",
        result
      );

      if(!result){

        return c.json({

          success:false,

          error_code:"LOYALTY_FAILED",

          message:"Failed to process loyalty",

          type:"error"

        });
      }

      await c.env.DB.prepare(`
        UPDATE order_items
        SET loyalty_given = 1
        WHERE kot_number = ?
      `)
      .bind(kot)
      .run();

      await c.env.DB.prepare(`
        UPDATE orders
        SET loyalty_given = 1
        WHERE id = ?
      `)
      .bind(item.order_id)
      .run();
    }

    // =====================
    // 📍 VISIT MODE
    // =====================
    else if(trigger_mode === "visit"){

      console.log(
        "📍 VISIT MODE"
      );

      // =====================
      // 🔐 PIN REQUIRED
      // =====================
      if(!pin){

        return c.json({

          success:false,

          error_code:"PIN_REQUIRED",

          message:
            lang === "mr"
              ? "आजचा PIN टाका 🔐"
              : "Enter today's PIN 🔐",

          type:"pin_required"

        },400);
      }

      // =====================
      // 🔐 SECRET CHECK
      // =====================
      if(!location.location_secret){

        return c.json({

          success:false,

          error_code:"SECRET_NOT_SET",

          message:"Location secret missing",

          type:"error"

        },500);
      }

      // =====================
      // 🔥 GENERATE DAILY PIN
      // =====================
      const expectedPin =
        await generateDailyPin(
          location.location_secret
        );

      console.log(
        "🔐 EXPECTED PIN:",
        expectedPin
      );

      // =====================
      // ❌ INVALID PIN
      // =====================
      if(pin !== expectedPin){

        return c.json({

          success:false,

          error_code:"INVALID_PIN",

          message:
            lang === "mr"
              ? "चुकीचा PIN ❌"
              : "Invalid PIN ❌",

          type:"invalid_pin"

        },403);
      }

      console.log(
        "✅ PIN VERIFIED"
      );

      // =====================
      // 🎯 PROCESS LOYALTY
      // =====================
      const result =
        await processLoyalty(
          c,
          mobile,
          location.id,
          lang
        );

      console.log(
        "🎯 PROCESS RESULT:",
        result
      );

      if(!result){

        return c.json({

          success:false,

          error_code:"LOYALTY_FAILED",

          message:"Failed to process loyalty",

          type:"error"

        });
      }
    }

    // =====================
    // 📊 FINAL STATE
    // =====================
    const updated =
      await c.env.DB.prepare(`
        SELECT
          visits,
          points,
          reward_status,
          reward_code,
          last_visit_at
        FROM loyalty_customers
        WHERE mobile = ?
        AND location_id = ?
      `)
      .bind(
        mobile,
        location.id
      )
      .first();

    console.log(
      "📊 FINAL CUSTOMER:",
      updated
    );

    return c.json({

      success:true,

      message:
        lang==="mr"
          ? "तुमचा भेट नोंदवली गेली आहे 🎉"
          : "Visit recorded successfully 🎉",

      visits:
        updated?.visits || 0,

      points:
        updated?.points || 0,

      reward_status:
        updated?.reward_status || "none",

      reward_code:
        updated?.reward_code || null,

      type:"success",

      debug:"DAILY_PIN_V1"
    });

  } catch(err){

    console.error(
      "💥 CHECK-IN ERROR:",
      err
    );

    return c.json({

      success:false,

      error:err.message,

      type:"error"

    },500);
  }

});

// =====================
// MARK REVIEW COMPLETED
// =====================

app.post("/public/review-done", async (c) => {

  try {

    const { mobile, location_code } = await c.req.json();

    if(!mobile || !location_code){
      return c.json({ success:false });
    }

    const location = await c.env.DB.prepare(`
      SELECT id FROM locations WHERE code = ?
    `).bind(location_code).first();

    if (!location) {
      return c.json({ success:false });
    }

    await c.env.DB.prepare(`
      UPDATE loyalty_customers
      SET review_done = 1
      WHERE mobile = ? AND location_id = ?
    `)
    .bind(mobile, location.id)
    .run();

    return c.json({ success:true });

  } catch(err){

    console.error("REVIEW DONE ERROR:", err);

    return c.json({ success:false });

  }

});

app.post("/public/review-remind", async (c)=>{

  const { mobile, visits, location_code } = await c.req.json();

  if(!mobile || !location_code){
    return c.json({success:false});
  }

  const location = await c.env.DB.prepare(`
    SELECT id FROM locations WHERE code = ?
  `).bind(location_code).first();

  if (!location) {
    return c.json({ success:false });
  }

  const remindAt = (visits || 0) + 5;

  await c.env.DB.prepare(`
    UPDATE loyalty_customers
    SET review_remind_at = ?
    WHERE mobile = ? AND location_id = ?
  `)
  .bind(remindAt, mobile, location.id)
  .run();

  return c.json({success:true});
});

app.post("/public/verify-visit-pin", async (c) => {

  try{

    const body = await c.req.json();

    const {
      location_code,
      pin
    } = body;

    if(!location_code || !pin){

      return c.json({
        success:false,
        error:"MISSING_FIELDS"
      },400);
    }

    // =====================
    // GET LOCATION SECRET
    // =====================
    const location = await c.env.DB.prepare(`
      SELECT location_secret
      FROM locations
      WHERE code = ?
    `)
    .bind(location_code)
    .first();

    if(!location){

      return c.json({
        success:false,
        error:"INVALID_LOCATION"
      },404);
    }

    // =====================
    // GENERATE TODAY PIN
    // =====================
    const today =
      new Date()
      .toISOString()
      .slice(0,10);

    const raw =
      location.location_secret + today;

    const encoder =
      new TextEncoder();

    const data =
      encoder.encode(raw);

    const hashBuffer =
      await crypto.subtle.digest(
        "SHA-256",
        data
      );

    const hashArray =
      Array.from(
        new Uint8Array(hashBuffer)
      );

    const hashHex =
      hashArray
        .map(b =>
          b.toString(16).padStart(2,"0")
        )
        .join("");

    const numbers =
      hashHex.replace(/\D/g,"");

    const expectedPin =
      numbers.slice(0,4);

    // =====================
    // VALIDATE
    // =====================
    if(pin !== expectedPin){

      return c.json({
        success:false,
        error:"INVALID_PIN"
      });
    }

    return c.json({
      success:true
    });

  }catch(e){

    return c.json({
      success:false,
      error:"SERVER_ERROR"
    },500);
  }
});

export default app;

