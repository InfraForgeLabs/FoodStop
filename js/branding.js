// =====================
// GLOBAL BRAND CACHE
// =====================
let BRAND = null;
let BRAND_TS = 0;

const BRAND_TTL = 5 * 60 * 1000; // 5 minutes

// =====================
// FETCH BRAND (WITH TTL)
// =====================
export async function getBrand(force = false) {

  const now = Date.now();

  if (!force && BRAND && (now - BRAND_TS < BRAND_TTL)) {
    return BRAND;
  }

  try {

    const params = new URLSearchParams(window.location.search);
    const loc = params.get("loc");

    const API_BASE = "https://foodstop-api.infraforgelabs.workers.dev/api";

    const response = await fetch(API_BASE + "/public/menu/" + loc);

    if (!response.ok) throw new Error("Brand fetch failed");

    const data = await response.json();

    BRAND = {
      brand_name: data.brand_name || "POS System",
      location_name: data.location_name || "",
      logo_url: data.logo_url || "/logo.png"
    };

    BRAND_TS = now;

    return BRAND;

  } catch (e) {

    console.warn("Brand fetch failed:", e);

    return {
      brand_name: "POS System",
      location_name: "",
      logo_url: "/logo.png"
    };
  }
}
// =====================
// APPLY BRAND TO HEADER
// =====================
export async function applyBrand(pageName = "", forceRefresh = false) {

  const brand = await getBrand(forceRefresh);

  // =====================
  // Header Title
  // =====================
  const titleEl = document.getElementById("headerTitle");
  if (titleEl) {
    titleEl.innerText = pageName
      ? `${brand.brand_name} (${brand.location_name}) - ${pageName}`
      : `${brand.brand_name} (${brand.location_name})`;
  }

  // =====================
  // Logo (SAFE - NO QUERY PARAMS)
  // =====================
  const logoEl = document.getElementById("brandLogo");
  if (logoEl) {
    logoEl.src = brand.logo_url;
  }

  // =====================
  // Browser Title
  // =====================
  document.title = pageName
    ? `${brand.brand_name} - ${pageName}`
    : brand.brand_name;

  // =====================
  // Dynamic Favicon
  // =====================
  let favicon = document.querySelector("link[rel='icon']");

  if (!favicon) {
    favicon = document.createElement("link");
    favicon.rel = "icon";
    document.head.appendChild(favicon);
  }

  favicon.href = brand.logo_url;
}
