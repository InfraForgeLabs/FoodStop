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
   CLOUDFLARE IMAGE GENERATION / IMAGE EDITING
   ============================================================ */

const IMAGE_EDIT_MODEL =
  "@cf/black-forest-labs/flux-2-klein-9b";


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

  if (
    !env?.AI
  ) {

    throw new Error(
      "Cloudflare Workers AI binding (AI) is not configured."
    );

  }


  /* ==========================================================
     IMAGE EDITING MODE
     ========================================================== */

  if (
    sourceImage
  ) {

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
          sourceImage?.type || null
      }
    );


    /* ========================================================
       PREPARE SOURCE IMAGE

       IMPORTANT:
       Pass BOTH env and sourceImage.
       ======================================================== */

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


    /* ========================================================
       MARKETING PROMPT
       ======================================================== */

    const marketingPrompt = `
CREATE A BRAND-NEW RESTAURANT MARKETING PHOTOGRAPH.

The uploaded image is IMAGE 0.

IMAGE 0 is ONLY the food reference.

Do NOT reproduce the original photograph.

============================================================
FOOD IDENTITY — PRESERVE
============================================================

The customer must recognize the SAME REAL DISH.

Preserve:

- same dish
- same primary food
- same important ingredients
- same recognizable garnish
- same food identity
- realistic food texture
- realistic portion
- realistic food appearance

Do NOT replace the food with another dish.

============================================================
MAJOR CREATIVE TRANSFORMATION — REQUIRED
============================================================

The output MUST look like a newly photographed
professional restaurant advertisement.

The result MUST NOT look like the uploaded photo.

Do NOT:

- copy the original composition
- copy the original camera angle
- copy the original crop
- copy the original background
- copy the original lighting
- simply sharpen the source
- simply brighten the source
- simply recolor the source
- upscale the source
- reproduce the source photograph

Instead:

RE-DESIGN THE ENTIRE PHOTOGRAPHIC SCENE.

============================================================
SELECTED CREATIVE CAMPAIGN
============================================================

${creative.name}

${creative.prompt}

============================================================
CAMERA
============================================================

Use:

- new camera angle
- new perspective
- new crop
- professional commercial lens
- hero-food perspective
- strong subject separation
- shallow depth of field
- cinematic depth
- professional food photography

The original camera position must NOT be reproduced.

============================================================
FOOD STYLING
============================================================

Professionally restyle the food.

Improve:

- arrangement
- presentation
- sauce appearance
- texture
- highlights
- dimensionality
- natural shadows
- appetizing details

The food must remain believable and authentic.

============================================================
ENVIRONMENT
============================================================

Create a COMPLETELY NEW environment.

The source background must NOT be reproduced.

Build a professional restaurant advertising environment
appropriate to the selected creative campaign.

============================================================
LIGHTING
============================================================

Completely relight the scene.

Use:

- directional key light
- cinematic highlights
- controlled shadows
- subtle rim light
- realistic reflections
- dimensional texture
- professional commercial lighting

============================================================
COMPOSITION
============================================================

Create a NEW advertising composition.

The food is the HERO.

Use:

- intentional negative space
- strong visual hierarchy
- premium styling
- foreground/background separation
- cinematic depth
- balanced composition

============================================================
TEXT
============================================================

DO NOT generate text.

DO NOT generate:

- headlines
- prices
- logos
- captions
- watermarks
- fake branding
- typography

The final output should be clean advertising photography.

============================================================
FINAL QUALITY
============================================================

The final image should look like:

A professional commercial food photographer
was hired to create a completely NEW advertising
campaign for this restaurant.

The viewer should immediately understand:

SAME DISH
+
COMPLETELY NEW PROFESSIONAL CAMPAIGN

============================================================
STRICTLY FORBIDDEN
============================================================

- identical source photograph
- original composition
- original camera angle
- original background
- original crop
- simple enhancement
- CGI food
- plastic food
- distorted food
- unrelated food
- people
- hands
- text
- prices
- logos
- watermarks

${clean(prompt)}

`.trim();

    /* ========================================================
       BUILD MULTIPART FORM
       ======================================================== */

    const form =
      new FormData();


    /*
     * CRITICAL:
     *
     * Cloudflare requires:
     *
     * input_image_0
     */

    form.append(
      "input_image_0",
      imageBlob,
      "food-reference.jpg"
    );


    form.append(
      "prompt",
      marketingPrompt
    );


    /*
     * Instagram portrait output.
     */

    form.append(
      "width",
      "1024"
    );


    form.append(
      "height",
      "1280"
    );


    /*
     * Guidance is supported by FLUX.2 Klein.
     *
     * Higher guidance makes the marketing instruction
     * stronger.
     */

    form.append(
      "guidance",
      "6"
    );


    /* ========================================================
       SERIALIZE FOR WORKERS AI
       ======================================================== */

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


    console.log(
      "[MEDIA] RUNNING FLUX.2 KLEIN IMAGE EDIT:",
      {
        model:
          IMAGE_EDIT_MODEL,

        inputBytes:
          imageBlob.size,

        output:
          "1024x1280",

        guidance:
          6
      }
    );


    /* ========================================================
       RUN CLOUDFLARE AI
       ======================================================== */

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


    if (
      !result?.image
    ) {

      throw new Error(
        "Cloudflare AI returned no edited image."
      );

    }


    console.log(
      "[MEDIA] FLUX.2 KLEIN MARKETING IMAGE COMPLETED"
    );


    return {

      base64:
        result.image,

      mimeType:
        "image/jpeg",

      provider:
        "cloudflare",

      model:
        IMAGE_EDIT_MODEL

    };

  }


  /* ==========================================================
     NO SOURCE IMAGE
     ========================================================== */

  throw new Error(
    "Source image is required for restaurant marketing image generation."
  );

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
   CLOUDFLARE VIDEO GENERATION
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


    const expiresAt =
      expirationIso();


    await replacePreviousContentMedia(
      c.env.DB,
      {
        locationId:
          payload.location_id,

        contentId,

        channel:
          channel ||
          "instagram"
      }
    );

    const generationId =
      await createGeneration(

        c.env.DB,

        {

          locationId:
            payload.location_id,

          contentId,

          channel:
            channel ||
            "instagram",

          mediaType:
            "image",

          status:
            "uploaded",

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

      const bytes =
        await file.arrayBuffer();


      const extension =
        extensionFromMime(
          file.type
        );


      const r2Key =
        buildR2Key(

          payload.location_id,

          "image",

          generationId,

          extension

        );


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


      const fileName =
        r2Key
          .split("/")
          .pop();


      const mediaUrl =

        `${MEDIA_BASE_URL}` +

        `/api/admin/media/file/` +

        `${generationId}`;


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
            channel ||
            "instagram",

          media_type:
            "image",

          status:
            "uploaded",

          provider:
            "user",

          r2_key:
            r2Key,

          media_url:
            mediaUrl,

          expires_at:
            expiresAt

        }

      });


    } catch (
      uploadError
    ) {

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


    /*
     * Optional dish name.
     *
     * This is passed into the image generation layer so
     * the creative can be adapted to the actual dish.
     */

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
     * The frontend sends:
     *
     * source_generation_id
     *
     * Example:
     *
     * {
     *   "source_generation_id": 15,
     *   "dish_name": "Cheese Fries"
     * }
     *
     *
     * We retrieve the original image directly from R2.
     *
     * We DO NOT fetch:
     *
     * /api/admin/media/file/15
     *
     * because that endpoint requires Authorization.
     */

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
      await c.env.DB.prepare(`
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
      ).toLowerCase() !==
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

    /*
     * We allow:
     *
     * uploaded
     * completed
     *
     * This allows the system to use either:
     *
     * 1. Original uploaded dish photo
     * 2. Previously completed generated image
     *
     * However, the frontend marketing flow should normally
     * pass the original user-uploaded image.
     */

    const sourceStatus =
      String(
        sourceRow.status ||
        ""
      ).toLowerCase();


    if (
      sourceStatus !== "uploaded" &&
      sourceStatus !== "completed"
    ) {

      return jsonError(
        "Selected source image is not ready.",
        400
      );

    }


    /* ========================================================
       LOAD SOURCE IMAGE DIRECTLY FROM R2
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
          dishName || null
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
      r2Source.httpMetadata?.contentType ||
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

    /*
     * R2ObjectBody itself is not one of the input types
     * accepted by generateImageWithCloudflareAI().
     *
     * Convert it to ArrayBuffer -> Blob.
     */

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

    /*
     * Keep this URL only as metadata.
     *
     * It is NOT used to download the source image.
     */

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
       CREATE GENERATION RECORD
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
            dishName || null
        }
      );


      /*
       * IMPORTANT:
       *
       * Pass the actual R2 Blob.
       *
       * Also pass the dish information so the AI layer
       * can create a stronger marketing composition.
       */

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
         UPLOAD GENERATED IMAGE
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

      /*
       * This prevents an old generation from overwriting
       * a newer uploaded dish photo.
       *
       * Example:
       *
       * Photo A
       *   ↓
       * generation starts
       *
       * User uploads Photo B
       *   ↓
       * generation finishes
       *
       * Photo A result is discarded.
       */

      const currentSource =
        await c.env.DB.prepare(`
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
        currentSource.provider !== "user" ||
        currentSource.status !== "uploaded"
      ) {

        console.log(
          "[MEDIA] Source was replaced while generation was running:",
          {
            sourceGenerationId,
            generationId
          }
        );


        /*
         * Delete generated R2 object because it no longer
         * belongs to the current uploaded source.
         */

        if (
          r2Key
        ) {

          await c.env.R2_BUCKET.delete(
            r2Key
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
         UPDATE GENERATION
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
            dishName || null,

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


    /*
     * The restaurant can provide a custom marketing
     * instruction, but FoodStop supplies the marketing
     * framework automatically.
     */

    const prompt =

      clean(
        body?.prompt
      ) ||

      "Create a premium promotional advertisement for this restaurant dish.";


    const contentId =
      body?.content_id ||
      null;


    /*
     * Preferred input:
     *
     * source_generation_id
     *
     * This can be:
     *
     * - uploaded restaurant image
     * - generated FoodStop image
     */

    const sourceGenerationId =

      body?.source_generation_id ||

      body?.image_generation_id ||

      null;


    const sourceImageUrl =

      clean(
        body?.source_image_url
      );


    if (

      !sourceGenerationId &&

      !sourceImageUrl

    ) {

      return jsonError(

        "source_generation_id or source_image_url is required for video generation.",

        400

      );

    }


    const expiresAt =
      expirationIso();


    /*
     * Create D1 record first.
     */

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


    try {

      /*
       * Load restaurant image.
       */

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


      /*
       * Generate 15-second marketing video.
       */

      const generated =

        await generateVideoWithCloudflareAI(

          c.env,

          {

            imageDataUri,

            prompt

          }

        );


      /*
       * P-Video gives us a temporary URL.
       *
       * Download immediately into FoodStop R2.
       */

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


      const r2Key =

        buildR2Key(

          payload.location_id,

          "video",

          generationId,

          "mp4"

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


      const fileName =
        r2Key
          .split("/")
          .pop();


      const mediaUrl =

        `${MEDIA_BASE_URL}` +

        `/api/admin/media/file/` +

        `${generationId}`;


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
