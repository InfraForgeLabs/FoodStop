export function generateRewardCode(brand_name) {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

  const brandCode = brand_name
    .replace(/[^a-zA-Z]/g, "")
    .substring(0, 3)
    .toUpperCase();

  let code = brandCode + "-";

  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }

  return code;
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
// LOYALTY PROCESSOR (MULTI TENANT)
// =====================
export async function processLoyalty(
  c,
  mobile,
  locationId,
  lang = "en"
) {

  const DB = c.env.DB;

  try {

    // =====================
    // 1️⃣ GET CUSTOMER
    // =====================
    const customer = await DB.prepare(`
      SELECT id, visits, reward_status, points
      FROM loyalty_customers
      WHERE mobile = ? AND location_id = ?
    `)
    .bind(mobile, locationId)
    .first();

    if (!customer) {
      throw new Error("Customer not found");
    }

    // =====================
    // 2️⃣ GET CONFIG
    // =====================
    const config = await DB.prepare(`
      SELECT * FROM loyalty_configs
      WHERE location_id = ?
    `)
    .bind(locationId)
    .first();

    if (!config || !config.enabled) {
      return;
    }

    // =====================
    // 3️⃣ VISIT BASED SYSTEM
    // =====================
    if (config.type === "visit_based") {

      const newVisits = (customer.visits || 0) + 1;
      const target = config.visit_target || 10;

      // 🎯 REWARD HIT
      if (newVisits >= target) {

        // 🔥 get brand name safely
        const location = await DB.prepare(`
          SELECT brand_name FROM locations WHERE id = ?
        `).bind(locationId).first();

        const brandName = location?.brand_name || "FS";

        const code = generateRewardCode(brandName);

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

        return {
          success: true,
          reward_unlocked: true,
          reward_code: code
        };
      }

      // ➕ NORMAL VISIT
      await DB.prepare(`
        UPDATE loyalty_customers
        SET visits = ?,
            last_visit_at = datetime('now','+5 hours','+30 minutes')
        WHERE id = ?
      `)
      .bind(newVisits, customer.id)
      .run();

      return {
        success: true,
        visits: newVisits,
        target
      };
    }

    // =====================
    // 4️⃣ POINTS SYSTEM
    // =====================
    if (config.type === "points") {

      const pointsEarned = Math.floor(
        (config.points_per_order || 0)
      );

      const newPoints = (customer.points || 0) + pointsEarned;

      await DB.prepare(`
        UPDATE loyalty_customers
        SET points = ?
        WHERE id = ?
      `)
      .bind(newPoints, customer.id)
      .run();

      return {
        success: true,
        points_earned: pointsEarned,
        total_points: newPoints
      };
    }

    // =====================
    // 5️⃣ TIER SYSTEM
    // =====================
    if (config.type === "tier") {

      const tiers = await DB.prepare(`
        SELECT *
        FROM loyalty_tiers
        WHERE location_id = ?
        ORDER BY min_points ASC
      `)
      .bind(locationId)
      .all();

      const allTiers = tiers.results || [];

      let newTier = "bronze";

      for (const t of allTiers) {
        if ((customer.points || 0) >= t.min_points) {
          newTier = t.tier_name;
        }
      }

      await DB.prepare(`
        UPDATE loyalty_customers
        SET tier = ?
        WHERE id = ?
      `)
      .bind(newTier, customer.id)
      .run();

      return {
        success: true,
        tier: newTier
      };
    }

    return;

  } catch (err) {

    console.error("PROCESS LOYALTY ERROR:", err);
    throw err;

  }
}
