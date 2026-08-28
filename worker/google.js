// ============================================================
// GOOGLE BUSINESS PROFILE - GROWTH
// ============================================================
//
// Routes:
//
// GET  /admin/growth/google/connect
// GET  /admin/growth/google/callback
// GET  /admin/growth/google/status
// POST /admin/growth/google/disconnect
//
// GET  /admin/growth/google/accounts
// GET  /admin/growth/google/locations
// POST /admin/growth/google/location/select
//
// POST /admin/growth/google/sync
//
// GET  /admin/growth/google/profile
// GET  /admin/growth/google/reviews
// GET  /admin/growth/google/reviews/:reviewId
// GET  /admin/growth/google/performance
// GET  /admin/growth/google/search-keywords
//
// ============================================================

import { Hono } from "hono";

import { authenticate } from "./auth.js";

const app = new Hono();


// ============================================================
// GOOGLE API URLS
// ============================================================

const GOOGLE_AUTH_URL =
  "https://accounts.google.com/o/oauth2/v2/auth";

const GOOGLE_TOKEN_URL =
  "https://oauth2.googleapis.com/token";

const GOOGLE_ACCOUNT_API =
  "https://mybusinessaccountmanagement.googleapis.com/v1";

const GOOGLE_BUSINESS_API =
  "https://mybusinessbusinessinformation.googleapis.com/v1";

const GOOGLE_REVIEW_API =
  "https://mybusiness.googleapis.com/v4";

const GOOGLE_PERFORMANCE_API =
  "https://businessprofileperformance.googleapis.com/v1";

const GOOGLE_SCOPE =
  "https://www.googleapis.com/auth/business.manage";


// ============================================================
// HELPERS
// ============================================================

function nowIso() {

  return new Date().toISOString();

}


function jsonError(
  message,
  status = 400
) {

  return new Response(
    JSON.stringify({
      success: false,
      error: message
    }),
    {
      status,
      headers: {
        "Content-Type":
          "application/json"
      }
    }
  );

}


function config(c) {

  return {

    clientId:
      c.env.GOOGLE_CLIENT_ID,

    clientSecret:
      c.env.GOOGLE_CLIENT_SECRET,

    redirectUri:
      c.env.GOOGLE_REDIRECT_URI,

    stateSecret:
      c.env.GOOGLE_STATE_SECRET,

    frontendUrl:
      c.env.GOOGLE_FRONTEND_URL ||
      "https://foodstop.infraforgelabs.in"

  };

}


// ============================================================
// BASE64 / STATE
// ============================================================

function base64UrlEncode(
  bytes
) {

  let binary = "";

  for (
    const byte of bytes
  ) {

    binary += String.fromCharCode(
      byte
    );

  }

  return btoa(binary)
    .replace(
      /\+/g,
      "-"
    )
    .replace(
      /\//g,
      "_"
    )
    .replace(
      /=+$/,
      ""
    );

}


function base64UrlDecode(
  value
) {

  const padded =
    value
      .replace(
        /-/g,
        "+"
      )
      .replace(
        /_/g,
        "/"
      )
      .padEnd(
        value.length +
        (
          4 -
          value.length % 4
        ) % 4,
        "="
      );

  const binary =
    atob(
      padded
    );

  const bytes =
    new Uint8Array(
      binary.length
    );

  for (
    let i = 0;
    i < binary.length;
    i++
  ) {

    bytes[i] =
      binary.charCodeAt(i);

  }

  return bytes;

}


async function hmacSign(
  value,
  secret
) {

  const encoder =
    new TextEncoder();

  const key =
    await crypto.subtle.importKey(
      "raw",
      encoder.encode(
        secret
      ),
      {
        name:
          "HMAC",

        hash:
          "SHA-256"
      },
      false,
      [
        "sign"
      ]
    );

  const signature =
    await crypto.subtle.sign(
      "HMAC",
      key,
      encoder.encode(
        value
      )
    );

  return base64UrlEncode(
    new Uint8Array(
      signature
    )
  );

}


async function createOAuthState(
  locationId,
  secret
) {

  const payload = {

    location_id:
      Number(
        locationId
      ),

    issued_at:
      Date.now(),

    nonce:
      crypto.randomUUID()

  };

  const encoded =
    base64UrlEncode(
      new TextEncoder()
        .encode(
          JSON.stringify(
            payload
          )
        )
    );

  const signature =
    await hmacSign(
      encoded,
      secret
    );

  return (
    encoded +
    "." +
    signature
  );

}


async function verifyOAuthState(
  state,
  secret
) {

  if (
    !state ||
    !secret
  ) {

    return null;

  }

  const parts =
    state.split(
      "."
    );

  if (
    parts.length !== 2
  ) {

    return null;

  }

  const encoded =
    parts[0];

  const signature =
    parts[1];

  const expected =
    await hmacSign(
      encoded,
      secret
    );

  if (
    expected !==
    signature
  ) {

    return null;

  }

  try {

    const payload =
      JSON.parse(
        new TextDecoder()
          .decode(
            base64UrlDecode(
              encoded
            )
          )
      );

    if (
      !payload.location_id ||
      !payload.issued_at
    ) {

      return null;

    }

    if (
      Date.now() -
      Number(
        payload.issued_at
      ) >
      10 *
      60 *
      1000
    ) {

      return null;

    }

    return payload;

  } catch {

    return null;

  }

}


// ============================================================
// GOOGLE FETCH
// ============================================================

async function googleFetch(
  url,
  accessToken,
  options = {}
) {

  const headers = {

    Accept:
      "application/json",

    ...(options.headers || {}),

    Authorization:
      `Bearer ${accessToken}`

  };

  const response =
    await fetch(
      url,
      {
        ...options,
        headers
      }
    );

  let data = null;

  try {

    data =
      await response.json();

  } catch {

    data = null;

  }

  if (
    !response.ok
  ) {

    const message =
      data?.error?.message ||
      data?.error_description ||
      data?.error ||
      `Google API request failed (${response.status})`;

    const error =
      new Error(
        message
      );

    error.status =
      response.status;

    error.google =
      data;

    throw error;

  }

  return data;

}


// ============================================================
// CONNECTION
// ============================================================

async function getConnection(
  DB,
  locationId
) {

  return DB.prepare(`
    SELECT
      id,
      location_id,
      google_account_id,
      google_location_id,
      google_location_name,
      access_token,
      refresh_token,
      token_expires_at,
      scopes,
      status,
      last_sync_at,
      last_error,
      created_at,
      updated_at
    FROM google_business_connections
    WHERE location_id = ?
    LIMIT 1
  `)
  .bind(
    locationId
  )
  .first();

}


// ============================================================
// REFRESH TOKEN
// ============================================================

async function refreshAccessToken(
  c,
  connection
) {

  if (
    !connection?.refresh_token
  ) {

    throw new Error(
      "Google refresh token is missing"
    );

  }

  const google =
    config(c);

  const body =
    new URLSearchParams();

  body.set(
    "client_id",
    google.clientId
  );

  body.set(
    "client_secret",
    google.clientSecret
  );

  body.set(
    "refresh_token",
    connection.refresh_token
  );

  body.set(
    "grant_type",
    "refresh_token"
  );

  const response =
    await fetch(
      GOOGLE_TOKEN_URL,
      {
        method:
          "POST",

        headers: {
          "Content-Type":
            "application/x-www-form-urlencoded"
        },

        body
      }
    );

  const data =
    await response.json();

  if (
    !response.ok
  ) {

    throw new Error(
      data?.error_description ||
      data?.error ||
      "Unable to refresh Google token"
    );

  }

  const expiresIn =
    Number(
      data.expires_in ||
      3600
    );

  const expiresAt =
    new Date(
      Date.now() +
      expiresIn *
      1000
    ).toISOString();

  await c.env.DB.prepare(`
    UPDATE google_business_connections
    SET
      access_token = ?,
      token_expires_at = ?,
      status = 'connected',
      last_error = NULL,
      updated_at = ?
    WHERE location_id = ?
  `)
  .bind(
    data.access_token,
    expiresAt,
    nowIso(),
    connection.location_id
  )
  .run();

  return data.access_token;

}


async function getAccessToken(
  c,
  connection
) {

  if (
    !connection
  ) {

    throw new Error(
      "Google Business Profile is not connected"
    );

  }

  const expiresAt =
    connection.token_expires_at
      ? new Date(
          connection.token_expires_at
        ).getTime()
      : 0;

  if (
    connection.access_token &&
    expiresAt >
      Date.now() +
      60 *
      1000
  ) {

    return connection.access_token;

  }

  return refreshAccessToken(
    c,
    connection
  );

}

// ============================================================
// GOOGLE OAUTH — CONNECT
// ============================================================

app.get(
  "/admin/growth/google/connect",
  async (c) => {

    try {

      // ========================================================
      // AUTHENTICATION
      // ========================================================

      const payload =
        await authenticate(c);


      if (
        !payload ||
        !payload.location_id
      ) {

        return c.json(
          {
            success:
              false,

            error:
              "Unauthorized"
          },
          401
        );

      }


      // ========================================================
      // GOOGLE CONFIG
      // ========================================================

      const google =
        config(c);


      if (!google.clientId) {

        console.error(
          "[GOOGLE] GOOGLE_CLIENT_ID missing"
        );

        return c.json(
          {
            success:
              false,

            error:
              "GOOGLE_CLIENT_ID is not configured."
          },
          500
        );

      }


      if (!google.clientSecret) {

        console.error(
          "[GOOGLE] GOOGLE_CLIENT_SECRET missing"
        );

        return c.json(
          {
            success:
              false,

            error:
              "GOOGLE_CLIENT_SECRET is not configured."
          },
          500
        );

      }


      if (!google.stateSecret) {

        console.error(
          "[GOOGLE] GOOGLE_STATE_SECRET missing"
        );

        return c.json(
          {
            success:
              false,

            error:
              "GOOGLE_STATE_SECRET is not configured."
          },
          500
        );

      }


      // ========================================================
      // REDIRECT URI
      // ========================================================

      const redirectUri =
        google.redirectUri ||
        `${new URL(
          c.req.url
        ).origin}/admin/growth/google/callback`;


      console.log(
        "[GOOGLE] OAuth redirect URI",
        {
          redirect_uri:
            redirectUri
        }
      );


      // ========================================================
      // SIGNED OAUTH STATE
      // ========================================================

      const state =
        await createOAuthState(
          payload.location_id,
          google.stateSecret
        );


      // ========================================================
      // GOOGLE OAUTH PARAMETERS
      // ========================================================

      const params =
        new URLSearchParams({

          client_id:
            google.clientId,

          redirect_uri:
            redirectUri,

          response_type:
            "code",

          access_type:
            "offline",

          prompt:
            "consent",

          include_granted_scopes:
            "true",

          scope:
            [
              "openid",
              "email",
              "profile",
              GOOGLE_SCOPE
            ].join(" "),

          state

        });


      // ========================================================
      // GOOGLE AUTHORIZATION URL
      // ========================================================

      const authorizationUrl =
        `${GOOGLE_AUTH_URL}?${params.toString()}`;


      console.log(
        "[GOOGLE] Starting OAuth",
        {
          location_id:
            payload.location_id
        }
      );


      // ========================================================
      // IMPORTANT
      //
      // DO NOT REDIRECT HERE.
      //
      // The frontend expects JSON and opens Google OAuth
      // in a popup.
      // ========================================================

      return c.json({

        success:
          true,

        authorization_url:
          authorizationUrl,

        redirect_uri:
          redirectUri

      });


    } catch (err) {

      console.error(
        "[GOOGLE] CONNECT ERROR",
        {
          message:
            err?.message,

          stack:
            err?.stack
        }
      );


      return c.json(
        {
          success:
            false,

          error:
            err?.message ||
            "Unable to start Google connection."
        },
        500
      );

    }

  }
);

// ============================================================
// CALLBACK
// ============================================================

app.get(
  "/admin/growth/google/callback",
  async (c) => {

    try {

      const code =
        c.req.query("code");

      const state =
        c.req.query("state");

      const oauthError =
        c.req.query("error");

      const oauthErrorDescription =
        c.req.query(
          "error_description"
        );


      /*
       * Google cancelled / rejected OAuth
       */

      if (
        oauthError
      ) {

        console.error(
          "[GOOGLE] OAuth rejected:",
          oauthError,
          oauthErrorDescription
        );

        return new Response(
          `
<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <title>Google Connection Cancelled</title>
</head>

<body style="
  font-family:Arial,sans-serif;
  padding:40px;
  background:#111;
  color:#fff;
">

  <h2>
    Google connection cancelled
  </h2>

  <p>
    ${oauthErrorDescription ||
      oauthError}
  </p>

  <script>

    if (
      window.opener &&
      !window.opener.closed
    ) {

      window.opener.postMessage(

        {
          type:
            "FOODSTOP_GOOGLE_OAUTH_ERROR",

          error:
            ${JSON.stringify(
              oauthErrorDescription ||
              oauthError
            )}

        },

        "https://foodstop.infraforgelabs.in"

      );

    }

  </script>

</body>
</html>
          `,
          {
            status: 400,
            headers: {
              "Content-Type":
                "text/html; charset=utf-8"
            }
          }
        );

      }


      if (
        !code
      ) {

        return c.text(
          "Google authorization code missing.",
          400
        );

      }


      if (
        !state
      ) {

        return c.text(
          "Google OAuth state missing.",
          400
        );

      }


      /*
       * SECURITY:
       *
       * Verify the signed state and recover
       * the FoodStop location_id.
       */

      const google =
        config(c);


      const oauthState =
        await verifyOAuthState(
          state,
          google.stateSecret
        );


      if (
        !oauthState
      ) {

        return c.text(
          "Invalid or expired Google OAuth state.",
          400
        );

      }


      const locationId =
        Number(
          oauthState.location_id
        );


      if (
        !locationId
      ) {

        return c.text(
          "Invalid FoodStop location.",
          400
        );

      }


      /*
       * Exchange authorization code
       * for Google tokens.
       */

      const redirectUri =
        google.redirectUri ||
        `${new URL(
          c.req.url
        ).origin}/admin/growth/google/callback`;


      const tokenResponse =
        await fetch(
          GOOGLE_TOKEN_URL,
          {

            method:
              "POST",

            headers: {

              "Content-Type":
                "application/x-www-form-urlencoded"

            },

            body:
              new URLSearchParams({

                client_id:
                  google.clientId,

                client_secret:
                  google.clientSecret,

                code,

                grant_type:
                  "authorization_code",

                redirect_uri:
                  redirectUri

              })

          }
        );


      let tokens =
        null;


      try {

        tokens =
          await tokenResponse.json();

      } catch {

        tokens =
          null;

      }


      if (
        !tokenResponse.ok
      ) {

        console.error(
          "[GOOGLE] Token exchange failed:",
          tokens
        );

        throw new Error(

          tokens?.error_description ||
          tokens?.error ||
          `Google token exchange failed (${tokenResponse.status})`

        );

      }


      if (
        !tokens?.access_token
      ) {

        throw new Error(
          "Google did not return an access token."
        );

      }


      /*
       * Google access tokens are normally
       * short-lived.
       */

      const expiresIn =
        Number(
          tokens.expires_in ||
          3600
        );


      const expiresAt =
        new Date(
          Date.now() +
          expiresIn * 1000
        ).toISOString();


      const refreshToken =
        tokens.refresh_token ||
        null;


      const scopes =
        tokens.scope ||
        GOOGLE_SCOPE;


      /*
       * Check for an existing connection.
       *
       * We preserve the existing refresh token
       * if Google doesn't send a new one.
       */

      const existing =
        await getConnection(
          c.env.DB,
          locationId
        );


      const storedRefreshToken =
        refreshToken ||
        existing?.refresh_token ||
        null;


      /*
       * UPSERT CONNECTION
       */

      if (
        existing
      ) {

        await c.env.DB.prepare(`
          UPDATE google_business_connections

          SET
            access_token = ?,
            refresh_token = ?,
            token_expires_at = ?,
            scopes = ?,
            status = 'connected',
            last_error = NULL,
            updated_at = ?

          WHERE location_id = ?
        `)
        .bind(

          tokens.access_token,

          storedRefreshToken,

          expiresAt,

          scopes,

          nowIso(),

          locationId

        )
        .run();


      } else {

        await c.env.DB.prepare(`
          INSERT INTO google_business_connections (
            location_id,
            google_account_id,
            google_location_id,
            google_location_name,
            access_token,
            refresh_token,
            token_expires_at,
            scopes,
            status,
            last_sync_at,
            last_error,
            created_at,
            updated_at
          )

          VALUES (
            ?,
            NULL,
            NULL,
            NULL,
            ?,
            ?,
            ?,
            ?,
            'connected',
            NULL,
            NULL,
            ?,
            ?
          )
        `)
        .bind(

          locationId,

          tokens.access_token,

          storedRefreshToken,

          expiresAt,

          scopes,

          nowIso(),

          nowIso()

        )
        .run();

      }


      console.log(
        "[GOOGLE] OAuth connection saved",
        {
          location_id:
            locationId,

          has_refresh_token:
            Boolean(
              storedRefreshToken
            ),

          expires_at:
            expiresAt
        }
      );


      /*
       * IMPORTANT:
       *
       * This is a popup callback.
       *
       * Tell the original FoodStop Growth
       * window that OAuth succeeded.
       */

      const frontendUrl =
        google.frontendUrl ||
        "https://foodstop.infraforgelabs.in";


      return new Response(
        `
<!doctype html>

<html>

<head>

  <meta charset="utf-8">

  <title>
    Google Connected
  </title>

</head>

<body style="
  font-family:Arial,sans-serif;
  padding:40px;
  background:#111;
  color:#fff;
">

  <h2>
    Google Business Profile connected ✓
  </h2>

  <p>
    You can close this window and return to FoodStop.
  </p>

  <script>

    try {

      if (
        window.opener &&
        !window.opener.closed
      ) {

        window.opener.postMessage(

          {
            type:
              "FOODSTOP_GOOGLE_CONNECTED"
          },

          ${JSON.stringify(frontendUrl)}

        );

      }

    } catch (error) {

      console.error(
        error
      );

    }

  </script>

</body>

</html>
        `,
        {
          status: 200,
          headers: {
            "Content-Type":
              "text/html; charset=utf-8"
          }
        }
      );


    } catch (err) {

      console.error(
        "[GOOGLE] CALLBACK ERROR",
        err
      );


      return new Response(
        `
<!doctype html>

<html>

<head>

  <meta charset="utf-8">

  <title>
    Google Connection Failed
  </title>

</head>

<body style="
  font-family:Arial,sans-serif;
  padding:40px;
  background:#111;
  color:#fff;
">

  <h2>
    Google connection failed
  </h2>

  <p>
    ${String(
      err?.message ||
      "Unable to connect Google."
    )}
  </p>

  <script>

    if (
      window.opener &&
      !window.opener.closed
    ) {

      window.opener.postMessage(

        {
          type:
            "FOODSTOP_GOOGLE_OAUTH_ERROR",

          error:
            ${JSON.stringify(
              err?.message ||
              "Unable to connect Google."
            )}

        },

        "https://foodstop.infraforgelabs.in"

      );

    }

  </script>

</body>

</html>
        `,
        {
          status: 500,
          headers: {
            "Content-Type":
              "text/html; charset=utf-8"
          }
        }
      );

    }

  }
);

// ============================================================
// STATUS
// ============================================================

app.get(
  "/admin/growth/google/status",
  async c => {

    const payload =
      await authenticate(c);

    if (
      !payload?.location_id
    ) {

      return jsonError(
        "Unauthorized",
        401
      );

    }

    try {

      const connection =
        await getConnection(
          c.env.DB,
          payload.location_id
        );

      if (
        !connection
      ) {

        return c.json({

          success:
            true,

          connected:
            false,

          selected:
            false

        });

      }

      return c.json({

        success:
          true,

        connected:
          connection.status ===
          "connected",

        selected:
          !!connection.google_location_id,

        google_account_id:
          connection.google_account_id,

        google_location_id:
          connection.google_location_id,

        google_location_name:
          connection.google_location_name,

        last_sync_at:
          connection.last_sync_at,

        last_error:
          connection.last_error

      });

    } catch (err) {

      console.error(
        "[GOOGLE] STATUS ERROR",
        err
      );

      return jsonError(
        "Failed to load Google connection",
        500
      );

    }

  }
);


// ============================================================
// DISCONNECT
// ============================================================

app.post(
  "/admin/growth/google/disconnect",
  async c => {

    const payload =
      await authenticate(c);

    if (
      !payload?.location_id
    ) {

      return jsonError(
        "Unauthorized",
        401
      );

    }

    try {

      const connection =
        await getConnection(
          c.env.DB,
          payload.location_id
        );

      if (
        connection?.access_token
      ) {

        try {

          await fetch(
            `https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(
              connection.access_token
            )}`,
            {
              method:
                "POST"
            }
          );

        } catch {

          // Local disconnect still proceeds.
        }

      }

      await c.env.DB.prepare(`
        DELETE FROM google_business_connections
        WHERE location_id = ?
      `)
      .bind(
        payload.location_id
      )
      .run();

      return c.json({

        success:
          true,

        disconnected:
          true

      });

    } catch (err) {

      console.error(
        "[GOOGLE] DISCONNECT ERROR",
        err
      );

      return jsonError(
        "Failed to disconnect Google",
        500
      );

    }

  }
);


// ============================================================
// ACCOUNTS
// ============================================================

app.get(
  "/admin/growth/google/accounts",
  async c => {

    const payload =
      await authenticate(c);

    if (
      !payload?.location_id
    ) {

      return jsonError(
        "Unauthorized",
        401
      );

    }

    try {

      const connection =
        await getConnection(
          c.env.DB,
          payload.location_id
        );

      const accessToken =
        await getAccessToken(
          c,
          connection
        );

      const data =
        await googleFetch(
          `${GOOGLE_ACCOUNT_API}/accounts`,
          accessToken
        );

      const accounts =
        (
          data?.accounts ||
          []
        ).map(
          account => ({

            name:
              account.name ||
              null,

            accountName:
              account.accountName ||
              null,

            type:
              account.type ||
              null,

            role:
              account.role ||
              null,

            permissionLevel:
              account.permissionLevel ||
              null

          })
        );

      return c.json({

        success:
          true,

        accounts

      });

    } catch (err) {

      console.error(
        "[GOOGLE] ACCOUNTS ERROR",
        err
      );

      return jsonError(
        err?.message ||
        "Failed to load Google accounts",
        err?.status === 401
          ? 401
          : 500
      );

    }

  }
);


// ============================================================
// LOCATIONS
// ============================================================

app.get(
  "/admin/growth/google/locations",
  async c => {

    const payload =
      await authenticate(c);

    if (
      !payload?.location_id
    ) {

      return jsonError(
        "Unauthorized",
        401
      );

    }

    try {

      const connection =
        await getConnection(
          c.env.DB,
          payload.location_id
        );

      const accessToken =
        await getAccessToken(
          c,
          connection
        );

      const requestedAccount =
        c.req.query(
          "account"
        );

      const account =
        requestedAccount ||
        connection.google_account_id;

      if (
        !account
      ) {

        return jsonError(
          "Google account is not selected",
          400
        );

      }

      const accountPath =
        account.startsWith(
          "accounts/"
        )
          ? account
          : `accounts/${account}`;

      const readMask = [
        "name",
        "title",
        "storefrontAddress",
        "phoneNumbers",
        "websiteUri",
        "categories",
        "regularHours",
        "specialHours",
        "metadata",
        "profile"
      ].join(",");

      const url =
        `${GOOGLE_BUSINESS_API}/${accountPath}/locations` +
        `?readMask=${encodeURIComponent(
          readMask
        )}`;

      const data =
        await googleFetch(
          url,
          accessToken
        );

      const locations =
        (
          data?.locations ||
          []
        ).map(
          location => ({

            name:
              location.name ||
              null,

            location_id:
              String(
                location.name ||
                ""
              ).split(
                "/"
              ).pop(),

            title:
              location.title ||
              null,

            address:
              location.storefrontAddress ||
              null,

            phone:
              location.phoneNumbers ||
              null,

            website:
              location.websiteUri ||
              null,

            categories:
              location.categories ||
              null,

            regular_hours:
              location.regularHours ||
              null,

            metadata:
              location.metadata ||
              null

          })
        );

      return c.json({

        success:
          true,

        account:
          accountPath,

        locations

      });

    } catch (err) {

      console.error(
        "[GOOGLE] LOCATIONS ERROR",
        err
      );

      return jsonError(
        err?.message ||
        "Failed to load Google locations",
        err?.status === 401
          ? 401
          : 500
      );

    }

  }
);


// ============================================================
// SELECT LOCATION
// ============================================================

app.post(
  "/admin/growth/google/location/select",
  async c => {

    const payload =
      await authenticate(c);

    if (
      !payload?.location_id
    ) {

      return jsonError(
        "Unauthorized",
        401
      );

    }

    let body = {};

    try {

      body =
        await c.req.json();

    } catch {

      body = {};

    }

    const googleLocationId =
      String(
        body.google_location_id ||
        body.location_id ||
        ""
      ).trim();

    const googleAccountId =
      String(
        body.google_account_id ||
        body.account_id ||
        ""
      ).trim();

    const googleLocationName =
      String(
        body.google_location_name ||
        body.name ||
        ""
      ).trim();

    if (
      !googleLocationId
    ) {

      return jsonError(
        "google_location_id is required",
        400
      );

    }

    try {

      const connection =
        await getConnection(
          c.env.DB,
          payload.location_id
        );

      if (
        !connection
      ) {

        return jsonError(
          "Google Business Profile is not connected",
          404
        );

      }

      const normalizedLocation =
        googleLocationId.startsWith(
          "locations/"
        )
          ? googleLocationId
          : `locations/${googleLocationId}`;

      const normalizedAccount =
        googleAccountId
          ? (
              googleAccountId.startsWith(
                "accounts/"
              )
                ? googleAccountId
                : `accounts/${googleAccountId}`
            )
          : (
              connection.google_account_id ||
              null
            );

      await c.env.DB.prepare(`
        UPDATE google_business_connections
        SET
          google_account_id = ?,
          google_location_id = ?,
          google_location_name = ?,
          updated_at = ?
        WHERE location_id = ?
      `)
      .bind(
        normalizedAccount,
        normalizedLocation,
        googleLocationName ||
          connection.google_location_name ||
          null,
        nowIso(),
        payload.location_id
      )
      .run();

      return c.json({

        success:
          true,

        selected: {

          google_account_id:
            normalizedAccount,

          google_location_id:
            normalizedLocation,

          google_location_name:
            googleLocationName ||
            connection.google_location_name ||
            null

        }

      });

    } catch (err) {

      console.error(
        "[GOOGLE] SELECT LOCATION ERROR",
        err
      );

      return jsonError(
        "Failed to select Google location",
        500
      );

    }

  }
);


// ============================================================
// PROFILE
// ============================================================

async function fetchGoogleProfile(
  c,
  connection
) {

  const accessToken =
    await getAccessToken(
      c,
      connection
    );

  if (
    !connection.google_location_id
  ) {

    throw new Error(
      "Google Business Profile location is not selected"
    );

  }

  const locationName =
    connection.google_location_id.startsWith(
      "locations/"
    )
      ? connection.google_location_id
      : `locations/${connection.google_location_id}`;

  const readMask = [
    "name",
    "title",
    "storefrontAddress",
    "phoneNumbers",
    "websiteUri",
    "categories",
    "regularHours",
    "specialHours",
    "metadata",
    "profile"
  ].join(",");

  return googleFetch(
    `${GOOGLE_BUSINESS_API}/${locationName}` +
    `?readMask=${encodeURIComponent(
      readMask
    )}`,
    accessToken
  );

}


app.get(
  "/admin/growth/google/profile",
  async c => {

    const payload =
      await authenticate(c);

    if (
      !payload?.location_id
    ) {

      return jsonError(
        "Unauthorized",
        401
      );

    }

    try {

      const connection =
        await getConnection(
          c.env.DB,
          payload.location_id
        );

      if (
        !connection
      ) {

        return jsonError(
          "Google Business Profile is not connected",
          404
        );

      }

      const profile =
        await fetchGoogleProfile(
          c,
          connection
        );

      return c.json({

        success:
          true,

        profile

      });

    } catch (err) {

      console.error(
        "[GOOGLE] PROFILE ERROR",
        err
      );

      return jsonError(
        err?.message ||
        "Failed to load Google profile",
        err?.status === 401
          ? 401
          : 500
      );

    }

  }
);


// ============================================================
// REVIEWS
// ============================================================

async function fetchGoogleReviews(
  c,
  connection,
  reviewId = null
) {

  const accessToken =
    await getAccessToken(
      c,
      connection
    );

  if (
    !connection.google_account_id ||
    !connection.google_location_id
  ) {

    throw new Error(
      "Google account/location is not selected"
    );

  }

  const accountId =
    connection.google_account_id.replace(
      /^accounts\//,
      ""
    );

  const locationId =
    connection.google_location_id.replace(
      /^locations\//,
      ""
    );

  let url =
    `${GOOGLE_REVIEW_API}/accounts/${accountId}` +
    `/locations/${locationId}/reviews`;

  if (
    reviewId
  ) {

    url +=
      `/${encodeURIComponent(
        reviewId
      )}`;

  }

  return googleFetch(
    url,
    accessToken
  );

}


function ratingNumber(
  value
) {

  switch (
    String(
      value || ""
    ).toUpperCase()
  ) {

    case "FIVE":
      return 5;

    case "FOUR":
      return 4;

    case "THREE":
      return 3;

    case "TWO":
      return 2;

    case "ONE":
      return 1;

    default:
      return null;

  }

}


app.get(
  "/admin/growth/google/reviews",
  async c => {

    const payload =
      await authenticate(c);

    if (
      !payload?.location_id
    ) {

      return jsonError(
        "Unauthorized",
        401
      );

    }

    try {

      const connection =
        await getConnection(
          c.env.DB,
          payload.location_id
        );

      if (
        !connection
      ) {

        return jsonError(
          "Google Business Profile is not connected",
          404
        );

      }

      const data =
        await fetchGoogleReviews(
          c,
          connection
        );

      const reviews =
        data?.reviews ||
        [];

      let totalStars =
        0;

      let rated =
        0;

      let answered =
        0;

      for (
        const review of reviews
      ) {

        const rating =
          ratingNumber(
            review.starRating
          );

        if (
          rating
        ) {

          totalStars +=
            rating;

          rated++;

        }

        if (
          review.reviewReply
        ) {

          answered++;

        }

      }

      return c.json({

        success:
          true,

        reviews,

        summary: {

          total:
            reviews.length,

          average_rating:
            rated
              ? Math.round(
                  (
                    totalStars /
                    rated
                  ) * 100
                ) / 100
              : 0,

          answered,

          unanswered:
            reviews.length -
            answered

        },

        next_page_token:
          data?.nextPageToken ||
          null

      });

    } catch (err) {

      console.error(
        "[GOOGLE] REVIEWS ERROR",
        err
      );

      return jsonError(
        err?.message ||
        "Failed to load Google reviews",
        err?.status === 401
          ? 401
          : 500
      );

    }

  }
);


// ============================================================
// SINGLE REVIEW
// ============================================================

app.get(
  "/admin/growth/google/reviews/:reviewId",
  async c => {

    const payload =
      await authenticate(c);

    if (
      !payload?.location_id
    ) {

      return jsonError(
        "Unauthorized",
        401
      );

    }

    const reviewId =
      c.req.param(
        "reviewId"
      );

    if (
      !reviewId
    ) {

      return jsonError(
        "Review ID is required",
        400
      );

    }

    try {

      const connection =
        await getConnection(
          c.env.DB,
          payload.location_id
        );

      if (
        !connection
      ) {

        return jsonError(
          "Google Business Profile is not connected",
          404
        );

      }

      const review =
        await fetchGoogleReviews(
          c,
          connection,
          reviewId
        );

      return c.json({

        success:
          true,

        review

      });

    } catch (err) {

      console.error(
        "[GOOGLE] REVIEW ERROR",
        err
      );

      return jsonError(
        err?.message ||
        "Failed to load Google review",
        err?.status === 401
          ? 401
          : 500
      );

    }

  }
);


// ============================================================
// PROFILE COMPLETENESS
// ============================================================

function calculateProfileCompleteness(
  profile
) {

  const checks = [

    [
      "business_name",
      !!profile?.title
    ],

    [
      "address",
      !!profile?.storefrontAddress
    ],

    [
      "phone",
      !!profile?.phoneNumbers
    ],

    [
      "website",
      !!profile?.websiteUri
    ],

    [
      "categories",
      !!profile?.categories
    ],

    [
      "regular_hours",
      !!profile?.regularHours
    ],

    [
      "profile_description",
      !!profile?.profile
    ]

  ];

  const completed =
    checks.filter(
      item =>
        item[1]
    ).length;

  const missing =
    checks
      .filter(
        item =>
          !item[1]
      )
      .map(
        item =>
          item[0]
      );

  return {

    score:
      Math.round(
        (
          completed /
          checks.length
        ) * 100
      ),

    missing

  };

}


// ============================================================
// PERFORMANCE
// ============================================================

async function fetchGooglePerformance(
  c,
  connection,
  days = 30
) {

  const accessToken =
    await getAccessToken(
      c,
      connection
    );

  if (
    !connection.google_location_id
  ) {

    throw new Error(
      "Google location is not selected"
    );

  }

  const safeDays =
    Math.min(
      Math.max(
        Number(
          days
        ) ||
        30,
        1
      ),
      90
    );

  const end =
    new Date();

  const start =
    new Date(
      end.getTime() -
      (
        safeDays -
        1
      ) *
      24 *
      60 *
      60 *
      1000
    );

  const locationId =
    connection.google_location_id.replace(
      /^locations\//,
      ""
    );

  const url =
    `${GOOGLE_PERFORMANCE_API}` +
    `/locations/${locationId}` +
    `:fetchMultiDailyMetricsTimeSeries`;

  const metrics = [

    "BUSINESS_IMPRESSIONS_DESKTOP_MAPS",

    "BUSINESS_IMPRESSIONS_MOBILE_MAPS",

    "BUSINESS_IMPRESSIONS_DESKTOP_SEARCH",

    "BUSINESS_IMPRESSIONS_MOBILE_SEARCH",

    "WEBSITE_CLICKS",

    "CALL_CLICKS",

    "BUSINESS_DIRECTION_REQUESTS",

    "BUSINESS_CONVERSATIONS"

  ];

  const results = {};

  for (
    const metric of
    metrics
  ) {

    const params =
      new URLSearchParams();

    params.set(
      "dailyMetric",
      metric
    );

    params.set(
      "dailyRange.startDate.year",
      String(
        start.getUTCFullYear()
      )
    );

    params.set(
      "dailyRange.startDate.month",
      String(
        start.getUTCMonth() + 1
      )
    );

    params.set(
      "dailyRange.startDate.day",
      String(
        start.getUTCDate()
      )
    );

    params.set(
      "dailyRange.endDate.year",
      String(
        end.getUTCFullYear()
      )
    );

    params.set(
      "dailyRange.endDate.month",
      String(
        end.getUTCMonth() + 1
      )
    );

    params.set(
      "dailyRange.endDate.day",
      String(
        end.getUTCDate()
      )
    );

    try {

      results[metric] =
        await googleFetch(
          `${url}?${params.toString()}`,
          accessToken
        );

    } catch (err) {

      results[metric] = {

        error:
          err?.message ||
          "Metric unavailable"

      };

    }

  }

  return {

    days:
      safeDays,

    start_date:
      start
        .toISOString()
        .slice(
          0,
          10
        ),

    end_date:
      end
        .toISOString()
        .slice(
          0,
          10
        ),

    metrics:
      results

  };

}


app.get(
  "/admin/growth/google/performance",
  async c => {

    const payload =
      await authenticate(c);

    if (
      !payload?.location_id
    ) {

      return jsonError(
        "Unauthorized",
        401
      );

    }

    const days =
      Number(
        c.req.query(
          "days"
        ) ||
        30
      );

    try {

      const connection =
        await getConnection(
          c.env.DB,
          payload.location_id
        );

      if (
        !connection
      ) {

        return jsonError(
          "Google Business Profile is not connected",
          404
        );

      }

      const performance =
        await fetchGooglePerformance(
          c,
          connection,
          days
        );

      return c.json({

        success:
          true,

        performance

      });

    } catch (err) {

      console.error(
        "[GOOGLE] PERFORMANCE ERROR",
        err
      );

      return jsonError(
        err?.message ||
        "Failed to load Google performance",
        err?.status === 401
          ? 401
          : 500
      );

    }

  }
);


// ============================================================
// SEARCH KEYWORDS
// ============================================================

app.get(
  "/admin/growth/google/search-keywords",
  async c => {

    const payload =
      await authenticate(c);

    if (
      !payload?.location_id
    ) {

      return jsonError(
        "Unauthorized",
        401
      );

    }

    try {

      const connection =
        await getConnection(
          c.env.DB,
          payload.location_id
        );

      if (
        !connection
      ) {

        return jsonError(
          "Google Business Profile is not connected",
          404
        );

      }

      const accessToken =
        await getAccessToken(
          c,
          connection
        );

      if (
        !connection.google_location_id
      ) {

        return jsonError(
          "Google location is not selected",
          400
        );

      }

      const locationId =
        connection.google_location_id.replace(
          /^locations\//,
          ""
        );

      const pageSize =
        Math.min(
          Math.max(
            Number(
              c.req.query(
                "page_size"
              ) ||
              100
            ),
            1
          ),
          100
        );

      const url =
        `${GOOGLE_PERFORMANCE_API}` +
        `/locations/${locationId}` +
        `/searchkeywords/impressions/monthly` +
        `/list?pageSize=${pageSize}`;

      const data =
        await googleFetch(
          url,
          accessToken
        );

      return c.json({

        success:
          true,

        keywords:
          data?.searchKeywords ||
          data?.searchKeywordImpressions ||
          [],

        next_page_token:
          data?.nextPageToken ||
          null

      });

    } catch (err) {

      console.error(
        "[GOOGLE] SEARCH KEYWORDS ERROR",
        err
      );

      return jsonError(
        err?.message ||
        "Failed to load Google search keywords",
        err?.status === 401
          ? 401
          : 500
      );

    }

  }
);


// ============================================================
// SAVE PROFILE SNAPSHOT
// ============================================================

async function saveProfileSnapshot(
  c,
  locationId,
  connection,
  profile
) {

  const completeness =
    calculateProfileCompleteness(
      profile
    );

  const now =
    nowIso();

  const existing =
    await c.env.DB.prepare(`
      SELECT
        id
      FROM google_profile_snapshots
      WHERE location_id = ?
      LIMIT 1
    `)
    .bind(
      locationId
    )
    .first();

  const values = [

    connection.google_location_id ||
      null,

    profile.title ||
      null,

    profile.storefrontAddress
      ? JSON.stringify(
          profile.storefrontAddress
        )
      : null,

    profile.phoneNumbers
      ? JSON.stringify(
          profile.phoneNumbers
        )
      : null,

    profile.websiteUri ||
      null,

    profile.categories?.primaryCategory
      ? JSON.stringify(
          profile.categories.primaryCategory
        )
      : null,

    profile.regularHours
      ? JSON.stringify(
          profile.regularHours
        )
      : null,

    profile.attributes
      ? JSON.stringify(
          profile.attributes
        )
      : null,

    completeness.score,

    JSON.stringify(
      completeness.missing
    ),

    JSON.stringify(
      profile
    ),

    now,

    now

  ];

  if (
    existing
  ) {

    await c.env.DB.prepare(`
      UPDATE google_profile_snapshots
      SET
        google_location_id = ?,
        business_name = ?,
        address_json = ?,
        phone = ?,
        website_url = ?,
        primary_category = ?,
        regular_hours_json = ?,
        attributes_json = ?,
        profile_completeness_score = ?,
        missing_fields_json = ?,
        raw_json = ?,
        synced_at = ?,
        updated_at = ?
      WHERE location_id = ?
    `)
    .bind(
      ...values,
      locationId
    )
    .run();

  } else {

    await c.env.DB.prepare(`
      INSERT INTO google_profile_snapshots (
        location_id,
        google_location_id,
        business_name,
        address_json,
        phone,
        website_url,
        primary_category,
        regular_hours_json,
        attributes_json,
        profile_completeness_score,
        missing_fields_json,
        raw_json,
        synced_at,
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
        ?,
        ?,
        ?,
        ?,
        ?
      )
    `)
    .bind(

      locationId,

      ...values,

      now

    )
    .run();

  }

  return completeness;

}


// ============================================================
// SAVE REVIEWS
// ============================================================

async function saveReviews(
  c,
  locationId,
  reviews
) {

  let saved =
    0;

  for (
    const review of
    reviews
  ) {

    const googleReviewId =
      review.name ||
      review.reviewId;

    if (
      !googleReviewId
    ) {

      continue;

    }

    const numericRating =
      ratingNumber(
        review.starRating
      );

    const existing =
      await c.env.DB.prepare(`
        SELECT
          id
        FROM google_reviews
        WHERE google_review_id = ?
        LIMIT 1
      `)
      .bind(
        googleReviewId
      )
      .first();

    const values = [

      locationId,

      googleReviewId,

      numericRating,

      review.comment ||
        null,

      review.reviewer?.displayName ||
        null,

      review.createTime ||
        null,

      review.reviewReply?.comment ||
        null,

      review.reviewReply?.updateTime ||
        null,

      review.reviewReplyState ||
        null,

      review.policyViolation
        ? JSON.stringify(
            review.policyViolation
          )
        : null,

      review.reviewReplyUrl ||
        null,

      JSON.stringify(
        review
      ),

      nowIso(),

    ];

    if (
      existing
    ) {

      await c.env.DB.prepare(`
        UPDATE google_reviews
        SET
          location_id = ?,
          star_rating = ?,
          comment = ?,
          reviewer_name = ?,
          review_created_at = ?,
          reply_comment = ?,
          reply_created_at = ?,
          reply_state = ?,
          policy_violation = ?,
          review_reply_url = ?,
          raw_json = ?,
          synced_at = ?,
          updated_at = ?
        WHERE google_review_id = ?
      `)
      .bind(

        locationId,

        numericRating,

        review.comment ||
          null,

        review.reviewer?.displayName ||
          null,

        review.createTime ||
          null,

        review.reviewReply?.comment ||
          null,

        review.reviewReply?.updateTime ||
          null,

        review.reviewReplyState ||
          null,

        review.policyViolation
          ? JSON.stringify(
              review.policyViolation
            )
          : null,

        review.reviewReplyUrl ||
          null,

        JSON.stringify(
          review
        ),

        nowIso(),

        nowIso(),

        googleReviewId

      )
      .run();

    } else {

      await c.env.DB.prepare(`
        INSERT INTO google_reviews (
          location_id,
          google_review_id,
          star_rating,
          comment,
          reviewer_name,
          review_created_at,
          reply_comment,
          reply_created_at,
          reply_state,
          policy_violation,
          review_reply_url,
          raw_json,
          synced_at,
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
          ?,
          ?,
          ?,
          ?,
          ?
        )
      `)
      .bind(

        locationId,

        googleReviewId,

        numericRating,

        review.comment ||
          null,

        review.reviewer?.displayName ||
          null,

        review.createTime ||
          null,

        review.reviewReply?.comment ||
          null,

        review.reviewReply?.updateTime ||
          null,

        review.reviewReplyState ||
          null,

        review.policyViolation
          ? JSON.stringify(
              review.policyViolation
            )
          : null,

        review.reviewReplyUrl ||
          null,

        JSON.stringify(
          review
        ),

        nowIso(),

        nowIso(),

        nowIso()

      )
      .run();

    }

    saved++;

  }

  return saved;

}


// ============================================================
// SAVE PERFORMANCE
// ============================================================

async function savePerformance(
  c,
  locationId,
  performance
) {

  const metrics =
    performance?.metrics ||
    {};

  let saved =
    0;

  for (
    const [
      metric,
      metricData
    ] of Object.entries(
      metrics
    )
  ) {

    if (
      metricData?.error
    ) {

      continue;

    }

    const series =
      metricData?.multiDailyMetricTimeSeries ||
      metricData?.dailyMetricTimeSeries ||
      [];

    for (
      const entry of series
    ) {

      const daily =
        entry?.dailyMetricTimeSeries ||
        entry;

      const values =
        daily?.timeSeries?.datedValues ||
        daily?.datedValues ||
        [];

      for (
        const value of
        values
      ) {

        const date =
          value?.date;

        if (
          !date
        ) {

          continue;

        }

        const metricDate =
          [
            String(
              date.year
            ).padStart(
              4,
              "0"
            ),

            String(
              date.month
            ).padStart(
              2,
              "0"
            ),

            String(
              date.day
            ).padStart(
              2,
              "0"
            )

          ].join("-");

        const raw =
          JSON.stringify({

            metric,

            value:
              value.value ??
              value

          });

        const existing =
          await c.env.DB.prepare(`
            SELECT
              id
            FROM google_performance_daily
            WHERE location_id = ?
            AND metric_date = ?
            LIMIT 1
          `)
          .bind(
            locationId,
            metricDate
          )
          .first();

        if (
          existing
        ) {

          /*
           * Multiple metrics can exist for
           * the same day. Keep all metrics
           * together instead of overwriting.
           */

          let existingRaw = {};

          try {

            const row =
              await c.env.DB.prepare(`
                SELECT
                  raw_json
                FROM google_performance_daily
                WHERE id = ?
                LIMIT 1
              `)
              .bind(
                existing.id
              )
              .first();

            existingRaw =
              row?.raw_json
                ? JSON.parse(
                    row.raw_json
                  )
                : {};

          } catch {

            existingRaw = {};

          }

          existingRaw[metric] =
            value.value ??
            value;

          await c.env.DB.prepare(`
            UPDATE google_performance_daily
            SET
              raw_json = ?,
              synced_at = ?,
              updated_at = ?
            WHERE id = ?
          `)
          .bind(
            JSON.stringify(
              existingRaw
            ),
            nowIso(),
            nowIso(),
            existing.id
          )
          .run();

        } else {

          await c.env.DB.prepare(`
            INSERT INTO google_performance_daily (
              location_id,
              metric_date,
              raw_json,
              synced_at,
              created_at,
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
          `)
          .bind(
            locationId,
            metricDate,
            raw,
            nowIso(),
            nowIso(),
            nowIso()
          )
          .run();

        }

        saved++;

      }

    }

  }

  return saved;

}


// ============================================================
// SYNC
// ============================================================

app.post(
  "/admin/growth/google/sync",
  async c => {

    const payload =
      await authenticate(c);

    if (
      !payload?.location_id
    ) {

      return jsonError(
        "Unauthorized",
        401
      );

    }

    try {

      const connection =
        await getConnection(
          c.env.DB,
          payload.location_id
        );

      if (
        !connection
      ) {

        return jsonError(
          "Google Business Profile is not connected",
          404
        );

      }

      if (
        !connection.google_location_id
      ) {

        return jsonError(
          "Select a Google Business Profile location first",
          400
        );

      }

      // ------------------------------------------------------
      // FETCH ALL GOOGLE DATA
      // ------------------------------------------------------

      const [
        profile,
        reviews,
        performance
      ] = await Promise.all([

        fetchGoogleProfile(
          c,
          connection
        ),

        fetchGoogleReviews(
          c,
          connection
        ),

        fetchGooglePerformance(
          c,
          connection,
          30
        )

      ]);

      const syncedAt =
        nowIso();

      // ------------------------------------------------------
      // SAVE PROFILE
      // ------------------------------------------------------

      const completeness =
        await saveProfileSnapshot(
          c,
          payload.location_id,
          connection,
          profile
        );

      // ------------------------------------------------------
      // SAVE REVIEWS
      // ------------------------------------------------------

      const reviewRows =
        reviews?.reviews ||
        [];

      const savedReviews =
        await saveReviews(
          c,
          payload.location_id,
          reviewRows
        );

      // ------------------------------------------------------
      // SAVE PERFORMANCE
      // ------------------------------------------------------

      const savedPerformance =
        await savePerformance(
          c,
          payload.location_id,
          performance
        );

      // ------------------------------------------------------
      // UPDATE CONNECTION
      // ------------------------------------------------------

      await c.env.DB.prepare(`
        UPDATE google_business_connections
        SET
          last_sync_at = ?,
          last_error = NULL,
          status = 'connected',
          updated_at = ?
        WHERE location_id = ?
      `)
      .bind(
        syncedAt,
        syncedAt,
        payload.location_id
      )
      .run();

      return c.json({

        success:
          true,

        synced: {

          profile:
            true,

          profile_completeness:
            completeness,

          reviews:
            savedReviews,

          performance_rows:
            savedPerformance

        },

        last_synced_at:
          syncedAt

      });

    } catch (err) {

      console.error(
        "[GOOGLE] SYNC ERROR",
        err
      );

      try {

        await c.env.DB.prepare(`
          UPDATE google_business_connections
          SET
            last_error = ?,
            updated_at = ?
          WHERE location_id = ?
        `)
        .bind(
          err?.message ||
            "Google sync failed",

          nowIso(),

          payload.location_id
        )
        .run();

      } catch {

        // Preserve original error.
      }

      return jsonError(
        err?.message ||
        "Google sync failed",
        err?.status === 401
          ? 401
          : 500
      );

    }

  }
);


// ============================================================
// EXPORT
// ============================================================

export default app;
