import { Hono } from "hono";
import { authenticate } from "./auth.js";

const app = new Hono();

/*
=====================================================
INSTAGRAM LOGIN CONFIGURATION
=====================================================
*/

const INSTAGRAM_APP_ID = "INSTAGRAM_APP_ID";
const INSTAGRAM_APP_SECRET = "INSTAGRAM_APP_SECRET";

const INSTAGRAM_REDIRECT_URI =
  "https://foodstop-api.infraforgelabs.workers.dev/api/admin/instagram/oauth/callback";

const INSTAGRAM_OAUTH_URL =
  "https://www.instagram.com/oauth/authorize";

const INSTAGRAM_TOKEN_URL =
  "https://api.instagram.com/oauth/access_token";

const INSTAGRAM_GRAPH_URL =
  "https://graph.instagram.com";

/*
=====================================================
HELPERS
=====================================================
*/

function clean(value) {
  return String(value ?? "").trim();
}

function jsonError(message, status = 400, extra = {}) {
  return new Response(
    JSON.stringify({
      success: false,
      error: message,
      ...extra
    }),
    {
      status,
      headers: {
        "Content-Type": "application/json"
      }
    }
  );
}

/*
=====================================================
INSTAGRAM GRAPH REQUEST
=====================================================
*/

async function instagramGraph(
  path,
  accessToken,
  options = {}
) {
  const separator =
    path.includes("?") ? "&" : "?";

  const url =
    `${INSTAGRAM_GRAPH_URL}${path}${separator}access_token=${encodeURIComponent(
      accessToken
    )}`;

  const method =
    String(options?.method || "GET").toUpperCase();

  const requestInit = {
    method
  };

  if (options?.headers) {
    requestInit.headers =
      options.headers;
  }

  if (
    options?.body &&
    method !== "GET" &&
    method !== "HEAD"
  ) {
    requestInit.headers = {
      "Content-Type":
        "application/x-www-form-urlencoded",
      ...(requestInit.headers || {})
    };

    requestInit.body =
      new URLSearchParams(
        Object.entries(options.body).reduce(
          (result, [key, value]) => {
            if (
              value !== undefined &&
              value !== null
            ) {
              result[key] =
                String(value);
            }

            return result;
          },
          {}
        )
      ).toString();
  }

  const response =
    await fetch(
      url,
      requestInit
    );

  let data = null;

  try {
    data =
      await response.json();
  } catch {
    data = null;
  }

  if (!response.ok) {
    throw new Error(
      data?.error?.message ||
      data?.error_message ||
      `Instagram Graph request failed (${response.status})`
    );
  }

  return data;
}

/*
=====================================================
1. START INSTAGRAM OAUTH
=====================================================

GET:

/api/admin/instagram/oauth/start

Requires FoodStop JWT.
*/

app.get(
  "/admin/instagram/oauth/start",
  async (c) => {

    const payload =
      await authenticate(c);

    if (!payload?.location_id) {
      return jsonError(
        "Unauthorized",
        401
      );
    }

    const appId =
      clean(c.env[INSTAGRAM_APP_ID]);

    if (!appId) {
      console.error(
        "[INSTAGRAM] Missing INSTAGRAM_APP_ID"
      );

      return jsonError(
        "Instagram App ID is not configured",
        500
      );
    }

    /*
    -----------------------------------------------
    Generate one-time OAuth state
    -----------------------------------------------
    */

    const state =
      `${payload.location_id}.${crypto.randomUUID()}`;

    const now =
      new Date();

    const expiresAt =
      new Date(
        now.getTime() + 10 * 60 * 1000
      );

    await c.env.DB.prepare(`
      INSERT INTO instagram_oauth_states (
        state,
        location_id,
        created_at,
        expires_at
      )
      VALUES (?, ?, ?, ?)
    `)
      .bind(
        state,
        payload.location_id,
        now.toISOString(),
        expiresAt.toISOString()
      )
      .run();

    /*
    -----------------------------------------------
    Build Instagram Login URL
    -----------------------------------------------
    */

    const params =
      new URLSearchParams({
        client_id:
          appId,

        redirect_uri:
          INSTAGRAM_REDIRECT_URI,

        response_type:
          "code",

        scope:
          "instagram_business_basic,instagram_business_content_publish",

        state
      });

    const authorizationUrl =
      `${INSTAGRAM_OAUTH_URL}?${params.toString()}`;

    return c.json({
      success: true,
      authorization_url:
        authorizationUrl
    });
  }
);

/*
=====================================================
2. INSTAGRAM OAUTH CALLBACK
=====================================================

Instagram redirects here with:

?code=...
&state=...

This endpoint:

1. Validates state
2. Exchanges code for short-lived token
3. Exchanges short-lived token for long-lived token
4. Reads Instagram account
5. Saves connection
=====================================================
*/

app.get(
  "/admin/instagram/oauth/callback",
  async (c) => {

    const code =
      clean(
        c.req.query("code")
      );

    const state =
      clean(
        c.req.query("state")
      );

    const error =
      clean(
        c.req.query("error")
      );

    const errorReason =
      clean(
        c.req.query("error_reason")
      );

    const errorDescription =
      clean(
        c.req.query("error_description")
      );

    console.log(
      "[INSTAGRAM] OAuth callback received"
    );

    /*
    -----------------------------------------------
    User cancelled / Instagram returned error
    -----------------------------------------------
    */

    if (error) {

      console.error(
        "[INSTAGRAM] OAuth error:",
        error,
        errorReason,
        errorDescription
      );

      return new Response(
        `
<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <title>Instagram Connection Cancelled</title>
</head>

<body>
  <h2>Instagram connection cancelled</h2>

  <p>
    ${errorDescription || errorReason || error}
  </p>

  <p>
    You can close this window.
  </p>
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

    /*
    -----------------------------------------------
    Validate required parameters
    -----------------------------------------------
    */

    if (!code || !state) {

      console.error(
        "[INSTAGRAM] Missing code/state"
      );

      return new Response(
        "Missing OAuth code or state.",
        {
          status: 400
        }
      );
    }

    try {

      /*
      =============================================
      STEP 1
      Validate OAuth state
      =============================================
      */

      const oauthState =
        await c.env.DB.prepare(`
          SELECT
            state,
            location_id,
            created_at,
            expires_at
          FROM instagram_oauth_states
          WHERE state = ?
          LIMIT 1
        `)
          .bind(state)
          .first();

      if (!oauthState) {

        console.error(
          "[INSTAGRAM] Invalid OAuth state"
        );

        return new Response(
          "Invalid or already-used OAuth state.",
          {
            status: 400
          }
        );
      }

      /*
      -----------------------------------------------
      Check expiration
      -----------------------------------------------
      */

      if (
        new Date(
          oauthState.expires_at
        ).getTime() < Date.now()
      ) {

        await c.env.DB.prepare(`
          DELETE FROM instagram_oauth_states
          WHERE state = ?
        `)
          .bind(state)
          .run();

        return new Response(
          "OAuth session expired. Please try again.",
          {
            status: 400
          }
        );
      }

      const locationId =
        oauthState.location_id;

      /*
      -----------------------------------------------
      State is one-time-use.
      Delete it BEFORE token exchange.
      -----------------------------------------------
      */

      await c.env.DB.prepare(`
        DELETE FROM instagram_oauth_states
        WHERE state = ?
      `)
        .bind(state)
        .run();

      console.log(
        "[INSTAGRAM] OAuth state validated for location:",
        locationId
      );

      /*
      =============================================
      STEP 2
      Exchange authorization code
      for short-lived Instagram token
      =============================================
      */

      const appId =
        clean(c.env[INSTAGRAM_APP_ID]);

      const appSecret =
        clean(c.env[INSTAGRAM_APP_SECRET]);

      if (!appId || !appSecret) {

        throw new Error(
          "Instagram OAuth credentials are not configured."
        );
      }

      console.log(
        "[INSTAGRAM] Exchanging authorization code"
      );

      const tokenResponse =
        await fetch(
          INSTAGRAM_TOKEN_URL,
          {
            method: "POST",

            headers: {
              "Content-Type":
                "application/x-www-form-urlencoded"
            },

            body:
              new URLSearchParams({
                client_id:
                  appId,

                client_secret:
                  appSecret,

                grant_type:
                  "authorization_code",

                redirect_uri:
                  INSTAGRAM_REDIRECT_URI,

                code
              })
          }
        );

      let tokenData = null;

      try {
        tokenData =
          await tokenResponse.json();
      } catch {
        tokenData = null;
      }

      if (!tokenResponse.ok) {

        console.error(
          "[INSTAGRAM] Token exchange failed:",
          tokenData
        );

        throw new Error(
          tokenData?.error_message ||
          tokenData?.error?.message ||
          `Instagram token exchange failed (${tokenResponse.status})`
        );
      }

      const shortLivedToken =
        tokenData?.access_token;

      const tokenUserId =
        tokenData?.user_id;

      if (!shortLivedToken) {

        throw new Error(
          "Instagram did not return an access token."
        );
      }

      console.log(
        "[INSTAGRAM] Short-lived token received"
      );

      /*
      =============================================
      STEP 3
      Exchange short-lived token
      for long-lived Instagram token
      =============================================
      */

      console.log(
        "[INSTAGRAM] Requesting long-lived token"
      );

      const longLivedUrl =
        new URL(
          `${INSTAGRAM_GRAPH_URL}/access_token`
        );

      longLivedUrl.searchParams.set(
        "grant_type",
        "ig_exchange_token"
      );

      longLivedUrl.searchParams.set(
        "client_secret",
        appSecret
      );

      longLivedUrl.searchParams.set(
        "access_token",
        shortLivedToken
      );

      const longLivedResponse =
        await fetch(
          longLivedUrl.toString()
        );

      let longLivedData = null;

      try {
        longLivedData =
          await longLivedResponse.json();
      } catch {
        longLivedData = null;
      }

      if (!longLivedResponse.ok) {

        console.error(
          "[INSTAGRAM] Long-lived token exchange failed:",
          longLivedData
        );

        throw new Error(
          longLivedData?.error?.message ||
          longLivedData?.error_message ||
          `Long-lived token exchange failed (${longLivedResponse.status})`
        );
      }

      const accessToken =
        longLivedData?.access_token ||
        shortLivedToken;

      const expiresIn =
        Number(
          longLivedData?.expires_in || 0
        );

      /*
      -----------------------------------------------
      Calculate expiration
      -----------------------------------------------
      */

      let expiresAt = null;

      if (expiresIn > 0) {

        expiresAt =
          new Date(
            Date.now() +
            expiresIn * 1000
          ).toISOString();
      }

      console.log(
        "[INSTAGRAM] Long-lived token obtained"
      );

      /*
      =============================================
      STEP 4
      Get Instagram account information
      =============================================
      */

      console.log(
        "[INSTAGRAM] Fetching Instagram account"
      );

      const account =
        await instagramGraph(
          "/me?fields=user_id,username",
          accessToken
        );

      const instagramUserId =
        account?.user_id ||
        tokenUserId;

      const instagramUsername =
        account?.username ||
        null;

      if (!instagramUserId) {

        throw new Error(
          "Instagram user ID was not returned."
        );
      }

      console.log(
        "[INSTAGRAM] Account:",
        instagramUsername,
        instagramUserId
      );

      /*
      =============================================
      STEP 5
      Save connection
      =============================================
      */

      const now =
        new Date().toISOString();

      await c.env.DB.prepare(`
        INSERT INTO instagram_connections (
          location_id,
          instagram_user_id,
          instagram_username,
          access_token,
          expires_at,
          created_at,
          updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?)

        ON CONFLICT(location_id)
        DO UPDATE SET
          instagram_user_id =
            excluded.instagram_user_id,

          instagram_username =
            excluded.instagram_username,

          access_token =
            excluded.access_token,

          expires_at =
            excluded.expires_at,

          updated_at =
            excluded.updated_at
      `)
        .bind(
          locationId,
          String(instagramUserId),
          instagramUsername,
          accessToken,
          expiresAt,
          now,
          now
        )
        .run();

      console.log(
        "[INSTAGRAM] Connection saved for location:",
        locationId
      );

      /*
      =============================================
      SUCCESS
      =============================================
      */

      return new Response(
        `
<!doctype html>

<html>

<head>
  <meta charset="utf-8">

  <title>
    Instagram Connected
  </title>

  <style>
    body {
      font-family: Arial, sans-serif;
      padding: 40px;
      text-align: center;
    }

    .success {
      color: #0a7d4f;
    }
  </style>
</head>

<body>

  <h2 class="success">
    Instagram connected successfully
  </h2>

  <p>
    Account:
    <strong>
      ${
        instagramUsername
          ? `@${instagramUsername}`
          : "Instagram"
      }
    </strong>
  </p>

  <p>
    You can close this window and return
    to FoodStop.
  </p>

  <script>
    if (window.opener) {
      window.opener.postMessage(
        {
          type:
            "FOODSTOP_INSTAGRAM_CONNECTED"
        },
        "https://foodstop.infraforgelabs.in"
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

    } catch (error) {

      console.error(
        "[INSTAGRAM] OAUTH CALLBACK ERROR:",
        error
      );

      return new Response(
        `
<!doctype html>

<html>

<head>
  <meta charset="utf-8">

  <title>
    Instagram Connection Failed
  </title>
</head>

<body>

  <h2>
    Instagram connection failed
  </h2>

  <p>
    ${
      error?.message ||
      "Unknown Instagram OAuth error."
    }
  </p>

  <p>
    Please close this window and try again.
  </p>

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
  }
);

/*
=====================================================
3. STATUS
=====================================================
*/

app.get(
  "/admin/instagram/status",
  async (c) => {

    const payload =
      await authenticate(c);

    if (!payload?.location_id) {
      return jsonError(
        "Unauthorized",
        401
      );
    }

    try {

      const connection =
        await c.env.DB.prepare(`
          SELECT
            location_id,
            instagram_user_id,
            instagram_username,
            expires_at,
            created_at,
            updated_at
          FROM instagram_connections
          WHERE location_id = ?
          LIMIT 1
        `)
          .bind(
            payload.location_id
          )
          .first();

      if (!connection) {

        return c.json({
          success: true,
          connected: false
        });
      }

      return c.json({
        success: true,

        connected: true,

        instagram_user_id:
          connection.instagram_user_id,

        instagram_username:
          connection.instagram_username,

        expires_at:
          connection.expires_at,

        created_at:
          connection.created_at,

        updated_at:
          connection.updated_at
      });

    } catch (error) {

      console.error(
        "[INSTAGRAM] STATUS ERROR:",
        error
      );

      return jsonError(
        "Failed to load Instagram connection",
        500
      );
    }
  }
);

/*
=====================================================
4. INSTAGRAM PROFILE
=====================================================

GET:

/api/admin/instagram/profile

Uses the stored Instagram access token.
The token is NEVER returned to the client.
=====================================================
*/

app.get(
  "/admin/instagram/profile",
  async (c) => {

    const payload =
      await authenticate(c);

    if (!payload?.location_id) {
      return jsonError(
        "Unauthorized",
        401
      );
    }

    try {

      /*
      -----------------------------------------------
      Load stored Instagram connection
      -----------------------------------------------
      */

      const connection =
        await c.env.DB.prepare(`
          SELECT
            instagram_user_id,
            instagram_username,
            access_token,
            expires_at
          FROM instagram_connections
          WHERE location_id = ?
          LIMIT 1
        `)
          .bind(
            payload.location_id
          )
          .first();

      if (!connection) {
        return jsonError(
          "Instagram is not connected",
          404
        );
      }

      if (!connection.access_token) {
        return jsonError(
          "Instagram access token is missing",
          400
        );
      }

      /*
      -----------------------------------------------
      Call Instagram Graph API
      -----------------------------------------------
      */

      const account =
        await instagramGraph(
          "/me?fields=user_id,username",
          connection.access_token
        );

      /*
      -----------------------------------------------
      Return safe account information only
      -----------------------------------------------
      */

      return c.json({
        success: true,

        instagram: {
          id:
            account?.user_id ||
            connection.instagram_user_id,

          username:
            account?.username ||
            connection.instagram_username
        },

        token: {
          expires_at:
            connection.expires_at
        }
      });

    } catch (error) {

      console.error(
        "[INSTAGRAM] PROFILE ERROR:",
        error
      );

      return jsonError(
        error?.message ||
        "Failed to fetch Instagram profile",
        400
      );
    }
  }
);


/*
=====================================================
5. MEDIA / POSTS
=====================================================

GET:
/api/admin/instagram/media

Requires FoodStop JWT.
Returns recent media for the Instagram account connected
to the authenticated FoodStop location.
=====================================================
*/

app.get(
  "/admin/instagram/media",
  async (c) => {

    const payload =
      await authenticate(c);

    if (!payload?.location_id) {
      return jsonError(
        "Unauthorized",
        401
      );
    }

    try {

      const connection =
        await c.env.DB.prepare(`
          SELECT
            instagram_user_id,
            instagram_username,
            access_token,
            expires_at
          FROM instagram_connections
          WHERE location_id = ?
          LIMIT 1
        `)
          .bind(
            payload.location_id
          )
          .first();

      if (!connection) {
        return jsonError(
          "Instagram is not connected",
          404
        );
      }

      if (!connection.access_token) {
        return jsonError(
          "Instagram access token is missing",
          500
        );
      }

      const fields = [
        "id",
        "caption",
        "media_type",
        "media_url",
        "thumbnail_url",
        "permalink",
        "timestamp"
      ].join(",");

      const limitRaw =
        Number(
          c.req.query("limit") || 25
        );

      const limit =
        Math.min(
          Math.max(
            Number.isFinite(limitRaw)
              ? Math.trunc(limitRaw)
              : 25,
            1
          ),
          50
        );

      const after =
        clean(
          c.req.query("after")
        );

      let path =
        `/me/media?fields=${encodeURIComponent(
          fields
        )}&limit=${limit}`;

      if (after) {

        path +=
          `&after=${encodeURIComponent(
            after
          )}`;

      }

      console.log(
        "[INSTAGRAM] Fetching media for location:",
        payload.location_id
      );

      const mediaResponse =
        await instagramGraph(
          path,
          connection.access_token
        );

      const media =
        Array.isArray(
          mediaResponse?.data
        )
          ? mediaResponse.data.map(
              item => ({
                id:
                  item?.id
                    ? String(item.id)
                    : null,

                caption:
                  item?.caption ||
                  "",

                media_type:
                  item?.media_type ||
                  null,

                media_url:
                  item?.media_url ||
                  null,

                thumbnail_url:
                  item?.thumbnail_url ||
                  null,

                permalink:
                  item?.permalink ||
                  null,

                timestamp:
                  item?.timestamp ||
                  null
              })
            )
          : [];

      return c.json({

        success: true,

        instagram: {
          id:
            String(
              connection.instagram_user_id
            ),

          username:
            connection.instagram_username
        },

        token: {
          expires_at:
            connection.expires_at
        },

        media,

        paging: {
          next:
            mediaResponse?.paging?.next ||
            null,

          cursors:
            mediaResponse?.paging?.cursors ||
            null
        }

      });

    } catch (error) {

      console.error(
        "[INSTAGRAM] MEDIA ERROR:",
        error
      );

      return jsonError(
        error?.message ||
          "Failed to load Instagram media",
        500
      );

    }

  }
);

/*
=====================================================
6. INSTAGRAM PUBLISH
=====================================================

POST:
 /api/admin/instagram/publish

Body:
 {
   "image_url": "https://...",
   "caption": "Your Instagram caption"
 }

Requires FoodStop JWT.

Publishes an IMAGE post to the connected
Instagram Professional account.
=====================================================
*/

app.post(
  "/admin/instagram/publish",
  async (c) => {

    const payload =
      await authenticate(c);

    if (!payload?.location_id) {
      return jsonError(
        "Unauthorized",
        401
      );
    }

    try {

      const body =
        await c.req.json();

      const imageUrl =
        clean(body?.image_url);

      const caption =
        clean(body?.caption);

      if (!imageUrl) {
        return jsonError(
          "image_url is required",
          400
        );
      }

      /*
      -----------------------------------------------
      Validate image URL
      -----------------------------------------------
      */

      try {

        const url =
          new URL(imageUrl);

        if (
          url.protocol !== "https:"
        ) {
          return jsonError(
            "image_url must use HTTPS",
            400
          );
        }

      } catch {

        return jsonError(
          "Invalid image_url",
          400
        );

      }

      /*
      -----------------------------------------------
      Load Instagram connection
      -----------------------------------------------
      */

      const connection =
        await c.env.DB.prepare(`
          SELECT
            location_id,
            instagram_user_id,
            instagram_username,
            access_token,
            expires_at
          FROM instagram_connections
          WHERE location_id = ?
          LIMIT 1
        `)
          .bind(
            payload.location_id
          )
          .first();

      if (!connection) {
        return jsonError(
          "Instagram is not connected",
          404
        );
      }

      if (!connection.access_token) {
        return jsonError(
          "Instagram access token is missing",
          400
        );
      }

      /*
      -----------------------------------------------
      STEP 1
      Create Instagram media container
      -----------------------------------------------
      */

      const container =
        await instagramGraph(
          "/me/media",
          connection.access_token,
          {
            method: "POST",
            body: {
              image_url: imageUrl,
              caption: caption || ""
            }
          }
        );

      if (
        !container?.id
      ) {

        console.error(
          "[INSTAGRAM] Container creation failed:",
          container
        );

        return jsonError(
          "Instagram media container could not be created",
          400
        );
      }

      const creationId =
        String(container.id);

      /*
      -----------------------------------------------
      STEP 2
      Publish media container
      -----------------------------------------------
      */

      const published =
        await instagramGraph(
          "/me/media_publish",
          connection.access_token,
          {
            method: "POST",
            body: {
              creation_id:
                creationId
            }
          }
        );

      if (
        !published?.id
      ) {

        console.error(
          "[INSTAGRAM] Media publish failed:",
          published
        );

        return jsonError(
          "Instagram media could not be published",
          400
        );
      }

      /*
      -----------------------------------------------
      SUCCESS
      -----------------------------------------------
      */

      return c.json({

        success: true,

        instagram: {

          id:
            String(
              published.id
            ),

          username:
            connection.instagram_username

        },

        container_id:
          creationId,

        published_media_id:
          String(
            published.id
          )

      });

    } catch (error) {

      console.error(
        "[INSTAGRAM] PUBLISH ERROR:",
        error
      );

      return jsonError(
        error?.message ||
          "Failed to publish to Instagram",
        500
      );

    }

  }
);

/*
=====================================================
7. DISCONNECT
=====================================================
*/

app.delete(
  "/admin/instagram/disconnect",
  async (c) => {

    const payload =
      await authenticate(c);

    if (!payload?.location_id) {
      return jsonError(
        "Unauthorized",
        401
      );
    }

    try {

      await c.env.DB.prepare(`
        DELETE FROM instagram_connections
        WHERE location_id = ?
      `)
        .bind(
          payload.location_id
        )
        .run();

      return c.json({
        success: true,
        connected: false
      });

    } catch (error) {

      console.error(
        "[INSTAGRAM] DISCONNECT ERROR:",
        error
      );

      return jsonError(
        "Failed to disconnect Instagram",
        500
      );
    }
  }
);


/*
=====================================================
META INSTAGRAM WEBHOOK / PRIVACY HELPERS
=====================================================
*/

function base64UrlToUint8Array(value) {
  const normalized = String(value || "")
    .replace(/-/g, "+")
    .replace(/_/g, "/");

  const padded =
    normalized +
    "=".repeat((4 - (normalized.length % 4)) % 4);

  const binary =
    atob(padded);

  const bytes =
    new Uint8Array(binary.length);

  for (let i = 0; i < binary.length; i++) {
    bytes[i] =
      binary.charCodeAt(i);
  }

  return bytes;
}


function uint8ArrayToHex(bytes) {
  return Array.from(bytes)
    .map(
      byte =>
        byte
          .toString(16)
          .padStart(2, "0")
    )
    .join("");
}


async function verifyInstagramSignedRequest(
  signedRequest,
  appSecret
) {

  if (
    !signedRequest ||
    !appSecret
  ) {
    return null;
  }

  const parts =
    String(signedRequest)
      .split(".");

  if (parts.length !== 2) {
    return null;
  }

  const encodedSignature =
    parts[0];

  const encodedPayload =
    parts[1];

  try {

    const signature =
      base64UrlToUint8Array(
        encodedSignature
      );

    const payloadBytes =
      base64UrlToUint8Array(
        encodedPayload
      );

    const key =
      await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(
          appSecret
        ),
        {
          name: "HMAC",
          hash: "SHA-256"
        },
        false,
        ["verify"]
      );

    const valid =
      await crypto.subtle.verify(
        "HMAC",
        key,
        signature,
        new TextEncoder().encode(
          encodedPayload
        )
      );

    if (!valid) {
      console.error(
        "[INSTAGRAM] Invalid signed_request signature"
      );

      return null;
    }

    const payloadText =
      new TextDecoder().decode(
        payloadBytes
      );

    return JSON.parse(
      payloadText
    );

  } catch (error) {

    console.error(
      "[INSTAGRAM] signed_request validation error:",
      error
    );

    return null;
  }
}


/*
=====================================================
META DEAUTHORIZE CALLBACK
=====================================================

POST:
 /api/admin/instagram/deauthorize

Called by Meta when an Instagram user removes
authorization for FoodStop.
=====================================================
*/

app.post(
  "/admin/instagram/deauthorize",
  async (c) => {

    try {

      const form =
        await c.req.parseBody();

      const signedRequest =
        clean(
          form?.signed_request
        );

      const appSecret =
        clean(
          c.env[INSTAGRAM_APP_SECRET]
        );

      if (!signedRequest) {

        console.error(
          "[INSTAGRAM] Deauthorize request missing signed_request"
        );

        return jsonError(
          "Missing signed_request",
          400
        );
      }

      if (!appSecret) {

        console.error(
          "[INSTAGRAM] Missing Instagram app secret"
        );

        return jsonError(
          "Instagram app secret is not configured",
          500
        );
      }

      const payload =
        await verifyInstagramSignedRequest(
          signedRequest,
          appSecret
        );

      if (!payload) {

        return jsonError(
          "Invalid signed_request",
          403
        );
      }

      const instagramUserId =
        clean(
          payload.user_id
        );

      if (!instagramUserId) {

        return jsonError(
          "Instagram user ID missing",
          400
        );
      }

      console.log(
        "[INSTAGRAM] Deauthorize request for:",
        instagramUserId
      );

      await c.env.DB.prepare(`
        DELETE FROM instagram_connections
        WHERE instagram_user_id = ?
      `)
        .bind(
          instagramUserId
        )
        .run();

      console.log(
        "[INSTAGRAM] Connection removed:",
        instagramUserId
      );

      return c.json({
        success: true
      });

    } catch (error) {

      console.error(
        "[INSTAGRAM] DEAUTHORIZE ERROR:",
        error
      );

      return jsonError(
        "Failed to process deauthorization",
        500
      );
    }
  }
);


/*
=====================================================
META DATA DELETION REQUEST
=====================================================

POST:
 /api/admin/instagram/data-deletion

Called by Meta when an Instagram user requests
deletion of their FoodStop-related data.
=====================================================
*/

app.post(
  "/admin/instagram/data-deletion",
  async (c) => {

    try {

      const form =
        await c.req.parseBody();

      const signedRequest =
        clean(
          form?.signed_request
        );

      const appSecret =
        clean(
          c.env[INSTAGRAM_APP_SECRET]
        );

      if (!signedRequest) {

        console.error(
          "[INSTAGRAM] Data deletion request missing signed_request"
        );

        return jsonError(
          "Missing signed_request",
          400
        );
      }

      if (!appSecret) {

        console.error(
          "[INSTAGRAM] Missing Instagram app secret"
        );

        return jsonError(
          "Instagram app secret is not configured",
          500
        );
      }

      const payload =
        await verifyInstagramSignedRequest(
          signedRequest,
          appSecret
        );

      if (!payload) {

        return jsonError(
          "Invalid signed_request",
          403
        );
      }

      const instagramUserId =
        clean(
          payload.user_id
        );

      if (!instagramUserId) {

        return jsonError(
          "Instagram user ID missing",
          400
        );
      }

      console.log(
        "[INSTAGRAM] Data deletion request for:",
        instagramUserId
      );

      /*
      -----------------------------------------------
      Delete FoodStop Instagram connection
      -----------------------------------------------
      */

      await c.env.DB.prepare(`
        DELETE FROM instagram_connections
        WHERE instagram_user_id = ?
      `)
        .bind(
          instagramUserId
        )
        .run();

      /*
      -----------------------------------------------
      Generate confirmation code
      -----------------------------------------------
      */

      const confirmationCode =
        `FS-${crypto.randomUUID()}`;

      const statusUrl =
        `https://foodstop-api.infraforgelabs.workers.dev/api/admin/instagram/data-deletion/status?code=${encodeURIComponent(
          confirmationCode
        )}`;

      console.log(
        "[INSTAGRAM] Data deletion completed:",
        instagramUserId
      );

      return c.json({
        url: statusUrl,
        confirmation_code:
          confirmationCode
      });

    } catch (error) {

      console.error(
        "[INSTAGRAM] DATA DELETION ERROR:",
        error
      );

      return jsonError(
        "Failed to process data deletion",
        500
      );
    }
  }
);


/*
=====================================================
DATA DELETION STATUS
=====================================================

GET:
 /api/admin/instagram/data-deletion/status

Public status endpoint used by Meta.
=====================================================
*/

app.get(
  "/admin/instagram/data-deletion/status",
  async (c) => {

    const code =
      clean(
        c.req.query("code")
      );

    if (!code) {

      return new Response(
        "Missing confirmation code",
        {
          status: 400,
          headers: {
            "Content-Type":
              "text/plain; charset=utf-8"
          }
        }
      );
    }

    return c.json({
      success: true,
      status: "deleted",
      confirmation_code:
        code
    });
  }
);


/*
=====================================================
END INSTAGRAM PRIVACY ENDPOINTS
=====================================================
*/

export default app;
