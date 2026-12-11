import { db, ref, set, update, getMyId } from "./firebase.js";
import { PAWNS, SINGLE_SAVE_KEY, BOT_PROFILES } from "./data.js";

export const PLAYER_NAME_KEY = "medipoly_saved_player_name";

export const esc = (s) => String(s ?? "")
  .replace(/&/g, "&")
  .replace(/</g, "<")
  .replace(/>/g, ">")
  .replace(/"/g, "\u0026quot;")
  .replace(/'/g, "'");

export const fmt = (n) => Number(n || 0).toLocaleString("tr-TR");

export function fmtBal(prev, delta, next) {
  const sign = delta >= 0 ? "+" : "-";
  return `(${fmt(prev)} ${sign} ${fmt(Math.abs(delta))} = ${fmt(next)})`;
}

export let actionBusy = false;
export const guarded = (fn) => async (...args) => {
  if (actionBusy) return;
  actionBusy = true;
  try { await fn(...args); } finally { actionBusy = false; }
};

export const store = {
  selectedPawn: 0,
  selectedColorIdx: 0,
  gameMode: null,
  isSpectator: false,
  currentRoom: null,
  roomListener: null,
  chatListener: null,
  roomState: null,
  isSinglePaused: false,
  singlePausedAt: 0,
  renderedPositions: {},
  isTokenAnimating: false,
  landingSettledLock: false,
  cardPauseLock: false,
  botScheduledForKey: null,
  botTimer: null,
  auctionInterval: null,
  lastBotAuctionRoundKey: null,
  turnTimerInterval: null,
  matchTimerInterval: null,
  extraTimePromptInterval: null,
  lastShownCardId: null,
  lastTransferId: null,
  lastReactionId: null,
  gameOverRecorded: false,
  expandedGroups: {},
  botTradeCooldowns: {},
  renderCallback: null
};

export function setRenderCallback(fn) {
  store.renderCallback = fn;
}

export function triggerRender() {
  if (typeof store.renderCallback === "function") {
    store.renderCallback();
  }
}

export function getBotProfile() {
  const diff = store.roomState?.settings?.botDifficulty || "normal";
  return BOT_PROFILES[diff] || BOT_PROFILES.normal;
}

export function getPlayerVisual(player) {
  const pawnObj = PAWNS[player?.pawn ?? 0] || PAWNS[0];
  const colorObj = PAWNS[player?.colorIdx !== undefined ? player.colorIdx : (player?.pawn ?? 0)] || pawnObj;
  return { icon: pawnObj.icon, color: colorObj.color };
}

export function getOrderedPlayers() {
  if (!store.roomState || !store.roomState.players) return [];
  return Object.values(store.roomState.players).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

export function pushLogs(existingLogs, newLines) {
  const arr = Array.isArray(existingLogs) ? [...existingLogs] : [];
  const lines = Array.isArray(newLines) ? newLines : [newLines];
  lines.filter(Boolean).forEach(l => arr.unshift(l));
  return arr.slice(0, 85);
}

export function makeTransferObj(fromName, toName, amount, isPositive) {
  return {
    id: Date.now() + "_" + Math.random().toString(36).slice(2, 6),
    text: `${fromName} ➔ ${toName}: ${fmt(amount)}`,
    positive: isPositive
  };
}

export function createShuffledDeck(size) {
  const arr = Array.from({ length: size }, (_, i) => i);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function applyUpdatesToLocalObj(target, updates) {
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

export function saveSingleGameToStorage() {
  if (store.gameMode !== "single" || !store.roomState || store.roomState.status !== "playing") return;
  const remMatchMs = store.roomState.matchEndsAt ? Math.max(0, store.roomState.matchEndsAt - Date.now()) : 0;
  localStorage.setItem(SINGLE_SAVE_KEY, JSON.stringify({ state: store.roomState, remMatchMs, savedAt: Date.now() }));
}

export async function syncLobbyIndex() {
  if (store.gameMode !== "multi" || !store.currentRoom || !store.roomState) return;
  if (store.roomState.phase === "ended") {
    await set(ref(db, `lobby/${store.currentRoom}`), null).catch(() => {});
    return;
  }
  const pList = Object.values(store.roomState.players || {});
  const humanOnline = pList.some(p => !p.isBot && p.online !== false);
  if (!humanOnline || pList.length === 0) {
    await set(ref(db, `lobby/${store.currentRoom}`), null).catch(() => {});
    return;
  }
  const host = pList.find(p => p.id === store.roomState.hostId) || pList[0];
  const specCount = Object.values(store.roomState.spectators || {}).filter(s => s?.online !== false).length;
  await set(ref(db, `lobby/${store.currentRoom}`), {
    hostName: host ? host.name : "Masa",
    status: store.roomState.status,
    count: pList.length,
    spectatorCount: specCount,
    botDifficulty: store.roomState.settings?.botDifficulty || "normal",
    durationMin: store.roomState.settings?.durationMin || 0,
    parkingPool: !!store.roomState.settings?.parkingPool,
    updatedAt: Date.now()
  }).catch(() => {});
}

export async function patchRoomState(updates) {
  if (!store.roomState) return;
  if (store.gameMode === "single") {
    applyUpdatesToLocalObj(store.roomState, updates);
    saveSingleGameToStorage();
    triggerRender();
  } else if (store.currentRoom) {
    await update(ref(db, `rooms/${store.currentRoom}`), updates);
    if (updates.status || updates.players || updates.spectators || updates.settings) {
      syncLobbyIndex();
    }
  }
}

export function getMyIdSafe() {
  return getMyId();
}