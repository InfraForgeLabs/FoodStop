// =====================
// GLOBAL BRAND CACHE
// =====================
let BRAND = null;

// =====================
// FETCH BRAND (ONLY ONCE)
// =====================
export async function getBrand() {

  if (BRAND) return BRAND;

  const res = await api("/api/location/get");

  if (!res || !res.success) {
    return {
      brand_name: "POS System",
      location_name: "", // ✅ add fallback
      logo_url: "/logo.png"
    };
  }

  BRAND = {
    brand_name: res.brand_name || "POS System",
    location_name: res.location_name || "", // 🔥 ADD THIS
    logo_url: res.logo_url || "/logo.png"
  };

  return BRAND;
}

// =====================
// APPLY BRAND TO HEADER
// =====================
export async function applyBrand(pageName = "") {

  const brand = await getBrand();

  // Header Title
  const titleEl = document.getElementById("headerTitle");
  if (titleEl) {
    titleEl.innerText = pageName
      ? `${brand.brand_name} - ${pageName}`
      : brand.brand_name;
  }

  // Logo
  const logoEl = document.querySelector("header img");
  if (logoEl) {
    logoEl.src = brand.logo_url;
  }

  // Browser Title
  document.title = pageName
    ? `${brand.brand_name} - ${pageName}`
    : brand.brand_name;

  // 🔥 Dynamic Favicon
  let favicon = document.querySelector("link[rel='icon']");

  if (!favicon) {
    favicon = document.createElement("link");
    favicon.rel = "icon";
    document.head.appendChild(favicon);
  }

  favicon.href = brand.logo_url;
}
