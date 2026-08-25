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
  "@cf/black-forest-labs/flux-2-klein-4b";


/* ============================================================
   PREPARE SOURCE IMAGE FOR FLUX.2 KLEIN
   ============================================================ */

/*
 * FLUX.2 Klein reference images must be smaller than
 * 512x512.
 *
 * We resize the user's original image to a maximum of
 * 510x510 before sending it to the AI model.
 *
 * IMPORTANT:
 *
 * Original image stays untouched in R2.
 *
 * This resized image exists only in memory for AI input.
 */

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
      "Source image must be a Blob."
    );

  }


  if (
    !env?.IMAGES
  ) {

    throw new Error(
      "Cloudflare Images binding (IMAGES) is not configured."
    );

  }


  console.log(
    "[MEDIA] Preparing source image for FLUX.2 Klein:",
    {
      size:
        sourceImage.size,

      type:
        sourceImage.type
    }
  );


  /*
   * ==========================================================
   * RESIZE
   * ==========================================================
   *
   * 510x510 is intentional.
   *
   * Cloudflare requires reference images to be smaller
   * than 512x512.
   *
   * scale-down preserves the original aspect ratio.
   */

  const transformedResponse =
    await env.IMAGES
      .input(
        sourceImage
      )
      .transform({
        width:
          510,

        height:
          510,

        fit:
          "scale-down"
      })
      .output({
        format:
          "image/jpeg",

        quality:
          82
      })
      .response();


  if (
    !transformedResponse?.ok
  ) {

    throw new Error(
      `Source image resize failed: HTTP ${transformedResponse?.status || 500}`
    );

  }


  const resizedBytes =
    await transformedResponse.arrayBuffer();


  if (
    !resizedBytes ||
    resizedBytes.byteLength === 0
  ) {

    throw new Error(
      "Source image resize returned empty data."
    );

  }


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

      type:
        resizedBlob.type
    }
  );


  return resizedBlob;

}

/* ============================================================
   GENERATE / EDIT IMAGE
   ============================================================ */

async function generateImageWithCloudflareAI(
  env,
  prompt,
  sourceImage = null
) {

  if (
    !env?.AI
  ) {

    throw new Error(
      "Cloudflare Workers AI binding (AI) is not configured."
    );

  }


  /* ==========================================================
     IMAGE EDITING
     ========================================================== */

  if (sourceImage) {

    /*
     * --------------------------------------------------------
     * Prepare source
     * --------------------------------------------------------
     */

    let imageBlob =
      await prepareSourceImageForFlux(
        sourceImage
      );


    /*
     * --------------------------------------------------------
     * Validate size
     * --------------------------------------------------------
     */

    if (
      imageBlob.size >
      10 * 1024 * 1024
    ) {

      throw new Error(
        "Source image is too large. Maximum size is 10 MB."
      );

    }


    console.log(
      "[MEDIA] IMAGE EDIT SOURCE:",
      {
        size:
          imageBlob.size,

        type:
          imageBlob.type
      }
    );


    /* ========================================================
       BUILD MARKETING PROMPT
       ======================================================== */

    const marketingPrompt = `
Create a NEW premium commercial restaurant advertising
photograph using the uploaded food photograph as the
source/reference.

The uploaded image contains the REAL DISH that must remain
the subject of the advertisement.

IMPORTANT:
Keep the same recognizable food and dish identity,
but DO NOT simply reproduce the original photograph.

PRESERVE THE FOOD:
- same dish
- same main ingredients
- same recognizable food identity
- realistic food texture
- realistic portion
- recognizable garnish where appropriate

TRANSFORM THE PHOTOGRAPHY:

Create a noticeably different professional food-commercial
presentation.

Change and improve:
- camera composition
- framing
- photographic perspective
- depth of field
- lighting direction
- background
- restaurant atmosphere
- food styling
- visual hierarchy
- shadows
- highlights
- contrast
- color grading

MARKETING LOOK:

High-end restaurant advertising campaign.

Use:
- cinematic warm restaurant lighting
- professional studio-quality food lighting
- appetizing highlights on the food
- realistic natural shadows
- shallow depth of field
- premium bokeh
- elegant restaurant environment
- sophisticated table setting
- realistic reflections
- polished commercial photography
- strong visual focus on the food
- premium Instagram advertising aesthetic

COMPOSITION:

Recompose the scene rather than copying the source
composition.

Place the dish as the hero subject.

Use an attractive professional restaurant camera
composition with the food occupying the visual focus.

Create natural foreground and background depth.

The background should be softly blurred and elegant.

The result should look like a professional food photographer
was hired to photograph this dish for a restaurant campaign.

VERY IMPORTANT:

This must look like a NEW MARKETING PHOTOGRAPH,
not an enhanced copy of the uploaded photograph.

Keep the food recognizable while substantially improving
the photographic presentation.

DO NOT:
- create a different dish
- replace the main food
- add unrelated food
- add people
- add hands
- add text
- add prices
- add logos
- add watermarks
- create CGI-looking food
- create plastic-looking food
- excessively oversaturate
- distort the food
- make the result look artificial

${clean(prompt) || ""}
`.trim();


    /* ========================================================
       MULTIPART REQUEST
       ======================================================== */

    const form =
      new FormData();


    /*
     * CRITICAL:
     *
     * FLUX.2 Klein expects:
     *
     * input_image_0
     */

    form.append(
      "input_image_0",
      imageBlob,
      "source.jpg"
    );


    /*
     * Marketing prompt.
     */

    form.append(
      "prompt",
      marketingPrompt
    );


    /*
     * Instagram portrait format.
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
     * Guidance makes the model follow the
     * marketing instruction more strongly.
     *
     * Keep moderate to avoid excessive distortion.
     */

    form.append(
      "guidance",
      "4"
    );


    /*
     * DO NOT send:
     *
     * seed
     * steps
     *
     * Klein 4B uses fixed 4-step inference.
     */


    /* ========================================================
       SERIALIZE MULTIPART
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
      "[MEDIA] RUNNING FLUX.2 KLEIN IMAGE EDIT"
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
      "[MEDIA] FLUX.2 KLEIN EDIT COMPLETED"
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
     TEXT-TO-IMAGE FALLBACK
     ========================================================== */

  const form =
    new FormData();


  form.append(
    "prompt",
    buildImagePrompt(
      prompt
    )
  );


  form.append(
    "width",
    "1024"
  );


  form.append(
    "height",
    "1280"
  );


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
      "Cloudflare AI returned no image."
    );

  }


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


    /* ========================================================
       SOURCE GENERATION
       ======================================================== */

    /*
     * The frontend should send:
     *
     * source_generation_id
     *
     * Example:
     *
     * {
     *   "source_generation_id": 5
     * }
     *
     * We retrieve the original image directly from R2.
     *
     * IMPORTANT:
     *
     * We DO NOT fetch:
     *
     * /api/admin/media/file/5
     *
     * because that endpoint is protected by JWT.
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
       SOURCE MUST BE USABLE
       ======================================================== */

    if (
      !sourceRow.r2_key
    ) {

      return jsonError(
        "Source image has no R2 object.",
        400
      );

    }


    /*
     * We intentionally allow:
     *
     * uploaded
     * completed
     *
     * because the user can use either:
     *
     * - original uploaded dish image
     * - previously generated marketing image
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
       GET SOURCE IMAGE DIRECTLY FROM R2
       ======================================================== */

    console.log(
      "[MEDIA] Loading source image from R2:",
      {
        generationId:
          sourceGenerationId,

        r2Key:
          sourceRow.r2_key,

        locationId:
          payload.location_id
      }
    );


    sourceImage =
      await c.env.R2_BUCKET.get(
        sourceRow.r2_key
      );


    if (
      !sourceImage
    ) {

      return jsonError(
        "Source image was not found in R2.",
        404
      );

    }


    /* ========================================================
       VALIDATE SOURCE CONTENT TYPE
       ======================================================== */

    const sourceMimeType =
      sourceRow.mime_type ||
      sourceImage.httpMetadata?.contentType ||
      "image/jpeg";


    if (
      !String(
        sourceMimeType
      ).toLowerCase().startsWith(
        "image/"
      )
    ) {

      return jsonError(
        "Source R2 object is not an image.",
        400
      );

    }


    /*
     * IMPORTANT:
     *
     * generateImageWithCloudflareAI() accepts:
     *
     * Blob
     * ArrayBuffer
     * Uint8Array
     * data:image/... URI
     * HTTP URL
     *
     * R2ObjectBody is not one of those types.
     *
     * Therefore convert the R2 object to a Blob.
     */

    const sourceArrayBuffer =
      await sourceImage.arrayBuffer();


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


    /*
     * Keep the protected media URL only as metadata.
     *
     * It is NOT used to download the source.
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
       GENERATE IMAGE
       ======================================================== */

    try {

      console.log(
        "[MEDIA] Starting marketing image edit:",
        {
          sourceGenerationId,
          generationId
        }
      );


      const generated =
        await generateImageWithCloudflareAI(
          c.env,

          prompt,

          sourceImage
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


      const mimeType =
        generated.mimeType ||
        "image/jpeg";


      /* ======================================================
         DETERMINE EXTENSION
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
