export async function generateRewardCode(brand_name, DB) {

  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

  let brandCode = brand_name
    .replace(/[^a-zA-Z]/g, "")
    .substring(0, 3)
    .toUpperCase();

  if (brandCode.length < 3) {
    brandCode = (brandCode + "XXX").substring(0, 3);
  }

  while (true) {

    let code = brandCode + "-";

    for (let i = 0; i < 6; i++) {
      code += chars[Math.floor(Math.random() * chars.length)];
    }

    // ✅ CHECK YOUR TABLE
    const existing = await DB.prepare(`
      SELECT id FROM loyalty_rewards WHERE reward_code = ?
    `).bind(code).first();

    if (!existing) {
      return code; // unique
    }
  }
}

// =====================
// MESSAGES (GENERIC)
// =====================
const MSG = {
  en: {
    noMobile: "Mobile number missing",
    customerNotFound: "Customer not found",
    rewardAvailable: "Reward already available. Please redeem it first.",
    alreadyVisited: "Visit already recorded. Try again later.",
    visitRecorded: "Visit recorded!",
    rewardUnlocked: "Reward unlocked! Use this on your next visit.",
  },
  mr: {
    noMobile: "मोबाइल नंबर दिलेला नाही",
    customerNotFound: "ग्राहक सापडला नाही",
    rewardAvailable: "रिवॉर्ड आधी वापरा",
    alreadyVisited: "व्हिजिट आधीच झाली आहे",
    visitRecorded: "व्हिजिट नोंदवली",
    rewardUnlocked: "रिवॉर्ड मिळाला!",
  }
};


// =====================
// LOYALTY PROCESSOR (FINAL PRODUCTION FIXED)
// =====================
export async function processLoyalty(
  c,
  mobile,
  locationId,
  lang = "en"
) {

  const DB = c.env.DB;

  try {

    console.log("🚀 LOYALTY START", { mobile, locationId });

    // =====================
    // 1️⃣ CUSTOMER
    // =====================
    const customer = await DB.prepare(`
      SELECT id, visits, reward_status, reward_code, points, last_visit_at
      FROM loyalty_customers
      WHERE mobile = ? AND location_id = ?
    `)
    .bind(mobile, locationId)
    .first();

    if (!customer){
      console.log("❌ CUSTOMER NOT FOUND");
      throw new Error("Customer not found");
    }

    console.log("👤 CUSTOMER DATA:", customer);

    // =====================
    // 2️⃣ CONFIG
    // =====================
    const config = await DB.prepare(`
      SELECT *
      FROM loyalty_configs
      WHERE location_id = ?
    `)
    .bind(locationId)
    .first();

    if (!config || !config.enabled){
      console.log("⚠️ LOYALTY DISABLED");
      return;
    }

    console.log("⚙️ CONFIG:", config);

    // =====================
    // 🟢 VISIT BASED
    // =====================
    if (config.type === "visit_based") {

      const target = config.visit_target || 10;
      const currentVisits = customer.visits || 0;

      console.log("📊 VISIT STATE:", {
        currentVisits,
        target,
        reward_status: customer.reward_status
      });

      // 🚫 Already has reward
      if (customer.reward_status === "available") {
        console.log("⛔ REWARD ALREADY AVAILABLE");
        return {
          success: true,
          reward_code: customer.reward_code,
          message: "Use your reward first"
        };
      }

      // =====================
      // ⏱️ COOLDOWN (IST SQL BASED)
      // =====================
      const cooldown = await DB.prepare(`
        SELECT 
          CASE 
            WHEN datetime(last_visit_at, '+12 hours') > datetime('now','+5 hours','+30 minutes')
            THEN 1 ELSE 0 
          END as blocked
        FROM loyalty_customers
        WHERE id = ?
      `)
      .bind(customer.id)
      .first();

      if (cooldown?.blocked) {

        console.log("⛔ COOLDOWN BLOCKED");

        return {
          success: false,
          error_code: "VISIT_COOLDOWN",
          message: "Check-in already done. Try again later"
        };
      }

      // =====================
      // ➕ CALCULATE NEW VISIT
      // =====================
      const newVisits = currentVisits + 1;

      console.log("➕ VISIT INCREMENT:", {
        before: currentVisits,
        after: newVisits,
        targetMinus1: target - 1
      });

      // =====================
      // 🎯 REWARD GENERATION
      // =====================
      if (newVisits === target) {

        console.log("🎉 REWARD CONDITION MET!");

        const location = await DB.prepare(`
          SELECT brand_name FROM locations WHERE id = ?
        `)
        .bind(locationId)
        .first();

        const code = await generateRewardCode(
          location?.brand_name || "FS",
          DB
        );

        console.log("🎁 GENERATED CODE:", code);

        // ✅ UPDATE CUSTOMER
        await DB.prepare(`
          UPDATE loyalty_customers
          SET visits = 0,
              reward_status = 'available',
              reward_code = ?,
              last_visit_at = datetime('now','+5 hours','+30 minutes')
          WHERE id = ?
        `)
        .bind(code, customer.id)
        .run();

        console.log("✅ REWARD SAVED IN loyalty_customers");

        // =====================
        // 🧾 INSERT INTO HISTORY
        // =====================
        await DB.prepare(`
          INSERT INTO loyalty_rewards (
            customer_id,
            reward_code,
            status,
            created_at
          )
          VALUES (?, ?, 'active', datetime('now','+5 hours','+30 minutes'))
        `)
        .bind(customer.id, code)
        .run();

        console.log("🧾 REWARD INSERTED INTO loyalty_rewards");

        return {
          success: true,
          reward_ready: true,
          reward_code: code,
          visits: target,
          use_next_visit: false
        };
      }

      // =====================
      // ➕ NORMAL VISIT UPDATE
      // =====================
      console.log("➡️ NORMAL VISIT UPDATE");

      await DB.prepare(`
        UPDATE loyalty_customers
        SET visits = ?,
            last_visit_at = datetime('now','+5 hours','+30 minutes')
        WHERE id = ?
      `)
      .bind(newVisits, customer.id)
      .run();

      console.log("✅ VISIT UPDATED:", newVisits);

      return {
        success: true,
        visits: newVisits,
        target
      };
    }

    // =====================
    // 🔵 POINTS BASED
    // =====================
    if (config.type === "points_based") {

      console.log("💰 POINTS FLOW");

      const earn = Number(config.points_per_order || 10);
      const required = config.visit_target || 50;

      const newPoints = (customer.points || 0) + earn;

      console.log("💰 POINT UPDATE:", {
        old: customer.points,
        new: newPoints
      });

      await DB.prepare(`
        UPDATE loyalty_customers
        SET points = ?,
            last_visit_at = datetime('now','+5 hours','+30 minutes')
        WHERE id = ?
      `)
      .bind(newPoints, customer.id)
      .run();

      return {
        success: true,
        points_earned: earn,
        total_points: newPoints,
        required_points: required,
        can_redeem: newPoints >= required
      };
    }

  } catch (err) {
    console.error("💥 LOYALTY ERROR:", err);
    throw err;
  }
}

// =====================
// REDEEM POINTS
// OPTIMIZED
// =====================
export async function redeemPoints(c, mobile, locationId) {

  const DB = c.env.DB;

  try {

    // =====================
    // 1️⃣ GET CUSTOMER + CONFIG
    // =====================
    // Single query instead of:
    // - customer query
    // - config query
    const data = await DB.prepare(`
      SELECT
        lc.id AS customer_id,
        lc.points,
        lc.last_redeemed_at,

        cfg.visit_target,
        cfg.reward_item_price,
        cfg.enabled,
        cfg.type

      FROM loyalty_customers lc

      LEFT JOIN loyalty_configs cfg
        ON cfg.location_id = lc.location_id

      WHERE lc.mobile = ?
        AND lc.location_id = ?

      LIMIT 1
    `)
    .bind(mobile, locationId)
    .first();

    // =====================
    // ❌ CUSTOMER NOT FOUND
    // =====================
    if (!data) {

      return {
        success: false,
        message: "Customer not found"
      };

    }

    // =====================
    // ❌ LOYALTY DISABLED / CONFIG MISSING
    // =====================
    if (!data.enabled) {

      return {
        success: false,
        message: "Loyalty program is not available"
      };

    }

    // =====================
    // ❌ NOT POINTS BASED
    // =====================
    if (data.type !== "points_based") {

      return {
        success: false,
        message: "Points redemption is not available"
      };

    }

    const required =
      Number(data.visit_target || 50);

    const discountValue =
      Number(data.reward_item_price || 50);

    const currentPoints =
      Number(data.points || 0);

    // =====================
    // ❌ NOT ENOUGH POINTS
    // =====================
    if (currentPoints < required) {

      return {
        success: false,
        message: "Not enough points"
      };

    }

    // =====================
    // ⏱️ COOLDOWN
    // =====================
    // No additional DB query needed.
    if (data.last_redeemed_at) {

      const lastRedeemed =
        new Date(
          data.last_redeemed_at + "Z"
        );

      // If your database datetime is already
      // stored in ISO UTC format, remove the
      // manual timezone handling and adjust accordingly.

      const nextRedeemTime =
        new Date(
          lastRedeemed.getTime() +
          12 * 60 * 60 * 1000
        );

      const now = new Date();

      if (nextRedeemTime > now) {

        const formattedTime =
          nextRedeemTime.toLocaleString(
            "en-IN",
            {
              timeZone: "Asia/Kolkata",
              day: "2-digit",
              month: "short",
              hour: "2-digit",
              minute: "2-digit",
              hour12: true
            }
          );

        return {
          success: false,
          error_code: "COOLDOWN_ACTIVE",
          message:
            `🎁 You can redeem points after\n\n` +
            `⏱️ ${formattedTime}`
        };

      }

    }

    // =====================
    // 2️⃣ ATOMIC POINT DEDUCTION
    // =====================
    // Recheck points in UPDATE itself.
    // This prevents two simultaneous requests
    // from redeeming the same points.
    const update = await DB.prepare(`
      UPDATE loyalty_customers

      SET
        points = points - ?,
        last_redeemed_at =
          datetime(
            'now',
            '+5 hours',
            '+30 minutes'
          )

      WHERE id = ?
        AND points >= ?
    `)
    .bind(
      required,
      data.customer_id,
      required
    )
    .run();

    // =====================
    // ❌ UPDATE FAILED
    // =====================
    if (!update.meta?.changes) {

      return {
        success: false,
        message: "Points redemption failed"
      };

    }

    // =====================
    // ✅ SUCCESS
    // =====================
    return {
      success: true,
      redeemed: true,

      points_redeemed: required,

      remaining_points:
        currentPoints - required,

      discount_value:
        discountValue
    };

  } catch (err) {

    console.error(
      "REDEEM POINTS ERROR:",
      err
    );

    return {
      success: false,
      message: "Server error"
    };

  }

}

// =====================
// GENERATE DAILY PIN
// =====================
async function generateDailyPin(locationSecret) {

  // Get current date in IST
  const today = new Intl.DateTimeFormat(
    "en-CA",
    {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }
  ).format(new Date());

  // Create data to hash
  const data = new TextEncoder().encode(
    `${locationSecret}${today}`
  );

  // SHA-256
  const hashBuffer =
    await crypto.subtle.digest(
      "SHA-256",
      data
    );

  // Convert hash bytes directly
  const hashHex = [...new Uint8Array(hashBuffer)]
    .map(byte =>
      byte.toString(16).padStart(2, "0")
    )
    .join("");

  // Extract digits and return 4-digit PIN
  return hashHex
    .replace(/\D/g, "")
    .slice(0, 4);
}
