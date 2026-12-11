import { getMyId } from "./firebase.js";
import { TILES } from "./data.js";
import { playSfx } from "./sound.js";
import { store, esc, fmt, guarded, getOrderedPlayers, pushLogs, patchRoomState } from "./state.js";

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

  body.innerHTML = `
    ${preset ? `<div class="bg-indigo-950/90 border border-indigo-500 text-indigo-200 px-3 py-2 rounded-xl text-xs font-extrabold">🔄 Karşı Teklif Modu — Şartları düzenleyip geri gönderebilirsin.</div>` : ""}
    <div>
      <label class="block font-bold text-slate-300 mb-1 text-sm">1. Hedef Oyuncuyu Seç:</label>
      <select id="tradeTargetSelect" class="w-full bg-slate-900 border border-slate-700 rounded-lg p-2.5 text-white font-bold text-sm">
        ${players.map(p => `<option value="${p.id}" ${p.id === initTargetId ? "selected" : ""}>${esc(p.name)} (Nakit: ${fmt(p.money)})</option>`).join("")}
      </select>
    </div>

    <div class="grid grid-cols-2 gap-2">
      <div class="bg-slate-900 p-2.5 rounded-xl border border-slate-700">
        <div class="font-black text-emerald-400 mb-1.5 text-xs">Senin Vereceğin Tapular:</div>
        <div id="myTradePropsList" class="space-y-1 max-h-36 overflow-y-auto">
          ${myProps.length === 0 ? `<div class="text-slate-500 text-xs">Tapu yok</div>` : myProps.map(t => `
            <label class="flex items-center gap-1.5 text-xs bg-slate-800 px-2 py-1.5 rounded cursor-pointer">
              <input type="checkbox" name="offerProp" value="${t.id}" ${initOfferIds.has(t.id) ? "checked" : ""} class="accent-emerald-500">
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

    <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
      <div class="bg-slate-900 p-2.5 rounded-xl border border-slate-700">
        <label class="block font-bold text-emerald-400 mb-1.5 text-xs">Vereceğin Nakit:</label>
        <div class="flex items-center gap-1">
          <button type="button" data-target="tradeOfferCash" data-step="-1000" class="cash-step-btn bg-rose-700 hover:bg-rose-600 active:scale-95 text-white font-black px-2 py-2 rounded-lg text-xs shrink-0">-1000</button>
          <input id="tradeOfferCash" type="number" min="0" step="1000" value="${initOfferCash}" class="w-full min-w-0 text-center bg-slate-950 border border-slate-700 rounded-lg py-2 px-1 text-white font-black text-sm">
          <button type="button" data-target="tradeOfferCash" data-step="1000" class="cash-step-btn bg-emerald-700 hover:bg-emerald-600 active:scale-95 text-white font-black px-2 py-2 rounded-lg text-xs shrink-0">+1000</button>
        </div>
      </div>

      <div class="bg-slate-900 p-2.5 rounded-xl border border-slate-700">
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
    const me = store.roomState.players[myId];
    const target = store.roomState.players[targetSel.value];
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
        signature: sig,
        isCounter: !!preset
      },
      logs: pushLogs(
        store.roomState.logs,
        preset
          ? `🔄 ${me.name}, ${target.name} oyuncusuna karşı takas teklifi gönderdi.`
          : `🤝 ${me.name}, ${target.name} oyuncusuna takas teklifi gönderdi.`
      )
    });
    window.closeModal("tradeModal");
  };

  document.getElementById("tradeModal").classList.remove("hidden");
}

export function handleIncomingTrade() {
  const modal = document.getElementById("incomingTradeModal");
  const myId = getMyId();
  const tr = store.roomState?.pendingTrade;
  if (!tr || tr.toId !== myId) {
    modal.classList.add("hidden");
    return;
  }

  const props = store.roomState.properties || {};
  const offerIds = tr.offerTileIds || (tr.offerTileId !== undefined && tr.offerTileId !== null ? [tr.offerTileId] : []);
  const reqIds = tr.requestTileIds || (tr.requestTileId !== undefined && tr.requestTileId !== null ? [tr.requestTileId] : []);

  const formatTileNames = (ids) => ids.length
    ? ids.map(id => `${esc(TILES[id]?.name)}${props[id]?.mortgaged ? " (İpotekli)" : ""}`).join(", ")
    : "Tapu Yok";

  document.getElementById("incomingTradeDetails").innerHTML = `
    <div class="text-sm"><b class="text-white">${esc(tr.fromName)}</b> ${tr.isCounter ? "karşı teklif gönderdi:" : "seninle takas yapmak istiyor:"}</div>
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

  const fromSummary = summarizeTradeSide(offerIds, tr.offerCash || 0);
  const toSummary = summarizeTradeSide(reqIds, tr.requestCash || 0);
  const logText = `✅ Takas Tamamlandı: ${fromP.name} (${fromSummary}) ⇄ ${toP.name} (${toSummary})`;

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