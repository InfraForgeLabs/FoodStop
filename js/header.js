import { applyBrand } from "/js/branding.js";

export async function renderHeader(pageName = "") {

  const headerHTML = `
    <header>
      <img src="/logo.png" id="brandLogo">
      <span id="headerTitle"></span>
    </header>
  `;

  // Inject at top of body
  document.body.insertAdjacentHTML("afterbegin", headerHTML);

  // Apply branding AFTER header exists
  await applyBrand(pageName);
}
