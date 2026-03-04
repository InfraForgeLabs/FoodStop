console.log("🔥 KOT JS FILE LOADED");

let audioCtx = null;
let eventSource = null;

function initAudio() {

  if (!audioCtx) {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  }

  if (audioCtx.state === "suspended") {
    audioCtx.resume();
  }

}

let currentFilter = "pending";
let seenOrders = new Set();

document.addEventListener("DOMContentLoaded", () => {
  console.log("✅ DOM READY");

  setLocationFromToken();
  updateTodayDate();
  
  loadKOT();
  startRealtime(); // start live updates
});

document.addEventListener("click", initAudio, { once: true });

/* ===== LOCATION FROM JWT ===== */

function setLocationFromToken() {

  const token = localStorage.getItem("token");
  if (!token) return;

  try {
    const payload = JSON.parse(
      atob(token.split(".")[1])
    );

    if (payload.location_name) {
      document.getElementById("kitchenTitle").innerText =
        `FoodStop Kitchen - ${payload.location_name}`;
    }

  } catch (err) {
    console.error("JWT decode error:", err);
  }
}

/* ===== DATE ===== */

function updateTodayDate() {
  const now = new Date();
  const formatted = now.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric"
  });

  document.getElementById("todayDate").innerText =
    `Today: ${formatted}`;
}

/* ===== FILTER ===== */

function setFilter(type) {
  currentFilter = type;

  document.querySelectorAll(".queue-box")
    .forEach(el => el.classList.remove("active-filter"));

  const id = type === "today"
    ? "filter-total"
    : `filter-${type}`;

  document.getElementById(id)
    .classList.add("active-filter");

}

/* ===== LOAD ORDERS ===== */
async function loadKOT() {

  const todayRes = await api("/api/orders/today");
  if (!todayRes || !todayRes.orders) return;

  const orders = todayRes.orders;

  document.getElementById("totalCount").innerText =
    orders.length;

  document.getElementById("pendingCount").innerText =
    orders.filter(o => o.status === "pending").length;

  document.getElementById("readyCount").innerText =
    orders.filter(o => o.status === "ready").length;

  let displayOrders = orders;

  if (currentFilter === "pending") {
    displayOrders = orders.filter(o => o.status === "pending");
  }

  if (currentFilter === "ready") {
    displayOrders = orders.filter(o => o.status === "ready");
  }

  const div = document.getElementById("kotList");
  div.innerHTML = "";

  displayOrders
    .sort((a,b) => a.kot_number - b.kot_number)
    .forEach(order => {

    const card = document.createElement("div");
    card.classList.add("kot-card");

    /* ===== NEW ORDER ALERT ===== */

if (!seenOrders.has(order.id)) {

  seenOrders.add(order.id);

  if(order.status === "pending"){
    card.classList.add("kot-new");

    playKitchenBeep();
    setTimeout(playKitchenBeep, 300);
    setTimeout(playKitchenBeep, 600);

    setTimeout(() => {
      card.classList.remove("kot-new");
    }, 8000);
  }

}
    /* ===== TIME FORMAT ===== */

    const orderTime = new Date(
      order.created_at.replace(" ", "T")
    ).toLocaleString("en-IN", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: true
    });

    /* ===== ITEMS HTML ===== */

    const itemsHtml = (order.items || []).map(item => `
      <div style="display:flex;justify-content:space-between;padding:4px 0;">
        <span>${item.item_name}</span>
        <strong>x${item.quantity}</strong>
      </div>
    `).join("");

    /* ===== ACTION BUTTON LOGIC ===== */

    let actionButton = "";

    // POS order → cook immediately
    if (order.status === "pending" && !order.customer_mobile) {

      actionButton = `
        <button class="btn-ready"
          onclick="markReady(${order.id})">
          ✓ Mark Ready
        </button>
      `;

    }

    // QR order → require confirmation
    else if (order.status === "pending" && order.customer_mobile) {

      actionButton = `
        <button class="btn-confirm"
          onclick="confirmOrder(${order.id})">
          👁 Confirm Customer
        </button>
      `;

    }

    // confirmed QR order → cook
    else if (order.status === "confirmed") {

      actionButton = `
        <button class="btn-ready"
          onclick="markReady(${order.id})">
          ✓ Mark Ready
        </button>
      `;

    }

    // ready
    else if (order.status === "ready") {

      actionButton = `<span style="color:#00ff88;">✓ Ready</span>`;

    }

    /* ===== CARD HTML ===== */

    card.innerHTML = `
      <h3>
        ${order.customer_mobile ? "Public" : "POS"}  
        KOT #${order.kot_number}
        <small>${orderTime}</small>
      </h3>

      ${itemsHtml}

      <div style="display:flex;justify-content:space-between;margin-top:10px;">
        <strong>₹${order.total_amount}</strong>

        ${actionButton}
      </div>
    `;

    div.appendChild(card);

  });
}

async function confirmOrder(orderId) {

  await api("/api/orders/confirm", "POST", {
    order_id: orderId
  });

}

function playKitchenBeep() {

  if (!audioCtx) return; // audio not unlocked yet

  const oscillator = audioCtx.createOscillator();
  const gainNode = audioCtx.createGain();

  oscillator.type = "sine";
  oscillator.frequency.setValueAtTime(880, audioCtx.currentTime);

  oscillator.connect(gainNode);
  gainNode.connect(audioCtx.destination);

  gainNode.gain.setValueAtTime(0.3, audioCtx.currentTime);

  oscillator.start();
  oscillator.stop(audioCtx.currentTime + 0.25);
}

/* ===== REALTIME STREAM ===== */

function startRealtime(){

  const token = localStorage.getItem("token");

  if(!token){
    console.log("No token found for realtime");
    return;
  }

  // close old connection if exists
  if(eventSource){
    eventSource.close();
  }

  eventSource = new EventSource(
    `/api/orders/stream?token=${token}`
  );

  eventSource.onopen = function(){
    console.log("✅ Realtime connected");
  };

  eventSource.onmessage = function(event){

    const data = JSON.parse(event.data);

    // ignore heartbeat
    if(data.type === "ping") return;

    if(data.type === "order_update"){
      loadKOT();
    }

  };

  eventSource.onerror = function(){

    console.log("⚠️ Realtime connection lost. Reconnecting...");

    eventSource.close();
    eventSource = null;

    setTimeout(startRealtime, 3000);
  };

}
/* ===== MARK READY ===== */

async function markReady(orderId) {
  await api("/api/orders/mark-ready", "POST",
    { order_id: orderId });
}
