async function login() {
  const username = document.getElementById("username").value;
  const password = document.getElementById("password").value;

  const res = await api("/api/login", "POST", { username, password });

  if (res.token) {
    localStorage.setItem("token", res.token);
    window.location.href = "admin-billing.html";
  } else {
    alert("Invalid login");
  }
}
