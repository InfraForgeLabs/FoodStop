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
   GENERATE / EDIT IMAGE
   ============================================================ */

async function generateImageWithCloudflareAI(
  env,
  prompt,
  sourceImage = null,
  options = {}
) {

  if (!env?.AI) {

    throw new Error(
      "Cloudflare Workers AI binding (AI) is not configured."
    );

  }


  /* ==========================================================
     SOURCE IMAGE REQUIRED
     ========================================================== */

  if (!sourceImage) {

    throw new Error(
      "Source image is required for restaurant marketing image generation."
    );

  }


  /* ==========================================================
     IMAGE EDIT MODE
     ========================================================== */

  console.log(
    "[MEDIA] IMAGE EDIT MODE:",
    {
      sourceType:
        Object.prototype.toString.call(
          sourceImage
        ),

      sourceSize:
        sourceImage?.size || null,

      sourceMime:
        sourceImage?.type || null,

      dishName:
        options?.dishName || null,

      sourceGenerationId:
        options?.generationId || null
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


  console.log(
    "[MEDIA] IMAGE EDIT SOURCE READY:",
    {
      size:
        imageBlob.size,

      type:
        imageBlob.type
    }
  );


  /* ==========================================================
     DISH INFORMATION
     ========================================================== */

  const dishName =
    clean(
      options?.dishName ||
      ""
    ) ||
    "restaurant dish";


  const sourceGenerationId =
    options?.generationId ||
    null;


  /* ==========================================================
     DYNAMIC CREATIVE DIRECTIONS
     ========================================================== */

  const creativeDirections = [

    /* --------------------------------------------------------
       FAST FOOD
       -------------------------------------------------------- */

    {
      id:
        "bold-fast-food",

      keywords: [
        "burger",
        "fries",
        "fry",
        "wrap",
        "shawarma",
        "sandwich",
        "nugget",
        "wings",
        "fried",
        "hot dog",
        "hotdog"
      ],

      name:
        "Bold Fast-Food Campaign",

      prompt: `
Create a bold high-impact fast-food advertising campaign.

VISUAL STYLE:
- dramatic dark restaurant environment
- rich black or deep neutral background
- warm orange/red accent lighting
- strong commercial contrast
- hero-product composition
- food filling the important visual area
- dramatic directional lighting
- appetizing crispy texture
- subtle atmospheric depth
- energetic premium social-media advertising

The result should feel like a professionally photographed
fast-food campaign rather than a normal restaurant photo.
`
    },


    /* --------------------------------------------------------
       STREET FOOD
       -------------------------------------------------------- */

    {
      id:
        "street-food",

      keywords: [
        "quesadilla",
        "taco",
        "momo",
        "momos",
        "roll",
        "kebab",
        "tikka",
        "chaat",
        "street",
        "frankie",
        "chaap"
      ],

      name:
        "Modern Street-Food Campaign",

      prompt: `
Create a premium modern street-food advertising campaign.

VISUAL STYLE:
- contemporary street-food atmosphere
- warm cinematic lighting
- textured urban environment
- subtle restaurant character
- rich natural colors
- dynamic hero-food perspective
- shallow depth of field
- realistic food texture
- premium but energetic presentation
- modern social-media advertising aesthetic

Create the feeling of a popular premium street-food
restaurant campaign photographed professionally.
`
    },


    /* --------------------------------------------------------
       PIZZA / ITALIAN
       -------------------------------------------------------- */

    {
      id:
        "italian-editorial",

      keywords: [
        "pizza",
        "pasta",
        "lasagna",
        "spaghetti",
        "penne",
        "alfredo",
        "carbonara",
        "italian"
      ],

      name:
        "Italian Editorial Campaign",

      prompt: `
Create a sophisticated Italian restaurant advertising campaign.

VISUAL STYLE:
- elegant Italian restaurant environment
- warm cinematic side lighting
- premium stone or dark wood table
- subtle Italian dining atmosphere
- beautiful depth of field
- sophisticated editorial composition
- appetizing texture
- realistic sauce and cheese highlights
- premium commercial food photography

Create a completely new Italian restaurant campaign
rather than reproducing the source photograph.
`
    },


    /* --------------------------------------------------------
       INDIAN FOOD
       -------------------------------------------------------- */

    {
      id:
        "indian-premium",

      keywords: [
        "biryani",
        "paneer",
        "butter chicken",
        "chicken curry",
        "curry",
        "dal",
        "naan",
        "roti",
        "paratha",
        "thali",
        "tandoori",
        "tikka",
        "masala",
        "korma",
        "kofta",
        "rajma",
        "chole",
        "chana",
        "indian"
      ],

      name:
        "Premium Indian Restaurant Campaign",

      prompt: `
Create a premium Indian restaurant advertising campaign.

VISUAL STYLE:
- rich warm golden lighting
- deep natural reds and earthy tones
- elegant Indian restaurant atmosphere
- subtle brass or copper elements
- cinematic shadows
- rich food texture
- appetizing highlights
- authentic restaurant environment
- sophisticated Indian food photography
- premium commercial advertising composition

Make the food look rich, authentic, freshly prepared
and professionally styled for a premium restaurant campaign.
`
    },


    /* --------------------------------------------------------
       DESSERT
       -------------------------------------------------------- */

    {
      id:
        "luxury-dessert",

      keywords: [
        "cake",
        "brownie",
        "dessert",
        "ice cream",
        "waffle",
        "pancake",
        "chocolate",
        "cookie",
        "pastry",
        "donut",
        "doughnut",
        "sweet",
        "gulab jamun",
        "rasmalai",
        "kheer"
      ],

      name:
        "Luxury Dessert Campaign",

      prompt: `
Create a luxurious dessert advertising campaign.

VISUAL STYLE:
- elegant premium environment
- dramatic but soft lighting
- rich chocolate, caramel or golden tones where appropriate
- beautiful dessert presentation
- shallow depth of field
- sophisticated editorial composition
- indulgent food texture
- subtle highlights
- luxury commercial food photography

Make the dessert look indulgent, luxurious and irresistible.
`
    },


    /* --------------------------------------------------------
       BEVERAGE
       -------------------------------------------------------- */

    {
      id:
        "refreshing-beverage",

      keywords: [
        "juice",
        "lemonade",
        "mocktail",
        "cocktail",
        "drink",
        "shake",
        "milkshake",
        "smoothie",
        "coffee",
        "latte",
        "cappuccino",
        "tea",
        "mojito",
        "beverage"
      ],

      name:
        "Premium Beverage Campaign",

      prompt: `
Create a premium commercial beverage advertising campaign.

VISUAL STYLE:
- refreshing lifestyle environment
- premium table surface
- beautiful directional lighting
- realistic condensation where appropriate
- subtle droplets where appropriate
- bright or cinematic atmosphere
- clean modern composition
- shallow depth of field
- commercial beverage photography

Make the beverage look extremely refreshing,
premium and desirable.
`
    },


    /* --------------------------------------------------------
       HEALTHY / FRESH
       -------------------------------------------------------- */

    {
      id:
        "fresh-natural",

      keywords: [
        "salad",
        "healthy",
        "fresh",
        "fruit",
        "vegetable",
        "bowl",
        "avocado",
        "sprout"
      ],

      name:
        "Fresh Lifestyle Campaign",

      prompt: `
Create a premium fresh-food lifestyle advertising campaign.

VISUAL STYLE:
- bright natural daylight
- clean modern environment
- fresh natural colors
- subtle greenery
- premium stone or wood surface
- soft realistic shadows
- fresh ingredient atmosphere
- shallow depth of field
- modern lifestyle photography

The result should feel fresh, healthy, natural and premium.
`
    },


    /* --------------------------------------------------------
       PREMIUM / SPECIALTY
       -------------------------------------------------------- */

    {
      id:
        "luxury-restaurant",

      keywords: [
        "special",
        "signature",
        "premium",
        "platter",
        "combo",
        "chef",
        "gourmet",
        "specialty"
      ],

      name:
        "Luxury Restaurant Campaign",

      prompt: `
Create a luxury restaurant advertising campaign.

VISUAL STYLE:
- elegant dark restaurant environment
- sophisticated table surface
- cinematic directional lighting
- refined highlights
- controlled shadows
- premium editorial composition
- subtle atmospheric depth
- high-end restaurant photography
- sophisticated food styling

The result should look like a luxury restaurant
advertisement photographed for a premium campaign.
`
    }

  ];


  /* ==========================================================
     FIND MATCHING CREATIVE DIRECTIONS
     ========================================================== */

  const searchableText =
    `${dishName} ${prompt}`
      .toLowerCase();


  const matchingCreatives =
    creativeDirections.filter(
      creative =>
        creative.keywords.some(
          keyword =>
            searchableText.includes(
              keyword
            )
        )
    );


  /* ==========================================================
     SELECT CREATIVE
     ========================================================== */

  let creative;


  if (
    matchingCreatives.length
  ) {

    /*
     * Rotate between matching concepts using
     * the source generation ID.
     *
     * This means generating the same dish again
     * can produce a different campaign.
     */

    const rotationNumber =
      Number(
        sourceGenerationId || 0
      );


    const creativeIndex =
      Math.abs(
        rotationNumber
      ) %
      matchingCreatives.length;


    creative =
      matchingCreatives[
        creativeIndex
      ];

  }

  else {

    /*
     * Generic fallback.
     *
     * Still intentionally creates a new
     * premium advertising concept.
     */

    creative = {

      id:
        "premium-editorial",

      name:
        "Premium Editorial Campaign",

      prompt: `
Create a sophisticated premium restaurant
advertising campaign.

VISUAL STYLE:
- cinematic commercial food photography
- elegant restaurant environment
- dramatic directional lighting
- sophisticated table surface
- shallow depth of field
- strong hero-food composition
- premium restaurant atmosphere
- realistic food texture
- natural rich colors
- professional editorial photography
- visually distinctive social-media campaign

Create a completely new photographic concept
appropriate to the actual food.
`
    };

  }


  console.log(
    "[MEDIA] SELECTED MARKETING CREATIVE:",
    {
      creativeId:
        creative.id,

      creativeName:
        creative.name,

      dishName,

      sourceGenerationId
    }
  );


  /* ==========================================================
     MARKETING PROMPT
     ========================================================== */

  const marketingPrompt = `

CREATE A COMPLETELY NEW RESTAURANT MARKETING CAMPAIGN.

============================================================
DISH / PRODUCT
============================================================

${dishName}

The product may be:

- a single dish
- a meal
- a combo
- a platter
- a meal box
- a burger meal
- a pizza combo
- a sandwich combo
- a fries + drink combination
- multiple food items served together
- any other restaurant menu item

IMAGE 0 is the uploaded restaurant food photograph.

IMAGE 0 is ONLY the reference for the identity,
appearance and composition of the REAL FOOD PRODUCT.

This is an IMAGE-TO-IMAGE CREATIVE TRANSFORMATION.

The output must be a NEW restaurant advertising photograph.

It is NOT:

- simple enhancement
- sharpening
- brightness correction
- color correction
- upscaling
- restoration
- denoising
- cropping
- copying the original photograph
- reproducing the original scene

============================================================
PRODUCT IDENTITY — ABSOLUTELY PRESERVE
============================================================

The viewer must recognize the SAME REAL FOOD PRODUCT.

For a SINGLE DISH:

Preserve:

- exact dish identity
- primary food
- important ingredients
- recognizable garnish
- plate or serving vessel where appropriate
- realistic portion
- realistic food texture
- recognizable preparation
- important visual characteristics

For a COMBO / MEAL / PLATTER:

TREAT THE ENTIRE COMBO AS ONE PRODUCT.

Preserve ALL important components visible in IMAGE 0.

For example, if the source contains:

- burger + fries
- sandwich + fries + drink
- pizza + sides
- chicken + fries + dip
- quesadilla + fries + sauce
- meal box containing multiple items
- platter containing multiple dishes

then ALL recognizable components must remain part of the final product.

Do NOT turn a combo into a single dish.

Do NOT remove major components.

Do NOT replace one component with another.

Do NOT invent unrelated food.

Do NOT change the fundamental identity of the combo.

============================================================
COMBO / MULTI-ITEM FOOD RULES
============================================================

When IMAGE 0 contains multiple food items:

Preserve:

- the main item
- side dishes
- fries or potatoes
- sauces and dips
- drinks when present
- garnishes
- important toppings
- recognizable serving containers
- the overall meal identity

The components may be:

- rearranged
- restyled
- repositioned
- presented at a better angle
- placed into a more premium composition

BUT they must remain recognizable as the SAME COMBO.

The model may improve food styling,
but must not redesign the menu product.

============================================================
CREATIVE CAMPAIGN
============================================================

CAMPAIGN:

${creative.name}

${creative.prompt}

The selected campaign controls:

- environment
- atmosphere
- color mood
- lighting style
- camera style
- composition
- visual storytelling
- advertising aesthetic

The campaign must be visually appropriate
for the specific food product.

============================================================
MAJOR PHOTOGRAPHIC TRANSFORMATION
============================================================

The output MUST look like a COMPLETELY NEW
professional commercial food photoshoot.

Change the photographic scene substantially.

CHANGE:

- camera angle
- camera position
- perspective
- framing
- crop
- lighting
- background
- environment
- depth
- atmosphere
- visual styling
- food arrangement
- composition

The result must NOT look like the uploaded photograph.

DO NOT:

- reproduce the original composition
- reproduce the original camera angle
- reproduce the original crop
- reproduce the original background
- reproduce the original lighting
- reproduce the original perspective
- simply enhance the source image
- simply sharpen the source image
- simply increase saturation
- simply upscale the source image

The viewer should believe that a professional
restaurant photographer created a completely NEW
advertising campaign for this exact food product.

============================================================
CAMERA
============================================================

Use:

- professional commercial camera
- premium food photography lens
- new camera perspective
- attractive hero-food perspective
- professional depth of field
- realistic optical rendering
- strong subject separation
- cinematic depth
- premium advertising photography

The camera position must be substantially
different from IMAGE 0.

Avoid copying the source camera angle.

============================================================
FOOD STYLING
============================================================

Professionally style the food.

Improve:

- arrangement
- presentation
- visual hierarchy
- texture visibility
- sauce highlights
- dimensionality
- appetizing details
- ingredient visibility
- professional plating
- premium presentation

For combos:

Arrange the components into an intentional
commercial food composition.

The main food should remain the HERO.

Supporting items should remain clearly visible
and recognizable.

Do not fundamentally alter the food.

============================================================
BACKGROUND
============================================================

Create a COMPLETELY NEW background.

The original background must NOT be copied.

Create an environment that naturally matches:

${creative.name}

The background should feel:

- premium
- photographic
- realistic
- atmospheric
- sophisticated
- appropriate for restaurant advertising

The background must support the food
without competing with the hero product.

============================================================
LIGHTING
============================================================

Completely relight the scene.

Use professional commercial food photography lighting:

- directional key light
- controlled shadows
- cinematic highlights
- subtle rim light where appropriate
- realistic reflections
- dimensional food texture
- appetizing highlights
- natural-looking specular highlights
- controlled contrast

The lighting should clearly differ from IMAGE 0.

The food should look freshly prepared,
warm, appetizing and professionally photographed.

============================================================
COMPOSITION
============================================================

The food product is the HERO.

Create:

- strong visual hierarchy
- premium framing
- intentional negative space
- attractive perspective
- foreground/background separation
- cinematic depth
- balanced advertising composition
- clear focal point
- professional food styling

For a combo:

The complete combo must be visible enough
for the viewer to understand what the customer receives.

Do not hide or crop out important combo components.

Create a composition that makes the entire
meal look abundant, premium and desirable.

============================================================
SOCIAL MEDIA FORMAT
============================================================

Create a vertical portrait composition suitable
for restaurant social media advertising.

Target:

4:5 portrait.

Recommended output:

1024 × 1280

Keep the main food product inside the important
visual region.

Leave intentional negative space where appropriate
for later marketing typography.

============================================================
TEXT
============================================================

DO NOT generate text.

FoodStop will add marketing typography separately.

DO NOT generate:

- headlines
- prices
- restaurant names
- logos
- captions
- typography
- watermarks
- fake branding
- addresses
- phone numbers
- URLs
- promotional paragraphs
- random lettering

Leave clean negative space where marketing text
could later be added by FoodStop.

============================================================
FINAL QUALITY
============================================================

The final image must look like:

A professional commercial restaurant photographer
created a COMPLETELY NEW advertising campaign
for:

"${dishName}"

The viewer should immediately understand:

SAME REAL FOOD PRODUCT

+

COMPLETELY NEW PROFESSIONAL PHOTOSHOOT

+

NEW COMPOSITION

+

NEW ENVIRONMENT

+

NEW LIGHTING

+

NEW MARKETING CAMPAIGN

For combos, the viewer must also recognize
the complete meal and its important components.

The final result must look suitable for:

- Instagram
- Google Business
- restaurant advertising
- food delivery marketing
- social media campaigns
- menu promotion

============================================================
STRICTLY FORBIDDEN
============================================================

- identical source photograph
- source composition
- source camera angle
- source perspective
- source crop
- source background
- source lighting
- simple enhancement
- simple upscaling
- generic phone-photo appearance
- CGI food
- plastic food
- distorted food
- unrelated food
- different dish
- different combo
- missing major combo components
- invented ingredients
- people
- hands
- text
- prices
- logos
- watermarks
- fake branding
- excessive saturation
- unrealistic food
- duplicate food items
- extra plates containing unrelated food
- impossible food arrangements
- floating food
- malformed utensils
- artificial-looking textures

============================================================
FINAL INSTRUCTION
============================================================

Create a NEW premium commercial restaurant
advertising photograph.

PRESERVE THE REAL FOOD PRODUCT.

TRANSFORM THE PHOTOGRAPH.

For a combo, PRESERVE THE COMPLETE COMBO.

Do not merely enhance IMAGE 0.

Create the feeling that the restaurant
commissioned a professional advertising
photoshoot specifically for this product.

${clean(prompt)}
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
    "food-reference.jpg"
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
     ========================================================== */

  form.append(
    "guidance",
    "6"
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
    "[MEDIA] RUNNING FLUX.2 KLEIN MARKETING IMAGE:",
    {
      model:
        IMAGE_EDIT_MODEL,

      creative:
        creative.name,

      creativeId:
        creative.id,

      dishName,

      sourceGenerationId,

      inputBytes:
        imageBlob.size,

      output:
        "1024x1280",

      guidance:
        6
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
      creative:
        creative.name,

      creativeId:
        creative.id,

      dishName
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

    creativeId:
      creative.id,

    creativeName:
      creative.name

  };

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

    const generationId =
      await createGeneration(
        c.env.DB,
        {

          locationId:
            payload.location_id,

          contentId,

          channel:
            finalChannel,

          mediaType:
            "image",

          status:
            "processing",

          sourceImageUrl:
            null,

          prompt:
            "Restaurant-provided source image",

          provider:
            "user",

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
   GENERATE IMAGE
   ============================================================ */

export async function generateImageRoute(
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

    const prompt =
      clean(
        body?.prompt
      );


    if (
      !prompt
    ) {

      return jsonError(
        "prompt is required",
        400
      );

    }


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


    let sourceImage =
      null;


    let sourceImageUrl =
      null;


    /* ========================================================
       FIND SOURCE GENERATION
       ======================================================== */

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


    /* ========================================================
       SOURCE NOT FOUND
       ======================================================== */

    if (
      !sourceRow
    ) {

      return jsonError(
        "Source image generation was not found.",
        404
      );

    }


    /* ========================================================
       LOCATION SECURITY
       ======================================================== */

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


    /* ========================================================
       SOURCE MUST BE IMAGE
       ======================================================== */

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


    /* ========================================================
       SOURCE R2 KEY REQUIRED
       ======================================================== */

    if (
      !sourceRow.r2_key
    ) {

      return jsonError(
        "Source image has no R2 object.",
        400
      );

    }


    /* ========================================================
       SOURCE MUST BE READY
       ======================================================== */

    const sourceStatus =
      String(
        sourceRow.status ||
        ""
      ).toLowerCase();


    if (
      sourceStatus !==
        "uploaded" &&
      sourceStatus !==
        "completed"
    ) {

      return jsonError(
        "Selected source image is not ready.",
        400
      );

    }


    /* ========================================================
       LOAD SOURCE IMAGE FROM R2
       ======================================================== */

    console.log(
      "[MEDIA] Loading source image from R2:",
      {
        generationId:
          sourceGenerationId,

        r2Key:
          sourceRow.r2_key,

        locationId:
          payload.location_id,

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


    /* ========================================================
       SOURCE MIME TYPE
       ======================================================== */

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


    /* ========================================================
       CONVERT R2 OBJECT TO BLOB
       ======================================================== */

    const sourceArrayBuffer =
      await r2Source.arrayBuffer();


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
      "[MEDIA] SOURCE IMAGE READY FOR FLUX.2 KLEIN:",
      {
        generationId:
          sourceGenerationId,

        size:
          sourceImage.size,

        type:
          sourceImage.type
      }
    );


    /* ========================================================
       SOURCE MEDIA URL
       ======================================================== */

    sourceImageUrl =
      `${MEDIA_BASE_URL}` +
      `/api/admin/media/file/` +
      `${sourceRow.id}`;


    /* ========================================================
       EXPIRATION
       ======================================================== */

    const expiresAt =
      expirationIso();


    /* ========================================================
       CREATE NEW GENERATION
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
            "image",

          status:
            "processing",

          sourceImageUrl,

          prompt,

          provider:
            "cloudflare",

          expiresAt

        }
      );


    /* ========================================================
       GENERATE MARKETING IMAGE
       ======================================================== */

    try {

      console.log(
        "[MEDIA] Starting marketing image edit:",
        {
          sourceGenerationId,
          generationId,
          dishName:
            dishName ||
            null
        }
      );


      const generated =
        await generateImageWithCloudflareAI(
          c.env,

          prompt,

          sourceImage,

          {
            dishName,

            generationId:
              sourceGenerationId,

            contentId,

            channel
          }
        );


      /* ======================================================
         VERIFY RESULT
         ====================================================== */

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
          provider:
            generated.provider,

          model:
            generated.model
        }
      );


      /* ======================================================
         CONVERT GENERATED IMAGE
         ====================================================== */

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


      /* ======================================================
         MIME TYPE
         ====================================================== */

      const mimeType =
        generated.mimeType ||
        "image/jpeg";


      /* ======================================================
         EXTENSION
         ====================================================== */

      const extension =
        mimeType === "image/png"
          ? "png"
          : mimeType === "image/webp"
            ? "webp"
            : "jpg";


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


      /* ======================================================
         UPLOAD NEW MARKETING IMAGE
         ====================================================== */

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
          "Generated marketing image could not be verified in R2."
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
         VERIFY SOURCE IS STILL CURRENT
         ====================================================== */

      const currentSource =
        await c.env.DB
          .prepare(`
            SELECT
              id,
              status,
              provider,
              content_id,
              channel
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
        currentSource.provider !==
          "user" ||
        currentSource.status !==
          "uploaded"
      ) {

        console.log(
          "[MEDIA] Source was replaced while generation was running:",
          {
            sourceGenerationId,
            generationId
          }
        );


        /* ====================================================
           DELETE NEWLY GENERATED R2 OBJECT
           ==================================================== */

        try {

          await c.env.R2_BUCKET.delete(
            r2Key
          );

        } catch (
          cleanupError
        ) {

          console.error(
            "[MEDIA] Failed to delete stale generated image:",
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
              "Source image was replaced before generation completed."

          }
        );


        return jsonError(
          "The dish photo was replaced while the marketing image was being generated.",
          409
        );

      }


      /* ======================================================
         FIND PREVIOUS AI MARKETING IMAGE
         ====================================================== */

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
            generationId,
            contentId,
            contentId,
            channel
          )
          .first();


      /* ======================================================
         DELETE PREVIOUS AI MARKETING IMAGE
         ====================================================== */

      if (
        previousMarketingImage
      ) {

        console.log(
          "[MEDIA] Replacing previous marketing image:",
          {
            oldGenerationId:
              previousMarketingImage.id,

            oldR2Key:
              previousMarketingImage.r2_key,

            newGenerationId:
              generationId,

            contentId,

            channel
          }
        );


        await deleteMediaGeneration(
          c.env,
          previousMarketingImage
        );

      }


      /* ======================================================
         UPDATE NEW GENERATION
         ====================================================== */

      await updateGeneration(
        c.env.DB,
        generationId,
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


      /* ======================================================
         SUCCESS
         ====================================================== */

      console.log(
        "[MEDIA] MARKETING IMAGE REPLACED SUCCESSFULLY:",
        {
          generationId,
          r2Key,
          sourceGenerationId,
          contentId,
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

          expires_at:
            expiresAt

        }

      });


    } catch (
      generationError
    ) {

      console.error(
        "[MEDIA] IMAGE GENERATION ERROR:",
        generationError
      );


      await updateGeneration(
        c.env.DB,
        generationId,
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
