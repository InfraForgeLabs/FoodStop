/*
============================================================
FOODSTOP MEDIA GENERATION
============================================================

IMAGE
-----
Cloudflare Workers AI
@cf/black-forest-labs/flux-1-schnell

VIDEO
-----
Cloudflare Workers AI
pruna/p-video

VIDEO DEFAULT
-------------
15 seconds
720p
24 fps
draft mode
no audio
no prompt upsampling

STORAGE
-------
Cloudflare R2

locations/{location_id}/images/YYYY/MM/
locations/{location_id}/videos/YYYY/MM/

DATABASE
--------
media_generations

RETENTION
---------
Generated/uploaded media expires after 5 days.

ROUTES
------

POST
/api/admin/media/upload-source-image

POST
/api/admin/media/generate-image

POST
/api/admin/media/generate-video

GET
/api/admin/media/generation/:id

GET
/api/admin/media/generations

GET
/api/admin/media/file/:id

DELETE
/api/admin/media/generation/:id

POST
/api/admin/media/cleanup
============================================================
*/

import {
  Hono
} from "hono";

import {
  authenticate
} from "./auth.js";


/* ============================================================
   CONSTANTS
   ============================================================ */

const IMAGE_MODEL =
  "@cf/black-forest-labs/flux-1-schnell";


const VIDEO_MODEL =
  "pruna/p-video";


const MEDIA_RETENTION_DAYS =
  5;


const MEDIA_BASE_URL =
  "https://foodstop-api.infraforgelabs.workers.dev";


/*
 * Video is deliberately configured for a low-compute
 * marketing preview.
 *
 * 15 seconds is required by FoodStop.
 */
const VIDEO_DURATION_SECONDS =
  15;


const VIDEO_RESOLUTION =
  "720p";


const VIDEO_FPS =
  24;


/*
 * Draft mode produces a lower-quality preview and is
 * intentionally used to reduce generation cost.
 */
const VIDEO_DRAFT =
  true;


/*
 * Restaurant source images.
 */
const MAX_SOURCE_IMAGE_BYTES =
  10 * 1024 * 1024;


/* ============================================================
   JSON ERROR
   ============================================================ */

function jsonError(
  message,
  status = 400
) {

  return new Response(

    JSON.stringify({

      success:
        false,

      error:
        message ||
        "Request failed."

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


/* ============================================================
   BASIC HELPERS
   ============================================================ */

function clean(
  value
) {

  if (
    value === undefined ||
    value === null
  ) {

    return "";

  }


  return String(
    value
  ).trim();

}


/* ============================================================
   CURRENT TIME
   ============================================================ */

function nowIso() {

  return new Date()
    .toISOString();

}


/* ============================================================
   EXPIRATION
   ============================================================ */

function expirationIso() {

  return new Date(

    Date.now() +

    MEDIA_RETENTION_DAYS *
    24 *
    60 *
    60 *
    1000

  ).toISOString();

}


/* ============================================================
   CHANNEL
   ============================================================ */

function normalizeChannel(
  value
) {

  const channel =
    clean(
      value
    ).toLowerCase();


  if (

    channel !==
      "instagram" &&

    channel !==
      "google"

  ) {

    return null;

  }


  return channel;

}


/* ============================================================
   MEDIA TYPE
   ============================================================ */

function normalizeMediaType(
  value
) {

  const type =
    clean(
      value
    ).toLowerCase();


  if (

    type !==
      "image" &&

    type !==
      "video"

  ) {

    return null;

  }


  return type;

}


/* ============================================================
   MIME HELPERS
   ============================================================ */

function extensionFromMime(
  mimeType
) {

  const mime =
    clean(
      mimeType
    ).toLowerCase();


  if (
    mime ===
      "image/jpeg" ||

    mime ===
      "image/jpg"
  ) {

    return "jpg";

  }


  if (
    mime ===
      "image/png"
  ) {

    return "png";

  }


  if (
    mime ===
      "image/webp"
  ) {

    return "webp";

  }


  if (
    mime ===
      "video/mp4"
  ) {

    return "mp4";

  }


  return "bin";

}


/* ============================================================
   SOURCE IMAGE MIME VALIDATION
   ============================================================ */

function isAllowedSourceImageMime(
  mimeType
) {

  const mime =
    clean(
      mimeType
    ).toLowerCase();


  return [

    "image/jpeg",

    "image/jpg",

    "image/png",

    "image/webp"

  ].includes(
    mime
  );

}


/* ============================================================
   R2 KEY
   ============================================================ */

function buildR2Key(
  locationId,
  mediaType,
  generationId,
  extension
) {

  const date =
    new Date();


  const year =
    date.getUTCFullYear();


  const month =
    String(

      date.getUTCMonth() + 1

    ).padStart(
      2,
      "0"
    );


  const folder =
    mediaType ===
      "video"

      ? "videos"

      : "images";


  const random =
    crypto
      .randomUUID()
      .replace(
        /-/g,
        ""
      )
      .substring(
        0,
        10
      );


  const filename =
    `${generationId}-${random}.${extension}`;


  return (

    `locations/` +

    `${locationId}/` +

    `${folder}/` +

    `${year}/` +

    `${month}/` +

    filename

  );

}


/* ============================================================
   BASE64 → UINT8ARRAY
   ============================================================ */

function base64ToUint8Array(
  base64
) {

  const binary =
    atob(
      base64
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
      binary.charCodeAt(
        i
      );

  }


  return bytes;

}


/* ============================================================
   UINT8ARRAY → BASE64
   ============================================================ */

function uint8ArrayToBase64(
  bytes
) {

  let binary =
    "";


  const chunkSize =
    0x8000;


  for (

    let i = 0;

    i < bytes.length;

    i += chunkSize

  ) {

    binary +=
      String.fromCharCode(

        ...bytes.subarray(

          i,

          Math.min(

            i +
              chunkSize,

            bytes.length

          )

        )

      );

  }


  return btoa(
    binary
  );

}


/* ============================================================
   ARRAY BUFFER → DATA URI
   ============================================================ */

function arrayBufferToDataUri(
  arrayBuffer,
  mimeType
) {

  const bytes =
    new Uint8Array(
      arrayBuffer
    );


  return (

    `data:${mimeType};base64,` +

    uint8ArrayToBase64(
      bytes
    )

  );

}


/* ============================================================
   IMAGE MARKETING PROMPT
   ============================================================ */

function buildImagePrompt(
  prompt
) {

  return `

Create a premium restaurant marketing photograph
for FoodStop.

The image will be used for professional restaurant
marketing on Instagram and Google Business.

MARKETING STYLE:

- premium commercial food photography
- realistic food
- highly appetizing presentation
- hero-product composition
- cinematic restaurant lighting
- warm natural highlights
- realistic food texture
- shallow depth of field
- professional advertising photography
- clean premium restaurant background
- strong visual hierarchy
- social-media-friendly framing
- polished restaurant campaign aesthetic
- realistic shadows and reflections
- visually attractive but believable
- food should look freshly prepared
- premium dining experience

IMPORTANT:

Make the food the hero subject.

The result should look like a professional
restaurant advertising campaign rather than
a generic AI image.

AVOID:

- watermarks
- fake logos
- fake prices
- unnecessary text
- malformed people
- distorted food
- unrealistic hands
- extra fingers
- excessive clutter
- cartoon appearance
- plastic-looking food
- obvious CGI appearance
- fake branding
- excessive saturation

RESTAURANT MARKETING REQUEST:

${
  clean(prompt) ||

  "Create an attractive promotional image for the restaurant."
}

`;

}


/* ============================================================
   VIDEO MARKETING PROMPT
   ============================================================ */

function buildVideoPrompt(
  prompt
) {

  return `

Create a premium 15-second restaurant marketing
advertisement from the provided restaurant food image.

The source image is the hero product.

IMPORTANT:

Preserve the exact food, dish, plate, bowl,
garnish and overall presentation from the source image.

Do NOT replace the food with another dish.

MARKETING STYLE:

- premium commercial food advertisement
- cinematic restaurant advertising
- realistic food photography animation
- smooth slow camera movement
- subtle cinematic push-in
- gentle depth/parallax movement
- subtle natural steam when appropriate
- realistic food movement
- warm restaurant atmosphere
- premium highlights
- shallow depth of field
- professional food commercial
- appetizing presentation
- luxury restaurant advertising quality
- social-media-friendly visual
- smooth transitions
- elegant movement
- polished marketing campaign appearance

CAMERA:

Start with the full hero dish.

Slowly move toward the food.

Create subtle cinematic depth.

Keep the food centered and visually dominant.

Do not make the camera move aggressively.

Do not rotate the dish unnaturally.

Do not introduce a new scene.

The video should feel like one continuous
professional restaurant advertisement.

DO NOT ADD:

- text
- subtitles
- captions
- prices
- logos
- watermarks
- fake branding
- fake people
- extra dishes
- extra plates
- distorted hands
- warped objects
- cartoon effects
- excessive camera movement
- scene changes
- unrealistic food deformation
- artificial CGI appearance

MARKETING OBJECTIVE:

${

  clean(prompt) ||

  "Create a premium promotional advertisement for this restaurant dish."

}

`;

}


/* ============================================================
   DELETE MEDIA GENERATION
   ============================================================ */

async function deleteMediaGeneration(
  env,
  generation
) {

  if (!generation) {
    return;
  }


  const generationId =
    generation.id;


  const r2Key =
    generation.r2_key ||
    generation.r2Key ||
    null;


  console.log(
    "[MEDIA] DELETING OLD MEDIA:",
    {
      generationId,
      r2Key,
      mediaType:
        generation.media_type,
      provider:
        generation.provider
    }
  );


  /* ==========================================================
     DELETE R2 OBJECT
     ========================================================== */

  if (
    r2Key &&
    env?.R2_BUCKET
  ) {

    try {

      await env.R2_BUCKET.delete(
        r2Key
      );


      console.log(
        "[MEDIA] OLD R2 OBJECT DELETED:",
        r2Key
      );

    } catch (error) {

      console.error(
        "[MEDIA] R2 DELETE FAILED:",
        {
          generationId,
          r2Key,
          error
        }
      );


      throw new Error(
        `Failed to delete old media from R2: ${
          error?.message ||
          "R2 delete failed"
        }`
      );

    }

  }


  /* ==========================================================
     DELETE DATABASE ROW
     ========================================================== */

  if (
    generationId
  ) {

    await env.DB
      .prepare(`
        DELETE FROM media_generations
        WHERE id = ?
      `)
      .bind(
        generationId
      )
      .run();


    console.log(
      "[MEDIA] OLD MEDIA DB ROW DELETED:",
      generationId
    );

  }

}

/* ============================================================
   CLOUDFLARE IMAGE GENERATION / IMAGE EDITING
   ============================================================ */

const IMAGE_EDIT_MODEL =
  "@cf/black-forest-labs/flux-2-klein-4b";


/* ============================================================
   PREPARE SOURCE IMAGE FOR FLUX.2 KLEIN
   ============================================================ */

async function prepareSourceImageForFlux(
  env,
  sourceImage
) {

  if (
    !sourceImage
  ) {

    throw new Error(
      "Source image is required."
    );

  }


  if (
    !(sourceImage instanceof Blob)
  ) {

    throw new Error(
      `Source image must be a Blob. Received: ${
        Object.prototype.toString.call(
          sourceImage
        )
      }`
    );

  }


  if (
    !env?.IMAGES
  ) {

    throw new Error(
      "Cloudflare Images binding (IMAGES) is not configured."
    );

  }


  /* ==========================================================
     MIME TYPE
     ========================================================== */

  const sourceMime =
    String(
      sourceImage.type ||
      "image/jpeg"
    )
      .toLowerCase()
      .split(";")[0]
      .trim();


  const allowedMimeTypes = [

    "image/jpeg",

    "image/jpg",

    "image/png",

    "image/webp"

  ];


  if (
    !allowedMimeTypes.includes(
      sourceMime
    )
  ) {

    throw new Error(
      `Unsupported source image type: ${sourceMime}. ` +
      `Only JPG, PNG and WEBP are supported.`
    );

  }


  /* ==========================================================
     SIZE
     ========================================================== */

  if (
    sourceImage.size <= 0
  ) {

    throw new Error(
      "Source image is empty."
    );

  }


  if (
    sourceImage.size >
    20 * 1024 * 1024
  ) {

    throw new Error(
      "Source image is too large. Maximum size is 20 MB."
    );

  }


  console.log(
    "[MEDIA] Preparing source image for FLUX.2 Klein:",
    {

      size:
        sourceImage.size,

      type:
        sourceMime

    }
  );


  /* ==========================================================
     SOURCE STREAM
     ========================================================== */

  const sourceStream =
    sourceImage.stream();


  if (
    !sourceStream
  ) {

    throw new Error(
      "Could not create source image stream."
    );

  }


  /* ==========================================================
     CLOUDFLARE IMAGES
     ========================================================== */

  let output;


  try {

    /*
     * IMPORTANT:
     *
     * Cloudflare Images Binding API:
     *
     * env.IMAGES.input(stream)
     *   .transform(...)
     *   .output(...)
     *
     * output() is async.
     *
     * The returned object has response().
     */

    output =
      await env.IMAGES
        .input(
          sourceStream
        )
        .transform({

          width:
            510,

          height:
            510

        })
        .output({

          format:
            "image/jpeg",

          quality:
            85

        });


  } catch (
    transformError
  ) {

    console.error(
      "[MEDIA] CLOUDFLARE IMAGE TRANSFORM ERROR:",
      transformError
    );

    throw new Error(
      transformError?.message ||
      "Cloudflare Images could not prepare the source image."
    );

  }


  if (
    !output
  ) {

    throw new Error(
      "Cloudflare Images returned no transformation result."
    );

  }


  /* ==========================================================
     GET RESPONSE
     ========================================================== */

  let transformedResponse;


  try {

    transformedResponse =
      output.response();


  } catch (
    responseError
  ) {

    console.error(
      "[MEDIA] CLOUDFLARE IMAGE RESPONSE ERROR:",
      responseError
    );

    throw new Error(
      responseError?.message ||
      "Could not read transformed source image."
    );

  }


  if (
    !transformedResponse
  ) {

    throw new Error(
      "Cloudflare Images returned no response."
    );

  }


  /* ==========================================================
     HTTP STATUS
     ========================================================== */

  if (
    !transformedResponse.ok
  ) {

    let errorText =
      "";

    try {

      errorText =
        await transformedResponse.text();

    } catch (
      _
    ) {

      errorText =
        "";

    }


    throw new Error(
      `Source image transformation failed: HTTP ${
        transformedResponse.status
      }${
        errorText
          ? ` - ${errorText.substring(0, 300)}`
          : ""
      }`
    );

  }


  /* ==========================================================
     READ JPEG
     ========================================================== */

  const resizedBytes =
    await transformedResponse.arrayBuffer();


  if (
    !resizedBytes ||
    resizedBytes.byteLength === 0
  ) {

    throw new Error(
      "Source image transformation returned empty data."
    );

  }


  /* ==========================================================
     CREATE NORMALIZED JPEG
     ========================================================== */

  const resizedBlob =
    new Blob(
      [
        resizedBytes
      ],
      {
        type:
          "image/jpeg"
      }
    );


  console.log(
    "[MEDIA] SOURCE IMAGE RESIZED FOR FLUX.2 KLEIN:",
    {

      originalBytes:
        sourceImage.size,

      resizedBytes:
        resizedBlob.size,

      originalType:
        sourceMime,

      outputType:
        resizedBlob.type

    }
  );


  return resizedBlob;

}

/* ============================================================
   DYNAMIC RESTAURANT MARKETING CREATIVE
   ============================================================ */

const MARKETING_CREATIVES = [

  {
    id: "bold-fast-food",
    name: "Bold Fast Food Campaign",

    keywords: [
      "fries",
      "burger",
      "wrap",
      "shawarma",
      "nugget",
      "fried",
      "wings",
      "sandwich"
    ],

    prompt: `
Create a bold, high-impact fast-food advertising campaign.

VISUAL DIRECTION:
- dramatic dark restaurant environment
- strong warm orange/red highlights
- deep blacks and rich contrast
- hero-product composition
- food filling most of the frame
- dramatic directional lighting
- appetizing crispy texture
- subtle atmospheric depth
- premium commercial advertising photography
- energetic social-media composition

The result should feel like a professionally designed
fast-food campaign rather than a normal food photograph.
`
  },

  {
    id: "street-food",
    name: "Street Food Campaign",

    keywords: [
      "quesadilla",
      "taco",
      "roll",
      "momo",
      "chaat",
      "kebab",
      "street",
      "tikka"
    ],

    prompt: `
Create a premium modern street-food advertising campaign.

VISUAL DIRECTION:
- contemporary street-food atmosphere
- warm cinematic lighting
- textured restaurant environment
- subtle urban character
- rich natural food colors
- close hero-food perspective
- dynamic composition
- shallow depth of field
- realistic steam where appropriate
- appetizing texture
- premium but energetic presentation

Make the food feel freshly prepared at a popular
premium street-food restaurant.
`
  },

  {
    id: "premium-dark",
    name: "Premium Restaurant",

    keywords: [
      "steak",
      "pasta",
      "pizza",
      "platter",
      "premium",
      "special",
      "combo"
    ],

    prompt: `
Create a sophisticated premium restaurant advertising campaign.

VISUAL DIRECTION:
- elegant dark restaurant environment
- cinematic directional lighting
- refined table surface
- warm highlights
- controlled shadows
- shallow depth of field
- sophisticated composition
- premium plating
- realistic reflections
- luxurious restaurant atmosphere
- editorial food photography

The result should feel like a professional restaurant
campaign photographed by a high-end commercial food photographer.
`
  },

  {
    id: "indian-rich",
    name: "Rich Indian Food Campaign",

    keywords: [
      "biryani",
      "butter chicken",
      "paneer",
      "dal",
      "curry",
      "naan",
      "thali",
      "masala",
      "tandoori"
    ],

    prompt: `
Create a premium Indian restaurant advertising campaign.

VISUAL DIRECTION:
- rich warm golden lighting
- deep natural reds and earthy tones
- elegant Indian restaurant atmosphere
- subtle brass/copper table elements
- cinematic shadows
- rich food texture
- appetizing steam where appropriate
- premium presentation
- authentic restaurant environment
- sophisticated Indian food photography

Make the food look rich, authentic, freshly prepared
and professionally styled for restaurant advertising.
`
  },

  {
    id: "fresh-natural",
    name: "Fresh Natural Campaign",

    keywords: [
      "salad",
      "healthy",
      "fruit",
      "vegetable",
      "bowl",
      "fresh",
      "smoothie"
    ],

    prompt: `
Create a fresh premium lifestyle food campaign.

VISUAL DIRECTION:
- bright natural daylight
- clean premium environment
- fresh natural colors
- subtle greenery
- elegant modern table surface
- soft shadows
- realistic ingredients
- appetizing freshness
- shallow depth of field
- premium lifestyle photography

The result should feel fresh, healthy, natural and modern.
`
  },

  {
    id: "dessert-luxury",
    name: "Luxury Dessert Campaign",

    keywords: [
      "cake",
      "brownie",
      "dessert",
      "ice cream",
      "waffle",
      "pancake",
      "chocolate",
      "cookie",
      "pastry"
    ],

    prompt: `
Create a luxurious dessert advertising campaign.

VISUAL DIRECTION:
- elegant premium setting
- dramatic but soft lighting
- rich chocolate/caramel/golden tones where appropriate
- beautiful dessert styling
- shallow depth of field
- sophisticated composition
- appetizing texture
- subtle highlights
- premium editorial food photography

Make the dessert look indulgent, luxurious and irresistible.
`
  },

  {
    id: "cafe-lifestyle",
    name: "Cafe Lifestyle Campaign",

    keywords: [
      "coffee",
      "cafe",
      "tea",
      "latte",
      "cappuccino",
      "shake"
    ],

    prompt: `
Create a premium modern cafe lifestyle campaign.

VISUAL DIRECTION:
- warm natural cafe lighting
- wooden or textured cafe surface
- soft morning atmosphere
- gentle background blur
- realistic steam where appropriate
- cozy premium environment
- natural shadows
- lifestyle photography
- sophisticated composition

The image should feel like a premium modern cafe advertisement.
`
  },

  {
    id: "summer-refreshing",
    name: "Summer Refreshing Campaign",

    keywords: [
      "juice",
      "lemonade",
      "mocktail",
      "drink",
      "smoothie",
      "milkshake",
      "cold"
    ],

    prompt: `
Create a premium refreshing summer beverage campaign.

VISUAL DIRECTION:
- bright energetic environment
- fresh vibrant lighting
- realistic condensation
- refreshing atmosphere
- clean premium surface
- subtle splash or freshness cues where appropriate
- shallow depth of field
- modern commercial beverage photography

Make the beverage look extremely refreshing and desirable.
`
  }

];

/* ============================================================
   SELECT CREATIVE DIRECTION
   ============================================================ */

function selectMarketingCreative(
  dishName = "",
  prompt = "",
  generationId = null
) {

  const text =
    `${dishName} ${prompt}`
      .toLowerCase();

  const matched =
    MARKETING_CREATIVES.filter(
      creative =>
        creative.keywords.some(
          keyword =>
            text.includes(
              keyword
            )
        )
    );

  /*
   * If we know the dish category,
   * use an appropriate creative.
   */

  if (matched.length) {

    /*
     * Rotate between matching styles
     * so repeated generations don't
     * always look identical.
     */

    const index =
      generationId
        ? Number(generationId) %
          matched.length
        : 0;

    return matched[index];

  }

  /*
   * Generic fallback.
   */

  return {

    id:
      "premium-editorial",

    name:
      "Premium Editorial Campaign",

    prompt: `
Create a premium professional restaurant
advertising campaign.

VISUAL DIRECTION:
- cinematic commercial food photography
- sophisticated environment
- dramatic directional lighting
- shallow depth of field
- strong hero-food composition
- premium restaurant atmosphere
- realistic texture
- natural colors
- professional advertising photography

Create a completely new photographic composition.
`
  };

}

/* ============================================================
   DETECT COMBO / MEAL
   ============================================================ */

function searchableIsCombo(
  dishName,
  prompt
) {

  const text =
    `${dishName || ""} ${prompt || ""}`
      .toLowerCase();


  const comboKeywords = [
    "combo",
    "meal",
    "meal deal",
    "platter",
    "family meal",
    "family combo",
    "value meal",
    "bucket",
    "box",
    "meal box",
    "food combo",
    "combo meal"
  ];


  return comboKeywords.some(
    keyword =>
      text.includes(
        keyword
      )
  );

}

/*=============================================================
   GENERATE / EDIT IMAGE
   ============================================================= */

async function generateImageWithCloudflareAI(
  env,
  prompt,
  sourceImage = null,
  options = {}
) {

  /* ==========================================================
     AI BINDING
     ========================================================== */

  if (
    !env?.AI
  ) {

    throw new Error(
      "Cloudflare Workers AI binding (AI) is not configured."
    );

  }


  /* ==========================================================
     SOURCE IMAGE REQUIRED
     ========================================================== */

  if (
    !sourceImage
  ) {

    throw new Error(
      "Source image is required for restaurant marketing image generation."
    );

  }


  /* ==========================================================
     IDENTIFIERS
     ========================================================== */

  const dishName =
    clean(
      options?.dishName ||
      ""
    ) ||
    "restaurant dish";


  const generationId =
    options?.generationId ||
    null;


  const sourceGenerationId =
    options?.sourceGenerationId ||
    null;


  const contentId =
    options?.contentId ||
    null;


  const channel =
    options?.channel ||
    "instagram";


  const contentType =
    clean(
      options?.contentType ||
      options?.type ||
      ""
    ).toLowerCase();


  /*
   * Restaurant brand.
   *
   * Can be supplied by the route later:
   *
   * options.restaurantName
   *
   * For Street Feast we default to Street Feast.
   */

  const restaurantName =
    clean(
      options?.restaurantName ||
      "Street Feast"
    );


  /* ==========================================================
     CLEAN USER PROMPT
     ========================================================== */

  const userPrompt =
    clean(
      prompt
    );


  if (
    !userPrompt
  ) {

    throw new Error(
      "Marketing prompt is required."
    );

  }


  /* ==========================================================
     LOG
     ========================================================== */

  console.log(
    "[MEDIA] IMAGE EDIT MODE:",
    {

      sourceType:
        Object.prototype.toString.call(
          sourceImage
        ),

      sourceSize:
        sourceImage?.size ||
        null,

      sourceMime:
        sourceImage?.type ||
        null,

      restaurantName,

      dishName,

      generationId,

      sourceGenerationId,

      contentId,

      channel,

      contentType,

      userPrompt

    }
  );


  /* ==========================================================
     PREPARE SOURCE IMAGE
     ========================================================== */

  const imageBlob =
    await prepareSourceImageForFlux(
      env,
      sourceImage
    );


  if (
    !imageBlob
  ) {

    throw new Error(
      "Prepared source image is empty."
    );

  }


  if (
    !imageBlob.size
  ) {

    throw new Error(
      "Prepared source image contains no data."
    );

  }


  console.log(
    "[MEDIA] IMAGE EDIT SOURCE READY:",
    {

      size:
        imageBlob.size,

      type:
        imageBlob.type,

      generationId,

      sourceGenerationId

    }
  );


  /* ==========================================================
     COMBO DETECTION
     ========================================================== */

  const isCombo =
    (
      contentType === "combo" ||
      contentType === "meal" ||
      searchableIsCombo(
        dishName,
        userPrompt
      )
    );


  /* ==========================================================
     FOOD IDENTITY
     ========================================================== */

  const foodIdentityInstruction =
    isCombo

      ? `

============================================================
FOOD IDENTITY — COMBO / MEAL
============================================================

IMAGE 0 contains a restaurant combo or meal.

The COMPLETE combo shown in IMAGE 0 must remain
recognizable in the final image.

Preserve every important food component.

Preserve:

- every main food item
- every side
- fries
- drinks
- sauces
- dips
- garnishes
- accompaniments
- serving vessels where appropriate
- recognizable portion sizes
- recognizable food preparation

The final image must still clearly represent
the same restaurant combo.

Do NOT:

- remove a combo item
- replace a combo item
- turn the combo into one dish
- merge unrelated foods
- invent unrelated food
- remove fries
- remove drinks
- remove sauces
- remove sides
- remove important accompaniments

The USER'S PROMPT controls the creative style,
marketing design and atmosphere.

The actual food identity comes from IMAGE 0.

`

      : `

============================================================
FOOD IDENTITY — SINGLE DISH
============================================================

IMAGE 0 contains the actual restaurant dish.

The final image must preserve the identity of
the real food shown in IMAGE 0.

Preserve:

- same dish
- same primary food
- same important ingredients
- same existing sauces
- same seasoning
- same garnish
- same serving vessel where appropriate
- same realistic portion
- same food type
- same recognizable preparation
- same important visual characteristics

The customer should immediately recognize
the same real dish.

Do NOT replace the dish with another food.

Do NOT invent unrelated ingredients.

Do NOT turn the dish into another meal.

Do NOT fundamentally redesign the food.

Create photographic and advertising creativity
around the actual food.

`;


  /* ==========================================================
     MASTER MARKETING PROMPT
     
     IMPORTANT:
     
     The user's prompt controls the campaign.
     
     TEXT IS NOW ALLOWED.
     
     This is intentionally different from the old
     version, which explicitly prohibited readable text.
     ========================================================== */

  const marketingPrompt = `

CREATE A PROFESSIONAL RESTAURANT MARKETING ADVERTISEMENT.

============================================================
RESTAURANT
============================================================

Brand:
${restaurantName}

============================================================
PRODUCT
============================================================

${dishName}

============================================================
USER'S MARKETING BRIEF
============================================================

${userPrompt}

============================================================
CORE INSTRUCTION
============================================================

The USER'S MARKETING BRIEF is the primary creative
direction for the advertisement.

Follow the user's requested:

- campaign style
- visual style
- mood
- atmosphere
- lighting
- environment
- background
- camera angle
- perspective
- composition
- color palette
- typography style
- branding
- marketing message
- advertising layout

Do not replace the user's requested style
with a generic campaign.

Do not automatically choose another campaign.

Do not automatically turn the image into
a luxury campaign, fast-food campaign,
street-food campaign, editorial campaign,
Indian campaign, Italian campaign, dessert
campaign or beverage campaign unless the
user requests it.

============================================================
${foodIdentityInstruction}
============================================================

============================================================
SOURCE IMAGE
============================================================

IMAGE 0 is the ORIGINAL restaurant food photograph.

Use IMAGE 0 as the visual reference for
the actual food.

The final result must be a NEW professional
restaurant marketing advertisement.

Do not simply apply a filter to IMAGE 0.

Do not simply sharpen IMAGE 0.

Do not simply brighten IMAGE 0.

Do not simply upscale IMAGE 0.

Create a substantially new advertising photograph
and composition according to the user's prompt.

============================================================
PHOTOGRAPHIC TRANSFORMATION
============================================================

Create a professional commercial restaurant
photograph around the real food.

Where requested by the user, change:

- camera angle
- camera perspective
- framing
- crop
- composition
- background
- environment
- table or surface
- lighting
- shadows
- depth of field
- atmosphere
- color grading
- surrounding props

The food itself must remain recognizable.

============================================================
CAMERA
============================================================

Use professional commercial food photography.

Use:

- realistic professional camera rendering
- premium lens characteristics
- attractive food perspective
- realistic depth of field
- strong subject separation
- cinematic depth
- professional exposure
- commercial advertising quality

If the user requests a specific camera angle,
follow it.

If the user does not specify one,
choose an attractive professional food-photography
perspective.

============================================================
LIGHTING
============================================================

Follow the user's requested lighting.

If the user requests:

- dramatic lighting
- warm lighting
- natural lighting
- studio lighting
- neon lighting
- daylight
- moody lighting
- cinematic lighting

follow that direction.

Otherwise use professional commercial
restaurant lighting.

============================================================
BACKGROUND / ENVIRONMENT
============================================================

Follow the user's requested environment.

Create a believable photographic environment
appropriate to the campaign.

The environment should support the food
and remain secondary to the hero product.

Do not copy the original background unless
the user's prompt specifically asks for it.

============================================================
ADVERTISING COMPOSITION
============================================================

The food is the HERO PRODUCT.

Create a professional advertising layout.

Use:

- clear visual hierarchy
- strong hero-food presentation
- intentional negative space
- professional framing
- attractive perspective
- realistic depth
- strong foreground/background separation
- premium commercial styling

Typography and branding must complement
the food rather than completely cover it.

============================================================
MARKETING TYPOGRAPHY
============================================================

IMPORTANT:

TEXT GENERATION IS ALLOWED.

If the USER'S MARKETING BRIEF requests text,
render that requested text visibly in the image.

For example, the user may request:

Brand:
STREET FEAST

Product:
CHICKEN LOADED FRIES

Headline:
CRISPY. CHEESY. LOADED.

Tagline:
BIG FLAVOUR. BIG CRAVING.

When text is requested:

- reproduce the requested wording
- preserve spelling
- preserve capitalization
- preserve punctuation
- make it readable
- use professional advertising typography
- make the hierarchy clear
- integrate it naturally into the composition
- keep text away from important food details
- use appropriate contrast
- make the restaurant brand visually recognizable

DO NOT invent additional marketing claims.

DO NOT invent prices.

DO NOT invent offers.

DO NOT invent reviews.

DO NOT invent awards.

DO NOT invent phone numbers.

DO NOT invent addresses.

DO NOT invent website URLs.

DO NOT invent menu information.

Only render marketing text that is explicitly
requested by the USER'S MARKETING BRIEF or
the supplied restaurant/product information.

============================================================
TEXT ACCURACY
============================================================

When the user explicitly provides text,
attempt to reproduce it EXACTLY.

Pay special attention to:

- spelling
- individual words
- capitalization
- punctuation
- numbers
- brand names
- product names

NEVER intentionally generate:

- random letters
- gibberish
- fake words
- distorted typography
- meaningless symbols

The requested brand and product name should
be the most important readable text elements.

============================================================
BRAND
============================================================

When the user requests restaurant branding,
make the restaurant name visually prominent.

For this restaurant:

${restaurantName}

If the user's prompt requests the brand name,
display:

${restaurantName}

Do not invent a different restaurant name.

============================================================
PRODUCT NAME
============================================================

The product is:

${dishName}

If the user's prompt requests the product name,
display it clearly and prominently.

Do not change the product name.

============================================================
SOCIAL MEDIA FORMAT
============================================================

Create a vertical portrait advertisement.

Target aspect ratio:

4:5

Target resolution:

1024 x 1280

The important food, brand and requested
marketing text should remain inside the safe
central area of the composition.

============================================================
PEOPLE
============================================================

Do NOT generate:

- people
- hands
- fingers
- faces
- human bodies

unless the USER'S MARKETING BRIEF explicitly
requests a human element.

============================================================
FOOD REALISM
============================================================

The food must remain:

- realistic
- appetizing
- photographic
- believable
- naturally textured
- properly proportioned

Do NOT create:

- plastic food
- CGI food
- illustration
- cartoon food
- distorted food
- impossible ingredients
- unrelated food

============================================================
FINAL OBJECTIVE
============================================================

Create a professional restaurant marketing
advertisement based on the actual uploaded food.

The result should communicate:

REAL RESTAURANT FOOD
+
USER'S MARKETING IDEA
+
PROFESSIONAL FOOD PHOTOGRAPHY
+
PROFESSIONAL ADVERTISING DESIGN

The final image should look like a professional
restaurant marketing campaign created specifically
for the restaurant.

============================================================
USER'S ORIGINAL MARKETING BRIEF
============================================================

${userPrompt}

`.trim();


  /* ==========================================================
     BUILD MULTIPART FORM
     ========================================================== */

  const form =
    new FormData();


  /* ==========================================================
     SOURCE IMAGE
     ========================================================== */

  form.append(
    "input_image_0",
    imageBlob,
    getSourceImageFileName(
      imageBlob
    )
  );


  /* ==========================================================
     PROMPT
     ========================================================== */

  form.append(
    "prompt",
    marketingPrompt
  );


  /* ==========================================================
     OUTPUT SIZE
     ========================================================== */

  form.append(
    "width",
    "1024"
  );


  form.append(
    "height",
    "1280"
  );


  /* ==========================================================
     GUIDANCE
     
     Keep moderate.
     
     Too high:
     - can distort food
     - can over-follow text
     - can reduce realism
     
     6 is a reasonable starting point.
     ========================================================== */

  const guidance =
    6;


  form.append(
    "guidance",
    String(
      guidance
    )
  );


  /* ==========================================================
     SERIALIZE MULTIPART
     ========================================================== */

  const formResponse =
    new Response(
      form
    );


  const formStream =
    formResponse.body;


  const formContentType =
    formResponse.headers.get(
      "content-type"
    );


  if (
    !formStream ||
    !formContentType
  ) {

    throw new Error(
      "Could not construct multipart image request."
    );

  }


  /* ==========================================================
     LOG
     ========================================================== */

  console.log(
    "[MEDIA] RUNNING FLUX.2 KLEIN MARKETING AD:",
    {

      model:
        IMAGE_EDIT_MODEL,

      restaurantName,

      dishName,

      generationId,

      sourceGenerationId,

      contentId,

      channel,

      contentType,

      isCombo,

      inputBytes:
        imageBlob.size,

      output:
        "1024x1280",

      guidance,

      prompt:
        userPrompt

    }
  );


  /* ==========================================================
     RUN CLOUDFLARE AI
     ========================================================== */

  const result =
    await env.AI.run(
      IMAGE_EDIT_MODEL,
      {

        multipart: {

          body:
            formStream,

          contentType:
            formContentType

        }

      }
    );


  /* ==========================================================
     VALIDATE RESULT
     ========================================================== */

  if (
    !result?.image
  ) {

    throw new Error(
      "Cloudflare AI returned no edited image."
    );

  }


  console.log(
    "[MEDIA] FLUX.2 KLEIN MARKETING IMAGE COMPLETED:",
    {

      restaurantName,

      dishName,

      generationId,

      sourceGenerationId,

      contentId,

      channel,

      isCombo

    }
  );


  /* ==========================================================
     RETURN
     ========================================================== */

  return {

    base64:
      result.image,

    mimeType:
      "image/jpeg",

    provider:
      "cloudflare",

    model:
      IMAGE_EDIT_MODEL,

    generationId,

    sourceGenerationId,

    contentId,

    channel,

    contentType

  };

}

/* ============================================================
   SOURCE IMAGE FILE NAME
   ============================================================ */

function getSourceImageFileName(
  imageBlob
) {

  const mimeType =
    String(
      imageBlob?.type ||
      "image/jpeg"
    )
      .toLowerCase();


  if (
    mimeType === "image/png"
  ) {

    return "food-reference.png";

  }


  if (
    mimeType === "image/webp"
  ) {

    return "food-reference.webp";

  }


  return "food-reference.jpg";

}



/* ============================================================
   IMAGE MIME TYPE → EXTENSION
   ============================================================ */

function getImageExtension(
  mimeType
) {

  switch (
    String(
      mimeType
    ).toLowerCase()
  ) {

    case "image/png":
      return "png";

    case "image/webp":
      return "webp";

    case "image/jpeg":
    case "image/jpg":
    default:
      return "jpg";

  }

}

/* ============================================================
   GENERATE / EDIT VIDEO
   ============================================================ */

async function generateVideoWithCloudflareAI(
  env,
  {
    imageDataUri,
    prompt
  }
) {

  if (
    !env?.AI
  ) {

    throw new Error(

      "Cloudflare Workers AI binding (AI) is not configured."

    );

  }


  if (
    !imageDataUri
  ) {

    throw new Error(

      "An input image is required for video generation."

    );

  }


  /*
   * P-Video image-to-video.
   *
   * COST CONTROL:
   *
   * 15 seconds  -> required FoodStop minimum
   * 720p        -> cheaper than 1080p
   * 24 fps      -> lower than 48 fps
   * draft       -> lower-cost preview
   * no audio    -> avoids unnecessary audio generation
   * no prompt upsampling -> avoids extra prompt processing
   *
   * P-Video supports up to 20 seconds.
   */

  const result =
    await env.AI.run(

      VIDEO_MODEL,

      {

        prompt:

          buildVideoPrompt(
            prompt
          ),

        image:
          imageDataUri,

        duration:
          VIDEO_DURATION_SECONDS,

        resolution:
          VIDEO_RESOLUTION,

        fps:
          VIDEO_FPS,

        /*
         * Required by P-Video.
         *
         * Image input causes the model to use
         * the source image composition.
         */
        aspect_ratio:
          "9:16",

        /*
         * Lower-cost preview.
         */
        draft:
          VIDEO_DRAFT,

        /*
         * Food marketing video does not need
         * generated audio for the first version.
         */
        save_audio:
          false,

        /*
         * Avoid additional prompt processing.
         */
        prompt_upsampling:
          false,

        /*
         * Keep safety filtering enabled.
         */
        disable_safety_filter:
          false

      }

    );


  const videoUrl =

    result?.video ||

    result?.result?.video;


  if (
    !videoUrl
  ) {

    throw new Error(

      "Cloudflare P-Video returned no video URL."

    );

  }


  return {

    videoUrl,

    provider:
      "cloudflare",

    model:
      VIDEO_MODEL

  };

}


/* ============================================================
   R2 UPLOAD
   ============================================================ */

async function uploadToR2(
  env,
  {
    key,
    body,
    contentType
  }
) {

  if (
    !env?.R2_BUCKET
  ) {

    throw new Error(

      "R2_BUCKET binding is not configured."

    );

  }


  await env.R2_BUCKET.put(

    key,

    body,

    {

      httpMetadata: {

        contentType:

          contentType ||

          "application/octet-stream"

      },

      customMetadata: {

        foodstop:
          "media"

      }

    }

  );


  return key;

}


/* ============================================================
   CREATE D1 RECORD
   ============================================================ */

async function createGeneration(
  db,
  data
) {

  const result =
    await db.prepare(`

      INSERT INTO media_generations (

        location_id,

        content_id,

        channel,

        media_type,

        status,

        source_image_url,

        prompt,

        r2_key,

        file_name,

        mime_type,

        media_url,

        provider,

        provider_job_id,

        error_message,

        expires_at,

        created_at,

        updated_at

      )

      VALUES (

        ?, ?, ?, ?, ?, ?,

        ?, ?, ?, ?, ?, ?,

        ?, ?, ?, ?, ?

      )

    `)

    .bind(

      data.locationId,

      data.contentId ||
        null,

      data.channel,

      data.mediaType,

      data.status,

      data.sourceImageUrl ||
        null,

      data.prompt ||
        null,

      data.r2Key ||
        null,

      data.fileName ||
        null,

      data.mimeType ||
        null,

      data.mediaUrl ||
        null,

      data.provider ||
        null,

      data.providerJobId ||
        null,

      data.errorMessage ||
        null,

      data.expiresAt,

      nowIso(),

      nowIso()

    )

    .run();


  return Number(

    result.meta.last_row_id

  );

}


/* ============================================================
   UPDATE D1 RECORD
   ============================================================ */

async function updateGeneration(
  db,
  id,
  fields
) {

  const updates =
    [];

  const values =
    [];


  if (
    fields.status !==
    undefined
  ) {

    updates.push(
      "status = ?"
    );

    values.push(
      fields.status
    );

  }


  if (
    fields.r2Key !==
    undefined
  ) {

    updates.push(
      "r2_key = ?"
    );

    values.push(
      fields.r2Key
    );

  }


  if (
    fields.fileName !==
    undefined
  ) {

    updates.push(
      "file_name = ?"
    );

    values.push(
      fields.fileName
    );

  }


  if (
    fields.mimeType !==
    undefined
  ) {

    updates.push(
      "mime_type = ?"
    );

    values.push(
      fields.mimeType
    );

  }


  if (
    fields.mediaUrl !==
    undefined
  ) {

    updates.push(
      "media_url = ?"
    );

    values.push(
      fields.mediaUrl
    );

  }


  if (
    fields.provider !==
    undefined
  ) {

    updates.push(
      "provider = ?"
    );

    values.push(
      fields.provider
    );

  }


  if (
    fields.providerJobId !==
    undefined
  ) {

    updates.push(
      "provider_job_id = ?"
    );

    values.push(
      fields.providerJobId
    );

  }


  if (
    fields.errorMessage !==
    undefined
  ) {

    updates.push(
      "error_message = ?"
    );

    values.push(
      fields.errorMessage
    );

  }


  updates.push(
    "updated_at = ?"
  );


  values.push(
    nowIso()
  );


  values.push(
    id
  );


  if (
    !updates.length
  ) {

    return;

  }


  await db.prepare(`

    UPDATE media_generations

    SET ${updates.join(", ")}

    WHERE id = ?

  `)

  .bind(
    ...values
  )

  .run();

}

/* ============================================================
   REPLACE PREVIOUS MEDIA FOR CONTENT
   ============================================================ */

async function replacePreviousContentMedia(
  db,
  {
    locationId,
    contentId,
    channel
  }
) {
  if (!contentId) {
    return;
  }

  await db.prepare(`
    UPDATE media_generations
    SET
      status = 'replaced',
      updated_at = ?
    WHERE location_id = ?
      AND content_id = ?
      AND channel = ?
      AND status IN (
        'uploaded',
        'processing',
        'completed'
      )
  `)
  .bind(
    nowIso(),
    locationId,
    String(contentId),
    channel
  )
  .run();
}

/* ============================================================
   FIND GENERATION
   ============================================================ */

async function findGeneration(
  db,
  id,
  locationId
) {

  return await db.prepare(`

    SELECT *

    FROM media_generations

    WHERE id = ?

      AND location_id = ?

    LIMIT 1

  `)

  .bind(

    id,

    locationId

  )

  .first();

}


/* ============================================================
   AUTH
   ============================================================ */

async function requireLocation(
  c
) {

  const payload =
    await authenticate(
      c
    );


  if (
    !payload?.location_id
  ) {

    return {

      payload:
        null,

      error:
        jsonError(
          "Unauthorized",
          401
        )

    };

  }


  return {

    payload,

    error:
      null

  };

}


/* ============================================================
   UPLOAD USER SOURCE IMAGE
   ============================================================ */

export async function uploadSourceImageRoute(
  c
) {

  const {

    payload,

    error

  } = await requireLocation(
    c
  );


  if (
    error
  ) {

    return error;

  }


  try {

    const form =
      await c.req.formData();


    const file =
      form.get(
        "image"
      );


    const channel =
      normalizeChannel(
        form.get(
          "channel"
        )
      );


    const contentId =
      clean(
        form.get(
          "content_id"
        )
      ) || null;


    /* ========================================================
       VALIDATE FILE
       ======================================================== */

    if (
      !(file instanceof File)
    ) {

      return jsonError(
        "image file is required.",
        400
      );

    }


    if (
      !isAllowedSourceImageMime(
        file.type
      )
    ) {

      return jsonError(
        "Only JPG, PNG and WEBP images are supported.",
        400
      );

    }


    if (
      file.size >
      MAX_SOURCE_IMAGE_BYTES
    ) {

      return jsonError(
        "Image is too large. Maximum size is 10 MB.",
        400
      );

    }


    const finalChannel =
      channel ||
      "instagram";


    /* ========================================================
       READ FILE
       ======================================================== */

    const bytes =
      await file.arrayBuffer();


    const extension =
      extensionFromMime(
        file.type
      );


    const expiresAt =
      expirationIso();


    /* ========================================================
       CREATE NEW GENERATION FIRST
       ======================================================== */

    /*
     * IMPORTANT:
     *
     * We intentionally DO NOT delete the old image yet.
     *
     * First:
     *
     * 1. Create new DB generation.
     * 2. Upload new image to R2.
     * 3. Confirm upload succeeded.
     *
     * Only then do we delete the previous source image.
     */

     const newGenerationId =
       await createGeneration(
         c.env.DB,
         {
           locationId:
             payload.location_id,

           contentId,

           channel,

           mediaType:
             "image",

           status:
             "processing",

           sourceImageUrl,

           prompt:
             userPrompt,

           provider:
             "cloudflare",

           expiresAt
         }
       );


    try {

      /* ======================================================
         BUILD R2 KEY
         ====================================================== */

      const r2Key =
        buildR2Key(
          payload.location_id,
          "image",
          generationId,
          extension
        );


      console.log(
        "[MEDIA] Uploading NEW source image:",
        {
          generationId,
          r2Key,
          contentId,
          locationId:
            payload.location_id,
          channel:
            finalChannel,
          mimeType:
            file.type,
          size:
            file.size
        }
      );


      /* ======================================================
         UPLOAD NEW IMAGE
         ====================================================== */

      await uploadToR2(
        c.env,
        {

          key:
            r2Key,

          body:
            bytes,

          contentType:
            file.type

        }
      );


      console.log(
        "[MEDIA] NEW SOURCE IMAGE UPLOADED:",
        {
          generationId,
          r2Key
        }
      );


      /* ======================================================
         VERIFY NEW R2 OBJECT
         ====================================================== */

      const uploadedObject =
        await c.env.R2_BUCKET.get(
          r2Key
        );


      if (
        !uploadedObject
      ) {

        throw new Error(
          "Uploaded source image could not be verified in R2."
        );

      }


      /* ======================================================
         FILE NAME
         ====================================================== */

      const fileName =
        r2Key
          .split("/")
          .pop();


      /* ======================================================
         MEDIA URL
         ====================================================== */

      const mediaUrl =
        `${MEDIA_BASE_URL}` +
        `/api/admin/media/file/` +
        `${generationId}`;


      /* ======================================================
         FIND PREVIOUS USER SOURCE IMAGE
         ====================================================== */

      const previousSourceImage =
        await c.env.DB
          .prepare(`
            SELECT
              id,
              location_id,
              content_id,
              channel,
              media_type,
              status,
              provider,
              r2_key,
              file_name,
              mime_type
            FROM media_generations
            WHERE
              location_id = ?
              AND provider = 'user'
              AND media_type = 'image'
              AND id != ?
              AND (
                content_id = ?
                OR (
                  content_id IS NULL
                  AND ? IS NULL
                )
              )
            ORDER BY id DESC
            LIMIT 1
          `)
          .bind(
            payload.location_id,
            generationId,
            contentId,
            contentId
          )
          .first();


      /* ======================================================
         DELETE PREVIOUS USER SOURCE IMAGE
         ====================================================== */

      if (
        previousSourceImage
      ) {

        console.log(
          "[MEDIA] Replacing previous source image:",
          {
            oldGenerationId:
              previousSourceImage.id,

            oldR2Key:
              previousSourceImage.r2_key,

            newGenerationId:
              generationId,

            contentId
          }
        );


        await deleteMediaGeneration(
          c.env,
          previousSourceImage
        );

      }


      /* ======================================================
         MARK NEW GENERATION UPLOADED
         ====================================================== */

      await updateGeneration(
        c.env.DB,
        generationId,
        {

          status:
            "uploaded",

          r2Key,

          fileName,

          mimeType:
            file.type,

          mediaUrl,

          provider:
            "user"

        }
      );


      /* ======================================================
         SUCCESS
         ====================================================== */

      console.log(
        "[MEDIA] SOURCE IMAGE REPLACED SUCCESSFULLY:",
        {
          generationId,
          r2Key,
          contentId
        }
      );


      return c.json({

        success:
          true,

        generation: {

          id:
            generationId,

          location_id:
            payload.location_id,

          content_id:
            contentId,

          channel:
            finalChannel,

          media_type:
            "image",

          status:
            "uploaded",

          provider:
            "user",

          r2_key:
            r2Key,

          file_name:
            fileName,

          mime_type:
            file.type,

          media_url:
            mediaUrl,

          expires_at:
            expiresAt

        }

      });


    } catch (
      uploadError
    ) {

      console.error(
        "[MEDIA] SOURCE IMAGE UPLOAD ERROR:",
        uploadError
      );


      /*
       * If the new upload failed after the generation
       * record was created, remove the new R2 object
       * if one was created.
       */

      try {

        const failedRow =
          await c.env.DB
            .prepare(`
              SELECT
                r2_key
              FROM media_generations
              WHERE id = ?
              LIMIT 1
            `)
            .bind(
              generationId
            )
            .first();


        if (
          failedRow?.r2_key
        ) {

          await c.env.R2_BUCKET.delete(
            failedRow.r2_key
          );

        }

      } catch (
        cleanupError
      ) {

        console.error(
          "[MEDIA] FAILED TO CLEAN UP NEW SOURCE IMAGE:",
          cleanupError
        );

      }


      await updateGeneration(
        c.env.DB,
        generationId,
        {

          status:
            "failed",

          errorMessage:
            uploadError?.message ||
            "Source image upload failed."

        }
      );


      throw uploadError;

    }


  } catch (
    error
  ) {

    console.error(
      "[MEDIA] SOURCE IMAGE UPLOAD ERROR:",
      error
    );


    return jsonError(
      error?.message ||
      "Could not upload source image.",
      500
    );

  }

}

/* ============================================================
   GENERATE MARKETING IMAGE
   ============================================================ */

export async function generateImageRoute(
  c
) {

  /* ============================================================
     REQUIRE LOCATION
     ============================================================ */

  const {
    payload,
    error
  } = await requireLocation(
    c
  );


  if (
    error
  ) {

    return error;

  }


  try {

    /* ==========================================================
       REQUEST BODY
       ========================================================== */

    const body =
      await c.req.json();


    /* ==========================================================
       CHANNEL
       ========================================================== */

    const channel =
      normalizeChannel(
        body?.channel
      );


    if (
      !channel
    ) {

      return jsonError(
        "channel must be instagram or google",
        400
      );

    }


    /* ==========================================================
       CONTENT
       ========================================================== */

    const contentId =
      body?.content_id ||
      null;


    /* ==========================================================
       DISH NAME
       ========================================================== */

    const dishName =
      clean(
        body?.dish_name ||
        body?.dishName ||
        ""
      );


    /* ==========================================================
       USER MARKETING PROMPT
       ========================================================== */

    const userPrompt =
      clean(
        body?.prompt
      );


    if (
      !userPrompt
    ) {

      return jsonError(
        "prompt is required. Describe the marketing style and text you want in the image.",
        400
      );

    }


    /* ==========================================================
       ORIGINAL SOURCE GENERATION
       
       THIS MUST ALWAYS BE THE ORIGINAL USER PHOTO.
       ========================================================== */

    const sourceGenerationId =
      body?.source_generation_id ||
      body?.image_generation_id ||
      null;


    if (
      !sourceGenerationId
    ) {

      return jsonError(
        "source_generation_id is required.",
        400
      );

    }


    /* ==========================================================
       SOURCE VARIABLES
       ========================================================== */

    let sourceImage =
      null;


    let sourceImageUrl =
      null;


    /* ==========================================================
       FIND SOURCE GENERATION
       ========================================================== */

    const sourceRow =
      await c.env.DB
        .prepare(`
          SELECT
            id,
            location_id,
            content_id,
            channel,
            media_type,
            status,
            provider,
            r2_key,
            file_name,
            mime_type,
            media_url,
            expires_at
          FROM media_generations
          WHERE id = ?
          LIMIT 1
        `)
        .bind(
          sourceGenerationId
        )
        .first();


    /* ==========================================================
       SOURCE NOT FOUND
       ========================================================== */

    if (
      !sourceRow
    ) {

      return jsonError(
        "Source image generation was not found.",
        404
      );

    }


    /* ==========================================================
       LOCATION SECURITY
       ========================================================== */

    if (
      Number(
        sourceRow.location_id
      ) !==
      Number(
        payload.location_id
      )
    ) {

      return jsonError(
        "Source image does not belong to this location.",
        403
      );

    }


    /* ==========================================================
       SOURCE MUST BE IMAGE
       ========================================================== */

    if (
      String(
        sourceRow.media_type ||
        ""
      )
        .toLowerCase() !==
      "image"
    ) {

      return jsonError(
        "Selected source generation is not an image.",
        400
      );

    }


    /* ==========================================================
       SOURCE MUST BE USER UPLOADED
       
       NEVER USE PREVIOUS AI IMAGE AS SOURCE.
       ========================================================== */

    if (
      String(
        sourceRow.provider ||
        ""
      )
        .toLowerCase() !==
      "user"
    ) {

      return jsonError(
        "Please select the original uploaded dish photo as the source image.",
        400
      );

    }


    /* ==========================================================
       SOURCE R2 KEY
       ========================================================== */

    if (
      !sourceRow.r2_key
    ) {

      return jsonError(
        "Source image has no R2 object.",
        400
      );

    }


    /* ==========================================================
       SOURCE STATUS
       ========================================================== */

    const sourceStatus =
      String(
        sourceRow.status ||
        ""
      )
        .toLowerCase();


    if (
      sourceStatus !== "uploaded" &&
      sourceStatus !== "completed"
    ) {

      return jsonError(
        "Selected source image is not ready.",
        400
      );

    }


    /* ==========================================================
       LOAD ORIGINAL SOURCE IMAGE FROM R2
       ========================================================== */

    console.log(
      "[MEDIA] Loading ORIGINAL source image from R2:",
      {

        generationId:
          sourceGenerationId,

        r2Key:
          sourceRow.r2_key,

        locationId:
          payload.location_id,

        contentId,

        channel,

        dishName:
          dishName ||
          null

      }
    );


    const r2Source =
      await c.env.R2_BUCKET.get(
        sourceRow.r2_key
      );


    if (
      !r2Source
    ) {

      return jsonError(
        "Source image was not found in R2.",
        404
      );

    }


    /* ==========================================================
       SOURCE MIME TYPE
       ========================================================== */

    const sourceMimeType =
      sourceRow.mime_type ||
      r2Source
        .httpMetadata
        ?.contentType ||
      "image/jpeg";


    if (
      !String(
        sourceMimeType
      )
        .toLowerCase()
        .startsWith(
          "image/"
        )
    ) {

      return jsonError(
        "Source R2 object is not an image.",
        400
      );

    }


    /* ==========================================================
       SOURCE ARRAY BUFFER
       ========================================================== */

    const sourceArrayBuffer =
      await r2Source.arrayBuffer();


    if (
      !sourceArrayBuffer ||
      sourceArrayBuffer.byteLength === 0
    ) {

      return jsonError(
        "Source image is empty.",
        400
      );

    }


    /* ==========================================================
       CREATE SOURCE BLOB
       ========================================================== */

    sourceImage =
      new Blob(
        [
          sourceArrayBuffer
        ],
        {
          type:
            sourceMimeType
        }
      );


    console.log(
      "[MEDIA] ORIGINAL SOURCE IMAGE READY:",
      {

        generationId:
          sourceGenerationId,

        size:
          sourceImage.size,

        type:
          sourceImage.type

      }
    );


    /* ==========================================================
       SOURCE MEDIA URL
       ========================================================== */

    sourceImageUrl =
      `${MEDIA_BASE_URL}` +
      `/api/admin/media/file/` +
      `${sourceRow.id}`;


    /* ==========================================================
       BUILD FINAL AI PROMPT
       ========================================================== */

    const finalPrompt = `

CREATE A PROFESSIONAL RESTAURANT MARKETING CAMPAIGN
FROM THE PROVIDED ORIGINAL FOOD PHOTOGRAPH.

============================================================
RESTAURANT / BRAND
============================================================

Restaurant:
Street Feast

============================================================
PRODUCT
============================================================

${dishName || "Restaurant dish"}

============================================================
USER'S CREATIVE DIRECTION
============================================================

${userPrompt}

============================================================
FOOD PRESERVATION
============================================================

The uploaded image is the ORIGINAL FOOD REFERENCE.

Preserve the identity of the actual food.

The customer must recognize the same real dish.

Preserve:

- actual dish identity
- important ingredients
- recognizable preparation
- realistic food texture
- realistic portion
- recognizable sauces
- recognizable garnish
- important visual characteristics

Do NOT replace the dish with another dish.

Do NOT invent unrelated food.

Do NOT turn the food into a different meal.

If the source image contains a COMBO or MEAL,
preserve the COMPLETE combo.

Preserve:

- every main item
- sides
- fries
- drinks
- sauces
- dips
- toppings
- accompaniments

Do not remove important components from a combo.

============================================================
MARKETING DESIGN
============================================================

Follow the user's creative direction above.

Create a complete professional restaurant
marketing advertisement rather than a normal
food photograph.

The design may include:

- restaurant branding
- product name
- headline
- short tagline
- short promotional copy
- decorative graphic elements
- professional typography
- strong visual hierarchy
- premium advertising composition

ONLY include text specifically requested
by the user.

Do NOT invent additional marketing claims.

Do NOT invent prices.

Do NOT invent offers.

Do NOT invent reviews.

Do NOT invent awards.

Do NOT invent phone numbers.

Do NOT invent addresses.

Do NOT invent website URLs.

============================================================
TEXT GENERATION
============================================================

TEXT GENERATION IS ALLOWED.

If the user's marketing prompt requests:

- brand name
- product name
- headline
- tagline
- promotional copy

render that text visibly in the marketing image.

Make requested text:

- large
- readable
- correctly spelled
- professionally arranged
- visually prominent
- clearly separated from the food

Use professional restaurant advertising typography.

Do not create random letters.

Do not create gibberish.

Do not create fake words.

Do not invent additional text.

============================================================
BRAND
============================================================

The restaurant brand is:

STREET FEAST

If the user's prompt requests restaurant branding,
display:

STREET FEAST

Do not change the brand name.

Do not create another restaurant name.

============================================================
PRODUCT
============================================================

The product is:

${dishName || "Restaurant dish"}

If the user's prompt requests the product name,
display it clearly.

Do not change the product name.

============================================================
PHOTOGRAPHY
============================================================

Create premium commercial food photography.

Follow the user's requested:

- camera angle
- perspective
- lighting
- background
- environment
- atmosphere
- composition
- color palette

The final image should look like a professionally
photographed restaurant advertising campaign.

Do not simply enhance the original photograph.

Do not simply sharpen it.

Do not simply brighten it.

Do not simply upscale it.

Create a substantially new campaign photograph.

============================================================
FOOD REALISM
============================================================

The actual food must remain:

- realistic
- photographic
- appetizing
- believable
- naturally textured
- correctly proportioned

Do NOT create:

- plastic food
- CGI food
- cartoon food
- illustrated food
- distorted food
- unrelated food
- a different dish

============================================================
COMPOSITION
============================================================

The food is the HERO.

Create:

- strong visual hierarchy
- premium framing
- intentional negative space
- attractive perspective
- foreground/background separation
- cinematic depth
- professional advertising composition

Typography should complement the food
rather than completely covering it.

============================================================
FORMAT
============================================================

Create a vertical 4:5 Instagram advertisement.

Target:

1024 x 1280

Keep important food and text inside
the safe central area.

============================================================
PEOPLE
============================================================

Do not generate:

- people
- hands
- fingers
- faces

unless explicitly requested by the user.

============================================================
FINAL OBJECTIVE
============================================================

Create a complete professional restaurant
marketing advertisement.

The user's prompt determines:

- visual style
- atmosphere
- lighting
- environment
- composition
- typography
- marketing message
- branding

The original uploaded image determines:

- food identity
- ingredients
- recognizable dish
- food appearance

SAME REAL FOOD.

NEW PROFESSIONAL MARKETING CAMPAIGN.

============================================================

${dishName || ""}

${userPrompt}

`.trim();


    /* ==========================================================
       LOG FINAL PROMPT
       ========================================================== */

    console.log(
      "[MEDIA] FINAL MARKETING PROMPT:",
      {

        sourceGenerationId,

        dishName,

        promptLength:
          finalPrompt.length

      }
    );


    /* ==========================================================
       EXPIRATION
       ========================================================== */

    const expiresAt =
      expirationIso();


    /* ==========================================================
       CREATE NEW GENERATION
       
       IMPORTANT:
       
       Use NEW name so it cannot conflict with
       sourceGenerationId.
       ========================================================== */

    const newGenerationId =
      await createGeneration(
        c.env.DB,
        {

          locationId:
            payload.location_id,

          contentId,

          channel,

          mediaType:
            "image",

          status:
            "processing",

          sourceImageUrl,

          prompt:
            userPrompt,

          provider:
            "cloudflare",

          expiresAt

        }
      );


    console.log(
      "[MEDIA] NEW MARKETING GENERATION CREATED:",
      {

        generationId:
          newGenerationId,

        sourceGenerationId,

        contentId,

        channel,

        dishName

      }
    );


    /* ==========================================================
       GENERATE MARKETING IMAGE
       ========================================================== */

    try {

      console.log(
        "[MEDIA] STARTING MARKETING IMAGE GENERATION:",
        {

          sourceGenerationId,

          generationId:
            newGenerationId,

          contentId,

          channel,

          dishName

        }
      );


      const generated =
        await generateImageWithCloudflareAI(
          c.env,

          finalPrompt,

          sourceImage,

          {

            restaurantName:
              "Street Feast",

            dishName,

            generationId:
              newGenerationId,

            sourceGenerationId,

            contentId,

            channel

          }
        );


      /* ========================================================
         VERIFY RESULT
         ======================================================== */

      if (
        !generated ||
        !generated.base64
      ) {

        throw new Error(
          "Cloudflare AI returned an empty image."
        );

      }


      console.log(
        "[MEDIA] MARKETING IMAGE GENERATED:",
        {

          generationId:
            newGenerationId,

          provider:
            generated.provider,

          model:
            generated.model

        }
      );


      /* ========================================================
         CONVERT GENERATED IMAGE
         ======================================================== */

      const bytes =
        base64ToUint8Array(
          generated.base64
        );


      if (
        !bytes ||
        !bytes.length
      ) {

        throw new Error(
          "Generated image contains no data."
        );

      }


      /* ========================================================
         MIME TYPE
         ======================================================== */

      const mimeType =
        generated.mimeType ||
        "image/jpeg";


      /* ========================================================
         EXTENSION
         ======================================================== */

      let extension =
        "jpg";


      if (
        String(
          mimeType
        )
          .toLowerCase() ===
        "image/png"
      ) {

        extension =
          "png";

      }


      else if (
        String(
          mimeType
        )
          .toLowerCase() ===
        "image/webp"
      ) {

        extension =
          "webp";

      }


      /* ========================================================
         BUILD NEW R2 KEY
         ======================================================== */

      const r2Key =
        buildR2Key(
          payload.location_id,

          "image",

          newGenerationId,

          extension
        );


      /* ========================================================
         UPLOAD NEW MARKETING IMAGE
         ======================================================== */

      await uploadToR2(
        c.env,
        {

          key:
            r2Key,

          body:
            bytes,

          contentType:
            mimeType

        }
      );


      console.log(
        "[MEDIA] NEW MARKETING IMAGE UPLOADED:",
        {

          generationId:
            newGenerationId,

          r2Key,

          bytes:
            bytes.length

        }
      );


      /* ========================================================
         VERIFY NEW R2 OBJECT
         ======================================================== */

      const uploadedObject =
        await c.env.R2_BUCKET.get(
          r2Key
        );


      if (
        !uploadedObject
      ) {

        throw new Error(
          "Generated marketing image could not be verified in R2."
        );

      }


      /* ========================================================
         FILE NAME
         ======================================================== */

      const fileName =
        r2Key
          .split("/")
          .pop();


      /* ========================================================
         MEDIA URL
         ======================================================== */

      const mediaUrl =
        `${MEDIA_BASE_URL}` +
        `/api/admin/media/file/` +
        `${newGenerationId}`;


      /* ========================================================
         VERIFY SOURCE IS STILL CURRENT
         ======================================================== */

      const currentSource =
        await c.env.DB
          .prepare(`
            SELECT
              id,
              status,
              provider,
              content_id,
              channel,
              r2_key
            FROM media_generations
            WHERE id = ?
              AND location_id = ?
            LIMIT 1
          `)
          .bind(
            sourceGenerationId,

            payload.location_id
          )
          .first();


      if (
        !currentSource ||
        String(
          currentSource.provider ||
          ""
        )
          .toLowerCase() !==
        "user" ||
        ![
          "uploaded",
          "completed"
        ].includes(
          String(
            currentSource.status ||
            ""
          )
            .toLowerCase()
        )
      ) {

        console.log(
          "[MEDIA] SOURCE WAS REPLACED WHILE GENERATION WAS RUNNING:",
          {

            sourceGenerationId,

            generationId:
              newGenerationId

          }
        );


        /* ======================================================
           DELETE STALE GENERATED IMAGE
           ====================================================== */

        try {

          await c.env.R2_BUCKET.delete(
            r2Key
          );


          console.log(
            "[MEDIA] STALE GENERATED IMAGE DELETED FROM R2:",
            r2Key
          );

        } catch (
          cleanupError
        ) {

          console.error(
            "[MEDIA] FAILED TO DELETE STALE GENERATED IMAGE:",
            cleanupError
          );

        }


        await updateGeneration(
          c.env.DB,

          newGenerationId,

          {

            status:
              "replaced",

            errorMessage:
              "Source image was replaced before generation completed."

          }
        );


        return jsonError(
          "The dish photo was replaced while the marketing image was being generated.",
          409
        );

      }


      /* ========================================================
         FIND PREVIOUS AI MARKETING IMAGE
         
         IMPORTANT:
         
         ONLY previous CLOUDFLARE generated image.
         
         NEVER delete provider=user.
         ======================================================== */

      const previousMarketingImage =
        await c.env.DB
          .prepare(`
            SELECT
              id,
              location_id,
              content_id,
              channel,
              media_type,
              status,
              provider,
              r2_key,
              file_name,
              mime_type
            FROM media_generations
            WHERE
              location_id = ?
              AND media_type = 'image'
              AND provider = 'cloudflare'
              AND status = 'completed'
              AND id != ?
              AND (
                content_id = ?
                OR (
                  content_id IS NULL
                  AND ? IS NULL
                )
              )
              AND channel = ?
            ORDER BY id DESC
            LIMIT 1
          `)
          .bind(

            payload.location_id,

            newGenerationId,

            contentId,

            contentId,

            channel

          )
          .first();


      /* ========================================================
         DELETE PREVIOUS AI MARKETING IMAGE
         ======================================================== */

      if (
        previousMarketingImage
      ) {

        console.log(
          "[MEDIA] DELETING PREVIOUS MARKETING IMAGE:",
          {

            oldGenerationId:
              previousMarketingImage.id,

            oldR2Key:
              previousMarketingImage.r2_key,

            newGenerationId

          }
        );


        try {

          await deleteMediaGeneration(
            c.env,

            previousMarketingImage
          );


          console.log(
            "[MEDIA] PREVIOUS MARKETING IMAGE DELETED:",
            {

              oldGenerationId:
                previousMarketingImage.id,

              oldR2Key:
                previousMarketingImage.r2_key

            }
          );

        } catch (
          deleteError
        ) {

          /*
           * New image already exists.
           *
           * Do not fail the new generation because
           * old-image cleanup failed.
           */

          console.error(
            "[MEDIA] PREVIOUS MARKETING IMAGE CLEANUP FAILED:",
            {

              oldGenerationId:
                previousMarketingImage.id,

              oldR2Key:
                previousMarketingImage.r2_key,

              error:
                deleteError

            }
          );

        }

      }


      /* ========================================================
         UPDATE NEW GENERATION
         ======================================================== */

      await updateGeneration(
        c.env.DB,

        newGenerationId,

        {

          status:
            "completed",

          r2Key,

          fileName,

          mimeType,

          mediaUrl,

          provider:
            generated.provider

        }
      );


      /* ========================================================
         SUCCESS LOG
         ======================================================== */

      console.log(
        "[MEDIA] MARKETING IMAGE REPLACED SUCCESSFULLY:",
        {

          generationId:
            newGenerationId,

          r2Key,

          sourceGenerationId,

          contentId,

          channel,

          dishName

        }
      );


      /* ========================================================
         SUCCESS RESPONSE
         ======================================================== */

      return c.json({

        success:
          true,

        generation: {

          id:
            newGenerationId,

          location_id:
            payload.location_id,

          content_id:
            contentId,

          channel,

          media_type:
            "image",

          status:
            "completed",

          provider:
            generated.provider,

          model:
            generated.model,

          r2_key:
            r2Key,

          file_name:
            fileName,

          mime_type:
            mimeType,

          media_url:
            mediaUrl,

          source_generation_id:
            sourceGenerationId,

          source_media_url:
            sourceImageUrl,

          dish_name:
            dishName ||
            null,

          prompt:
            userPrompt,

          expires_at:
            expiresAt

        }

      });


    } catch (
      generationError
    ) {

      /* ========================================================
         GENERATION FAILED
         
         Previous marketing image remains untouched.
         ======================================================== */

      console.error(
        "[MEDIA] IMAGE GENERATION ERROR:",
        generationError
      );


      await updateGeneration(
        c.env.DB,

        newGenerationId,

        {

          status:
            "failed",

          errorMessage:
            generationError?.message ||
            "Image generation failed."

        }
      );


      return jsonError(
        generationError?.message ||
        "Image generation failed.",
        500
      );

    }


  } catch (
    error
  ) {

    console.error(
      "[MEDIA] IMAGE ROUTE ERROR:",
      error
    );


    return jsonError(
      error?.message ||
      "Image generation failed.",
      500
    );

  }

}

/* ============================================================
   GET SOURCE IMAGE DATA URI
   ============================================================ */

async function getSourceImageDataUri(
  env,
  {
    sourceGenerationId,
    sourceImageUrl,
    locationId
  }
) {

  /*
   * Preferred method:
   *
   * FoodStop generation ID.
   *
   * This works for:
   *
   * 1. User-uploaded restaurant image
   * 2. AI-generated FoodStop image
   */

  if (
    sourceGenerationId
  ) {

    const source =
      await findGeneration(

        env.DB,

        sourceGenerationId,

        locationId

      );


    if (
      !source
    ) {

      throw new Error(

        "Source image generation not found."

      );

    }


    if (
      source.media_type !==
      "image"
    ) {

      throw new Error(

        "Source generation must be an image."

      );

    }


    if (

      source.status !==
        "completed" &&

      source.status !==
        "uploaded"

    ) {

      throw new Error(

        "Source image is not ready."

      );

    }


    if (
      !source.r2_key
    ) {

      throw new Error(

        "Source image has no R2 file."

      );

    }


    if (

      source.expires_at &&

      new Date(
        source.expires_at
      ).getTime() <=
        Date.now()

    ) {

      throw new Error(

        "Source image has expired."

      );

    }


    const object =
      await env.R2_BUCKET.get(

        source.r2_key

      );


    if (
      !object
    ) {

      throw new Error(

        "Source image file was not found in R2."

      );

    }


    const mimeType =

      source.mime_type ||

      object
        .httpMetadata
        ?.contentType ||

      "image/jpeg";


    if (
      !isAllowedSourceImageMime(
        mimeType
      )
    ) {

      throw new Error(

        "Source image must be JPG, PNG or WEBP."

      );

    }


    const buffer =
      await object.arrayBuffer();


    return arrayBufferToDataUri(

      buffer,

      mimeType

    );

  }


  /*
   * Direct URL/data URI fallback.
   */

  const url =
    clean(
      sourceImageUrl
    );


  if (
    !url
  ) {

    throw new Error(

      "source_generation_id or source_image_url is required."

    );

  }


  if (
    url.startsWith(
      "data:image/"
    )
  ) {

    return url;

  }


  if (
    !/^https?:\/\//i.test(
      url
    )
  ) {

    throw new Error(

      "source_image_url must be an HTTP(S) URL or image data URI."

    );

  }


  const response =
    await fetch(
      url
    );


  if (
    !response.ok
  ) {

    throw new Error(

      `Source image download failed: HTTP ${response.status}`

    );

  }


  const contentType =

    response
      .headers
      .get(
        "content-type"
      ) ||

    "image/jpeg";


  if (
    !isAllowedSourceImageMime(
      contentType
    )
  ) {

    throw new Error(

      "Source URL must point to a JPG, PNG or WEBP image."

    );

  }


  const buffer =
    await response.arrayBuffer();


  if (
    buffer.byteLength >
    MAX_SOURCE_IMAGE_BYTES
  ) {

    throw new Error(

      "Source image is too large. Maximum size is 10 MB."

    );

  }


  return arrayBufferToDataUri(

    buffer,

    contentType

  );

}

/* ============================================================
   GENERATE VIDEO
   ============================================================ */

export async function generateVideoRoute(
  c
) {

  const {

    payload,

    error

  } = await requireLocation(
    c
  );


  if (
    error
  ) {

    return error;

  }


  try {

    const body =
      await c.req.json();


    /* ========================================================
       CHANNEL
       ======================================================== */

    const channel =
      normalizeChannel(
        body?.channel
      );


    if (
      !channel
    ) {

      return jsonError(
        "channel must be instagram or google",
        400
      );

    }


    /* ========================================================
       PROMPT
       ======================================================== */

    /*
     * Restaurant can provide a custom instruction.
     *
     * FoodStop still supplies the video-generation
     * framework inside generateVideoWithCloudflareAI().
     */

    const prompt =
      clean(
        body?.prompt
      ) ||
      "Create a premium promotional advertisement for this restaurant dish.";


    /* ========================================================
       CONTENT
       ======================================================== */

    const contentId =
      body?.content_id ||
      null;


    /* ========================================================
       DISH NAME
       ======================================================== */

    const dishName =
      clean(
        body?.dish_name ||
        body?.dishName ||
        ""
      );


    /* ========================================================
       SOURCE GENERATION
       ======================================================== */

    /*
     * Preferred source:
     *
     * source_generation_id
     *
     * This can point to:
     *
     * - uploaded restaurant image
     * - generated FoodStop marketing image
     */

    const sourceGenerationId =
      body?.source_generation_id ||
      body?.image_generation_id ||
      null;


    /* ========================================================
       LEGACY SOURCE URL
       ======================================================== */

    const sourceImageUrl =
      clean(
        body?.source_image_url
      );


    /* ========================================================
       SOURCE REQUIRED
       ======================================================== */

    if (
      !sourceGenerationId &&
      !sourceImageUrl
    ) {

      return jsonError(
        "source_generation_id or source_image_url is required for video generation.",
        400
      );

    }


    /* ========================================================
       EXPIRATION
       ======================================================== */

    const expiresAt =
      expirationIso();


    /* ========================================================
       CREATE D1 GENERATION
       ======================================================== */

    const generationId =
      await createGeneration(
        c.env.DB,
        {

          locationId:
            payload.location_id,

          contentId,

          channel,

          mediaType:
            "video",

          status:
            "processing",

          sourceImageUrl:

            sourceImageUrl ||

            (
              sourceGenerationId
                ? `generation:${sourceGenerationId}`
                : null
            ),

          prompt,

          provider:
            "cloudflare",

          expiresAt

        }
      );


    /* ========================================================
       GENERATE VIDEO
       ======================================================== */

    try {

      console.log(
        "[MEDIA] STARTING VIDEO GENERATION:",
        {
          generationId,

          sourceGenerationId,

          sourceImageUrl:
            sourceImageUrl ||
            null,

          contentId,

          channel,

          dishName:
            dishName ||
            null
        }
      );


      /* ======================================================
         LOAD SOURCE IMAGE
         ====================================================== */

      const imageDataUri =
        await getSourceImageDataUri(
          c.env,
          {

            sourceGenerationId,

            sourceImageUrl,

            locationId:
              payload.location_id

          }
        );


      if (
        !imageDataUri
      ) {

        throw new Error(
          "Source image could not be loaded for video generation."
        );

      }


      console.log(
        "[MEDIA] VIDEO SOURCE IMAGE READY:",
        {
          generationId,
          sourceGenerationId,
          contentId,
          dishName:
            dishName ||
            null
        }
      );


      /* ======================================================
         GENERATE 15 SECOND VIDEO
         ====================================================== */

      const generated =
        await generateVideoWithCloudflareAI(
          c.env,
          {

            imageDataUri,

            prompt:

              `
Create a premium restaurant marketing video.

DISH:
${dishName || "restaurant dish"}

The source image is the REAL food reference.

Preserve the identity of the dish.

Create a polished commercial restaurant
advertisement with:

- cinematic food photography
- premium restaurant atmosphere
- realistic food texture
- appetizing lighting
- subtle camera movement
- elegant depth of field
- professional commercial presentation
- natural motion
- realistic shadows
- premium color grading
- strong hero-food composition

The food must remain recognizable.

Do NOT:

- replace the dish
- invent another dish
- add unrelated food
- add people
- add hands
- add text
- add prices
- add logos
- add watermarks
- create fake branding
- make the food CGI
- make the food plastic
- distort the food

The final result should look like a
professional restaurant advertising reel.

${prompt}
              `.trim()

          }

        );


      /* ======================================================
         VERIFY PROVIDER RESPONSE
         ====================================================== */

      if (
        !generated?.videoUrl
      ) {

        throw new Error(
          "Cloudflare video generation returned no video URL."
        );

      }


      console.log(
        "[MEDIA] VIDEO GENERATION COMPLETED:",
        {
          generationId,

          provider:
            generated.provider,

          model:
            generated.model
        }
      );


      /* ======================================================
         DOWNLOAD TEMPORARY VIDEO
         ====================================================== */

      const videoResponse =
        await fetch(
          generated.videoUrl
        );


      if (
        !videoResponse.ok
      ) {

        throw new Error(
          `Generated video download failed: HTTP ${videoResponse.status}`
        );

      }


      if (
        !videoResponse.body
      ) {

        throw new Error(
          "Generated video response contains no body."
        );

      }


      /* ======================================================
         BUILD R2 KEY
         ====================================================== */

      const r2Key =
        buildR2Key(
          payload.location_id,
          "video",
          generationId,
          "mp4"
        );


      /* ======================================================
         UPLOAD NEW VIDEO FIRST
         ====================================================== */

      console.log(
        "[MEDIA] UPLOADING NEW MARKETING VIDEO:",
        {
          generationId,
          r2Key,
          contentId,
          channel
        }
      );


      await uploadToR2(
        c.env,
        {

          key:
            r2Key,

          body:
            videoResponse.body,

          contentType:
            "video/mp4"

        }
      );


      console.log(
        "[MEDIA] NEW MARKETING VIDEO UPLOADED:",
        {
          generationId,
          r2Key
        }
      );


      /* ======================================================
         VERIFY NEW R2 OBJECT
         ====================================================== */

      const uploadedObject =
        await c.env.R2_BUCKET.get(
          r2Key
        );


      if (
        !uploadedObject
      ) {

        throw new Error(
          "Generated video could not be verified in R2."
        );

      }


      /* ======================================================
         FILE NAME
         ====================================================== */

      const fileName =
        r2Key
          .split("/")
          .pop();


      /* ======================================================
         MEDIA URL
         ====================================================== */

      const mediaUrl =
        `${MEDIA_BASE_URL}` +
        `/api/admin/media/file/` +
        `${generationId}`;


      /* ======================================================
         SOURCE GENERATION SAFETY CHECK
         ====================================================== */

      if (
        sourceGenerationId
      ) {

        const currentSource =
          await c.env.DB
            .prepare(`
              SELECT
                id,
                location_id,
                content_id,
                media_type,
                status,
                provider,
                r2_key
              FROM media_generations
              WHERE id = ?
                AND location_id = ?
              LIMIT 1
            `)
            .bind(
              sourceGenerationId,
              payload.location_id
            )
            .first();


        /*
         * If the source was deleted/replaced while the
         * video was generating, do NOT keep this video.
         */

        if (
          !currentSource
        ) {

          console.log(
            "[MEDIA] VIDEO SOURCE WAS REMOVED DURING GENERATION:",
            {
              sourceGenerationId,
              generationId
            }
          );


          try {

            await c.env.R2_BUCKET.delete(
              r2Key
            );

          } catch (
            cleanupError
          ) {

            console.error(
              "[MEDIA] FAILED TO DELETE STALE VIDEO:",
              cleanupError
            );

          }


          await updateGeneration(
            c.env.DB,
            generationId,
            {

              status:
                "replaced",

              errorMessage:
                "Source image was replaced while video was being generated."

            }
          );


          return jsonError(
            "The source image was replaced while the video was being generated.",
            409
          );

        }

      }


      /* ======================================================
         FIND PREVIOUS COMPLETED VIDEO
         ====================================================== */

      const previousVideo =
        await c.env.DB
          .prepare(`
            SELECT
              id,
              location_id,
              content_id,
              channel,
              media_type,
              status,
              provider,
              r2_key,
              file_name,
              mime_type,
              media_url
            FROM media_generations
            WHERE
              location_id = ?
              AND media_type = 'video'
              AND status = 'completed'
              AND id != ?
              AND channel = ?
              AND (
                content_id = ?
                OR (
                  content_id IS NULL
                  AND ? IS NULL
                )
              )
            ORDER BY id DESC
            LIMIT 1
          `)
          .bind(
            payload.location_id,

            generationId,

            channel,

            contentId,

            contentId
          )
          .first();


      /* ======================================================
         DELETE PREVIOUS VIDEO
         ====================================================== */

      if (
        previousVideo
      ) {

        console.log(
          "[MEDIA] REPLACING PREVIOUS MARKETING VIDEO:",
          {
            oldGenerationId:
              previousVideo.id,

            oldR2Key:
              previousVideo.r2_key,

            newGenerationId:
              generationId,

            contentId,

            channel
          }
        );


        /*
         * R2 first.
         */

        if (
          previousVideo.r2_key
        ) {

          await c.env.R2_BUCKET.delete(
            previousVideo.r2_key
          );


          console.log(
            "[MEDIA] OLD VIDEO R2 OBJECT DELETED:",
            {
              oldGenerationId:
                previousVideo.id,

              oldR2Key:
                previousVideo.r2_key
            }
          );

        }


        /*
         * Then D1.
         */

        await c.env.DB
          .prepare(`
            DELETE FROM media_generations
            WHERE id = ?
          `)
          .bind(
            previousVideo.id
          )
          .run();


        console.log(
          "[MEDIA] OLD VIDEO DB RECORD DELETED:",
          {
            oldGenerationId:
              previousVideo.id
          }
        );

      }


      /* ======================================================
         UPDATE NEW VIDEO GENERATION
         ====================================================== */

      await updateGeneration(
        c.env.DB,
        generationId,
        {

          status:
            "completed",

          r2Key,

          fileName,

          mimeType:
            "video/mp4",

          mediaUrl,

          provider:
            generated.provider,

          providerJobId:
            generated.videoUrl

        }
      );


      /* ======================================================
         SUCCESS
         ====================================================== */

      console.log(
        "[MEDIA] MARKETING VIDEO REPLACED SUCCESSFULLY:",
        {
          generationId,

          r2Key,

          sourceGenerationId,

          contentId,

          channel,

          dishName:
            dishName ||
            null
        }
      );


      return c.json({

        success:
          true,

        generation: {

          id:
            generationId,

          location_id:
            payload.location_id,

          content_id:
            contentId,

          channel,

          media_type:
            "video",

          status:
            "completed",

          provider:
            generated.provider,

          model:
            generated.model,

          source_generation_id:
            sourceGenerationId,

          source_image_url:
            sourceImageUrl ||
            null,

          dish_name:
            dishName ||
            null,

          duration_seconds:
            VIDEO_DURATION_SECONDS,

          resolution:
            VIDEO_RESOLUTION,

          fps:
            VIDEO_FPS,

          draft:
            VIDEO_DRAFT,

          audio:
            false,

          r2_key:
            r2Key,

          file_name:
            fileName,

          mime_type:
            "video/mp4",

          media_url:
            mediaUrl,

          expires_at:
            expiresAt

        }

      });


    } catch (
      generationError
    ) {

      console.error(
        "[MEDIA] VIDEO GENERATION ERROR:",
        generationError
      );


      /* ======================================================
         CLEAN UP NEW R2 VIDEO IF IT WAS ALREADY UPLOADED
         ====================================================== */

      try {

        const failedGeneration =
          await c.env.DB
            .prepare(`
              SELECT
                r2_key
              FROM media_generations
              WHERE id = ?
              LIMIT 1
            `)
            .bind(
              generationId
            )
            .first();


        if (
          failedGeneration?.r2_key
        ) {

          await c.env.R2_BUCKET.delete(
            failedGeneration.r2_key
          );


          console.log(
            "[MEDIA] CLEANED UP FAILED VIDEO R2 OBJECT:",
            {
              generationId,
              r2Key:
                failedGeneration.r2_key
            }
          );

        }

      } catch (
        cleanupError
      ) {

        console.error(
          "[MEDIA] FAILED VIDEO R2 CLEANUP ERROR:",
          cleanupError
        );

      }


      /* ======================================================
         MARK GENERATION FAILED
         ====================================================== */

      await updateGeneration(
        c.env.DB,
        generationId,
        {

          status:
            "failed",

          errorMessage:
            generationError?.message ||
            "Video generation failed."

        }
      );


      return jsonError(
        generationError?.message ||
        "Video generation failed.",
        500
      );

    }


  } catch (
    error
  ) {

    console.error(
      "[MEDIA] VIDEO ROUTE ERROR:",
      error
    );


    return jsonError(
      error?.message ||
      "Video generation failed.",
      500
    );

  }

}

/* ============================================================
   GET GENERATION
   ============================================================ */

export async function generationStatusRoute(
  c
) {

  const {

    payload,

    error

  } = await requireLocation(
    c
  );


  if (
    error
  ) {

    return error;

  }


  const id =
    c.req.param(
      "id"
    );


  if (
    !id
  ) {

    return jsonError(

      "Generation ID is required",

      400

    );

  }


  try {

    const generation =

      await findGeneration(

        c.env.DB,

        id,

        payload.location_id

      );


    if (
      !generation
    ) {

      return jsonError(

        "Generation not found",

        404

      );

    }


    return c.json({

      success:
        true,

      generation

    });


  } catch (
    error
  ) {

    console.error(

      "[MEDIA] STATUS ERROR:",

      error

    );


    return jsonError(

      error?.message ||

      "Could not load generation.",

      500

    );

  }

}


/* ============================================================
   LIST GENERATIONS
   ============================================================ */

export async function listGenerationsRoute(
  c
) {

  const {

    payload,

    error

  } = await requireLocation(
    c
  );


  if (
    error
  ) {

    return error;

  }


  try {

    const channel =

      clean(

        c.req.query(
          "channel"
        )

      );


    const mediaType =

      clean(

        c.req.query(
          "media_type"
        )

      );


    let sql = `

      SELECT *

      FROM media_generations

      WHERE location_id = ?

    `;


    const params = [

      payload.location_id

    ];


    if (
      channel
    ) {

      sql +=
        ` AND channel = ?`;

      params.push(
        channel
      );

    }


    if (
      mediaType
    ) {

      sql +=
        ` AND media_type = ?`;

      params.push(
        mediaType
      );

    }


    sql += `

      ORDER BY created_at DESC

      LIMIT 100

    `;


    const result =

      await c.env.DB

        .prepare(
          sql
        )

        .bind(
          ...params
        )

        .all();


    return c.json({

      success:
        true,

      generations:

        result.results ||
        []

    });


  } catch (
    error
  ) {

    console.error(

      "[MEDIA] LIST ERROR:",

      error

    );


    return jsonError(

      error?.message ||

      "Could not load media.",

      500

    );

  }

}


/* ============================================================
   SERVE MEDIA
   ============================================================ */

export async function serveMediaRoute(
  c
) {

  const {

    payload,

    error

  } = await requireLocation(
    c
  );


  if (
    error
  ) {

    return new Response(

      "Unauthorized",

      {

        status:
          401

      }

    );

  }


  const id =
    c.req.param(
      "id"
    );


  const generation =

    await findGeneration(

      c.env.DB,

      id,

      payload.location_id

    );


  if (
    !generation
  ) {

    return new Response(

      "Media not found",

      {

        status:
          404

      }

    );

  }


  if (
    !generation.r2_key
  ) {

    return new Response(

      "Media is not ready",

      {

        status:
          404

      }

    );

  }


  /*
   * Extra expiration protection.
   */

  if (

    generation.expires_at &&

    new Date(

      generation.expires_at

    ).getTime() <=
      Date.now()

  ) {

    return new Response(

      "Media expired",

      {

        status:
          410

      }

    );

  }


  const object =

    await c.env.R2_BUCKET.get(

      generation.r2_key

    );


  if (
    !object
  ) {

    return new Response(

      "Media file not found",

      {

        status:
          404

      }

    );

  }


  return new Response(

    object.body,

    {

      headers: {

        "Content-Type":

          generation.mime_type ||

          object
            .httpMetadata
            ?.contentType ||

          "application/octet-stream",


        "Cache-Control":

          "private, max-age=3600"

      }

    }

  );

}


/* ============================================================
   DELETE GENERATION
   ============================================================ */

export async function deleteGenerationRoute(
  c
) {

  const {

    payload,

    error

  } = await requireLocation(
    c
  );


  if (
    error
  ) {

    return error;

  }


  const id =
    c.req.param(
      "id"
    );


  try {

    const generation =

      await findGeneration(

        c.env.DB,

        id,

        payload.location_id

      );


    if (
      !generation
    ) {

      return jsonError(

        "Media generation not found",

        404

      );

    }


    if (
      generation.r2_key
    ) {

      await c.env.R2_BUCKET.delete(

        generation.r2_key

      );

    }


    await c.env.DB.prepare(`

      DELETE FROM media_generations

      WHERE id = ?

        AND location_id = ?

    `)

    .bind(

      id,

      payload.location_id

    )

    .run();


    return c.json({

      success:
        true

    });


  } catch (
    error
  ) {

    console.error(

      "[MEDIA] DELETE ERROR:",

      error

    );


    return jsonError(

      error?.message ||

      "Could not delete media.",

      500

    );

  }

}


/* ============================================================
   CLEANUP EXPIRED MEDIA
   ============================================================ */

export async function cleanupExpiredMedia(
  env
) {

  console.log(

    "[MEDIA CLEANUP] Starting..."

  );


  const now =
    nowIso();


  const result =

    await env.DB.prepare(`

      SELECT

        id,

        location_id,

        r2_key

      FROM media_generations

      WHERE expires_at <= ?

      LIMIT 500

    `)

    .bind(
      now
    )

    .all();


  const rows =
    result.results ||
    [];


  let deletedFiles =
    0;


  let deletedRows =
    0;


  for (
    const row of rows
  ) {

    try {

      /*
       * Delete R2 first.
       */

      if (
        row.r2_key
      ) {

        await env.R2_BUCKET.delete(

          row.r2_key

        );


        deletedFiles++;

      }


      /*
       * Delete D1 record.
       */

      await env.DB.prepare(`

        DELETE FROM media_generations

        WHERE id = ?

      `)

      .bind(
        row.id
      )

      .run();


      deletedRows++;


    } catch (
      error
    ) {

      console.error(

        "[MEDIA CLEANUP] Failed:",

        row.id,

        error

      );

    }

  }


  console.log(

    "[MEDIA CLEANUP] Complete:",

    {

      scanned:
        rows.length,

      deletedFiles,

      deletedRows

    }

  );


  return {

    scanned:
      rows.length,

    deletedFiles,

    deletedRows

  };

}


/* ============================================================
   MANUAL CLEANUP ROUTE
   ============================================================ */

export async function cleanupRoute(
  c
) {

  const {

    payload,

    error

  } = await requireLocation(
    c
  );


  if (
    error
  ) {

    return error;

  }


  try {

    const result =

      await cleanupExpiredMedia(

        c.env

      );


    return c.json({

      success:
        true,

      cleanup:
        result

    });


  } catch (
    error
  ) {

    console.error(

      "[MEDIA CLEANUP] ROUTE ERROR:",

      error

    );


    return jsonError(

      error?.message ||

      "Cleanup failed.",

      500

    );

  }

}


/* ============================================================
   ROUTER
   ============================================================ */

const mediaRoutes =
  new Hono();


/* ============================================================
   USER SOURCE IMAGE
   ============================================================ */

mediaRoutes.post(

  "/admin/media/upload-source-image",

  uploadSourceImageRoute

);


/* ============================================================
   GENERATE IMAGE
   ============================================================ */

mediaRoutes.post(

  "/admin/media/generate-image",

  generateImageRoute

);


/* ============================================================
   GENERATE VIDEO
   ============================================================ */

mediaRoutes.post(

  "/admin/media/generate-video",

  generateVideoRoute

);


/* ============================================================
   GET GENERATION
   ============================================================ */

mediaRoutes.get(

  "/admin/media/generation/:id",

  generationStatusRoute

);


/* ============================================================
   LIST GENERATIONS
   ============================================================ */

mediaRoutes.get(

  "/admin/media/generations",

  listGenerationsRoute

);


/* ============================================================
   SERVE FILE
   ============================================================ */

mediaRoutes.get(

  "/admin/media/file/:id",

  serveMediaRoute

);


/* ============================================================
   DELETE
   ============================================================ */

mediaRoutes.delete(

  "/admin/media/generation/:id",

  deleteGenerationRoute

);


/* ============================================================
   CLEANUP
   ============================================================ */

mediaRoutes.post(

  "/admin/media/cleanup",

  cleanupRoute

);


/* ============================================================
   DEFAULT EXPORT
   ============================================================ */

export default mediaRoutes;
