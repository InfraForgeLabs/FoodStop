import { renderHeader } from "/js/header.js";

document.addEventListener("DOMContentLoaded", async () => {

  const token = localStorage.getItem("token");

  if (!token) {
    window.location.href = "/admin-login.html";
    return;
  }

  const payload = decodeJWT(token);

  if (!payload) {
    localStorage.removeItem("token");
    window.location.href = "/admin-login.html";
    return;
  }

  // 🔥 HEADER + BRANDING (ONE LINE)
  await renderHeader("Settings");

  document.getElementById("btnSaveLocation")?.addEventListener("click", updateLocation);
  document.getElementById("btnChangePassword")?.addEventListener("click", changePassword);
  document.getElementById("btnDeleteAccount")?.addEventListener("click", deleteAccount);

  document.getElementById("btnUpdateLogo")
    ?.addEventListener("click", updateLogo);

  document.getElementById("mapURL")?.addEventListener("input", function () {
    const coords = parseGoogleMapsURL(this.value);
    const preview = document.getElementById("coordsPreview");

    preview.innerText = coords
      ? `Detected coordinates: ${coords.lat}, ${coords.lng}`
      : "";
  });

  await loadLocation();
});
