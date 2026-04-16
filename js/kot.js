console.log("🔥 KOT JS FILE LOADED");

let audioCtx = null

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

  updateTodayDate();
  
  loadKOT();
  setInterval(loadKOT, 4000);
});

document.addEventListener("click", initAudio, { once: true });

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

  loadKOT();

}

/* ===== LOAD ORDERS ===== */
async function loadKOT() {

  const todayRes = await api("/api/orders/today");
  if (!todayRes || !todayRes.orders) return;

  const orders = todayRes.orders;

  document.getElementById("totalCount").innerText =
    orders.length;

  document.getElementById("pendingCount").innerText =
    orders.filter(o =>
      o.status === "pending" || o.status === "confirmed"
    ).length;

  document.getElementById("readyCount").innerText =
    orders.filter(o => o.status === "ready").length;

  let displayOrders = orders;

  if (currentFilter === "pending") {
    displayOrders = orders.filter(o =>
      o.status === "pending" || o.status === "confirmed"
    );
  }

  if (currentFilter === "ready") {
    displayOrders = orders.filter(o => o.status === "ready");
  }

  const div = document.getElementById("kotList");

  const scrollPos = window.scrollY;
  div.innerHTML = "";
  window.scrollTo(0, scrollPos);

  displayOrders
    .sort((a,b) => a.id - b.id)
    .forEach(order => {

      /* ===== GROUP ITEMS BY KOT ===== */
      const kotGroups = {};

      (order.items || []).forEach(item => {
        if (!kotGroups[item.kot_number]) {
          kotGroups[item.kot_number] = [];
        }
        kotGroups[item.kot_number].push(item);
      });

      /* ===== GET ALL KOT NUMBERS ===== */
      const allKotNumbers = Object.keys(kotGroups).map(Number);

      if (allKotNumbers.length === 0) return;

      /* ===== ORIGINAL BILL KOT ===== */
      const baseKot = Math.min(...allKotNumbers);

      /* ===== CREATE CARD PER KOT ===== */
      Object.keys(kotGroups)
        .sort((a,b) => a - b)
        .forEach(kotNum => {

          const items = kotGroups[kotNum];

          const card = document.createElement("div");
          card.classList.add("kot-card");

          /* ===== UNIQUE ALERT PER KOT ===== */
          const uniqueKey = `${order.id}_${kotNum}`;

          if (!seenOrders.has(uniqueKey)) {

            seenOrders.add(uniqueKey);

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

          /* ===== TIME ===== */
          const orderTime = new Date(
            order.created_at.replace(" ", "T")
          ).toLocaleString("en-IN", {
            hour: "2-digit",
            minute: "2-digit",
            hour12: true
          });

          /* ===== ITEMS ===== */
          const itemsHtml = items.map(item => `
            <div class="kot-item">
              <span class="kot-name">${item.item_name}</span>
              <span class="kot-qty">x${item.quantity}</span>
            </div>
          `).join("");

          /* ===== ✅ ADD-ON LOGIC (FINAL FIX) ===== */
          const isAddon = Number(kotNum) !== baseKot;

          const label = isAddon
            ? `<span style="
                background:#ff9800;
                color:#000;
                font-size:10px;
                padding:2px 6px;
                border-radius:4px;
                margin-left:6px;
              ">
                ADD-ON KOT #${baseKot}
              </span>`
            : "";

          /* ===== ACTION BUTTON ===== */
          let actionButton = "";

          if (order.status === "pending" && !order.customer_mobile) {

            actionButton = `
              <button class="btn-ready"
                onclick="markReady(${order.id})">
                ✓ Mark Ready
              </button>
            `;

          }
          else if (order.status === "pending" && order.customer_mobile) {

            actionButton = `
              <button class="btn-confirm"
                onclick="confirmOrder(${order.id})">
                Confirm Customer
              </button>
            `;

          }
          else if (order.status === "confirmed") {

            actionButton = `
              <button class="btn-ready"
                onclick="markReady(${order.id})">
                ✓ Mark Ready
              </button>
            `;

          }
          else if (order.status === "ready") {

            actionButton = `<span style="color:#00ff88;">✓ Ready</span>`;

          }

          /* ===== CARD ===== */
          card.innerHTML = `
            <h3>
              ${order.customer_mobile ? "Public" : "POS"}  
              KOT #${kotNum}
              ${label}
              <small>${orderTime}</small>
            </h3>

            ${itemsHtml}

            <div style="margin-top:10px;">
              ${actionButton}
            </div>
          `;

          div.appendChild(card);

        });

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


/* ===== MARK READY ===== */

async function markReady(orderId) {
  await api("/api/orders/mark-ready", "POST",
    { order_id: orderId });
}
