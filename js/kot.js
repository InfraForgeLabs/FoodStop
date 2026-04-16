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

let currentFilter = "today";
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

async function loadKOT() {

  const todayRes = await api("/api/orders/today");
  if (!todayRes || !todayRes.orders) return;

  const orders = todayRes.orders;

  /* =====================
     HELPER: GROUP KOTs
  ===================== */
  function groupKOT(items = []) {
    const groups = {};

    items.forEach(item => {
      if (!groups[item.kot_number]) {
        groups[item.kot_number] = [];
      }
      groups[item.kot_number].push(item);
    });

    return groups;
  }

  /* =====================
     COUNT KOTs
  ===================== */
  let totalKOTs = 0;
  let pendingKOTs = 0;
  let readyKOTs = 0;

  orders.forEach(order => {

    const kotGroups = groupKOT(order.items);

    Object.values(kotGroups).forEach(items => {

      totalKOTs++;

      const allReady = items.every(i => i.status === "ready");

      if (allReady) readyKOTs++;
      else pendingKOTs++;

    });

  });

  // Update UI counters
  document.getElementById("totalCount").innerText = totalKOTs;
  document.getElementById("pendingCount").innerText = pendingKOTs;
  document.getElementById("readyCount").innerText = readyKOTs;

  /* =====================
     AUTO FILTER SWITCH (🔥 FIX)
  ===================== */
  if (pendingKOTs === 0 && readyKOTs > 0) {
    currentFilter = "ready";
  } else if (pendingKOTs > 0) {
    currentFilter = "pending";
  } else {
    currentFilter = "today";
  }

  /* =====================
     UPDATE ACTIVE FILTER UI
  ===================== */
  document.querySelectorAll(".queue-box")
    .forEach(el => el.classList.remove("active-filter"));

  const activeId =
    currentFilter === "today"
      ? "filter-total"
      : `filter-${currentFilter}`;

  const activeEl = document.getElementById(activeId);
  if (activeEl) activeEl.classList.add("active-filter");

  /* =====================
     FILTER ORDERS (🔥 NEW)
  ===================== */
  const filteredOrders = orders.filter(order => {

    if (currentFilter === "today") return true;

    const items = order.items || [];

    if (currentFilter === "ready") {
      return items.length > 0 && items.every(i => i.status === "ready");
    }

    if (currentFilter === "pending") {
      return items.some(i => i.status !== "ready");
    }

    return true;
  });

  /* =====================
     RENDER KOT CARDS
  ===================== */
  const div = document.getElementById("kotList");
  div.innerHTML = "";

  filteredOrders
    .sort((a, b) => a.id - b.id)
    .forEach(order => {

      const kotGroups = groupKOT(order.items);

      const allKotNumbers = Object.keys(kotGroups).map(Number);
      if (allKotNumbers.length === 0) return;

      const baseKot = Math.min(...allKotNumbers);

      Object.keys(kotGroups)
        .sort((a, b) => a - b)
        .forEach(kotNum => {

          const items = kotGroups[kotNum];

          const card = document.createElement("div");
          card.classList.add("kot-card");

          const orderTime = new Date(
            order.created_at.replace(" ", "T")
          ).toLocaleString("en-IN", {
            hour: "2-digit",
            minute: "2-digit",
            hour12: true
          });

          const itemsHtml = items.map(item => `
            <div class="kot-item">
              <span class="kot-name">${item.item_name}</span>
              <span class="kot-qty">x${item.quantity}</span>
            </div>
          `).join("");

          /* ===== ADD-ON LABEL ===== */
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

          /* ===== STATUS ===== */
          const allReady = items.every(i => i.status === "ready");

          const actionButton = allReady
            ? `<span style="color:#00ff88;">✓ Ready</span>`
            : `
              <button class="btn-ready"
                onclick="markReady(${order.id}, ${kotNum})">
                ✓ Mark Ready
              </button>
            `;

          card.innerHTML = `
            <h3>
              POS KOT #${kotNum}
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

async function markReady(orderId, kotNumber) {

  try {

    const res = await api("/api/orders/mark-kot-ready", "POST", {
      order_id: orderId,
      kot_number: Number(kotNumber)
    });

    if (!res || !res.success) {
      alert("Failed to mark ready");
      return;
    }

    loadKOT();

  } catch (err) {
    console.error(err);
    alert("Error marking ready");
  }
}
