const API_BASE = "https://foodstop-api.infraforgelabs.workers.dev";

async function api(endpoint, method = "GET", body = null) {

  const token = localStorage.getItem("token");

  const options = {
    method,
    headers: {}
  };

  // Only attach Content-Type if sending body
  if (body) {
    options.headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(body);
  }

  // Attach JWT if exists
  if (token) {
    options.headers["Authorization"] = "Bearer " + token;
  }

  try {
    const res = await fetch(API_BASE + endpoint, options);

    // Handle unauthorized BEFORE parsing body
    if (res.status === 401) {
      console.log("Unauthorized response from API");
      return null;
    }

    // If no content (204 etc)
    if (res.status === 204) {
      return {};
    }

    // Safely parse JSON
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
