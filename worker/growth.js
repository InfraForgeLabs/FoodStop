import { Hono } from "hono";
import { authenticate } from "./auth.js";

const app = new Hono();


// =====================================================
// LOGGING
// =====================================================

const LOG_PREFIX = "[GROWTH]";

function log(...args) {
  console.log(LOG_PREFIX, ...args);
}

function warn(...args) {
  console.warn(LOG_PREFIX, ...args);
}

function error(...args) {
  console.error(LOG_PREFIX, ...args);
}


// =====================================================
// HELPERS
// =====================================================

function clean(value) {

  if (
    value === null ||
    value === undefined
  ) {
    return "";
  }

  return String(value)
    .trim();

}

function unique(arr = []) {

  return [
    ...new Set(
      arr.filter(Boolean)
    )
  ];

}


function toBool(
  value,
  fallback = false
) {

  if (
    value === undefined ||
    value === null
  ) {

    return fallback;

  }

  return (
    value === true ||
    value === 1 ||
    value === "1" ||
    value === "true"
  );

}


function todayIST() {

  return new Intl.DateTimeFormat(
    "en-CA",
    {
      timeZone: "Asia/Kolkata",

      year: "numeric",

      month: "2-digit",

      day: "2-digit"
    }
  ).format(
    new Date()
  );

}


function daysAgoIST(days) {

  const date =
    new Date();

  date.setTime(
    date.getTime() -
    Number(days) *
    24 *
    60 *
    60 *
    1000
  );

  return new Intl.DateTimeFormat(
    "en-CA",
    {
      timeZone: "Asia/Kolkata",

      year: "numeric",

      month: "2-digit",

      day: "2-digit"
    }
  ).format(
    date
  );

}


// =====================================================
// LOCATION CONTEXT
// REQUEST-LEVEL CACHE
// =====================================================

async function getLocationContext(
  c,
  payload
) {

  // =====================================================
  // VALIDATE
  // =====================================================

  if (
    !payload?.location_id
  ) {

    warn(
      "Missing location ID"
    );

    return null;

  }


  // =====================================================
  // REQUEST CACHE
  // =====================================================

  const cacheKey =
    "__growth_location_context";


  const cachedContext =
    c.get?.(cacheKey);


  if (
    cachedContext
  ) {

    return cachedContext;

  }


  log(
    "Loading location context",
    {
      location_id:
        payload.location_id
    }
  );


  // =====================================================
  // LOAD LOCATION
  // =====================================================

  const location =
    await c.env.DB.prepare(`
      SELECT

        id,

        code,

        brand_name,

        location_name,

        logo_url,

        latitude,

        longitude,

        google_review_url,

        google_map_url,

        instagram_handle,

        languages,

        location_type,

        parent_location_id,

        inventory_mode

      FROM locations

      WHERE id = ?

      LIMIT 1
    `)
    .bind(
      payload.location_id
    )
    .first();


  if (
    !location
  ) {

    warn(
      "Location not found",
      payload.location_id
    );

    return null;

  }


  // =====================================================
  // RESOLVE LOCATION TYPE
  // =====================================================

  const locationType =
    clean(
      location.location_type ||
      "MAIN"
    )
    .toUpperCase();


  // =====================================================
  // RESOLVE INVENTORY MODE
  // =====================================================

  const inventoryMode =

    locationType === "OUTLET"

      ? clean(
          location.inventory_mode ||
          "SHARED"
        )
        .toUpperCase()

      : "SHARED";


  // =====================================================
  // RESOLVE INVENTORY LOCATION
  // =====================================================

  const inventoryLocationId =

    locationType === "OUTLET" &&
    inventoryMode === "SHARED" &&
    location.parent_location_id

      ? location.parent_location_id

      : location.id;


  // =====================================================
  // FINAL CONTEXT
  // =====================================================

  const result = {

    location_id:
      location.id,

    location_code:
      location.code,

    brand_name:
      location.brand_name,

    location_name:
      location.location_name,

    logo_url:
      location.logo_url,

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

    languages:
      location.languages,

    location_type:
      locationType,

    parent_location_id:
      location.parent_location_id ||
      null,

    inventory_mode:
      inventoryMode,

    inventory_location_id:
      inventoryLocationId

  };


  // =====================================================
  // SAVE IN REQUEST CACHE
  // =====================================================

  if (
    c.set
  ) {

    c.set(
      cacheKey,
      result
    );

  }


  log(
    "Resolved location",
    {

      location_id:
        result.location_id,

      location_code:
        result.location_code,

      location_type:
        result.location_type,

      inventory_mode:
        result.inventory_mode,

      inventory_location_id:
        result.inventory_location_id

    }
  );


  return result;

}

// =====================================================
// MENU ANALYSIS
// =====================================================

async function getMenuAnalysis(
  c,
  inventoryLocationId
) {

  log(
    "Loading menu",
    {
      inventory_location_id:
        inventoryLocationId
    }
  );


  const result =
    await c.env.DB.prepare(`
      SELECT

        id,

        item_name,

        price,

        online_price,

        section,

        group_name,

        recipe_id,

        combo_items,

        addon_items,

        is_active

      FROM menu_items

      WHERE location_id = ?

      ORDER BY

        section ASC,

        item_name ASC

    `)
    .bind(
      inventoryLocationId
    )
    .all();


  const items =
    result.results || [];


  // ===================================================
  // FIND ITEMS THAT ARE USED AS ADDONS
  //
  // These are still menu_items rows in the database,
  // but they must NOT be treated as promotional menu
  // items by Growth.
  // ===================================================

  const addonItemIds =
    new Set();


  function collectAddonIds(
    value
  ) {

    if (
      value === null ||
      value === undefined ||
      value === ""
    ) {
      return;
    }


    let parsed =
      value;


    try {

      if (
        typeof value === "string"
      ) {

        parsed =
          JSON.parse(
            value
          );

      }

    } catch {

      return;

    }


    if (
      Array.isArray(parsed)
    ) {

      parsed.forEach(
        entry => {

          if (
            entry === null ||
            entry === undefined
          ) {
            return;
          }


          if (
            typeof entry === "number" ||
            typeof entry === "string"
          ) {

            const id =
              Number(
                entry
              );


            if (
              Number.isInteger(id)
            ) {

              addonItemIds.add(
                id
              );

            }

            return;

          }


          if (
            typeof entry === "object"
          ) {

            const id =
              Number(
                entry.id ??
                entry.item_id ??
                entry.menu_item_id
              );


            if (
              Number.isInteger(id)
            ) {

              addonItemIds.add(
                id
              );

            }

          }

        }
      );

      return;

    }


    if (
      typeof parsed === "object"
    ) {

      const id =
        Number(
          parsed.id ??
          parsed.item_id ??
          parsed.menu_item_id
        );


      if (
        Number.isInteger(id)
      ) {

        addonItemIds.add(
          id
        );

      }

    }

  }


  items.forEach(
    item => {

      collectAddonIds(
        item.addon_items
      );

    }
  );


  log(
    "Addon items detected",
    {
      count:
        addonItemIds.size,

      ids:
        Array.from(
          addonItemIds
        )
    }
  );


  // ===================================================
  // REMOVE ADDON ITEMS FROM GROWTH MENU
  // ===================================================

  const growthItems =
    items.filter(
      item =>
        !addonItemIds.has(
          Number(
            item.id
          )
        )
    );


  const activeItems =
    growthItems.filter(
      item =>
        Number(
          item.is_active
        ) === 1
    );


  const inactiveItems =
    growthItems.filter(
      item =>
        Number(
          item.is_active
        ) !== 1
    );


  const sections =
    unique(
      activeItems.map(
        item =>
          clean(
            item.section
          )
      )
    );


  const groups =
    unique(
      activeItems.map(
        item =>
          clean(
            item.group_name
          )
      )
    );


  const withOnlinePrice =
    activeItems.filter(
      item =>
        item.online_price !== null &&
        item.online_price !== undefined &&
        Number(
          item.online_price
        ) > 0
    );


  const withRecipe =
    activeItems.filter(
      item =>
        item.recipe_id !== null &&
        item.recipe_id !== undefined &&
        clean(
          item.recipe_id
        )
    );


  const prices =
    activeItems

      .map(
        item =>
          Number(
            item.price
          )
      )

      .filter(
        price =>
          Number.isFinite(
            price
          ) &&
          price > 0
      );


  const averagePrice =
    prices.length

      ? prices.reduce(
          (a, b) =>
            a + b,
          0
        ) /
        prices.length

      : 0;


  const gaps = [];


  // ---------------------------------------------------
  // EMPTY MENU
  // ---------------------------------------------------

  if (
    activeItems.length === 0
  ) {

    gaps.push({

      type:
        "menu_empty",

      priority:
        "critical",

      title:
        "Menu is empty",

      action:
        "Add active menu items before creating promotional content."

    });

  }


  // ---------------------------------------------------
  // FEW SECTIONS
  // ---------------------------------------------------

  if (
    sections.length < 3
  ) {

    gaps.push({

      type:
        "few_sections",

      priority:
        "medium",

      title:
        "Menu has limited category coverage",

      action:
        "Review whether the menu needs more meaningful food categories."

    });

  }


  // ---------------------------------------------------
  // ONLINE PRICE
  // ---------------------------------------------------

  if (
    activeItems.length > 0 &&
    withOnlinePrice.length <
      activeItems.length
  ) {

    gaps.push({

      type:
        "online_prices",

      priority:
        "medium",

      title:
        "Some items have no online price",

      count:
        activeItems.length -
        withOnlinePrice.length,

      action:
        "Complete online pricing for items intended for online promotion."

    });

  }


  // ---------------------------------------------------
  // RECIPES
  // ---------------------------------------------------

  if (
    activeItems.length > 0 &&
    withRecipe.length <
      activeItems.length
  ) {

    gaps.push({

      type:
        "recipes",

      priority:
        "low",

      title:
        "Some items are not linked to recipes",

      count:
        activeItems.length -
        withRecipe.length,

      action:
        "Link menu items to production recipes where applicable."

    });

  }


  // ===================================================
  // RESPONSE
  // ===================================================

  const response = {

    total_items:
      growthItems.length,

    active_items:
      activeItems.length,

    inactive_items:
      inactiveItems.length,

    addon_items:
      addonItemIds.size,

    sections,

    groups,

    average_price:
      Math.round(
        averagePrice * 100
      ) / 100,

    online_price_coverage:
      activeItems.length

        ? Math.round(
            (
              withOnlinePrice.length /
              activeItems.length
            ) * 100
          )

        : 0,

    recipe_coverage:
      activeItems.length

        ? Math.round(
            (
              withRecipe.length /
              activeItems.length
            ) * 100
          )

        : 0,

    items:

      activeItems.map(
        item => ({

          id:
            item.id,

          item_name:
            item.item_name,

          name:
            item.item_name,

          price:
            Number(
              item.price || 0
            ),

          online_price:
            item.online_price === null ||
            item.online_price === undefined

              ? null

              : Number(
                  item.online_price
                ),

          section:
            item.section ||
            null,

          group_name:
            item.group_name ||
            null,

          has_recipe:
            !!item.recipe_id,

          has_combo:
            !!item.combo_items

        })
      ),

    gaps

  };


  log(
    "Menu analysis complete",
    {

      total_items:
        response.total_items,

      active_items:
        response.active_items,

      addon_items:
        response.addon_items,

      sections:
        response.sections.length,

      online_price_coverage:
        response.online_price_coverage,

      gaps:
        response.gaps.length

    }
  );


  return response;

}

// =====================================================
// SALES ANALYSIS
// =====================================================

async function getSalesAnalysis(
  c,
  locationId,
  days
) {

  const endDate =
    todayIST();

  const startDate =
    daysAgoIST(
      days
    );


  log(
    "Loading sales",
    {
      location_id:
        locationId,

      days,

      from:
        startDate,

      to:
        endDate
    }
  );


  const sales =
    await c.env.DB.prepare(`
      SELECT

        COUNT(*) AS order_count,

        COALESCE(
          SUM(
            COALESCE(
              cash_amount,
              0
            ) +
            COALESCE(
              upi_amount,
              0
            )
          ),
          0
        ) AS revenue,

        COALESCE(
          AVG(
            COALESCE(
              cash_amount,
              0
            ) +
            COALESCE(
              upi_amount,
              0
            )
          ),
          0
        ) AS average_order_value

      FROM orders

      WHERE location_id = ?

      AND DATE(
        created_at,
        '+5 hours',
        '+30 minutes'
      )
      BETWEEN DATE(?) AND DATE(?)
    `)
    .bind(
      locationId,
      startDate,
      endDate
    )
    .first();


  const topItems =
    await c.env.DB.prepare(`
      SELECT

        oi.item_name,

        SUM(
          COALESCE(
            oi.quantity,
            0
          )
        ) AS quantity,

        SUM(
          COALESCE(
            oi.price,
            0
          ) *
          COALESCE(
            oi.quantity,
            0
          )
        ) AS revenue

      FROM order_items oi

      INNER JOIN orders o
        ON o.id =
           oi.order_id

      WHERE o.location_id = ?

      AND DATE(
        o.created_at,
        '+5 hours',
        '+30 minutes'
      )
      BETWEEN DATE(?) AND DATE(?)

      AND oi.item_name
          NOT LIKE '  ↳%'

      GROUP BY
        oi.item_name

      ORDER BY
        quantity DESC,
        revenue DESC

      LIMIT 10
    `)
    .bind(
      locationId,
      startDate,
      endDate
    )
    .all();


  const dailySales =
    await c.env.DB.prepare(`
      SELECT

        DATE(
          created_at,
          '+5 hours',
          '+30 minutes'
        ) AS sale_date,

        COUNT(*) AS orders,

        COALESCE(
          SUM(
            COALESCE(
              cash_amount,
              0
            ) +
            COALESCE(
              upi_amount,
              0
            )
          ),
          0
        ) AS revenue

      FROM orders

      WHERE location_id = ?

      AND DATE(
        created_at,
        '+5 hours',
        '+30 minutes'
      )
      BETWEEN DATE(?) AND DATE(?)

      GROUP BY

        DATE(
          created_at,
          '+5 hours',
          '+30 minutes'
        )

      ORDER BY
        sale_date ASC
    `)
    .bind(
      locationId,
      startDate,
      endDate
    )
    .all();


  const response = {

    period: {

      days:
        Number(days),

      from:
        startDate,

      to:
        endDate

    },


    orders:
      Number(
        sales?.order_count ||
        0
      ),


    revenue:
      Number(
        sales?.revenue ||
        0
      ),


    average_order_value:

      Math.round(
        Number(
          sales?.average_order_value ||
          0
        ) * 100
      ) / 100,


    top_items:

      (
        topItems.results ||
        []
      ).map(
        item => ({

          item_name:
            item.item_name,

          quantity:
            Number(
              item.quantity ||
              0
            ),

          revenue:
            Number(
              item.revenue ||
              0
            )

        })
      ),


    daily:

      (
        dailySales.results ||
        []
      ).map(
        item => ({

          sale_date:
            item.sale_date,

          orders:
            Number(
              item.orders ||
              0
            ),

          revenue:
            Number(
              item.revenue ||
              0
            )

        })
      )

  };


  log(
    "Sales analysis complete",
    {

      location_id:
        locationId,

      orders:
        response.orders,

      revenue:
        response.revenue,

      top_items:
        response.top_items.length

    }
  );


  return response;

}


// =====================================================
// PROFILE ANALYSIS
// =====================================================

function getProfileAnalysis(
  location
) {

  const gaps = [];


  if (
    !clean(
      location.brand_name
    )
  ) {

    gaps.push({

      type:
        "brand_name",

      priority:
        "high",

      action:
        "Add a proper restaurant brand name."

    });

  }


  if (
    !clean(
      location.location_name
    )
  ) {

    gaps.push({

      type:
        "location_name",

      priority:
        "high",

      action:
        "Add the outlet/location name."

    });

  }


  if (
    !clean(
      location.google_map_url
    )
  ) {

    gaps.push({

      type:
        "google_maps",

      priority:
        "medium",

      action:
        "Add the Google Maps profile URL."

    });

  }


  if (
    !clean(
      location.google_review_url
    )
  ) {

    gaps.push({

      type:
        "google_reviews",

      priority:
        "high",

      action:
        "Add the Google review URL so customers can be directed to leave reviews."

    });

  }


  if (
    !clean(
      location.instagram_handle
    )
  ) {

    gaps.push({

      type:
        "instagram",

      priority:
        "medium",

      action:
        "Add the restaurant's Instagram handle."

    });

  }


  return {

    brand_name:
      location.brand_name,

    location_name:
      location.location_name,


    google: {

      configured:
        !!clean(
          location.google_review_url
      ),

      review_url:
        location.google_review_url ||
        null,

      maps_url:
        location.google_map_url ||
        null

    },


    instagram: {

      configured:
        !!clean(
          location.instagram_handle
        ),

      handle:
        location.instagram_handle ||
        null

    },


    gaps

  };

}

// =====================================================
// GOOGLE BUSINESS CONNECTION
// =====================================================

async function getGoogleConnection(
  c,
  locationId
) {

  const connection =
    await c.env.DB.prepare(`
      SELECT
        id,
        location_id,
        google_account_id,
        google_location_id,
        google_location_name,
        status,
        last_sync_at,
        last_error
      FROM google_business_connections
      WHERE location_id = ?
      LIMIT 1
    `)
    .bind(
      locationId
    )
    .first();


  if (!connection) {

    return {

      connected:
        false,

      api_connected:
        false,

      publishing_available:
        false,

      selected:
        false,

      google_account_id:
        null,

      google_location_id:
        null,

      google_location_name:
        null,

      status:
        "disconnected",

      last_sync_at:
        null,

      last_error:
        null

    };

  }


  const connected =
    connection.status ===
      "connected";


  return {

    connected,

    api_connected:
      connected,

    publishing_available:
      connected,

    selected:
      !!connection.google_location_id,

    google_account_id:
      connection.google_account_id ||
      null,

    google_location_id:
      connection.google_location_id ||
      null,

    google_location_name:
      connection.google_location_name ||
      null,

    status:
      connection.status ||
      "disconnected",

    last_sync_at:
      connection.last_sync_at ||
      null,

    last_error:
      connection.last_error ||
      null

  };

}

// =====================================================
// MENU INTELLIGENCE
// =====================================================

function buildMenuIntelligence(
  menu,
  sales
) {

  const salesByName =
    new Map(

      (
        sales.top_items ||
        []
      ).map(
        item => [

          clean(
            item.item_name
          ).toLowerCase(),

          item

        ]
      )

    );


  return (

    menu.items ||
    []

  )

    .map(
      item => {

        const sale =
          salesByName.get(
            clean(
              item.item_name
            ).toLowerCase()
          );


        let opportunity =
          "Content";


        // -------------------------------------------------
        // OPPORTUNITY TYPE
        // -------------------------------------------------

        if (sale) {

          opportunity =
            "Top seller";

        } else if (
          !item.online_price
        ) {

          opportunity =
            "Pricing";

        } else if (
          !item.has_recipe
        ) {

          opportunity =
            "Recipe";

        }


        // -------------------------------------------------
        // OPPORTUNITY SCORE
        //
        // Addons are NOT included in the score.
        // They should not make an item more promotable.
        // -------------------------------------------------

        const score = Math.min(
          100,

          (
            sale
              ? 50
              : 15
          ) +

          (
            item.online_price
              ? 15
              : 0
          ) +

          (
            item.has_recipe
              ? 10
              : 0
          ) +

          (
            item.has_combo
              ? 10
              : 0
          )

        );


        // -------------------------------------------------
        // RETURN INTELLIGENCE
        // -------------------------------------------------

        return {

          id:
            item.id,

          item_name:
            item.item_name,

          name:
            item.item_name,

          price:
            item.price,

          online_price:
            item.online_price,

          section:
            item.section,

          group_name:
            item.group_name,

          quantity:
            Number(
              sale?.quantity ||
              0
            ),

          orders:
            Number(
              sale?.quantity ||
              0
            ),

          revenue:
            Number(
              sale?.revenue ||
              0
            ),

          opportunity,

          opportunity_score:
            score,

          score,

          content_score:
            score,

          has_recipe:
            item.has_recipe,

          // Keep this field for UI/reference,
          // but it does NOT affect the score.
          has_addons:
            item.has_addons,

          has_combo:
            item.has_combo

        };

      }
    )

    // ---------------------------------------------------
    // SORT
    // ---------------------------------------------------

    .sort(
      (a, b) =>

        b.opportunity_score -
        a.opportunity_score ||

        b.revenue -
        a.revenue ||

        a.item_name.localeCompare(
          b.item_name
        )

    );

}

// =====================================================
// GROWTH SCORE
//
// Frontend expects:
//
// score.overall
// score.menu
// score.content
// score.reviews
// score.sales
// =====================================================

function calculateScore(
  profile,
  menu,
  sales
) {


  // ---------------------------------------------------
  // PROFILE
  // MAX 30
  // ---------------------------------------------------

  let profileScore =
    30;


  profileScore -=
    Math.min(
      profile.gaps.length * 5,
      30
    );


  // ---------------------------------------------------
  // MENU
  // MAX 35
  // ---------------------------------------------------

  let menuScore =
    35;


  if (
    menu.active_items === 0
  ) {

    menuScore =
      0;

  } else {

    menuScore *=
      menu.online_price_coverage /
      100;

  }


  // ---------------------------------------------------
  // SALES
  // MAX 20
  // ---------------------------------------------------

  const salesScore =
    sales.orders > 0
      ? 20
      : 0;


  // ---------------------------------------------------
  // CONTENT
  // MAX 15
  // ---------------------------------------------------

  let contentScore =
    menu.active_items > 0
      ? 15
      : 0;


  const total =
    Math.round(

      profileScore +
      menuScore +
      salesScore +
      contentScore

    );


  // ---------------------------------------------------
  // REVIEWS
  //
  // This is displayed separately by frontend.
  // It is based on Google review URL configuration.
  // ---------------------------------------------------

  const reviewScore =
    profile.google.configured
      ? 10
      : 0;


  return {

    overall:
      Math.max(
        0,
        Math.min(
          100,
          total
        )
      ),

    menu:
      Math.round(
        menuScore
      ),

    content:
      Math.round(
        contentScore
      ),

    reviews:
      reviewScore,

    sales:
      Math.round(
        salesScore
      ),

    profile:
      Math.round(
        profileScore
      ),


    breakdown: {

      profile:
        Math.round(
          profileScore
        ),

      menu:
        Math.round(
          menuScore
        ),

      sales:
        Math.round(
          salesScore
        ),

      content:
        Math.round(
          contentScore
        ),

      reviews:
        reviewScore

    }

  };

}


// =====================================================
// BUILD ACTIONS
// =====================================================

function buildActions(
  profile,
  menu,
  sales
) {

  const actions = [];


  // ---------------------------------------------------
  // PROFILE
  // ---------------------------------------------------

  for (
    const gap of
    profile.gaps
  ) {

    actions.push({

      id:
        `profile_${gap.type}`,

      category:
        "profile",

      priority:
        gap.priority,

      title:

        gap.type ===
        "google_reviews"

          ? "Connect Google review link"

          : gap.type ===
            "instagram"

            ? "Connect Instagram profile"

            : "Complete restaurant profile",

      description:
        gap.action,

      action:
        gap.action,

      action_label:
        "Improve",

      automatic:
        false

    });

  }


  // ---------------------------------------------------
  // MENU
  // ---------------------------------------------------

  for (
    const gap of
    menu.gaps
  ) {

    actions.push({

      id:
        `menu_${gap.type}`,

      category:
        "menu",

      priority:
        gap.priority,

      title:
        gap.title,

      description:
        gap.action,

      action:
        gap.action,

      action_label:
        "Improve",

      count:
        gap.count ||
        0,

      automatic:
        false

    });

  }


  // ---------------------------------------------------
  // SALES
  // ---------------------------------------------------

  if (
    sales.orders === 0
  ) {

    actions.push({

      id:
        "sales_no_orders",

      category:
        "sales",

      priority:
        "high",

      title:
        "No sales data available",

      description:
        "Create promotional content from the current menu and review the restaurant's online presence.",

      action:
        "Generate content",

      action_label:
        "Create content",

      automatic:
        true

    });

  }


  // ---------------------------------------------------
  // CONTENT
  // ---------------------------------------------------

  if (
    menu.active_items > 0
  ) {

    actions.push({

      id:
        "content_generate",

      category:
        "content",

      priority:
        "medium",

      title:
        "Generate menu-based content",

      description:
        "Generate Google and Instagram content using the restaurant's actual menu and sales data.",

      action:
        "content",

      action_label:
        "Generate",

      automatic:
        true

    });

  }


  return actions;

}


// =====================================================
// OPPORTUNITIES
// =====================================================

function buildOpportunities(
  profile,
  menu,
  sales
) {

  return buildActions(
    profile,
    menu,
    sales
  ).map(
    action => ({

      id:
        action.id,

      type:
        action.category ===
        "profile"

          ? action.title

          : action.action ||
            action.category,

      title:
        action.title,

      description:
        action.description ||
        action.action ||
        "",

      reason:
        action.description ||
        action.action ||
        "",

      priority:
        action.priority ||
        "medium",

      button_label:
        action.action_label ||
        "Improve"

    })
  );

}

// =====================================================
// CONTENT ENGINE
// =====================================================

function generateContent(
  location,
  menu,
  sales,
  channel = "both",
  menuItem = null
) {

  const restaurant =
    clean(
      location.brand_name ||
      location.location_name ||
      "Restaurant"
    );


  const locationName =
    clean(
      location.location_name
    );


  // ===================================================
  // GET REAL MENU ITEMS
  // ===================================================

  let selectedItems = [];


  // ---------------------------------------------------
  // SPECIFIC MENU ITEM
  // ---------------------------------------------------

  if (menuItem) {

    const itemName =
      clean(
        menuItem.item_name ||
        menuItem.name
      );

    if (itemName) {

      selectedItems.push({

        name:
          itemName,

        price:
          menuItem.price,

        section:
          menuItem.section,

        group_name:
          menuItem.group_name

      });

    }

  }


  // ---------------------------------------------------
  // REAL MENU
  // ---------------------------------------------------

  if (!selectedItems.length) {

    selectedItems =
      (menu?.items || [])

        .filter(
          item =>
            item &&
            item.item_name
        )

        .slice(
          0,
          10
        )

        .map(
          item => ({

            name:
              clean(
                item.item_name
              ),

            price:
              item.price,

            section:
              item.section,

            group_name:
              item.group_name

          })
        )

        .filter(
          item =>
            item.name
        );

  }


  // ---------------------------------------------------
  // SALES FALLBACK
  // ---------------------------------------------------

  if (!selectedItems.length) {

    selectedItems =
      (sales?.top_items || [])

        .filter(
          item =>
            item &&
            item.item_name
        )

        .slice(
          0,
          10
        )

        .map(
          item => ({

            name:
              clean(
                item.item_name
              ),

            price:
              item.price,

            section:
              item.section,

            group_name:
              item.group_name

          })
        )

        .filter(
          item =>
            item.name
        );

  }


  // ---------------------------------------------------
  // FINAL FALLBACK
  // ---------------------------------------------------

  if (!selectedItems.length) {

    selectedItems = [

      {
        name:
          "our menu",

        price:
          null,

        section:
          "",

        group_name:
          ""

      }

    ];

  }


  // ===================================================
  // GOOGLE WORDING
  // ===================================================

  const googleOpeners = [

    `${selectedItems[0]?.name || "Our menu"} is worth discovering at ${restaurant}.`,

    `Looking for something different at ${restaurant}? Try ${selectedItems[0]?.name || "this menu favourite"}.`,

    `Make your next visit to ${restaurant} a little more delicious with ${selectedItems[0]?.name || "a great choice"}.`,

    `Planning your next meal? ${selectedItems[0]?.name || "Our menu"} is ready for you at ${restaurant}.`,

    `Good food and great choices come together at ${restaurant}. Give ${selectedItems[0]?.name || "our menu"} a try.`,

    `There's always something worth trying at ${restaurant}, including ${selectedItems[0]?.name || "our menu"}.`,

    `Discover ${selectedItems[0]?.name || "something tasty"} on the menu at ${restaurant}.`,

    `Your next food stop could start with ${selectedItems[0]?.name || "a visit to our menu"} at ${restaurant}.`,

    `If you're visiting ${restaurant}, consider trying ${selectedItems[0]?.name || "something from our menu"}.`,

    `Take a closer look at ${selectedItems[0]?.name || "our menu"} the next time you're at ${restaurant}.`

  ];


  const googleClosers = [

    `Visit us and explore more from our menu.`,

    `Stop by and discover what else we have to offer.`,

    `Come in, take your pick and enjoy your meal.`,

    `Make it part of your next visit.`,

    `Find your next favourite on our menu.`,

    `Drop in and discover more choices.`,

    `There's plenty more waiting for you on our menu.`,

    `Plan your next visit and give it a try.`,

    `Visit us and enjoy something from our menu today.`,

    `Come by and see what's cooking.`

  ];


  // ===================================================
  // INSTAGRAM WORDING
  // ===================================================

  const instagramOpeners = [

    `A good meal starts with a good choice. 🍽️`,

    `Something tasty deserves a spot on your feed. ✨`,

    `Your next food stop starts here. 👀`,

    `Good food. Good mood. ❤️`,

    `What's on your plate today? 😋`,

    `One more reason to visit us. 🍴`,

    `Put this one on your food list. 🤤`,

    `A little food inspiration for your next visit. ✨`,

    `When the menu has something you can't skip. 👀`,

    `Ready for your next delicious stop? 😍`,

    `Your appetite knows what to do. 🍽️`,

    `Save this one for your next visit. 📌`,

    `Here's something worth trying today. 😋`,

    `Good food is always a great idea. ❤️`,

    `Looking for your next favourite? 👇`

  ];


  const instagramClosers = [

    `Come by and give it a try! ❤️`,

    `Save this for your next visit. 📌`,

    `See you at the table! 🍽️`,

    `Make it part of your next food stop. ✨`,

    `Come hungry and enjoy the experience. 😋`,

    `Your next meal is waiting. ❤️`,

    `Tag someone you'd share this with. 👇`,

    `Drop by and discover more from our menu.`,

    `Bring your appetite. We've got the rest covered. 😍`,

    `See something you like? Come try it for yourself!`,

    `Good food is better when shared. ❤️`,

    `Make your next visit a tasty one. 🍴`,

    `Keep this one on your food radar. 👀`,

    `Come by, choose your favourite and enjoy.`,

    `Which one are you trying first? 😋`

  ];


  // ===================================================
  // HASHTAGS
  // ===================================================

  const restaurantTag =
    restaurant
      .replace(
        /[^a-zA-Z0-9]/g,
        ""
      );


  const locationTag =
    locationName
      ? locationName
          .replace(
            /[^a-zA-Z0-9]/g,
            ""
          )
      : "";


  const hashtags = [

    `#${restaurantTag}`,

    locationTag
      ? `#${locationTag}`
      : "",

    "#FoodStop",

    "#FoodLovers",

    "#GoodFood",

    "#Foodie",

    "#EatLocal",

    "#FoodieLife",

    "#Restaurant",

    "#FoodTime"

  ]
    .filter(Boolean);


  // ===================================================
  // OUTPUT
  // ===================================================

  const output = [];


  // ===================================================
  // GENERATE CONTENT FOR EACH MENU ITEM
  // ===================================================

  for (
    let i = 0;
    i < Math.min(
      selectedItems.length,
      10
    );
    i++
  ) {

    const menuEntry =
      selectedItems[i];


    const item =
      menuEntry.name;


    // =================================================
    // GOOGLE
    // =================================================

    if (
      channel === "google" ||
      channel === "both"
    ) {

      const opener =
        googleOpeners[
          i %
          googleOpeners.length
        ]
          .replace(
            selectedItems[0]?.name || "",
            item
          );


      const closer =
        googleClosers[
          i %
          googleClosers.length
        ];


      const googleBody =

        opener +

        (
          locationName
            ? ` Located in ${locationName}.`
            : ""
        ) +

        ` ${closer}`;


      output.push({

        channel:
          "google",

        platform:
          "google",

        type:
          "promotion",

        content_type:
          "promotion",

        title:
          `${item} at ${restaurant}`,

        body:
          googleBody,

        text:
          googleBody,

        caption:
          googleBody,

        source_item:
          item

      });

    }


    // =================================================
    // INSTAGRAM
    // =================================================

    if (
      channel === "instagram" ||
      channel === "both"
    ) {

      const opener =
        instagramOpeners[
          i %
          instagramOpeners.length
        ];


      const closer =
        instagramClosers[
          i %
          instagramClosers.length
        ];


      // -----------------------------------------------
      // Different hashtag combination
      // -----------------------------------------------

      const hashtagStart =
        i %
        hashtags.length;


      const selectedHashtags = [

        hashtags[
          hashtagStart
        ],

        hashtags[
          (
            hashtagStart + 1
          ) %
          hashtags.length
        ],

        hashtags[
          (
            hashtagStart + 2
          ) %
          hashtags.length
        ],

        hashtags[
          (
            hashtagStart + 3
          ) %
          hashtags.length
        ]

      ];


      const instagramBody =

        `${opener}\n\n` +

        `${item} at ${restaurant}` +

        (
          locationName
            ? ` in ${locationName}`
            : ""
        ) +

        `.\n\n` +

        `${closer}\n\n` +

        selectedHashtags.join(
          " "
        );


      output.push({

        channel:
          "instagram",

        platform:
          "instagram",

        type:
          "post",

        content_type:
          "post",

        title:
          `${item} — ${restaurant}`,

        body:
          instagramBody,

        text:
          instagramBody,

        caption:
          instagramBody,

        source_item:
          item

      });

    }

  }


  return output;

}

// =====================================================
// GENERATE CALENDAR
// =====================================================

async function generateCalendar(
  c,
  location,
  menu,
  sales,
  settings
) {

  const generated =
    generateContent(
      location,
      menu,
      sales,
      "both"
    );


  const calendar = [];


  // =================================================
  // SAFETY CHECK
  // =================================================

  if (
    !Array.isArray(generated) ||
    !generated.length
  ) {

    log(
      "No generated content available for calendar"
    );

    return calendar;

  }


  // =================================================
  // GENERATE 7 DAYS
  // =================================================

  const start =
    new Date();


  for (
    let i = 0;
    i < 7;
    i++
  ) {

    const date =
      new Date(
        start.getTime() +
        i *
        24 *
        60 *
        60 *
        1000
      );


    const dateString =
      new Intl.DateTimeFormat(
        "en-CA",
        {
          timeZone:
            "Asia/Kolkata",

          year:
            "numeric",

          month:
            "2-digit",

          day:
            "2-digit"
        }
      ).format(
        date
      );


    // =================================================
    // DIFFERENT CONTENT FOR EACH DAY
    // =================================================

    const item =
      generated[
        i %
        generated.length
      ];


    if (!item) {
      continue;
    }


    const platform =
      item.channel ||
      item.platform ||
      "instagram";


    // =================================================
    // SAVE CONTENT
    // =================================================

    const saved =
      await saveGeneratedContent(
        c,
        location.location_id,
        [item],
        settings.require_approval
      );


    const content =
      saved?.[0];


    if (!content?.id) {

      log(
        "Calendar content save failed",
        {
          day:
            dateString,

          platform,

          item:
            item.title
        }
      );

      continue;

    }


    // =================================================
    // STATUS
    // =================================================

    const status =
      settings.require_approval
        ? "draft"
        : "approved";


    const now =
      new Date().toISOString();


    // =================================================
    // SAVE CALENDAR
    // =================================================

    const result =
      await c.env.DB.prepare(`
        INSERT INTO growth_calendar (
          location_id,
          content_id,
          platform,
          scheduled_at,
          status,
          created_at,
          updated_at
        )
        VALUES (
          ?,
          ?,
          ?,
          ?,
          ?,
          ?,
          ?
        )
      `)
      .bind(

        location.location_id,

        content.id,

        platform,

        dateString,

        status,

        now,

        now

      )
      .run();


    const id =
      result.meta?.last_row_id ||
      null;


    // =================================================
    // RESPONSE
    // =================================================

    calendar.push({

      id,

      date:
        dateString,

      label:
        dateString,

      channel:
        platform,

      platform,

      content_id:
        content.id,

      title:
        content.title ||
        item.title ||
        "Content",

      body:
        content.body ||
        item.body ||
        item.caption ||
        "",

      content:
        content.body ||
        item.body ||
        item.caption ||
        "",

      scheduled_at:
        dateString,

      status

    });

  }


  log(
    "Calendar generated",
    {
      location_id:
        location.location_id,

      entries:
        calendar.length
    }
  );


  return calendar;

}

// =====================================================
// SETTINGS
// =====================================================

async function getSettings(c, locationId) {

  const row =
    await c.env.DB.prepare(`
      SELECT
        enabled,
        google_enabled,
        instagram_enabled,
        auto_generate,
        auto_publish,
        posting_frequency,
        require_approval,
        business_description,
        target_audience,
        brand_voice
      FROM growth_settings
      WHERE location_id = ?
      LIMIT 1
    `)
    .bind(locationId)
    .first();


  return {

    enabled:
      toBool(
        row?.enabled,
        true
      ),

    auto_generate:
      toBool(
        row?.auto_generate,
        true
      ),

    google_enabled:
      toBool(
        row?.google_enabled,
        true
      ),

    instagram_enabled:
      toBool(
        row?.instagram_enabled,
        true
      ),

    auto_publish:
      toBool(
        row?.auto_publish,
        false
      ),

    posting_frequency:
      Number(
        row?.posting_frequency || 4
      ),

    require_approval:
      toBool(
        row?.require_approval,
        true
      ),

    business_description:
      row?.business_description || "",

    target_audience:
      row?.target_audience || "",

    brand_voice:
      row?.brand_voice || ""

  };

}

// =====================================================
// SAVED CONTENT
// =====================================================

async function getSavedContent(
  c,
  locationId
) {

  const result =
    await c.env.DB.prepare(`
      SELECT
        id,
        location_id,
        channel,
        type,
        title,
        body,
        source_item,
        source_section,
        status,
        created_at,
        updated_at
      FROM growth_content
      WHERE location_id = ?
      ORDER BY created_at DESC
      LIMIT 100
    `)
    .bind(
      String(locationId)
    )
    .all();


  return (
    result.results || []
  ).map(item => ({

    ...item,

    platform:
      item.channel,

    content_type:
      item.type,

    content:
      item.body || ""

  }));

}

//=====================================================
// Frontend expects:
//
// [
//   {
//     date,
//     label,
//     items: []
//   }
// ]
// =====================================================

async function getCalendar(
  c,
  locationId
) {

  const result =
    await c.env.DB.prepare(`
      SELECT
        id,
        content_id,
        platform,
        scheduled_at,
        status,
        created_at,
        updated_at
      FROM growth_calendar
      WHERE location_id = ?
      ORDER BY scheduled_at ASC
      LIMIT 100
    `)
    .bind(locationId)
    .all();


  const rows =
    result.results || [];


  return rows.map(row => ({

    id:
      row.id,

    date:
      row.scheduled_at,

    label:
      row.scheduled_at,

    channel:
      row.platform,

    platform:
      row.platform,

    content_id:
      row.content_id,

    status:
      row.status,

    scheduled_at:
      row.scheduled_at,

    created_at:
      row.created_at,

    updated_at:
      row.updated_at

  }));

}

// =====================================================
// SAVE GENERATED CONTENT
// =====================================================

async function saveGeneratedContent(
  c,
  locationId,
  generated,
  requireApproval
) {

  const now =
    new Date().toISOString();

  const saved = [];

  for (
    const item of generated
  ) {

    const id =
      crypto.randomUUID();

    const status =
      requireApproval
        ? "draft"
        : "approved";

    const body =
      item.body ||
      item.text ||
      item.caption ||
      "";

    const channel =
      item.channel ||
      item.platform ||
      "instagram";

    const type =
      item.type ||
      item.content_type ||
      "post";

    const title =
      item.title ||
      "";

    const sourceItem =
      item.source_item ||
      item.source_item_name ||
      null;

    const sourceSection =
      item.source_section ||
      null;


    await c.env.DB.prepare(`
      INSERT INTO growth_content (
        id,
        location_id,
        channel,
        type,
        title,
        body,
        source_item,
        source_section,
        status,
        created_at,
        updated_at
      )
      VALUES (
        ?,
        ?,
        ?,
        ?,
        ?,
        ?,
        ?,
        ?,
        ?,
        ?,
        ?
      )
    `)
    .bind(

      id,

      String(locationId),

      channel,

      type,

      title,

      body,

      sourceItem,

      sourceSection,

      status,

      now,

      now

    )
    .run();


    saved.push({

      id,

      location_id:
        String(locationId),

      channel,

      platform:
        channel,

      type,

      content_type:
        type,

      title,

      body,

      content:
        body,

      source_item:
        sourceItem,

      source_section:
        sourceSection,

      status,

      created_at:
        now,

      updated_at:
        now

    });

  }


  return saved;

}

//=====================================================
// MAIN GROWTH ENDPOINT
// =====================================================

app.get(
  "/admin/growth",
  async (c) => {

    const startedAt =
      Date.now();


    log(
      "GET /admin/growth START"
    );


    try {

      // =================================================
      // AUTH
      // =================================================

      const payload =
        await authenticate(c);


      if (
        !payload ||
        !payload.location_id
      ) {

        warn(
          "GET /admin/growth UNAUTHORIZED"
        );


        return c.json({

          success:
            false,

          error:
            "Unauthorized"

        }, 401);

      }


      log(
        "Authenticated Growth request",
        {
          location_id:
            payload.location_id,

          user_id:
            payload.user_id ||
            null
        }
      );


      // =================================================
      // LOCATION
      // =================================================

      const location =
        await getLocationContext(
          c,
          payload
        );


      if (!location) {

        return c.json({

          success:
            false,

          error:
            "Location not found"

        }, 404);

      }


      // =================================================
      // MENU
      // =================================================

      const menu =
        await getMenuAnalysis(
          c,
          location.inventory_location_id
        );


      // =================================================
      // SALES
      // =================================================

      const sales =
        await getSalesAnalysis(
          c,
          location.location_id,
          30
        );


      // =================================================
      // PROFILE
      // =================================================

      const profile =
        getProfileAnalysis(
          location
        );


      // =================================================
      // MENU INTELLIGENCE
      // =================================================

      const menuIntelligence =
        buildMenuIntelligence(
          menu,
          sales
        );


      // =================================================
      // SCORE
      // =================================================

      const score =
        calculateScore(
          profile,
          menu,
          sales
        );


      // =================================================
      // ACTIONS
      // =================================================

      const actions =
        buildActions(
          profile,
          menu,
          sales
        );


      // =================================================
      // OPPORTUNITIES
      // =================================================

      const opportunities =
        buildOpportunities(
          profile,
          menu,
          sales
        );


      // =================================================
      // SETTINGS
      // =================================================

      const settings =
        await getSettings(
          c,
          location.location_id
        );


      // =================================================
      // GOOGLE BUSINESS CONNECTION
      // =================================================

      const googleConnection =
        await getGoogleConnection(
          c,
          location.location_id
        );

      // =================================================
      // SAVED CONTENT
      // =================================================

      const content =
        await getSavedContent(
          c,
          location.location_id
        );


      // =================================================
      // CALENDAR
      // =================================================

      const calendar =
        await getCalendar(
          c,
          location.location_id
        );


      // =================================================
      // SUMMARY
      // =================================================

      const summary = {

        restaurant:
          location.brand_name ||
          location.location_name ||
          "Restaurant",

        location:
          location.location_name ||
          "",

        menu_items:
          menu.active_items,

        sections:
          menu.sections.length,

        orders:
          sales.orders,

        revenue:
          sales.revenue,

        average_order_value:
          sales.average_order_value,

        top_item:
          sales.top_items?.[0]
            ?.item_name ||
          null,

        top_item_quantity:
          Number(
            sales.top_items?.[0]
              ?.quantity ||
            0
          ),

        profile_gaps:
          profile.gaps.length,

        opportunities:
          opportunities.length,

        generated_content:
          content.length

      };


      // =================================================
      // FINAL RESPONSE
      // =================================================

      const response = {

        success:
          true,


        location: {

          id:
            location.location_id,

          location_id:
            location.location_id,

          code:
            location.location_code,

          location_code:
            location.location_code,

          brand_name:
            location.brand_name,

          location_name:
            location.location_name,

          logo_url:
            location.logo_url,

          google_review_url:
            location.google_review_url,

          google_map_url:
            location.google_map_url,

          instagram_handle:
            location.instagram_handle,

          location_type:
            location.location_type,

          parent_location_id:
            location.parent_location_id,

          inventory_mode:
            location.inventory_mode,

          inventory_location_id:
            location.inventory_location_id

        },


        profile,


        score,


        menu: {

          ...menu,

          intelligence:
            menuIntelligence

        },


        sales,


        summary,


        actions,


        opportunities,


        settings,


        content,


        calendar,


        integrations: {

          google: {

            configured:
              profile.google.configured,

            connected:
              googleConnection.connected,

            api_connected:
              googleConnection.api_connected,

            publishing_available:
              googleConnection.publishing_available,

            selected:
              googleConnection.selected,

            status:
              googleConnection.status,

            google_account_id:
              googleConnection.google_account_id,

            google_location_id:
              googleConnection.google_location_id,

            google_location_name:
              googleConnection.google_location_name,

            last_sync_at:
              googleConnection.last_sync_at,

            last_error:
              googleConnection.last_error,

            review_url:
              profile.google.review_url,

            maps_url:
              profile.google.maps_url

          },

          instagram: {

            configured:
              profile.instagram.configured,

            api_connected:
              false,

            publishing_available:
              false,

            handle:
              profile.instagram.handle

          }

        }

      };


      log(
        "GET /admin/growth SUCCESS",
        {

          location_id:
            location.location_id,

          score:
            score.overall,

          menu_items:
            menu.active_items,

          orders:
            sales.orders,

          revenue:
            sales.revenue,

          content:
            content.length,

          calendar:
            calendar.length,

          duration_ms:
            Date.now() -
            startedAt

        }
      );


      return c.json(
        response
      );


    } catch (err) {

      error(
        "GET /admin/growth FAILED",
        {

          message:
            err?.message,

          stack:
            err?.stack

        }
      );


      return c.json({

        success:
          false,

        error:
          "Failed to load Growth data",

        message:
          err?.message ||
          "Unknown error"

      }, 500);

    }

  }
);


// =====================================================
// GENERATE CONTENT
// =====================================================

app.post(
  "/admin/growth/generate",
  async (c) => {

    log(
      "POST /admin/growth/generate START"
    );


    try {

      // =================================================
      // AUTH
      // =================================================

      const payload =
        await authenticate(c);


      if (
        !payload ||
        !payload.location_id
      ) {

        warn(
          "Content generation unauthorized"
        );


        return c.json({

          success:
            false,

          error:
            "Unauthorized"

        }, 401);

      }


      // =================================================
      // REQUEST
      // =================================================

      let body = {};


      try {

        body =
          await c.req.json();

      } catch {

        body = {};

      }


      const channel =
        clean(
          body.channel ||
          body.platform ||
          "both"
        ).toLowerCase();


      log(
        "Generation request",
        {

          location_id:
            payload.location_id,

          channel,

          item_id:
            body.item_id ||
            null,

          item_name:
            body.item_name ||
            null

        }
      );


      // =================================================
      // LOCATION
      // =================================================

      const location =
        await getLocationContext(
          c,
          payload
        );


      if (!location) {

        return c.json({

          success:
            false,

          error:
            "Location not found"

        }, 404);

      }


      // =================================================
      // MENU
      // =================================================

      const menu =
        await getMenuAnalysis(
          c,
          location.inventory_location_id
        );


      // =================================================
      // SALES
      // =================================================

      const sales =
        await getSalesAnalysis(
          c,
          location.location_id,
          30
        );


      // =================================================
      // OPTIONAL MENU ITEM
      // =================================================

      let selectedItem =
        null;


      if (
        body.item_id
      ) {

        selectedItem =
          menu.items.find(
            item =>
              String(
                item.id
              ) ===
              String(
                body.item_id
              )
          ) ||
          null;

      }


      if (
        !selectedItem &&
        body.item_name
      ) {

        selectedItem =
          menu.items.find(
            item =>
              clean(
                item.item_name
              ).toLowerCase() ===
              clean(
                body.item_name
              ).toLowerCase()
          ) ||
          null;

      }


      // =================================================
      // SETTINGS
      // =================================================

      const settings =
        await getSettings(
          c,
          location.location_id
        );


      // =================================================
      // GENERATE
      // =================================================

      const generated =
        generateContent(
          location,
          menu,
          sales,
          channel,
          selectedItem
        );


      if (
        !generated.length
      ) {

        return c.json({

          success:
            false,

          error:
            "No content could be generated"

        }, 400);

      }


      // =================================================
      // SAVE
      // =================================================

      const saved =
        await saveGeneratedContent(
          c,
          location.location_id,
          generated,
          settings.require_approval
        );


      log(
        "Content generation complete",
        {

          location_id:
            location.location_id,

          generated:
            generated.length,

          saved:
            saved.length,

          require_approval:
            settings.require_approval

        }
      );


      return c.json({

        success:
          true,

        generated:
          saved,

        content:
          saved,

        count:
          saved.length

      });


    } catch (err) {

      error(
        "POST /admin/growth/generate FAILED",
        {

          message:
            err?.message,

          stack:
            err?.stack

        }
      );


      return c.json({

        success:
          false,

        error:
          "Failed to generate Growth content",

        message:
          err?.message ||
          "Unknown error"

      }, 500);

    }

  }
);


// =====================================================
// SETTINGS UPDATE
// =====================================================

app.put(
  "/admin/growth/settings",
  async (c) => {

    log(
      "PUT /admin/growth/settings START"
    );


    try {

      // =================================================
      // AUTH
      // =================================================

      const payload =
        await authenticate(c);


      if (
        !payload ||
        !payload.location_id
      ) {

        return c.json({

          success:
            false,

          error:
            "Unauthorized"

        }, 401);

      }


      // =================================================
      // REQUEST
      // =================================================

      let body = {};


      try {

        body =
          await c.req.json();

      } catch {

        body = {};

      }


      const now =
        new Date().toISOString();


      // =================================================
      // UPSERT
      // =================================================

      await c.env.DB.prepare(`
        INSERT INTO growth_settings (
          location_id,
          auto_analysis,
          google_enabled,
          instagram_enabled,
          require_approval,
          updated_at
        )
        VALUES (
          ?,
          ?,
          ?,
          ?,
          ?,
          ?
        )

        ON CONFLICT(location_id)
        DO UPDATE SET

          auto_analysis =
            excluded.auto_analysis,

          google_enabled =
            excluded.google_enabled,

          instagram_enabled =
            excluded.instagram_enabled,

          require_approval =
            excluded.require_approval,

          updated_at =
            excluded.updated_at
      `)
      .bind(

        payload.location_id,

        toBool(
          body.auto_analysis,
          false
        )
          ? 1
          : 0,

        toBool(
          body.google_enabled,
          false
        )
          ? 1
          : 0,

        toBool(
          body.instagram_enabled,
          false
        )
          ? 1
          : 0,

        toBool(
          body.require_approval,
          true
        )
          ? 1
          : 0,

        now

      )
      .run();


      const settings =
        await getSettings(
          c,
          payload.location_id
        );


      log(
        "Growth settings updated",
        {

          location_id:
            payload.location_id,

          settings

        }
      );


      return c.json({

        success:
          true,

        settings

      });


    } catch (err) {

      error(
        "PUT /admin/growth/settings FAILED",
        {

          message:
            err?.message,

          stack:
            err?.stack

        }
      );


      return c.json({

        success:
          false,

        error:
          "Failed to update Growth settings",

        message:
          err?.message ||
          "Unknown error"

      }, 500);

    }

  }
);

// =====================================================
// UPDATE CONTENT
// =====================================================

app.put(
  "/admin/growth/content/:id",
  async (c) => {

    log(
      "PUT /admin/growth/content/:id START"
    );


    try {

      // =================================================
      // AUTH
      // =================================================

      const payload =
        await authenticate(c);


      if (
        !payload ||
        !payload.location_id
      ) {

        warn(
          "Content update unauthorized"
        );


        return c.json({

          success:
            false,

          error:
            "Unauthorized"

        }, 401);

      }


      const contentId =
        c.req.param(
          "id"
        );


      if (!contentId) {

        return c.json({

          success:
            false,

          error:
            "Content ID is required"

        }, 400);

      }


      // =================================================
      // REQUEST
      // =================================================

      let body = {};


      try {

        body =
          await c.req.json();

      } catch {

        body = {};

      }


      const existing =
        await c.env.DB.prepare(`
          SELECT
            id,
            channel,
            type,
            title,
            body,
            source_item,
            source_section,
            status
          FROM growth_content
          WHERE id = ?
          AND location_id = ?
          LIMIT 1
        `)
        .bind(
          contentId,
          payload.location_id
        )
        .first();


      if (!existing) {

        warn(
          "Content not found",
          {
            content_id:
              contentId,

            location_id:
              payload.location_id
          }
        );


        return c.json({

          success:
            false,

          error:
            "Content not found"

        }, 404);

      }


      const title =
        body.title !== undefined

          ? clean(
              body.title
            )

          : existing.title;


      const contentBody =
        body.body !== undefined

          ? String(
              body.body ||
              ""
            )

          : body.content !== undefined

            ? String(
                body.content ||
                ""
              )

            : existing.body;


      const status =
        body.status !== undefined

          ? clean(
              body.status
            ) || "draft"

          : existing.status;


      const now =
        new Date().toISOString();


      await c.env.DB.prepare(`
        UPDATE growth_content

        SET

          title = ?,

          body = ?,

          status = ?,

          updated_at = ?

        WHERE id = ?

        AND location_id = ?
      `)
      .bind(

        title,

        contentBody,

        status,

        now,

        contentId,

        payload.location_id

      )
      .run();


      log(
        "Content updated",
        {

          location_id:
            payload.location_id,

          content_id:
            contentId,

          status

        }
      );


      return c.json({

        success:
          true,

        content: {

          id:
            contentId,

          title,

          body:
            contentBody,

          content:
            contentBody,

          status

        }

      });


    } catch (err) {

      error(
        "PUT /admin/growth/content/:id FAILED",
        {

          message:
            err?.message,

          stack:
            err?.stack

        }
      );


      return c.json({

        success:
          false,

        error:
          "Failed to update Growth content",

        message:
          err?.message ||
          "Unknown error"

      }, 500);

    }

  }
);


// =====================================================
// DELETE CONTENT
// =====================================================

app.delete(
  "/admin/growth/content/:id",
  async (c) => {

    log(
      "DELETE /admin/growth/content/:id START"
    );


    try {

      // =================================================
      // AUTH
      // =================================================

      const payload =
        await authenticate(c);


      if (
        !payload ||
        !payload.location_id
      ) {

        return c.json({

          success:
            false,

          error:
            "Unauthorized"

        }, 401);

      }


      const contentId =
        c.req.param(
          "id"
        );


      if (!contentId) {

        return c.json({

          success:
            false,

          error:
            "Content ID is required"

        }, 400);

      }


      const existing =
        await c.env.DB.prepare(`
          SELECT
            id
          FROM growth_content
          WHERE id = ?
          AND location_id = ?
          LIMIT 1
        `)
        .bind(
          contentId,
          payload.location_id
        )
        .first();


      if (!existing) {

        return c.json({

          success:
            false,

          error:
            "Content not found"

        }, 404);

      }


      await c.env.DB.prepare(`
        DELETE FROM growth_content

        WHERE id = ?

        AND location_id = ?
      `)
      .bind(
        contentId,
        payload.location_id
      )
      .run();


      // =================================================
      // Remove calendar references too
      // =================================================

      await c.env.DB.prepare(`
        DELETE FROM growth_calendar

        WHERE content_id = ?

        AND location_id = ?
      `)
      .bind(
        contentId,
        payload.location_id
      )
      .run();


      log(
        "Content deleted",
        {

          location_id:
            payload.location_id,

          content_id:
            contentId

        }
      );


      return c.json({

        success:
          true,

        deleted:
          contentId

      });


    } catch (err) {

      error(
        "DELETE /admin/growth/content/:id FAILED",
        {

          message:
            err?.message,

          stack:
            err?.stack

        }
      );


      return c.json({

        success:
          false,

        error:
          "Failed to delete Growth content",

        message:
          err?.message ||
          "Unknown error"

      }, 500);

    }

  }
);


// =====================================================
// GENERATE CALENDAR
// =====================================================

app.post(
  "/admin/growth/calendar/generate",
  async (c) => {

    log(
      "POST /admin/growth/calendar/generate START"
    );


    try {

      // =================================================
      // AUTH
      // =================================================

      const payload =
        await authenticate(c);


      if (
        !payload ||
        !payload.location_id
      ) {

        return c.json({

          success:
            false,

          error:
            "Unauthorized"

        }, 401);

      }



      // =================================================
      // LOCATION
      // =================================================

      const location =
        await getLocationContext(
          c,
          payload
        );


      if (!location) {

        return c.json({

          success:
            false,

          error:
            "Location not found"

        }, 404);

      }


      // =================================================
      // MENU
      // =================================================

      const menu =
        await getMenuAnalysis(
          c,
          location.inventory_location_id
        );


      // =================================================
      // SALES
      // =================================================

      const sales =
        await getSalesAnalysis(
          c,
          location.location_id,
          30
        );


      // =================================================
      // SETTINGS
      // =================================================

      const settings =
        await getSettings(
          c,
          location.location_id
        );


      // =================================================
      // CLEAR EXISTING UPCOMING CALENDAR
      // =================================================

      const today =
        todayIST();


      await c.env.DB.prepare(`
        DELETE FROM growth_calendar

        WHERE location_id = ?

        AND scheduled_at >= ?
      `)
      .bind(
        location.location_id,
        today
      )
      .run();


      // =================================================
      // GENERATE
      // =================================================

      const calendar =
        await generateCalendar(
          c,
          location,
          menu,
          sales,
          settings
        );


      log(
        "Calendar generation complete",
        {

          location_id:
            location.location_id,

          days:
            calendar.length

        }
      );


      return c.json({

        success:
          true,

        calendar,

        count:
          calendar.length

      });


    } catch (err) {

      error(
        "POST /admin/growth/calendar/generate FAILED",
        {

          message:
            err?.message,

          stack:
            err?.stack

        }
      );


      return c.json({

        success:
          false,

        error:
          "Failed to generate Growth calendar",

        message:
          err?.message ||
          "Unknown error"

      }, 500);

    }

  }
);


// =====================================================
// HEALTH CHECK
// =====================================================

app.get(
  "/admin/growth/health",
  async (c) => {

    log(
      "GET /admin/growth/health START"
    );


    try {

      const payload =
        await authenticate(c);


      if (
        !payload ||
        !payload.location_id
      ) {

        return c.json({

          success:
            false,

          error:
            "Unauthorized"

        }, 401);

      }


      // =================================================
      // DATABASE CHECK
      // =================================================

      const db =
        await c.env.DB.prepare(`
          SELECT 1 AS ok
        `)
        .first();


      // =================================================
      // LOCATION CHECK
      // =================================================

      const location =
        await c.env.DB.prepare(`
          SELECT
            id,
            brand_name,
            location_name
          FROM locations
          WHERE id = ?
          LIMIT 1
        `)
        .bind(
          payload.location_id
        )
        .first();


      // =================================================
      // GROWTH TABLE CHECK
      // =================================================


      const growthTables =
        await c.env.DB.prepare(`
          SELECT
            name
          FROM sqlite_master
          WHERE type = 'table'
          AND name LIKE 'growth_%'
          ORDER BY name
        `)
        .all();


      log(
        "Growth health check complete",
        {

          location_id:
            payload.location_id,

          database:
            !!db,

          location:
            !!location,

          growth_tables:
            (
              growthTables.results ||
              []
            ).map(
              row =>
                row.name
            )

        }
      );


      return c.json({

        success:
          true,

        database:
          !!db,

        location: {

          found:
            !!location,

          id:
            location?.id ||
            null,

          brand_name:
            location?.brand_name ||
            null,

          location_name:
            location?.location_name ||
            null

        },

        growth_tables:

          (
            growthTables.results ||
            []
          ).map(
            row =>
              row.name
          ),

        timestamp:
          new Date().toISOString()

      });


    } catch (err) {

      error(
        "GET /admin/growth/health FAILED",
        {

          message:
            err?.message,

          stack:
            err?.stack

        }
      );


      return c.json({

        success:
          false,

        error:
          "Growth health check failed",

        message:
          err?.message ||
          "Unknown error"

      }, 500);

    }

  }
);


// =====================================================
// EXPORT
// =====================================================

export default app;
