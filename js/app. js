import { db, ref, set, get, update, push, onValue, off, runTransaction, onDisconnect, query, limitToLast, ensureAuth, getMyId, nowMs } from "./firebase.js";
import { BOT_PROFILES, PAWNS, GROUP_COLORS, GROUP_LABELS, GROUP_ORDER, MAX_HOUSES, MAX_HOTELS, TURN_DURATION_MS, SINGLE_SAVE_KEY, TILES, CHANCE_CARDS, COMMUNITY_CARDS } from "./data.js";
import { isSoundEnabled, toggleSound, playSfx } from "./sound.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
}[c]));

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

let selectedPawn = 0;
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
let botScheduledForKey = null;
let botTimer = null;
let auctionInterval = null;
let turnTimerInterval = null;
let matchTimerInterval = null;
let lastShownCardId = null;
let lastTransferId = null;
let lastReactionId = null;
let gameOverRecorded = false;
let expandedGroups = {};

function cloneObj(o) { return JSON.parse(JSON.stringify(o)); }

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
  const modals = ["cardModal", "recordsModal", "auctionModal", "incomingTradeModal", "tileModal", "tradeModal", "logModal", "playerInspectModal"];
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
  document.getElementById("tokensLayer").innerHTML = "";
  clearTimeout(botTimer);
  clearInterval(turnTimerInterval);
  clearInterval(matchTimerInterval);
  clearInterval(auctionInterval);

  document.getElementById("headerRoomBadge").classList.add("hidden");
  document.getElementById("spectatorHeaderBadge").classList.add("hidden");
  document.getElementById("matchTimerBadge").classList.add("hidden");
  document.getElementById("pauseSingleBtn").classList.add("hidden");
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
    listEl.innerHTML = `<div class="text-center py-2 text-slate-400">Şu an aktif masa yok. Çok Oyunculu seçerek ilk odayı kur!</div>`;
    return;
  }

  const activeRooms = Object.entries(raw)
    .filter(([_, r]) => r && r.count > 0 && (Date.now() - (r.updatedAt || 0) < 3600000))
    .sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0));

  if (activeRooms.length === 0) {
    listEl.innerHTML = `<div class="text-center py-2 text-slate-400">Şu an aktif masa yok. Yeni bir masa kurabilirsin!</div>`;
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
      ? `<span class="text-[9px] font-black bg-amber-900/80 text-amber-300 border border-amber-600 px-1.5 py-0.5 rounded">OYNANIYOR</span>`
      : `<span class="text-[9px] font-black bg-emerald-900/80 text-emerald-300 border border-emerald-600 px-1.5 py-0.5 rounded">BEKLİYOR</span>`;

    return `
      <div class="flex items-center justify-between bg-slate-900 px-3 py-2.5 rounded-xl border border-slate-700">
        <div>
          <div class="flex items-center gap-1.5 flex-wrap">
            <span class="font-black text-emerald-400 tracking-wider text-sm">${esc(code)}</span>
            ${statusBadge}
            <span class="text-[11px] font-bold text-slate-200">• ${esc(r.hostName)}</span>
          </div>
          <div class="text-[10px] text-slate-400 mt-0.5">
            ${r.count}/6 Oyuncu ${r.spectatorCount ? `• ${r.spectatorCount} İzleyici` : ""} • ${diffNames[r.botDifficulty] || "Normal Bot"} • ${r.durationMin > 0 ? r.durationMin + " Dk" : "Sınırsız"}
          </div>
        </div>
        <button data-code="${esc(code)}" class="quick-join-btn ${btnClass} active:scale-95 font-black px-3.5 py-1.5 rounded-lg text-xs shrink-0">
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

const pawnSelector = document.getElementById("pawnSelector");
PAWNS.forEach((p, idx) => {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "p-2 rounded-xl border-2 flex flex-col items-center gap-1 transition bg-slate-900 " + (idx === 0 ? "border-emerald-400 scale-105" : "border-slate-700");
  btn.innerHTML = `<span class="text-xl">${p.icon}</span><span class="w-4 h-4 rounded" style="background:${p.color}"></span>`;
  btn.onclick = () => {
    selectedPawn = idx;
    [...pawnSelector.children].forEach((c, i) => {
      c.className = "p-2 rounded-xl border-2 flex flex-col items-center gap-1 transition bg-slate-900 " + (i === idx ? "border-emerald-400 scale-105" : "border-slate-700");
    });
  };
  pawnSelector.appendChild(btn);
});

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
        div.innerHTML = `<div class="text-base sm:text-lg">🏁</div><div class="corner-title">BAŞLANGIÇ</div><div class="text-[8px] sm:text-[10px] font-black text-emerald-800">+20 Bin</div>`;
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
            ${iconTxt ? `<div class="text-[10px] sm:text-xs leading-none">${iconTxt}</div>` : ""}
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
checkSavedSingleGameBanner();

function pushLogs(existingLogs, newLines) {
  const arr = Array.isArray(existingLogs) ? [...existingLogs] : [];
  const lines = Array.isArray(newLines) ? newLines : [newLines];
  lines.filter(Boolean).forEach(l => arr.unshift(l));
  return arr.slice(0, 65);
}

function buildInitialGameObject(hostName, isSingle, uid) {
  const botPawn = [0,1,2,3,4,5].find(i => i !== selectedPawn) ?? 1;
  const players = {
    [uid]: {
      id: uid,
      name: hostName,
      pawn: selectedPawn,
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

// Mod 2: Çok Oyunculu Oda Oluşturma (ensureAuth ile permission_denied korumalı)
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
        let chosen = selectedPawn;
        if (usedPawns.includes(chosen)) {
          chosen = [0,1,2,3,4,5].find(i => !usedPawns.includes(i)) ?? 0;
        }
        const maxOrder = pList.reduce((m, p) => Math.max(m, p.order ?? 0), -1);
        const newPlayerObj = {
          id: uid,
          name,
          pawn: chosen,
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
  const freePawn = [0,1,2,3,4,5].find(i => !usedPawns.includes(i));
  if (freePawn === undefined) return;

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

    const waitPawnEl = document.getElementById("waitPawnSelector");
    waitPawnEl.innerHTML = "";
    const myPlayer = roomState.players?.[myId];
    PAWNS.forEach((p, idx) => {
      const takenBy = players.find(pl => pl.pawn === idx && pl.id !== myId);
      const isMine = myPlayer?.pawn === idx;
      const btn = document.createElement("button");
      btn.disabled = !!takenBy || isSpectator;
      btn.className = `p-2 rounded-xl border-2 flex flex-col items-center gap-1 transition ${
        isMine ? "border-emerald-400 bg-slate-800 scale-105" :
        (takenBy || isSpectator) ? "border-slate-800 bg-slate-950 opacity-35 cursor-not-allowed" :
        "border-slate-700 bg-slate-900 hover:border-slate-500"
      }`;
      btn.innerHTML = `<span class="text-xl">${p.icon}</span><span class="w-4 h-4 rounded" style="background:${p.color}"></span>`;
      if (!takenBy && !isMine && myPlayer && !isSpectator) {
        btn.onclick = () => patchRoomState({ [`players/${myId}/pawn`]: idx });
      }
      waitPawnEl.appendChild(btn);
    });

    const listEl = document.getElementById("waitPlayersList");
    listEl.innerHTML = "";
    players.forEach(p => {
      const pawn = PAWNS[p.pawn] || PAWNS[0];
      const canRemoveBot = p.isBot && isHost;
      const diffLabel = getBotProfile().label;
      const row = document.createElement("div");
      row.className = "flex items-center justify-between bg-slate-900 px-3 py-2 rounded-xl border border-slate-700";
      row.innerHTML = `
        <div class="flex items-center gap-2.5">
          <span class="w-4 h-4 rounded-sm border border-white/60 shrink-0" style="background:${pawn.color}"></span>
          <span class="text-lg">${pawn.icon}</span>
          <span class="font-extrabold text-sm text-white">${esc(p.name)}</span>
        </div>
        <div class="flex items-center gap-2">
          <span class="text-[11px] font-bold text-slate-400">${p.id === roomState.hostId ? "Kurucu" : (p.isBot ? `Bot (${diffLabel})` : "Hazır")}</span>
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
    poolBadge.textContent = `🅿️ ${(roomState.parkingPoolAmount || 0).toLocaleString("tr-TR")}`;
  } else {
    poolBadge.classList.add("hidden");
  }

  const activePlayer = players[roomState.turnIndex % players.length];
  const isMyTurn = !isSpectator && activePlayer && activePlayer.id === myId && !activePlayer.bankrupt;

  const stock = getRemainingBankStock(roomState.properties);
  document.getElementById("bankStockBadge").textContent = `🏠 ${stock.housesLeft} | 🏨 ${stock.hotelsLeft}`;
  document.getElementById("chanceCountBadge").textContent = Array.isArray(roomState.chanceDeck) ? roomState.chanceDeck.length : 16;
  document.getElementById("commCountBadge").textContent = Array.isArray(roomState.communityDeck) ? roomState.communityDeck.length : 16;

  // Üst Oyuncu Şeridi
  const strip = document.getElementById("playersStrip");
  strip.innerHTML = "";
  const props = roomState.properties || {};
  players.forEach((p, idx) => {
    const pawn = PAWNS[p.pawn] || PAWNS[0];
    const isActive = idx === (roomState.turnIndex % players.length);
    const propCount = Object.values(props).filter(pr => pr?.owner === p.id).length;
    const card = document.createElement("div");
    card.style.borderColor = isActive ? pawn.color : "#334155";
    card.style.background = isActive ? `${pawn.color}30` : "#1e293b";
    card.className = `shrink-0 rounded-xl border-2 px-2.5 py-1.5 min-w-[122px] cursor-pointer transition ${p.bankrupt ? "opacity-40 grayscale" : ""}`;
    card.innerHTML = `
      <div class="flex items-center justify-between gap-1">
        <div class="flex items-center gap-1 min-w-0">
          <span class="w-3 h-3 rounded-sm border border-white shrink-0" style="background:${pawn.color}"></span>
          <span class="text-sm">${pawn.icon}</span>
          <span class="text-[11px] font-extrabold text-white truncate max-w-[62px]">${esc(p.name)}</span>
        </div>
        <span class="text-[9px] font-black bg-slate-950/70 text-slate-300 px-1 rounded">🏠${propCount}</span>
      </div>
      <div class="flex items-center gap-1.5 mt-0.5">
        <span class="text-xs font-black ${p.money < 0 ? 'text-red-400 animate-pulse' : 'text-emerald-400'}">${p.money.toLocaleString("tr-TR")}</span>
        ${(p.jailCards || 0) > 0 ? `<span class="text-xs bg-purple-700 px-1 rounded">🎟️${p.jailCards}</span>` : ""}
      </div>
    `;
    card.onclick = () => showPlayerPropertiesModal(p);
    strip.appendChild(card);
  });

  const dice = roomState.dice || [1, 1];
  document.getElementById("die1").textContent = dice[0];
  document.getElementById("die2").textContent = dice[1];

  const centerLogEl = document.getElementById("centerLog");
  const recentLogs = (roomState.logs || []).slice(0, 5);
  centerLogEl.innerHTML = recentLogs.map((line, i) => `<div class="${i === 0 ? 'text-emerald-300' : ''}">• ${esc(line)}</div>`).join("");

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

  animateTokens(players, () => {
    handleSharedCardPopup();
    handleTransferToast();
  });

  scheduleBotTurnIfNeeded(activePlayer);
}

function showPlayerPropertiesModal(player) {
  const props = roomState?.properties || {};
  const pTiles = TILES.filter(t => props[t.id]?.owner === player.id);
  const pawn = PAWNS[player.pawn] || PAWNS[0];
  const header = document.getElementById("inspectModalHeader");
  header.style.background = pawn.color;
  header.innerHTML = `
    <span>${pawn.icon} ${esc(player.name)} — Tapuları (${pTiles.length})</span>
    <button onclick="closeModal('playerInspectModal')" class="text-white font-black px-2">✕</button>
  `;

  const body = document.getElementById("inspectModalBody");
  if (pTiles.length === 0) {
    body.innerHTML = `<div class="text-center py-4 text-slate-400">Bu oyuncunun henüz hiç tapusu yok.</div>`;
  } else {
    body.innerHTML = pTiles.map(t => {
      const pd = props[t.id];
      const hTxt = pd.houses === 5 ? "1🏨 Otel" : (pd.houses > 0 ? `${pd.houses}🏠 Ev` : "Arsa");
      return `
        <div class="flex items-center justify-between bg-slate-900 p-2.5 rounded-xl border border-slate-700">
          <div class="flex items-center gap-2">
            <span class="w-3.5 h-3.5 rounded-sm border border-white/60" style="background:${GROUP_COLORS[t.group]}"></span>
            <div>
              <div class="font-extrabold text-white">${esc(t.name)}</div>
              <div class="text-[10px] text-slate-400">Değer: ${t.price.toLocaleString("tr-TR")} • ${hTxt}</div>
            </div>
          </div>
          ${pd.mortgaged ? `<span class="text-[10px] font-black bg-red-950 text-red-300 border border-red-700 px-2 py-0.5 rounded">İPOTEKLİ</span>` : `<span class="text-[10px] font-bold text-emerald-400">Aktif</span>`}
        </div>
      `;
    }).join("");
  }
  document.getElementById("playerInspectModal").classList.remove("hidden");
}

function scheduleBotTurnIfNeeded(activePlayer) {
  if (
    isSinglePaused ||
    isSpectator ||
    roomState.hostId !== getMyId() ||
    !activePlayer ||
    !activePlayer.isBot ||
    activePlayer.bankrupt ||
    roomState.phase === "ended" ||
    roomState.phase === "auction"
  ) {
    botScheduledForKey = null;
    clearTimeout(botTimer);
    return;
  }

  const turnKey = `${roomState.turnIndex}_${roomState.phase}_${activePlayer.pos}_${activePlayer.money}_${activePlayer.inJail}_${roomState.doublesCount || 0}_${roomState.pendingTrade ? 1 : 0}`;
  if (botScheduledForKey === turnKey) return;
  botScheduledForKey = turnKey;

  clearTimeout(botTimer);
  botTimer = setTimeout(() => {
    if (isTokenAnimating || isSinglePaused) {
      botScheduledForKey = null;
      scheduleBotTurnIfNeeded(activePlayer);
      return;
    }
    runBotTurn(activePlayer);
  }, 2000);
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
      ? "bg-red-900 text-red-200 border border-red-500 rounded-lg px-1.5 py-1 text-[9px] sm:text-[10px] font-black animate-pulse"
      : "bg-slate-900/90 text-sky-300 border border-slate-700 rounded-lg px-1.5 py-1 text-[9px] sm:text-[10px] font-black";

    if (sec <= 0 && !isSpectator && roomState.hostId === getMyId() && !isTokenAnimating) {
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
        await handlePlayerBankruptcy(activePlayer, [`⏰ ${activePlayer.name} süresi dolduğu için borcunu ödeyemedi.`], {}, roomState.debtCreditorId || null);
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
    const pawn = PAWNS[owner.pawn] || PAWNS[0];

    const strip = document.createElement("div");
    strip.className = "owner-strip";
    strip.style.background = pawn.color;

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
    const pawn = PAWNS[p.pawn] || PAWNS[0];
    if (!el) {
      el = document.createElement("div");
      el.id = "pawn-" + p.id;
      el.className = "token-pawn";
      el.style.background = pawn.color;
      el.textContent = pawn.icon;
      layer.appendChild(el);
    }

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
    container.innerHTML = `<div class="text-xs font-bold text-purple-300 py-1.5">👁️ İzleyici olarak izliyorsun • Sıra: <span class="text-white font-black">${esc(activePlayer.name)}</span></div>`;
    return;
  }

  if (!isMyTurn) {
    container.innerHTML = `<div class="text-xs font-bold text-slate-400 py-2">Sıra <span class="text-white font-black">${esc(activePlayer.name)}</span> oyuncusunda...</div>`;
    return;
  }

  const phase = roomState.phase || "roll";
  const tile = TILES[activePlayer.pos];
  const props = roomState.properties || {};

  if (phase === "debt") {
    if (activePlayer.money >= 0) {
      container.appendChild(createBtn("✅ Borç Kapatıldı — Devam Et", "bg-emerald-600 px-6 shadow-lg", () => resolveDebtPaid(activePlayer)));
    } else {
      const creditor = roomState.debtCreditorId ? roomState.players?.[roomState.debtCreditorId] : null;
      const creditorLabel = creditor ? `${creditor.name} oyuncusuna` : "Bankaya";
      container.innerHTML = `<div class="w-full text-center text-xs font-black text-red-400 bg-red-950/70 border border-red-700 py-2 px-3 rounded-xl">⚠️ ${esc(creditorLabel)} olan borcun için bakiyen ekside (${activePlayer.money.toLocaleString("tr-TR")})! Tapularını ipotek et/ev sat veya iflas et.</div>`;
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
      container.appendChild(createBtn(`Satın Al (${tile.price.toLocaleString("tr-TR")})`, "bg-emerald-600", () => buyProperty(activePlayer, tile)));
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
  b.className = `${colorClass} hover:brightness-110 active:scale-95 text-white font-black py-2.5 px-4 rounded-xl text-xs transition`;
  b.textContent = text;
  b.onclick = guarded(onClick);
  return b;
}

function makeTransferObj(fromName, toName, amount, isPositive) {
  return {
    id: Date.now() + "_" + Math.random().toString(36).slice(2, 6),
    text: `${fromName} ➔ ${toName}: ${amount.toLocaleString("tr-TR")}`,
    positive: isPositive
  };
}

async function handleRollDice(player) {
  if (isTokenAnimating) return;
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
      await movePlayerAndResolve(player, sum, [d1, d2], false, 0, true, [`${player.name} [${d1}+${d2}] çift attı ve Kodes'ten çıktı!`]);
    } else {
      const jTurns = (player.jailTurns || 0) + 1;
      if (jTurns >= 3) {
        const newMoney = player.money - 5000;
        const jailUpdates = {
          dice: [d1, d2],
          lastTransfer: makeTransferObj(player.name, "Banka", 5000, false),
          [`players/${player.id}/money`]: newMoney,
          [`players/${player.id}/inJail`]: false,
          [`players/${player.id}/jailTurns`]: 0
        };
        if (roomState.settings?.parkingPool) {
          jailUpdates["parkingPoolAmount"] = (roomState.parkingPoolAmount || 0) + 5000;
        }
        await patchRoomState(jailUpdates);
        await movePlayerAndResolve({ ...player, money: newMoney, inJail: false }, sum, [d1, d2], false, 0, false, [
          `${player.name} [${d1}+${d2}] attı (3. tur çift gelmedi).`,
          `${player.name} zorunlu 5.000 kefalet ödeyerek Kodes'ten çıktı.`
        ]);
      } else {
        await patchRoomState({
          dice: [d1, d2],
          [`players/${player.id}/jailTurns`]: jTurns
        });
        await advanceTurn([`${player.name} [${d1}+${d2}] attı, çift gelmedi (Kodes ${jTurns}/3).`]);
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

  await movePlayerAndResolve(player, sum, [d1, d2], isDouble, doublesCount, false, []);
}

async function movePlayerAndResolve(player, steps, diceArr, isDouble, doublesCount, freedFromJail, extraLogs = []) {
  let newPos = (player.pos + steps) % 40;
  let passedGo = (player.pos + steps) >= 40;
  const goBonus = (newPos === 0 && roomState.settings?.doubleGo) ? 40000 : 20000;
  let newMoney = player.money + (passedGo ? goBonus : 0);
  let stepLogs = [...extraLogs];

  stepLogs.push(`${player.name} [${diceArr[0]}+${diceArr[1]}=${steps}] attı.`);
  const updates = {};
  updates["dice"] = diceArr;
  updates["doublesCount"] = doublesCount;
  updates["moveDir"] = 1;
  updates["debtCreditorId"] = null;

  if (passedGo) {
    stepLogs.push(goBonus === 40000
      ? `🏁 ${player.name} tam Başlangıç karesinde durdu (+40.000 Çift Maaş)!`
      : `${player.name} Başlangıç noktasından geçti (+20.000).`);
    updates["lastTransfer"] = makeTransferObj("Banka", player.name, goBonus, true);
  }

  if (freedFromJail) {
    updates[`players/${player.id}/inJail`] = false;
    updates[`players/${player.id}/jailTurns`] = 0;
  }

  await resolveLandingTile(player, newPos, newMoney, steps, isDouble, stepLogs, updates, 1);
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
  let creditorId = updates["debtCreditorId"] || null;
  const tile = TILES[pos];
  const props = roomState.properties || {};
  const useParkingPool = !!roomState.settings?.parkingPool;
  let poolAcc = updates["parkingPoolAmount"] !== undefined ? updates["parkingPoolAmount"] : (roomState.parkingPoolAmount || 0);

  updates[`players/${player.id}/pos`] = pos;
  updates[`players/${player.id}/money`] = money;

  if (tile.type === "parking") {
    if (useParkingPool && poolAcc > 0) {
      money += poolAcc;
      updates[`players/${player.id}/money`] = money;
      updates["parkingPoolAmount"] = 0;
      updates["lastTransfer"] = makeTransferObj("Otopark Havuzu", player.name, poolAcc, true);
      stepLogs.push(`🅿️ ${player.name} Ücretsiz Otopark'ta biriken ${poolAcc.toLocaleString("tr-TR")} vergi havuzunu kazandı!`);
    } else {
      stepLogs.push(`${player.name}, ${tile.name} karesine geldi.`);
    }
  } else if (tile.type === "chance" || tile.type === "community") {
    const card = drawNextCardFromDeck(tile.type, updates);
    const cardTitle = tile.type === "chance" ? "❓ ŞANS KARTI" : "📦 KAMU FONU";

    stepLogs.push(`${player.name}, ${tile.name} karesine geldi: "${card.text}"`);
    updates["lastCard"] = {
      id: Date.now() + "_" + Math.random().toString(36).slice(2, 6),
      drawer: player.name,
      title: cardTitle,
      text: card.text,
      isChance: tile.type === "chance"
    };

    if (card.action === "money") {
      money += card.amount;
      updates[`players/${player.id}/money`] = money;
      if (card.amount < 0 && useParkingPool) {
        poolAcc += Math.abs(card.amount);
        updates["parkingPoolAmount"] = poolAcc;
      }
      updates["lastTransfer"] = card.amount >= 0
        ? makeTransferObj("Banka", player.name, card.amount, true)
        : makeTransferObj(player.name, useParkingPool ? "Otopark Havuzu" : "Banka", Math.abs(card.amount), false);
    } else if (card.action === "jailcard") {
      updates[`players/${player.id}/jailCards`] = (player.jailCards || 0) + 1;
    } else if (card.action === "jail") {
      playSfx("jail");
      updates[`players/${player.id}/pos`] = 10;
      updates[`players/${player.id}/inJail`] = true;
      updates[`players/${player.id}/jailTurns`] = 0;
      updates["logs"] = pushLogs(roomState.logs, stepLogs);
      await patchRoomState(updates);
      await advanceTurn([]);
      return;
    } else if (card.action === "move") {
      updates["moveDir"] = 1;
      if (card.target < pos && card.target !== 10) {
        const goBonus = (card.target === 0 && roomState.settings?.doubleGo) ? 40000 : 20000;
        money += goBonus;
        stepLogs.push(`${player.name} Başlangıç noktasından geçti (+${goBonus.toLocaleString("tr-TR")}).`);
        updates["lastTransfer"] = makeTransferObj("Banka", player.name, goBonus, true);
      }
      await resolveLandingTile(player, card.target, money, diceSteps, isDouble, stepLogs, updates, 1);
      return;
    } else if (card.action === "back") {
      updates["moveDir"] = -1;
      const backPos = (pos - card.steps + 40) % 40;
      await resolveLandingTile(player, backPos, money, diceSteps, isDouble, stepLogs, updates, 1);
      return;
    } else if (card.action === "nearest_station") {
      updates["moveDir"] = 1;
      const stations = [5, 15, 25, 35];
      const nextSt = stations.find(s => s > pos) ?? stations[0];
      if (nextSt < pos) {
        money += 20000;
        stepLogs.push(`${player.name} Başlangıç noktasından geçti (+20.000).`);
      }
      await resolveLandingTile(player, nextSt, money, diceSteps, isDouble, stepLogs, updates, 2);
      return;
    } else if (card.action === "nearest_utility") {
      updates["moveDir"] = 1;
      const utils = [12, 28];
      const nextUt = utils.find(u => u > pos) ?? utils[0];
      if (nextUt < pos) {
        money += 20000;
        stepLogs.push(`${player.name} Başlangıç noktasından geçti (+20.000).`);
      }
      const utilTile = TILES[nextUt];
      const utilProp = props[nextUt];
      updates[`players/${player.id}/pos`] = nextUt;
      if (!utilProp) {
        updates[`players/${player.id}/money`] = money;
        updates["phase"] = "decision";
        updates["turnEndsAt"] = nowMs() + TURN_DURATION_MS;
        updates["canRollAgain"] = isDouble;
        updates["logs"] = pushLogs(roomState.logs, stepLogs);
        await patchRoomState(updates);
        return;
      } else if (utilProp.owner !== player.id && !utilProp.mortgaged) {
        const owner = roomState.players[utilProp.owner];
        const cardDice = (Math.floor(Math.random() * 6) + 1) + (Math.floor(Math.random() * 6) + 1);
        const utilRent = cardDice * 1000;
        money -= utilRent;
        creditorId = owner.id;
        updates["debtCreditorId"] = creditorId;
        updates[`players/${player.id}/money`] = money;
        updates[`players/${owner.id}/money`] = owner.money + utilRent;
        updates[`players/${owner.id}/rentEarned`] = (owner.rentEarned || 0) + utilRent;
        updates["lastTransfer"] = makeTransferObj(player.name, owner.name, utilRent, false);
        stepLogs.push(`${player.name}, ${utilTile.name} için [${cardDice}x1000=${utilRent.toLocaleString("tr-TR")}] kira ödedi.`);
      }
    } else if (card.action === "repairs") {
      let totalRepair = 0;
      Object.values(props).forEach(p => {
        if (p && p.owner === player.id && p.houses > 0) {
          totalRepair += p.houses === 5 ? card.perHotel : p.houses * card.perHouse;
        }
      });
      money -= totalRepair;
      updates[`players/${player.id}/money`] = money;
      if (totalRepair > 0) {
        if (useParkingPool) {
          poolAcc += totalRepair;
          updates["parkingPoolAmount"] = poolAcc;
        }
        updates["lastTransfer"] = makeTransferObj(player.name, useParkingPool ? "Otopark Havuzu" : "Banka (Tamirat)", totalRepair, false);
      }
      stepLogs.push(`${player.name} yapı tamiratı için ${totalRepair.toLocaleString("tr-TR")} ödedi.`);
    } else if (card.action === "pay_all") {
      const others = getOrderedPlayers().filter(p => p.id !== player.id && !p.bankrupt);
      let paidCount = 0;
      others.forEach(o => {
        if (money >= card.amount) {
          money -= card.amount;
          updates[`players/${o.id}/money`] = o.money + card.amount;
          paidCount++;
        } else {
          money -= card.amount;
        }
      });
      updates[`players/${player.id}/money`] = money;
      const actualPaid = paidCount * card.amount;
      if (actualPaid > 0) updates["lastTransfer"] = makeTransferObj(player.name, "Diğer Oyuncular", actualPaid, false);
      stepLogs.push(`${player.name} diğer oyunculara toplam ${actualPaid.toLocaleString("tr-TR")} ödedi.`);
    } else if (card.action === "collect_all") {
      const others = getOrderedPlayers().filter(p => p.id !== player.id && !p.bankrupt);
      let collectedTotal = 0;
      others.forEach(o => {
        const pay = Math.min(Math.max(0, o.money), card.amount);
        updates[`players/${o.id}/money`] = o.money - pay;
        collectedTotal += pay;
      });
      money += collectedTotal;
      updates[`players/${player.id}/money`] = money;
      if (collectedTotal > 0) updates["lastTransfer"] = makeTransferObj("Diğer Oyuncular", player.name, collectedTotal, true);
      stepLogs.push(`${player.name} diğer oyunculardan toplam ${collectedTotal.toLocaleString("tr-TR")} topladı.`);
    }
  } else if (tile.type === "gotojail") {
    playSfx("jail");
    updates[`players/${player.id}/pos`] = 10;
    updates[`players/${player.id}/inJail`] = true;
    updates[`players/${player.id}/jailTurns`] = 0;
    stepLogs.push(`${player.name} Kodes'e girdi!`);
    updates["logs"] = pushLogs(roomState.logs, stepLogs);
    await patchRoomState(updates);
    await advanceTurn([]);
    return;
  } else if (tile.type === "tax") {
    money -= tile.amount;
    updates[`players/${player.id}/money`] = money;
    if (useParkingPool) {
      poolAcc += tile.amount;
      updates["parkingPoolAmount"] = poolAcc;
    }
    updates["lastTransfer"] = makeTransferObj(player.name, useParkingPool ? "Otopark Havuzu" : "Vergi Dairesi", tile.amount, false);
    stepLogs.push(`${player.name}, ${tile.name} ödedi (-${tile.amount.toLocaleString("tr-TR")}).`);
  } else if (["prop", "station", "utility"].includes(tile.type)) {
    const propState = props[tile.id];
    if (!propState) {
      stepLogs.push(`${player.name}, ${tile.name} karesine geldi (Satılık: ${tile.price.toLocaleString("tr-TR")}).`);
      updates["phase"] = "decision";
      updates["turnEndsAt"] = nowMs() + TURN_DURATION_MS;
      updates["canRollAgain"] = isDouble;
      updates["logs"] = pushLogs(roomState.logs, stepLogs);
      await patchRoomState(updates);
      return;
    } else if (propState.owner !== player.id && !propState.mortgaged) {
      const owner = roomState.players[propState.owner];
      if (owner && !owner.bankrupt) {
        const rent = calculateRent(tile, propState, props, diceSteps) * rentMultiplier;
        money -= rent;
        creditorId = owner.id;
        updates["debtCreditorId"] = creditorId;
        updates[`players/${player.id}/money`] = money;
        updates[`players/${owner.id}/money`] = owner.money + rent;
        updates[`players/${owner.id}/rentEarned`] = (owner.rentEarned || 0) + rent;
        updates["lastTransfer"] = makeTransferObj(player.name, owner.name, rent, false);
        stepLogs.push(`${player.name}, ${tile.name} kirası olarak ${owner.name} oyuncusuna ${rent.toLocaleString("tr-TR")} ödedi.`);
      }
    } else {
      stepLogs.push(`${player.name}, ${tile.name} karesine geldi.`);
    }
  } else {
    stepLogs.push(`${player.name}, ${tile.name} karesine geldi.`);
  }

  if (money < 0) {
    if (player.isBot) {
      const raised = tryBotLiquidateDebt(player.id, money, props, updates, stepLogs);
      if (raised < 0) {
        await handlePlayerBankruptcy({ ...player, money: raised }, stepLogs, updates, creditorId);
        return;
      }
    } else {
      const canRaiseCash = hasLiquidatableAssets(player.id, props);
      if (canRaiseCash) {
        stepLogs.push(`⚠️ ${player.name} bakiyesi eksiye düştü! Borcunu kapatmak için mülk ipotek etmeli veya ev satmalı.`);
        updates["phase"] = "debt";
        updates["debtCreditorId"] = creditorId;
        updates["turnEndsAt"] = nowMs() + TURN_DURATION_MS;
        updates["canRollAgain"] = isDouble;
        updates["logs"] = pushLogs(roomState.logs, stepLogs);
        await patchRoomState(updates);
        return;
      } else {
        await handlePlayerBankruptcy({ ...player, money }, stepLogs, updates, creditorId);
        return;
      }
    }
  }

  if (isDouble) {
    stepLogs.push(`${player.name} çift zar attığı için tekrar zar atacak.`);
    updates["phase"] = "roll";
    updates["debtCreditorId"] = null;
    updates["turnEndsAt"] = nowMs() + TURN_DURATION_MS;
    updates["canRollAgain"] = false;
    updates["logs"] = pushLogs(roomState.logs, stepLogs);
    await patchRoomState(updates);
  } else {
    updates["debtCreditorId"] = null;
    updates["logs"] = pushLogs(roomState.logs, stepLogs);
    await patchRoomState(updates);
    await advanceTurn([]);
  }
}

function tryBotLiquidateDebt(botId, currentMoney, props, updates, stepLogs) {
  let cash = currentMoney;
  const botName = roomState.players[botId]?.name || "Bot";
  const tempProps = cloneObj(props);

  for (const t of TILES) {
    if (cash >= 0) break;
    const p = tempProps[t.id];
    if (p && p.owner === botId && !p.mortgaged && (p.houses || 0) === 0) {
      const groupHasBuildings = t.type === "prop" && TILES.filter(gt => gt.group === t.group).some(gt => (tempProps[gt.id]?.houses || 0) > 0);
      if (groupHasBuildings) continue;
      const val = t.price / 2;
      cash += val;
      p.mortgaged = true;
      updates[`properties/${t.id}/mortgaged`] = true;
      stepLogs.push(`🤖 ${botName} borcunu ödemek için ${t.name} tapusunu ipotek ettirdi (+${val.toLocaleString("tr-TR")}).`);
    }
  }

  for (const t of TILES) {
    if (cash >= 0) break;
    const p = tempProps[t.id];
    while (cash < 0 && p && p.owner === botId && (p.houses || 0) > 0) {
      const refund = (t.houseCost || 0) / 2;
      cash += refund;
      p.houses -= 1;
      updates[`properties/${t.id}/houses`] = p.houses;
      stepLogs.push(`🤖 ${botName}, ${t.name} üzerindeki yapıyı sattı (+${refund.toLocaleString("tr-TR")}).`);
    }
  }

  for (const t of TILES) {
    if (cash >= 0) break;
    const p = tempProps[t.id];
    if (p && p.owner === botId && !p.mortgaged && (p.houses || 0) === 0) {
      const groupHasBuildings = t.type === "prop" && TILES.filter(gt => gt.group === t.group).some(gt => (tempProps[gt.id]?.houses || 0) > 0);
      if (groupHasBuildings) continue;
      const val = t.price / 2;
      cash += val;
      p.mortgaged = true;
      updates[`properties/${t.id}/mortgaged`] = true;
      stepLogs.push(`🤖 ${botName} borcunu ödemek için ${t.name} tapusunu ipotek ettirdi (+${val.toLocaleString("tr-TR")}).`);
    }
  }

  updates[`players/${botId}/money`] = cash;
  return cash;
}

function hasLiquidatableAssets(playerId, allProps) {
  return Object.keys(allProps).some(tid => {
    const p = allProps[tid];
    return p && p.owner === playerId && (!p.mortgaged || (p.houses || 0) > 0);
  });
}

async function resolveDebtPaid(player) {
  if (player.money < 0) return;
  if (roomState.canRollAgain && !player.inJail) {
    await patchRoomState({
      phase: "roll",
      debtCreditorId: null,
      turnEndsAt: nowMs() + TURN_DURATION_MS,
      canRollAgain: false,
      logs: pushLogs(roomState.logs, `${player.name} borcunu kapattı ve çift zar hakkıyla devam ediyor.`)
    });
  } else {
    await patchRoomState({ debtCreditorId: null });
    await advanceTurn([`${player.name} borcunu kapattı.`]);
  }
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
  const updates = {};
  updates[`players/${player.id}/money`] = player.money - tile.price;
  updates[`properties/${tile.id}`] = { owner: player.id, houses: 0, mortgaged: false };
  updates["lastTransfer"] = makeTransferObj(player.name, "Banka (Tapu)", tile.price, true);
  const logLine = `${player.name}, ${tile.name} tapusunu ${tile.price.toLocaleString("tr-TR")} karşılığında satın aldı.`;
  updates["logs"] = pushLogs(roomState.logs, logLine);
  await patchRoomState(updates);
  await finishDecision({ ...player, money: player.money - tile.price });
}

async function finishDecision(player) {
  if (roomState.canRollAgain && !player.inJail && !player.bankrupt) {
    await patchRoomState({
      phase: "roll",
      turnEndsAt: nowMs() + TURN_DURATION_MS,
      canRollAgain: false,
      logs: pushLogs(roomState.logs, `${player.name} çift zar hakkıyla tekrar zar atıyor.`)
    });
  } else {
    await advanceTurn([]);
  }
}

// Canlı Açık Artırma
async function startAuction(tile) {
  playSfx("alert");
  const startPrice = Math.max(1000, Math.round((tile.price * 0.5) / 1000) * 1000);
  const auctionData = {
    tileId: tile.id,
    tileName: tile.name,
    currentBid: startPrice,
    hasBid: false,
    leaderId: null,
    leaderName: "Henüz teklif yok",
    endsAt: nowMs() + 10000
  };
  await patchRoomState({
    phase: "auction",
    auction: auctionData,
    logs: pushLogs(roomState.logs, `🔨 ${tile.name} (Değer: ${tile.price.toLocaleString("tr-TR")}) için %50 indirimli (${startPrice.toLocaleString("tr-TR")}) açık artırma başladı!`)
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
    const pawn = PAWNS[p.pawn] || PAWNS[0];
    const isLeader = auc.hasBid && auc.leaderId === p.id;
    return `
      <div class="flex items-center justify-between bg-slate-900 px-2 py-1 rounded-lg border ${isLeader ? 'border-emerald-400' : 'border-slate-800'}">
        <span class="truncate font-bold text-slate-200">${pawn.icon} ${esc(p.name)}</span>
        <span class="font-black text-emerald-400 ml-1">${p.money.toLocaleString("tr-TR")}</span>
      </div>
    `;
  }).join("");

  document.getElementById("auctionHeader").style.background = tile.group ? GROUP_COLORS[tile.group] : "#d97706";
  document.getElementById("auctionPropName").textContent = auc.tileName;
  const baseRentInfo = tile.type === "prop" ? ` • Kira: ${tile.rent[0].toLocaleString("tr-TR")}` : "";
  document.getElementById("auctionPropRealValue").textContent = `Gerçek Değer: ${tile.price.toLocaleString("tr-TR")} • İpotek: ${(tile.price / 2).toLocaleString("tr-TR")}${baseRentInfo}`;

  document.getElementById("auctionCurrentBid").textContent = auc.currentBid.toLocaleString("tr-TR");
  document.getElementById("auctionLeaderName").textContent = auc.hasBid ? `En Yüksek: ${auc.leaderName}` : "Henüz teklif verilmedi";

  const actionArea = document.getElementById("auctionActionArea");
  if (isSpectator) {
    actionArea.innerHTML = `<div class="text-xs font-bold text-purple-300 bg-purple-950/60 border border-purple-700 py-2.5 rounded-xl">👁️ İzleyici modundasın, açık artırmayı canlı takip ediyorsun.</div>`;
  } else if (amILeader) {
    actionArea.innerHTML = `<div class="text-xs font-black text-emerald-400 bg-emerald-950/60 border border-emerald-700 py-2.5 rounded-xl">✅ En yüksek teklif sende! Başka teklif gelmezse tapu senin.</div>`;
  } else if (me && !me.bankrupt && me.money >= nextBid) {
    actionArea.innerHTML = `<button id="placeBidBtn" class="w-full bg-emerald-600 hover:bg-emerald-500 active:scale-95 text-white font-black py-3 rounded-xl text-sm shadow-lg">${auc.hasBid ? "+1.000 Artır" : "Açılış Teklifi Ver"} (${nextBid.toLocaleString("tr-TR")})</button>`;
    document.getElementById("placeBidBtn").onclick = async () => {
      playSfx("coin");
      if (gameMode === "single") {
        const curr = roomState.auction;
        if (!curr || curr.leaderId === myId) return;
        const nb = curr.hasBid ? curr.currentBid + 1000 : curr.currentBid;
        await patchRoomState({
          auction: { ...curr, currentBid: nb, hasBid: true, leaderId: myId, leaderName: me.name, endsAt: nowMs() + 10000 }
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
            endsAt: nowMs() + 10000
          };
        });
      }
    };
  } else {
    actionArea.innerHTML = `<div class="text-xs font-bold text-slate-400">Bu tutar için bakiyen yetersiz.</div>`;
  }

  modal.classList.remove("hidden");

  let lastTickSec = -1;
  auctionInterval = setInterval(async () => {
    const latestAuc = roomState?.auction;
    if (!latestAuc || isSinglePaused) return;
    const rem = Math.max(0, Math.ceil((latestAuc.endsAt - nowMs()) / 1000));
    document.getElementById("auctionTimerText").textContent = `${rem} sn`;

    if (rem > 0 && rem <= 3 && rem !== lastTickSec) {
      lastTickSec = rem;
      playSfx("tick");
    }

    if (!isSpectator && roomState.hostId === myId && rem === 7) {
      const botProf = getBotProfile();
      const botNextBid = latestAuc.hasBid ? latestAuc.currentBid + 1000 : latestAuc.currentBid;
      const eligibleBots = players.filter(p => p.isBot && !p.bankrupt && p.id !== latestAuc.leaderId && p.money >= botNextBid + botProf.buyBuffer && botNextBid <= tile.price * botProf.auctionMaxMult);
      if (eligibleBots.length > 0 && Math.random() < 0.7) {
        const b = eligibleBots[Math.floor(Math.random() * eligibleBots.length)];
        if (gameMode === "single") {
          await patchRoomState({
            auction: { ...latestAuc, currentBid: botNextBid, hasBid: true, leaderId: b.id, leaderName: b.name, endsAt: nowMs() + 10000 }
          });
        } else {
          await runTransaction(ref(db, `rooms/${currentRoom}/auction`), (curr) => {
            if (!curr || curr.leaderId === b.id) return curr;
            const nb = curr.hasBid ? curr.currentBid + 1000 : curr.currentBid;
            return { ...curr, currentBid: nb, hasBid: true, leaderId: b.id, leaderName: b.name, endsAt: nowMs() + 10000 };
          });
        }
      }
    }

    if (rem <= 0 && !isSpectator && roomState.hostId === myId && roomState.phase === "auction") {
      clearInterval(auctionInterval);
      await finalizeAuction();
    }
  }, 300);
}

async function finalizeAuction() {
  const auc = roomState.auction;
  if (!auc) return;
  const players = getOrderedPlayers();
  const activePlayer = players[roomState.turnIndex % players.length];
  const updates = { auction: null };
  let logLine = "";

  if (auc.hasBid && auc.leaderId && roomState.players[auc.leaderId]) {
    const winner = roomState.players[auc.leaderId];
    updates[`players/${winner.id}/money`] = winner.money - auc.currentBid;
    updates[`properties/${auc.tileId}`] = { owner: winner.id, houses: 0, mortgaged: false };
    updates["lastTransfer"] = makeTransferObj(winner.name, "Açık Artırma", auc.currentBid, true);
    logLine = `🔨 Açık artırma bitti! ${auc.tileName}, ${auc.currentBid.toLocaleString("tr-TR")} bedelle ${winner.name} oyuncusuna satıldı.`;
  } else {
    logLine = `🔨 Açık artırmada kimse teklif vermedi; ${auc.tileName} bankada kaldı.`;
  }

  updates["logs"] = pushLogs(roomState.logs, logLine);
  await patchRoomState(updates);
  await finishDecision(activePlayer);
}

async function payJailBail(player) {
  if (player.money < 5000) return alert("Yeterli bakiyen yok!");
  const updates = {
    [`players/${player.id}/money`]: player.money - 5000,
    [`players/${player.id}/inJail`]: false,
    [`players/${player.id}/jailTurns`]: 0,
    lastTransfer: makeTransferObj(player.name, "Kodes Kefaleti", 5000, false),
    logs: pushLogs(roomState.logs, `${player.name} 5.000 kefalet ödeyerek Kodes'ten çıktı.`)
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
    logs: pushLogs(roomState.logs, `${player.name} Kodes Kartı kullanarak özgür kaldı.`)
  });
}

document.getElementById("bankruptBtn").onclick = async () => {
  if (isSpectator) return;
  const me = roomState?.players?.[getMyId()];
  if (!me || me.bankrupt) return;
  const creditor = roomState.debtCreditorId ? roomState.players?.[roomState.debtCreditorId] : null;
  const targetMsg = creditor
    ? `Tüm varlıklarınız tasfiye edilip ${creditor.name} oyuncusuna (tapular ipotekli olarak) devredilecektir!`
    : `Tüm varlıklarınız bankaya devredilecektir!`;
  const ok = confirm(`İflas edip oyundan çekilmek istediğinize emin misiniz?\n${targetMsg}`);
  if (!ok) return;
  await handlePlayerBankruptcy(me, [], {}, roomState.debtCreditorId || null);
};

async function handlePlayerBankruptcy(player, extraLogs = [], baseUpdates = {}, explicitCreditorId = null) {
  playSfx("pay");
  const props = roomState.properties || {};
  const updates = { ...baseUpdates, debtCreditorId: null };
  const creditorId = explicitCreditorId || roomState.debtCreditorId || null;
  const creditor = creditorId && creditorId !== player.id && roomState.players?.[creditorId] && !roomState.players[creditorId].bankrupt
    ? roomState.players[creditorId]
    : null;

  let liquidatedCashFromAssets = 0;
  const ownedTileIds = [];

  TILES.forEach(t => {
    const pKey = `properties/${t.id}`;
    const currProp = updates[pKey] !== undefined ? updates[pKey] : props[t.id];
    if (!currProp || currProp.owner !== player.id) return;

    ownedTileIds.push(t.id);
    const h = currProp.houses || 0;
    const isMort = !!currProp.mortgaged;

    if (h > 0) liquidatedCashFromAssets += h * ((t.houseCost || 0) / 2);
    if (!isMort) liquidatedCashFromAssets += (t.price || 0) / 2;
  });

  const currentPlayerMoney = updates[`players/${player.id}/money`] !== undefined
    ? updates[`players/${player.id}/money`]
    : player.money;

  const finalBalanceAfterLiquidation = currentPlayerMoney + liquidatedCashFromAssets;
  const unpaidShortfall = finalBalanceAfterLiquidation < 0 ? Math.abs(finalBalanceAfterLiquidation) : 0;

  updates[`players/${player.id}/bankrupt`] = true;
  updates[`players/${player.id}/money`] = 0;

  const bLogs = [...extraLogs];

  if (creditor) {
    const creditorCurrentMoney = updates[`players/${creditor.id}/money`] !== undefined
      ? updates[`players/${creditor.id}/money`]
      : creditor.money;
    const correctedCreditorMoney = Math.max(0, creditorCurrentMoney - unpaidShortfall);
    const actualTransferredCash = Math.max(0, correctedCreditorMoney - (roomState.players[creditor.id]?.money || 0));

    updates[`players/${creditor.id}/money`] = correctedCreditorMoney;
    updates[`players/${creditor.id}/jailCards`] = (creditor.jailCards || 0) + (player.jailCards || 0);

    ownedTileIds.forEach(tid => {
      Object.keys(updates).forEach(k => {
        if (k.startsWith(`properties/${tid}/`)) delete updates[k];
      });
      updates[`properties/${tid}`] = {
        owner: creditor.id,
        houses: 0,
        mortgaged: true
      };
    });

    if (actualTransferredCash > 0) {
      updates["lastTransfer"] = makeTransferObj(player.name, creditor.name, actualTransferredCash, true);
    }
    bLogs.push(
      `🏳️ ${player.name} iflas etti! Tasfiye edilen ${actualTransferredCash.toLocaleString("tr-TR")} nakit ve ${ownedTileIds.length} adet ipotekli tapu alacaklı ${creditor.name} oyuncusuna devredildi.`
    );
  } else {
    ownedTileIds.forEach(tid => {
      Object.keys(updates).forEach(k => {
        if (k.startsWith(`properties/${tid}/`)) delete updates[k];
      });
      updates[`properties/${tid}`] = null;
    });
    bLogs.push(`🏳️ ${player.name} iflas etti! Tüm varlıkları tasfiye edilerek bankaya devredildi.`);
  }

  const playersAfter = getOrderedPlayers().map(p => p.id === player.id ? { ...p, bankrupt: true } : p);
  const aliveAfter = playersAfter.filter(p => !p.bankrupt);

  if (aliveAfter.length <= 1) {
    const winner = aliveAfter[0];
    playSfx("win");
    updates["phase"] = "ended";
    updates["winnerId"] = winner ? winner.id : null;
    updates["logs"] = pushLogs(roomState.logs, [...bLogs, `🏆 OYUN BİTTİ! Kazanan: ${winner ? winner.name : "Yok"}!`]);
    await patchRoomState(updates);
    return;
  }

  updates["logs"] = pushLogs(roomState.logs, bLogs);
  await patchRoomState(updates);

  const players = getOrderedPlayers();
  const activePlayer = players[roomState.turnIndex % players.length];
  if (activePlayer && activePlayer.id === player.id) {
    await advanceTurn([]);
  }
}

async function advanceTurn(extraLogs = []) {
  const players = getOrderedPlayers();
  const alive = players.filter(p => !p.bankrupt);
  if (alive.length <= 1) {
    const winner = alive[0];
    playSfx("win");
    await patchRoomState({
      phase: "ended",
      winnerId: winner ? winner.id : null,
      logs: pushLogs(roomState.logs, [...extraLogs, `🏆 OYUN BİTTİ! Kazanan: ${winner ? winner.name : "Yok"}!`])
    });
    return;
  }

  let nextIdx = (roomState.turnIndex + 1) % players.length;
  while (players[nextIdx].bankrupt) {
    nextIdx = (nextIdx + 1) % players.length;
  }

  const turnLogs = [...extraLogs, `➡️ Sıra ${players[nextIdx].name} oyuncusuna geçti.`];
  await patchRoomState({
    turnIndex: nextIdx,
    phase: "roll",
    debtCreditorId: null,
    turnEndsAt: nowMs() + TURN_DURATION_MS,
    doublesCount: 0,
    canRollAgain: false,
    logs: pushLogs(roomState.logs, turnLogs)
  });
}

// Bot Yapay Zekası
async function runBotTurn(bot) {
  if (isTokenAnimating || isSinglePaused || isSpectator) return;
  const phase = roomState.phase || "roll";
  const props = roomState.properties || {};
  const botProf = getBotProfile();

  if (phase === "roll") {
    if (bot.inJail) {
      if (bot.jailCards > 0) { await useJailCard(bot); return; }
      if (bot.money > 35000) { await payJailBail(bot); return; }
    }

    if (botProf.label !== "Kolay" && bot.money > botProf.buildBuffer + 20000) {
      const mortgagedTile = TILES.find(t => props[t.id]?.owner === bot.id && props[t.id]?.mortgaged && bot.money >= Math.round((t.price / 2) * 1.1) + botProf.buyBuffer);
      if (mortgagedTile) {
        const redeem = Math.round((mortgagedTile.price / 2) * 1.1);
        playSfx("pay");
        await patchRoomState({
          [`players/${bot.id}/money`]: bot.money - redeem,
          [`properties/${mortgagedTile.id}/mortgaged`]: false,
          logs: pushLogs(roomState.logs, `${bot.name}, ${mortgagedTile.name} ipoteğini kaldırdı (-${redeem.toLocaleString("tr-TR")}).`)
        });
        return;
      }
    }

    const ownedGroupTiles = TILES.filter(t => t.type === "prop" && props[t.id]?.owner === bot.id && ownsFullGroup(bot.id, t.group, props, true));
    for (const t of ownedGroupTiles) {
      const h = props[t.id].houses || 0;
      if (h < botProf.maxHousesGoal && canBuildEvenly(t, props) && bot.money > t.houseCost + botProf.buildBuffer) {
        playSfx("build");
        await patchRoomState({
          [`players/${bot.id}/money`]: bot.money - t.houseCost,
          [`properties/${t.id}/houses`]: h + 1,
          logs: pushLogs(roomState.logs, `${bot.name}, ${t.name} üzerine ${h + 1 === 5 ? "Otel (1🏨)" : "Ev"} inşa etti.`)
        });
        return;
      }
    }

    if (!roomState.pendingTrade && bot.money > 50000 && Math.random() < botProf.tradeOfferChance) {
      const humanTargets = getOrderedPlayers().filter(p => !p.isBot && !p.bankrupt);
      if (humanTargets.length > 0) {
        const targetHuman = humanTargets[0];
        for (const grp of GROUP_ORDER.slice(0, 8)) {
          const gTiles = TILES.filter(t => t.group === grp);
          const botOwned = gTiles.filter(t => props[t.id]?.owner === bot.id);
          const missing = gTiles.filter(t => props[t.id]?.owner === targetHuman.id && (props[t.id]?.houses || 0) === 0);
          if (botOwned.length === gTiles.length - 1 && missing.length === 1) {
            const targetTile = missing[0];
            const offerMult = botProf.label === "Zor" ? 1.55 : 1.35;
            const offerCash = Math.round(targetTile.price * offerMult);
            if (bot.money >= offerCash + botProf.buyBuffer) {
              await patchRoomState({
                pendingTrade: {
                  fromId: bot.id,
                  fromName: bot.name,
                  toId: targetHuman.id,
                  toName: targetHuman.name,
                  givePropIds: [],
                  wantPropIds: [targetTile.id],
                  giveCash: offerCash,
                  wantCash: 0,
                  giveJailCard: false,
                  wantJailCard: false
                },
                logs: pushLogs(roomState.logs, `🤖 ${bot.name}, ${targetTile.name} için ${targetHuman.name} oyuncusuna takas teklifi gönderdi!`)
              });
              return;
            }
          }
        }
      }
    }

    await handleRollDice(bot);
  } else if (phase === "decision") {
    const tile = TILES[bot.pos];
    const isBuyable = ["prop", "station", "utility"].includes(tile.type) && !props[tile.id];
    if (isBuyable && bot.money >= tile.price + botProf.buyBuffer) {
      await buyProperty(bot, tile);
    } else if (isBuyable) {
      await startAuction(tile);
    } else {
      await finishDecision(bot);
    }
  }
}

function handleSharedCardPopup() {
  const lc = roomState.lastCard;
  if (!lc || lc.id === lastShownCardId) return;
  lastShownCardId = lc.id;
  playSfx("alert");

  const frame = document.getElementById("cardOuterFrame");
  const typeEl = document.getElementById("cardModalType");
  if (lc.isChance) {
    frame.className = "bg-orange-50 text-slate-900 border-4 border-orange-500 rounded-2xl w-full max-w-[360px] min-h-[235px] p-5 flex flex-col justify-between shadow-2xl relative";
    typeEl.className = "text-lg font-black uppercase tracking-widest text-orange-600 mt-1";
  } else {
    frame.className = "bg-sky-50 text-slate-900 border-4 border-sky-500 rounded-2xl w-full max-w-[360px] min-h-[235px] p-5 flex flex-col justify-between shadow-2xl relative";
    typeEl.className = "text-lg font-black uppercase tracking-widest text-sky-600 mt-1";
  }

  document.getElementById("cardModalDrawer").textContent = `${lc.drawer} kart çekti:`;
  typeEl.textContent = lc.title;
  document.getElementById("cardModalText").textContent = lc.text;
  document.getElementById("cardModal").classList.remove("hidden");
}

window.dismissCardModal = () => document.getElementById("cardModal").classList.add("hidden");

function handleTransferToast() {
  const tr = roomState.lastTransfer;
  if (!tr || tr.id === lastTransferId) return;
  lastTransferId = tr.id;
  playSfx(tr.positive ? "coin" : "pay");

  const boardCenter = document.querySelector(".board-center");
  if (!boardCenter) return;
  const toast = document.createElement("div");
  toast.className = `transfer-toast px-3 py-1.5 rounded-full font-black text-xs shadow-xl border-2 ${
    tr.positive ? "bg-emerald-600 border-emerald-200 text-white" : "bg-rose-600 border-rose-200 text-white"
  }`;
  toast.textContent = `💸 ${tr.text}`;
  boardCenter.appendChild(toast);
  setTimeout(() => toast.remove(), 2450);
}

async function handleGameOverScreen(players) {
  const modal = document.getElementById("gameOverModal");
  if (roomState.phase !== "ended") {
    modal.classList.add("hidden");
    return;
  }

  if (gameMode === "single") localStorage.removeItem(SINGLE_SAVE_KEY);

  const props = roomState.properties || {};
  const stats = players.map(p => {
    const ownedTiles = TILES.filter(t => props[t.id]?.owner === p.id);
    const propValue = ownedTiles.reduce((acc, t) => {
      const h = props[t.id]?.houses || 0;
      const baseVal = props[t.id]?.mortgaged ? (t.price / 2) : t.price;
      return acc + baseVal + (h * (t.houseCost || 0));
    }, 0);
    return { ...p, propCount: ownedTiles.length, propValue, netWorth: p.bankrupt ? 0 : (p.money + propValue) };
  }).sort((a, b) => b.netWorth - a.netWorth);

  const winner = stats[0];
  document.getElementById("winnerSubtitle").textContent = `Şampiyon: ${winner ? winner.name : "-"}`;

  document.getElementById("gameOverStatsList").innerHTML = stats.map((s, idx) => `
    <div class="bg-slate-900 p-3 rounded-xl border ${idx === 0 ? 'border-amber-400' : 'border-slate-700'} space-y-1">
      <div class="flex justify-between font-black text-sm">
        <span>${idx + 1}. ${esc(s.name)} ${s.bankrupt ? '(İflas)' : ''}</span>
        <span class="text-emerald-400">${s.netWorth.toLocaleString("tr-TR")} Net Servet</span>
      </div>
      <div class="flex justify-between text-[11px] text-slate-400">
        <span>Nakit: <b>${s.money.toLocaleString("tr-TR")}</b></span>
        <span>Mülk: <b>${s.propCount} Tapu</b></span>
        <span>Kira Geliri: <b>${(s.rentEarned || 0).toLocaleString("tr-TR")}</b></span>
      </div>
    </div>
  `).join("");

  modal.classList.remove("hidden");

  if (!gameOverRecorded && !isSpectator && roomState.hostId === getMyId() && winner && !winner.isBot) {
    gameOverRecorded = true;
    await updateGlobalRecords(stats);
  }
}

async function updateGlobalRecords(stats) {
  await ensureAuth();
  const recRef = ref(db, "records");
  await runTransaction(recRef, (curr) => {
    const data = curr || {};
    stats.filter(s => !s.isBot).forEach(s => {
      if (!data.maxMoney || s.money > data.maxMoney.value) data.maxMoney = { name: s.name, value: s.money };
      if (!data.maxNetWorth || s.netWorth > data.maxNetWorth.value) data.maxNetWorth = { name: s.name, value: s.netWorth };
      if (!data.maxProps || s.propCount > data.maxProps.value) data.maxProps = { name: s.name, value: s.propCount };
      if (!data.maxRent || (s.rentEarned || 0) > data.maxRent.value) data.maxRent = { name: s.name, value: s.rentEarned || 0 };
    });
    return data;
  });
}

document.getElementById("openRecordsBtn").onclick = async () => {
  const body = document.getElementById("recordsBody");
  body.innerHTML = `<div class="text-center py-3 text-slate-400">Rekorlar yükleniyor...</div>`;
  document.getElementById("recordsModal").classList.remove("hidden");
  try {
    const snap = await get(ref(db, "records"));
    const r = snap.val() || {};
    body.innerHTML = `
      <div class="bg-slate-900 p-2.5 rounded-xl border border-slate-700 flex justify-between">
        <span>💎 En Yüksek Net Servet:</span>
        <b class="text-amber-400">${r.maxNetWorth ? `${esc(r.maxNetWorth.name)} (${r.maxNetWorth.value.toLocaleString("tr-TR")})` : "Henüz yok"}</b>
      </div>
      <div class="bg-slate-900 p-2.5 rounded-xl border border-slate-700 flex justify-between">
        <span>💵 En Çok Nakit Para:</span>
        <b class="text-emerald-400">${r.maxMoney ? `${esc(r.maxMoney.name)} (${r.maxMoney.value.toLocaleString("tr-TR")})` : "Henüz yok"}</b>
      </div>
      <div class="bg-slate-900 p-2.5 rounded-xl border border-slate-700 flex justify-between">
        <span>🏠 En Çok Mülk (Tapu):</span>
        <b class="text-sky-400">${r.maxProps ? `${esc(r.maxProps.name)} (${r.maxProps.value} Tapu)` : "Henüz yok"}</b>
      </div>
      <div class="bg-slate-900 p-2.5 rounded-xl border border-slate-700 flex justify-between">
        <span>📈 En Yüksek Kira Geliri:</span>
        <b class="text-purple-400">${r.maxRent ? `${esc(r.maxRent.name)} (${r.maxRent.value.toLocaleString("tr-TR")})` : "Henüz yok"}</b>
      </div>
    `;
  } catch (_) {
    body.innerHTML = `<div class="text-red-400">Rekorlar okunamadı.</div>`;
  }
};

// Tapu Senetleri & Toplu İpotek Kaldırma Kolaylığı
document.getElementById("toggleAllGroupsBtn").onclick = () => {
  const keys = Object.keys(expandedGroups);
  const anyClosed = keys.some(k => !expandedGroups[k]);
  keys.forEach(k => expandedGroups[k] = anyClosed);
  renderMyDeedsSection();
};

function renderMyDeedsSection() {
  if (isSpectator) return;
  const myId = getMyId();
  const container = document.getElementById("myDeedsGroupsContainer");
  const badge = document.getElementById("myPropCountBadge");
  const redeemAllBtn = document.getElementById("redeemAllMortgagesBtn");
  container.innerHTML = "";

  const props = roomState?.properties || {};
  const me = roomState?.players?.[myId];
  const myTiles = TILES.filter(t => props[t.id]?.owner === myId);

  badge.textContent = `${myTiles.length} Tapu`;

  // Tüm İpotekleri Tek Tıkla Çözme Butonu
  const mortgagedTiles = myTiles.filter(t => props[t.id]?.mortgaged);
  if (mortgagedTiles.length > 0 && me) {
    const totalRedeemCost = mortgagedTiles.reduce((sum, t) => sum + Math.round((t.price / 2) * 1.1), 0);
    redeemAllBtn.classList.remove("hidden");
    redeemAllBtn.textContent = `🔓 Tüm İpotekleri Çöz (${mortgagedTiles.length} Tapu • ${(totalRedeemCost / 1000).toFixed(1).replace(".0", "")} Bin)`;
    redeemAllBtn.disabled = me.money < totalRedeemCost;
    redeemAllBtn.className = me.money >= totalRedeemCost
      ? "bg-emerald-600 hover:bg-emerald-500 text-white font-black px-2.5 py-1 rounded-lg text-[11px] shadow"
      : "bg-slate-700 text-slate-400 font-bold px-2.5 py-1 rounded-lg text-[11px] cursor-not-allowed";

    redeemAllBtn.onclick = guarded(async () => {
      if (me.money < totalRedeemCost) return alert("Tüm ipotekleri çözmek için bakiyen yetersiz!");
      playSfx("coin");
      const updates = {
        [`players/${myId}/money`]: me.money - totalRedeemCost,
        logs: pushLogs(roomState.logs, `🔓 ${me.name}, ${mortgagedTiles.length} tapunun ipoteğini toplu olarak çözdü (-${totalRedeemCost.toLocaleString("tr-TR")}).`)
      };
      mortgagedTiles.forEach(t => {
        updates[`properties/${t.id}/mortgaged`] = false;
      });
      await patchRoomState(updates);
    });
  } else {
    redeemAllBtn.classList.add("hidden");
  }

  if (myTiles.length === 0) {
    container.innerHTML = `<div class="bg-slate-900/80 border border-slate-800 rounded-xl p-4 text-center text-xs text-slate-400">Henüz satın alınmış bir tapu senedin bulunmuyor.</div>`;
    return;
  }

  GROUP_ORDER.forEach(groupKey => {
    const groupAllTiles = TILES.filter(t => t.group === groupKey);
    const myGroupTiles = groupAllTiles.filter(t => props[t.id]?.owner === myId);
    if (myGroupTiles.length === 0) return;

    if (expandedGroups[groupKey] === undefined) expandedGroups[groupKey] = true;

    const isExpanded = expandedGroups[groupKey];
    const isFullSet = myGroupTiles.length === groupAllTiles.length;
    const isPropGroup = myGroupTiles[0].type === "prop";
    const fullSetUnmortgaged = isPropGroup && ownsFullGroup(myId, groupKey, props, true);

    const stock = getRemainingBankStock(props);
    const minH = isPropGroup ? Math.min(...myGroupTiles.map(t => props[t.id]?.houses || 0)) : 5;
    const tilesNeedingBuild = isPropGroup ? myGroupTiles.filter(t => (props[t.id]?.houses || 0) === minH && minH < 5) : [];
    const bulkCost = tilesNeedingBuild.reduce((sum, t) => sum + t.houseCost, 0);
    const hasStockForBulk = minH === 4 ? stock.hotelsLeft >= tilesNeedingBuild.length : stock.housesLeft >= tilesNeedingBuild.length;
    const canBulkBuild = fullSetUnmortgaged && tilesNeedingBuild.length > 1 && me && me.money >= bulkCost && hasStockForBulk;

    // Grup içi ipotekli tapular varsa grup başlığında hızlı çözme butonu
    const groupMortgaged = myGroupTiles.filter(t => props[t.id]?.mortgaged);
    const groupRedeemCost = groupMortgaged.reduce((s, t) => s + Math.round((t.price / 2) * 1.1), 0);
    const canGroupRedeem = groupMortgaged.length > 0 && me && me.money >= groupRedeemCost;

    const wrapper = document.createElement("div");
    wrapper.className = "rounded-xl border border-slate-700 bg-slate-900/90 overflow-hidden shadow";

    const headerBar = document.createElement("div");
    headerBar.style.background = GROUP_COLORS[groupKey] || "#334155";
    headerBar.className = "px-3 py-2 flex items-center justify-between cursor-pointer text-white gap-1 flex-wrap";
    headerBar.innerHTML = `
      <div class="flex items-center gap-2">
        <span class="text-xs font-black">${isExpanded ? "▼" : "▶"} ${GROUP_LABELS[groupKey]}</span>
        <span class="text-[10px] font-black px-2 py-0.5 rounded-full bg-black/40 border border-white/30">
          ${myGroupTiles.length}/${groupAllTiles.length} ${isFullSet && isPropGroup ? "• TAM SET (2x)" : ""}
        </span>
      </div>
      <div class="flex items-center gap-1.5">
        ${canGroupRedeem ? `<button class="group-redeem-btn bg-amber-400 hover:bg-amber-300 text-slate-950 font-black px-2 py-1 rounded-lg text-[10px] shadow">
          🔓 İpotek Çöz (${(groupRedeemCost/1000).toFixed(1).replace(".0","")}B)
        </button>` : ""}
        ${canBulkBuild ? `<button class="bulk-build-btn bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black px-2.5 py-1 rounded-lg text-[10px] shadow">
          Tüm Gruba ${minH === 4 ? "+Otel" : "+1 Kat"} (${bulkCost/1000}B)
        </button>` : ""}
      </div>
    `;

    headerBar.onclick = (e) => {
      if (e.target.closest(".bulk-build-btn") || e.target.closest(".group-redeem-btn")) return;
      expandedGroups[groupKey] = !expandedGroups[groupKey];
      renderMyDeedsSection();
    };

    const groupRedeemBtn = headerBar.querySelector(".group-redeem-btn");
    if (groupRedeemBtn) {
      groupRedeemBtn.onclick = guarded(async (e) => {
        e.stopPropagation();
        playSfx("coin");
        const updates = {
          [`players/${myId}/money`]: me.money - groupRedeemCost,
          logs: pushLogs(roomState.logs, `🔓 ${me.name}, ${GROUP_LABELS[groupKey]} ipoteklerini çözdü (-${groupRedeemCost.toLocaleString("tr-TR")}).`)
        };
        groupMortgaged.forEach(t => { updates[`properties/${t.id}/mortgaged`] = false; });
        await patchRoomState(updates);
      });
    }

    const bulkBtn = headerBar.querySelector(".bulk-build-btn");
    if (bulkBtn) {
      bulkBtn.onclick = guarded(async (e) => {
        e.stopPropagation();
        if (me.money < bulkCost) return alert("Toplu inşaat için yetersiz bakiye!");
        playSfx("build");
        const updates = {
          [`players/${myId}/money`]: me.money - bulkCost,
          logs: pushLogs(roomState.logs, `🏗️ ${me.name}, ${GROUP_LABELS[groupKey]} tüm arsalarına toplu ${minH === 4 ? "Otel" : "Ev"} inşa etti (-${bulkCost.toLocaleString("tr-TR")}).`)
        };
        tilesNeedingBuild.forEach(t => {
          updates[`properties/${t.id}/houses`] = (props[t.id]?.houses || 0) + 1;
        });
        await patchRoomState(updates);
      });
    }

    wrapper.appendChild(headerBar);

    if (isExpanded) {
      const cardsGrid = document.createElement("div");
      cardsGrid.className = "p-2.5 grid grid-cols-2 sm:grid-cols-3 gap-2.5";

      myGroupTiles.forEach(t => {
        const pd = props[t.id];
        const canBuild = fullSetUnmortgaged && !pd.mortgaged && canBuildEvenly(t, props);
        const canSell = t.type === "prop" && canSellEvenly(t, props);
        const groupHasNoHouses = t.type !== "prop" || groupAllTiles.every(gt => (props[gt.id]?.houses || 0) === 0);

        const headerBg = GROUP_COLORS[t.group] || "#334155";
        const hCount = pd.houses || 0;
        const effectiveBaseRent = isFullSet && hCount === 0 ? t.rent?.[0] * 2 : t.rent?.[0];
        const redeemCost = Math.round((t.price / 2) * 1.1);
        const canAffordRedeem = me && me.money >= redeemCost;

        const card = document.createElement("div");
        card.className = "bg-white text-slate-900 rounded-xl border-2 border-slate-400 overflow-hidden shadow-md flex flex-col justify-between";

        let rentRows = "";
        if (t.type === "prop") {
          rentRows = `
            <div class="flex justify-between"><span>Arsa Kirası ${isFullSet && hCount === 0 ? '<b class="text-emerald-700">(2x)</b>' : ''}:</span><b>${effectiveBaseRent.toLocaleString("tr-TR")}</b></div>
            <div class="flex justify-between"><span>1 Ev:</span><b>${t.rent[1].toLocaleString("tr-TR")}</b></div>
            <div class="flex justify-between"><span>2 Ev:</span><b>${t.rent[2].toLocaleString("tr-TR")}</b></div>
            <div class="flex justify-between"><span>3 Ev:</span><b>${t.rent[3].toLocaleString("tr-TR")}</b></div>
            <div class="flex justify-between"><span>4 Ev:</span><b>${t.rent[4].toLocaleString("tr-TR")}</b></div>
            <div class="flex justify-between"><span>Otel (1🏨):</span><b>${t.rent[5].toLocaleString("tr-TR")}</b></div>
            <div class="flex justify-between border-t border-slate-300 pt-0.5 mt-0.5"><span>Ev Maliyeti:</span><b>${t.houseCost.toLocaleString("tr-TR")}</b></div>
          `;
        } else if (t.type === "station") {
          rentRows = `
            <div>1 İskele/Gar: <b>2.500</b></div>
            <div>2 İskele/Gar: <b>5.000</b></div>
            <div>3 İskele/Gar: <b>10.000</b></div>
            <div>4 İskele/Gar: <b>20.000</b></div>
          `;
        } else {
          rentRows = `
            <div>1 İdare: <b>Zar x 400</b></div>
            <div>2 İdare: <b>Zar x 1.000</b></div>
          `;
        }

        const mortBtnClass = pd.mortgaged
          ? (canAffordRedeem ? "bg-emerald-600 text-white" : "bg-slate-400 text-slate-800")
          : "bg-amber-600 text-white";
        const mortBtnLabel = pd.mortgaged
          ? (canAffordRedeem ? `İpotek Çöz (-${redeemCost/1000}B)` : `Eksik: ${(redeemCost - me.money)/1000}B`)
          : `İpotek Et (+${(t.price/2)/1000}B)`;

        card.innerHTML = `
          <div>
            <div style="background:${headerBg}" class="p-1.5 text-center text-white font-black text-xs tracking-wide border-b-2 border-slate-800">
              <div class="truncate">${esc(t.name)}</div>
            </div>
            <div class="p-2 text-[10px] space-y-0.5 font-semibold">
              ${rentRows}
              <div class="flex justify-between text-slate-600 pt-0.5"><span>İpotek Değeri:</span><b>${(t.price / 2).toLocaleString("tr-TR")}</b></div>
              ${hCount > 0 ? `<div class="text-center font-black ${hCount === 5 ? 'text-red-600' : 'text-emerald-700'} pt-0.5">Durum: ${hCount === 5 ? "1🏨 Otel" : hCount + " Ev"}</div>` : ""}
              ${pd.mortgaged ? `<div class="text-center font-black text-red-600 pt-0.5">⚠️ İPOTEKLİ</div>` : ""}
            </div>
          </div>
          <div class="p-1.5 bg-slate-100 border-t border-slate-300 flex flex-wrap gap-1">
            ${canBuild ? `<button class="deed-build flex-1 bg-emerald-600 text-white font-black py-1 rounded text-[10px]">${hCount === 4 ? "+Otel" : "+Ev"} (${t.houseCost/1000}B)</button>` : ""}
            ${canSell ? `<button class="deed-sell flex-1 bg-rose-600 text-white font-black py-1 rounded text-[10px]">Yapı Sat (+${(t.houseCost/2)/1000}B)</button>` : ""}
            ${groupHasNoHouses ? `<button class="deed-mort flex-1 ${mortBtnClass} font-black py-1 rounded text-[10px]">${mortBtnLabel}</button>` : ""}
          </div>
        `;

        const buildBtn = card.querySelector(".deed-build");
        if (buildBtn) {
          buildBtn.onclick = guarded(async () => {
            if (me.money < t.houseCost) return alert("Yetersiz bakiye!");
            playSfx("build");
            await patchRoomState({
              [`players/${myId}/money`]: me.money - t.houseCost,
              [`properties/${t.id}/houses`]: hCount + 1,
              logs: pushLogs(roomState.logs, `${me.name}, ${t.name} üzerine ${hCount + 1 === 5 ? "Otel (1🏨)" : "Ev"} inşa etti.`)
            });
          });
        }

        const sellBtn = card.querySelector(".deed-sell");
        if (sellBtn) {
          sellBtn.onclick = guarded(async () => {
            const refund = t.houseCost / 2;
            playSfx("coin");
            await patchRoomState({
              [`players/${myId}/money`]: me.money + refund,
              [`properties/${t.id}/houses`]: hCount - 1,
              logs: pushLogs(roomState.logs, `${me.name}, ${t.name} üzerindeki yapıyı sattı (+${refund.toLocaleString("tr-TR")}).`)
            });
          });
        }

        const mortBtn = card.querySelector(".deed-mort");
        if (mortBtn) {
          mortBtn.onclick = guarded(async () => {
            const val = t.price / 2;
            if (!pd.mortgaged) {
              playSfx("coin");
              await patchRoomState({
                [`players/${myId}/money`]: me.money + val,
                [`properties/${t.id}/mortgaged`]: true,
                logs: pushLogs(roomState.logs, `${me.name}, ${t.name} tapusunu ipotek ettirdi (+${val.toLocaleString("tr-TR")}).`)
              });
            } else {
              if (me.money < redeemCost) return alert(`İpotek çözmek için ${(redeemCost - me.money).toLocaleString("tr-TR")} daha gerekiyor!`);
              playSfx("pay");
              await patchRoomState({
                [`players/${myId}/money`]: me.money - redeemCost,
                [`properties/${t.id}/mortgaged`]: false,
                logs: pushLogs(roomState.logs, `${me.name}, ${t.name} ipoteğini kaldırdı (-${redeemCost.toLocaleString("tr-TR")}).`)
              });
            }
          });
        }

        cardsGrid.appendChild(card);
      });

      wrapper.appendChild(cardsGrid);
    }

    container.appendChild(wrapper);
  });
}

// Takas Sistemi
window.adjustCashInput = (inputId, delta) => {
  const inp = document.getElementById(inputId);
  if (!inp) return;
  const curr = parseInt(inp.value) || 0;
  inp.value = Math.max(0, curr + delta);
};

document.getElementById("openTradeBtn").onclick = () => {
  if (isSpectator) return;
  const myId = getMyId();
  const body = document.getElementById("tradeModalBody");
  const allActivePlayers = getOrderedPlayers().filter(p => !p.bankrupt);
  const players = allActivePlayers.filter(p => p.id !== myId);
  const props = roomState?.properties || {};
  const me = roomState?.players?.[myId];
  const myTiles = TILES.filter(t => props[t.id]?.owner === myId && (props[t.id]?.houses || 0) === 0);

  if (players.length === 0) {
    body.innerHTML = `<div class="text-slate-400 text-center py-4">Takas yapılacak aktif rakip yok.</div>`;
    document.getElementById("tradeModal").classList.remove("hidden");
    return;
  }

  const balancesSummaryHTML = `
    <div class="bg-slate-950/90 border border-slate-700 rounded-xl p-2">
      <div class="text-[9px] font-black text-slate-400 uppercase mb-1">💰 Masadaki Oyuncuların Mevcut Bakiyeleri:</div>
      <div class="grid grid-cols-2 gap-1.5 text-[10px]">
        ${allActivePlayers.map(p => {
          const pawn = PAWNS[p.pawn] || PAWNS[0];
          return `
            <div class="flex items-center justify-between bg-slate-900 px-2 py-1 rounded border border-slate-800">
              <span class="truncate font-bold text-slate-200">${pawn.icon} ${esc(p.name)}</span>
              <span class="font-black text-emerald-400 ml-1">${p.money.toLocaleString("tr-TR")}</span>
            </div>
          `;
        }).join("")}
      </div>
    </div>
  `;

  body.innerHTML = `
    ${balancesSummaryHTML}
    <div>
      <label class="block font-bold mb-1">Teklif Gönderilecek Oyuncu:</label>
      <select id="tradeTargetSel" class="w-full bg-slate-900 border border-slate-600 rounded-lg p-2 text-white font-bold">
        ${players.map(p => `<option value="${esc(p.id)}">${esc(p.name)} (Bakiye: ${p.money.toLocaleString("tr-TR")})</option>`).join("")}
      </select>
    </div>
    <div class="grid grid-cols-2 gap-2.5">
      <div class="bg-slate-900 p-2 rounded-xl border border-emerald-700/60 space-y-1.5">
        <div class="font-black text-emerald-400">Senin Vereceklerin:</div>
        <div class="max-h-28 overflow-y-auto space-y-1 pr-1" id="givePropsCheckboxes">
          ${myTiles.length === 0 ? '<div class="text-slate-500 text-[10px]">Takasa uygun mülk yok</div>' :
            myTiles.map(t => `
              <label class="flex items-center gap-1.5 bg-slate-800 px-1.5 py-1 rounded cursor-pointer">
                <input type="checkbox" value="${t.id}" class="give-prop-cb accent-emerald-500">
                <span class="w-2.5 h-2.5 rounded-sm shrink-0" style="background:${GROUP_COLORS[t.group]}"></span>
                <span class="truncate text-[10px] font-bold">${esc(t.name)}</span>
              </label>
            `).join("")}
        </div>
        ${(me?.jailCards || 0) > 0 ? `
          <label class="flex items-center gap-1.5 bg-purple-950/60 border border-purple-700 px-1.5 py-1 rounded cursor-pointer text-[10px] font-bold text-purple-200">
            <input type="checkbox" id="giveJailCardCb" class="accent-purple-500">
            <span>🎟️ Kodes Çıkış Kartı Ver</span>
          </label>
        ` : ""}
        <div>
          <span class="text-[10px] text-slate-400">Nakit Ekle:</span>
          <div class="flex items-center gap-1 mt-0.5">
            <button type="button" onclick="adjustCashInput('tradeGiveCash', -1000)" class="bg-slate-700 hover:bg-slate-600 text-white font-black px-2 py-1 rounded text-xs">-1B</button>
            <input id="tradeGiveCash" type="number" value="0" step="1000" min="0" class="w-full min-w-0 text-center bg-slate-800 border border-slate-600 rounded-lg p-1 text-white font-bold text-xs">
            <button type="button" onclick="adjustCashInput('tradeGiveCash', 1000)" class="bg-emerald-700 hover:bg-emerald-600 text-white font-black px-2 py-1 rounded text-xs">+1B</button>
          </div>
        </div>
      </div>

      <div class="bg-slate-900 p-2 rounded-xl border border-sky-700/60 space-y-1.5">
        <div class="font-black text-sky-400">İstediklerin:</div>
        <div class="max-h-28 overflow-y-auto space-y-1 pr-1" id="wantPropsCheckboxes"></div>
        <div id="wantJailCardArea"></div>
        <div>
          <span class="text-[10px] text-slate-400">Nakit İste:</span>
          <div class="flex items-center gap-1 mt-0.5">
            <button type="button" onclick="adjustCashInput('tradeWantCash', -1000)" class="bg-slate-700 hover:bg-slate-600 text-white font-black px-2 py-1 rounded text-xs">-1B</button>
            <input id="tradeWantCash" type="number" value="0" step="1000" min="0" class="w-full min-w-0 text-center bg-slate-800 border border-slate-600 rounded-lg p-1 text-white font-bold text-xs">
            <button type="button" onclick="adjustCashInput('tradeWantCash', 1000)" class="bg-sky-700 hover:bg-sky-600 text-white font-black px-2 py-1 rounded text-xs">+1B</button>
          </div>
        </div>
      </div>
    </div>
    <button id="sendTradeBtn" class="w-full bg-indigo-600 hover:bg-indigo-500 text-white font-black py-2.5 rounded-xl shadow-lg">Takas Teklifi Gönder</button>
  `;

  const targetSel = document.getElementById("tradeTargetSel");
  const wantBox = document.getElementById("wantPropsCheckboxes");
  const wantJailArea = document.getElementById("wantJailCardArea");

  const refreshTargetProps = () => {
    const tid = targetSel.value;
    const targetPlayer = roomState.players[tid];
    const tTiles = TILES.filter(t => props[t.id]?.owner === tid && (props[t.id]?.houses || 0) === 0);
    wantBox.innerHTML = tTiles.length === 0
      ? '<div class="text-slate-500 text-[10px]">Rakibin uygun mülkü yok</div>'
      : tTiles.map(t => `
          <label class="flex items-center gap-1.5 bg-slate-800 px-1.5 py-1 rounded cursor-pointer">
            <input type="checkbox" value="${t.id}" class="want-prop-cb accent-sky-500">
            <span class="w-2.5 h-2.5 rounded-sm shrink-0" style="background:${GROUP_COLORS[t.group]}"></span>
            <span class="truncate text-[10px] font-bold">${esc(t.name)} (${t.price/1000}B)</span>
          </label>
        `).join("");

    wantJailArea.innerHTML = (targetPlayer?.jailCards || 0) > 0
      ? `<label class="flex items-center gap-1.5 bg-purple-950/60 border border-purple-700 px-1.5 py-1 rounded cursor-pointer text-[10px] font-bold text-purple-200">
          <input type="checkbox" id="wantJailCardCb" class="accent-purple-500">
          <span>🎟️ Kodes Çıkış Kartı İste</span>
         </label>`
      : "";
  };
  targetSel.onchange = refreshTargetProps;
  refreshTargetProps();

  document.getElementById("sendTradeBtn").onclick = guarded(async () => {
    const tid = targetSel.value;
    const target = roomState.players[tid];
    const givePropIds = [...document.querySelectorAll(".give-prop-cb:checked")].map(el => parseInt(el.value));
    const wantPropIds = [...document.querySelectorAll(".want-prop-cb:checked")].map(el => parseInt(el.value));
    const giveJailCard = !!document.getElementById("giveJailCardCb")?.checked;
    const wantJailCard = !!document.getElementById("wantJailCardCb")?.checked;
    const giveCash = Math.max(0, parseInt(document.getElementById("tradeGiveCash").value) || 0);
    const wantCash = Math.max(0, parseInt(document.getElementById("tradeWantCash").value) || 0);

    if (me.money < giveCash || target.money < wantCash) return alert("Nakit bakiyesi yetersiz!");
    if (givePropIds.length === 0 && wantPropIds.length === 0 && giveCash === 0 && wantCash === 0 && !giveJailCard && !wantJailCard) {
      return alert("En az bir varlık veya nakit seçmelisiniz.");
    }

    const tradePayload = {
      fromId: myId,
      fromName: me.name,
      toId: tid,
      toName: target.name,
      givePropIds,
      wantPropIds,
      giveCash,
      wantCash,
      giveJailCard,
      wantJailCard
    };

    if (target.isBot) {
      const botProf = getBotProfile();
      const giveVal = giveCash + (giveJailCard ? 5000 : 0) + givePropIds.reduce((s, id) => {
        const t = TILES[id];
        const gTiles = TILES.filter(gt => gt.group === t.group);
        const botHasOthers = gTiles.filter(gt => gt.id !== id && props[gt.id]?.owner === target.id).length === gTiles.length - 1;
        return s + t.price * (botHasOthers ? 1.5 : 1);
      }, 0);

      const wantVal = wantCash + (wantJailCard ? 5000 : 0) + wantPropIds.reduce((s, id) => {
        const t = TILES[id];
        const gTiles = TILES.filter(gt => gt.group === t.group);
        const playerCompletesSet = gTiles.filter(gt => gt.id !== id && props[gt.id]?.owner === myId).length === gTiles.length - 1;
        return s + t.price * (playerCompletesSet ? botProf.tradeKeepMult : 1.05);
      }, 0);

      if (giveVal >= wantVal) {
        await executeTrade(tradePayload);
      } else {
        await patchRoomState({
          logs: pushLogs(roomState.logs, `❌ ${target.name} (${botProf.label}), ${me.name} oyuncusunun takas teklifini yetersiz buldu ve reddetti.`)
        });
        alert(`${target.name} teklifi adil bulmadı ve reddetti!`);
      }
    } else {
      await patchRoomState({
        pendingTrade: tradePayload,
        logs: pushLogs(roomState.logs, `📩 ${me.name}, ${target.name} oyuncusuna takas teklifi gönderdi.`)
      });
    }
    closeModal("tradeModal");
  });

  document.getElementById("tradeModal").classList.remove("hidden");
};

function handleIncomingTrade() {
  const modal = document.getElementById("incomingTradeModal");
  const tr = roomState.pendingTrade;
  if (isSpectator || !tr || tr.toId !== getMyId()) {
    modal.classList.add("hidden");
    return;
  }

  const giveIds = Array.isArray(tr.givePropIds) ? tr.givePropIds : [];
  const wantIds = Array.isArray(tr.wantPropIds) ? tr.wantPropIds : [];

  const givePropNames = giveIds.length > 0 ? giveIds.map(id => esc(TILES[id]?.name)).join(", ") : "Mülk yok";
  const wantPropNames = wantIds.length > 0 ? wantIds.map(id => esc(TILES[id]?.name)).join(", ") : "Mülk yok";

  document.getElementById("incomingTradeDetails").innerHTML = `
    <div class="font-bold text-white"><b>${esc(tr.fromName)}</b> sana bir takas teklif etti:</div>
    <div class="p-2 bg-slate-800 rounded-lg border border-emerald-700/50">
      <div class="text-emerald-400 font-bold">Sana Verecekleri:</div>
      <div>• Mülkler: <b>${givePropNames}</b></div>
      <div>• Nakit: <b>${(tr.giveCash || 0).toLocaleString("tr-TR")}</b></div>
      ${tr.giveJailCard ? `<div>• Ekstra: <b>🎟️ 1 Kodes Çıkış Kartı</b></div>` : ""}
    </div>
    <div class="p-2 bg-slate-800 rounded-lg border border-amber-700/50">
      <div class="text-amber-400 font-bold">Senden İstedikleri:</div>
      <div>• Mülkler: <b>${wantPropNames}</b></div>
      <div>• Nakit: <b>${(tr.wantCash || 0).toLocaleString("tr-TR")}</b></div>
      ${tr.wantJailCard ? `<div>• Ekstra: <b>🎟️ 1 Kodes Çıkış Kartı</b></div>` : ""}
    </div>
  `;

  document.getElementById("rejectTradeBtn").onclick = async () => {
    await patchRoomState({
      pendingTrade: null,
      logs: pushLogs(roomState.logs, `❌ ${tr.toName}, ${tr.fromName} oyuncusunun takas teklifini reddetti.`)
    });
  };

  document.getElementById("acceptTradeBtn").onclick = guarded(async () => {
    await executeTrade(tr);
  });

  modal.classList.remove("hidden");
}

async function executeTrade(tr) {
  const sender = roomState.players[tr.fromId];
  const receiver = roomState.players[tr.toId];
  const props = roomState.properties || {};
  if (!sender || !receiver) return;

  const giveIds = Array.isArray(tr.givePropIds) ? tr.givePropIds : [];
  const wantIds = Array.isArray(tr.wantPropIds) ? tr.wantPropIds : [];

  const validGive = giveIds.every(id => props[id]?.owner === tr.fromId && (props[id]?.houses || 0) === 0);
  const validWant = wantIds.every(id => props[id]?.owner === tr.toId && (props[id]?.houses || 0) === 0);
  if (!validGive || !validWant || sender.money < (tr.giveCash || 0) || receiver.money < (tr.wantCash || 0)) {
    await patchRoomState({
      pendingTrade: null,
      logs: pushLogs(roomState.logs, `⚠️ Takas koşulları değiştiği için işlem otomatik iptal edildi.`)
    });
    return;
  }

  playSfx("coin");
  const updates = { pendingTrade: null };
  updates[`players/${tr.fromId}/money`] = sender.money - (tr.giveCash || 0) + (tr.wantCash || 0);
  updates[`players/${tr.toId}/money`] = receiver.money + (tr.giveCash || 0) - (tr.wantCash || 0);

  giveIds.forEach(id => { updates[`properties/${id}/owner`] = tr.toId; });
  wantIds.forEach(id => { updates[`properties/${id}/owner`] = tr.fromId; });

  let sJail = sender.jailCards || 0;
  let rJail = receiver.jailCards || 0;
  if (tr.giveJailCard && sJail > 0) { sJail -= 1; rJail += 1; }
  if (tr.wantJailCard && rJail > 0) { rJail -= 1; sJail += 1; }
  updates[`players/${tr.fromId}/jailCards`] = sJail;
  updates[`players/${tr.toId}/jailCards`] = rJail;

  updates["logs"] = pushLogs(roomState.logs, `🤝 ${tr.fromName} ile ${tr.toName} arasındaki takas onaylandı ve tamamlandı!`);
  await patchRoomState(updates);
}

function showTileDetails(tile) {
  const header = document.getElementById("tileModalHeader");
  const body = document.getElementById("tileModalBody");
  header.textContent = tile.name;
  header.style.background = tile.group ? GROUP_COLORS[tile.group] : "#334155";

  const props = roomState?.properties || {};
  const pData = props[tile.id];
  const owner = pData?.owner ? roomState.players[pData.owner] : null;
  const isFullSet = owner && tile.group ? ownsFullGroup(owner.id, tile.group, props) : false;

  if (tile.type === "prop") {
    body.innerHTML = `
      <div class="flex justify-between"><span>Fiyat:</span><b>${tile.price.toLocaleString("tr-TR")}</b></div>
      <div class="flex justify-between"><span>Arsa Kirası:</span><b>${tile.rent[0].toLocaleString("tr-TR")} ${isFullSet ? '(2x Set: ' + (tile.rent[0]*2).toLocaleString("tr-TR") + ')' : ''}</b></div>
      <div class="flex justify-between"><span>1 Ev:</span><b>${tile.rent[1].toLocaleString("tr-TR")}</b></div>
      <div class="flex justify-between"><span>2 Ev:</span><b>${tile.rent[2].toLocaleString("tr-TR")}</b></div>
      <div class="flex justify-between"><span>3 Ev:</span><b>${tile.rent[3].toLocaleString("tr-TR")}</b></div>
      <div class="flex justify-between"><span>4 Ev:</span><b>${tile.rent[4].toLocaleString("tr-TR")}</b></div>
      <div class="flex justify-between"><span>Otel (1🏨):</span><b>${tile.rent[5].toLocaleString("tr-TR")}</b></div>
      <div class="flex justify-between border-t border-slate-700 pt-1"><span>Ev / Otel Maliyeti:</span><b>${tile.houseCost.toLocaleString("tr-TR")}</b></div>
      <div class="flex justify-between"><span>Sahibi:</span><b class="text-emerald-400">${owner ? esc(owner.name) : "Satılık"}</b></div>
    `;
  } else if (tile.type === "station") {
    body.innerHTML = `
      <div class="flex justify-between border-b border-slate-700 pb-1"><span>Satın Alma Fiyatı:</span><b>${tile.price.toLocaleString("tr-TR")}</b></div>
      <div class="flex justify-between"><span>1 İskele / Gar Sahibi:</span><b>2.500</b></div>
      <div class="flex justify-between"><span>2 İskele / Gar Sahibi:</span><b>5.000</b></div>
      <div class="flex justify-between"><span>3 İskele / Gar Sahibi:</span><b>10.000</b></div>
      <div class="flex justify-between"><span>4 İskele / Gar Sahibi:</span><b>20.000</b></div>
      <div class="flex justify-between border-t border-slate-700 pt-1"><span>Sahibi:</span><b class="text-emerald-400">${owner ? esc(owner.name) : "Satılık"}</b></div>
    `;
  } else if (tile.type === "utility") {
    body.innerHTML = `
      <div class="flex justify-between border-b border-slate-700 pb-1"><span>Satın Alma Fiyatı:</span><b>${tile.price.toLocaleString("tr-TR")}</b></div>
      <div class="flex justify-between"><span>1 İdare Sahibi:</span><b>Atılan Zar x 400</b></div>
      <div class="flex justify-between"><span>2 İdare Sahibi:</span><b>Atılan Zar x 1.000</b></div>
      <div class="flex justify-between border-t border-slate-700 pt-1"><span>Sahibi:</span><b class="text-emerald-400">${owner ? esc(owner.name) : "Satılık"}</b></div>
    `;
  } else if (tile.type === "tax") {
    body.innerHTML = `<p>Bu kareye gelen oyuncu <b>${tile.amount.toLocaleString("tr-TR")}</b> vergi öder.</p>`;
  } else {
    body.innerHTML = `<p>${esc(tile.desc || "Özel oyun karesi.")}</p>`;
  }
  document.getElementById("tileModal").classList.remove("hidden");
}

document.getElementById("openLogBtn").onclick = () => {
  const list = document.getElementById("logModalList");
  const logs = roomState?.logs || [];
  list.innerHTML = logs.map((l, i) => `<div class="bg-slate-900 p-2 rounded-lg border ${i === 0 ? 'border-emerald-600 text-emerald-300' : 'border-slate-700'}">• ${esc(l)}</div>`).join("");
  document.getElementById("logModal").classList.remove("hidden");
};

window.closeModal = (id) => document.getElementById(id).classList.add("hidden");
