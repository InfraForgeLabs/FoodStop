import { applyBrand } from "/js/branding.js";

export async function renderHeader(pageName = "") {

  if (document.querySelector("header")) return;

  const headerHTML = `
    <header style="
      display:flex;
      align-items:center;
      justify-content:space-between;
      padding:10px 20px;
      background:#0f0f1a;
      border-bottom:1px solid #222;
    ">
      <div style="display:flex;align-items:center;gap:10px;">
        <img id="brandLogo" src="/logo.png" style="height:40px;">
        <span id="headerTitle" style="color:white;font-size:18px;font-weight:600;"></span>
      </div>
    </header>
  `;

  // Insert BEFORE container (not body)
  const container = document.querySelector(".container");

  if (container) {
    container.insertAdjacentHTML("beforebegin", headerHTML);
  } else {
    document.body.insertAdjacentHTML("afterbegin", headerHTML);
  }

  await applyBrand(pageName);
}
