// =====================
// GLOBAL BRAND CACHE
// =====================
let BRAND = null;
let BRAND_TS = 0;

const BRAND_TTL = 5 * 60 * 1000; // 5 minutes

const API_BASE = "https://foodstop-api.infraforgelabs.workers.dev/api";

// =====================
// RESOLVE LOCATION (QR + ADMIN SAFE)
// =====================
function resolveLocationCode() {

  const params = new URLSearchParams(window.location.search);
  let loc = params.get("loc");

  // ✅ Admin fallback (you can set this on login)
  if (!loc) {
    loc = localStorage.getItem("admin_location_code");
  }

  return loc;
}

// =====================
// FETCH BRAND (SAFE)
// =====================
export async function getBrand(force = false) {

  const now = Date.now();

  if (!force && BRAND && (now - BRAND_TS < BRAND_TTL)) {
    return BRAND;
  }

  const loc = resolveLocationCode();

  // =====================
  // ❌ NO LOCATION → SAFE FALLBACK
  // =====================
  if (!loc) {

    BRAND = {
      brand_name: "POS System",
      location_name: "",
      logo_url: "/logo.png"
    };

    BRAND_TS = now;
    return BRAND;
  }

  // =====================
  // ✅ FETCH FROM API
  // =====================
  try {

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

    // =====================
    // 🔁 SAFE FALLBACK
    // =====================
    BRAND = {
      brand_name: "POS System",
      location_name: "",
      logo_url: "/logo.png"
    };

    BRAND_TS = now;

    return BRAND;
  }
}

// =====================
// APPLY BRAND TO UI
// =====================
export async function applyBrand(pageName = "", forceRefresh = false) {

  const brand = await getBrand(forceRefresh);

  // =====================
  // HEADER TITLE
  // =====================
  const titleEl = document.getElementById("headerTitle");

  if (titleEl) {
    titleEl.innerText = pageName
      ? `${brand.brand_name} (${brand.location_name}) - ${pageName}`
      : `${brand.brand_name} (${brand.location_name})`;
  }

  // =====================
  // LOGO
  // =====================
  const logoEl = document.getElementById("brandLogo");

  if (logoEl) {
    logoEl.src = brand.logo_url;
  }

  // =====================
  // BROWSER TITLE
  // =====================
  document.title = pageName
    ? `${brand.brand_name} - ${pageName}`
    : brand.brand_name;

  // =====================
  // FAVICON (DYNAMIC)
  // =====================
  let favicon = document.querySelector("link[rel='icon']");

  if (!favicon) {
    favicon = document.createElement("link");
    favicon.rel = "icon";
    document.head.appendChild(favicon);
  }

  favicon.href = brand.logo_url;
}
