import { applyBrand } from "/js/branding.js";

export async function renderHeader(pageName = "") {

  if (document.querySelector("header")) return;

  const headerHTML = `
    <header style="
      display:flex;
      align-items:center;
      gap:12px;
      padding:10px 20px;
      background:#b30000;   /* 🔥 RED BACKGROUND */
      color:white;
    ">
      <img id="brandLogo" src="/logo.png" style="
        height:40px;
        border-radius:6px;
        background:white;
        padding:2px;
      ">
      <span id="headerTitle" style="
        font-size:18px;
        font-weight:600;
      "></span>
    </header>
  `;

  const container = document.querySelector(".container");

  if (container) {
    container.insertAdjacentHTML("beforebegin", headerHTML);
  } else {
    document.body.insertAdjacentHTML("afterbegin", headerHTML);
  }

  await applyBrand(pageName);
}
