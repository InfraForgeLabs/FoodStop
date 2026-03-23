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

  // ✅ Return cached if still valid
  if (!force && BRAND && (now - BRAND_TS < BRAND_TTL)) {
    return BRAND;
  }

  const res = await api("/api/location/get");

  if (!res || !res.success) {
    return {
      brand_name: "POS System",
      location_name: "",
      logo_url: "/logo.png"
    };
  }

  BRAND = {
    brand_name: res.brand_name || "POS System",
    location_name: res.location_name || "",
    logo_url: res.logo_url || "/logo.png"
  };

  BRAND_TS = now;

  return BRAND;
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
