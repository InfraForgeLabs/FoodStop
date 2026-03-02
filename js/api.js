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
    options.headers["Authorization"] = "Bearer " + token;
  }

  if (body) {
    options.body = JSON.stringify(body);
  }

  const res = await fetch(API_BASE + endpoint, options);

  const data = await res.json();

  if (res.status === 401) {
    console.log("Unauthorized response from API");
    return null;  // DO NOT redirect
  }

  return data;
}
