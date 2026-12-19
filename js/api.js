const API_BASE = "https://foodstop-api.infraforgelabs.workers.dev";

async function api(endpoint, method = "GET", body = null) {

  const token = localStorage.getItem("token");

  const options = {
    method,
    headers: {}
  };

  if (body) {
    options.headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(body);
  }

  if (token) {
    options.headers["Authorization"] = "Bearer " + token;
  }

  try {
    const res = await fetch(API_BASE + endpoint, options);

    if (res.status === 401) {
      localStorage.removeItem("token");
      window.location.href = "/FoodStop/admin-login.html";
      return null;
    }

    if (res.status === 204) {
      return {};
    }

    const contentType = res.headers.get("content-type");

    if (contentType && contentType.includes("application/json")) {
      return await res.json();
    }

    return {};

  } catch (err) {
    console.error("API error:", err);
    return null;
  }
}
