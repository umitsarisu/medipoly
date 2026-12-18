import { getMyId } from "./firebase.js";
import { TILES } from "./data.js";
import { playSfx } from "./sound.js";
import { store, esc, fmt, fmtBal, guarded, getOrderedPlayers, getPlayerVisual, pushLogs, patchRoomState } from "./state.js";

function makeModalTransparent(modalId) {
  const modal = document.getElementById(modalId);
  if (!modal) return;
  // Dış arkaplan karartmasını kaldır, tahtaya tıklama/görme imkanı ver
  modal.classList.remove("bg-black/80", "bg-black/75", "bg-black/70", "bg-black/85", "bg-slate-950/80", "bg-slate-950/90", "backdrop-blur-sm", "backdrop-blur");
  modal.classList.add("bg-transparent", "pointer-events-none");
  const card = modal.firstElementChild;
  if (card) {
    card.classList.add("pointer-events-auto", "shadow-[0_0_40px_rgba(0,0,0,0.85)]", "border-2", "border-indigo-400/80");
  }
}

export function openTradeModal(preset = null) {
  if (store.isSpectator || !store.roomState) return;
  const myId = getMyId();
  const players = getOrderedPlayers().filter(p => p.id !== myId && !p.bankrupt);
  if (players.length === 0) return alert("Takas yapılacak aktif oyuncu yok.");

  const props = store.roomState.properties || {};
  const myProps = TILES.filter(t => props[t.id]?.owner === myId && (props[t.id]?.houses || 0) === 0);
  const body = document.getElementById("tradeModalBody");

  const initTargetId = preset?.targetId && players.some(p => p.id === preset.targetId) ? preset.targetId : players[0].id;
  const initOfferIds = new Set(preset?.offerTileIds || []);
  const initReqIds = new Set(preset?.requestTileIds || []);
  const initOfferCash = Math.max(0, Number(preset?.offerCash) || 0);
  const initReqCash = Math.max(0, Number(preset?.requestCash) || 0);

  const me = store.roomState.players[myId];
  const myVis = getPlayerVisual(me);

  body.innerHTML = `
    ${preset ? `<div class="bg-indigo-950/95 border border-indigo-500 text-indigo-200 px-3 py-2 rounded-xl text-xs font-extrabold">🔄 Karşı Teklif Modu — Şartları düzenleyip geri gönderebilirsin.</div>` : ""}
    <div>
      <label class="block font-bold text-slate-300 mb-1 text-sm">1. Hedef Oyuncuyu Seç:</label>
      <div class="flex items-center gap-2">
        <div id="tradeTargetBadge" class="w-10 h-10 rounded-xl bg-slate-900 border-2 border-slate-700 flex items-center justify-center text-xl shrink-0"></div>
        <select id="tradeTargetSelect" class="w-full bg-slate-900 border border-slate-700 rounded-lg p-2.5 text-white font-bold text-sm">
          ${players.map(p => {
    const vis = getPlayerVisual(p);
    return `<option value="${p.id}" style="color:${vis.color || '#ffffff'}; background-color:#0f172a;" ${p.id === initTargetId ? "selected" : ""}>${vis.icon} ${esc(p.name)} (Nakit: ${fmt(p.money)})</option>`;
  }).join("")}
        </select>
      </div>
    </div>

    <div class="grid grid-cols-2 gap-2">
      <div class="bg-slate-900/95 p-2.5 rounded-xl border border-slate-700">
        <div class="font-black text-emerald-400 mb-1.5 text-xs flex items-center gap-1">
          <span>${myVis.icon}</span>
          <span style="color:${myVis.color || "#34d399"}">Senin Vereceğin:</span>
        </div>
        <div id="myTradePropsList" class="space-y-1 max-h-36 overflow-y-auto">
          ${myProps.length === 0 ? `<div class="text-slate-500 text-xs">Tapu yok</div>` : myProps.map(t => `
            <label class="flex items-center gap-1.5 text-xs bg-slate-800 px-2 py-1.5 rounded cursor-pointer">
              <input type="checkbox" name="offerProp" value="${t.id}" ${initOfferIds.has(t.id) ? "checked" : ""} class="accent-emerald-500">
              <span class="truncate">${esc(t.name)}${props[t.id]?.mortgaged ? " (İpotekli)" : ""}</span>
            </label>
          `).join("")}
        </div>
      </div>

      <div class="bg-slate-900/95 p-2.5 rounded-xl border border-slate-700">
        <div id="targetTradeHeader" class="font-black text-amber-400 mb-1.5 text-xs flex items-center gap-1">
          Karşıdan İstediğin:
        </div>
        <div id="targetTradePropsList" class="space-y-1 max-h-36 overflow-y-auto"></div>
      </div>
    </div>

    <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
      <div class="bg-slate-900/95 p-2.5 rounded-xl border border-slate-700">
        <label class="block font-bold text-emerald-400 mb-1.5 text-xs">Vereceğin Nakit:</label>
        <div class="flex items-center gap-1">
          <button type="button" data-target="tradeOfferCash" data-step="-1000" class="cash-step-btn bg-rose-700 hover:bg-rose-600 active:scale-95 text-white font-black px-2 py-2 rounded-lg text-xs shrink-0">-1000</button>
          <input id="tradeOfferCash" type="number" min="0" step="1000" value="${initOfferCash}" class="w-full min-w-0 text-center bg-slate-950 border border-slate-700 rounded-lg py-2 px-1 text-white font-black text-sm">
          <button type="button" data-target="tradeOfferCash" data-step="1000" class="cash-step-btn bg-emerald-700 hover:bg-emerald-600 active:scale-95 text-white font-black px-2 py-2 rounded-lg text-xs shrink-0">+1000</button>
        </div>
      </div>

      <div class="bg-slate-900/95 p-2.5 rounded-xl border border-slate-700">
        <label class="block font-bold text-amber-400 mb-1.5 text-xs">İstediğin Nakit:</label>
        <div class="flex items-center gap-1">
          <button type="button" data-target="tradeReqCash" data-step="-1000" class="cash-step-btn bg-rose-700 hover:bg-rose-600 active:scale-95 text-white font-black px-2 py-2 rounded-lg text-xs shrink-0">-1000</button>
          <input id="tradeReqCash" type="number" min="0" step="1000" value="${initReqCash}" class="w-full min-w-0 text-center bg-slate-950 border border-slate-700 rounded-lg py-2 px-1 text-white font-black text-sm">
          <button type="button" data-target="tradeReqCash" data-step="1000" class="cash-step-btn bg-emerald-700 hover:bg-emerald-600 active:scale-95 text-white font-black px-2 py-2 rounded-lg text-xs shrink-0">+1000</button>
        </div>
      </div>
    </div>

    <button id="sendTradeBtn" class="w-full bg-indigo-600 hover:bg-indigo-500 active:scale-95 text-white font-black py-3 rounded-xl text-sm shadow-lg">
      ${preset ? "Karşı Teklifi Gönder" : "Teklifi Gönder"}
    </button>
  `;

  body.querySelectorAll(".cash-step-btn").forEach(btn => {
    btn.onclick = () => {
      const inp = document.getElementById(btn.dataset.target);
      if (!inp) return;
      const step = parseInt(btn.dataset.step) || 0;
      const curr = parseInt(inp.value) || 0;
      inp.value = Math.max(0, curr + step);
    };
  });

  const targetSel = document.getElementById("tradeTargetSelect");
  const refreshTargetProps = () => {
    const tid = targetSel.value;
    const tPlayer = store.roomState.players[tid];
    const tVis = getPlayerVisual(tPlayer);

    const badge = document.getElementById("tradeTargetBadge");
    if (badge) {
      badge.textContent = tVis.icon;
      badge.style.borderColor = tVis.color || "#334155";
    }
    const header = document.getElementById("targetTradeHeader");
    if (header) {
      header.innerHTML = `<span>${tVis.icon}</span><span style="color:${tVis.color || "#fbbf24"}" class="truncate">${esc(tPlayer?.name || "")} Tapuları:</span>`;
    }

    const tProps = TILES.filter(t => props[t.id]?.owner === tid && (props[t.id]?.houses || 0) === 0);
    const listBox = document.getElementById("targetTradePropsList");
    listBox.innerHTML = tProps.length === 0
      ? `<div class="text-slate-500 text-xs">Tapu yok</div>`
      : tProps.map(t => `
          <label class="flex items-center gap-1.5 text-xs bg-slate-800 px-2 py-1.5 rounded cursor-pointer">
            <input type="checkbox" name="reqProp" value="${t.id}" ${tid === initTargetId && initReqIds.has(t.id) ? "checked" : ""} class="accent-amber-500">
            <span class="truncate">${esc(t.name)}${props[t.id]?.mortgaged ? " (İpotekli)" : ""}</span>
          </label>
        `).join("");
  };
  targetSel.onchange = refreshTargetProps;
  refreshTargetProps();

  document.getElementById("sendTradeBtn").onclick = async () => {
    const currMe = store.roomState.players[myId];
    const target = store.roomState.players[targetSel.value];
    const offerTileIds = [...document.querySelectorAll('input[name="offerProp"]:checked')].map(el => parseInt(el.value));
    const requestTileIds = [...document.querySelectorAll('input[name="reqProp"]:checked')].map(el => parseInt(el.value));
    const offerCash = Math.max(0, parseInt(document.getElementById("tradeOfferCash").value) || 0);
    const requestCash = Math.max(0, parseInt(document.getElementById("tradeReqCash").value) || 0);

    if (offerCash > currMe.money) return alert("Yetersiz nakit!");
    if (offerTileIds.length === 0 && requestTileIds.length === 0 && offerCash === 0 && requestCash === 0) {
      return alert("En az bir tapu veya nakit tutarı seçmelisiniz.");
    }

    const sig = `${myId}_${target.id}_off_${offerTileIds.join("-") || "none"}_req_${requestTileIds.join("-") || "none"}`;

    await patchRoomState({
      pendingTrade: {
        fromId: myId,
        fromName: currMe.name,
        toId: target.id,
        toName: target.name,
        offerTileIds,
        requestTileIds,
        offerCash,
        requestCash,
        signature: sig,
        isCounter: !!preset
      },
      logs: pushLogs(
        store.roomState.logs,
        preset
          ? `🔄 ${currMe.name}, ${target.name} oyuncusuna karşı takas teklifi gönderdi.`
          : `🤝 ${currMe.name}, ${target.name} oyuncusuna takas teklifi gönderdi.`
      )
    });
    window.closeModal("tradeModal");
  };

  makeModalTransparent("tradeModal");
  document.getElementById("tradeModal").classList.remove("hidden");
  syncTradeAndCardLayout();
}

export function handleIncomingTrade() {
  const modal = document.getElementById("incomingTradeModal");
  const myId = getMyId();
  const tr = store.roomState?.pendingTrade;
  if (!tr || tr.toId !== myId) {
    modal.classList.add("hidden");
    return;
  }

  const fromPlayer = store.roomState.players?.[tr.fromId];
  const fromVis = getPlayerVisual(fromPlayer);
  const props = store.roomState.properties || {};
  const offerIds = tr.offerTileIds || (tr.offerTileId !== undefined && tr.offerTileId !== null ? [tr.offerTileId] : []);
  const reqIds = tr.requestTileIds || (tr.requestTileId !== undefined && tr.requestTileId !== null ? [tr.requestTileId] : []);

  const formatTileNames = (ids) => ids.length
    ? ids.map(id => `${esc(TILES[id]?.name)}${props[id]?.mortgaged ? " (İpotekli)" : ""}`).join(", ")
    : "Tapu Yok";

  document.getElementById("incomingTradeDetails").innerHTML = `
    <div class="text-sm flex items-center gap-1.5 flex-wrap">
      <span class="text-lg">${fromVis.icon}</span>
      <b style="color:${fromVis.color || "#fff"}">${esc(tr.fromName)}</b>
      <span class="text-slate-200">${tr.isCounter ? "karşı teklif gönderdi:" : "seninle takas yapmak istiyor:"}</span>
    </div>
    <div class="text-emerald-400 text-sm"><b>Sana Vereceği:</b> ${formatTileNames(offerIds)} + ${fmt(tr.offerCash)} Nakit</div>
    <div class="text-amber-400 text-sm"><b>Senden İstediği:</b> ${formatTileNames(reqIds)} + ${fmt(tr.requestCash)} Nakit</div>
  `;

  const acceptBtn = document.getElementById("acceptTradeBtn");
  const rejectBtn = document.getElementById("rejectTradeBtn");
  const btnParent = acceptBtn.parentElement;

  let counterBtn = document.getElementById("counterTradeBtn");
  if (!counterBtn && btnParent) {
    counterBtn = document.createElement("button");
    counterBtn.id = "counterTradeBtn";
    counterBtn.className = "bg-indigo-600 hover:bg-indigo-500 active:scale-95 text-white font-black py-2.5 px-3 rounded-xl text-xs";
    counterBtn.textContent = "🔄 Karşı Teklif";
    btnParent.insertBefore(counterBtn, rejectBtn);
  }

  acceptBtn.onclick = guarded(() => executeAcceptedTrade(tr));

  if (counterBtn) {
    counterBtn.onclick = guarded(async () => {
      modal.classList.add("hidden");
      await patchRoomState({ pendingTrade: null });
      openTradeModal({
        targetId: tr.fromId,
        offerTileIds: reqIds,
        requestTileIds: offerIds,
        offerCash: tr.requestCash || 0,
        requestCash: tr.offerCash || 0
      });
    });
  }

  rejectBtn.onclick = guarded(async () => {
    const sig = tr.signature || `${tr.fromId}_${myId}_off_${offerIds.join("-") || "none"}_req_${reqIds.join("-") || "none"}`;
    await patchRoomState({
      pendingTrade: null,
      [`rejectedTrades/${sig}`]: true,
      logs: pushLogs(store.roomState.logs, `❌ ${tr.toName}, ${tr.fromName} oyuncusunun takas teklifini reddetti.`)
    });
  });

  makeModalTransparent("incomingTradeModal");
  modal.classList.remove("hidden");
}

function summarizeTradeSide(tileIds, cash) {
  const parts = [];
  if (tileIds.length > 0) {
    parts.push(tileIds.map(id => TILES[id]?.name || `#${id}`).join(", "));
  }
  if (cash > 0) {
    parts.push(`${fmt(cash)} Nakit`);
  }
  return parts.length > 0 ? parts.join(" + ") : "Karşılıksız";
}

export async function executeAcceptedTrade(tr) {
  const fromP = store.roomState.players[tr.fromId];
  const toP = store.roomState.players[tr.toId];
  const offerCash = Math.max(0, Number(tr.offerCash) || 0);
  const requestCash = Math.max(0, Number(tr.requestCash) || 0);

  if (!fromP || !toP || fromP.money < offerCash || toP.money < requestCash) {
    await patchRoomState({ pendingTrade: null });
    return;
  }
  playSfx("coin");

  const offerIds = tr.offerTileIds || (tr.offerTileId !== undefined && tr.offerTileId !== null ? [tr.offerTileId] : []);
  const reqIds = tr.requestTileIds || (tr.requestTileId !== undefined && tr.requestTileId !== null ? [tr.requestTileId] : []);

  const fromPrev = fromP.money;
  const toPrev = toP.money;
  const fromDelta = -offerCash + requestCash;
  const toDelta = offerCash - requestCash;
  const fromNext = fromPrev + fromDelta;
  const toNext = toPrev + toDelta;

  const fromSummary = summarizeTradeSide(offerIds, offerCash);
  const toSummary = summarizeTradeSide(reqIds, requestCash);
  const logText = `✅ Takas Tamamlandı: ${fromP.name} (${fromSummary}) ⇄ ${toP.name} (${toSummary}) | ${fromP.name}: ${fmtBal(fromPrev, fromDelta, fromNext)} | ${toP.name}: ${fmtBal(toPrev, toDelta, toNext)}`;

  const updates = {
    pendingTrade: null,
    [`players/${fromP.id}/money`]: fromNext,
    [`players/${toP.id}/money`]: toNext,
    logs: pushLogs(store.roomState.logs, logText)
  };
  offerIds.forEach(id => { updates[`properties/${id}/owner`] = toP.id; });
  reqIds.forEach(id => { updates[`properties/${id}/owner`] = fromP.id; });
  await patchRoomState(updates);
}
export function syncTradeAndCardLayout() {
  const tradeModal = document.getElementById("tradeModal");
  const incomingTradeModal = document.getElementById("incomingTradeModal");
  const cardModal = document.getElementById("cardModal") || document.getElementById("eventCardModal");

  const isTradeOpen = tradeModal && !tradeModal.classList.contains("hidden");
  const isIncomingOpen = incomingTradeModal && !incomingTradeModal.classList.contains("hidden");
  const isAnyTradeOpen = isTradeOpen || isIncomingOpen;
  const isCardOpen = cardModal && !cardModal.classList.contains("hidden");

  const setPos = (el, mode) => {
    if (!el) return;
    el.classList.remove("items-center", "items-start", "items-end", "pt-4", "pb-4");
    const card = el.firstElementChild;
    if (card) {
      card.style.marginTop = "";
      card.style.marginBottom = "";
    }

    if (mode === "top") {
      // Üstte ama kenara yapışmadan, ortalanmış space-around hissi
      el.classList.add("items-start");
      if (card) card.style.marginTop = "8vh";
    } else if (mode === "bottom") {
      // Altta ama kenara yapışmadan, ortalanmış space-around hissi
      el.classList.add("items-end");
      if (card) card.style.marginBottom = "10vh";
    } else {
      // Tek başına açıksa tam ortada
      el.classList.add("items-center");
    }
  };

  if (isAnyTradeOpen && isCardOpen) {
    setPos(tradeModal, "top");
    setPos(incomingTradeModal, "top");
    setPos(cardModal, "bottom");

    cardModal.classList.remove("bg-black/80", "bg-black/75", "bg-black/70", "bg-black/85", "bg-slate-950/80", "bg-slate-950/90", "backdrop-blur-sm", "backdrop-blur");
    cardModal.classList.add("bg-transparent", "pointer-events-none");
    if (cardModal.firstElementChild) {
      cardModal.firstElementChild.classList.add("pointer-events-auto", "shadow-2xl");
    }
  } else {
    setPos(tradeModal, "center");
    setPos(incomingTradeModal, "center");
    setPos(cardModal, "center");

    // Tek başına açıkken tıklamaları tekrar aktif et
    if (cardModal) {
      cardModal.classList.remove("pointer-events-none", "bg-transparent");
      cardModal.classList.add("bg-black/80");
      if (cardModal.firstElementChild) {
        cardModal.firstElementChild.classList.add("pointer-events-auto");
      }
    }
  }
}