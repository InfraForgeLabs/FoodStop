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

  // Only treat 401 as auth failure
  if (res.status === 401) {
    return { unauthorized: true };
  }

  try {
    return await res.json();
  } catch {
    return {};
  }
}
