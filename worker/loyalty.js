export function generateRewardCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "FS-";
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

/* Language Messages */

const MSG = {

  en: {
    noMobile: "Mobile number missing",
    customerNotFound: "Customer not found",
    rewardAvailable: "Reward already available. Please redeem it first.",
    alreadyVisited: "Visit already recorded. Next visit allowed tomorrow.",
    visitRecorded: "Visit recorded! Shawarma progress updated",
    rewardUnlocked: "FREE Shawarma unlocked! Use this code on your next visit.",
  },

  mr: {
    noMobile: "मोबाइल नंबर दिलेला नाही",
    customerNotFound: "ग्राहक सापडला नाही",
    rewardAvailable: "रिवॉर्ड आधी वापरा",
    alreadyVisited: "आजची व्हिजिट आधीच झाली आहे. पुढील व्हिजिट उद्या करता येईल.",
    visitRecorded: "व्हिजिट नोंदवली! शावरमा प्रगती वाढली",
    rewardUnlocked: "अभिनंदन! FREE शावरमा मिळाला. पुढील व्हिजिटमध्ये हा कोड वापरा.",
  }

};


/* Loyalty Processor */

export async function processLoyalty(c, mobile, lang = "en") {

  console.log("🟡 processLoyalty called:", mobile);

  if (!mobile) {
    return {
      success: false,
      message: MSG[lang].noMobile
    };
  }

  const customer = await c.env.DB.prepare(`
    SELECT *
    FROM loyalty_customers
    WHERE mobile = ?
  `).bind(mobile).first();

  if (!customer) {
    return {
      success: false,
      message: MSG[lang].customerNotFound
    };
  }

  if (customer.reward_status === "available") {
    return {
      success: false,
      message: MSG[lang].rewardAvailable
    };
  }

  /* 12 hour eligibility check */

  const eligible = await c.env.DB.prepare(`
    SELECT id
    FROM loyalty_customers
    WHERE id = ?
    AND (
      last_visit_at IS NULL
      OR last_visit_at <= datetime('now', '+5 hours', '+30 minutes', '-12 hours')
    )
  `)
  .bind(customer.id)
  .first();

  if (!eligible) {

    const nextVisit = await c.env.DB.prepare(`
      SELECT datetime(last_visit_at,'+12 hours') AS next_time
      FROM loyalty_customers
      WHERE id = ?
    `)
    .bind(customer.id)
    .first();

    return {
      success: false,
      message: MSG[lang].alreadyVisited,
      next_visit_at: nextVisit?.next_time
    };
  }

  const newVisits = (customer.visits || 0) + 1;

  console.log("🟢 Incrementing visits:", newVisits);

  /* Reward unlock */

  if (newVisits >= 9) {

    let rewardCode;
    let exists;

    do {

      rewardCode = generateRewardCode();

      exists = await c.env.DB.prepare(`
        SELECT id
        FROM loyalty_rewards
        WHERE reward_code = ?
      `)
      .bind(rewardCode)
      .first();

    } while (exists);

    await c.env.DB.prepare(`
      UPDATE loyalty_customers
      SET visits = 0,
          reward_status = 'available',
          reward_code = ?,
          last_visit_at = datetime('now', '+5 hours', '+30 minutes')
      WHERE id = ?
    `)
    .bind(rewardCode, customer.id)
    .run();

    await c.env.DB.prepare(`
      INSERT INTO loyalty_rewards (
        customer_id,
        reward_code,
        status,
        created_at
      )
      VALUES (?, ?, 'active',
        datetime('now', '+5 hours', '+30 minutes')
      )
    `)
    .bind(customer.id, rewardCode)
    .run();

    console.log("🎉 Reward unlocked:", rewardCode);

    return {
      success: true,
      message: MSG[lang].rewardUnlocked,
      reward_code: rewardCode
    };

  }

  /* Normal visit */

  await c.env.DB.prepare(`
    UPDATE loyalty_customers
    SET visits = ?,
        last_visit_at = datetime('now', '+5 hours', '+30 minutes')
    WHERE id = ?
  `)
  .bind(newVisits, customer.id)
  .run();

  console.log("🟢 Visit recorded");

  return {
    success: true,
    message: MSG[lang].visitRecorded,
    visits: newVisits
  };

}
