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
let isFirstLoad = true;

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

  /* 🔊 SOUND */
  const currentOrderIds = new Set();

  orders.forEach(order => {
    currentOrderIds.add(order.id);
    if (!seenOrders.has(order.id) && !isFirstLoad) {
      playKitchenBeep();
    }
  });

  seenOrders = currentOrderIds;
  isFirstLoad = false;

  /* GROUP */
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

  /* COUNT */
  let totalKOTs = 0;
  let pendingKOTs = 0;
  let readyKOTs = 0;

  orders.forEach(order => {

    const kotGroups = groupKOT(order.items);

    Object.values(kotGroups).forEach(items => {

      const allReady = items.every(i => i.status === "ready");
      const isPaid = items.every(i => i.status === "paid");

      totalKOTs++;

      if (isPaid) return;
      else if (allReady) readyKOTs++;
      else pendingKOTs++;

    });

  });

  document.getElementById("totalCount").innerText = totalKOTs;
  document.getElementById("pendingCount").innerText = pendingKOTs;
  document.getElementById("readyCount").innerText = readyKOTs;

  /* FILTER UI */
  document.querySelectorAll(".queue-box")
    .forEach(el => el.classList.remove("active-filter"));

  const activeId =
    currentFilter === "today"
      ? "filter-total"
      : `filter-${currentFilter}`;

  document.getElementById(activeId)?.classList.add("active-filter");

  /* RENDER */
  const div = document.getElementById("kotList");
  div.innerHTML = "";

  orders
    .sort((a, b) => a.id - b.id)
    .forEach(order => {

      const kotGroups = groupKOT(order.items);
      const kotNumbers = Object.keys(kotGroups).map(Number);
      if (!kotNumbers.length) return;

      const baseKot = Math.min(...kotNumbers);
      const isPublic = !!order.customer_mobile;

      const orderLabel = isPublic
        ? `<span style="background:#00bcd4;color:#000;font-size:10px;padding:2px 6px;border-radius:4px;margin-right:6px;">ONLINE</span>`
        : `<span style="background:#ff5252;color:#fff;font-size:10px;padding:2px 6px;border-radius:4px;margin-right:6px;">POS</span>`;

      // 🔥 NEW: MODE LABEL
      const modeLabel =
        order.order_mode === "TABLE"
          ? (order.table_no === "TAKEAWAY"
              ? "🛍️ Takeaway"
              : `🪑 Table: ${order.table_no || "N/A"}`)
          : "⚡ Quick Order";

      kotNumbers.sort((a, b) => a - b).forEach(kotNum => {

        const items = kotGroups[kotNum];

        const hasPending = items.some(i => i.status === "pending");
        const hasConfirmed = items.some(i => i.status === "confirmed");
        const allReady = items.every(i => i.status === "ready");
        const isPaid = items.every(i => i.status === "paid");

        const isAddon = kotNum !== baseKot;

        if (isPaid && currentFilter !== "today") return;
        if (!isPaid) {
          if (currentFilter === "ready" && !allReady) return;
          if (currentFilter === "pending" && allReady) return;
        }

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

        const addonLabel = isAddon
          ? `<span style="background:#ff9800;color:#000;font-size:10px;padding:2px 6px;border-radius:4px;margin-left:6px;">
              ADD-ON #${baseKot}
             </span>`
          : "";

        let actionButton = "";

        if (isPaid) {
          actionButton = `<span style="color:#aaa;">Completed</span>`;
        }

        else if (isPublic) {

          if (allReady) {
            actionButton = `<span style="color:#00ff88;">✓ Ready</span>`;
          }
          else if (hasPending) {
            actionButton = `
              <button class="btn-confirm"
                onclick="confirmKOT(${order.id}, ${kotNum})">
                ✔ Confirm
              </button>
            `;
          }
          else if (hasConfirmed) {
            actionButton = `
              <button class="btn-ready"
                onclick="markReady(${order.id}, ${kotNum})">
                ✓ Mark Ready
              </button>
            `;
          }

        } else {

          actionButton = allReady
            ? `<span style="color:#00ff88;">✓ Ready</span>`
            : `
              <button class="btn-ready"
                onclick="markReady(${order.id}, ${kotNum})">
                ✓ Mark Ready
              </button>
            `;
        }

        /* CARD */
        const card = document.createElement("div");
        card.classList.add("kot-card");

        if (isPaid) card.style.opacity = "0.5";
        if (isAddon) card.style.border = "1px solid #ff9800";

        card.innerHTML = `
          <h3>

            ${orderLabel}

            <!-- 🔥 TABLE / QUICK -->
            <div style="font-size:13px;font-weight:bold;margin-bottom:2px;">
              ${modeLabel}
            </div>

            <!-- 🔥 KOT -->
            <div>
              KOT #${kotNum}
              ${addonLabel}
              <small style="margin-left:6px;">${orderTime}</small>
            </div>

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
async function confirmKOT(orderId, kotNumber) {

  try {

    const res = await api("/api/orders/confirm-kot", "POST", {
      order_id: orderId,
      kot_number: Number(kotNumber)
    });

    if (!res || !res.success) {
      alert("Failed to confirm");
      return;
    }

    playKitchenBeep(); // 🔊 feedback
    loadKOT();

  } catch (err) {
    console.error(err);
    alert("Error confirming KOT");
  }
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

    // 🔊 sound feedback
    playKitchenBeep();

    // 🔄 refresh UI
    loadKOT();

  } catch (err) {
    console.error(err);
    alert("Error marking ready");
  }
}
