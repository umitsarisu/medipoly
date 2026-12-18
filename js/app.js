import { db, ref, set, get, update, push, onValue, off, runTransaction, onDisconnect, query, limitToLast, ensureAuth, getMyId, nowMs } from "./firebase.js";
import { PAWNS, TURN_DURATION_MS, SINGLE_SAVE_KEY, TILES, CHANCE_CARDS, COMMUNITY_CARDS, GROUP_ORDER } from "./data.js";
import { isSoundEnabled, toggleSound, playSfx } from "./sound.js";
import {
  store, setRenderCallback, PLAYER_NAME_KEY, esc, fmt, fmtBal, guarded,
  getBotProfile, getPlayerVisual, getOrderedPlayers, pushLogs,
  makeTransferObj, createShuffledDeck, saveSingleGameToStorage,
  syncLobbyIndex, patchRoomState
} from "./state.js";
import {
  getRemainingBankStock, ownsFullGroup, calculateRent,
  hasLiquidatableAssets, renderMyDeedsSection
} from "./deeds.js";
import { openTradeModal, handleIncomingTrade, syncTradeAndCardLayout } from "./trade.js";
import {
  buildBoard, renderBoardOwnership, animateTokens, startAuction,
  handleAuctionOverlay, showPlayerPropertiesModal, openHeatmapModal
} from "./board.js";
import { scheduleBotTurnIfNeeded } from "./bot.js";

// Piyonları değiştirmeden bir miktar büyüt
if (!document.getElementById("pawnScaleFixStyle")) {
  const st = document.createElement("style");
  st.id = "pawnScaleFixStyle";
  st.textContent = `
    #tokensLayer .token,
    #tokensLayer > div {
      font-size: 1.35em !important;
      scale: 1.22;
      z-index: 25;
    }
  `;
  document.head.appendChild(st);
}

// Kalıcı Oyuncu İsmi Yükleme & Kaydetme
const playerNameInputEl = document.getElementById("playerNameInput");
if (playerNameInputEl) {
  const savedPlayerName = localStorage.getItem(PLAYER_NAME_KEY);
  if (savedPlayerName) playerNameInputEl.value = savedPlayerName;
  playerNameInputEl.addEventListener("input", () => {
    const val = playerNameInputEl.value.trim();
    if (val) localStorage.setItem(PLAYER_NAME_KEY, val);
    else localStorage.removeItem(PLAYER_NAME_KEY);
  });
}

function getPreferredPlayerName(fallback = "Oyuncu 1") {
  const typed = document.getElementById("playerNameInput")?.value.trim();
  if (typed) {
    localStorage.setItem(PLAYER_NAME_KEY, typed);
    return typed;
  }
  const stored = localStorage.getItem(PLAYER_NAME_KEY)?.trim();
  return stored || fallback;
}

// PWA Service Worker & Kurulum Desteği
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch(() => { });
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
    if (store.gameMode === "multi" && store.currentRoom && store.roomState) {
      if (store.roomState.players?.[myId]) {
        const r = ref(db, `rooms/${store.currentRoom}/players/${myId}/online`);
        await onDisconnect(r).set(false).catch(() => { });
        await set(r, true).catch(() => { });
      } else if (store.roomState.spectators?.[myId]) {
        const sr = ref(db, `rooms/${store.currentRoom}/spectators/${myId}/online`);
        await onDisconnect(sr).set(false).catch(() => { });
        await set(sr, true).catch(() => { });
      }
    }
  } else {
    dot.className = "w-2.5 h-2.5 rounded-full bg-amber-400 animate-pulse";
    txt.textContent = "Bağlanıyor...";
    txt.className = "text-amber-400 hidden sm:inline";
  }
});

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

// Duraklatma & Devam Ettirme (Bot donması tamamen engellendi)
function pauseSinglePlayerGame() {
  if (store.gameMode !== "single" || !store.roomState || store.roomState.status !== "playing" || store.roomState.phase === "ended" || store.isSinglePaused) return;
  store.isSinglePaused = true;
  store.singlePausedAt = Date.now();
  store.botScheduledForKey = null;
  clearTimeout(store.botTimer);
  clearInterval(store.turnTimerInterval);
  clearInterval(store.matchTimerInterval);
  clearInterval(store.extraTimePromptInterval);
  saveSingleGameToStorage();
  document.getElementById("pauseModal").classList.remove("hidden");
}

function resumeSinglePlayerGame() {
  if (store.gameMode !== "single" || !store.roomState) return;
  if (store.isSinglePaused) {
    const pausedDur = Date.now() - store.singlePausedAt;
    if (store.roomState.matchEndsAt) store.roomState.matchEndsAt += pausedDur;
    if (store.roomState.turnEndsAt) store.roomState.turnEndsAt += pausedDur;
    if (store.roomState.extraTimePrompt?.expiresAt) store.roomState.extraTimePrompt.expiresAt += pausedDur;
    store.isSinglePaused = false;
  }
  store.botScheduledForKey = null;
  clearTimeout(store.botTimer);
  document.getElementById("pauseModal").classList.add("hidden");
  renderState();
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden && store.gameMode === "single" && store.roomState?.status === "playing" && store.roomState?.phase !== "ended") {
    pauseSinglePlayerGame();
  }
});

window.addEventListener("pagehide", () => {
  if (store.gameMode === "single" && store.roomState?.status === "playing" && store.roomState?.phase !== "ended") {
    saveSingleGameToStorage();
  }
});

document.getElementById("pauseSingleBtn").onclick = () => pauseSinglePlayerGame();
document.getElementById("resumeFromPauseModalBtn").onclick = () => resumeSinglePlayerGame();
document.getElementById("saveAndExitSingleBtn").onclick = () => {
  saveSingleGameToStorage();
  document.getElementById("pauseModal").classList.add("hidden");
  window.returnToLobby(true);
};

document.getElementById("resumeSavedSingleBtn").onclick = () => {
  const raw = localStorage.getItem(SINGLE_SAVE_KEY);
  if (!raw) return;
  try {
    const parsed = JSON.parse(raw);
    store.gameMode = "single";
    store.isSpectator = false;
    store.currentRoom = "LOCAL";
    store.roomState = parsed.state;
    if (parsed.remMatchMs > 0) store.roomState.matchEndsAt = Date.now() + parsed.remMatchMs;
    store.roomState.turnEndsAt = Date.now() + TURN_DURATION_MS;
    store.isSinglePaused = false;
    store.botScheduledForKey = null;
    store.renderedPositions = {};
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
    window.closeModal(openModal);
    history.pushState({ screen: store.currentRoom ? "room" : "lobby" }, "");
    return;
  }

  if (store.currentRoom) {
    if (store.gameMode === "single" && store.roomState?.status === "playing" && store.roomState?.phase !== "ended") {
      pauseSinglePlayerGame();
      history.pushState({ screen: "game" }, "");
      return;
    }
    const ok = confirm(store.isSpectator ? "İzleyici modundan çıkıp ana menüye dönmek istiyor musunuz?" : "Oyundan çıkıp ana giriş ekranına dönmek istiyor musunuz?");
    if (ok) window.returnToLobby();
    else history.pushState({ screen: "room" }, "");
  }
});

window.returnToLobby = async (keepSingleSave = false) => {
  const prevMode = store.gameMode;
  const prevRoom = store.currentRoom;
  const prevIsSpec = store.isSpectator;
  const prevStatus = store.roomState?.status;
  const prevPhase = store.roomState?.phase;
  const prevHostId = store.roomState?.hostId;
  const prevPlayers = store.roomState?.players ? { ...store.roomState.players } : {};
  const prevLogs = store.roomState?.logs ? [...store.roomState.logs] : [];
  const myId = getMyId();

  // 1. Önce dinleyicileri, zamanlayıcıları ve arayüzü anında sıfırla (Ağ beklemesine takılmasın)
  if (store.roomListener) { try { off(store.roomListener); } catch (_) { } }
  if (store.chatListener) { try { off(store.chatListener); } catch (_) { } }

  store.gameMode = null;
  store.isSpectator = false;
  store.currentRoom = null;
  store.roomState = null;
  store.isSinglePaused = false;
  store.renderedPositions = {};
  store.isTokenAnimating = false;
  store.landingSettledLock = false;
  store.cardPauseLock = false;
  store.botScheduledForKey = null;
  store.botTradeCooldowns = {};

  const tokensLayer = document.getElementById("tokensLayer");
  if (tokensLayer) tokensLayer.innerHTML = "";

  clearTimeout(store.botTimer);
  clearInterval(store.turnTimerInterval);
  clearInterval(store.matchTimerInterval);
  clearInterval(store.auctionInterval);
  clearInterval(store.extraTimePromptInterval);

  document.getElementById("extraTimePromptModal")?.remove();
  document.getElementById("headerRoomBadge")?.classList.add("hidden");
  document.getElementById("spectatorHeaderBadge")?.classList.add("hidden");
  document.getElementById("matchTimerBadge")?.classList.add("hidden");
  document.getElementById("pauseSingleBtn")?.classList.add("hidden");
  document.getElementById("openHeatmapBtn")?.classList.add("hidden");
  document.getElementById("waitingScreen")?.classList.add("hidden");
  document.getElementById("gameScreen")?.classList.add("hidden");
  document.getElementById("gameOverModal")?.classList.add("hidden");
  document.getElementById("pauseModal")?.classList.add("hidden");
  document.getElementById("lobbyScreen")?.classList.remove("hidden");

  if (prevMode === "single" && !keepSingleSave) {
    localStorage.removeItem(SINGLE_SAVE_KEY);
  }
  checkSavedSingleGameBanner();
  window.history.replaceState({ screen: "lobby" }, "", window.location.pathname);

  // 2. Arka planda Firebase oda/lobi temizliğini güvenli şekilde yap
  if (prevMode === "multi" && prevRoom && myId) {
    try {
      if (prevIsSpec) {
        try { onDisconnect(ref(db, `rooms/${prevRoom}/spectators/${myId}/online`)).cancel(); } catch (_) { }
        await set(ref(db, `rooms/${prevRoom}/spectators/${myId}`), null);
      } else {
        const myName = prevPlayers[myId]?.name || "Oyuncu";
        try { onDisconnect(ref(db, `rooms/${prevRoom}/players/${myId}/online`)).cancel(); } catch (_) { }

        if (prevStatus === "waiting") {
          const remainingHumans = Object.values(prevPlayers).filter(p => p.id !== myId && !p.isBot && p.online !== false);
          if (remainingHumans.length === 0) {
            await set(ref(db, `rooms/${prevRoom}`), null);
            await set(ref(db, `lobby/${prevRoom}`), null);
          } else {
            const updates = {
              [`players/${myId}`]: null,
              logs: pushLogs(prevLogs, `🚪 ${myName} odadan ayrıldı.`)
            };
            if (prevHostId === myId) {
              updates["hostId"] = remainingHumans[0].id;
            }
            await update(ref(db, `rooms/${prevRoom}`), updates);
            await update(ref(db, `lobby/${prevRoom}`), {
              count: Object.keys(prevPlayers).length - 1,
              updatedAt: Date.now()
            }).catch(() => { });
          }
        } else if (prevPhase !== "ended") {
          await set(ref(db, `rooms/${prevRoom}/players/${myId}/online`), false);
        }
      }
    } catch (_) { }
  }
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

// Lobi Piyon & Bağımsız Renk Seçici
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
    pBtn.className = "p-2 rounded-xl border-2 flex items-center justify-center transition bg-slate-900 " + (idx === store.selectedPawn ? "border-emerald-400 scale-105" : "border-slate-700");
    pBtn.innerHTML = `<span class="text-2xl">${p.icon}</span>`;
    pBtn.onclick = () => {
      store.selectedPawn = idx;
      [...iconRow.children].forEach((c, i) => {
        c.className = "p-2 rounded-xl border-2 flex items-center justify-center transition bg-slate-900 " + (i === idx ? "border-emerald-400 scale-105" : "border-slate-700");
      });
    };
    iconRow.appendChild(pBtn);

    const cBtn = document.createElement("button");
    cBtn.type = "button";
    cBtn.className = "h-9 rounded-xl border-2 flex items-center justify-center transition " + (idx === store.selectedColorIdx ? "border-white scale-105 ring-2 ring-emerald-400" : "border-slate-700");
    cBtn.style.background = p.color;
    cBtn.onclick = () => {
      store.selectedColorIdx = idx;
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

buildBoard();
renderDieFace(document.getElementById("die1"), 1);
renderDieFace(document.getElementById("die2"), 1);
checkSavedSingleGameBanner();

function buildInitialGameObject(hostName, isSingle, uid) {
  const botPawn = [0, 1, 2, 3, 4, 5].find(i => i !== store.selectedPawn) ?? 1;
  const botColor = [0, 1, 2, 3, 4, 5].find(i => i !== store.selectedColorIdx) ?? 1;
  const players = {
    [uid]: {
      id: uid,
      name: hostName,
      pawn: store.selectedPawn,
      colorIdx: store.selectedColorIdx,
      money: 150000,
      pos: 0,
      inJail: false,
      jailTurns: 0,
      jailCards: 0,
      extraTimeUsed: 0,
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
      extraTimeUsed: 0,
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
  const name = getPreferredPlayerName("Oyuncu 1");
  store.gameMode = "single";
  store.isSpectator = false;
  store.currentRoom = "LOCAL";
  store.roomState = buildInitialGameObject(name, true, uid);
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
    const name = getPreferredPlayerName("Oyuncu 1");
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

    store.gameMode = "multi";
    store.isSpectator = false;
    store.roomState = initialData;
    connectToRoom(createdCode, false);
    renderState();
  } catch (err) {
    alert("Çok oyunculu oda açılamadı (" + (err?.code || err?.message || "Yetki Hatası") + "). Firebase ayarlarını kontrol edin.");
  } finally {
    btn.innerHTML = origHTML;
  }
});

// Çok Oyunculu Odaya Katılma
document.getElementById("joinRoomBtn").onclick = guarded(async () => {
  const code = document.getElementById("joinCodeInput").value.trim();
  const name = getPreferredPlayerName("Misafir");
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
        let chosenPawn = store.selectedPawn;
        if (usedPawns.includes(chosenPawn)) {
          chosenPawn = [0, 1, 2, 3, 4, 5].find(i => !usedPawns.includes(i)) ?? 0;
        }
        let chosenColor = store.selectedColorIdx;
        if (usedColors.includes(chosenColor)) {
          chosenColor = [0, 1, 2, 3, 4, 5].find(i => !usedColors.includes(i)) ?? 0;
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
          extraTimeUsed: 0,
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

    store.gameMode = "multi";
    store.isSpectator = enteringAsSpectator;
    store.roomState = data;
    connectToRoom(code, enteringAsSpectator);
    renderState();
  } catch (e) {
    alert("Odaya girilirken hata oluştu: " + e.message);
  }
});

function connectToRoom(code, asSpectator) {
  const myId = getMyId();
  store.currentRoom = code;
  store.isSpectator = asSpectator;
  store.gameOverRecorded = false;
  history.pushState({ screen: "room" }, "");

  if (asSpectator) {
    const specOnlineRef = ref(db, `rooms/${code}/spectators/${myId}/online`);
    set(specOnlineRef, true).catch(() => { });
    onDisconnect(specOnlineRef).set(false).catch(() => { });
  } else {
    const myOnlineRef = ref(db, `rooms/${code}/players/${myId}/online`);
    set(myOnlineRef, true).catch(() => { });
    onDisconnect(myOnlineRef).set(false).catch(() => { });
  }

  if (store.roomListener) off(store.roomListener);
  const rRef = ref(db, `rooms/${code}`);
  store.roomListener = onValue(rRef, (snap) => {
    if (!snap.exists()) return;
    store.roomState = snap.val();
    store.isSpectator = !store.roomState.players?.[getMyId()];
    if (!store.isSpectator) checkHostMigration();
    syncLobbyIndex();
    renderState();
  });

  if (store.chatListener) off(store.chatListener);
  const cRef = query(ref(db, `chat/${code}`), limitToLast(25));
  store.chatListener = onValue(cRef, (snap) => {
    renderChatMessages(snap.val());
  });
}

async function checkHostMigration() {
  const myId = getMyId();
  const rs = store.roomState;
  if (store.gameMode !== "multi" || store.isSpectator || !rs || !rs.players) return;
  const host = rs.players[rs.hostId];
  if (!host || host.online === false) {
    const candidates = getOrderedPlayers().filter(p => !p.isBot && !p.bankrupt && p.online !== false);
    if (candidates.length > 0 && candidates[0].id === myId) {
      await update(ref(db, `rooms/${store.currentRoom}`), {
        hostId: myId,
        logs: pushLogs(rs.logs, `👑 Oda yöneticiliği ${candidates[0].name} oyuncusuna devredildi.`)
      });
    }
  }
}

async function syncSettingsFromUI() {
  const rs = store.roomState;
  if (!rs || rs.hostId !== getMyId()) return;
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
  Object.keys(rs.players || {}).forEach(pid => {
    updates[`players/${pid}/money`] = startMoney;
  });
  await patchRoomState(updates);
}

["settingDuration", "settingBotDifficulty", "settingStartMoney", "settingParkingPool", "settingDoubleGo"].forEach(id => {
  document.getElementById(id).onchange = syncSettingsFromUI;
});

document.getElementById("shareInviteBtn").onclick = async () => {
  const baseUrl = window.location.href.split("?")[0];
  const inviteUrl = `${baseUrl}?oda=${store.currentRoom}`;
  const shareText = `Medipoly oyunuma katıl! Oda Kodu: ${store.currentRoom}\n${inviteUrl}`;
  if (navigator.share) {
    try { await navigator.share({ title: "Medipoly Daveti", text: shareText, url: inviteUrl }); } catch (_) { }
  } else {
    await navigator.clipboard.writeText(shareText);
    alert("Davet linki ve oda kodu panoya kopyalandı:\n" + inviteUrl);
  }
};

document.getElementById("addBotBtn").onclick = async () => {
  const rs = store.roomState;
  if (!rs || rs.hostId !== getMyId()) return alert("Sadece oda kurucusu bot ekleyebilir.");
  const list = Object.values(rs.players || {});
  if (list.length >= 6) return alert("Maksimum 6 oyuncu olabilir.");
  const usedPawns = list.map(p => p.pawn);
  const usedColors = list.map(p => p.colorIdx !== undefined ? p.colorIdx : p.pawn);
  const freePawn = [0, 1, 2, 3, 4, 5].find(i => !usedPawns.includes(i));
  const freeColor = [0, 1, 2, 3, 4, 5].find(i => !usedColors.includes(i));
  if (freePawn === undefined || freeColor === undefined) return;

  const existingNums = list.filter(p => p.isBot).map(p => parseInt(p.name.replace(/\D/g, "")) || 0);
  let nextNum = 1;
  while (existingNums.includes(nextNum)) nextNum++;

  const botId = "bot_" + Math.random().toString(36).slice(2, 7);
  const maxOrder = list.reduce((m, p) => Math.max(m, p.order ?? 0), -1);
  const startMoney = rs.settings?.startMoney || 150000;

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
      extraTimeUsed: 0,
      bankrupt: false,
      isBot: true,
      online: true,
      rentEarned: 0,
      order: maxOrder + 1
    },
    logs: pushLogs(rs.logs, `🤖 Bot ${nextNum} masaya eklendi.`)
  });
};

document.getElementById("leaveRoomBtn").onclick = () => window.returnToLobby();
const leaveBtn = document.getElementById("leaveRoomBtn");
if (leaveBtn) leaveBtn.onclick = () => window.returnToLobby();

["gameOverLobbyBtn", "gameOverReturnBtn", "backToLobbyBtn", "exitToLobbyBtn"].forEach(id => {
  const el = document.getElementById(id);
  if (el) el.onclick = () => window.returnToLobby();
});

document.querySelectorAll("#gameOverModal button").forEach(btn => {
  if (/ana menü|lobi|çıkış|ayrıl/i.test(btn.textContent || "")) {
    btn.onclick = () => window.returnToLobby();
  }
});

document.getElementById("startGameBtn").onclick = guarded(async () => {
  const rs = store.roomState;
  if (!rs || rs.hostId !== getMyId()) return alert("Oyunu sadece oda kurucusu başlatabilir.");
  const list = getOrderedPlayers();
  if (list.length < 2) return alert("Oyunu başlatmak için en az 2 oyuncu olmalı.");
  playSfx("coin");

  const durMin = rs.settings?.durationMin || 0;
  const matchEndsAt = durMin > 0 ? (nowMs() + durMin * 60000) : null;
  const diffLabel = getBotProfile().label;
  store.botTradeCooldowns = {};

  await patchRoomState({
    status: "playing",
    turnIndex: 0,
    phase: "opening_roll",
    openingRolls: {},
    openingTieIds: null,
    turnEndsAt: nowMs() + TURN_DURATION_MS,
    matchEndsAt,
    parkingPoolAmount: 0,
    rejectedTrades: {},
    tileStats: {},
    chanceDeck: createShuffledDeck(CHANCE_CARDS.length),
    communityDeck: createShuffledDeck(COMMUNITY_CARDS.length),
    logs: pushLogs(rs.logs, `🎲 Oyun başladı (Bot Zorluğu: ${diffLabel})! Sıralama için herkes büyük kırmızı zarı atıyor.`)
  });
});

// Sohbet & Emoji
function getMyDisplayName() {
  const myId = getMyId();
  if (store.roomState?.players?.[myId]) return store.roomState.players[myId].name;
  if (store.roomState?.spectators?.[myId]) return `👁️ ${store.roomState.spectators[myId].name}`;
  return "İzleyici";
}

document.getElementById("sendChatBtn").onclick = async () => {
  const input = document.getElementById("chatInput");
  const text = input.value.trim();
  if (!text || !store.currentRoom) return;
  const senderName = getMyDisplayName();
  input.value = "";
  if (store.gameMode === "single") {
    renderChatMessages({ local: { sender: senderName, text } });
    return;
  }
  await push(ref(db, `chat/${store.currentRoom}`), {
    sender: senderName,
    text,
    ts: Date.now()
  });
};

document.getElementById("chatInput").addEventListener("keydown", (e) => {
  if (e.key === "Enter") document.getElementById("sendChatBtn").click();
});

window.sendEmojiReaction = async (emoji) => {
  if (!store.currentRoom) return;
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
  const react = store.roomState?.lastReaction;
  if (react && react.id !== store.lastReactionId) {
    store.lastReactionId = react.id;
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

export function renderState() {
  const roomState = store.roomState;
  if (!roomState) return;
  const myId = getMyId();
  const players = getOrderedPlayers();
  const isHost = !store.isSpectator && roomState.hostId === myId;

  if (roomState.status === "waiting") {
    document.getElementById("lobbyScreen").classList.add("hidden");
    document.getElementById("gameScreen").classList.add("hidden");
    document.getElementById("waitingScreen").classList.remove("hidden");

    const isSingle = store.gameMode === "single";
    document.getElementById("multiCodeBanner").classList.toggle("hidden", isSingle);
    document.getElementById("singleSetupBanner").classList.toggle("hidden", !isSingle);
    document.getElementById("headerRoomBadge").textContent = isSingle ? "Tek Oyuncu" : `Oda: ${store.currentRoom}`;
    document.getElementById("headerRoomBadge").classList.remove("hidden");
    document.getElementById("spectatorHeaderBadge").classList.toggle("hidden", !store.isSpectator);
    document.getElementById("openHeatmapBtn").classList.add("hidden");

    document.getElementById("waitRoomCode").textContent = store.currentRoom;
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
      pBtn.disabled = !!pawnTakenBy || store.isSpectator;
      pBtn.className = `p-2 rounded-xl border-2 flex items-center justify-center transition ${isMyPawn ? "border-emerald-400 bg-slate-800 scale-105" :
        (pawnTakenBy || store.isSpectator) ? "border-slate-800 bg-slate-950 opacity-30 cursor-not-allowed" :
          "border-slate-700 bg-slate-900 hover:border-slate-500"
        }`;
      pBtn.innerHTML = `<span class="text-2xl">${p.icon}</span>`;
      if (!pawnTakenBy && !isMyPawn && myPlayer && !store.isSpectator) {
        pBtn.onclick = () => patchRoomState({ [`players/${myId}/pawn`]: idx });
      }
      iconGrid.appendChild(pBtn);

      const colorTakenBy = players.find(pl => (pl.colorIdx !== undefined ? pl.colorIdx : pl.pawn) === idx && pl.id !== myId);
      const isMyColor = myColorIdx === idx;
      const cBtn = document.createElement("button");
      cBtn.disabled = !!colorTakenBy || store.isSpectator;
      cBtn.style.background = p.color;
      cBtn.className = `h-9 rounded-xl border-2 flex items-center justify-center transition ${isMyColor ? "border-white scale-105 ring-2 ring-emerald-400" :
        (colorTakenBy || store.isSpectator) ? "border-slate-800 opacity-25 cursor-not-allowed" :
          "border-slate-700 hover:border-white/70"
        }`;
      cBtn.innerHTML = isMyColor ? `<span class="text-white font-black text-sm drop-shadow">✓</span>` : "";
      if (!colorTakenBy && !isMyColor && myPlayer && !store.isSpectator) {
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

  const isSingle = store.gameMode === "single";
  document.getElementById("headerRoomBadge").textContent = isSingle ? "Tek Oyuncu" : `Oda: ${store.currentRoom}`;
  document.getElementById("headerRoomBadge").classList.remove("hidden");
  document.getElementById("spectatorHeaderBadge").classList.toggle("hidden", !store.isSpectator);
  document.getElementById("pauseSingleBtn").classList.toggle("hidden", !isSingle);
  document.getElementById("openHeatmapBtn").classList.remove("hidden");
  document.getElementById("connStatusWrap").classList.toggle("hidden", isSingle);
  document.getElementById("chatSectionBox").classList.toggle("hidden", isSingle);

  const onlineSpecs = Object.values(roomState.spectators || {}).filter(s => s?.online !== false);
  document.getElementById("spectatorBanner").classList.toggle("hidden", !store.isSpectator);
  document.getElementById("spectatorCountText").textContent = onlineSpecs.length > 1
    ? `Seninle birlikte ${onlineSpecs.length} izleyici maçı takip ediyor.`
    : "Maçı canlı olarak takip ediyorsun.";
  document.getElementById("spectatorListBadge").textContent = onlineSpecs.length > 0 ? `(👁️ ${onlineSpecs.length} İzleyici)` : "";

  document.getElementById("openTradeBtn").classList.toggle("hidden", store.isSpectator);
  document.getElementById("bankruptBtn").classList.toggle("hidden", store.isSpectator);
  document.getElementById("myDeedsWrapperSection").classList.toggle("hidden", store.isSpectator);
  const secRow = document.getElementById("secondaryControlsRow");
  secRow.className = store.isSpectator ? "grid grid-cols-1 gap-2 pt-1" : "grid grid-cols-3 gap-2 pt-1";

  const poolBadge = document.getElementById("parkingPoolBadge");
  if (roomState.settings?.parkingPool) {
    poolBadge.classList.remove("hidden");
    poolBadge.textContent = `🅿️ ${fmt(roomState.parkingPoolAmount || 0)}`;
  } else {
    poolBadge.classList.add("hidden");
  }

  const activePlayer = players[roomState.turnIndex % players.length];
  const isMyTurn = !store.isSpectator && activePlayer && activePlayer.id === myId && !activePlayer.bankrupt;

  const stock = getRemainingBankStock(roomState.properties);
  document.getElementById("bankStockBadge").textContent = `🏠 ${stock.housesLeft} | 🏨 ${stock.hotelsLeft}`;
  document.getElementById("chanceCountBadge").textContent = Array.isArray(roomState.chanceDeck) ? roomState.chanceDeck.length : 16;
  document.getElementById("commCountBadge").textContent = Array.isArray(roomState.communityDeck) ? roomState.communityDeck.length : 16;

  // Üst Oyuncu Şeridi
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
  if (!store.isSpectator) renderMyDeedsSection();
  renderReactionPopup();
  handleAuctionOverlay(players, advanceTurn);
  handleExtraTimePromptOverlay();
  handleOpeningRollOverlay(players);
  if (!store.isSpectator) handleIncomingTrade();
  handleGameOverScreen(players);
  startTurnCountdown(activePlayer);
  startMatchCountdown();

  animateTokens(players, async () => {
    if (store.roomState?.pendingLanding && !store.landingSettledLock && !store.isSpectator && store.roomState.hostId === getMyId()) {
      store.landingSettledLock = true;
      try {
        await finalizePendingLanding();
      } finally {
        store.landingSettledLock = false;
      }
      return;
    }

    handleSharedCardPopup();
    handleTransferToast();

    // Şans / Kamu Fonu kartında piyon kısa süre durakladıktan sonra hedef kareye ilerler
    if (store.roomState?.pendingCardMove && !store.cardPauseLock && !store.isSinglePaused && !store.isSpectator && store.roomState.hostId === getMyId()) {
      store.cardPauseLock = true;
      setTimeout(async () => {
        try {
          const rsNow = store.roomState;
          const pcm = rsNow?.pendingCardMove;
          if (!pcm) return;
          await patchRoomState({
            pendingCardMove: null,
            moveDir: pcm.moveDir || 1,
            phase: "moving",
            [`players/${pcm.playerId}/pos`]: pcm.targetPos,
            pendingLanding: {
              playerId: pcm.playerId,
              targetPos: pcm.targetPos,
              passedGo: !!pcm.passedGo,
              diceSteps: pcm.diceSteps || 2,
              isDouble: !!pcm.isDouble,
              rentMultiplier: pcm.rentMultiplier || 1,
              extraLogs: []
            }
          });
        } finally {
          store.cardPauseLock = false;
        }
      }, 1500);
    }
  });

  scheduleBotTurnIfNeeded(activePlayer, {
    payPendingDebt,
    handlePlayerBankruptcy,
    useJailCard,
    payJailBail,
    handleRollDice,
    buyProperty,
    startAuction,
    finishDecision
  });
}

setRenderCallback(renderState);

// Borç Fazı Süre Bitiminde Ek Süre Sorma Modalı (Maks. 2 Kez, 1 Dakika Yanıt Süresi)
function handleExtraTimePromptOverlay() {
  clearInterval(store.extraTimePromptInterval);
  const rs = store.roomState;
  const prompt = rs?.extraTimePrompt;
  const existingModal = document.getElementById("extraTimePromptModal");

  if (!prompt || rs?.phase !== "debt" || store.isSinglePaused) {
    if (existingModal) existingModal.remove();
    return;
  }

  const myId = getMyId();
  const isTargetPlayer = !store.isSpectator && prompt.playerId === myId;
  const targetPlayer = rs.players?.[prompt.playerId];
  const usedCount = targetPlayer?.extraTimeUsed || 0;
  const remLeft = Math.max(0, 2 - usedCount);

  let modal = existingModal;
  if (!modal) {
    modal = document.createElement("div");
    modal.id = "extraTimePromptModal";
    modal.className = "fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4";
    document.body.appendChild(modal);
  }

  modal.innerHTML = `
    <div class="bg-slate-900 border-2 border-amber-500 rounded-2xl max-w-sm w-full p-5 text-center space-y-3 shadow-2xl">
      <div class="text-3xl">⏳</div>
      <h3 class="text-lg font-black text-amber-300">Süre Doldu — Ek Süre Talebi</h3>
      <p class="text-sm text-slate-200">
        ${isTargetPlayer
      ? `Ödeme yapmak için ek süre talep ediyor musun? <br><span class="text-xs text-slate-400">(Kalan Ek Süre Hakkın: <b>${remLeft}/2</b>)</span>`
      : `<b>${esc(targetPlayer?.name || "Oyuncu")}</b> için ek süre kararı bekleniyor...`}
      </p>
      <div class="text-xs font-black text-rose-300 bg-rose-950/70 border border-rose-700 py-1.5 px-3 rounded-lg" id="extraTimeCountdownTxt">
        Yanıt süresi: 60 sn (Yanıt verilmezse iflas eder)
      </div>
      ${isTargetPlayer ? `
        <div class="grid grid-cols-2 gap-2 pt-1">
          <button id="acceptExtraTimeBtn" class="bg-emerald-600 hover:bg-emerald-500 active:scale-95 text-white font-black py-2.5 rounded-xl text-xs shadow">
            ✅ Evet (+45 sn)
          </button>
          <button id="declineExtraTimeBtn" class="bg-rose-700 hover:bg-rose-600 active:scale-95 text-white font-black py-2.5 rounded-xl text-xs shadow">
            🏳️ Hayır (İflas Et)
          </button>
        </div>
      ` : ""}
    </div>
  `;

  if (isTargetPlayer) {
    document.getElementById("acceptExtraTimeBtn").onclick = guarded(async () => {
      playSfx("coin");
      const nextUsed = usedCount + 1;
      await patchRoomState({
        extraTimePrompt: null,
        turnEndsAt: nowMs() + 45000,
        [`players/${myId}/extraTimeUsed`]: nextUsed,
        logs: pushLogs(store.roomState.logs, `⏳ ${targetPlayer.name} borcunu düzenlemek için ek süre (+45 sn) aldı (${nextUsed}/2).`)
      });
    });

    document.getElementById("declineExtraTimeBtn").onclick = guarded(async () => {
      const debt = store.roomState.pendingDebt;
      await patchRoomState({ extraTimePrompt: null });
      await handlePlayerBankruptcy(targetPlayer, [`🏳️ ${targetPlayer.name} ek süre talep etmedi ve iflas etti.`], {}, debt?.creditorId || null);
    });
  }

  store.extraTimePromptInterval = setInterval(async () => {
    const currRs = store.roomState;
    const currPrompt = currRs?.extraTimePrompt;
    if (!currPrompt || currRs?.phase !== "debt" || store.isSinglePaused) {
      clearInterval(store.extraTimePromptInterval);
      return;
    }
    const sec = Math.max(0, Math.ceil((currPrompt.expiresAt - nowMs()) / 1000));
    const txtEl = document.getElementById("extraTimeCountdownTxt");
    if (txtEl) txtEl.textContent = `Yanıt süresi: ${sec} sn (Yanıt verilmezse iflas eder)`;

    if (sec <= 0 && !store.isSpectator && currRs.hostId === getMyId()) {
      clearInterval(store.extraTimePromptInterval);
      const pObj = currRs.players?.[currPrompt.playerId];
      const debt = currRs.pendingDebt;
      await patchRoomState({ extraTimePrompt: null });
      if (pObj && !pObj.bankrupt) {
        await handlePlayerBankruptcy(pObj, [`⏰ ${pObj.name} 1 dakika içinde ek süre yanıtı vermediği için iflas etti.`], {}, debt?.creditorId || null);
      }
    }
  }, 500);
}

function startMatchCountdown() {
  clearInterval(store.matchTimerInterval);
  const badge = document.getElementById("matchTimerBadge");
  const rs = store.roomState;
  if (!rs || !rs.matchEndsAt || rs.phase === "ended" || store.isSinglePaused) {
    if (!rs?.matchEndsAt) badge.classList.add("hidden");
    return;
  }
  badge.classList.remove("hidden");

  store.matchTimerInterval = setInterval(async () => {
    const curr = store.roomState;
    if (!curr || curr.phase === "ended" || store.isSinglePaused) return;
    const remMs = Math.max(0, curr.matchEndsAt - nowMs());
    const totalSec = Math.ceil(remMs / 1000);
    const mins = Math.floor(totalSec / 60);
    const secs = String(totalSec % 60).padStart(2, "0");
    badge.textContent = `⏳ ${mins}:${secs}`;

    if (remMs <= 0 && !store.isSpectator && curr.hostId === getMyId() && !store.isTokenAnimating) {
      clearInterval(store.matchTimerInterval);
      const players = getOrderedPlayers();
      const props = curr.properties || {};
      const ranked = players.filter(p => !p.bankrupt).map(p => {
        const val = TILES.filter(t => props[t.id]?.owner === p.id).reduce((s, t) => s + t.price + ((props[t.id]?.houses || 0) * (t.houseCost || 0)), 0);
        return { ...p, netWorth: p.money + val };
      }).sort((a, b) => b.netWorth - a.netWorth);
      const winner = ranked[0];
      playSfx("win");
      await patchRoomState({
        phase: "ended",
        winnerId: winner ? winner.id : null,
        logs: pushLogs(curr.logs, `⏳ Süre doldu! En yüksek net servetle şampiyon: ${winner ? winner.name : "-"}!`)
      });
    }
  }, 500);
}

function startTurnCountdown(activePlayer) {
  clearInterval(store.turnTimerInterval);
  const badge = document.getElementById("turnTimerBadge");
  const rs = store.roomState;
  if (!rs || rs.phase === "ended" || !activePlayer || store.isSinglePaused) {
    badge.textContent = "⏱️ --";
    return;
  }

  store.turnTimerInterval = setInterval(async () => {
    const curr = store.roomState;
    if (!curr || curr.phase === "ended" || curr.phase === "auction" || curr.phase === "card_pause" || curr.extraTimePrompt || store.isSinglePaused) return;
    const endsAt = curr.turnEndsAt || (nowMs() + TURN_DURATION_MS);
    const sec = Math.max(0, Math.ceil((endsAt - nowMs()) / 1000));
    badge.textContent = `⏱️ ${sec}s`;
    badge.className = sec <= 10
      ? "bg-red-900 text-red-200 border border-red-500 rounded-lg px-2 py-1 text-xs font-black animate-pulse"
      : "bg-slate-900/90 text-sky-300 border border-slate-700 rounded-lg px-2 py-1 text-xs font-black";

    if (sec <= 0 && !store.isSpectator && curr.hostId === getMyId() && !store.isTokenAnimating && !curr.pendingLanding && !curr.pendingCardMove) {
      clearInterval(store.turnTimerInterval);
      const tile = TILES[activePlayer.pos];
      const props = curr.properties || {};
      if (curr.phase === "roll") {
        await handleRollDice(activePlayer);
      } else if (curr.phase === "decision") {
        const isBuyable = ["prop", "station", "utility"].includes(tile.type) && !props[tile.id];
        if (isBuyable) await startAuction(tile);
        else await finishDecision(activePlayer);
      } else if (curr.phase === "debt") {
        const debt = curr.pendingDebt;
        if (debt && activePlayer.money >= debt.amount) {
          await payPendingDebt(activePlayer);
        } else if (!activePlayer.isBot && (activePlayer.extraTimeUsed || 0) < 2) {
          // Maksimum 2 kez ek süre talep etme hakkı sun (1 dk yanıt süresi)
          await patchRoomState({
            extraTimePrompt: {
              playerId: activePlayer.id,
              expiresAt: nowMs() + 60000
            }
          });
        } else {
          await handlePlayerBankruptcy(activePlayer, [`⏰ ${activePlayer.name} süresi dolduğu için borcunu ödeyemedi.`], {}, debt?.creditorId || null);
        }
      }
    }
  }, 500);
}

function renderActionButtons(activePlayer, isMyTurn) {
  const container = document.getElementById("primaryActions");
  container.innerHTML = "";
  const roomState = store.roomState;
  if (!activePlayer || roomState.phase === "ended") return;

  if (store.isSpectator) {
    container.innerHTML = `<div class="text-sm font-bold text-purple-300 py-1.5">👁️ İzleyici olarak izliyorsun • Sıra: <span class="text-white font-black">${esc(activePlayer.name)}</span></div>`;
    return;
  }

  if (roomState.phase === "moving" || roomState.phase === "card_pause" || roomState.pendingLanding || roomState.pendingCardMove) {
    container.innerHTML = `<div class="text-sm font-bold text-amber-300 py-2">👣 ${esc(activePlayer.name)} hamlesini tamamlıyor...</div>`;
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

// Donanımsal Kriptografik Rastgelelik ile Tam Bağımsız Zar Atışı (Modulo Sapmasız)
function rollSingleCryptoDie() {
  if (window.crypto && window.crypto.getRandomValues) {
    const buf = new Uint32Array(1);
    const limit = Math.floor(0x100000000 / 6) * 6;
    let val = 0;
    do {
      window.crypto.getRandomValues(buf);
      val = buf[0];
    } while (val >= limit);
    return (val % 6) + 1;
  }
  return Math.floor(Math.random() * 6) + 1;
}

function rollFairDicePair() {
  const d1 = rollSingleCryptoDie();
  const d2 = rollSingleCryptoDie();
  return [d1, d2];
}

// Zar Atma ve Hareket
async function handleRollDice(player) {
  const roomState = store.roomState;
  if (store.isTokenAnimating || roomState.pendingLanding || roomState.pendingCardMove) return;
  playSfx("dice");
  const d1El = document.getElementById("die1");
  const d2El = document.getElementById("die2");
  d1El.classList.add("dice-rolling");
  d2El.classList.add("dice-rolling");

  await new Promise(r => setTimeout(r, 420));
  d1El.classList.remove("dice-rolling");
  d2El.classList.remove("dice-rolling");

  const [d1, d2] = rollFairDicePair();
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
    logs: pushLogs(store.roomState.logs, stepLogs)
  };

  if (freedFromJail) {
    updates[`players/${player.id}/inJail`] = false;
    updates[`players/${player.id}/jailTurns`] = 0;
  }

  await patchRoomState(updates);
}

async function finalizePendingLanding() {
  const rs = store.roomState;
  const pl = rs?.pendingLanding;
  if (!pl) return;
  const player = rs.players?.[pl.playerId];
  if (!player || player.bankrupt) {
    await patchRoomState({ pendingLanding: null });
    return;
  }

  let money = player.money;
  const stepLogs = [...(pl.extraLogs || [])];
  const updates = { pendingLanding: null };

  const currVisits = rs.tileStats?.[pl.targetPos]?.visits || 0;
  updates[`tileStats/${pl.targetPos}/visits`] = currVisits + 1;

  if (pl.passedGo) {
    const goBonus = (pl.targetPos === 0 && rs.settings?.doubleGo) ? 40000 : 20000;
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
  const rs = store.roomState;
  const isChance = type === "chance";
  const deckKey = isChance ? "chanceDeck" : "communityDeck";
  const sourceCards = isChance ? CHANCE_CARDS : COMMUNITY_CARDS;
  let deck = Array.isArray(rs[deckKey]) ? [...rs[deckKey]] : createShuffledDeck(sourceCards.length);
  if (deck.length === 0) deck = createShuffledDeck(sourceCards.length);
  const cardIdx = deck.shift();
  if (deck.length === 0) deck = createShuffledDeck(sourceCards.length);
  updates[deckKey] = deck;
  return sourceCards[cardIdx] || sourceCards[0];
}

async function resolveLandingTile(player, targetPos, currentMoney, diceSteps, isDouble, stepLogs, updates, rentMultiplier = 1) {
  const rs = store.roomState;
  let pos = targetPos;
  let money = currentMoney;
  const tile = TILES[pos];
  const props = rs.properties || {};
  const useParkingPool = !!rs.settings?.parkingPool;
  let poolAcc = updates["parkingPoolAmount"] !== undefined ? updates["parkingPoolAmount"] : (rs.parkingPoolAmount || 0);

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
      updates["logs"] = pushLogs(rs.logs, [...stepLogs, `🚨 ${player.name} doğrudan Kodes'e gönderildi!`]);
      await patchRoomState(updates);
      await advanceTurn([]);
      return;
    } else if (card.action === "move") {
      // Önce Şans/Kamu Fonu karesinde kısa süre durakla ve kartı göster, sonra hedefe ilerle
      const passedGo = card.target < pos && card.target !== 10;
      updates["phase"] = "card_pause";
      updates["pendingCardMove"] = {
        playerId: player.id,
        targetPos: card.target,
        passedGo,
        diceSteps,
        isDouble,
        rentMultiplier: 1,
        moveDir: 1
      };
      updates["logs"] = pushLogs(rs.logs, stepLogs);
      await patchRoomState(updates);
      return;
    } else if (card.action === "back") {
      const backPos = (pos - card.steps + 40) % 40;
      updates["phase"] = "card_pause";
      updates["pendingCardMove"] = {
        playerId: player.id,
        targetPos: backPos,
        passedGo: false,
        diceSteps,
        isDouble,
        rentMultiplier: 1,
        moveDir: -1
      };
      updates["logs"] = pushLogs(rs.logs, stepLogs);
      await patchRoomState(updates);
      return;
    } else if (card.action === "nearest_station") {
      const stations = [5, 15, 25, 35];
      const nextSt = stations.find(s => s > pos) ?? stations[0];
      const passedGo = nextSt < pos;
      updates["phase"] = "card_pause";
      updates["pendingCardMove"] = {
        playerId: player.id,
        targetPos: nextSt,
        passedGo,
        diceSteps,
        isDouble,
        rentMultiplier: 2,
        moveDir: 1
      };
      updates["logs"] = pushLogs(rs.logs, stepLogs);
      await patchRoomState(updates);
      return;
    } else if (card.action === "nearest_utility") {
      const utils = [12, 28];
      const nextUt = utils.find(u => u > pos) ?? utils[0];
      const passedGo = nextUt < pos;
      updates["phase"] = "card_pause";
      updates["pendingCardMove"] = {
        playerId: player.id,
        targetPos: nextUt,
        passedGo,
        diceSteps,
        isDouble,
        rentMultiplier: 1000,
        moveDir: 1
      };
      updates["logs"] = pushLogs(rs.logs, stepLogs);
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
    updates["logs"] = pushLogs(rs.logs, stepLogs);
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
      updates["logs"] = pushLogs(rs.logs, stepLogs);
      await patchRoomState(updates);
      return;
    } else if (propState.owner !== player.id && !propState.mortgaged) {
      const owner = rs.players[propState.owner];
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
        updates[`tileStats/${tile.id}/rentTotal`] = (rs.tileStats?.[tile.id]?.rentTotal || 0) + rent;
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
    updates["logs"] = pushLogs(rs.logs, stepLogs);
    await patchRoomState(updates);
  } else {
    updates["pendingDebt"] = null;
    updates["logs"] = pushLogs(rs.logs, stepLogs);
    await patchRoomState(updates);
    await advanceTurn([]);
  }
}

async function triggerDebtPhase(player, currentCash, debtAmount, creditorId, reason, isDouble, stepLogs, updates, toParkingPool = false, isPayAll = false, rentTileId = null) {
  const rs = store.roomState;
  const missing = debtAmount - currentCash;
  const creditor = creditorId ? rs.players?.[creditorId] : null;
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
  updates["logs"] = pushLogs(rs.logs, stepLogs);
  await patchRoomState(updates);
}

async function payPendingDebt(player) {
  const rs = store.roomState;
  const debt = rs.pendingDebt;
  if (!debt || player.money < debt.amount) return;

  playSfx("pay");
  const payerPrev = player.money;
  const payerNew = payerPrev - debt.amount;
  const updates = {
    [`players/${player.id}/money`]: payerNew,
    pendingDebt: null,
    extraTimePrompt: null
  };
  const logs = [];

  if (debt.afterPaidAction === "jail_bail_move") {
    updates[`players/${player.id}/inJail`] = false;
    updates[`players/${player.id}/jailTurns`] = 0;
    if (rs.settings?.parkingPool) {
      updates["parkingPoolAmount"] = (rs.parkingPoolAmount || 0) + debt.amount;
    }
    updates["lastTransfer"] = makeTransferObj(player.name, "Banka (Kefalet)", debt.amount, false);
    updates["logs"] = pushLogs(rs.logs, `✅ ${player.name} zorunlu kefaleti ödedi ${fmtBal(payerPrev, -debt.amount, payerNew)}.`);
    await patchRoomState(updates);
    await startPawnMovement({ ...player, money: payerNew, inJail: false }, debt.diceSum || 2, rs.dice || [1, 1], false, 0, false, []);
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
  } else if (debt.creditorId && rs.players?.[debt.creditorId]) {
    const owner = rs.players[debt.creditorId];
    const ownerPrev = owner.money;
    const ownerNew = ownerPrev + debt.amount;
    updates[`players/${owner.id}/money`] = ownerNew;
    updates[`players/${owner.id}/rentEarned`] = (owner.rentEarned || 0) + debt.amount;
    if (debt.rentTileId !== null && debt.rentTileId !== undefined) {
      updates[`tileStats/${debt.rentTileId}/rentTotal`] = (rs.tileStats?.[debt.rentTileId]?.rentTotal || 0) + debt.amount;
    }
    updates["lastTransfer"] = makeTransferObj(player.name, owner.name, debt.amount, false);
    logs.push(
      `✅ ${player.name} ➔ ${owner.name} (${debt.reason}: ${fmt(debt.amount)}) ödedi | ${player.name}: ${fmtBal(payerPrev, -debt.amount, payerNew)} | ${owner.name}: ${fmtBal(ownerPrev, debt.amount, ownerNew)}`
    );
  } else {
    if (debt.toParkingPool && rs.settings?.parkingPool) {
      updates["parkingPoolAmount"] = (rs.parkingPoolAmount || 0) + debt.amount;
    }
    updates["lastTransfer"] = makeTransferObj(player.name, debt.toParkingPool ? "Otopark Havuzu" : "Banka", debt.amount, false);
    logs.push(`✅ ${player.name}, ${debt.reason} borcunu ödedi ${fmtBal(payerPrev, -debt.amount, payerNew)}.`);
  }

  if (rs.canRollAgain && !player.inJail) {
    updates["phase"] = "roll";
    updates["turnEndsAt"] = nowMs() + TURN_DURATION_MS;
    updates["canRollAgain"] = false;
    updates["logs"] = pushLogs(rs.logs, [...logs, `🎲 ${player.name} çift zar hakkıyla tekrar zar atıyor.`]);
    await patchRoomState(updates);
  } else {
    updates["logs"] = pushLogs(rs.logs, logs);
    await patchRoomState(updates);
    await advanceTurn([]);
  }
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
  updates["logs"] = pushLogs(store.roomState.logs, logLine);
  await patchRoomState(updates);
  await finishDecision({ ...player, money: nextM });
}

async function finishDecision(player) {
  const rs = store.roomState;
  if (rs.canRollAgain && !player.inJail && !player.bankrupt) {
    await patchRoomState({
      phase: "roll",
      turnEndsAt: nowMs() + TURN_DURATION_MS,
      canRollAgain: false,
      logs: pushLogs(rs.logs, `🎲 ${player.name} çift zar hakkıyla tekrar zar atıyor.`)
    });
  } else {
    await advanceTurn([]);
  }
}

async function payJailBail(player) {
  if (player.money < 5000) return alert("Kefalet için 5.000 nakit gerekli!");
  playSfx("pay");
  const rs = store.roomState;
  const prevM = player.money;
  const nextM = prevM - 5000;
  const updates = {
    [`players/${player.id}/money`]: nextM,
    [`players/${player.id}/inJail`]: false,
    [`players/${player.id}/jailTurns`]: 0,
    lastTransfer: makeTransferObj(player.name, "Banka (Kefalet)", 5000, false),
    turnEndsAt: nowMs() + TURN_DURATION_MS,
    logs: pushLogs(rs.logs, `🔓 ${player.name} kefalet ödeyerek Kodes'ten çıktı ${fmtBal(prevM, -5000, nextM)}.`)
  };
  if (rs.settings?.parkingPool) {
    updates["parkingPoolAmount"] = (rs.parkingPoolAmount || 0) + 5000;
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
    logs: pushLogs(store.roomState.logs, `🎟️ ${player.name} Ücretsiz Çıkış Kartı ile Kodes'ten çıktı.`)
  });
}

async function advanceTurn(extraLogs = []) {
  const rs = store.roomState;
  const players = getOrderedPlayers();
  const activeCount = players.filter(p => !p.bankrupt).length;

  if (activeCount <= 1) {
    const winner = players.find(p => !p.bankrupt);
    playSfx("win");
    await patchRoomState({
      phase: "ended",
      winnerId: winner ? winner.id : null,
      logs: pushLogs(rs.logs, [...extraLogs, `🏆 OYUN BİTTİ! Şampiyon: ${winner ? winner.name : "Yok"}!`])
    });
    return;
  }

  let nextIdx = (rs.turnIndex + 1) % players.length;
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
    pendingCardMove: null,
    extraTimePrompt: null,
    turnEndsAt: nowMs() + TURN_DURATION_MS,
    doublesCount: 0,
    canRollAgain: false,
    logs: pushLogs(rs.logs, [...extraLogs, `➡️ Sıra ${players[nextIdx].name} oyuncusuna geçti.`])
  });
}

async function handlePlayerBankruptcy(player, extraLogs = [], extraUpdates = {}, creditorId = null) {
  playSfx("alert");
  const rs = store.roomState;
  const props = rs.properties || {};
  const updates = {
    ...extraUpdates,
    [`players/${player.id}/bankrupt`]: true,
    [`players/${player.id}/money`]: 0,
    pendingDebt: null,
    extraTimePrompt: null
  };
  const playerCash = Math.max(0, player.money);
  const creditor = creditorId ? rs.players?.[creditorId] : null;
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
    updates["logs"] = pushLogs(rs.logs, [...allLogs, `🏆 OYUN BİTTİ! Şampiyon: ${winner ? winner.name : "Yok"}!`]);
    await patchRoomState(updates);
    return;
  }

  await patchRoomState(updates);
  const activePlayer = getOrderedPlayers()[store.roomState.turnIndex % getOrderedPlayers().length];
  if (activePlayer && activePlayer.id === player.id) {
    await advanceTurn(allLogs);
  } else if (allLogs.length > 0) {
    await patchRoomState({ logs: pushLogs(store.roomState.logs, allLogs) });
  }
}

document.getElementById("bankruptBtn").onclick = async () => {
  if (store.isSpectator) return;
  const myId = getMyId();
  const me = store.roomState.players?.[myId];
  if (!me || me.bankrupt) return;
  if (!confirm("İflas edip oyundan çekilmek istediğinize emin misiniz?")) return;
  const debtCreditor = (store.roomState.phase === "debt" && store.roomState.pendingDebt?.creditorId) ? store.roomState.pendingDebt.creditorId : null;
  await handlePlayerBankruptcy(me, [`🏳️ ${me.name} iflas etti ve oyundan çekildi!`], {}, debtCreditor);
};

document.getElementById("openTradeBtn").onclick = () => openTradeModal();
document.getElementById("openHeatmapBtn").onclick = () => openHeatmapModal();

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
  const rs = store.roomState;
  if (rs.phase !== "ended") {
    modal.classList.add("hidden");
    return;
  }

  localStorage.removeItem(SINGLE_SAVE_KEY);
  const props = rs.properties || {};
  const stats = players.map(p => {
    const ownedTiles = TILES.filter(t => props[t.id]?.owner === p.id);
    const propVal = ownedTiles.reduce((sum, t) => sum + t.price + ((props[t.id]?.houses || 0) * (t.houseCost || 0)), 0);
    return { ...p, propCount: ownedTiles.length, netWorth: p.money + propVal };
  }).sort((a, b) => b.netWorth - a.netWorth);

  const winner = players.find(p => p.id === rs.winnerId) || stats[0];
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

  if (!store.gameOverRecorded && winner && !winner.isBot && !store.isSpectator && winner.id === getMyId()) {
    store.gameOverRecorded = true;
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
    } catch (_) { }
  }
}

function handleSharedCardPopup() {
  const card = store.roomState.lastCard;
  if (card && card.id !== store.lastShownCardId) {
    store.lastShownCardId = card.id;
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
    syncTradeAndCardLayout();
  }
}

function handleTransferToast() {
  const tr = store.roomState.lastTransfer;
  if (tr && tr.id !== store.lastTransferId) {
    store.lastTransferId = tr.id;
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
  syncTradeAndCardLayout();
};

window.closeModal = (id) => {
  document.getElementById(id)?.classList.add("hidden");
  syncTradeAndCardLayout();
};

document.getElementById("openLogBtn").onclick = () => {
  const list = document.getElementById("logModalList");
  list.innerHTML = (store.roomState.logs || []).map(l => `<div class="border-b border-slate-700 pb-1.5 text-xs">• ${esc(l)}</div>`).join("");
  document.getElementById("logModal").classList.remove("hidden");
};

document.getElementById("toggleAllGroupsBtn").onclick = () => {
  const anyClosed = GROUP_ORDER.some(g => store.expandedGroups[g] === false);
  GROUP_ORDER.forEach(g => { store.expandedGroups[g] = anyClosed; });
  renderMyDeedsSection();
};

window.closeModal = (id) => document.getElementById(id).classList.add("hidden");
function handleOpeningRollOverlay(players) {
  const rs = store.roomState;
  const existing = document.getElementById("openingRollModal");

  if (!rs || rs.status !== "playing" || (rs.phase !== "opening_roll" && rs.phase !== "opening_result") || store.isSinglePaused) {
    if (existing) existing.remove();
    return;
  }

  let modal = existing;
  if (!modal) {
    modal = document.createElement("div");
    modal.id = "openingRollModal";
    modal.className = "fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-4";
    document.body.appendChild(modal);
  }

  // ---- SONUÇ (SIRALI LİSTE) EKRANI ----
  if (rs.phase === "opening_result") {
    const ordered = [...players].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    const finalScores = rs.openingFinalScores || {};
    const listHTML = ordered.map((p, i) => {
      const vis = getPlayerVisual(p);
      const raw = finalScores[p.id];
      const score = typeof raw === "object" && raw !== null ? raw.total : raw;
      return `
        <div class="flex items-center justify-between bg-slate-900 border ${i === 0 ? "border-amber-400" : "border-slate-700"} rounded-xl px-3 py-2">
          <div class="flex items-center gap-2">
            <span class="w-6 text-center font-black text-amber-400">${i + 1}.</span>
            <span class="text-lg">${vis.icon}</span>
            <span class="font-bold text-sm" style="color:${vis.color || "#fff"}">${esc(p.name)}</span>
          </div>
          <div class="text-sm font-black text-emerald-400">
            ${typeof score === "number" ? `Toplam: ${score}` : "-"}
          </div>
        </div>
      `;
    }).join("");

    modal.innerHTML = `
      <div class="bg-slate-800 border-2 border-amber-400 rounded-2xl max-w-sm w-full p-5 text-center space-y-4 shadow-2xl">
        <div>
          <h3 class="text-lg font-black text-amber-400">🏁 Sıralama Belirlendi!</h3>
          <p class="text-xs text-slate-300 mt-1">Oyuncular attıkları 2 zar toplamına göre sıralandı.</p>
        </div>
        <div class="space-y-1.5 text-left max-h-60 overflow-y-auto">
          ${listHTML}
        </div>
        ${!store.isSpectator && rs.hostId === getMyId()
        ? `<button id="startAfterOrderBtn" class="w-full bg-emerald-600 hover:bg-emerald-500 active:scale-95 text-white font-black py-3 rounded-xl text-base shadow-lg">▶️ Oyuna Başla</button>`
        : `<div class="text-xs font-bold text-slate-300 py-1">Oyun birazdan başlıyor...</div>`}
      </div>
    `;

    const startBtn = document.getElementById("startAfterOrderBtn");
    if (startBtn) {
      startBtn.onclick = guarded(async () => {
        playSfx("coin");
        await patchRoomState({
          phase: "roll",
          turnIndex: 0,
          openingRolls: null,
          openingTieIds: null,
          openingFinalScores: null,
          turnEndsAt: nowMs() + TURN_DURATION_MS
        });
      });
    }
    return;
  }

  // ---- ZAR ATMA EKRANI (2 BÜYÜK KIRMIZI ZAR) ----
  const myId = getMyId();
  const rolls = rs.openingRolls || {};
  const contenders = Array.isArray(rs.openingTieIds) && rs.openingTieIds.length > 0
    ? players.filter(p => rs.openingTieIds.includes(p.id))
    : players;

  const parseRoll = (r) => {
    if (!r) return null;
    if (typeof r === "number") return { d1: r, d2: 0, total: r };
    if (typeof r === "object" && typeof r.total === "number") return r;
    return null;
  };

  const myContender = contenders.find(p => p.id === myId);
  const myRollObj = parseRoll(rolls[myId]);
  const canIRoll = !store.isSpectator && !!myContender && !myRollObj;

  const d1Show = myRollObj?.d1 ?? 6;
  const d2Show = myRollObj?.d2 ?? 6;

  const listHTML = contenders.map(p => {
    const vis = getPlayerVisual(p);
    const r = parseRoll(rolls[p.id]);
    return `
      <div class="flex items-center justify-between bg-slate-900 border ${r ? "border-emerald-500/70" : "border-slate-700"} rounded-xl px-3 py-2">
        <div class="flex items-center gap-2">
          <span class="text-lg">${vis.icon}</span>
          <span class="font-bold text-sm" style="color:${vis.color || "#fff"}">${esc(p.name)}</span>
        </div>
        <div class="text-sm font-black ${r ? "text-amber-400" : "text-slate-500"}">
          ${r ? `🎲 ${r.d1} + ${r.d2} = ${r.total}` : "Bekliyor..."}
        </div>
      </div>
    `;
  }).join("");

  modal.innerHTML = `
    <div class="bg-slate-800 border-2 border-red-500 rounded-2xl max-w-sm w-full p-5 text-center space-y-4 shadow-2xl">
      <div>
        <h3 class="text-lg font-black text-white">🎲 Sıralama Zarları</h3>
        <p class="text-xs text-slate-300 mt-1">
          ${Array.isArray(rs.openingTieIds) && rs.openingTieIds.length > 0
      ? "Eşitlik oldu! Sadece eşit atanlar tekrar atıyor."
      : "En yüksek 2 zar toplamını atan oyuna ilk başlar!"}
        </p>
      </div>

      <div class="flex justify-center gap-4 py-2">
        <div id="openingBigRedDie1" class="w-20 h-20 rounded-2xl bg-gradient-to-br from-red-500 to-red-700 border-4 border-red-300 shadow-[0_8px_25px_rgba(220,38,38,0.55)] flex items-center justify-center text-white text-4xl font-black select-none">
          ${d1Show}
        </div>
        <div id="openingBigRedDie2" class="w-20 h-20 rounded-2xl bg-gradient-to-br from-red-500 to-red-700 border-4 border-red-300 shadow-[0_8px_25px_rgba(220,38,38,0.55)] flex items-center justify-center text-white text-4xl font-black select-none">
          ${d2Show}
        </div>
      </div>

      <div class="space-y-1.5 text-left max-h-48 overflow-y-auto">
        ${listHTML}
      </div>

      ${canIRoll
      ? `<button id="rollOpeningDieBtn" class="w-full bg-red-600 hover:bg-red-500 active:scale-95 text-white font-black py-3 rounded-xl text-base shadow-lg">🎲 2 Kırmızı Zarı At</button>`
      : `<div class="text-xs font-bold text-amber-300 py-1">${myRollObj ? `Sen ${myRollObj.d1} + ${myRollObj.d2} = ${myRollObj.total} attın, diğerleri bekleniyor...` : "Diğer oyuncular zar atıyor..."}</div>`}
    </div>
  `;

  if (canIRoll) {
    document.getElementById("rollOpeningDieBtn").onclick = guarded(async () => {
      playSfx("dice");
      const d1El = document.getElementById("openingBigRedDie1");
      const d2El = document.getElementById("openingBigRedDie2");
      if (d1El) d1El.classList.add("animate-spin");
      if (d2El) d2El.classList.add("animate-spin");
      await new Promise(r => setTimeout(r, 450));
      if (d1El) d1El.classList.remove("animate-spin");
      if (d2El) d2El.classList.remove("animate-spin");
      const d1 = rollSingleCryptoDie();
      const d2 = rollSingleCryptoDie();
      const total = d1 + d2;
      await patchRoomState({
        [`openingRolls/${myId}`]: { d1, d2, total },
        logs: pushLogs(rs.logs, `🎲 ${myContender.name} açılış zarında ${d1} + ${d2} = ${total} attı.`)
      });
    });
  }

  // Botların tıkanmadan tek seferde ardışık zar atması (host)
  if (!store.isSpectator && rs.hostId === myId) {
    const missingBots = contenders.filter(p => p.isBot && !parseRoll(rolls[p.id]));
    if (missingBots.length > 0 && !store.openingBotBusy) {
      store.openingBotBusy = true;
      (async () => {
        try {
          for (const b of missingBots) {
            await new Promise(r => setTimeout(r, 450));
            const curr = store.roomState;
            if (!curr || curr.phase !== "opening_roll") break;
            if (parseRoll(curr.openingRolls?.[b.id])) continue;

            const d1 = rollSingleCryptoDie();
            const d2 = rollSingleCryptoDie();
            const total = d1 + d2;
            await patchRoomState({
              [`openingRolls/${b.id}`]: { d1, d2, total },
              logs: pushLogs(curr.logs, `🎲 ${b.name} açılış zarında ${d1} + ${d2} = ${total} attı.`)
            });
          }
        } finally {
          store.openingBotBusy = false;
        }
      })();
      return;
    }

    const allRolled = contenders.every(p => !!parseRoll(rolls[p.id]));
    if (allRolled && !store.openingResolveBusy) {
      store.openingResolveBusy = true;
      setTimeout(async () => {
        try {
          const curr = store.roomState;
          if (!curr || curr.phase !== "opening_roll") return;
          const rMap = curr.openingRolls || {};
          const getTot = (id) => parseRoll(rMap[id])?.total || 0;
          const sorted = [...contenders].sort((a, b) => getTot(b.id) - getTot(a.id));
          const maxVal = getTot(sorted[0].id);
          const tiedTop = sorted.filter(p => getTot(p.id) === maxVal);

          if (tiedTop.length > 1) {
            await patchRoomState({
              openingTieIds: tiedTop.map(p => p.id),
              openingRolls: {},
              logs: pushLogs(curr.logs, `⚖️ Açılış zarında ${maxVal} ile eşitlik oldu! Eşit atanlar tekrar atıyor.`)
            });
          } else {
            const others = players.filter(p => !contenders.some(c => c.id === p.id))
              .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
            const finalOrder = [...sorted, ...others];
            const finalScores = {};
            finalOrder.forEach(p => {
              finalScores[p.id] = getTot(p.id) || (curr.openingFinalScores?.[p.id] ?? 0);
            });

            const updates = {
              phase: "opening_result",
              openingFinalScores: finalScores,
              openingTieIds: null,
              logs: pushLogs(curr.logs, `🏁 Sıralama belirlendi! İlk sıra ${finalOrder[0].name} (${maxVal}) oyuncusunda.`)
            };
            finalOrder.forEach((p, idx) => {
              updates[`players/${p.id}/order`] = idx;
            });
            await patchRoomState(updates);
          }
        } finally {
          store.openingResolveBusy = false;
        }
      }, 900);
    }
  }
}