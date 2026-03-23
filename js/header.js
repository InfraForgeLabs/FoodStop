import { applyBrand } from "/js/branding.js";

export async function renderHeader(pageName = "") {

  // Prevent duplicate header
  if (document.querySelector("header")) return;

  const headerHTML = `
    <header style="
      display:flex;
      align-items:center;
      gap:10px;
      padding:10px 16px;
      border-bottom:1px solid #eee;
      background:#fff;
    ">
      <img id="brandLogo" src="/logo.png" style="height:40px;">
      <span id="headerTitle" style="font-size:18px;font-weight:600;"></span>
    </header>
  `;

  // Inject header at top
  document.querySelector(".container")
    .insertAdjacentHTML("beforebegin", headerHTML);

  // Apply branding (name + logo)
  await applyBrand(pageName);
}
