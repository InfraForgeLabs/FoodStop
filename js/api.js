const API_BASE = "https://foodstop-api.infraforgelabs.workers.dev";

async function api(path, method = "GET", body = null) {
  const token = localStorage.getItem("token");

  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      "Authorization": token ? `Bearer ${token}` : ""
    },
    body: body ? JSON.stringify(body) : null
  });

  return res.json();
}
