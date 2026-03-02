const API_BASE = "https://foodstop-api.infraforgelabs.workers.dev";

async function api(endpoint, method = "GET", body = null) {
  const token = localStorage.getItem("token");

  const options = {
    method,
    headers: {
      "Content-Type": "application/json"
    }
  };

  if (token) {
    options.headers["Authorization"] = `Bearer ${token}`;
  }

  if (body) {
    options.body = JSON.stringify(body);
  }

  const res = await fetch(API_BASE + endpoint, options);

  if (res.status === 401) {
    localStorage.removeItem("token");
    window.location.replace("/");
    return null;
  }

  return await res.json();
}
