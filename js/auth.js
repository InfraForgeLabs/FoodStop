async function login() {
  const username = document.getElementById("username").value;
  const email = document.getElementById("email").value;
  const password = document.getElementById("password").value;

  const res = await api("/api/login", "POST", {
    username,
    email,
    password
  });

  if (res.token) {
    localStorage.setItem("token", res.token);
    window.location.href = "admin-billing.html";
  } else {
    alert(res.error || "Login failed");
  }
}
