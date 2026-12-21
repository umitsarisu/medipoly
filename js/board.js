import { ownsFullGroup, canBuildEvenly, canSellEvenly } from "./deeds.js";
import { db, ref, runTransaction, getMyId, nowMs } from "./firebase.js";
import { GROUP_COLORS, TURN_DURATION_MS, TILES } from "./data.js";
import { playSfx } from "./sound.js";
import {
  store, esc, fmt, fmtBal, getBotProfile, getPlayerVisual,
  pushLogs, makeTransferObj, patchRoomState, triggerRender, guarded
} from "./state.js";

const JAIL_BARS_SVG = `
  <svg viewBox="0 0 36 36" class="w-6 h-6 sm:w-7 sm:h-7 mx-auto text-slate-800" fill="none" stroke="currentColor" stroke-width="3">
    <rect x="3" y="3" width="30" height="30" rx="3" stroke="#1e293b" fill="#cbd5e1"/>
    <line x1="10" y1="3" x2="10" y2="33" />
    <line x1="18" y1="3" x2="18" y2="33" />
    <line x1="26" y1="3" x2="26" y2="33" />
    <line x1="3" y1="18" x2="33" y2="18" stroke-width="2" />
  </svg>
`;

export function getGridCoords(id) {
  if (id === 0) return { row: 11, col: 11 };
  if (id > 0 && id < 10) return { row: 11, col: 11 - id };
  if (id === 10) return { row: 11, col: 1 };
  if (id > 10 && id < 20) return { row: 11 - (id - 10), col: 1 };
  if (id === 20) return { row: 1, col: 1 };
  if (id > 20 && id < 30) return { row: 1, col: 1 + (id - 20) };
  if (id === 30) return { row: 1, col: 11 };
  return { row: 1 + (id - 30), col: 11 };
}

export function buildBoard() {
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

export function renderBoardOwnership(players) {
  const props = store.roomState.properties || {};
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
  const weights = [2.05, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2.05];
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

export function animateTokens(players, onSettled) {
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

    const prevPos = store.renderedPositions[p.id];
    const targetPos = p.pos;
    const isVertSide = (targetPos > 10 && targetPos < 20) || (targetPos > 30 && targetPos < 40);
    const offsetX = isVertSide ? 0 : ((idx % 3) - 1) * 1.7;
    const offsetY = isVertSide ? ((idx % 3) - 1) * 1.7 : 0;

    if (prevPos === undefined || prevPos === targetPos || (targetPos === 10 && p.inJail)) {
      const c = getPawnTargetPercent(targetPos);
      el.style.left = (c.x + offsetX) + "%";
      el.style.top = (c.y + offsetY) + "%";
      store.renderedPositions[p.id] = targetPos;
    } else {
      anyStarted = true;
      if (el.dataset.animating === "1") return;
      el.dataset.animating = "1";
      store.isTokenAnimating = true;
      let stepPos = prevPos;
      const stepDelta = (store.roomState?.moveDir === -1) ? -1 : 1;

      const stepInterval = setInterval(() => {
        const latestTarget = store.roomState?.players?.[p.id]?.pos ?? targetPos;
        const latestJail = store.roomState?.players?.[p.id]?.inJail ?? false;

        if (latestTarget === 10 && latestJail) {
          clearInterval(stepInterval);
          el.dataset.animating = "0";
          store.isTokenAnimating = false;
          const jc = getPawnTargetPercent(10);
          el.style.left = (jc.x + offsetX) + "%";
          el.style.top = (jc.y + offsetY) + "%";
          store.renderedPositions[p.id] = 10;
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
          store.isTokenAnimating = false;
          store.renderedPositions[p.id] = latestTarget;
          if (onSettled) onSettled();
          triggerRender();
        }
      }, 155);
    }
  });

  if (!anyStarted && !store.isTokenAnimating && onSettled) onSettled();
}

function getEffectiveAuctionDurationMs(players, currentBid, hasBid, leaderId) {
  const baseMs = store.gameMode === "single" ? 5000 : 10000;
  const nextBid = hasBid ? currentBid + 1000 : currentBid;
  const prof = getBotProfile();
  const canAnyOpponentBid = (players || []).some(p => {
    if (p.bankrupt || p.id === leaderId) return false;
    if (p.isBot) return p.money >= nextBid + prof.buyBuffer;
    return p.money >= nextBid;
  });
  return canAnyOpponentBid ? baseMs : 3000;
}

function getRandomBotAuctionDelayMs() {
  // Her tur için 1.5 sn ile 2.2 sn arası doğal bekleme süresi
  return 1500 + Math.floor(Math.random() * 750);
}

// Canlı Açık Artırma
export async function startAuction(tile) {
  playSfx("alert");
  store.lastBotAuctionRoundKey = null;
  const players = Object.values(store.roomState?.players || {});
  const startPrice = Math.max(1000, Math.round((tile.price * 0.5) / 1000) * 1000);
  const durationMs = getEffectiveAuctionDurationMs(players, startPrice, false, null);

  const auctionData = {
    tileId: tile.id,
    tileName: tile.name,
    currentBid: startPrice,
    hasBid: false,
    leaderId: null,
    leaderName: "Henüz teklif yok",
    roundNum: 1,
    durationMs,
    botDelayMs: getRandomBotAuctionDelayMs(),
    endsAt: nowMs() + durationMs
  };
  await patchRoomState({
    phase: "auction",
    auction: auctionData,
    logs: pushLogs(store.roomState.logs, `🔨 ${tile.name} (Değer: ${fmt(tile.price)}) için %50 indirimli (${fmt(startPrice)}) açık artırma başladı!`)
  });
}

export function handleAuctionOverlay(players, advanceTurnFn) {
  const modal = document.getElementById("auctionModal");
  clearInterval(store.auctionInterval);
  const roomState = store.roomState;

  if (roomState.phase !== "auction" || !roomState.auction || store.isSinglePaused) {
    modal.classList.add("hidden");
    return;
  }

  const myId = getMyId();
  const auc = roomState.auction;
  const aucDurMs = auc.durationMs || getEffectiveAuctionDurationMs(players, auc.currentBid, auc.hasBid, auc.leaderId);
  const tile = TILES[auc.tileId];
  const me = roomState.players?.[myId];
  const nextBid = auc.hasBid ? auc.currentBid + 1000 : auc.currentBid;
  const amILeader = !store.isSpectator && auc.hasBid && auc.leaderId === myId;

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
  if (store.isSpectator) {
    actionArea.innerHTML = `<div class="text-sm font-bold text-purple-300 bg-purple-950/60 border border-purple-700 py-2.5 rounded-xl">👁️ İzleyici modundasın, açık artırmayı canlı takip ediyorsun.</div>`;
  } else if (amILeader) {
    actionArea.innerHTML = `<div class="text-sm font-black text-emerald-400 bg-emerald-950/60 border border-emerald-700 py-2.5 rounded-xl">✅ En yüksek teklif sende! Başka teklif gelmezse tapu senin.</div>`;
  } else if (me && !me.bankrupt && me.money >= nextBid) {
    actionArea.innerHTML = `<button id="placeBidBtn" class="w-full bg-emerald-600 hover:bg-emerald-500 active:scale-95 text-white font-black py-3 rounded-xl text-base shadow-lg">${auc.hasBid ? "+1.000 Artır" : "Açılış Teklifi Ver"} (${fmt(nextBid)})</button>`;
    document.getElementById("placeBidBtn").onclick = async () => {
      playSfx("coin");
      if (store.gameMode === "single") {
        const curr = store.roomState.auction;
        if (!curr || curr.leaderId === myId) return;
        const nb = curr.hasBid ? curr.currentBid + 1000 : curr.currentBid;
        const nextDur = getEffectiveAuctionDurationMs(players, nb, true, myId);
        await patchRoomState({
          auction: {
            ...curr,
            currentBid: nb,
            hasBid: true,
            leaderId: myId,
            leaderName: me.name,
            roundNum: (curr.roundNum || 1) + 1,
            durationMs: nextDur,
            botDelayMs: getRandomBotAuctionDelayMs(),
            endsAt: nowMs() + nextDur
          }
        });
      } else {
        await runTransaction(ref(db, `rooms/${store.currentRoom}/auction`), (current) => {
          if (!current || current.leaderId === myId) return current;
          const expectedNext = current.hasBid ? current.currentBid + 1000 : current.currentBid;
          if (me.money < expectedNext) return;
          const nextDur = getEffectiveAuctionDurationMs(players, expectedNext, true, myId);
          return {
            ...current,
            currentBid: expectedNext,
            hasBid: true,
            leaderId: myId,
            leaderName: me.name,
            roundNum: (current.roundNum || 1) + 1,
            durationMs: nextDur,
            botDelayMs: getRandomBotAuctionDelayMs(),
            endsAt: nowMs() + nextDur
          };
        });
      }
    };
  } else {
    actionArea.innerHTML = `<div class="text-sm font-bold text-red-400 py-2">Teklif vermek için bakiyen yetersiz.</div>`;
  }

  modal.classList.remove("hidden");

  store.auctionInterval = setInterval(async () => {
    const rs = store.roomState;
    if (!rs || rs.phase !== "auction" || !rs.auction || store.isSinglePaused) {
      clearInterval(store.auctionInterval);
      return;
    }
    const currAuc = rs.auction;
    const activeDur = currAuc.durationMs || aucDurMs;
    const remMs = Math.max(0, currAuc.endsAt - nowMs());
    const elapsedMs = activeDur - remMs;
    const rem = Math.ceil(remMs / 1000);
    document.getElementById("auctionTimerText").textContent = `${rem} sn`;

    const requiredBotWaitMs = currAuc.botDelayMs || 1700;
    if (!store.isSpectator && rs.hostId === getMyId() && elapsedMs >= requiredBotWaitMs && elapsedMs <= requiredBotWaitMs + 950) {
      const roundKey = `${currAuc.tileId}_${currAuc.roundNum || 1}_${currAuc.currentBid}`;
      if (store.lastBotAuctionRoundKey !== roundKey) {
        store.lastBotAuctionRoundKey = roundKey;
        const prof = getBotProfile();
        const bots = players.filter(p => p.isBot && !p.bankrupt && p.id !== currAuc.leaderId);
        const bidAmt = currAuc.hasBid ? currAuc.currentBid + 1000 : currAuc.currentBid;
        const maxBotPrice = Math.floor(tile.price * prof.auctionMaxMult);

        if (bidAmt <= maxBotPrice) {
          const bidder = bots.find(b => b.money >= bidAmt + prof.buyBuffer);
          if (bidder) {
            playSfx("coin");
            const nextDur = getEffectiveAuctionDurationMs(players, bidAmt, true, bidder.id);
            const nextBotDelay = getRandomBotAuctionDelayMs();
            if (store.gameMode === "single") {
              await patchRoomState({
                auction: {
                  ...currAuc,
                  currentBid: bidAmt,
                  hasBid: true,
                  leaderId: bidder.id,
                  leaderName: bidder.name,
                  roundNum: (currAuc.roundNum || 1) + 1,
                  durationMs: nextDur,
                  botDelayMs: nextBotDelay,
                  endsAt: nowMs() + nextDur
                }
              });
            } else {
              await runTransaction(ref(db, `rooms/${store.currentRoom}/auction`), (current) => {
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
                  durationMs: nextDur,
                  botDelayMs: nextBotDelay,
                  endsAt: nowMs() + nextDur
                };
              });
            }
          }
        }
      }
    }

    if (rem <= 0 && !store.isSpectator && rs.hostId === getMyId()) {
      clearInterval(store.auctionInterval);
      const activePlayer = players[rs.turnIndex % players.length];
      const updates = { auction: null };
      let logMsg = "";

      if (currAuc.hasBid && currAuc.leaderId) {
        const winner = rs.players[currAuc.leaderId];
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

      if (rs.canRollAgain && activePlayer && !activePlayer.inJail && !activePlayer.bankrupt) {
        updates["phase"] = "roll";
        updates["turnEndsAt"] = nowMs() + TURN_DURATION_MS;
        updates["canRollAgain"] = false;
        updates["logs"] = pushLogs(rs.logs, [logMsg, `🎲 ${activePlayer.name} çift zar hakkıyla tekrar zar atıyor.`]);
        await patchRoomState(updates);
      } else {
        updates["logs"] = pushLogs(rs.logs, logMsg);
        await patchRoomState(updates);
        await advanceTurnFn([]);
      }
    }
  }, 300);
}

export function showPlayerPropertiesModal(player) {
  const props = store.roomState?.properties || {};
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

export function showTileDetails(tile) {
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
      <div class="flex justify-between text-sm text-slate-400"><span>Bankaya Satış (%90):</span><b>${fmt(Math.round((tile.price * 0.9) / 1000) * 1000)}</b></div>
    `;
  } else if (tile.type === "station") {
    body.innerHTML = `
      <div class="flex justify-between text-sm"><span>Tapu Fiyatı:</span><b>${fmt(tile.price)}</b></div>
      <div class="text-sm">1 İskele/Gar: <b>2.500</b> • 2 Adet: <b>5.000</b></div>
      <div class="text-sm">3 Adet: <b>10.000</b> • 4 Adet: <b>20.000</b></div>
      <div class="flex justify-between text-sm mt-1"><span>İpotek Değeri:</span><b>${fmt(tile.price / 2)}</b></div>
      <div class="flex justify-between text-sm text-slate-400"><span>Bankaya Satış (%90):</span><b>${fmt(Math.round((tile.price * 0.9) / 1000) * 1000)}</b></div>
    `;
  } else if (tile.type === "utility") {
    body.innerHTML = `
      <div class="flex justify-between text-sm"><span>Tapu Fiyatı:</span><b>${fmt(tile.price)}</b></div>
      <div class="text-sm">Tek İdare: <b>Zar x 400</b></div>
      <div class="text-sm">İki İdare Birden: <b>Zar x 1.000</b></div>
      <div class="flex justify-between text-sm mt-1"><span>İpotek Değeri:</span><b>${fmt(tile.price / 2)}</b></div>
      <div class="flex justify-between text-sm text-slate-400"><span>Bankaya Satış (%90):</span><b>${fmt(Math.round((tile.price * 0.9) / 1000) * 1000)}</b></div>
    `;
  } else {
    body.innerHTML = `<p class="text-sm">${esc(tile.desc || "Özel etkinlik karesi.")}</p>`;
  }

  // Eğer bu arsa/istasyon/idare bize aitse yönetim butonlarını ekle
  const rs = store.roomState;
  const myId = getMyId();
  const props = rs?.properties || {};
  const pData = props[tile.id];
  const me = rs?.players?.[myId];

  if (
    !store.isSpectator &&
    rs &&
    rs.status === "playing" &&
    rs.phase !== "ended" &&
    me &&
    !me.bankrupt &&
    pData &&
    pData.owner === myId &&
    ["prop", "station", "utility"].includes(tile.type)
  ) {
    const ctrlWrap = document.createElement("div");
    ctrlWrap.className = "mt-3 pt-3 border-t border-slate-700 flex flex-wrap gap-2 justify-center";

    const makeBtn = (label, cls, fn) => {
      const b = document.createElement("button");
      b.className = `${cls} hover:brightness-110 active:scale-95 text-white font-black px-3 py-2 rounded-xl text-xs transition`;
      b.textContent = label;
      b.onclick = guarded(async () => {
        await fn();
        showTileDetails(tile); // Kartı güncel haliyle yenile
      });
      return b;
    };

    const tileHasHouses = (pData.houses || 0) > 0;
    const groupHasAnyHouses = TILES.filter(t => t.group === tile.group).some(t => (props[t.id]?.houses || 0) > 0);

    // Ev / Otel Ekle
    if (
      tile.type === "prop" &&
      !pData.mortgaged &&
      ownsFullGroup(myId, tile.group, props, true) &&
      canBuildEvenly(tile, props) &&
      me.money >= tile.houseCost
    ) {
      const label = (pData.houses || 0) === 4 ? `+ Otel (${fmt(tile.houseCost)})` : `+ Ev (${fmt(tile.houseCost)})`;
      ctrlWrap.appendChild(makeBtn(label, "bg-emerald-600", async () => {
        playSfx("build");
        const prevM = me.money;
        const nextM = prevM - tile.houseCost;
        const nextH = (pData.houses || 0) + 1;
        await patchRoomState({
          [`players/${myId}/money`]: nextM,
          [`properties/${tile.id}/houses`]: nextH,
          logs: pushLogs(rs.logs, `🏗️ ${me.name}, ${tile.name} üzerine ${nextH === 5 ? "Otel" : nextH + ". Ev"} dikti ${fmtBal(prevM, -tile.houseCost, nextM)}.`)
        });
      }));
    }

    // Yapı Sat
    if (tile.type === "prop" && canSellEvenly(tile, props)) {
      const sellGain = tile.houseCost / 2;
      ctrlWrap.appendChild(makeBtn(`Yapı Sat (+${fmt(sellGain)})`, "bg-amber-600", async () => {
        playSfx("pay");
        const prevM = me.money;
        const nextM = prevM + sellGain;
        await patchRoomState({
          [`players/${myId}/money`]: nextM,
          [`properties/${tile.id}/houses`]: pData.houses - 1,
          logs: pushLogs(rs.logs, `🏚️ ${me.name}, ${tile.name} yapısını sattı ${fmtBal(prevM, sellGain, nextM)}.`)
        });
      }));
    }

    // İpotek Et / Kaldır
    if (!pData.mortgaged && !tileHasHouses && !groupHasAnyHouses) {
      const mortVal = tile.price / 2;
      ctrlWrap.appendChild(makeBtn(`İpotek Et (+${fmt(mortVal)})`, "bg-rose-700", async () => {
        playSfx("pay");
        const prevM = me.money;
        const nextM = prevM + mortVal;
        await patchRoomState({
          [`players/${myId}/money`]: nextM,
          [`properties/${tile.id}/mortgaged`]: true,
          logs: pushLogs(rs.logs, `🏦 ${me.name}, ${tile.name} tapusunu ipotek etti ${fmtBal(prevM, mortVal, nextM)}.`)
        });
      }));
    } else if (pData.mortgaged) {
      const unmortCost = Math.round((tile.price / 2) * 1.1);
      if (me.money >= unmortCost) {
        ctrlWrap.appendChild(makeBtn(`İpotek Çöz (-${fmt(unmortCost)})`, "bg-sky-600", async () => {
          playSfx("coin");
          const prevM = me.money;
          const nextM = prevM - unmortCost;
          await patchRoomState({
            [`players/${myId}/money`]: nextM,
            [`properties/${tile.id}/mortgaged`]: false,
            logs: pushLogs(rs.logs, `🔓 ${me.name}, ${tile.name} ipoteğini kaldırdı ${fmtBal(prevM, -unmortCost, nextM)}.`)
          });
        }));
      }
    }

    // Bankaya Sat (ipoteksiz: %90, ipotekli: kalan %40 -> toplam %90)
    if (!tileHasHouses && !groupHasAnyHouses) {
      const sellRatio = pData.mortgaged ? 0.4 : 0.9;
      const bankSellGain = Math.round((tile.price * sellRatio) / 1000) * 1000;
      const labelTxt = pData.mortgaged ? `Bankaya Sat (+${fmt(bankSellGain)} | %40)` : `Bankaya Sat (+${fmt(bankSellGain)})`;
      ctrlWrap.appendChild(makeBtn(labelTxt, "bg-slate-700", async () => {
        if (!confirm(`${tile.name} tapusunu bankaya ${pData.mortgaged ? "kalan %40" : "%90"} değerine (${fmt(bankSellGain)}) satmak istiyor musunuz?`)) return;
        playSfx("pay");
        const prevM = me.money;
        const nextM = prevM + bankSellGain;
        await patchRoomState({
          [`players/${myId}/money`]: nextM,
          [`properties/${tile.id}`]: null,
          logs: pushLogs(rs.logs, `🏛️ ${me.name}, ${tile.name} tapusunu bankaya ${pData.mortgaged ? "ipotekli (kalan %40)" : "%90"} değerine sattı ${fmtBal(prevM, bankSellGain, nextM)}.`)
        });
        window.closeModal("tileModal");
      }));
    }

    if (ctrlWrap.children.length > 0) {
      body.appendChild(ctrlWrap);
    }
  }

  document.getElementById("tileModal").classList.remove("hidden");
}

export function openHeatmapModal() {
  if (!store.roomState) return;
  const stats = store.roomState.tileStats || {};
  const props = store.roomState.properties || {};
  const players = store.roomState.players || {};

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
}