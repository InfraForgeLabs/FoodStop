import { applyBrand } from "./branding.js";

export async function renderHeader(pageName = "", forceRefresh = false) {

  // =====================
  // 🛑 Prevent duplicate header
  // =====================
  if (document.querySelector("header")) {
    // still notify navigation (important if header already exists)
    document.dispatchEvent(new Event("headerReady"));
    return;
  }

  // =====================
  // 🧱 HEADER HTML
  // =====================
  const headerHTML = `
    <header style="
      width:100%;
      background:#e00000;
      display:flex;
      justify-content:center;
      align-items:center;
      padding:12px 0;
    ">
      <div style="
        display:flex;
        align-items:center;
        gap:12px;
      ">
        <img id="brandLogo" src="./logo.png" style="height:42px;">
        <span id="headerTitle" style="
          color:white;
          font-size:20px;
          font-weight:700;
        "></span>
      </div>
    </header>
  `;

  // =====================
  // 📍 INSERT HEADER (BEFORE MAIN CONTENT)
  // =====================
  const container = document.querySelector(".container");

  if (container) {
    container.insertAdjacentHTML("beforebegin", headerHTML);
  } else {
    document.body.insertAdjacentHTML("afterbegin", headerHTML);
  }

  // =====================
  // 🎨 APPLY BRANDING (logo + title)
  // =====================
  try {
  await applyBrand(pageName, forceRefresh);
} catch (error) {
  console.error("Branding failed:", error);

  const titleEl = document.getElementById("headerTitle");

  if (titleEl) {
    titleEl.innerText = `FoodStop POS - ${pageName}`;
  }
} finally {
  document.dispatchEvent(new Event("headerReady"));
}
}
