import { Hono } from "hono";
import { authenticate } from "./auth.js";

const app = new Hono();


// =====================
// GET DELIVERY PARTNERS
// =====================

app.get("/delivery-partners", async (c) => {

  const payload = await authenticate(c);

  console.log("AUTH PAYLOAD:", payload);

  if (!payload) {
    return c.json({
      error: "Unauthorized"
    }, 401);
  }

  const result =
    await c.env.DB.prepare(`
      SELECT
        id,
        name,
        commission_percent,
        is_active,
        created_at
      FROM delivery_partners
      WHERE location_id = ?
      ORDER BY name
    `)
    .bind(
      payload.location_id
    )
    .all();

  console.log(
    "LOCATION:",
    payload.location_id
  );

  console.log(
    "RESULT:",
    result.results
  );

  return c.json({
    success: true,
    partners: result.results || []
  });
});


// =====================
// GET ACTIVE DELIVERY PARTNERS
// =====================

app.get(
  "/delivery-partners/active",
  async (c) => {

    const payload =
      await authenticate(c);

    if (!payload) {
      return c.json({
        error: "Unauthorized"
      }, 401);
    }

    const result =
      await c.env.DB.prepare(`
        SELECT
          id,
          name,
          commission_percent
        FROM delivery_partners
        WHERE location_id = ?
        AND is_active = 1
        ORDER BY name
      `)
      .bind(
        payload.location_id
      )
      .all();

    return c.json({
      success: true,
      partners:
        result.results || []
    });

  }
);


// =====================
// ADD DELIVERY PARTNER
// =====================

app.post(
  "/delivery-partners/add",
  async (c) => {

    const payload =
      await authenticate(c);

    if (!payload) {
      return c.json({
        error: "Unauthorized"
      }, 401);
    }

    let {
      name,
      commission_percent
    } = await c.req.json();

    name =
      (name || "")
        .trim();

    if (!name) {

      return c.json({
        error:
          "Partner name required"
      }, 400);

    }

    commission_percent =
      Number(
        commission_percent || 0
      );

    if (
      isNaN(commission_percent) ||
      commission_percent < 0 ||
      commission_percent > 100
    ) {

      return c.json({
        error:
          "Commission must be between 0 and 100%"
      }, 400);

    }

    const exists =
      await c.env.DB.prepare(`
        SELECT id
        FROM delivery_partners
        WHERE location_id = ?
        AND LOWER(name) = LOWER(?)
        LIMIT 1
      `)
      .bind(
        payload.location_id,
        name
      )
      .first();

    if (exists) {

      return c.json({
        error:
          "Partner already exists"
      }, 400);

    }

    await c.env.DB.prepare(`
      INSERT INTO delivery_partners (
        location_id,
        name,
        commission_percent,
        is_active,
        created_at
      )
      VALUES (
        ?, ?, ?, 1,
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
      commission_percent
    )
    .run();

    return c.json({
      success: true
    });

  }
);


// =====================
// UPDATE DELIVERY PARTNER
// =====================
// Supports:
// 1. Commission-only update
// 2. Name + commission update
// =====================

app.post(
  "/delivery-partners/update",
  async (c) => {

    const payload =
      await authenticate(c);

    if (!payload) {
      return c.json({
        error: "Unauthorized"
      }, 401);
    }

    let {
      id,
      name,
      commission_percent
    } = await c.req.json();


    // ---------------------
    // VALIDATE ID
    // ---------------------

    if (!id) {

      return c.json({
        error:
          "Invalid partner"
      }, 400);

    }


    // ---------------------
    // VALIDATE COMMISSION
    // ---------------------

    if (
      commission_percent !== undefined &&
      commission_percent !== null &&
      commission_percent !== ""
    ) {

      commission_percent =
        Number(
          commission_percent
        );

      if (
        isNaN(commission_percent) ||
        commission_percent < 0 ||
        commission_percent > 100
      ) {

        return c.json({
          error:
            "Commission must be between 0 and 100%"
        }, 400);

      }

    }


    // ---------------------
    // CLEAN NAME IF PROVIDED
    // ---------------------

    if (
      name !== undefined &&
      name !== null
    ) {

      name =
        String(name)
          .trim();

      if (!name) {

        return c.json({
          error:
            "Partner name cannot be empty"
        }, 400);

      }

    }


    // ---------------------
    // CHECK PARTNER EXISTS
    // ---------------------

    const existing =
      await c.env.DB.prepare(`
        SELECT
          id,
          name,
          commission_percent
        FROM delivery_partners
        WHERE id = ?
        AND location_id = ?
        LIMIT 1
      `)
      .bind(
        id,
        payload.location_id
      )
      .first();


    if (!existing) {

      return c.json({
        error:
          "Delivery partner not found"
      }, 404);

    }


    // =================================================
    // UPDATE NAME + COMMISSION
    // =================================================

    if (
      name !== undefined &&
      commission_percent !== undefined
    ) {

      await c.env.DB.prepare(`
        UPDATE delivery_partners
        SET
          name = ?,
          commission_percent = ?
        WHERE id = ?
        AND location_id = ?
      `)
      .bind(
        name,
        commission_percent,
        id,
        payload.location_id
      )
      .run();

    }


    // =================================================
    // UPDATE NAME ONLY
    // =================================================

    else if (
      name !== undefined
    ) {

      await c.env.DB.prepare(`
        UPDATE delivery_partners
        SET
          name = ?
        WHERE id = ?
        AND location_id = ?
      `)
      .bind(
        name,
        id,
        payload.location_id
      )
      .run();

    }


    // =================================================
    // UPDATE COMMISSION ONLY
    // =================================================

    else if (
      commission_percent !== undefined
    ) {

      await c.env.DB.prepare(`
        UPDATE delivery_partners
        SET
          commission_percent = ?
        WHERE id = ?
        AND location_id = ?
      `)
      .bind(
        commission_percent,
        id,
        payload.location_id
      )
      .run();

    }


    // ---------------------
    // NOTHING TO UPDATE
    // ---------------------

    else {

      return c.json({
        error:
          "No changes provided"
      }, 400);

    }


    return c.json({
      success: true
    });

  }
);


// =====================
// DELETE DELIVERY PARTNER
// =====================

app.post(
  "/delivery-partners/delete",
  async (c) => {

    const payload =
      await authenticate(c);

    if (!payload) {
      return c.json({
        error: "Unauthorized"
      }, 401);
    }

    const {
      id
    } = await c.req.json();

    if (!id) {

      return c.json({
        error:
          "Invalid partner"
      }, 400);

    }

    await c.env.DB.prepare(`
      UPDATE delivery_partners
      SET
        is_active = 0
      WHERE id = ?
      AND location_id = ?
    `)
    .bind(
      id,
      payload.location_id
    )
    .run();

    return c.json({
      success: true
    });

  }
);


export default app;
