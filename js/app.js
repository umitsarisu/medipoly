import { db, ref, set, get, update, push, onValue, off, runTransaction, onDisconnect, query, limitToLast, ensureAuth, getMyId, nowMs } from "./firebase.js";
import { BOT_PROFILES, PAWNS, GROUP_COLORS, GROUP_LABELS, GROUP_ORDER, MAX_HOUSES, MAX_HOTELS, TURN_DURATION_MS, SINGLE_SAVE_KEY, TILES, CHANCE_CARDS, COMMUNITY_CARDS } from "./data.js";
import { isSoundEnabled, toggleSound, playSfx } from "./sound.js";

// PWA Service Worker & Kurulum Desteği
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}
let deferredInstallPrompt = null;
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  document.getElementById("installAppBtn")?.classList.remove("hidden");
});
document.getElementById("installAppBtn").onclick = async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  document.getElementById("installAppBtn").classList.add("hidden");
};

const esc = (s) => String(s ?? "")
  .replace(/&/g, "&")
  .replace(/</g, "<")
  .replace(/>/g, ">")
  .replace(/"/g, "\u0026quot;")
  .replace(/'/g, "'");

const fmt = (n) => Number(n || 0).toLocaleString("tr-TR");

function fmtBal(prev, delta, next) {
  const sign = delta >= 0 ? "+" : "-";
  return `(${fmt(prev)} ${sign} ${fmt(Math.abs(delta))} = ${fmt(next)})`;
}

// Zar Noktası (Pip) Render Fonksiyonu
const DIE_PIP_POSITIONS = {
  1: [4],
  2: [0, 8],
  3: [0, 4, 8],
  4: [0, 2, 6, 8],
  5: [0, 2, 4, 6, 8],
  6: [0, 2, 3, 5, 6, 8]
};

function renderDieFace(el, val) {
  if (!el) return;
  const v = Math.min(6, Math.max(1, Number(val) || 1));
  if (el.dataset.val === String(v)) return;
  el.dataset.val = String(v);
  const active = DIE_PIP_POSITIONS[v];
  let html = "";
  for (let i = 0; i < 9; i++) {
    if (active.includes(i)) {
      const isRed = (v === 1 && i === 4) || (v === 4);
      html += `<span class="pip ${isRed ? "pip-red" : ""}"></span>`;
    } else {
      html += `<span></span>`;
    }
  }
  el.innerHTML = html;
}

let actionBusy = false;
const guarded = (fn) => async (...args) => {
  if (actionBusy) return;
  actionBusy = true;
  try { await fn(...args); } finally { actionBusy = false; }
};

// Ses Butonu
const soundBtn = document.getElementById("soundToggleBtn");
soundBtn.textContent = isSoundEnabled() ? "🔊" : "🔇";
soundBtn.onclick = () => {
  const active = toggleSound();
  soundBtn.textContent = active ? "🔊" : "🔇";
};

// Mobil Bağlantı Takibi
onValue(ref(db, ".info/connected"), async (snap) => {
  const dot = document.getElementById("connDot");
  const txt = document.getElementById("connText");
  const myId = getMyId();
  if (snap.val() === true) {
    dot.className = "w-2.5 h-2.5 rounded-full bg-emerald-400";
    txt.textContent = "Bağlı";
    txt.className = "text-emerald-400 hidden sm:inline";
    if (gameMode === "multi" && currentRoom && roomState) {
      if (roomState.players?.[myId]) {
        const r = ref(db, `rooms/${currentRoom}/players/${myId}/online`);
        await onDisconnect(r).set(false).catch(() => {});
        await set(r, true).catch(() => {});
      } else if (roomState.spectators?.[myId]) {
        const sr = ref(db, `rooms/${currentRoom}/spectators/${myId}/online`);
        await onDisconnect(sr).set(false).catch(() => {});
        await set(sr, true).catch(() => {});
      }
    }
  } else {
    dot.className = "w-2.5 h-2.5 rounded-full bg-amber-400 animate-pulse";
    txt.textContent = "Bağlanıyor...";
    txt.className = "text-amber-400 hidden sm:inline";
  }
});

function getBotProfile() {
  const diff = roomState?.settings?.botDifficulty || "normal";
  return BOT_PROFILES[diff] || BOT_PROFILES.normal;
}

function createShuffledDeck(size) {
  const arr = Array.from({ length: size }, (_, i) => i);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function getPlayerVisual(player) {
  const pawnObj = PAWNS[player?.pawn ?? 0] || PAWNS[0];
  const colorObj = PAWNS[player?.colorIdx !== undefined ? player.colorIdx : (player?.pawn ?? 0)] || pawnObj;
  return { icon: pawnObj.icon, color: colorObj.color };
}

let selectedPawn = 0;
let selectedColorIdx = 0;
let gameMode = null;
let isSpectator = false;
let currentRoom = null;
let roomListener = null;
let chatListener = null;
let roomState = null;
let isSinglePaused = false;
let singlePausedAt = 0;
let renderedPositions = {};
let isTokenAnimating = false;
let landingSettledLock = false;
let botScheduledForKey = null;
let botTimer = null;
let auctionInterval = null;
let lastBotAuctionRoundKey = null;
let turnTimerInterval = null;
let matchTimerInterval = null;
let lastShownCardId = null;
let lastTransferId = null;
let lastReactionId = null;
let gameOverRecorded = false;
let expandedGroups = {};

function applyUpdatesToLocalObj(target, updates) {
  for (const [path, val] of Object.entries(updates)) {
    const parts = path.split("/");
    let curr = target;
    for (let i = 0; i < parts.length - 1; i++) {
      if (!curr[parts[i]] || typeof curr[parts[i]] !== "object") curr[parts[i]] = {};
      curr = curr[parts[i]];
    }
    const lastKey = parts[parts.length - 1];
    if (val === null) delete curr[lastKey];
    else curr[lastKey] = val;
  }
}

function saveSingleGameToStorage() {
  if (gameMode !== "single" || !roomState || roomState.status !== "playing") return;
  const remMatchMs = roomState.matchEndsAt ? Math.max(0, roomState.matchEndsAt - Date.now()) : 0;
  localStorage.setItem(SINGLE_SAVE_KEY, JSON.stringify({ state: roomState, remMatchMs, savedAt: Date.now() }));
}

function checkSavedSingleGameBanner() {
  const box = document.getElementById("resumeSavedSingleBox");
  const raw = localStorage.getItem(SINGLE_SAVE_KEY);
  if (!raw) { box.classList.add("hidden"); return; }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed?.state || parsed.state.phase === "ended") {
      localStorage.removeItem(SINGLE_SAVE_KEY);
      box.classList.add("hidden");
      return;
    }
    const pCount = Object.keys(parsed.state.players || {}).length;
    const dt = new Date(parsed.savedAt).toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" });
    document.getElementById("savedSingleSummary").textContent = `${pCount} Oyuncu • Kayıt saati: ${dt}`;
    box.classList.remove("hidden");
  } catch (_) {
    box.classList.add("hidden");
  }
}

async function patchRoomState(updates) {
  if (!roomState) return;
  if (gameMode === "single") {
    applyUpdatesToLocalObj(roomState, updates);
    saveSingleGameToStorage();
    renderState();
  } else if (currentRoom) {
    await update(ref(db, `rooms/${currentRoom}`), updates);
    if (updates.status || updates.players || updates.spectators || updates.settings) {
      syncLobbyIndex();
    }
  }
}

async function syncLobbyIndex() {
  if (gameMode !== "multi" || !currentRoom || !roomState) return;
  if (roomState.phase === "ended") {
    await set(ref(db, `lobby/${currentRoom}`), null).catch(() => {});
    return;
  }
  const pList = Object.values(roomState.players || {});
  const humanOnline = pList.some(p => !p.isBot && p.online !== false);
  if (!humanOnline || pList.length === 0) {
    await set(ref(db, `lobby/${currentRoom}`), null).catch(() => {});
    return;
  }
  const host = pList.find(p => p.id === roomState.hostId) || pList[0];
  const specCount = Object.values(roomState.spectators || {}).filter(s => s?.online !== false).length;
  await set(ref(db, `lobby/${currentRoom}`), {
    hostName: host ? host.name : "Masa",
    status: roomState.status,
    count: pList.length,
    spectatorCount: specCount,
    botDifficulty: roomState.settings?.botDifficulty || "normal",
    durationMin: roomState.settings?.durationMin || 0,
    parkingPool: !!roomState.settings?.parkingPool,
    updatedAt: Date.now()
  }).catch(() => {});
}

// Duraklatma
function pauseSinglePlayerGame() {
  if (gameMode !== "single" || !roomState || roomState.status !== "playing" || roomState.phase === "ended" || isSinglePaused) return;
  isSinglePaused = true;
  singlePausedAt = Date.now();
  clearTimeout(botTimer);
  clearInterval(turnTimerInterval);
  clearInterval(matchTimerInterval);
  saveSingleGameToStorage();
  document.getElementById("pauseModal").classList.remove("hidden");
}

function resumeSinglePlayerGame() {
  if (gameMode !== "single" || !roomState) return;
  if (isSinglePaused) {
    const pausedDur = Date.now() - singlePausedAt;
    if (roomState.matchEndsAt) roomState.matchEndsAt += pausedDur;
    if (roomState.turnEndsAt) roomState.turnEndsAt += pausedDur;
    isSinglePaused = false;
  }
  document.getElementById("pauseModal").classList.add("hidden");
  renderState();
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden && gameMode === "single" && roomState?.status === "playing" && roomState?.phase !== "ended") {
    pauseSinglePlayerGame();
  }
});

window.addEventListener("pagehide", () => {
  if (gameMode === "single" && roomState?.status === "playing" && roomState?.phase !== "ended") {
    saveSingleGameToStorage();
  }
});

document.getElementById("pauseSingleBtn").onclick = () => pauseSinglePlayerGame();
document.getElementById("resumeFromPauseModalBtn").onclick = () => resumeSinglePlayerGame();
document.getElementById("saveAndExitSingleBtn").onclick = () => {
  saveSingleGameToStorage();
  document.getElementById("pauseModal").classList.add("hidden");
  returnToLobby(true);
};

document.getElementById("resumeSavedSingleBtn").onclick = () => {
  const raw = localStorage.getItem(SINGLE_SAVE_KEY);
  if (!raw) return;
  try {
    const parsed = JSON.parse(raw);
    gameMode = "single";
    isSpectator = false;
    currentRoom = "LOCAL";
    roomState = parsed.state;
    if (parsed.remMatchMs > 0) roomState.matchEndsAt = Date.now() + parsed.remMatchMs;
    roomState.turnEndsAt = Date.now() + TURN_DURATION_MS;
    isSinglePaused = false;
    renderedPositions = {};
    document.getElementById("tokensLayer").innerHTML = "";
    history.pushState({ screen: "game" }, "");
    renderState();
  } catch (_) {
    alert("Kayıtlı oyun yüklenemedi.");
  }
};

document.getElementById("discardSavedSingleBtn").onclick = () => {
  localStorage.removeItem(SINGLE_SAVE_KEY);
  checkSavedSingleGameBanner();
};

// Telefon Geri Tuşu
history.replaceState({ screen: "lobby" }, "");
window.addEventListener("popstate", () => {
  const modals = ["cardModal", "recordsModal", "auctionModal", "incomingTradeModal", "tileModal", "tradeModal", "logModal", "playerInspectModal", "heatmapModal"];
  const openModal = modals.find(id => !document.getElementById(id).classList.contains("hidden"));
  if (openModal) {
    closeModal(openModal);
    history.pushState({ screen: currentRoom ? "room" : "lobby" }, "");
    return;
  }

  if (currentRoom) {
    if (gameMode === "single" && roomState?.status === "playing" && roomState?.phase !== "ended") {
      pauseSinglePlayerGame();
      history.pushState({ screen: "game" }, "");
      return;
    }
    const ok = confirm(isSpectator ? "İzleyici modundan çıkıp ana menüye dönmek istiyor musunuz?" : "Oyundan çıkıp ana giriş ekranına dönmek istiyor musunuz?");
    if (ok) returnToLobby();
    else history.pushState({ screen: "room" }, "");
  }
});

window.returnToLobby = async (keepSingleSave = false) => {
  const myId = getMyId();
  if (gameMode === "multi" && currentRoom) {
    if (isSpectator) {
      const sr = ref(db, `rooms/${currentRoom}/spectators/${myId}`);
      try { onDisconnect(ref(db, `rooms/${currentRoom}/spectators/${myId}/online`)).cancel(); } catch (_) {}
      await set(sr, null).catch(() => {});
      await syncLobbyIndex();
    } else {
      const r = ref(db, `rooms/${currentRoom}/players/${myId}/online`);
      try { onDisconnect(r).cancel(); } catch (_) {}
      if (roomState?.status === "waiting") {
        await set(ref(db, `rooms/${currentRoom}/players/${myId}`), null).catch(() => {});
        await syncLobbyIndex();
      } else {
        await set(r, false).catch(() => {});
      }
    }
  } else if (gameMode === "single" && !keepSingleSave) {
    localStorage.removeItem(SINGLE_SAVE_KEY);
  }

  if (roomListener) off(roomListener);
  if (chatListener) off(chatListener);
  gameMode = null;
  isSpectator = false;
  currentRoom = null;
  roomState = null;
  isSinglePaused = false;
  renderedPositions = {};
  isTokenAnimating = false;
  landingSettledLock = false;
  document.getElementById("tokensLayer").innerHTML = "";
  clearTimeout(botTimer);
  clearInterval(turnTimerInterval);
  clearInterval(matchTimerInterval);
  clearInterval(auctionInterval);

  document.getElementById("headerRoomBadge").classList.add("hidden");
  document.getElementById("spectatorHeaderBadge").classList.add("hidden");
  document.getElementById("matchTimerBadge").classList.add("hidden");
  document.getElementById("pauseSingleBtn").classList.add("hidden");
  document.getElementById("openHeatmapBtn").classList.add("hidden");
  document.getElementById("waitingScreen").classList.add("hidden");
  document.getElementById("gameScreen").classList.add("hidden");
  document.getElementById("gameOverModal").classList.add("hidden");
  document.getElementById("pauseModal").classList.add("hidden");
  document.getElementById("lobbyScreen").classList.remove("hidden");
  checkSavedSingleGameBanner();
  window.history.replaceState({ screen: "lobby" }, "", window.location.pathname);
};

// Davet Kodu & Lobi Listesi
const urlParams = new URLSearchParams(window.location.search);
const inviteCode = urlParams.get("oda");
if (inviteCode) document.getElementById("joinCodeInput").value = inviteCode.trim();

onValue(ref(db, "lobby"), (snap) => {
  const listEl = document.getElementById("openRoomsList");
  if (!listEl) return;
  const raw = snap.val();
  if (!raw || typeof raw !== "object") {
    listEl.innerHTML = `<div class="text-center py-2 text-slate-400 text-xs">Şu an aktif masa yok. Çok Oyunculu seçerek ilk odayı kur!</div>`;
    return;
  }

  const activeRooms = Object.entries(raw)
    .filter(([_, r]) => r && r.count > 0 && (Date.now() - (r.updatedAt || 0) < 3600000))
    .sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0));

  if (activeRooms.length === 0) {
    listEl.innerHTML = `<div class="text-center py-2 text-slate-400 text-xs">Şu an aktif masa yok. Yeni bir masa kurabilirsin!</div>`;
    return;
  }

  const diffNames = { easy: "Kolay Bot", normal: "Normal Bot", hard: "Zor Bot" };

  listEl.innerHTML = activeRooms.map(([code, r]) => {
    const isPlaying = r.status === "playing";
    const isFullWaiting = !isPlaying && r.count >= 6;
    const btnLabel = (isPlaying || isFullWaiting) ? "👁️ İzle" : "Katıl";
    const btnClass = (isPlaying || isFullWaiting)
      ? "bg-purple-600 hover:bg-purple-500 text-white"
      : "bg-sky-600 hover:bg-sky-500 text-white";
    const statusBadge = isPlaying
      ? `<span class="text-[10px] font-black bg-amber-900/80 text-amber-300 border border-amber-600 px-1.5 py-0.5 rounded">OYNANIYOR</span>`
      : `<span class="text-[10px] font-black bg-emerald-900/80 text-emerald-300 border border-emerald-600 px-1.5 py-0.5 rounded">BEKLİYOR</span>`;

    return `
      <div class="flex items-center justify-between bg-slate-900 px-3 py-2.5 rounded-xl border border-slate-700">
        <div>
          <div class="flex items-center gap-1.5 flex-wrap">
            <span class="font-black text-emerald-400 tracking-wider text-sm">${esc(code)}</span>
            ${statusBadge}
            <span class="text-xs font-bold text-slate-200">• ${esc(r.hostName)}</span>
          </div>
          <div class="text-[11px] text-slate-400 mt-0.5">
            ${r.count}/6 Oyuncu ${r.spectatorCount ? `• ${r.spectatorCount} İzleyici` : ""} • ${diffNames[r.botDifficulty] || "Normal Bot"} • ${r.durationMin > 0 ? r.durationMin + " Dk" : "Sınırsız"}
          </div>
        </div>
        <button data-code="${esc(code)}" class="quick-join-btn ${btnClass} active:scale-95 font-black px-3.5 py-2 rounded-lg text-xs shrink-0">
          ${btnLabel}
        </button>
      </div>
    `;
  }).join("");

  listEl.querySelectorAll(".quick-join-btn").forEach(btn => {
    btn.onclick = () => {
      document.getElementById("joinCodeInput").value = btn.dataset.code;
      document.getElementById("joinRoomBtn").click();
    };
  });
});

const JAIL_BARS_SVG = `
  <svg viewBox="0 0 36 36" class="w-6 h-6 sm:w-7 sm:h-7 mx-auto text-slate-800" fill="none" stroke="currentColor" stroke-width="3">
    <rect x="3" y="3" width="30" height="30" rx="3" stroke="#1e293b" fill="#cbd5e1"/>
    <line x1="10" y1="3" x2="10" y2="33" />
    <line x1="18" y1="3" x2="18" y2="33" />
    <line x1="26" y1="3" x2="26" y2="33" />
    <line x1="3" y1="18" x2="33" y2="18" stroke-width="2" />
  </svg>
`;

// Lobi Piyon & Bağımsız Renk Seçici Kurulumu
function setupLobbyPawnAndColorPicker() {
  const pawnSelector = document.getElementById("pawnSelector");
  if (!pawnSelector) return;

  const wrapper = document.createElement("div");
  wrapper.className = "space-y-2.5";

  const iconLabel = document.createElement("div");
  iconLabel.className = "text-xs font-extrabold text-slate-300";
  iconLabel.textContent = "Piyon Seç:";

  const iconRow = document.createElement("div");
  iconRow.className = "grid grid-cols-6 gap-2";

  const colorLabel = document.createElement("div");
  colorLabel.className = "text-xs font-extrabold text-slate-300";
  colorLabel.textContent = "Piyon Rengi Seç:";

  const colorRow = document.createElement("div");
  colorRow.className = "grid grid-cols-6 gap-2";

  PAWNS.forEach((p, idx) => {
    const pBtn = document.createElement("button");
    pBtn.type = "button";
    pBtn.className = "p-2 rounded-xl border-2 flex items-center justify-center transition bg-slate-900 " + (idx === selectedPawn ? "border-emerald-400 scale-105" : "border-slate-700");
    pBtn.innerHTML = `<span class="text-2xl">${p.icon}</span>`;
    pBtn.onclick = () => {
      selectedPawn = idx;
      [...iconRow.children].forEach((c, i) => {
        c.className = "p-2 rounded-xl border-2 flex items-center justify-center transition bg-slate-900 " + (i === idx ? "border-emerald-400 scale-105" : "border-slate-700");
      });
    };
    iconRow.appendChild(pBtn);

    const cBtn = document.createElement("button");
    cBtn.type = "button";
    cBtn.className = "h-9 rounded-xl border-2 flex items-center justify-center transition " + (idx === selectedColorIdx ? "border-white scale-105 ring-2 ring-emerald-400" : "border-slate-700");
    cBtn.style.background = p.color;
    cBtn.onclick = () => {
      selectedColorIdx = idx;
      [...colorRow.children].forEach((c, i) => {
        c.className = "h-9 rounded-xl border-2 flex items-center justify-center transition " + (i === idx ? "border-white scale-105 ring-2 ring-emerald-400" : "border-slate-700");
      });
    };
    colorRow.appendChild(cBtn);
  });

  pawnSelector.className = "block";
  pawnSelector.innerHTML = "";
  wrapper.appendChild(iconLabel);
  wrapper.appendChild(iconRow);
  wrapper.appendChild(colorLabel);
  wrapper.appendChild(colorRow);
  pawnSelector.appendChild(wrapper);
}
setupLobbyPawnAndColorPicker();

function buildBoard() {
  const grid = document.getElementById("boardGrid");
  TILES.forEach((tile) => {
    const div = document.createElement("div");
    div.id = "cell-" + tile.id;
    const pos = getGridCoords(tile.id);
    div.style.gridRow = pos.row;
    div.style.gridColumn = pos.col;

    const isCorner = [0, 10, 20, 30].includes(tile.id);
    const isLeft = tile.id > 10 && tile.id < 20;
    const isRight = tile.id > 30 && tile.id < 40;
    const isTop = tile.id > 20 && tile.id < 30;
    const isBottom = tile.id > 0 && tile.id < 10;

    div.className = "cell " + (isCorner ? "corner-cell" : "") + ((isLeft || isRight) ? " cell-horizontal" : "");
    div.onclick = () => showTileDetails(tile);

    if (isCorner) {
      if (tile.id === 0) {
        div.innerHTML = `<div class="text-base sm:text-lg">🏁</div><div class="corner-title">BAŞLANGIÇ</div><div class="text-[9px] sm:text-[11px] font-black text-emerald-800">+20 Bin</div>`;
      } else if (tile.id === 10) {
        div.innerHTML = `${JAIL_BARS_SVG}<div class="corner-title mt-0.5">KODES</div>`;
      } else if (tile.id === 20) {
        div.innerHTML = `<div class="text-lg sm:text-xl">🅿️</div><div class="corner-title">OTOPARK</div>`;
      } else if (tile.id === 30) {
        div.innerHTML = `<div class="text-lg sm:text-xl">🚓</div><div class="corner-title">KODESE<br>GİR</div>`;
      }
    } else {
      const barColor = tile.group ? GROUP_COLORS[tile.group] : null;
      const priceTxt = tile.price ? `${tile.price / 1000} Bin` : (tile.amount ? `-${tile.amount / 1000} Bin` : "");
      const iconTxt = tile.customIcon ? tile.customIcon : (tile.type === "chance" ? "❓" : tile.type === "community" ? "📦" : tile.type === "utility" ? (tile.id === 12 ? "💡" : "🚰") : "");
      const formattedLines = (tile.lines || [tile.name]).join("<br>");

      let contentHTML = "";
      if (isTop || isBottom) {
        contentHTML = `
          <div class="vertical-text-wrap">
            ${iconTxt ? `<div class="text-[11px] sm:text-xs leading-none">${iconTxt}</div>` : ""}
            <div class="diag-title-box">
              <div class="cell-name-diagonal">${formattedLines}</div>
            </div>
            ${priceTxt ? `<div class="cell-price">${priceTxt}</div>` : ""}
          </div>
        `;
      } else {
        contentHTML = `
          <div class="side-content-wrap">
            ${iconTxt ? `<div class="side-icon">${iconTxt}</div>` : ""}
            <div class="cell-name-side">${formattedLines}</div>
            ${priceTxt ? `<div class="cell-price">${priceTxt}</div>` : ""}
          </div>
        `;
      }

      if (barColor) {
        if (isBottom) div.innerHTML = `<div class="color-bar-top" style="background:${barColor}"></div>${contentHTML}`;
        else if (isTop) div.innerHTML = `${contentHTML}<div class="color-bar-bottom" style="background:${barColor}"></div>`;
        else if (isLeft) div.innerHTML = `${contentHTML}<div class="color-bar-right" style="background:${barColor}"></div>`;
        else if (isRight) div.innerHTML = `<div class="color-bar-left" style="background:${barColor}"></div>${contentHTML}`;
      } else {
        div.innerHTML = contentHTML;
      }
    }
    grid.appendChild(div);
  });
}

function getGridCoords(id) {
  if (id === 0) return { row: 11, col: 11 };
  if (id > 0 && id < 10) return { row: 11, col: 11 - id };
  if (id === 10) return { row: 11, col: 1 };
  if (id > 10 && id < 20) return { row: 11 - (id - 10), col: 1 };
  if (id === 20) return { row: 1, col: 1 };
  if (id > 20 && id < 30) return { row: 1, col: 1 + (id - 20) };
  if (id === 30) return { row: 1, col: 11 };
  return { row: 1 + (id - 30), col: 11 };
}

buildBoard();
renderDieFace(document.getElementById("die1"), 1);
renderDieFace(document.getElementById("die2"), 1);
checkSavedSingleGameBanner();

function pushLogs(existingLogs, newLines) {
  const arr = Array.isArray(existingLogs) ? [...existingLogs] : [];
  const lines = Array.isArray(newLines) ? newLines : [newLines];
  lines.filter(Boolean).forEach(l => arr.unshift(l));
  return arr.slice(0, 85);
}

function buildInitialGameObject(hostName, isSingle, uid) {
  const botPawn = [0,1,2,3,4,5].find(i => i !== selectedPawn) ?? 1;
  const botColor = [0,1,2,3,4,5].find(i => i !== selectedColorIdx) ?? 1;
  const players = {
    [uid]: {
      id: uid,
      name: hostName,
      pawn: selectedPawn,
      colorIdx: selectedColorIdx,
      money: 150000,
      pos: 0,
      inJail: false,
      jailTurns: 0,
      jailCards: 0,
      bankrupt: false,
      isBot: false,
      online: true,
      rentEarned: 0,
      order: 0
    }
  };

  if (isSingle) {
    const botId = "bot_" + Math.random().toString(36).slice(2, 7);
    players[botId] = {
      id: botId,
      name: "🤖 Bot 1",
      pawn: botPawn,
      colorIdx: botColor,
      money: 150000,
      pos: 0,
      inJail: false,
      jailTurns: 0,
      jailCards: 0,
      bankrupt: false,
      isBot: true,
      online: true,
      rentEarned: 0,
      order: 1
    };
  }

  return {
    status: "waiting",
    mode: isSingle ? "single" : "multi",
    hostId: uid,
    turnIndex: 0,
    phase: "roll",
    turnEndsAt: Date.now() + TURN_DURATION_MS,
    doublesCount: 0,
    dice: [1, 1],
    parkingPoolAmount: 0,
    rejectedTrades: {},
    tileStats: {},
    settings: {
      durationMin: 0,
      botDifficulty: "normal",
      startMoney: 150000,
      parkingPool: false,
      doubleGo: false
    },
    chanceDeck: createShuffledDeck(CHANCE_CARDS.length),
    communityDeck: createShuffledDeck(COMMUNITY_CARDS.length),
    players,
    spectators: {},
    properties: {},
    logs: [isSingle ? `${hostName} tek oyunculu masa hazırlıyor.` : `${hostName} çok oyunculu odayı oluşturdu.`]
  };
}

// Mod 1: Tek Oyunculu Kurulum
document.getElementById("selectSingleModeBtn").onclick = () => {
  const uid = getMyId();
  const name = document.getElementById("playerNameInput").value.trim() || "Oyuncu 1";
  gameMode = "single";
  isSpectator = false;
  currentRoom = "LOCAL";
  roomState = buildInitialGameObject(name, true, uid);
  history.pushState({ screen: "setup" }, "");
  renderState();
};

// Mod 2: Çok Oyunculu Oda Oluşturma
document.getElementById("selectMultiModeBtn").onclick = guarded(async () => {
  const btn = document.getElementById("selectMultiModeBtn");
  const origHTML = btn.innerHTML;
  btn.innerHTML = `<div class="text-center py-3 font-black text-white text-sm">🌐 Oturum Doğrulanıyor...</div>`;

  try {
    const uid = await ensureAuth();
    const name = document.getElementById("playerNameInput").value.trim() || "Oyuncu 1";
    const initialData = buildInitialGameObject(name, false, uid);

    let createdCode = null;
    for (let attempt = 0; attempt < 8; attempt++) {
      const candidate = String(Math.floor(1000 + Math.random() * 9000));
      const roomRef = ref(db, `rooms/${candidate}`);
      const snap = await get(roomRef);
      if (!snap.exists()) {
        await set(roomRef, initialData);
        createdCode = candidate;
        break;
      }
    }

    if (!createdCode) {
      alert("Oda kodu üretilemedi, lütfen tekrar deneyin.");
      return;
    }

    gameMode = "multi";
    isSpectator = false;
    roomState = initialData;
    connectToRoom(createdCode, false);
    renderState();
  } catch (err) {
    alert("Çok oyunculu oda açılamadı (" + (err?.code || err?.message || "Yetki Hatası") + "). Firebase Console -> Realtime Database -> Rules ve Authentication -> Anonymous ayarlarını kontrol edin.");
  } finally {
    btn.innerHTML = origHTML;
  }
});

// Çok Oyunculu Odaya Katılma
document.getElementById("joinRoomBtn").onclick = guarded(async () => {
  const code = document.getElementById("joinCodeInput").value.trim();
  const name = document.getElementById("playerNameInput").value.trim() || "Misafir";
  if (!code) return alert("Lütfen 4 rakamlı oda kodunu girin.");

  try {
    const uid = await ensureAuth();
    const roomRef = ref(db, `rooms/${code}`);
    const snap = await get(roomRef);
    if (!snap.exists()) return alert("Bu kodla bir oda bulunamadı!");
    const data = snap.val();

    if (data.phase === "ended") return alert("Bu odadaki oyun sona ermiş.");

    let enteringAsSpectator = false;

    if (data.players?.[uid]) {
      enteringAsSpectator = false;
    } else {
      const pList = Object.values(data.players || {});
      if (data.status !== "waiting" || pList.length >= 6) {
        enteringAsSpectator = true;
        await set(ref(db, `rooms/${code}/spectators/${uid}`), {
          id: uid,
          name,
          online: true,
          joinedAt: Date.now()
        });
        await update(roomRef, {
          logs: pushLogs(data.logs, `👁️ ${name} odaya izleyici olarak katıldı.`)
        });
      } else {
        const usedPawns = pList.map(p => p.pawn);
        const usedColors = pList.map(p => p.colorIdx !== undefined ? p.colorIdx : p.pawn);
        let chosenPawn = selectedPawn;
        if (usedPawns.includes(chosenPawn)) {
          chosenPawn = [0,1,2,3,4,5].find(i => !usedPawns.includes(i)) ?? 0;
        }
        let chosenColor = selectedColorIdx;
        if (usedColors.includes(chosenColor)) {
          chosenColor = [0,1,2,3,4,5].find(i => !usedColors.includes(i)) ?? 0;
        }
        const maxOrder = pList.reduce((m, p) => Math.max(m, p.order ?? 0), -1);
        const newPlayerObj = {
          id: uid,
          name,
          pawn: chosenPawn,
          colorIdx: chosenColor,
          money: data.settings?.startMoney || 150000,
          pos: 0,
          inJail: false,
          jailTurns: 0,
          jailCards: 0,
          bankrupt: false,
          isBot: false,
          online: true,
          rentEarned: 0,
          order: maxOrder + 1
        };
        await update(roomRef, {
          [`players/${uid}`]: newPlayerObj,
          logs: pushLogs(data.logs, `${name} odaya katıldı.`)
        });
      }
    }

    gameMode = "multi";
    isSpectator = enteringAsSpectator;
    roomState = data;
    connectToRoom(code, enteringAsSpectator);
    renderState();
  } catch (e) {
    alert("Odaya girilirken hata oluştu: " + e.message);
  }
});

function connectToRoom(code, asSpectator) {
  const myId = getMyId();
  currentRoom = code;
  isSpectator = asSpectator;
  gameOverRecorded = false;
  history.pushState({ screen: "room" }, "");

  if (asSpectator) {
    const specOnlineRef = ref(db, `rooms/${code}/spectators/${myId}/online`);
    set(specOnlineRef, true).catch(() => {});
    onDisconnect(specOnlineRef).set(false).catch(() => {});
  } else {
    const myOnlineRef = ref(db, `rooms/${code}/players/${myId}/online`);
    set(myOnlineRef, true).catch(() => {});
    onDisconnect(myOnlineRef).set(false).catch(() => {});
  }

  if (roomListener) off(roomListener);
  const rRef = ref(db, `rooms/${code}`);
  roomListener = onValue(rRef, (snap) => {
    if (!snap.exists()) return;
    roomState = snap.val();
    isSpectator = !roomState.players?.[getMyId()];
    if (!isSpectator) checkHostMigration();
    syncLobbyIndex();
    renderState();
  });

  if (chatListener) off(chatListener);
  const cRef = query(ref(db, `chat/${code}`), limitToLast(25));
  chatListener = onValue(cRef, (snap) => {
    renderChatMessages(snap.val());
  });
}

async function checkHostMigration() {
  const myId = getMyId();
  if (gameMode !== "multi" || isSpectator || !roomState || !roomState.players) return;
  const host = roomState.players[roomState.hostId];
  if (!host || host.online === false) {
    const candidates = getOrderedPlayers().filter(p => !p.isBot && !p.bankrupt && p.online !== false);
    if (candidates.length > 0 && candidates[0].id === myId) {
      await update(ref(db, `rooms/${currentRoom}`), {
        hostId: myId,
        logs: pushLogs(roomState.logs, `👑 Oda yöneticiliği ${candidates[0].name} oyuncusuna devredildi.`)
      });
    }
  }
}

async function syncSettingsFromUI() {
  if (!roomState || roomState.hostId !== getMyId()) return;
  const durationMin = parseInt(document.getElementById("settingDuration").value) || 0;
  const botDifficulty = document.getElementById("settingBotDifficulty").value || "normal";
  const startMoney = parseInt(document.getElementById("settingStartMoney").value) || 150000;
  const parkingPool = !!document.getElementById("settingParkingPool").checked;
  const doubleGo = !!document.getElementById("settingDoubleGo").checked;

  const updates = {
    "settings/durationMin": durationMin,
    "settings/botDifficulty": botDifficulty,
    "settings/startMoney": startMoney,
    "settings/parkingPool": parkingPool,
    "settings/doubleGo": doubleGo
  };
  Object.keys(roomState.players || {}).forEach(pid => {
    updates[`players/${pid}/money`] = startMoney;
  });
  await patchRoomState(updates);
}

["settingDuration", "settingBotDifficulty", "settingStartMoney", "settingParkingPool", "settingDoubleGo"].forEach(id => {
  document.getElementById(id).onchange = syncSettingsFromUI;
});

document.getElementById("shareInviteBtn").onclick = async () => {
  const baseUrl = window.location.href.split("?")[0];
  const inviteUrl = `${baseUrl}?oda=${currentRoom}`;
  const shareText = `Medipoly oyunuma katıl! Oda Kodu: ${currentRoom}\n${inviteUrl}`;
  if (navigator.share) {
    try { await navigator.share({ title: "Medipoly Daveti", text: shareText, url: inviteUrl }); } catch (_) {}
  } else {
    await navigator.clipboard.writeText(shareText);
    alert("Davet linki ve oda kodu panoya kopyalandı:\n" + inviteUrl);
  }
};

document.getElementById("addBotBtn").onclick = async () => {
  if (!roomState || roomState.hostId !== getMyId()) return alert("Sadece oda kurucusu bot ekleyebilir.");
  const list = Object.values(roomState.players || {});
  if (list.length >= 6) return alert("Maksimum 6 oyuncu olabilir.");
  const usedPawns = list.map(p => p.pawn);
  const usedColors = list.map(p => p.colorIdx !== undefined ? p.colorIdx : p.pawn);
  const freePawn = [0,1,2,3,4,5].find(i => !usedPawns.includes(i));
  const freeColor = [0,1,2,3,4,5].find(i => !usedColors.includes(i));
  if (freePawn === undefined || freeColor === undefined) return;

  const existingNums = list.filter(p => p.isBot).map(p => parseInt(p.name.replace(/\D/g, "")) || 0);
  let nextNum = 1;
  while (existingNums.includes(nextNum)) nextNum++;

  const botId = "bot_" + Math.random().toString(36).slice(2, 7);
  const maxOrder = list.reduce((m, p) => Math.max(m, p.order ?? 0), -1);
  const startMoney = roomState.settings?.startMoney || 150000;

  await patchRoomState({
    [`players/${botId}`]: {
      id: botId,
      name: `🤖 Bot ${nextNum}`,
      pawn: freePawn,
      colorIdx: freeColor,
      money: startMoney,
      pos: 0,
      inJail: false,
      jailTurns: 0,
      jailCards: 0,
      bankrupt: false,
      isBot: true,
      online: true,
      rentEarned: 0,
      order: maxOrder + 1
    },
    logs: pushLogs(roomState.logs, `🤖 Bot ${nextNum} masaya eklendi.`)
  });
};

document.getElementById("leaveRoomBtn").onclick = () => returnToLobby();

document.getElementById("startGameBtn").onclick = guarded(async () => {
  if (!roomState || roomState.hostId !== getMyId()) return alert("Oyunu sadece oda kurucusu başlatabilir.");
  const list = getOrderedPlayers();
  if (list.length < 2) return alert("Oyunu başlatmak için en az 2 oyuncu olmalı.");
  playSfx("coin");

  const durMin = roomState.settings?.durationMin || 0;
  const matchEndsAt = durMin > 0 ? (nowMs() + durMin * 60000) : null;
  const diffLabel = getBotProfile().label;

  await patchRoomState({
    status: "playing",
    turnIndex: 0,
    phase: "roll",
    turnEndsAt: nowMs() + TURN_DURATION_MS,
    matchEndsAt,
    parkingPoolAmount: 0,
    rejectedTrades: {},
    tileStats: {},
    chanceDeck: createShuffledDeck(CHANCE_CARDS.length),
    communityDeck: createShuffledDeck(COMMUNITY_CARDS.length),
    logs: pushLogs(roomState.logs, `Oyun başladı (Bot Zorluğu: ${diffLabel})! İlk sıra ${list[0].name} oyuncusunda.`)
  });
});

// Sohbet & Emoji
function getMyDisplayName() {
  const myId = getMyId();
  if (roomState?.players?.[myId]) return roomState.players[myId].name;
  if (roomState?.spectators?.[myId]) return `👁️ ${roomState.spectators[myId].name}`;
  return "İzleyici";
}

document.getElementById("sendChatBtn").onclick = async () => {
  const input = document.getElementById("chatInput");
  const text = input.value.trim();
  if (!text || !currentRoom) return;
  const senderName = getMyDisplayName();
  input.value = "";
  if (gameMode === "single") {
    renderChatMessages({ local: { sender: senderName, text } });
    return;
  }
  await push(ref(db, `chat/${currentRoom}`), {
    sender: senderName,
    text,
    ts: Date.now()
  });
};

document.getElementById("chatInput").addEventListener("keydown", (e) => {
  if (e.key === "Enter") document.getElementById("sendChatBtn").click();
});

window.sendEmojiReaction = async (emoji) => {
  if (!currentRoom) return;
  await patchRoomState({
    lastReaction: {
      id: Date.now() + "_" + Math.random().toString(36).slice(2, 5),
      sender: getMyDisplayName(),
      emoji
    }
  });
};

function renderChatMessages(chatObj) {
  const box = document.getElementById("chatMessagesBox");
  if (!box || !chatObj) return;
  const msgs = Object.values(chatObj).slice(-25);
  box.innerHTML = msgs.map(m => `<div><b class="text-sky-400">${esc(m.sender)}:</b> <span class="text-slate-200">${esc(m.text)}</span></div>`).join("");
  box.scrollTop = box.scrollHeight;
}

function renderReactionPopup() {
  const react = roomState?.lastReaction;
  if (react && react.id !== lastReactionId) {
    lastReactionId = react.id;
    const boardCenter = document.querySelector(".board-center");
    if (boardCenter) {
      const el = document.createElement("div");
      el.className = "transfer-toast bg-slate-900/95 border-2 border-amber-400 text-white px-3.5 py-1.5 rounded-full font-black text-sm shadow-2xl";
      el.textContent = `${react.emoji} ${react.sender}`;
      boardCenter.appendChild(el);
      setTimeout(() => el.remove(), 2400);
    }
  }
}

function getOrderedPlayers() {
  if (!roomState || !roomState.players) return [];
  return Object.values(roomState.players).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

function getRemainingBankStock(allProps) {
  let usedHouses = 0;
  let usedHotels = 0;
  Object.values(allProps || {}).forEach(p => {
    if (!p) return;
    if (p.houses === 5) usedHotels += 1;
    else if (p.houses > 0) usedHouses += p.houses;
  });
  return {
    housesLeft: Math.max(0, MAX_HOUSES - usedHouses),
    hotelsLeft: Math.max(0, MAX_HOTELS - usedHotels)
  };
}

function renderState() {
  if (!roomState) return;
  const myId = getMyId();
  const players = getOrderedPlayers();
  const isHost = !isSpectator && roomState.hostId === myId;

  if (roomState.status === "waiting") {
    document.getElementById("lobbyScreen").classList.add("hidden");
    document.getElementById("gameScreen").classList.add("hidden");
    document.getElementById("waitingScreen").classList.remove("hidden");

    const isSingle = gameMode === "single";
    document.getElementById("multiCodeBanner").classList.toggle("hidden", isSingle);
    document.getElementById("singleSetupBanner").classList.toggle("hidden", !isSingle);
    document.getElementById("headerRoomBadge").textContent = isSingle ? "Tek Oyuncu" : `Oda: ${currentRoom}`;
    document.getElementById("headerRoomBadge").classList.remove("hidden");
    document.getElementById("spectatorHeaderBadge").classList.toggle("hidden", !isSpectator);
    document.getElementById("openHeatmapBtn").classList.add("hidden");

    document.getElementById("waitRoomCode").textContent = currentRoom;
    document.getElementById("waitPlayerCount").textContent = players.length;

    const s = roomState.settings || {};
    const durEl = document.getElementById("settingDuration");
    const diffEl = document.getElementById("settingBotDifficulty");
    const monEl = document.getElementById("settingStartMoney");
    const parkEl = document.getElementById("settingParkingPool");
    const dgoEl = document.getElementById("settingDoubleGo");

    durEl.value = String(s.durationMin || 0);
    diffEl.value = s.botDifficulty || "normal";
    monEl.value = String(s.startMoney || 150000);
    parkEl.checked = !!s.parkingPool;
    dgoEl.checked = !!s.doubleGo;

    [durEl, diffEl, monEl, parkEl, dgoEl].forEach(el => el.disabled = !isHost);
    document.getElementById("addBotBtn").classList.toggle("hidden", !isHost);
    document.getElementById("startGameBtn").classList.toggle("hidden", !isHost);

    // Bekleme Ekranı Bağımsız Piyon İkonu + Bağımsız Renk Seçimi
    const waitPawnEl = document.getElementById("waitPawnSelector");
    waitPawnEl.className = "space-y-2.5";
    waitPawnEl.innerHTML = "";
    const myPlayer = roomState.players?.[myId];
    const myColorIdx = myPlayer ? (myPlayer.colorIdx !== undefined ? myPlayer.colorIdx : myPlayer.pawn) : 0;

    const iconTitle = document.createElement("div");
    iconTitle.className = "text-xs font-extrabold text-slate-300";
    iconTitle.textContent = "Piyonunu Seç:";
    const iconGrid = document.createElement("div");
    iconGrid.className = "grid grid-cols-6 gap-2";

    const colorTitle = document.createElement("div");
    colorTitle.className = "text-xs font-extrabold text-slate-300";
    colorTitle.textContent = "Piyon Rengini Seç:";
    const colorGrid = document.createElement("div");
    colorGrid.className = "grid grid-cols-6 gap-2";

    PAWNS.forEach((p, idx) => {
      const pawnTakenBy = players.find(pl => pl.pawn === idx && pl.id !== myId);
      const isMyPawn = myPlayer?.pawn === idx;
      const pBtn = document.createElement("button");
      pBtn.disabled = !!pawnTakenBy || isSpectator;
      pBtn.className = `p-2 rounded-xl border-2 flex items-center justify-center transition ${
        isMyPawn ? "border-emerald-400 bg-slate-800 scale-105" :
        (pawnTakenBy || isSpectator) ? "border-slate-800 bg-slate-950 opacity-30 cursor-not-allowed" :
        "border-slate-700 bg-slate-900 hover:border-slate-500"
      }`;
      pBtn.innerHTML = `<span class="text-2xl">${p.icon}</span>`;
      if (!pawnTakenBy && !isMyPawn && myPlayer && !isSpectator) {
        pBtn.onclick = () => patchRoomState({ [`players/${myId}/pawn`]: idx });
      }
      iconGrid.appendChild(pBtn);

      const colorTakenBy = players.find(pl => (pl.colorIdx !== undefined ? pl.colorIdx : pl.pawn) === idx && pl.id !== myId);
      const isMyColor = myColorIdx === idx;
      const cBtn = document.createElement("button");
      cBtn.disabled = !!colorTakenBy || isSpectator;
      cBtn.style.background = p.color;
      cBtn.className = `h-9 rounded-xl border-2 flex items-center justify-center transition ${
        isMyColor ? "border-white scale-105 ring-2 ring-emerald-400" :
        (colorTakenBy || isSpectator) ? "border-slate-800 opacity-25 cursor-not-allowed" :
        "border-slate-700 hover:border-white/70"
      }`;
      cBtn.innerHTML = isMyColor ? `<span class="text-white font-black text-sm drop-shadow">✓</span>` : "";
      if (!colorTakenBy && !isMyColor && myPlayer && !isSpectator) {
        cBtn.onclick = () => patchRoomState({ [`players/${myId}/colorIdx`]: idx });
      }
      colorGrid.appendChild(cBtn);
    });

    waitPawnEl.appendChild(iconTitle);
    waitPawnEl.appendChild(iconGrid);
    waitPawnEl.appendChild(colorTitle);
    waitPawnEl.appendChild(colorGrid);

    const listEl = document.getElementById("waitPlayersList");
    listEl.innerHTML = "";
    players.forEach(p => {
      const vis = getPlayerVisual(p);
      const canRemoveBot = p.isBot && isHost;
      const diffLabel = getBotProfile().label;
      const row = document.createElement("div");
      row.className = "flex items-center justify-between bg-slate-900 px-3 py-2.5 rounded-xl border border-slate-700";
      row.innerHTML = `
        <div class="flex items-center gap-2.5">
          <span class="w-4 h-4 rounded-sm border border-white/60 shrink-0" style="background:${vis.color}"></span>
          <span class="text-xl">${vis.icon}</span>
          <span class="font-extrabold text-sm text-white">${esc(p.name)}</span>
        </div>
        <div class="flex items-center gap-2">
          <span class="text-xs font-bold text-slate-400">${p.id === roomState.hostId ? "Kurucu" : (p.isBot ? `Bot (${diffLabel})` : "Hazır")}</span>
          ${canRemoveBot ? `<button class="remove-bot-btn bg-red-700 hover:bg-red-600 text-white font-black px-2 py-0.5 rounded text-xs" title="Botu Çıkar">✕</button>` : ""}
        </div>
      `;
      if (canRemoveBot) {
        row.querySelector(".remove-bot-btn").onclick = async () => {
          await patchRoomState({
            [`players/${p.id}`]: null,
            logs: pushLogs(roomState.logs, `🗑️ ${p.name} masadan çıkarıldı.`)
          });
        };
      }
      listEl.appendChild(row);
    });
    return;
  }

  // Oyun Ekranı
  document.getElementById("lobbyScreen").classList.add("hidden");
  document.getElementById("waitingScreen").classList.add("hidden");
  document.getElementById("gameScreen").classList.remove("hidden");

  const isSingle = gameMode === "single";
  document.getElementById("headerRoomBadge").textContent = isSingle ? "Tek Oyuncu" : `Oda: ${currentRoom}`;
  document.getElementById("headerRoomBadge").classList.remove("hidden");
  document.getElementById("spectatorHeaderBadge").classList.toggle("hidden", !isSpectator);
  document.getElementById("pauseSingleBtn").classList.toggle("hidden", !isSingle);
  document.getElementById("openHeatmapBtn").classList.remove("hidden");
  document.getElementById("connStatusWrap").classList.toggle("hidden", isSingle);
  document.getElementById("chatSectionBox").classList.toggle("hidden", isSingle);

  const onlineSpecs = Object.values(roomState.spectators || {}).filter(s => s?.online !== false);
  document.getElementById("spectatorBanner").classList.toggle("hidden", !isSpectator);
  document.getElementById("spectatorCountText").textContent = onlineSpecs.length > 1
    ? `Seninle birlikte ${onlineSpecs.length} izleyici maçı takip ediyor.`
    : "Maçı canlı olarak takip ediyorsun.";
  document.getElementById("spectatorListBadge").textContent = onlineSpecs.length > 0 ? `(👁️ ${onlineSpecs.length} İzleyici)` : "";

  document.getElementById("openTradeBtn").classList.toggle("hidden", isSpectator);
  document.getElementById("bankruptBtn").classList.toggle("hidden", isSpectator);
  document.getElementById("myDeedsWrapperSection").classList.toggle("hidden", isSpectator);
  const secRow = document.getElementById("secondaryControlsRow");
  secRow.className = isSpectator ? "grid grid-cols-1 gap-2 pt-1" : "grid grid-cols-3 gap-2 pt-1";

  const poolBadge = document.getElementById("parkingPoolBadge");
  if (roomState.settings?.parkingPool) {
    poolBadge.classList.remove("hidden");
    poolBadge.textContent = `🅿️ ${fmt(roomState.parkingPoolAmount || 0)}`;
  } else {
    poolBadge.classList.add("hidden");
  }

  const activePlayer = players[roomState.turnIndex % players.length];
  const isMyTurn = !isSpectator && activePlayer && activePlayer.id === myId && !activePlayer.bankrupt;

  const stock = getRemainingBankStock(roomState.properties);
  document.getElementById("bankStockBadge").textContent = `🏠 ${stock.housesLeft} | 🏨 ${stock.hotelsLeft}`;
  document.getElementById("chanceCountBadge").textContent = Array.isArray(roomState.chanceDeck) ? roomState.chanceDeck.length : 16;
  document.getElementById("commCountBadge").textContent = Array.isArray(roomState.communityDeck) ? roomState.communityDeck.length : 16;

  // Üst Oyuncu Şeridi (Taşmayacak en büyük yazı boyutları)
  const strip = document.getElementById("playersStrip");
  strip.innerHTML = "";
  const props = roomState.properties || {};
  players.forEach((p, idx) => {
    const vis = getPlayerVisual(p);
    const isActive = idx === (roomState.turnIndex % players.length);
    const propCount = Object.values(props).filter(pr => pr?.owner === p.id).length;
    const isOfflineHuman = !p.isBot && p.online === false && !p.bankrupt;
    const card = document.createElement("div");
    card.style.borderColor = isActive ? vis.color : "#334155";
    card.style.background = isActive ? `${vis.color}30` : "#1e293b";
    card.className = `shrink-0 rounded-xl border-2 px-2.5 py-2 min-w-[132px] cursor-pointer transition ${p.bankrupt ? "opacity-40 grayscale" : ""}`;
    card.innerHTML = `
      <div class="flex items-center justify-between gap-1">
        <div class="flex items-center gap-1 min-w-0">
          <span class="w-3.5 h-3.5 rounded-sm border border-white shrink-0" style="background:${vis.color}"></span>
          <span class="text-base leading-none">${vis.icon}</span>
          <span class="text-xs font-extrabold text-white truncate max-w-[66px]">${esc(p.name)}</span>
          ${isOfflineHuman ? `<span class="text-[10px] text-amber-400" title="Çevrimdışı (AI)">💤</span>` : ""}
        </div>
        <span class="text-[11px] font-black bg-slate-950/70 text-slate-200 px-1.5 py-0.5 rounded">🏠${propCount}</span>
      </div>
      <div class="flex items-center gap-1.5 mt-1">
        <span class="text-sm font-black text-emerald-400">${fmt(p.money)}</span>
        ${(p.jailCards || 0) > 0 ? `<span class="text-xs bg-purple-700 px-1.5 rounded font-bold">🎟️${p.jailCards}</span>` : ""}
      </div>
    `;
    card.onclick = () => showPlayerPropertiesModal(p);
    strip.appendChild(card);
  });

  const dice = roomState.dice || [1, 1];
  renderDieFace(document.getElementById("die1"), dice[0]);
  renderDieFace(document.getElementById("die2"), dice[1]);

  const centerLogEl = document.getElementById("centerLog");
  const recentLogs = (roomState.logs || []).slice(0, 6);
  centerLogEl.innerHTML = recentLogs.map((line, i) => `<div class="${i === 0 ? 'text-emerald-300' : ''}">• ${esc(line)}</div>`).join("");

  document.querySelectorAll(".cell-active-glow").forEach(el => el.classList.remove("cell-active-glow"));
  if (activePlayer && !activePlayer.bankrupt) {
    document.getElementById("cell-" + activePlayer.pos)?.classList.add("cell-active-glow");
  }

  const currentTile = activePlayer ? TILES[activePlayer.pos] : null;
  document.getElementById("deckChance").classList.toggle("deck-pulse", currentTile?.type === "chance");
  document.getElementById("deckCommunity").classList.toggle("deck-pulse", currentTile?.type === "community");

  renderBoardOwnership(players);
  renderActionButtons(activePlayer, isMyTurn);
  if (!isSpectator) renderMyDeedsSection();
  renderReactionPopup();
  handleAuctionOverlay(players);
  if (!isSpectator) handleIncomingTrade();
  handleGameOverScreen(players);
  startTurnCountdown(activePlayer);
  startMatchCountdown();

  animateTokens(players, async () => {
    if (roomState?.pendingLanding && !landingSettledLock && !isSpectator && roomState.hostId === getMyId()) {
      landingSettledLock = true;
      try {
        await finalizePendingLanding();
      } finally {
        landingSettledLock = false;
      }
      return;
    }
    handleSharedCardPopup();
    handleTransferToast();
  });

  scheduleBotTurnIfNeeded(activePlayer);
}

function showPlayerPropertiesModal(player) {
  const props = roomState?.properties || {};
  const pTiles = TILES.filter(t => props[t.id]?.owner === player.id);
  const vis = getPlayerVisual(player);
  const header = document.getElementById("inspectModalHeader");
  header.style.background = vis.color;
  header.innerHTML = `
    <span class="text-sm">${vis.icon} ${esc(player.name)} — Tapuları (${pTiles.length})</span>
    <button onclick="closeModal('playerInspectModal')" class="text-white font-black px-2 text-base">✕</button>
  `;

  const body = document.getElementById("inspectModalBody");
  if (pTiles.length === 0) {
    body.innerHTML = `<div class="text-center py-4 text-slate-400 text-sm">Bu oyuncunun henüz hiç tapusu yok.</div>`;
  } else {
    body.innerHTML = pTiles.map(t => {
      const pd = props[t.id];
      const hTxt = pd.houses === 5 ? "1🏨 Otel" : (pd.houses > 0 ? `${pd.houses}🏠 Ev` : "Arsa");
      return `
        <div class="flex items-center justify-between bg-slate-900 p-2.5 rounded-xl border border-slate-700">
          <div class="flex items-center gap-2">
            <span class="w-4 h-4 rounded-sm border border-white/60" style="background:${GROUP_COLORS[t.group]}"></span>
            <div>
              <div class="font-extrabold text-white text-sm">${esc(t.name)}</div>
              <div class="text-xs text-slate-400">Değer: ${fmt(t.price)} • ${hTxt}</div>
            </div>
          </div>
          ${pd.mortgaged ? `<span class="text-xs font-black bg-red-950 text-red-300 border border-red-700 px-2 py-0.5 rounded">İPOTEKLİ</span>` : `<span class="text-xs font-bold text-emerald-400">Aktif</span>`}
        </div>
      `;
    }).join("");
  }
  document.getElementById("playerInspectModal").classList.remove("hidden");
}

function scheduleBotTurnIfNeeded(activePlayer) {
  // Gelen takas teklifi bir bota yapılmışsa sıra kimde olursa olsun anında (400ms içinde) cevap ver!
  const incomingTradeToBot = roomState?.pendingTrade ? roomState.players?.[roomState.pendingTrade.toId] : null;
  if (
    incomingTradeToBot &&
    incomingTradeToBot.isBot &&
    !isSinglePaused &&
    !isSpectator &&
    roomState.hostId === getMyId() &&
    roomState.phase !== "ended"
  ) {
    const trKey = `trade_${roomState.pendingTrade.signature}_${roomState.pendingTrade.offerCash}_${roomState.pendingTrade.requestCash}`;
    if (botScheduledForKey !== trKey) {
      botScheduledForKey = trKey;
      clearTimeout(botTimer);
      botTimer = setTimeout(() => {
        runBotTurn(incomingTradeToBot);
      }, 400);
    }
    return;
  }

  const isAiControlled = activePlayer && (activePlayer.isBot || (!activePlayer.isBot && activePlayer.online === false && gameMode === "multi"));
  if (
    isSinglePaused ||
    isSpectator ||
    roomState.hostId !== getMyId() ||
    !isAiControlled ||
    activePlayer.bankrupt ||
    roomState.phase === "ended" ||
    roomState.phase === "auction" ||
    roomState.phase === "moving" ||
    roomState.pendingLanding
  ) {
    botScheduledForKey = null;
    clearTimeout(botTimer);
    return;
  }

  const debtAmt = roomState.pendingDebt?.amount || 0;
  const turnKey = `${roomState.turnIndex}_${roomState.phase}_${activePlayer.pos}_${activePlayer.money}_${activePlayer.inJail}_${roomState.doublesCount || 0}_${roomState.pendingTrade ? 1 : 0}_${debtAmt}`;
  if (botScheduledForKey === turnKey) return;
  botScheduledForKey = turnKey;

  clearTimeout(botTimer);
  botTimer = setTimeout(() => {
    if (isTokenAnimating || isSinglePaused || roomState?.pendingLanding) {
      botScheduledForKey = null;
      scheduleBotTurnIfNeeded(activePlayer);
      return;
    }
    runBotTurn(activePlayer);
  }, activePlayer.isBot ? 1300 : 3000);
}

function startMatchCountdown() {
  clearInterval(matchTimerInterval);
  const badge = document.getElementById("matchTimerBadge");
  if (!roomState || !roomState.matchEndsAt || roomState.phase === "ended" || isSinglePaused) {
    if (!roomState?.matchEndsAt) badge.classList.add("hidden");
    return;
  }
  badge.classList.remove("hidden");

  matchTimerInterval = setInterval(async () => {
    if (!roomState || roomState.phase === "ended" || isSinglePaused) return;
    const remMs = Math.max(0, roomState.matchEndsAt - nowMs());
    const totalSec = Math.ceil(remMs / 1000);
    const mins = Math.floor(totalSec / 60);
    const secs = String(totalSec % 60).padStart(2, "0");
    badge.textContent = `⏳ ${mins}:${secs}`;

    if (remMs <= 0 && !isSpectator && roomState.hostId === getMyId() && !isTokenAnimating) {
      clearInterval(matchTimerInterval);
      const players = getOrderedPlayers();
      const props = roomState.properties || {};
      const ranked = players.filter(p => !p.bankrupt).map(p => {
        const val = TILES.filter(t => props[t.id]?.owner === p.id).reduce((s, t) => s + t.price + ((props[t.id]?.houses || 0) * (t.houseCost || 0)), 0);
        return { ...p, netWorth: p.money + val };
      }).sort((a, b) => b.netWorth - a.netWorth);
      const winner = ranked[0];
      playSfx("win");
      await patchRoomState({
        phase: "ended",
        winnerId: winner ? winner.id : null,
        logs: pushLogs(roomState.logs, `⏳ Süre doldu! En yüksek net servetle şampiyon: ${winner ? winner.name : "-"}!`)
      });
    }
  }, 500);
}

function startTurnCountdown(activePlayer) {
  clearInterval(turnTimerInterval);
  const badge = document.getElementById("turnTimerBadge");
  if (!roomState || roomState.phase === "ended" || !activePlayer || isSinglePaused) {
    badge.textContent = "⏱️ --";
    return;
  }

  turnTimerInterval = setInterval(async () => {
    if (!roomState || roomState.phase === "ended" || roomState.phase === "auction" || isSinglePaused) return;
    const endsAt = roomState.turnEndsAt || (nowMs() + TURN_DURATION_MS);
    const sec = Math.max(0, Math.ceil((endsAt - nowMs()) / 1000));
    badge.textContent = `⏱️ ${sec}s`;
    badge.className = sec <= 10
      ? "bg-red-900 text-red-200 border border-red-500 rounded-lg px-2 py-1 text-xs font-black animate-pulse"
      : "bg-slate-900/90 text-sky-300 border border-slate-700 rounded-lg px-2 py-1 text-xs font-black";

    if (sec <= 0 && !isSpectator && roomState.hostId === getMyId() && !isTokenAnimating && !roomState.pendingLanding) {
      clearInterval(turnTimerInterval);
      const tile = TILES[activePlayer.pos];
      const props = roomState.properties || {};
      if (roomState.phase === "roll") {
        await handleRollDice(activePlayer);
      } else if (roomState.phase === "decision") {
        const isBuyable = ["prop", "station", "utility"].includes(tile.type) && !props[tile.id];
        if (isBuyable) await startAuction(tile);
        else await finishDecision(activePlayer);
      } else if (roomState.phase === "debt") {
        const debt = roomState.pendingDebt;
        if (debt && activePlayer.money >= debt.amount) {
          await payPendingDebt(activePlayer);
        } else {
          await handlePlayerBankruptcy(activePlayer, [`⏰ ${activePlayer.name} süresi dolduğu için borcunu ödeyemedi.`], {}, debt?.creditorId || null);
        }
      }
    }
  }, 500);
}

function renderBoardOwnership(players) {
  const props = roomState.properties || {};
  TILES.forEach(tile => {
    const cell = document.getElementById("cell-" + tile.id);
    if (!cell) return;
    cell.querySelectorAll(".owner-strip, .houses-badge, .hotel-badge, .mortgaged-overlay").forEach(el => el.remove());

    const pData = props[tile.id];
    if (!pData || !pData.owner) return;
    const owner = players.find(pl => pl.id === pData.owner);
    if (!owner) return;
    const vis = getPlayerVisual(owner);

    const strip = document.createElement("div");
    strip.className = "owner-strip";
    strip.style.background = vis.color;

    if (tile.id > 0 && tile.id < 10) {
      strip.style.bottom = "0"; strip.style.left = "0"; strip.style.width = "100%"; strip.style.height = "6px";
    } else if (tile.id > 20 && tile.id < 30) {
      strip.style.top = "0"; strip.style.left = "0"; strip.style.width = "100%"; strip.style.height = "6px";
    } else if (tile.id > 10 && tile.id < 20) {
      strip.style.left = "0"; strip.style.top = "0"; strip.style.height = "100%"; strip.style.width = "6px";
    } else if (tile.id > 30 && tile.id < 40) {
      strip.style.right = "0"; strip.style.top = "0"; strip.style.height = "100%"; strip.style.width = "6px";
    }
    cell.appendChild(strip);

    if (pData.houses > 0) {
      const hb = document.createElement("div");
      if (pData.houses === 5) {
        hb.className = "hotel-badge";
        hb.textContent = "1🏨";
      } else {
        hb.className = "houses-badge";
        hb.textContent = `${pData.houses}🏠`;
      }
      hb.style.top = "2px";
      hb.style.left = "2px";
      cell.appendChild(hb);
    }
    if (pData.mortgaged) {
      const mo = document.createElement("div");
      mo.className = "mortgaged-overlay";
      mo.textContent = "İPOTEK";
      cell.appendChild(mo);
    }
  });
}

function getPawnTargetPercent(tileId) {
  const { row, col } = getGridCoords(tileId);
  const weights = [2.05,1,1,1,1,1,1,1,1,1,2.05];
  const total = 13.1;

  let xStart = 0;
  for (let c = 0; c < col - 1; c++) xStart += weights[c];
  let xCenter = xStart + weights[col - 1] / 2;

  let yStart = 0;
  for (let r = 0; r < row - 1; r++) yStart += weights[r];
  let yCenter = yStart + weights[row - 1] / 2;

  if (tileId > 0 && tileId < 10) yCenter = yStart + weights[row - 1] * 0.11;
  else if (tileId > 20 && tileId < 30) yCenter = yStart + weights[row - 1] * 0.89;
  else if (tileId > 10 && tileId < 20) xCenter = xStart + weights[col - 1] * 0.90;
  else if (tileId > 30 && tileId < 40) xCenter = xStart + weights[col - 1] * 0.10;

  return { x: (xCenter / total) * 100, y: (yCenter / total) * 100 };
}

function animateTokens(players, onSettled) {
  const layer = document.getElementById("tokensLayer");
  let anyStarted = false;

  players.forEach((p, idx) => {
    if (p.bankrupt) {
      const oldEl = document.getElementById("pawn-" + p.id);
      if (oldEl) oldEl.remove();
      return;
    }
    let el = document.getElementById("pawn-" + p.id);
    const vis = getPlayerVisual(p);
    if (!el) {
      el = document.createElement("div");
      el.id = "pawn-" + p.id;
      el.className = "token-pawn";
      layer.appendChild(el);
    }
    el.style.background = vis.color;
    el.textContent = vis.icon;

    const prevPos = renderedPositions[p.id];
    const targetPos = p.pos;
    const isVertSide = (targetPos > 10 && targetPos < 20) || (targetPos > 30 && targetPos < 40);
    const offsetX = isVertSide ? 0 : ((idx % 3) - 1) * 1.7;
    const offsetY = isVertSide ? ((idx % 3) - 1) * 1.7 : 0;

    if (prevPos === undefined || prevPos === targetPos || (targetPos === 10 && p.inJail)) {
      const c = getPawnTargetPercent(targetPos);
      el.style.left = (c.x + offsetX) + "%";
      el.style.top = (c.y + offsetY) + "%";
      renderedPositions[p.id] = targetPos;
    } else {
      anyStarted = true;
      if (el.dataset.animating === "1") return;
      el.dataset.animating = "1";
      isTokenAnimating = true;
      let stepPos = prevPos;
      const stepDelta = (roomState?.moveDir === -1) ? -1 : 1;

      const stepInterval = setInterval(() => {
        const latestTarget = roomState?.players?.[p.id]?.pos ?? targetPos;
        const latestJail = roomState?.players?.[p.id]?.inJail ?? false;

        if (latestTarget === 10 && latestJail) {
          clearInterval(stepInterval);
          el.dataset.animating = "0";
          isTokenAnimating = false;
          const jc = getPawnTargetPercent(10);
          el.style.left = (jc.x + offsetX) + "%";
          el.style.top = (jc.y + offsetY) + "%";
          renderedPositions[p.id] = 10;
          if (onSettled) onSettled();
          return;
        }

        stepPos = (stepPos + stepDelta + 40) % 40;
        const c = getPawnTargetPercent(stepPos);
        el.style.left = (c.x + offsetX) + "%";
        el.style.top = (c.y + offsetY) + "%";
        el.classList.remove("token-hop");
        void el.offsetWidth;
        el.classList.add("token-hop");
        playSfx("step");

        if (stepPos === latestTarget) {
          clearInterval(stepInterval);
          el.dataset.animating = "0";
          isTokenAnimating = false;
          renderedPositions[p.id] = latestTarget;
          if (onSettled) onSettled();
          renderState();
        }
      }, 155);
    }
  });

  if (!anyStarted && !isTokenAnimating && onSettled) onSettled();
}

function renderActionButtons(activePlayer, isMyTurn) {
  const container = document.getElementById("primaryActions");
  container.innerHTML = "";
  if (!activePlayer || roomState.phase === "ended") return;

  if (isSpectator) {
    container.innerHTML = `<div class="text-sm font-bold text-purple-300 py-1.5">👁️ İzleyici olarak izliyorsun • Sıra: <span class="text-white font-black">${esc(activePlayer.name)}</span></div>`;
    return;
  }

  if (roomState.phase === "moving" || roomState.pendingLanding) {
    container.innerHTML = `<div class="text-sm font-bold text-amber-300 py-2">👣 ${esc(activePlayer.name)} ilerliyor...</div>`;
    return;
  }

  if (!isMyTurn) {
    container.innerHTML = `<div class="text-sm font-bold text-slate-300 py-2">Sıra <span class="text-white font-black">${esc(activePlayer.name)}</span> oyuncusunda...</div>`;
    return;
  }

  const phase = roomState.phase || "roll";
  const tile = TILES[activePlayer.pos];
  const props = roomState.properties || {};

  if (phase === "debt") {
    const debt = roomState.pendingDebt || { amount: 0, reason: "Borç", creditorId: null };
    const creditor = debt.creditorId ? roomState.players?.[debt.creditorId] : null;
    const creditorLabel = creditor ? `${creditor.name} oyuncusuna` : "Bankaya";
    const missing = Math.max(0, debt.amount - activePlayer.money);

    if (activePlayer.money >= debt.amount) {
      container.appendChild(createBtn(`✅ Borcu Öde (${fmt(debt.amount)})`, "bg-emerald-600 px-6 shadow-lg", () => payPendingDebt(activePlayer)));
    } else {
      container.innerHTML = `
        <div class="w-full text-center text-sm font-black text-red-200 bg-red-950/80 border border-red-600 py-2.5 px-3 rounded-xl space-y-1">
          <div>⚠️ ${esc(creditorLabel)} <b>${fmt(debt.amount)}</b> (${esc(debt.reason)}) ödemen gerekiyor!</div>
          <div class="text-xs text-amber-300">Mevcut Nakit: <b>${fmt(activePlayer.money)}</b> • Eksik Tutar: <b>${fmt(missing)}</b></div>
          <div class="text-xs text-slate-300 font-semibold">Aşağıdaki tapularından İpotek Et, Yapı/Arsa Sat veya Takas Teklif Et.</div>
        </div>
      `;
    }
    return;
  }

  if (phase === "roll") {
    if (activePlayer.inJail) {
      container.appendChild(createBtn("5.000 Kefalet Öde", "bg-amber-600", () => payJailBail(activePlayer)));
      if (activePlayer.jailCards > 0) {
        container.appendChild(createBtn("Kodes Kartı Kullan", "bg-purple-600", () => useJailCard(activePlayer)));
      }
    }
    container.appendChild(createBtn("🎲 Zar At", "bg-emerald-600 px-8 text-base shadow-lg", () => handleRollDice(activePlayer)));
  } else if (phase === "decision") {
    const isBuyable = ["prop", "station", "utility"].includes(tile.type) && !props[tile.id];
    if (isBuyable && activePlayer.money >= tile.price) {
      container.appendChild(createBtn(`Satın Al (${fmt(tile.price)})`, "bg-emerald-600", () => buyProperty(activePlayer, tile)));
    }
    if (isBuyable) {
      container.appendChild(createBtn("Almayacağım (Açık Artırma)", "bg-amber-600", () => startAuction(tile)));
    } else {
      const nextLabel = roomState.canRollAgain ? "Devam Et (Çift Zar Hakkı!)" : "Turu Bitir";
      container.appendChild(createBtn(nextLabel, "bg-slate-700", () => finishDecision(activePlayer)));
    }
  }
}

function createBtn(text, colorClass, onClick) {
  const b = document.createElement("button");
  b.className = `${colorClass} hover:brightness-110 active:scale-95 text-white font-black py-2.5 px-4 rounded-xl text-sm transition`;
  b.textContent = text;
  b.onclick = guarded(onClick);
  return b;
}

function makeTransferObj(fromName, toName, amount, isPositive) {
  return {
    id: Date.now() + "_" + Math.random().toString(36).slice(2, 6),
    text: `${fromName} ➔ ${toName}: ${fmt(amount)}`,
    positive: isPositive
  };
}

// 1. ADIM: Zar At ve Piyonu Hareket Ettir
async function handleRollDice(player) {
  if (isTokenAnimating || roomState.pendingLanding) return;
  playSfx("dice");
  const d1El = document.getElementById("die1");
  const d2El = document.getElementById("die2");
  d1El.classList.add("dice-rolling");
  d2El.classList.add("dice-rolling");

  await new Promise(r => setTimeout(r, 420));
  d1El.classList.remove("dice-rolling");
  d2El.classList.remove("dice-rolling");

  const d1 = Math.floor(Math.random() * 6) + 1;
  const d2 = Math.floor(Math.random() * 6) + 1;
  const isDouble = d1 === d2;
  const sum = d1 + d2;
  let doublesCount = isDouble ? (roomState.doublesCount || 0) + 1 : 0;

  if (player.inJail) {
    if (isDouble) {
      await startPawnMovement(player, sum, [d1, d2], false, 0, true, [`🎲 ${player.name} [${d1}+${d2}] çift attı ve Kodes'ten çıktı!`]);
    } else {
      const jTurns = (player.jailTurns || 0) + 1;
      if (jTurns >= 3) {
        if (player.money < 5000 && (hasLiquidatableAssets(player.id, roomState.properties || {}) || Object.keys(roomState.players || {}).length > 1)) {
          await patchRoomState({
            dice: [d1, d2],
            phase: "debt",
            pendingDebt: {
              amount: 5000,
              creditorId: null,
              reason: "3. Tur Zorunlu Kodes Kefaleti",
              afterPaidAction: "jail_bail_move",
              diceSum: sum
            },
            turnEndsAt: nowMs() + TURN_DURATION_MS,
            logs: pushLogs(roomState.logs, `🎲 ${player.name} [${d1}+${d2}] attı (3. tur çift gelmedi). 5.000 kefalet için nakit bulması gerekiyor!`)
          });
          return;
        }
        const prevM = player.money;
        const payAmt = Math.min(prevM, 5000);
        const newMoney = prevM - payAmt;
        const jailUpdates = {
          dice: [d1, d2],
          lastTransfer: makeTransferObj(player.name, "Banka (Kefalet)", payAmt, false),
          [`players/${player.id}/money`]: newMoney,
          [`players/${player.id}/inJail`]: false,
          [`players/${player.id}/jailTurns`]: 0
        };
        if (roomState.settings?.parkingPool) {
          jailUpdates["parkingPoolAmount"] = (roomState.parkingPoolAmount || 0) + payAmt;
        }
        await patchRoomState(jailUpdates);
        await startPawnMovement({ ...player, money: newMoney, inJail: false }, sum, [d1, d2], false, 0, false, [
          `🎲 ${player.name} [${d1}+${d2}] attı (3. tur çift gelmedi).`,
          `💸 ${player.name} zorunlu kefalet ödedi ${fmtBal(prevM, -payAmt, newMoney)}.`
        ]);
      } else {
        await patchRoomState({
          dice: [d1, d2],
          [`players/${player.id}/jailTurns`]: jTurns
        });
        await advanceTurn([`🎲 ${player.name} [${d1}+${d2}] attı, çift gelmedi (Kodes ${jTurns}/3).`]);
      }
    }
    return;
  }

  if (doublesCount >= 3) {
    playSfx("jail");
    await patchRoomState({
      dice: [d1, d2],
      moveDir: 1,
      [`players/${player.id}/pos`]: 10,
      [`players/${player.id}/inJail`]: true,
      [`players/${player.id}/jailTurns`]: 0
    });
    await advanceTurn([`🚨 ${player.name} 3 kez üst üste çift [${d1}+${d2}] attı ve Kodes'e girdi!`]);
    return;
  }

  await startPawnMovement(player, sum, [d1, d2], isDouble, doublesCount, false, []);
}

async function startPawnMovement(player, steps, diceArr, isDouble, doublesCount, freedFromJail, extraLogs = []) {
  const newPos = (player.pos + steps) % 40;
  const passedGo = (player.pos + steps) >= 40;
  const stepLogs = [...extraLogs, `🎲 ${player.name} [${diceArr[0]}+${diceArr[1]}=${steps}] attı ve ${TILES[newPos].name} karesine ilerliyor.`];

  const updates = {
    dice: diceArr,
    doublesCount,
    moveDir: 1,
    phase: "moving",
    [`players/${player.id}/pos`]: newPos,
    pendingLanding: {
      playerId: player.id,
      targetPos: newPos,
      passedGo,
      diceSteps: steps,
      isDouble,
      rentMultiplier: 1,
      extraLogs: []
    },
    logs: pushLogs(roomState.logs, stepLogs)
  };

  if (freedFromJail) {
    updates[`players/${player.id}/inJail`] = false;
    updates[`players/${player.id}/jailTurns`] = 0;
  }

  await patchRoomState(updates);
}

// 2. ADIM: Piyon Hareketi Bittikten Sonra Çalışan İniş & Ödeme Çözümleyici
async function finalizePendingLanding() {
  const pl = roomState?.pendingLanding;
  if (!pl) return;
  const player = roomState.players?.[pl.playerId];
  if (!player || player.bankrupt) {
    await patchRoomState({ pendingLanding: null });
    return;
  }

  let money = player.money;
  const stepLogs = [...(pl.extraLogs || [])];
  const updates = { pendingLanding: null };

  const currVisits = roomState.tileStats?.[pl.targetPos]?.visits || 0;
  updates[`tileStats/${pl.targetPos}/visits`] = currVisits + 1;

  if (pl.passedGo) {
    const goBonus = (pl.targetPos === 0 && roomState.settings?.doubleGo) ? 40000 : 20000;
    const prevM = money;
    money += goBonus;
    updates[`players/${player.id}/money`] = money;
    updates["lastTransfer"] = makeTransferObj("Banka (Maaş)", player.name, goBonus, true);
    stepLogs.push(goBonus === 40000
      ? `🏁 ${player.name} tam Başlangıç'ta durdu, 2x maaş aldı ${fmtBal(prevM, goBonus, money)}.`
      : `🏁 ${player.name} Başlangıç'tan geçti, maaş aldı ${fmtBal(prevM, goBonus, money)}.`);
  }

  await resolveLandingTile({ ...player, money }, pl.targetPos, money, pl.diceSteps, pl.isDouble, stepLogs, updates, pl.rentMultiplier || 1);
}

function drawNextCardFromDeck(type, updates) {
  const isChance = type === "chance";
  const deckKey = isChance ? "chanceDeck" : "communityDeck";
  const sourceCards = isChance ? CHANCE_CARDS : COMMUNITY_CARDS;
  let deck = Array.isArray(roomState[deckKey]) ? [...roomState[deckKey]] : createShuffledDeck(sourceCards.length);
  if (deck.length === 0) deck = createShuffledDeck(sourceCards.length);
  const cardIdx = deck.shift();
  if (deck.length === 0) deck = createShuffledDeck(sourceCards.length);
  updates[deckKey] = deck;
  return sourceCards[cardIdx] || sourceCards[0];
}

async function resolveLandingTile(player, targetPos, currentMoney, diceSteps, isDouble, stepLogs, updates, rentMultiplier = 1) {
  let pos = targetPos;
  let money = currentMoney;
  const tile = TILES[pos];
  const props = roomState.properties || {};
  const useParkingPool = !!roomState.settings?.parkingPool;
  let poolAcc = updates["parkingPoolAmount"] !== undefined ? updates["parkingPoolAmount"] : (roomState.parkingPoolAmount || 0);

  updates[`players/${player.id}/pos`] = pos;
  updates[`players/${player.id}/money`] = money;

  if (tile.type === "parking") {
    if (useParkingPool && poolAcc > 0) {
      const prevM = money;
      money += poolAcc;
      updates[`players/${player.id}/money`] = money;
      updates["parkingPoolAmount"] = 0;
      updates["lastTransfer"] = makeTransferObj("Otopark Havuzu", player.name, poolAcc, true);
      stepLogs.push(`🅿️ ${player.name} Otopark havuzunu kazandı ${fmtBal(prevM, poolAcc, money)}!`);
    } else {
      stepLogs.push(`🅿️ ${player.name}, ${tile.name} karesinde dinleniyor.`);
    }
  } else if (tile.type === "chance" || tile.type === "community") {
    const card = drawNextCardFromDeck(tile.type, updates);
    const cardTitle = tile.type === "chance" ? "❓ ŞANS KARTI" : "📦 KAMU FONU";

    stepLogs.push(`🃏 ${player.name}, ${tile.name} kartı çekti: "${card.text}"`);
    updates["lastCard"] = {
      id: Date.now() + "_" + Math.random().toString(36).slice(2, 6),
      drawer: player.name,
      title: cardTitle,
      text: card.text,
      isChance: tile.type === "chance"
    };

    if (card.action === "money") {
      if (card.amount >= 0) {
        const prevM = money;
        money += card.amount;
        updates[`players/${player.id}/money`] = money;
        updates["lastTransfer"] = makeTransferObj("Banka", player.name, card.amount, true);
        stepLogs.push(`💵 ${player.name} kart geliri aldı ${fmtBal(prevM, card.amount, money)}.`);
      } else {
        const owe = Math.abs(card.amount);
        if (money < owe) {
          await triggerDebtPhase(player, money, owe, null, card.text, isDouble, stepLogs, updates, useParkingPool);
          return;
        }
        const prevM = money;
        money -= owe;
        updates[`players/${player.id}/money`] = money;
        if (useParkingPool) {
          poolAcc += owe;
          updates["parkingPoolAmount"] = poolAcc;
        }
        updates["lastTransfer"] = makeTransferObj(player.name, useParkingPool ? "Otopark Havuzu" : "Banka", owe, false);
        stepLogs.push(`💸 ${player.name} kart cezası ödedi ${fmtBal(prevM, -owe, money)}.`);
      }
    } else if (card.action === "jailcard") {
      updates[`players/${player.id}/jailCards`] = (player.jailCards || 0) + 1;
      stepLogs.push(`🎟️ ${player.name} 1 adet Kodes Çıkış Kartı kazandı.`);
    } else if (card.action === "jail") {
      playSfx("jail");
      updates[`players/${player.id}/pos`] = 10;
      updates[`players/${player.id}/inJail`] = true;
      updates[`players/${player.id}/jailTurns`] = 0;
      updates["logs"] = pushLogs(roomState.logs, [...stepLogs, `🚨 ${player.name} doğrudan Kodes'e gönderildi!`]);
      await patchRoomState(updates);
      await advanceTurn([]);
      return;
    } else if (card.action === "move") {
      const passedGo = card.target < pos && card.target !== 10;
      updates["moveDir"] = 1;
      updates["phase"] = "moving";
      updates[`players/${player.id}/pos`] = card.target;
      updates["pendingLanding"] = {
        playerId: player.id,
        targetPos: card.target,
        passedGo,
        diceSteps,
        isDouble,
        rentMultiplier: 1,
        extraLogs: []
      };
      updates["logs"] = pushLogs(roomState.logs, stepLogs);
      await patchRoomState(updates);
      return;
    } else if (card.action === "back") {
      const backPos = (pos - card.steps + 40) % 40;
      updates["moveDir"] = -1;
      updates["phase"] = "moving";
      updates[`players/${player.id}/pos`] = backPos;
      updates["pendingLanding"] = {
        playerId: player.id,
        targetPos: backPos,
        passedGo: false,
        diceSteps,
        isDouble,
        rentMultiplier: 1,
        extraLogs: []
      };
      updates["logs"] = pushLogs(roomState.logs, stepLogs);
      await patchRoomState(updates);
      return;
    } else if (card.action === "nearest_station") {
      const stations = [5, 15, 25, 35];
      const nextSt = stations.find(s => s > pos) ?? stations[0];
      const passedGo = nextSt < pos;
      updates["moveDir"] = 1;
      updates["phase"] = "moving";
      updates[`players/${player.id}/pos`] = nextSt;
      updates["pendingLanding"] = {
        playerId: player.id,
        targetPos: nextSt,
        passedGo,
        diceSteps,
        isDouble,
        rentMultiplier: 2,
        extraLogs: []
      };
      updates["logs"] = pushLogs(roomState.logs, stepLogs);
      await patchRoomState(updates);
      return;
    } else if (card.action === "nearest_utility") {
      const utils = [12, 28];
      const nextUt = utils.find(u => u > pos) ?? utils[0];
      const passedGo = nextUt < pos;
      updates["moveDir"] = 1;
      updates["phase"] = "moving";
      updates[`players/${player.id}/pos`] = nextUt;
      updates["pendingLanding"] = {
        playerId: player.id,
        targetPos: nextUt,
        passedGo,
        diceSteps,
        isDouble,
        rentMultiplier: 1000,
        extraLogs: []
      };
      updates["logs"] = pushLogs(roomState.logs, stepLogs);
      await patchRoomState(updates);
      return;
    } else if (card.action === "repairs") {
      let totalRepair = 0;
      Object.values(props).forEach(p => {
        if (p && p.owner === player.id && p.houses > 0) {
          totalRepair += p.houses === 5 ? card.perHotel : p.houses * card.perHouse;
        }
      });
      if (totalRepair > 0) {
        if (money < totalRepair) {
          await triggerDebtPhase(player, money, totalRepair, null, "Yapı Tamirat Vergisi", isDouble, stepLogs, updates, useParkingPool);
          return;
        }
        const prevM = money;
        money -= totalRepair;
        updates[`players/${player.id}/money`] = money;
        if (useParkingPool) {
          poolAcc += totalRepair;
          updates["parkingPoolAmount"] = poolAcc;
        }
        updates["lastTransfer"] = makeTransferObj(player.name, useParkingPool ? "Otopark Havuzu" : "Banka (Tamirat)", totalRepair, false);
        stepLogs.push(`🛠️ ${player.name} tamirat ödedi ${fmtBal(prevM, -totalRepair, money)}.`);
      }
    } else if (card.action === "pay_all") {
      const others = getOrderedPlayers().filter(p => p.id !== player.id && !p.bankrupt);
      const totalOwe = others.length * card.amount;
      if (totalOwe > 0 && money < totalOwe) {
        await triggerDebtPhase(player, money, totalOwe, null, "Diğer Oyunculara Ödeme", isDouble, stepLogs, updates, false, true);
        return;
      }
      let prevM = money;
      others.forEach(o => {
        const oPrev = o.money;
        const oNew = oPrev + card.amount;
        money -= card.amount;
        updates[`players/${o.id}/money`] = oNew;
        stepLogs.push(`💸 ${player.name} ➔ ${o.name}: ${fmt(card.amount)} (${o.name}: ${fmtBal(oPrev, card.amount, oNew)})`);
      });
      updates[`players/${player.id}/money`] = money;
      if (totalOwe > 0) {
        updates["lastTransfer"] = makeTransferObj(player.name, "Diğer Oyuncular", totalOwe, false);
        stepLogs.push(`📉 ${player.name} toplam ödeme ${fmtBal(prevM, -totalOwe, money)}.`);
      }
    } else if (card.action === "collect_all") {
      const others = getOrderedPlayers().filter(p => p.id !== player.id && !p.bankrupt);
      let collectedTotal = 0;
      const prevM = money;
      others.forEach(o => {
        const pay = Math.min(Math.max(0, o.money), card.amount);
        updates[`players/${o.id}/money`] = o.money - pay;
        collectedTotal += pay;
      });
      money += collectedTotal;
      updates[`players/${player.id}/money`] = money;
      if (collectedTotal > 0) {
        updates["lastTransfer"] = makeTransferObj("Diğer Oyuncular", player.name, collectedTotal, true);
        stepLogs.push(`🎂 ${player.name} doğum günü hediyesi topladı ${fmtBal(prevM, collectedTotal, money)}.`);
      }
    }
  } else if (tile.type === "gotojail") {
    playSfx("jail");
    updates[`players/${player.id}/pos`] = 10;
    updates[`players/${player.id}/inJail`] = true;
    updates[`players/${player.id}/jailTurns`] = 0;
    stepLogs.push(`🚨 ${player.name} Kodes'e girdi!`);
    updates["logs"] = pushLogs(roomState.logs, stepLogs);
    await patchRoomState(updates);
    await advanceTurn([]);
    return;
  } else if (tile.type === "tax") {
    if (money < tile.amount) {
      await triggerDebtPhase(player, money, tile.amount, null, tile.name, isDouble, stepLogs, updates, useParkingPool);
      return;
    }
    const prevM = money;
    money -= tile.amount;
    updates[`players/${player.id}/money`] = money;
    if (useParkingPool) {
      poolAcc += tile.amount;
      updates["parkingPoolAmount"] = poolAcc;
    }
    updates["lastTransfer"] = makeTransferObj(player.name, useParkingPool ? "Otopark Havuzu" : "Vergi Dairesi", tile.amount, false);
    stepLogs.push(`🧾 ${player.name}, ${tile.name} ödedi ${fmtBal(prevM, -tile.amount, money)}.`);
  } else if (["prop", "station", "utility"].includes(tile.type)) {
    const propState = props[tile.id];
    if (!propState) {
      stepLogs.push(`🏠 ${player.name}, ${tile.name} karesine geldi (Satılık: ${fmt(tile.price)}).`);
      updates["phase"] = "decision";
      updates["turnEndsAt"] = nowMs() + TURN_DURATION_MS;
      updates["canRollAgain"] = isDouble;
      updates["logs"] = pushLogs(roomState.logs, stepLogs);
      await patchRoomState(updates);
      return;
    } else if (propState.owner !== player.id && !propState.mortgaged) {
      const owner = roomState.players[propState.owner];
      if (owner && !owner.bankrupt) {
        let rent = 0;
        if (tile.type === "utility" && rentMultiplier === 1000) {
          const cardDice = (Math.floor(Math.random() * 6) + 1) + (Math.floor(Math.random() * 6) + 1);
          rent = cardDice * 1000;
        } else {
          rent = calculateRent(tile, propState, props, diceSteps) * rentMultiplier;
        }

        if (money < rent) {
          await triggerDebtPhase(player, money, rent, owner.id, `${tile.name} Kirası`, isDouble, stepLogs, updates, false, false, tile.id);
          return;
        }

        const payerPrev = money;
        const ownerPrev = owner.money;
        money -= rent;
        const ownerNew = ownerPrev + rent;

        updates[`players/${player.id}/money`] = money;
        updates[`players/${owner.id}/money`] = ownerNew;
        updates[`players/${owner.id}/rentEarned`] = (owner.rentEarned || 0) + rent;
        updates[`tileStats/${tile.id}/rentTotal`] = (roomState.tileStats?.[tile.id]?.rentTotal || 0) + rent;
        updates["lastTransfer"] = makeTransferObj(player.name, owner.name, rent, false);
        stepLogs.push(
          `💸 ${player.name} ➔ ${owner.name} (${tile.name} kirası: ${fmt(rent)}) | ${player.name}: ${fmtBal(payerPrev, -rent, money)} | ${owner.name}: ${fmtBal(ownerPrev, rent, ownerNew)}`
        );
      }
    } else {
      stepLogs.push(`📍 ${player.name}, ${tile.name} karesine geldi.`);
    }
  } else {
    stepLogs.push(`📍 ${player.name}, ${tile.name} karesine geldi.`);
  }

  if (isDouble) {
    stepLogs.push(`🎲 ${player.name} çift zar attığı için tekrar zar atacak.`);
    updates["phase"] = "roll";
    updates["pendingDebt"] = null;
    updates["turnEndsAt"] = nowMs() + TURN_DURATION_MS;
    updates["canRollAgain"] = false;
    updates["logs"] = pushLogs(roomState.logs, stepLogs);
    await patchRoomState(updates);
  } else {
    updates["pendingDebt"] = null;
    updates["logs"] = pushLogs(roomState.logs, stepLogs);
    await patchRoomState(updates);
    await advanceTurn([]);
  }
}

async function triggerDebtPhase(player, currentCash, debtAmount, creditorId, reason, isDouble, stepLogs, updates, toParkingPool = false, isPayAll = false, rentTileId = null) {
  const missing = debtAmount - currentCash;
  const creditor = creditorId ? roomState.players?.[creditorId] : null;
  const targetLabel = creditor ? `${creditor.name} oyuncusuna` : "Bankaya";

  stepLogs.push(
    `⚠️ ${player.name}, ${targetLabel} ödemesi gereken ${fmt(debtAmount)} (${reason}) için ${fmt(missing)} eksik nakde sahip (Mevcut: ${fmt(currentCash)}). İpotek, satış veya takas ile nakit bulmalı!`
  );

  updates["phase"] = "debt";
  updates["pendingDebt"] = {
    amount: debtAmount,
    creditorId: creditorId || null,
    reason,
    toParkingPool: !!toParkingPool,
    isPayAll: !!isPayAll,
    rentTileId: rentTileId ?? null
  };
  updates["turnEndsAt"] = nowMs() + TURN_DURATION_MS;
  updates["canRollAgain"] = isDouble;
  updates["logs"] = pushLogs(roomState.logs, stepLogs);
  await patchRoomState(updates);
}

async function payPendingDebt(player) {
  const debt = roomState.pendingDebt;
  if (!debt || player.money < debt.amount) return;

  playSfx("pay");
  const payerPrev = player.money;
  const payerNew = payerPrev - debt.amount;
  const updates = {
    [`players/${player.id}/money`]: payerNew,
    pendingDebt: null
  };
  const logs = [];

  if (debt.afterPaidAction === "jail_bail_move") {
    updates[`players/${player.id}/inJail`] = false;
    updates[`players/${player.id}/jailTurns`] = 0;
    if (roomState.settings?.parkingPool) {
      updates["parkingPoolAmount"] = (roomState.parkingPoolAmount || 0) + debt.amount;
    }
    updates["lastTransfer"] = makeTransferObj(player.name, "Banka (Kefalet)", debt.amount, false);
    updates["logs"] = pushLogs(roomState.logs, `✅ ${player.name} zorunlu kefaleti ödedi ${fmtBal(payerPrev, -debt.amount, payerNew)}.`);
    await patchRoomState(updates);
    await startPawnMovement({ ...player, money: payerNew, inJail: false }, debt.diceSum || 2, roomState.dice || [1, 1], false, 0, false, []);
    return;
  }

  if (debt.isPayAll) {
    const others = getOrderedPlayers().filter(p => p.id !== player.id && !p.bankrupt);
    const perPlayer = Math.floor(debt.amount / Math.max(1, others.length));
    others.forEach(o => {
      const oPrev = o.money;
      const oNew = oPrev + perPlayer;
      updates[`players/${o.id}/money`] = oNew;
      logs.push(`💸 ${player.name} ➔ ${o.name}: ${fmt(perPlayer)} (${o.name}: ${fmtBal(oPrev, perPlayer, oNew)})`);
    });
    updates["lastTransfer"] = makeTransferObj(player.name, "Diğer Oyuncular", debt.amount, false);
    logs.push(`✅ ${player.name} borcunu kapattı ${fmtBal(payerPrev, -debt.amount, payerNew)}.`);
  } else if (debt.creditorId && roomState.players?.[debt.creditorId]) {
    const owner = roomState.players[debt.creditorId];
    const ownerPrev = owner.money;
    const ownerNew = ownerPrev + debt.amount;
    updates[`players/${owner.id}/money`] = ownerNew;
    updates[`players/${owner.id}/rentEarned`] = (owner.rentEarned || 0) + debt.amount;
    if (debt.rentTileId !== null && debt.rentTileId !== undefined) {
      updates[`tileStats/${debt.rentTileId}/rentTotal`] = (roomState.tileStats?.[debt.rentTileId]?.rentTotal || 0) + debt.amount;
    }
    updates["lastTransfer"] = makeTransferObj(player.name, owner.name, debt.amount, false);
    logs.push(
      `✅ ${player.name} ➔ ${owner.name} (${debt.reason}: ${fmt(debt.amount)}) ödedi | ${player.name}: ${fmtBal(payerPrev, -debt.amount, payerNew)} | ${owner.name}: ${fmtBal(ownerPrev, debt.amount, ownerNew)}`
    );
  } else {
    if (debt.toParkingPool && roomState.settings?.parkingPool) {
      updates["parkingPoolAmount"] = (roomState.parkingPoolAmount || 0) + debt.amount;
    }
    updates["lastTransfer"] = makeTransferObj(player.name, debt.toParkingPool ? "Otopark Havuzu" : "Banka", debt.amount, false);
    logs.push(`✅ ${player.name}, ${debt.reason} borcunu ödedi ${fmtBal(payerPrev, -debt.amount, payerNew)}.`);
  }

  if (roomState.canRollAgain && !player.inJail) {
    updates["phase"] = "roll";
    updates["turnEndsAt"] = nowMs() + TURN_DURATION_MS;
    updates["canRollAgain"] = false;
    updates["logs"] = pushLogs(roomState.logs, [...logs, `🎲 ${player.name} çift zar hakkıyla tekrar zar atıyor.`]);
    await patchRoomState(updates);
  } else {
    updates["logs"] = pushLogs(roomState.logs, logs);
    await patchRoomState(updates);
    await advanceTurn([]);
  }
}

function hasLiquidatableAssets(playerId, allProps) {
  return Object.keys(allProps).some(tid => {
    const p = allProps[tid];
    return p && p.owner === playerId;
  });
}

function calculateRent(tile, propState, allProps, diceSum) {
  if (tile.type === "prop") {
    const h = propState.houses || 0;
    let base = tile.rent[h];
    if (h === 0 && ownsFullGroup(propState.owner, tile.group, allProps)) base *= 2;
    return base;
  }
  if (tile.type === "station") {
    const count = [5, 15, 25, 35].filter(id => allProps[id]?.owner === propState.owner && !allProps[id]?.mortgaged).length;
    return 2500 * Math.pow(2, Math.max(0, count - 1));
  }
  if (tile.type === "utility") {
    const count = [12, 28].filter(id => allProps[id]?.owner === propState.owner && !allProps[id]?.mortgaged).length;
    return diceSum * (count === 2 ? 1000 : 400);
  }
  return 0;
}

function ownsFullGroup(ownerId, group, allProps, requireUnmortgaged = false) {
  const groupTiles = TILES.filter(t => t.group === group);
  return groupTiles.length > 0 && groupTiles.every(t => {
    const p = allProps[t.id];
    if (!p || p.owner !== ownerId) return false;
    if (requireUnmortgaged && p.mortgaged) return false;
    return true;
  });
}

function canBuildEvenly(tile, allProps) {
  const groupTiles = TILES.filter(t => t.group === tile.group);
  const currentH = allProps[tile.id]?.houses || 0;
  const minH = Math.min(...groupTiles.map(t => allProps[t.id]?.houses || 0));
  if (currentH !== minH || currentH >= 5) return false;

  const stock = getRemainingBankStock(allProps);
  if (currentH === 4) return stock.hotelsLeft > 0;
  return stock.housesLeft > 0;
}

function canSellEvenly(tile, allProps) {
  const groupTiles = TILES.filter(t => t.group === tile.group);
  const currentH = allProps[tile.id]?.houses || 0;
  const maxH = Math.max(...groupTiles.map(t => allProps[t.id]?.houses || 0));
  return currentH > 0 && currentH === maxH;
}

async function buyProperty(player, tile) {
  if (player.money < tile.price) return;
  playSfx("coin");
  const prevM = player.money;
  const nextM = prevM - tile.price;
  const updates = {};
  updates[`players/${player.id}/money`] = nextM;
  updates[`properties/${tile.id}`] = { owner: player.id, houses: 0, mortgaged: false };
  updates["lastTransfer"] = makeTransferObj(player.name, "Banka (Tapu)", tile.price, true);
  const logLine = `📜 ${player.name}, ${tile.name} tapusunu satın aldı ${fmtBal(prevM, -tile.price, nextM)}.`;
  updates["logs"] = pushLogs(roomState.logs, logLine);
  await patchRoomState(updates);
  await finishDecision({ ...player, money: nextM });
}

async function finishDecision(player) {
  if (roomState.canRollAgain && !player.inJail && !player.bankrupt) {
    await patchRoomState({
      phase: "roll",
      turnEndsAt: nowMs() + TURN_DURATION_MS,
      canRollAgain: false,
      logs: pushLogs(roomState.logs, `🎲 ${player.name} çift zar hakkıyla tekrar zar atıyor.`)
    });
  } else {
    await advanceTurn([]);
  }
}

// Canlı Açık Artırma (Botlar 2 saniyeden uzun beklemeden hızlı teklif verir)
async function startAuction(tile) {
  playSfx("alert");
  lastBotAuctionRoundKey = null;
  const startPrice = Math.max(1000, Math.round((tile.price * 0.5) / 1000) * 1000);
  const auctionData = {
    tileId: tile.id,
    tileName: tile.name,
    currentBid: startPrice,
    hasBid: false,
    leaderId: null,
    leaderName: "Henüz teklif yok",
    roundNum: 1,
    endsAt: nowMs() + 10000
  };
  await patchRoomState({
    phase: "auction",
    auction: auctionData,
    logs: pushLogs(roomState.logs, `🔨 ${tile.name} (Değer: ${fmt(tile.price)}) için %50 indirimli (${fmt(startPrice)}) açık artırma başladı!`)
  });
}

function handleAuctionOverlay(players) {
  const modal = document.getElementById("auctionModal");
  clearInterval(auctionInterval);

  if (roomState.phase !== "auction" || !roomState.auction || isSinglePaused) {
    modal.classList.add("hidden");
    return;
  }

  const myId = getMyId();
  const auc = roomState.auction;
  const tile = TILES[auc.tileId];
  const me = roomState.players?.[myId];
  const nextBid = auc.hasBid ? auc.currentBid + 1000 : auc.currentBid;
  const amILeader = !isSpectator && auc.hasBid && auc.leaderId === myId;

  const cashListEl = document.getElementById("auctionPlayersCashList");
  cashListEl.innerHTML = players.filter(p => !p.bankrupt).map(p => {
    const vis = getPlayerVisual(p);
    const isLeader = auc.hasBid && auc.leaderId === p.id;
    return `
      <div class="flex items-center justify-between bg-slate-900 px-2.5 py-1.5 rounded-lg border ${isLeader ? 'border-emerald-400' : 'border-slate-800'}">
        <span class="truncate font-bold text-slate-200 text-xs">${vis.icon} ${esc(p.name)}</span>
        <span class="font-black text-emerald-400 ml-1 text-xs">${fmt(p.money)}</span>
      </div>
    `;
  }).join("");

  document.getElementById("auctionHeader").style.background = tile.group ? GROUP_COLORS[tile.group] : "#d97706";
  document.getElementById("auctionPropName").textContent = auc.tileName;
  const baseRentInfo = tile.type === "prop" ? ` • Kira: ${fmt(tile.rent[0])}` : "";
  document.getElementById("auctionPropRealValue").textContent = `Gerçek Değer: ${fmt(tile.price)} • İpotek: ${fmt(tile.price / 2)}${baseRentInfo}`;

  document.getElementById("auctionCurrentBid").textContent = fmt(auc.currentBid);
  document.getElementById("auctionLeaderName").textContent = auc.hasBid ? `En Yüksek: ${auc.leaderName}` : "Henüz teklif verilmedi";

  const actionArea = document.getElementById("auctionActionArea");
  if (isSpectator) {
    actionArea.innerHTML = `<div class="text-sm font-bold text-purple-300 bg-purple-950/60 border border-purple-700 py-2.5 rounded-xl">👁️ İzleyici modundasın, açık artırmayı canlı takip ediyorsun.</div>`;
  } else if (amILeader) {
    actionArea.innerHTML = `<div class="text-sm font-black text-emerald-400 bg-emerald-950/60 border border-emerald-700 py-2.5 rounded-xl">✅ En yüksek teklif sende! Başka teklif gelmezse tapu senin.</div>`;
  } else if (me && !me.bankrupt && me.money >= nextBid) {
    actionArea.innerHTML = `<button id="placeBidBtn" class="w-full bg-emerald-600 hover:bg-emerald-500 active:scale-95 text-white font-black py-3 rounded-xl text-base shadow-lg">${auc.hasBid ? "+1.000 Artır" : "Açılış Teklifi Ver"} (${fmt(nextBid)})</button>`;
    document.getElementById("placeBidBtn").onclick = async () => {
      playSfx("coin");
      if (gameMode === "single") {
        const curr = roomState.auction;
        if (!curr || curr.leaderId === myId) return;
        const nb = curr.hasBid ? curr.currentBid + 1000 : curr.currentBid;
        await patchRoomState({
          auction: { ...curr, currentBid: nb, hasBid: true, leaderId: myId, leaderName: me.name, roundNum: (curr.roundNum || 1) + 1, endsAt: nowMs() + 10000 }
        });
      } else {
        await runTransaction(ref(db, `rooms/${currentRoom}/auction`), (current) => {
          if (!current || current.leaderId === myId) return current;
          const expectedNext = current.hasBid ? current.currentBid + 1000 : current.currentBid;
          if (me.money < expectedNext) return;
          return {
            ...current,
            currentBid: expectedNext,
            hasBid: true,
            leaderId: myId,
            leaderName: me.name,
            roundNum: (current.roundNum || 1) + 1,
            endsAt: nowMs() + 10000
          };
        });
      }
    };
  } else {
    actionArea.innerHTML = `<div class="text-sm font-bold text-red-400 py-2">Teklif vermek için bakiyen yetersiz.</div>`;
  }

  modal.classList.remove("hidden");

  auctionInterval = setInterval(async () => {
    if (!roomState || roomState.phase !== "auction" || !roomState.auction || isSinglePaused) {
      clearInterval(auctionInterval);
      return;
    }
    const currAuc = roomState.auction;
    const remMs = Math.max(0, currAuc.endsAt - nowMs());
    const rem = Math.ceil(remMs / 1000);
    document.getElementById("auctionTimerText").textContent = `${rem} sn`;

    // Botlar teklif verince 2 saniyeden uzun beklemez (remMs <= 8500 -> ilk 1.5 saniyede teklif verir)
    if (!isSpectator && roomState.hostId === getMyId() && remMs <= 8500 && remMs > 2000) {
      const roundKey = `${currAuc.tileId}_${currAuc.roundNum || 1}_${currAuc.currentBid}`;
      if (lastBotAuctionRoundKey !== roundKey) {
        lastBotAuctionRoundKey = roundKey;
        const prof = getBotProfile();
        const bots = players.filter(p => p.isBot && !p.bankrupt && p.id !== currAuc.leaderId);
        const bidAmt = currAuc.hasBid ? currAuc.currentBid + 1000 : currAuc.currentBid;
        const maxBotPrice = Math.floor(tile.price * prof.auctionMaxMult);

        if (bidAmt <= maxBotPrice) {
          const bidder = bots.find(b => b.money >= bidAmt + prof.buyBuffer);
          if (bidder) {
            playSfx("coin");
            if (gameMode === "single") {
              await patchRoomState({
                auction: {
                  ...currAuc,
                  currentBid: bidAmt,
                  hasBid: true,
                  leaderId: bidder.id,
                  leaderName: bidder.name,
                  roundNum: (currAuc.roundNum || 1) + 1,
                  endsAt: nowMs() + 10000
                }
              });
            } else {
              await runTransaction(ref(db, `rooms/${currentRoom}/auction`), (current) => {
                if (!current || current.leaderId === bidder.id) return current;
                const exp = current.hasBid ? current.currentBid + 1000 : current.currentBid;
                if (exp > maxBotPrice || bidder.money < exp + prof.buyBuffer) return current;
                return {
                  ...current,
                  currentBid: exp,
                  hasBid: true,
                  leaderId: bidder.id,
                  leaderName: bidder.name,
                  roundNum: (current.roundNum || 1) + 1,
                  endsAt: nowMs() + 10000
                };
              });
            }
          }
        }
      }
    }

    if (rem <= 0 && !isSpectator && roomState.hostId === getMyId()) {
      clearInterval(auctionInterval);
      const activePlayer = players[roomState.turnIndex % players.length];
      const updates = { auction: null };
      let logMsg = "";

      if (currAuc.hasBid && currAuc.leaderId) {
        const winner = roomState.players[currAuc.leaderId];
        if (winner && winner.money >= currAuc.currentBid) {
          const prevM = winner.money;
          const nextM = prevM - currAuc.currentBid;
          updates[`players/${winner.id}/money`] = nextM;
          updates[`properties/${currAuc.tileId}`] = { owner: winner.id, houses: 0, mortgaged: false };
          updates["lastTransfer"] = makeTransferObj(winner.name, "Açık Artırma", currAuc.currentBid, true);
          logMsg = `🔨 ${currAuc.tileName} açık artırmayla ${winner.name} oyuncusuna satıldı ${fmtBal(prevM, -currAuc.currentBid, nextM)}!`;
        } else {
          logMsg = `🔨 ${currAuc.tileName} için kazanan bakiyesi yetersiz kaldı, tapu bankada kaldı.`;
        }
      } else {
        logMsg = `🔨 ${currAuc.tileName} için teklif gelmedi, tapu bankada kaldı.`;
      }

      if (roomState.canRollAgain && activePlayer && !activePlayer.inJail && !activePlayer.bankrupt) {
        updates["phase"] = "roll";
        updates["turnEndsAt"] = nowMs() + TURN_DURATION_MS;
        updates["canRollAgain"] = false;
        updates["logs"] = pushLogs(roomState.logs, [logMsg, `🎲 ${activePlayer.name} çift zar hakkıyla tekrar zar atıyor.`]);
        await patchRoomState(updates);
      } else {
        updates["logs"] = pushLogs(roomState.logs, logMsg);
        await patchRoomState(updates);
        await advanceTurn([]);
      }
    }
  }, 400);
}

// Kodes İşlemleri
async function payJailBail(player) {
  if (player.money < 5000) return alert("Kefalet için 5.000 nakit gerekli!");
  playSfx("pay");
  const prevM = player.money;
  const nextM = prevM - 5000;
  const updates = {
    [`players/${player.id}/money`]: nextM,
    [`players/${player.id}/inJail`]: false,
    [`players/${player.id}/jailTurns`]: 0,
    lastTransfer: makeTransferObj(player.name, "Banka (Kefalet)", 5000, false),
    turnEndsAt: nowMs() + TURN_DURATION_MS,
    logs: pushLogs(roomState.logs, `🔓 ${player.name} kefalet ödeyerek Kodes'ten çıktı ${fmtBal(prevM, -5000, nextM)}.`)
  };
  if (roomState.settings?.parkingPool) {
    updates["parkingPoolAmount"] = (roomState.parkingPoolAmount || 0) + 5000;
  }
  await patchRoomState(updates);
}

async function useJailCard(player) {
  if ((player.jailCards || 0) <= 0) return;
  playSfx("coin");
  await patchRoomState({
    [`players/${player.id}/jailCards`]: player.jailCards - 1,
    [`players/${player.id}/inJail`]: false,
    [`players/${player.id}/jailTurns`]: 0,
    turnEndsAt: nowMs() + TURN_DURATION_MS,
    logs: pushLogs(roomState.logs, `🎟️ ${player.name} Ücretsiz Çıkış Kartı ile Kodes'ten çıktı.`)
  });
}

async function advanceTurn(extraLogs = []) {
  const players = getOrderedPlayers();
  const activeCount = players.filter(p => !p.bankrupt).length;

  if (activeCount <= 1) {
    const winner = players.find(p => !p.bankrupt);
    playSfx("win");
    await patchRoomState({
      phase: "ended",
      winnerId: winner ? winner.id : null,
      logs: pushLogs(roomState.logs, [...extraLogs, `🏆 OYUN BİTTİ! Şampiyon: ${winner ? winner.name : "Yok"}!`])
    });
    return;
  }

  let nextIdx = (roomState.turnIndex + 1) % players.length;
  let guard = 0;
  while (players[nextIdx].bankrupt && guard < players.length) {
    nextIdx = (nextIdx + 1) % players.length;
    guard++;
  }

  await patchRoomState({
    turnIndex: nextIdx,
    phase: "roll",
    pendingDebt: null,
    pendingLanding: null,
    turnEndsAt: nowMs() + TURN_DURATION_MS,
    doublesCount: 0,
    canRollAgain: false,
    logs: pushLogs(roomState.logs, [...extraLogs, `➡️ Sıra ${players[nextIdx].name} oyuncusuna geçti.`])
  });
}

// Akıllı Bot Yapay Zekası
async function runBotTurn(bot) {
  if (!roomState || roomState.phase === "ended" || roomState.phase === "auction" || roomState.phase === "moving" || roomState.pendingLanding) return;
  const prof = getBotProfile();
  const props = roomState.properties || {};

  // 1. Gelen takas teklifini sıra beklemeden anında değerlendir
  if (roomState.pendingTrade && roomState.pendingTrade.toId === bot.id) {
    const tr = roomState.pendingTrade;
    const offerIds = tr.offerTileIds || (tr.offerTileId !== undefined && tr.offerTileId !== null ? [tr.offerTileId] : []);
    const reqIds = tr.requestTileIds || (tr.requestTileId !== undefined && tr.requestTileId !== null ? [tr.requestTileId] : []);

    const calcTileValue = (tid, forPlayerId) => {
      const t = TILES[tid];
      if (!t) return 0;
      let val = t.price * (props[tid]?.mortgaged ? 0.5 : 1.0);
      const groupTiles = TILES.filter(gt => gt.group === t.group);
      const ownedInGroup = groupTiles.filter(gt => props[gt.id]?.owner === forPlayerId).length;
      if (ownedInGroup >= groupTiles.length - 1) val *= 1.35;
      return val;
    };

    const incomingVal = offerIds.reduce((s, id) => s + calcTileValue(id, bot.id), 0) + (tr.offerCash || 0);
    const outgoingVal = reqIds.reduce((s, id) => s + calcTileValue(id, bot.id), 0) + (tr.requestCash || 0);

    const breaksMonopoly = reqIds.some(id => {
      const g = TILES[id]?.group;
      return g && ownsFullGroup(bot.id, g, props);
    });

    const canAfford = bot.money >= (tr.requestCash || 0);
    const isFair = !breaksMonopoly && incomingVal >= outgoingVal * 0.92;

    if (canAfford && isFair) {
      await executeAcceptedTrade(tr);
    } else {
      const sig = tr.signature || `${tr.fromId}_${bot.id}_off_${offerIds.join("-") || "none"}_req_${reqIds.join("-") || "none"}`;
      await patchRoomState({
        pendingTrade: null,
        [`rejectedTrades/${sig}`]: true,
        logs: pushLogs(roomState.logs, `❌ ${bot.name}, ${tr.fromName} oyuncusunun takas teklifini adil bulmayıp reddetti.`)
      });
    }
    return;
  }

  // 2. Bot Borç Fazındaysa Nakit Toplamaya Çalışır
  if (roomState.phase === "debt") {
    const debt = roomState.pendingDebt;
    if (!debt) {
      await patchRoomState({ phase: "roll", turnEndsAt: nowMs() + TURN_DURATION_MS });
      return;
    }
    if (bot.money >= debt.amount) {
      await payPendingDebt(bot);
      return;
    }

    const botTiles = TILES.filter(t => props[t.id]?.owner === bot.id);

    const mortgageable = botTiles.find(t => !props[t.id].mortgaged && (props[t.id].houses || 0) === 0);
    if (mortgageable) {
      const val = mortgageable.price / 2;
      const nextM = bot.money + val;
      await patchRoomState({
        [`players/${bot.id}/money`]: nextM,
        [`properties/${mortgageable.id}/mortgaged`]: true,
        logs: pushLogs(roomState.logs, `🏦 ${bot.name} borç ödemek için ${mortgageable.name} tapusunu ipotek etti ${fmtBal(bot.money, val, nextM)}.`)
      });
      return;
    }

    const houseTile = botTiles.find(t => (props[t.id].houses || 0) > 0 && canSellEvenly(t, props));
    if (houseTile) {
      const val = houseTile.houseCost / 2;
      const nextM = bot.money + val;
      await patchRoomState({
        [`players/${bot.id}/money`]: nextM,
        [`properties/${houseTile.id}/houses`]: props[houseTile.id].houses - 1,
        logs: pushLogs(roomState.logs, `🏚️ ${bot.name} borç ödemek için ${houseTile.name} yapısını sattı ${fmtBal(bot.money, val, nextM)}.`)
      });
      return;
    }

    if (!roomState.pendingTrade && botTiles.length > 0) {
      const targetTile = botTiles[0];
      const askPrice = Math.round((targetTile.price * (props[targetTile.id].mortgaged ? 0.65 : 0.9)) / 1000) * 1000;
      const candidates = getOrderedPlayers().filter(p => p.id !== bot.id && !p.bankrupt && p.money >= askPrice);
      const rejectedMap = roomState.rejectedTrades || {};

      for (const cand of candidates) {
        const sig = `${bot.id}_${cand.id}_off_${targetTile.id}_req_none`;
        if (rejectedMap[sig]) continue;

        if (cand.isBot) {
          const candProf = getBotProfile();
          if (cand.money >= askPrice + candProf.buyBuffer * 0.5) {
            const botNext = bot.money + askPrice;
            const candNext = cand.money - askPrice;
            await patchRoomState({
              [`players/${bot.id}/money`]: botNext,
              [`players/${cand.id}/money`]: candNext,
              [`properties/${targetTile.id}/owner`]: cand.id,
              lastTransfer: makeTransferObj(cand.name, bot.name, askPrice, true),
              logs: pushLogs(roomState.logs, `🤝 ${cand.name}, sıkışan ${bot.name} oyuncusundan ${targetTile.name} tapusunu ${fmt(askPrice)} karşılığı satın aldı!`)
            });
            return;
          } else {
            await patchRoomState({ [`rejectedTrades/${sig}`]: true });
            return;
          }
        } else {
          await patchRoomState({
            pendingTrade: {
              fromId: bot.id,
              fromName: bot.name,
              toId: cand.id,
              toName: cand.name,
              offerTileIds: [targetTile.id],
              requestTileIds: [],
              offerCash: 0,
              requestCash: askPrice,
              signature: sig
            },
            logs: pushLogs(roomState.logs, `🤝 ${bot.name} nakit bulmak için ${cand.name} oyuncusuna ${targetTile.name} tapusunu (${fmt(askPrice)}) teklif etti.`)
          });
          return;
        }
      }
    }

    if (botTiles.length > 0) {
      const sellTile = botTiles[0];
      const bankPay = Math.round((sellTile.price * 0.6) / 1000) * 1000;
      const nextM = bot.money + bankPay;
      await patchRoomState({
        [`players/${bot.id}/money`]: nextM,
        [`properties/${sellTile.id}`]: null,
        logs: pushLogs(roomState.logs, `🏛️ ${bot.name}, ${sellTile.name} tapusunu bankaya %60 değerine (${fmt(bankPay)}) sattı ${fmtBal(bot.money, bankPay, nextM)}.`)
      });
      return;
    }

    await handlePlayerBankruptcy(bot, [`🏳️ ${bot.name} borcunu ödeyemedi ve iflas etti!`], {}, debt.creditorId || null);
    return;
  }

  if (roomState.phase === "roll") {
    const buildableTiles = TILES.filter(t =>
      t.type === "prop" &&
      props[t.id]?.owner === bot.id &&
      !props[t.id]?.mortgaged &&
      (props[t.id]?.houses || 0) < prof.maxHousesGoal &&
      ownsFullGroup(bot.id, t.group, props, true) &&
      canBuildEvenly(t, props)
    );
    if (buildableTiles.length > 0 && bot.money >= buildableTiles[0].houseCost + prof.buildBuffer) {
      const target = buildableTiles[0];
      const nextH = (props[target.id].houses || 0) + 1;
      const nextM = bot.money - target.houseCost;
      await patchRoomState({
        [`players/${bot.id}/money`]: nextM,
        [`properties/${target.id}/houses`]: nextH,
        logs: pushLogs(roomState.logs, `🏗️ ${bot.name}, ${target.name} üzerine ${nextH === 5 ? "Otel" : nextH + ". Ev"} dikti ${fmtBal(bot.money, -target.houseCost, nextM)}.`)
      });
      return;
    }

    const mortgagedTile = TILES.find(t => props[t.id]?.owner === bot.id && props[t.id]?.mortgaged);
    if (mortgagedTile) {
      const redeemCost = Math.round((mortgagedTile.price / 2) * 1.1);
      if (bot.money >= redeemCost + prof.buildBuffer) {
        const nextM = bot.money - redeemCost;
        await patchRoomState({
          [`players/${bot.id}/money`]: nextM,
          [`properties/${mortgagedTile.id}/mortgaged`]: false,
          logs: pushLogs(roomState.logs, `🔓 ${bot.name}, ${mortgagedTile.name} ipoteğini kaldırdı ${fmtBal(bot.money, -redeemCost, nextM)}.`)
        });
        return;
      }
    }

    if (!roomState.pendingTrade && Math.random() < prof.tradeOfferChance) {
      const tradeProposal = findSmartBotTrade(bot, props, prof);
      if (tradeProposal) {
        if (tradeProposal.targetPlayer.isBot) {
          const sig = tradeProposal.signature;
          const b1Next = bot.money - tradeProposal.offerCash + tradeProposal.requestCash;
          const b2Next = tradeProposal.targetPlayer.money + tradeProposal.offerCash - tradeProposal.requestCash;
          const trUpdates = {
            [`players/${bot.id}/money`]: b1Next,
            [`players/${tradeProposal.targetPlayer.id}/money`]: b2Next,
            [`rejectedTrades/${sig}`]: true
          };
          tradeProposal.offerTileIds.forEach(id => { trUpdates[`properties/${id}/owner`] = tradeProposal.targetPlayer.id; });
          tradeProposal.requestTileIds.forEach(id => { trUpdates[`properties/${id}/owner`] = bot.id; });

          const offNames = tradeProposal.offerTileIds.map(id => TILES[id].name).join(", ");
          const reqNames = tradeProposal.requestTileIds.map(id => TILES[id].name).join(", ");
          trUpdates["logs"] = pushLogs(
            roomState.logs,
            `🤝 Botlar Anlaştı! ${bot.name} (${offNames || fmt(tradeProposal.offerCash)}) ⇄ ${tradeProposal.targetPlayer.name} (${reqNames}${tradeProposal.requestCash ? " + " + fmt(tradeProposal.requestCash) : ""}) takası gerçekleşti!`
          );
          await patchRoomState(trUpdates);
          return;
        } else {
          await patchRoomState({
            pendingTrade: {
              fromId: bot.id,
              fromName: bot.name,
              toId: tradeProposal.targetPlayer.id,
              toName: tradeProposal.targetPlayer.name,
              offerTileIds: tradeProposal.offerTileIds,
              requestTileIds: tradeProposal.requestTileIds,
              offerCash: tradeProposal.offerCash,
              requestCash: tradeProposal.requestCash,
              signature: tradeProposal.signature
            },
            logs: pushLogs(roomState.logs, `🤝 ${bot.name}, ${tradeProposal.targetPlayer.name} oyuncusuna adil bir takas teklif etti.`)
          });
          return;
        }
      }
    }

    if (bot.inJail) {
      if (bot.jailCards > 0) { await useJailCard(bot); return; }
      if (bot.money >= 5000 + prof.buyBuffer) { await payJailBail(bot); return; }
    }
    await handleRollDice(bot);
  } else if (roomState.phase === "decision") {
    const tile = TILES[bot.pos];
    const isBuyable = ["prop", "station", "utility"].includes(tile.type) && !props[tile.id];
    if (isBuyable) {
      if (bot.money >= tile.price + prof.buyBuffer) await buyProperty(bot, tile);
      else await startAuction(tile);
    } else {
      await finishDecision(bot);
    }
  }
}

function findSmartBotTrade(bot, props, prof) {
  const rejectedMap = roomState.rejectedTrades || {};
  const otherPlayers = getOrderedPlayers().filter(p => p.id !== bot.id && !p.bankrupt);

  for (const group of GROUP_ORDER) {
    if (group === "station" || group === "utility") continue;
    const gTiles = TILES.filter(t => t.group === group);
    const botOwned = gTiles.filter(t => props[t.id]?.owner === bot.id);
    const missing = gTiles.filter(t => props[t.id]?.owner && props[t.id]?.owner !== bot.id && (props[t.id]?.houses || 0) === 0);

    if (botOwned.length >= 1 && missing.length === 1) {
      const targetTile = missing[0];
      const ownerId = props[targetTile.id].owner;
      const targetPlayer = otherPlayers.find(p => p.id === ownerId);
      if (!targetPlayer) continue;

      const botSpareTiles = TILES.filter(t => {
        const pd = props[t.id];
        if (!pd || pd.owner !== bot.id || (pd.houses || 0) > 0) return false;
        if (t.group === group) return false;
        return !ownsFullGroup(bot.id, t.group, props);
      });

      if (botSpareTiles.length > 0) {
        const spare = botSpareTiles[0];
        const sig = `${bot.id}_${targetPlayer.id}_off_${spare.id}_req_${targetTile.id}`;
        if (!rejectedMap[sig]) {
          const targetVal = Math.round(targetTile.price * 1.15);
          const spareVal = spare.price;
          const cashDiff = Math.max(0, Math.round((targetVal - spareVal) / 1000) * 1000);
          if (bot.money >= cashDiff + prof.buyBuffer) {
            return {
              targetPlayer,
              offerTileIds: [spare.id],
              requestTileIds: [targetTile.id],
              offerCash: cashDiff,
              requestCash: 0,
              signature: sig
            };
          }
        }
      }

      const sigCash = `${bot.id}_${targetPlayer.id}_off_none_req_${targetTile.id}`;
      if (!rejectedMap[sigCash]) {
        const fairCash = Math.round((targetTile.price * 1.25) / 1000) * 1000;
        if (bot.money >= fairCash + prof.buyBuffer) {
          return {
            targetPlayer,
            offerTileIds: [],
            requestTileIds: [targetTile.id],
            offerCash: fairCash,
            requestCash: 0,
            signature: sigCash
          };
        }
      }
    }
  }
  return null;
}

// Eski Versiyondaki Tapu Kartları Düzeni + Gruba Toplu +1 Ev Dik Seçeneği
function renderMyDeedsSection() {
  const myId = getMyId();
  const me = roomState.players?.[myId];
  const props = roomState.properties || {};
  const myTileIds = Object.keys(props).filter(tid => props[tid]?.owner === myId).map(Number);

  document.getElementById("myPropCountBadge").textContent = `${myTileIds.length} Tapu`;

  const redeemAllBtn = document.getElementById("redeemAllMortgagesBtn");
  const mortgagedTiles = myTileIds.map(id => TILES[id]).filter(t => props[t.id]?.mortgaged);
  if (mortgagedTiles.length > 0 && me && !me.bankrupt) {
    const totalRedeemCost = mortgagedTiles.reduce((sum, t) => sum + Math.round((t.price / 2) * 1.1), 0);
    redeemAllBtn.classList.remove("hidden");
    redeemAllBtn.textContent = `🔓 Tüm İpotekleri Çöz (${fmt(totalRedeemCost)})`;
    redeemAllBtn.disabled = me.money < totalRedeemCost;
    redeemAllBtn.className = me.money >= totalRedeemCost
      ? "bg-amber-600 hover:bg-amber-500 text-white font-black px-3 py-1 rounded-lg text-xs shadow"
      : "bg-slate-700 text-slate-400 font-bold px-3 py-1 rounded-lg text-xs opacity-60 cursor-not-allowed";

    redeemAllBtn.onclick = guarded(async () => {
      if (me.money < totalRedeemCost) return alert("Tüm ipotekleri kaldırmak için bakiyen yetersiz!");
      playSfx("coin");
      const prevM = me.money;
      const nextM = prevM - totalRedeemCost;
      const updates = { [`players/${myId}/money`]: nextM };
      mortgagedTiles.forEach(t => { updates[`properties/${t.id}/mortgaged`] = false; });
      updates["logs"] = pushLogs(roomState.logs, `🔓 ${me.name}, ${mortgagedTiles.length} tapunun ipoteğini topluca kaldırdı ${fmtBal(prevM, -totalRedeemCost, nextM)}.`);
      await patchRoomState(updates);
    });
  } else {
    redeemAllBtn.classList.add("hidden");
  }

  const container = document.getElementById("myDeedsGroupsContainer");
  container.innerHTML = "";

  if (myTileIds.length === 0) {
    container.innerHTML = `<div class="text-sm text-slate-400 bg-slate-900/70 border border-slate-800 rounded-xl p-4 text-center">Henüz satın alınmış bir tapu senedin yok.</div>`;
    return;
  }

  GROUP_ORDER.forEach(groupKey => {
    const ownedInGroup = TILES.filter(t => t.group === groupKey && myTileIds.includes(t.id));
    if (ownedInGroup.length === 0) return;

    const totalInGroup = TILES.filter(t => t.group === groupKey).length;
    const isFullSet = ownedInGroup.length === totalInGroup;
    const isOpen = expandedGroups[groupKey] !== false;

    const wrapper = document.createElement("div");
    wrapper.className = "bg-slate-900 border border-slate-700 rounded-xl overflow-hidden shadow";

    const header = document.createElement("div");
    header.className = "w-full flex items-center justify-between px-3 py-2.5 bg-slate-800/70";

    const leftBtn = document.createElement("button");
    leftBtn.type = "button";
    leftBtn.className = "flex items-center gap-2 text-left flex-1 min-w-0";
    leftBtn.innerHTML = `
      <span class="w-4 h-4 rounded-sm border border-white/70 shrink-0" style="background:${GROUP_COLORS[groupKey]}"></span>
      <span class="text-sm font-black text-white truncate">${GROUP_LABELS[groupKey]}</span>
      <span class="text-xs font-extrabold px-1.5 py-0.5 rounded ${isFullSet ? 'bg-emerald-700 text-white' : 'bg-slate-700 text-slate-200'}">${ownedInGroup.length}/${totalInGroup}</span>
    `;
    leftBtn.onclick = () => {
      expandedGroups[groupKey] = !isOpen;
      renderMyDeedsSection();
    };
    header.appendChild(leftBtn);

    // Eski Versiyondaki Tüm Arsalara +1 Ev Dik Seçeneği
    if (groupKey !== "station" && groupKey !== "utility" && ownsFullGroup(myId, groupKey, props, true)) {
      const minH = Math.min(...ownedInGroup.map(t => props[t.id]?.houses || 0));
      const maxH = Math.max(...ownedInGroup.map(t => props[t.id]?.houses || 0));
      const allEqual = minH === maxH;
      const stock = getRemainingBankStock(props);
      const canBuildAll = maxH < 5 && (
        (allEqual && (minH === 4 ? stock.hotelsLeft >= ownedInGroup.length : stock.housesLeft >= ownedInGroup.length)) ||
        (!allEqual && ownedInGroup.filter(t => (props[t.id]?.houses || 0) === minH).length <= (minH === 4 ? stock.hotelsLeft : stock.housesLeft))
      );

      if (canBuildAll) {
        const targetTiles = allEqual ? ownedInGroup : ownedInGroup.filter(t => (props[t.id]?.houses || 0) === minH);
        const totalBuildCost = targetTiles.reduce((s, t) => s + t.houseCost, 0);
        const buildAllBtn = document.createElement("button");
        buildAllBtn.type = "button";
        buildAllBtn.disabled = !me || me.money < totalBuildCost;
        buildAllBtn.className = (me && me.money >= totalBuildCost)
          ? "bg-emerald-600 hover:bg-emerald-500 active:scale-95 text-white font-black px-2.5 py-1 rounded-lg text-xs mr-2 shrink-0 shadow"
          : "bg-slate-700 text-slate-400 font-bold px-2.5 py-1 rounded-lg text-xs mr-2 shrink-0 opacity-60 cursor-not-allowed";
        buildAllBtn.textContent = `+1 Ev Dik (${fmt(totalBuildCost)})`;
        buildAllBtn.onclick = guarded(async (e) => {
          e.stopPropagation();
          if (!me || me.money < totalBuildCost) return;
          playSfx("coin");
          const prevM = me.money;
          const nextM = prevM - totalBuildCost;
          const updates = { [`players/${myId}/money`]: nextM };
          targetTiles.forEach(t => {
            updates[`properties/${t.id}/houses`] = (props[t.id]?.houses || 0) + 1;
          });
          const nextLevel = minH + 1;
          updates["logs"] = pushLogs(
            roomState.logs,
            `🏘️ ${me.name}, ${GROUP_LABELS[groupKey]} grubundaki arsalara toplu +1 ${nextLevel === 5 ? "Otel" : "Ev"} dikti ${fmtBal(prevM, -totalBuildCost, nextM)}.`
          );
          await patchRoomState(updates);
        });
        header.appendChild(buildAllBtn);
      }
    }

    const arrowBtn = document.createElement("button");
    arrowBtn.type = "button";
    arrowBtn.className = "text-xs font-black text-slate-300 px-1.5";
    arrowBtn.textContent = isOpen ? "▲" : "▼";
    arrowBtn.onclick = () => {
      expandedGroups[groupKey] = !isOpen;
      renderMyDeedsSection();
    };
    header.appendChild(arrowBtn);
    wrapper.appendChild(header);

    if (isOpen) {
      const body = document.createElement("div");
      body.className = "p-2.5 grid grid-cols-1 sm:grid-cols-2 gap-2.5 border-t border-slate-800 bg-slate-950/50";

      ownedInGroup.forEach(tile => {
        const pData = props[tile.id];
        const card = document.createElement("div");
        card.className = "bg-slate-100 text-slate-900 border-2 border-slate-300 rounded-xl overflow-hidden shadow-md flex flex-col justify-between";

        const headerColor = tile.group ? GROUP_COLORS[tile.group] : "#334155";
        const statusBadge = pData.mortgaged
          ? `<span class="text-xs font-black bg-red-600 text-white px-2 py-0.5 rounded">İPOTEKLİ</span>`
          : (pData.houses === 5
              ? `<span class="text-xs font-black bg-amber-500 text-slate-950 px-2 py-0.5 rounded">1🏨 Otel</span>`
              : (pData.houses > 0
                  ? `<span class="text-xs font-black bg-emerald-600 text-white px-2 py-0.5 rounded">${pData.houses}🏠 Ev</span>`
                  : `<span class="text-xs font-extrabold bg-slate-200 text-slate-700 px-2 py-0.5 rounded">Arsa</span>`));

        const currentRent = pData.mortgaged ? 0 : calculateRent(tile, pData, props, 7);
        const rentDetailsHTML = tile.type === "prop"
          ? `
            <div class="flex justify-between text-xs font-bold text-slate-700"><span>Güncel Kira:</span><b class="text-slate-950">${fmt(currentRent)}</b></div>
            <div class="flex justify-between text-xs text-slate-600"><span>1-4 Ev Kirası:</span><span>${fmt(tile.rent[1])} - ${fmt(tile.rent[4])}</span></div>
            <div class="flex justify-between text-xs font-bold text-amber-700"><span>Otel Kirası:</span><span>${fmt(tile.rent[5])}</span></div>
            <div class="flex justify-between text-xs text-slate-600"><span>Ev/Otel Maliyeti:</span><b>${fmt(tile.houseCost)}</b></div>
          `
          : `
            <div class="flex justify-between text-xs font-bold text-slate-700"><span>Tapu Değeri:</span><b class="text-slate-950">${fmt(tile.price)}</b></div>
            <div class="flex justify-between text-xs text-slate-600"><span>İpotek Değeri:</span><b>${fmt(tile.price / 2)}</b></div>
          `;

        card.innerHTML = `
          <div>
            <div class="px-3 py-2 text-white font-black text-sm flex items-center justify-between" style="background:${headerColor}">
              <span class="truncate drop-shadow">${esc(tile.name)}</span>
              ${statusBadge}
            </div>
            <div class="p-2.5 space-y-1">
              ${rentDetailsHTML}
            </div>
          </div>
          <div class="px-2.5 pb-2.5 pt-1 flex flex-wrap gap-1.5 border-t border-slate-200 bg-slate-50 action-row"></div>
        `;

        const actionRow = card.querySelector(".action-row");
        const canBuild = tile.type === "prop" && !pData.mortgaged && ownsFullGroup(myId, tile.group, props, true) && canBuildEvenly(tile, props) && me.money >= tile.houseCost;
        if (canBuild) {
          const bLabel = (pData.houses || 0) === 4 ? `+ Otel (${fmt(tile.houseCost)})` : `+ Ev (${fmt(tile.houseCost)})`;
          actionRow.appendChild(smallCardBtn(bLabel, "bg-emerald-600", async () => {
            playSfx("coin");
            const prevM = me.money;
            const nextM = prevM - tile.houseCost;
            const nextH = (pData.houses || 0) + 1;
            await patchRoomState({
              [`players/${myId}/money`]: nextM,
              [`properties/${tile.id}/houses`]: nextH,
              logs: pushLogs(roomState.logs, `🏗️ ${me.name}, ${tile.name} üzerine ${nextH === 5 ? "Otel" : nextH + ". Ev"} inşa etti ${fmtBal(prevM, -tile.houseCost, nextM)}.`)
            });
          }));
        }

        if (tile.type === "prop" && canSellEvenly(tile, props)) {
          const sellGain = tile.houseCost / 2;
          actionRow.appendChild(smallCardBtn(`Yapı Sat (+${fmt(sellGain)})`, "bg-amber-600", async () => {
            playSfx("pay");
            const prevM = me.money;
            const nextM = prevM + sellGain;
            await patchRoomState({
              [`players/${myId}/money`]: nextM,
              [`properties/${tile.id}/houses`]: pData.houses - 1,
              logs: pushLogs(roomState.logs, `🏚️ ${me.name}, ${tile.name} yapısını sattı ${fmtBal(prevM, sellGain, nextM)}.`)
            });
          }));
        }

        const groupHasAnyHouses = TILES.filter(t => t.group === tile.group).some(t => (props[t.id]?.houses || 0) > 0);
        if (!pData.mortgaged && !groupHasAnyHouses) {
          const mortVal = tile.price / 2;
          actionRow.appendChild(smallCardBtn(`İpotek (+${fmt(mortVal)})`, "bg-rose-700", async () => {
            playSfx("pay");
            const prevM = me.money;
            const nextM = prevM + mortVal;
            await patchRoomState({
              [`players/${myId}/money`]: nextM,
              [`properties/${tile.id}/mortgaged`]: true,
              logs: pushLogs(roomState.logs, `🏦 ${me.name}, ${tile.name} tapusunu ipotek etti ${fmtBal(prevM, mortVal, nextM)}.`)
            });
          }));
        } else if (pData.mortgaged) {
          const unmortCost = Math.round((tile.price / 2) * 1.1);
          if (me.money >= unmortCost) {
            actionRow.appendChild(smallCardBtn(`İpotek Çöz (-${fmt(unmortCost)})`, "bg-sky-600", async () => {
              playSfx("coin");
              const prevM = me.money;
              const nextM = prevM - unmortCost;
              await patchRoomState({
                [`players/${myId}/money`]: nextM,
                [`properties/${tile.id}/mortgaged`]: false,
                logs: pushLogs(roomState.logs, `🔓 ${me.name}, ${tile.name} ipoteğini kaldırdı ${fmtBal(prevM, -unmortCost, nextM)}.`)
              });
            }));
          }
        }

        if (!groupHasAnyHouses) {
          const bankSellGain = Math.round((tile.price * 0.6) / 1000) * 1000;
          actionRow.appendChild(smallCardBtn(`Bankaya Sat (+${fmt(bankSellGain)})`, "bg-slate-700", async () => {
            if (!confirm(`${tile.name} tapusunu bankaya %60 değerine (${fmt(bankSellGain)}) satmak istiyor musunuz?`)) return;
            playSfx("pay");
            const prevM = me.money;
            const nextM = prevM + bankSellGain;
            await patchRoomState({
              [`players/${myId}/money`]: nextM,
              [`properties/${tile.id}`]: null,
              logs: pushLogs(roomState.logs, `🏛️ ${me.name}, ${tile.name} tapusunu bankaya %60 değerine sattı ${fmtBal(prevM, bankSellGain, nextM)}.`)
            });
          }));
        }

        body.appendChild(card);
      });
      wrapper.appendChild(body);
    }
    container.appendChild(wrapper);
  });
}

function smallCardBtn(text, bg, fn) {
  const b = document.createElement("button");
  b.className = `${bg} hover:brightness-110 active:scale-95 text-white font-extrabold px-2.5 py-1 rounded-lg text-xs`;
  b.textContent = text;
  b.onclick = guarded(fn);
  return b;
}

// Çoklu Tapu + Nakit Takas Sistemi
document.getElementById("openTradeBtn").onclick = () => {
  if (isSpectator) return;
  const myId = getMyId();
  const players = getOrderedPlayers().filter(p => p.id !== myId && !p.bankrupt);
  if (players.length === 0) return alert("Takas yapılacak aktif oyuncu yok.");

  const props = roomState.properties || {};
  const myProps = TILES.filter(t => props[t.id]?.owner === myId && (props[t.id]?.houses || 0) === 0);
  const body = document.getElementById("tradeModalBody");

  body.innerHTML = `
    <div>
      <label class="block font-bold text-slate-300 mb-1 text-sm">1. Hedef Oyuncuyu Seç:</label>
      <select id="tradeTargetSelect" class="w-full bg-slate-900 border border-slate-700 rounded-lg p-2.5 text-white font-bold text-sm">
        ${players.map(p => `<option value="${p.id}">${esc(p.name)} (Nakit: ${fmt(p.money)})</option>`).join("")}
      </select>
    </div>

    <div class="grid grid-cols-2 gap-2">
      <div class="bg-slate-900 p-2.5 rounded-xl border border-slate-700">
        <div class="font-black text-emerald-400 mb-1.5 text-xs">Senin Vereceğin Tapular:</div>
        <div id="myTradePropsList" class="space-y-1 max-h-36 overflow-y-auto">
          ${myProps.length === 0 ? `<div class="text-slate-500 text-xs">Tapu yok</div>` : myProps.map(t => `
            <label class="flex items-center gap-1.5 text-xs bg-slate-800 px-2 py-1.5 rounded cursor-pointer">
              <input type="checkbox" name="offerProp" value="${t.id}" class="accent-emerald-500">
              <span class="truncate">${esc(t.name)}${props[t.id]?.mortgaged ? " (İpotekli)" : ""}</span>
            </label>
          `).join("")}
        </div>
      </div>

      <div class="bg-slate-900 p-2.5 rounded-xl border border-slate-700">
        <div class="font-black text-amber-400 mb-1.5 text-xs">Karşıdan İstediğin Tapular:</div>
        <div id="targetTradePropsList" class="space-y-1 max-h-36 overflow-y-auto"></div>
      </div>
    </div>

    <div class="grid grid-cols-2 gap-2">
      <div>
        <label class="block font-bold text-slate-300 mb-1 text-xs">Vereceğin Nakit:</label>
        <input id="tradeOfferCash" type="number" min="0" step="1000" value="0" class="w-full bg-slate-900 border border-slate-700 rounded-lg p-2 text-white font-bold text-sm">
      </div>
      <div>
        <label class="block font-bold text-slate-300 mb-1 text-xs">İstediğin Nakit:</label>
        <input id="tradeReqCash" type="number" min="0" step="1000" value="0" class="w-full bg-slate-900 border border-slate-700 rounded-lg p-2 text-white font-bold text-sm">
      </div>
    </div>
    <button id="sendTradeBtn" class="w-full bg-indigo-600 hover:bg-indigo-500 text-white font-black py-3 rounded-xl text-sm">Teklifi Gönder</button>
  `;

  const targetSel = document.getElementById("tradeTargetSelect");
  const refreshTargetProps = () => {
    const tid = targetSel.value;
    const tProps = TILES.filter(t => props[t.id]?.owner === tid && (props[t.id]?.houses || 0) === 0);
    const listBox = document.getElementById("targetTradePropsList");
    listBox.innerHTML = tProps.length === 0
      ? `<div class="text-slate-500 text-xs">Tapu yok</div>`
      : tProps.map(t => `
          <label class="flex items-center gap-1.5 text-xs bg-slate-800 px-2 py-1.5 rounded cursor-pointer">
            <input type="checkbox" name="reqProp" value="${t.id}" class="accent-amber-500">
            <span class="truncate">${esc(t.name)}${props[t.id]?.mortgaged ? " (İpotekli)" : ""}</span>
          </label>
        `).join("");
  };
  targetSel.onchange = refreshTargetProps;
  refreshTargetProps();

  document.getElementById("sendTradeBtn").onclick = async () => {
    const me = roomState.players[myId];
    const target = roomState.players[targetSel.value];
    const offerTileIds = [...document.querySelectorAll('input[name="offerProp"]:checked')].map(el => parseInt(el.value));
    const requestTileIds = [...document.querySelectorAll('input[name="reqProp"]:checked')].map(el => parseInt(el.value));
    const offerCash = Math.max(0, parseInt(document.getElementById("tradeOfferCash").value) || 0);
    const requestCash = Math.max(0, parseInt(document.getElementById("tradeReqCash").value) || 0);

    if (offerCash > me.money) return alert("Yetersiz nakit!");
    if (offerTileIds.length === 0 && requestTileIds.length === 0 && offerCash === 0 && requestCash === 0) {
      return alert("En az bir tapu veya nakit tutarı seçmelisiniz.");
    }

    const sig = `${myId}_${target.id}_off_${offerTileIds.join("-") || "none"}_req_${requestTileIds.join("-") || "none"}`;

    await patchRoomState({
      pendingTrade: {
        fromId: myId,
        fromName: me.name,
        toId: target.id,
        toName: target.name,
        offerTileIds,
        requestTileIds,
        offerCash,
        requestCash,
        signature: sig
      },
      logs: pushLogs(roomState.logs, `🤝 ${me.name}, ${target.name} oyuncusuna takas teklifi gönderdi.`)
    });
    closeModal("tradeModal");
  };

  document.getElementById("tradeModal").classList.remove("hidden");
};

function handleIncomingTrade() {
  const modal = document.getElementById("incomingTradeModal");
  const myId = getMyId();
  const tr = roomState.pendingTrade;
  if (!tr || tr.toId !== myId) {
    modal.classList.add("hidden");
    return;
  }

  const props = roomState.properties || {};
  const offerIds = tr.offerTileIds || (tr.offerTileId !== undefined && tr.offerTileId !== null ? [tr.offerTileId] : []);
  const reqIds = tr.requestTileIds || (tr.requestTileId !== undefined && tr.requestTileId !== null ? [tr.requestTileId] : []);

  const formatTileNames = (ids) => ids.length
    ? ids.map(id => `${esc(TILES[id]?.name)}${props[id]?.mortgaged ? " (İpotekli)" : ""}`).join(", ")
    : "Tapu Yok";

  document.getElementById("incomingTradeDetails").innerHTML = `
    <div class="text-sm"><b class="text-white">${esc(tr.fromName)}</b> seninle takas yapmak istiyor:</div>
    <div class="text-emerald-400 text-sm"><b>Sana Vereceği:</b> ${formatTileNames(offerIds)} + ${fmt(tr.offerCash)} Nakit</div>
    <div class="text-amber-400 text-sm"><b>Senden İstediği:</b> ${formatTileNames(reqIds)} + ${fmt(tr.requestCash)} Nakit</div>
  `;

  document.getElementById("acceptTradeBtn").onclick = guarded(() => executeAcceptedTrade(tr));
  document.getElementById("rejectTradeBtn").onclick = guarded(async () => {
    const sig = tr.signature || `${tr.fromId}_${myId}_off_${offerIds.join("-") || "none"}_req_${reqIds.join("-") || "none"}`;
    await patchRoomState({
      pendingTrade: null,
      [`rejectedTrades/${sig}`]: true,
      logs: pushLogs(roomState.logs, `❌ ${tr.toName}, ${tr.fromName} oyuncusunun takas teklifini reddetti.`)
    });
  });

  modal.classList.remove("hidden");
}

async function executeAcceptedTrade(tr) {
  const fromP = roomState.players[tr.fromId];
  const toP = roomState.players[tr.toId];
  if (!fromP || !toP || fromP.money < (tr.offerCash || 0) || toP.money < (tr.requestCash || 0)) {
    await patchRoomState({ pendingTrade: null });
    return;
  }
  playSfx("coin");

  const offerIds = tr.offerTileIds || (tr.offerTileId !== undefined && tr.offerTileId !== null ? [tr.offerTileId] : []);
  const reqIds = tr.requestTileIds || (tr.requestTileId !== undefined && tr.requestTileId !== null ? [tr.requestTileId] : []);

  const fromPrev = fromP.money;
  const toPrev = toP.money;
  const fromNext = fromPrev - (tr.offerCash || 0) + (tr.requestCash || 0);
  const toNext = toPrev + (tr.offerCash || 0) - (tr.requestCash || 0);

  const updates = {
    pendingTrade: null,
    [`players/${fromP.id}/money`]: fromNext,
    [`players/${toP.id}/money`]: toNext,
    logs: pushLogs(roomState.logs, `✅ ${fromP.name} ve ${toP.name} arasındaki takas anlaşması tamamlandı!`)
  };
  offerIds.forEach(id => { updates[`properties/${id}/owner`] = toP.id; });
  reqIds.forEach(id => { updates[`properties/${id}/owner`] = fromP.id; });
  await patchRoomState(updates);
}

// GERÇEKÇİ İFLAS
async function handlePlayerBankruptcy(player, extraLogs = [], extraUpdates = {}, creditorId = null) {
  playSfx("alert");
  const props = roomState.properties || {};
  const updates = { ...extraUpdates, [`players/${player.id}/bankrupt`]: true, [`players/${player.id}/money`]: 0, pendingDebt: null };
  const playerCash = Math.max(0, player.money);
  const creditor = creditorId ? roomState.players?.[creditorId] : null;
  let inheritLog = "";

  if (creditor && !creditor.bankrupt) {
    const credPrev = creditor.money;
    const credNext = credPrev + playerCash;
    updates[`players/${creditor.id}/money`] = credNext;
    let transferredCount = 0;

    Object.keys(props).forEach(tid => {
      if (props[tid]?.owner === player.id) {
        updates[`properties/${tid}/owner`] = creditor.id;
        updates[`properties/${tid}/houses`] = 0;
        updates[`properties/${tid}/mortgaged`] = true;
        transferredCount++;
      }
    });

    if (playerCash > 0) {
      updates["lastTransfer"] = makeTransferObj(`${player.name} (İflas)`, creditor.name, playerCash, true);
    }
    inheritLog = `🏛️ ${player.name} kasasındaki mevcut ${fmt(playerCash)} nakdi ${fmtBal(credPrev, playerCash, credNext)} ve ${transferredCount} tapusunu (ipotekli olarak) alacaklı ${creditor.name} oyuncusuna devretti.`;
  } else {
    Object.keys(props).forEach(tid => {
      if (props[tid]?.owner === player.id) updates[`properties/${tid}`] = null;
    });
    inheritLog = `🏛️ ${player.name} tüm mülklerini bankaya iade ederek oyundan çekildi.`;
  }

  const allLogs = [...extraLogs, inheritLog];
  const players = getOrderedPlayers().map(p => p.id === player.id ? { ...p, bankrupt: true } : p);
  const alive = players.filter(p => !p.bankrupt);

  if (alive.length <= 1) {
    const winner = alive[0];
    playSfx("win");
    updates["phase"] = "ended";
    updates["winnerId"] = winner ? winner.id : null;
    updates["logs"] = pushLogs(roomState.logs, [...allLogs, `🏆 OYUN BİTTİ! Şampiyon: ${winner ? winner.name : "Yok"}!`]);
    await patchRoomState(updates);
    return;
  }

  await patchRoomState(updates);
  const activePlayer = getOrderedPlayers()[roomState.turnIndex % getOrderedPlayers().length];
  if (activePlayer && activePlayer.id === player.id) {
    await advanceTurn(allLogs);
  } else if (allLogs.length > 0) {
    await patchRoomState({ logs: pushLogs(roomState.logs, allLogs) });
  }
}

document.getElementById("bankruptBtn").onclick = async () => {
  if (isSpectator) return;
  const myId = getMyId();
  const me = roomState.players?.[myId];
  if (!me || me.bankrupt) return;
  if (!confirm("İflas edip oyundan çekilmek istediğinize emin misiniz?")) return;
  const debtCreditor = (roomState.phase === "debt" && roomState.pendingDebt?.creditorId) ? roomState.pendingDebt.creditorId : null;
  await handlePlayerBankruptcy(me, [`🏳️ ${me.name} iflas etti ve oyundan çekildi!`], {}, debtCreditor);
};

// KİRA ISI HARİTASI & İSTATİSTİK MODALI
document.getElementById("openHeatmapBtn").onclick = () => {
  if (!roomState) return;
  const stats = roomState.tileStats || {};
  const props = roomState.properties || {};
  const players = roomState.players || {};

  const enriched = TILES.map(t => ({
    ...t,
    visits: stats[t.id]?.visits || 0,
    rentTotal: stats[t.id]?.rentTotal || 0,
    ownerId: props[t.id]?.owner || null
  }));

  const topRentTiles = [...enriched].filter(t => t.rentTotal > 0).sort((a, b) => b.rentTotal - a.rentTotal).slice(0, 8);
  const topVisitedTiles = [...enriched].filter(t => t.visits > 0).sort((a, b) => b.visits - a.visits).slice(0, 8);
  const maxRent = topRentTiles[0]?.rentTotal || 1;
  const maxVisits = topVisitedTiles[0]?.visits || 1;

  const body = document.getElementById("heatmapBody");
  body.innerHTML = `
    <div class="bg-slate-900 border border-slate-700 rounded-xl p-3 space-y-2">
      <div class="font-black text-emerald-400 text-sm uppercase">💰 En Çok Kira Kazandıran Mülkler</div>
      ${topRentTiles.length === 0 ? `<div class="text-slate-400 text-xs">Henüz kira tahsilatı gerçekleşmedi.</div>` : topRentTiles.map((t, i) => {
        const pct = Math.max(8, Math.round((t.rentTotal / maxRent) * 100));
        const ownerName = t.ownerId && players[t.ownerId] ? players[t.ownerId].name : "Banka";
        return `
          <div class="space-y-1">
            <div class="flex justify-between text-xs font-bold">
              <span>${i + 1}. ${esc(t.name)} <span class="text-slate-400">(${esc(ownerName)})</span></span>
              <span class="text-emerald-400 font-black">${fmt(t.rentTotal)}</span>
            </div>
            <div class="w-full h-2 bg-slate-800 rounded-full overflow-hidden">
              <div class="h-full bg-gradient-to-r from-amber-500 to-rose-500" style="width:${pct}%"></div>
            </div>
          </div>
        `;
      }).join("")}
    </div>

    <div class="bg-slate-900 border border-slate-700 rounded-xl p-3 space-y-2">
      <div class="font-black text-sky-400 text-sm uppercase">👣 En Çok Ziyaret Edilen Kareler (Isı Haritası)</div>
      ${topVisitedTiles.length === 0 ? `<div class="text-slate-400 text-xs">Henüz hamle yapılmadı.</div>` : topVisitedTiles.map((t, i) => {
        const pct = Math.max(8, Math.round((t.visits / maxVisits) * 100));
        return `
          <div class="space-y-1">
            <div class="flex justify-between text-xs font-bold">
              <span>${i + 1}. ${esc(t.name)}</span>
              <span class="text-sky-300 font-black">${t.visits} Kez</span>
            </div>
            <div class="w-full h-2 bg-slate-800 rounded-full overflow-hidden">
              <div class="h-full bg-gradient-to-r from-sky-500 to-indigo-500" style="width:${pct}%"></div>
            </div>
          </div>
        `;
      }).join("")}
    </div>
  `;
  document.getElementById("heatmapModal").classList.remove("hidden");
};

// Rekorlar ve Oyun Sonu
document.getElementById("openRecordsBtn").onclick = async () => {
  const modal = document.getElementById("recordsModal");
  const body = document.getElementById("recordsBody");
  body.innerHTML = "Yükleniyor...";
  modal.classList.remove("hidden");
  try {
    const snap = await get(ref(db, "records"));
    const data = snap.val();
    if (!data) {
      body.innerHTML = `<div class="text-center py-4 text-slate-400 text-sm">Henüz kaydedilmiş bir maç rekoru yok. İlk şampiyon sen ol!</div>`;
      return;
    }
    const entries = Object.values(data).sort((a, b) => (b.wins || 0) - (a.wins || 0)).slice(0, 8);
    body.innerHTML = entries.map((r, i) => `
      <div class="flex items-center justify-between bg-slate-900 p-2.5 rounded-xl border border-slate-700">
        <div>
          <div class="font-black text-white text-sm">${i === 0 ? "👑" : `#${i + 1}`} ${esc(r.name)}</div>
          <div class="text-xs text-slate-400">En Yüksek Servet: ${fmt(r.maxNetWorth)}</div>
        </div>
        <div class="text-right">
          <div class="text-sm font-black text-amber-400">${r.wins} Galibiyet</div>
        </div>
      </div>
    `).join("");
  } catch (e) {
    body.innerHTML = `<div class="text-red-400 text-sm">Rekorlar yüklenemedi.</div>`;
  }
};

async function handleGameOverScreen(players) {
  const modal = document.getElementById("gameOverModal");
  if (roomState.phase !== "ended") {
    modal.classList.add("hidden");
    return;
  }

  localStorage.removeItem(SINGLE_SAVE_KEY);
  const props = roomState.properties || {};
  const stats = players.map(p => {
    const ownedTiles = TILES.filter(t => props[t.id]?.owner === p.id);
    const propVal = ownedTiles.reduce((sum, t) => sum + t.price + ((props[t.id]?.houses || 0) * (t.houseCost || 0)), 0);
    return { ...p, propCount: ownedTiles.length, netWorth: p.money + propVal };
  }).sort((a, b) => b.netWorth - a.netWorth);

  const winner = players.find(p => p.id === roomState.winnerId) || stats[0];
  document.getElementById("winnerSubtitle").textContent = `Şampiyon: ${winner ? winner.name : "-"}`;
  document.getElementById("gameOverStatsList").innerHTML = stats.map((s, i) => `
    <div class="flex items-center justify-between bg-slate-900 p-2.5 rounded-xl border ${i === 0 ? 'border-amber-400' : 'border-slate-700'}">
      <div>
        <div class="font-black text-white text-sm">${i === 0 ? "🥇" : `#${i + 1}`} ${esc(s.name)} ${s.bankrupt ? "(İflas)" : ""}</div>
        <div class="text-xs text-slate-400">Tapu: ${s.propCount} • Kira Geliri: ${fmt(s.rentEarned || 0)}</div>
      </div>
      <div class="text-right">
        <div class="text-sm font-black text-emerald-400">${fmt(s.netWorth)}</div>
        <div class="text-[11px] text-slate-400">Net Servet</div>
      </div>
    </div>
  `).join("");

  modal.classList.remove("hidden");

  if (!gameOverRecorded && winner && !winner.isBot && !isSpectator && winner.id === getMyId()) {
    gameOverRecorded = true;
    const winStat = stats.find(s => s.id === winner.id);
    try {
      await runTransaction(ref(db, `records/${winner.id}`), (curr) => {
        if (!curr) return { name: winner.name, wins: 1, maxNetWorth: winStat?.netWorth || winner.money };
        return {
          name: winner.name,
          wins: (curr.wins || 0) + 1,
          maxNetWorth: Math.max(curr.maxNetWorth || 0, winStat?.netWorth || 0)
        };
      });
    } catch (_) {}
  }
}

function handleSharedCardPopup() {
  const card = roomState.lastCard;
  if (card && card.id !== lastShownCardId) {
    lastShownCardId = card.id;
    playSfx("card");
    const frame = document.getElementById("cardOuterFrame");
    const typeEl = document.getElementById("cardModalType");
    if (card.isChance) {
      frame.className = "bg-amber-50 text-slate-900 border-4 border-orange-500 rounded-2xl w-full max-w-[360px] min-h-[235px] p-5 flex flex-col justify-between shadow-2xl relative";
      typeEl.className = "text-lg font-black uppercase tracking-widest text-orange-600 mt-1";
    } else {
      frame.className = "bg-sky-50 text-slate-900 border-4 border-sky-600 rounded-2xl w-full max-w-[360px] min-h-[235px] p-5 flex flex-col justify-between shadow-2xl relative";
      typeEl.className = "text-lg font-black uppercase tracking-widest text-sky-700 mt-1";
    }
    document.getElementById("cardModalDrawer").textContent = `${card.drawer} kart çekti`;
    typeEl.textContent = card.title;
    document.getElementById("cardModalText").textContent = card.text;
    document.getElementById("cardModal").classList.remove("hidden");
  }
}

function handleTransferToast() {
  const tr = roomState.lastTransfer;
  if (tr && tr.id !== lastTransferId) {
    lastTransferId = tr.id;
    playSfx(tr.positive ? "coin" : "pay");
    const boardCenter = document.querySelector(".board-center");
    if (boardCenter) {
      const el = document.createElement("div");
      el.className = `transfer-toast px-3.5 py-1.5 rounded-full font-black text-xs sm:text-sm shadow-xl border border-white/80 whitespace-nowrap ${tr.positive ? 'bg-emerald-600 text-white' : 'bg-rose-600 text-white'}`;
      el.textContent = tr.text;
      boardCenter.appendChild(el);
      setTimeout(() => el.remove(), 2400);
    }
  }
}

window.dismissCardModal = () => {
  document.getElementById("cardModal").classList.add("hidden");
};

function showTileDetails(tile) {
  const header = document.getElementById("tileModalHeader");
  const body = document.getElementById("tileModalBody");
  header.style.background = tile.group ? GROUP_COLORS[tile.group] : "#334155";
  header.textContent = tile.name;

  if (tile.type === "prop") {
    body.innerHTML = `
      <div class="flex justify-between text-sm"><span>Tapu Fiyatı:</span><b>${fmt(tile.price)}</b></div>
      <div class="flex justify-between text-sm"><span>Arsa Kirası:</span><b>${fmt(tile.rent[0])}</b></div>
      <div class="flex justify-between text-sm"><span>1 Ev Kirası:</span><b>${fmt(tile.rent[1])}</b></div>
      <div class="flex justify-between text-sm"><span>2 Ev Kirası:</span><b>${fmt(tile.rent[2])}</b></div>
      <div class="flex justify-between text-sm"><span>3 Ev Kirası:</span><b>${fmt(tile.rent[3])}</b></div>
      <div class="flex justify-between text-sm"><span>4 Ev Kirası:</span><b>${fmt(tile.rent[4])}</b></div>
      <div class="flex justify-between text-sm text-amber-400"><span>Otel Kirası:</span><b>${fmt(tile.rent[5])}</b></div>
      <hr class="border-slate-700 my-1">
      <div class="flex justify-between text-sm"><span>Ev / Otel Maliyeti:</span><b>${fmt(tile.houseCost)}</b></div>
      <div class="flex justify-between text-sm"><span>İpotek Değeri:</span><b>${fmt(tile.price / 2)}</b></div>
      <div class="flex justify-between text-sm text-slate-400"><span>Bankaya Satış (%60):</span><b>${fmt(Math.round((tile.price * 0.6) / 1000) * 1000)}</b></div>
    `;
  } else if (tile.type === "station") {
    body.innerHTML = `
      <div class="flex justify-between text-sm"><span>Tapu Fiyatı:</span><b>${fmt(tile.price)}</b></div>
      <div class="text-sm">1 İskele/Gar: <b>2.500</b> • 2 Adet: <b>5.000</b></div>
      <div class="text-sm">3 Adet: <b>10.000</b> • 4 Adet: <b>20.000</b></div>
      <div class="flex justify-between text-sm mt-1"><span>İpotek Değeri:</span><b>${fmt(tile.price / 2)}</b></div>
      <div class="flex justify-between text-sm text-slate-400"><span>Bankaya Satış (%60):</span><b>${fmt(Math.round((tile.price * 0.6) / 1000) * 1000)}</b></div>
    `;
  } else if (tile.type === "utility") {
    body.innerHTML = `
      <div class="flex justify-between text-sm"><span>Tapu Fiyatı:</span><b>${fmt(tile.price)}</b></div>
      <div class="text-sm">Tek İdare: <b>Zar x 400</b></div>
      <div class="text-sm">İki İdare Birden: <b>Zar x 1.000</b></div>
      <div class="flex justify-between text-sm mt-1"><span>İpotek Değeri:</span><b>${fmt(tile.price / 2)}</b></div>
      <div class="flex justify-between text-sm text-slate-400"><span>Bankaya Satış (%60):</span><b>${fmt(Math.round((tile.price * 0.6) / 1000) * 1000)}</b></div>
    `;
  } else {
    body.innerHTML = `<p class="text-sm">${esc(tile.desc || "Özel etkinlik karesi.")}</p>`;
  }
  document.getElementById("tileModal").classList.remove("hidden");
}

document.getElementById("openLogBtn").onclick = () => {
  const list = document.getElementById("logModalList");
  list.innerHTML = (roomState.logs || []).map(l => `<div class="border-b border-slate-700 pb-1.5 text-xs">• ${esc(l)}</div>`).join("");
  document.getElementById("logModal").classList.remove("hidden");
};

document.getElementById("toggleAllGroupsBtn").onclick = () => {
  const anyClosed = GROUP_ORDER.some(g => expandedGroups[g] === false);
  GROUP_ORDER.forEach(g => { expandedGroups[g] = anyClosed; });
  renderMyDeedsSection();
};

window.closeModal = (id) => document.getElementById(id).classList.add("hidden");