console.log("🔥 KOT JS FILE LOADED");

let printedKOTs = new Set();

// restore from storage (persists across refresh)
const stored = localStorage.getItem("printedKOTs");
if (stored) {
  printedKOTs = new Set(JSON.parse(stored));
}

let readyPlayed = new Set();

// restore READY memory
const storedReady = localStorage.getItem("readyPlayed");
if (storedReady) {
  readyPlayed = new Set(JSON.parse(storedReady));
}

let seenKOTs = new Set();

// restore
const storedSeen = localStorage.getItem("seenKOTs");
if (storedSeen) {
  seenKOTs = new Set(JSON.parse(storedSeen));
}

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

let kotInterval = null;

document.addEventListener("DOMContentLoaded", () => {
  console.log("✅ DOM READY");

  updateTodayDate();

  // =====================
  // 🖨 AUTO PRINT TOGGLE INIT
  // =====================
  const toggle = document.getElementById("kdsAutoPrintToggle");

  if (toggle) {
    const saved = localStorage.getItem("autoPrint") === "true";
    toggle.checked = saved;

    toggle.addEventListener("change", () => {
      const isOn = toggle.checked;
      localStorage.setItem("autoPrint", isOn ? "true" : "false");

      // 🔥 instant feedback (optional but nice)
      showToast(isOn ? "🖨 Auto Print ON" : "🛑 Auto Print OFF");
    });
  }

  // =====================
  // LOAD KOT (SAFE INTERVAL)
  // =====================
  loadKOT();

  if (kotInterval) clearInterval(kotInterval);

  kotInterval = setInterval(loadKOT, 4000);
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

function showToast(msg) {
  const el = document.createElement("div");
  el.innerText = msg;

  el.style.position = "fixed";
  el.style.bottom = "20px";
  el.style.left = "50%";
  el.style.transform = "translateX(-50%)";
  el.style.background = "#000";
  el.style.color = "#fff";
  el.style.padding = "10px 16px";
  el.style.borderRadius = "8px";
  el.style.fontSize = "14px";
  el.style.zIndex = "9999";

  document.body.appendChild(el);

  setTimeout(() => el.remove(), 2000);
}

// =====================
// 🍽 LOAD KOT
// =====================
async function loadKOT() {

  const autoPrint = localStorage.getItem("autoPrint") === "true";

  const todayRes = await api("/api/orders/today");
  if (!todayRes || !todayRes.orders) return;

  const orders = todayRes.orders;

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

  // 🔒 TEMP SET (prevents duplicate triggers in SAME cycle)
  const cycleSeen = new Set();

  /* 🔊 SOUND + AUTO PRINT */
  orders.forEach(order => {

    const kotGroups = groupKOT(order.items);

    Object.entries(kotGroups).forEach(([kotNum, items]) => {

      const key = `${order.id}_${kotNum}`;
      const allReady = items.every(i => i.status === "ready");

      // 🚫 prevent duplicate in same poll cycle
      if (cycleSeen.has(key)) return;
      cycleSeen.add(key);

      // ✅ NEW KOT (strict once globally)
      if (!seenKOTs.has(key)) {

        if (!isFirstLoad) {
          playKitchenBeep();
        }

        seenKOTs.add(key);

        // if already ready → skip ready beep later
        if (allReady) {
          readyPlayed.add(key);
        }
      }

      // ✅ READY (strict once)
      else if (allReady && !readyPlayed.has(key)) {

        if (!isFirstLoad) {
          playKitchenBeep();
        }

        readyPlayed.add(key);
      }

      // 🖨 PRINT (unchanged)
      if (autoPrint && !printedKOTs.has(key)) {
        const printed = printKOT(Number(kotNum), items);
        if (printed) {
          printedKOTs.add(key);
        }
      }

    });

  });

  // 💾 persist ALL states
  localStorage.setItem("printedKOTs", JSON.stringify([...printedKOTs]));
  localStorage.setItem("seenKOTs", JSON.stringify([...seenKOTs]));
  localStorage.setItem("readyPlayed", JSON.stringify([...readyPlayed]));

  isFirstLoad = false;

  /* ===== COUNT ===== */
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

  /* ===== RENDER ===== */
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
        ? `<span style="background:#00bcd4;color:#000;font-size:10px;padding:2px 6px;border-radius:4px;margin-right:6px;">Online</span>`
        : `<span style="background:#ff5252;color:#fff;font-size:10px;padding:2px 6px;border-radius:4px;margin-right:6px;">POS</span>`;

      const modeLabel =
        order.table_no
          ? order.table_no === "TAKEAWAY"
            ? "🥡 Takeaway"
            : order.table_no === "DELIVERY"
              ? "🚚 Delivery"
              : `🪑 Table: ${order.table_no}`
           : (!order.customer_mobile
               ? ""
               : "");
      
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

        if (autoPrint && !isPaid) {
          actionButton += `
            <button style="margin-left:8px;background:#2196f3;color:#fff;border:none;padding:6px 10px;border-radius:6px;cursor:pointer;"
            onclick='reprintKOT(${kotNum}, ${JSON.stringify(items)}, ${order.id})'>
              🖨 Print
            </button>
          `;
        }

        const card = document.createElement("div");
        card.classList.add("kot-card");

        if (isPaid) card.style.opacity = "0.5";
        if (isAddon) card.style.border = "1px solid #ff9800";

        const isCentered = !modeLabel;

        card.innerHTML = `
          <h3 style="
            display:flex;
            flex-direction:column;
            align-items:${isCentered ? 'center' : 'flex-start'};
           ">
    
          ${orderLabel}

          ${
            modeLabel
              ? `<div style="font-size:13px;font-weight:bold;margin-bottom:2px;">
                  ${modeLabel}
                 </div>`
              : ""
          }

         <div style="display:flex; align-items:center; justify-content:${isCentered ? 'center' : 'flex-start'}; width:100%;">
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

function reprintKOT(kotNumber, items, orderId) {

  if (localStorage.getItem("autoPrint") !== "true") return;

  printKOT(kotNumber, items);

  // also mark as printed (avoid future auto)
  const key = `${orderId}_${kotNumber}`;
  printedKOTs.add(key);

  localStorage.setItem(
    "printedKOTs",
    JSON.stringify([...printedKOTs])
  );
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

// =====================
// 🖨 PRINT KOT (KITCHEN VERSION)
// =====================
function printKOT(kotNumber, items = []) {

  const brand = localStorage.getItem("brand_name") || "FoodStop";
  const now = new Date().toLocaleString();

  function line(name, qty) {
    const totalWidth = 32;
    const left = name;
    const right = "x" + qty;

    if (left.length + right.length >= totalWidth) {
      return left + " " + right;
    }

    return left + " ".repeat(totalWidth - left.length - right.length) + right;
  }

  const itemsText = items.map(item =>
    line(item.item_name, item.quantity)
  ).join("\n");

  const printWindow = window.open("", "", "width=300,height=500");

  // 🔥 CRITICAL FIX
  if (!printWindow) {
    console.warn("🚫 Popup blocked - printing skipped");
    showToast("⚠ Click anywhere to enable printing");
    return false;
  }

  printWindow.document.write(`
    <html>
      <body style="font-family: monospace; white-space: pre;">
${brand}
KOT #${kotNumber}
${now}

----------------------------
${itemsText}
----------------------------
      </body>
    </html>
  `);

  printWindow.document.close();
  printWindow.focus();
  printWindow.print();
  printWindow.close();

  return true;
}
