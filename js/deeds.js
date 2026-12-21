import { getMyId } from "./firebase.js";
import { GROUP_COLORS, GROUP_LABELS, GROUP_ORDER, MAX_HOUSES, MAX_HOTELS, TILES } from "./data.js";
import { playSfx } from "./sound.js";
import { store, esc, fmt, fmtBal, guarded, pushLogs, patchRoomState } from "./state.js";

export function getRemainingBankStock(allProps) {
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

export function ownsFullGroup(ownerId, group, allProps, requireUnmortgaged = false) {
  const groupTiles = TILES.filter(t => t.group === group);
  return groupTiles.length > 0 && groupTiles.every(t => {
    const p = allProps[t.id];
    if (!p || p.owner !== ownerId) return false;
    if (requireUnmortgaged && p.mortgaged) return false;
    return true;
  });
}

export function calculateRent(tile, propState, allProps, diceSum) {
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

export function canBuildEvenly(tile, allProps) {
  const groupTiles = TILES.filter(t => t.group === tile.group);
  const currentH = allProps[tile.id]?.houses || 0;
  const minH = Math.min(...groupTiles.map(t => allProps[t.id]?.houses || 0));
  if (currentH !== minH || currentH >= 5) return false;

  const stock = getRemainingBankStock(allProps);
  if (currentH === 4) return stock.hotelsLeft > 0;
  return stock.housesLeft > 0;
}

export function canSellEvenly(tile, allProps) {
  const groupTiles = TILES.filter(t => t.group === tile.group);
  const currentH = allProps[tile.id]?.houses || 0;
  const maxH = Math.max(...groupTiles.map(t => allProps[t.id]?.houses || 0));
  return currentH > 0 && currentH === maxH;
}

export function hasLiquidatableAssets(playerId, allProps) {
  return Object.keys(allProps).some(tid => {
    const p = allProps[tid];
    return p && p.owner === playerId;
  });
}

function smallCardBtn(text, bg, fn) {
  const b = document.createElement("button");
  b.className = `${bg} hover:brightness-110 active:scale-95 text-white font-extrabold px-2.5 py-1 rounded-lg text-xs`;
  b.textContent = text;
  b.onclick = guarded(fn);
  return b;
}

export function renderMyDeedsSection() {
  const roomState = store.roomState;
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
    const isOpen = store.expandedGroups[groupKey] !== false;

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
      store.expandedGroups[groupKey] = !isOpen;
      renderMyDeedsSection();
    };
    header.appendChild(leftBtn);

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
      store.expandedGroups[groupKey] = !isOpen;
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
            <div class="flex justify-between text-xs font-black text-emerald-800 bg-emerald-100 px-1.5 py-0.5 rounded"><span>Güncel Kira:</span><span>${fmt(currentRent)}</span></div>
            <div class="flex justify-between text-xs text-slate-700"><span>Arsa Kirası:</span><b>${fmt(tile.rent[0])}</b></div>
            <div class="flex justify-between text-xs text-slate-700"><span>1 Ev Kirası:</span><b>${fmt(tile.rent[1])}</b></div>
            <div class="flex justify-between text-xs text-slate-700"><span>2 Ev Kirası:</span><b>${fmt(tile.rent[2])}</b></div>
            <div class="flex justify-between text-xs text-slate-700"><span>3 Ev Kirası:</span><b>${fmt(tile.rent[3])}</b></div>
            <div class="flex justify-between text-xs text-slate-700"><span>4 Ev Kirası:</span><b>${fmt(tile.rent[4])}</b></div>
            <div class="flex justify-between text-xs font-bold text-amber-800"><span>Otel Kirası:</span><b>${fmt(tile.rent[5])}</b></div>
            <div class="flex justify-between text-xs text-slate-600 border-t border-slate-200 pt-1 mt-1"><span>Ev/Otel Maliyeti:</span><b>${fmt(tile.houseCost)}</b></div>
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
              logs: pushLogs(roomState.logs, `🏗️ ${me.name}, ${tile.name} üzerine ${nextH === 5 ? "Otel" : nextH + ". Ev"} dikti ${fmtBal(prevM, -tile.houseCost, nextM)}.`)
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

        const tileHasHouses = (pData.houses || 0) > 0;
        const groupHasAnyHouses = TILES.filter(t => t.group === tile.group).some(t => (props[t.id]?.houses || 0) > 0);
        if (!pData.mortgaged && !tileHasHouses && !groupHasAnyHouses) {
          const mortVal = tile.price / 2;
          actionRow.appendChild(smallCardBtn(`İpotek (+${fmt(mortVal)})`, "bg-rose-700", async () => {
            const latestProps = store.roomState?.properties || {};
            if ((latestProps[tile.id]?.houses || 0) > 0) return alert("Üzerinde ev/otel bulunan arsa ipotek edilemez!");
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

        if (!tileHasHouses && !groupHasAnyHouses) {
          const isMort = !!props[tile.id]?.mortgaged;
          const sellRatio = isMort ? 0.4 : 0.9;
          const bankSellGain = Math.round((tile.price * sellRatio) / 1000) * 1000;
          const btnLabel = isMort
            ? `Bankaya Sat (+${fmt(bankSellGain)} | %40)`
            : `Bankaya Sat (+${fmt(bankSellGain)})`;

          actionRow.appendChild(smallCardBtn(btnLabel, "bg-slate-700", async () => {
            if (!confirm(`${tile.name} tapusunu bankaya ${isMort ? "ipotekli (kalan %40)" : "%90"} değerine (${fmt(bankSellGain)}) satmak istiyor musunuz?`)) return;
            playSfx("pay");
            const prevM = me.money;
            const nextM = prevM + bankSellGain;
            await patchRoomState({
              [`players/${myId}/money`]: nextM,
              [`properties/${tile.id}`]: null,
              logs: pushLogs(
                roomState.logs,
                `🏛️ ${me.name}, ${tile.name} tapusunu bankaya ${isMort ? "ipotekli (kalan %40)" : "%90"} değerine sattı ${fmtBal(prevM, bankSellGain, nextM)}.`
              )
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