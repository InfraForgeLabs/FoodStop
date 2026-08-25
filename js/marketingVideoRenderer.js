/*
 * ============================================================
 * FOODSTOP MARKETING VIDEO RENDERER
 * ============================================================
 *
 * Browser-side 15-second restaurant marketing video.
 *
 * Input:
 *   Restaurant/generated image
 *
 * Output:
 *   MP4
 *   720x1280
 *   24 FPS
 *   15 seconds
 *
 * No P-Video.
 * No AI Gateway.
 * No video AI credits.
 * ============================================================
 */

import {
  Output,
  Mp4OutputFormat,
  BufferTarget,
  CanvasSource
} from "/js/mediabunny.mjs";


const CONFIG = {

  width: 720,

  height: 1280,

  fps: 24,

  duration: 15,

  bitrate: 2_500_000

};


/* ============================================================
   IMAGE LOADER
   ============================================================ */

async function loadImage(
  source
) {

  if (
    source instanceof
    HTMLImageElement
  ) {

    if (
      source.complete &&
      source.naturalWidth > 0
    ) {

      return source;

    }


    await new Promise(
      (
        resolve,
        reject
      ) => {

        source.onload =
          resolve;

        source.onerror =
          reject;

      }
    );


    return source;

  }


  if (
    source instanceof
    Blob
  ) {

    return await createImageBitmap(
      source
    );

  }


  if (
    typeof source ===
    "string"
  ) {

    const response =
      await fetch(
        source
      );


    if (
      !response.ok
    ) {

      throw new Error(
        `Could not load image: HTTP ${response.status}`
      );

    }


    const blob =
      await response.blob();


    return await createImageBitmap(
      blob
    );

  }


  throw new Error(
    "Unsupported image source."
  );

}


/* ============================================================
   EASING
   ============================================================ */

function easeInOut(
  value
) {

  if (
    value < 0.5
  ) {

    return (
      2 *
      value *
      value
    );

  }


  return (
    1 -
    Math.pow(
      -2 *
      value +
      2,
      2
    ) /
    2
  );

}


/* ============================================================
   COVER CALCULATION
   ============================================================ */

function calculateCover(
  imageWidth,
  imageHeight,
  canvasWidth,
  canvasHeight,
  zoom
) {

  const imageRatio =
    imageWidth /
    imageHeight;


  const canvasRatio =
    canvasWidth /
    canvasHeight;


  let width;

  let height;


  if (
    imageRatio >
    canvasRatio
  ) {

    height =
      canvasHeight *
      zoom;

    width =
      height *
      imageRatio;

  } else {

    width =
      canvasWidth *
      zoom;

    height =
      width /
      imageRatio;

  }


  return {

    width,

    height

  };

}


/* ============================================================
   DRAW FRAME
   ============================================================ */

function drawMarketingFrame(
  ctx,
  image,
  time
) {

  const {
    width,
    height,
    duration
  } =
    CONFIG;


  const progress =
    Math.min(
      1,
      Math.max(
        0,
        time /
        duration
      )
    );


  const eased =
    easeInOut(
      progress
    );


  /*
   * Slow cinematic zoom.
   *
   * 1.02 -> 1.13
   */

  const zoom =
    1.02 +
    (
      eased *
      0.11
    );


  const cover =
    calculateCover(

      image.width,

      image.height,

      width,

      height,

      zoom

    );


  /*
   * Slow horizontal movement.
   */

  const panX =
    Math.sin(
      progress *
      Math.PI
    ) *
    width *
    0.018;


  /*
   * Small vertical movement.
   */

  const panY =
    Math.sin(
      progress *
      Math.PI *
      0.8
    ) *
    height *
    0.010;


  const x =
    (
      width -
      cover.width
    ) /
    2 +
    panX;


  const y =
    (
      height -
      cover.height
    ) /
    2 +
    panY;


  /*
   * Clear.
   */

  ctx.fillStyle =
    "#000";

  ctx.fillRect(
    0,
    0,
    width,
    height
  );


  /*
   * Main image.
   */

  ctx.save();


  ctx.imageSmoothingEnabled =
    true;

  ctx.imageSmoothingQuality =
    "high";


  ctx.drawImage(

    image,

    x,

    y,

    cover.width,

    cover.height

  );


  ctx.restore();


  /*
   * ========================================================
   * CINEMATIC TOP/BOTTOM GRADIENT
   * ========================================================
   */

  const gradient =
    ctx.createLinearGradient(

      0,
      0,
      0,
      height

    );


  gradient.addColorStop(
    0,
    "rgba(0,0,0,0.12)"
  );


  gradient.addColorStop(
    0.25,
    "rgba(0,0,0,0)"
  );


  gradient.addColorStop(
    0.70,
    "rgba(0,0,0,0)"
  );


  gradient.addColorStop(
    1,
    "rgba(0,0,0,0.30)"
  );


  ctx.fillStyle =
    gradient;


  ctx.fillRect(

    0,
    0,
    width,
    height

  );


  /*
   * ========================================================
   * VIGNETTE
   * ========================================================
   */

  const vignette =
    ctx.createRadialGradient(

      width / 2,

      height / 2,

      height * 0.22,

      width / 2,

      height / 2,

      height * 0.78

    );


  vignette.addColorStop(
    0,
    "rgba(0,0,0,0)"
  );


  vignette.addColorStop(
    0.70,
    "rgba(0,0,0,0.03)"
  );


  vignette.addColorStop(
    1,
    "rgba(0,0,0,0.35)"
  );


  ctx.fillStyle =
    vignette;


  ctx.fillRect(

    0,
    0,
    width,
    height

  );


  /*
   * ========================================================
   * FADE
   * ========================================================
   */

  let fade =
    0;


  if (
    time < 0.6
  ) {

    fade =
      1 -
      (
        time /
        0.6
      );

  }


  if (
    time >
    duration - 0.6
  ) {

    fade =
      Math.max(

        fade,

        (
          time -
          (
            duration -
            0.6
          )
        ) /
        0.6

      );

  }


  if (
    fade > 0
  ) {

    ctx.fillStyle =
      `rgba(0,0,0,${fade})`;


    ctx.fillRect(

      0,
      0,
      width,
      height

    );

  }

}


/* ============================================================
   CREATE MARKETING VIDEO
   ============================================================ */

export async function createMarketingVideo(
  imageSource,
  options = {}
) {

  const config = {

    ...CONFIG,

    ...options

  };


  if (
    typeof VideoEncoder ===
    "undefined"
  ) {

    throw new Error(

      "Video generation requires a browser with WebCodecs support."

    );

  }


  /*
   * Load source.
   */

  const image =
    await loadImage(
      imageSource
    );


  /*
   * Canvas.
   */

  const canvas =
    document.createElement(
      "canvas"
    );


  canvas.width =
    config.width;


  canvas.height =
    config.height;


  const ctx =
    canvas.getContext(
      "2d",
      {
        alpha: false
      }
    );


  if (!ctx) {

    throw new Error(
      "Could not create video canvas."
    );

  }


  /*
   * ========================================================
   * MEDIABUNNY TARGET
   * ========================================================
   */

  const target =
    new BufferTarget();


  const output =
    new Output({

      format:
        new Mp4OutputFormat(),

      target

    });


  /*
   * ========================================================
   * CANVAS VIDEO TRACK
   * ========================================================
   */

  const videoSource =
    new CanvasSource(

      canvas,

      {

        codec:
          "avc",

        width:
          config.width,

        height:
          config.height,

        bitrate:
          config.bitrate,

        framerate:
          config.fps

      }

    );


  output.addVideoTrack(
    videoSource
  );


  /*
   * Start MP4 writer.
   */

  await output.start();


  /*
   * ========================================================
   * RENDER 360 FRAMES
   * ========================================================
   */

  const totalFrames =
    Math.round(

      config.duration *
      config.fps

    );


  const frameDuration =
    1 /
    config.fps;


  for (
    let frameIndex = 0;

    frameIndex <
    totalFrames;

    frameIndex++
  ) {

    const timestamp =
      frameIndex *
      frameDuration;


    drawMarketingFrame(

      ctx,

      image,

      timestamp

    );


    /*
     * Add current canvas frame.
     */

    await videoSource.add(

      timestamp,

      frameDuration

    );


    /*
     * Keep browser responsive.
     */

    if (
      frameIndex %
      12 ===
      0
    ) {

      await new Promise(
        resolve =>
          requestAnimationFrame(
            resolve
          )
      );

    }


    /*
     * Progress callback.
     */

    if (
      typeof options.onProgress ===
      "function"
    ) {

      options.onProgress(

        (
          frameIndex +
          1
        ) /
        totalFrames

      );

    }

  }


  /*
   * ========================================================
   * FINALIZE
   * ========================================================
   */

  await output.finalize();


  /*
   * BufferTarget exposes the generated data.
   */

  const buffer =
    target.buffer;


  if (
    !buffer
  ) {

    throw new Error(
      "Mediabunny did not produce an MP4 buffer."
    );

  }


  return new Blob(

    [

      buffer

    ],

    {

      type:
        "video/mp4"

    }

  );

}


/* ============================================================
   UPLOAD TO FOODSTOP
   ============================================================ */

export async function uploadMarketingVideo({

  blob,

  token,

  channel =
    "instagram",

  sourceGenerationId =
    null,

  contentId =
    null,

  prompt =
    ""

}) {

  if (
    !(blob instanceof Blob)
  ) {

    throw new Error(
      "A rendered video Blob is required."
    );

  }


  const form =
    new FormData();


  form.append(

    "video",

    blob,

    `foodstop-marketing-${Date.now()}.mp4`

  );


  form.append(

    "channel",

    channel

  );


  if (
    sourceGenerationId
  ) {

    form.append(

      "source_generation_id",

      String(
        sourceGenerationId
      )

    );

  }


  if (
    contentId
  ) {

    form.append(

      "content_id",

      String(
        contentId
      )

    );

  }


  form.append(

    "prompt",

    prompt ||

    "15-second FoodStop restaurant marketing video"

  );


  const response =
    await fetch(

      "https://foodstop-api.infraforgelabs.workers.dev/api/admin/media/upload-rendered-video",

      {

        method:
          "POST",

        headers: {

          Authorization:
            `Bearer ${token}`

        },

        body:
          form

      }

    );


  const data =
    await response.json();


  if (
    !response.ok ||
    data.success === false
  ) {

    throw new Error(

      data.error ||

      `Video upload failed (${response.status})`

    );

  }


  return data;

}


/* ============================================================
   GLOBAL API
   ============================================================ */

window.FoodStopMarketingVideo = {

  create:
    createMarketingVideo,

  upload:
    uploadMarketingVideo

};
