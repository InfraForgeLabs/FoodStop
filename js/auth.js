async function login() {
  const username = document.getElementById("username").value;
  const password = document.getElementById("password").value;
  const email = document.getElementById("email").value;
  const location_name = document.getElementById("locationName").value;
  const latitude = document.getElementById("latitude").value;
  const longitude = document.getElementById("longitude").value;

  const res = await api("/api/login", "POST", {
    username,
    password,
    email,
    location_name,
    latitude,
    longitude
  });

  if (res?.token) {
    localStorage.setItem("token", res.token);
    window.location.href = "admin-billing.html";
  } else {
    alert(res?.error || "Login failed");
  }
}
