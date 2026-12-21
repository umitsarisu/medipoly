import { getMyId, nowMs } from "./firebase.js";
import { GROUP_ORDER, TURN_DURATION_MS, TILES } from "./data.js";
import {
  store, fmt, fmtBal, getBotProfile, getOrderedPlayers,
  pushLogs, makeTransferObj, patchRoomState
} from "./state.js";
import { ownsFullGroup, canBuildEvenly, canSellEvenly } from "./deeds.js";
import { executeAcceptedTrade } from "./trade.js";

function groupHasAnyHouses(group, props) {
  if (!group) return false;
  return TILES.filter(gt => gt.group === group).some(gt => (props[gt.id]?.houses || 0) > 0);
}

export function scheduleBotTurnIfNeeded(activePlayer, handlers) {
  const roomState = store.roomState;
  if (!roomState || store.isSinglePaused || store.isSpectator || roomState.hostId !== getMyId() || roomState.phase === "ended") {
    store.botScheduledForKey = null;
    clearTimeout(store.botTimer);
    return;
  }

  const incomingTradeToBot = roomState?.pendingTrade ? roomState.players?.[roomState.pendingTrade.toId] : null;
  if (incomingTradeToBot && incomingTradeToBot.isBot) {
    const trKey = `trade_${roomState.pendingTrade.signature}_${roomState.pendingTrade.offerCash}_${roomState.pendingTrade.requestCash}`;
    if (store.botScheduledForKey !== trKey) {
      store.botScheduledForKey = trKey;
      clearTimeout(store.botTimer);
      store.botTimer = setTimeout(() => {
        store.botScheduledForKey = null;
        if (!store.isSinglePaused) runBotTurn(incomingTradeToBot, handlers);
      }, 450);
    }
    return;
  }

  const isAiControlled = activePlayer && (activePlayer.isBot || (!activePlayer.isBot && activePlayer.online === false && store.gameMode === "multi"));
  if (
    !isAiControlled ||
    activePlayer.bankrupt ||
    roomState.phase === "auction" ||
    roomState.phase === "moving" ||
    roomState.phase === "card_pause" ||
    roomState.pendingLanding ||
    roomState.pendingCardMove
  ) {
    store.botScheduledForKey = null;
    clearTimeout(store.botTimer);
    return;
  }

  const debtAmt = roomState.pendingDebt?.amount || 0;
  const propCount = Object.keys(roomState.properties || {}).length;
  const turnKey = `${roomState.turnIndex}_${roomState.phase}_${activePlayer.pos}_${activePlayer.money}_${activePlayer.inJail}_${roomState.doublesCount || 0}_${roomState.pendingTrade ? 1 : 0}_${debtAmt}_${propCount}`;
  if (store.botScheduledForKey === turnKey) return;
  store.botScheduledForKey = turnKey;

  clearTimeout(store.botTimer);
  store.botTimer = setTimeout(() => {
    store.botScheduledForKey = null;
    if (store.isTokenAnimating || store.isSinglePaused || store.roomState?.pendingLanding || store.roomState?.pendingCardMove) {
      scheduleBotTurnIfNeeded(activePlayer, handlers);
      return;
    }
    runBotTurn(activePlayer, handlers);
  }, activePlayer.isBot ? 1150 : 2600);
}

export async function runBotTurn(bot, handlers) {
  const roomState = store.roomState;
  if (
    !roomState ||
    store.isSinglePaused ||
    roomState.phase === "ended" ||
    roomState.phase === "auction" ||
    roomState.phase === "moving" ||
    roomState.phase === "card_pause" ||
    roomState.pendingLanding ||
    roomState.pendingCardMove
  ) return;

  const prof = getBotProfile();
  const props = roomState.properties || {};

  // 1. Gelen takas teklifini değerlendir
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

  // 2. Borç Fazı Yönetimi
  if (roomState.phase === "debt") {
    const debt = roomState.pendingDebt;
    if (!debt) {
      await patchRoomState({ phase: "roll", turnEndsAt: nowMs() + TURN_DURATION_MS });
      return;
    }
    if (bot.money >= debt.amount) {
      await handlers.payPendingDebt(bot);
      return;
    }

    const botTiles = TILES.filter(t => props[t.id]?.owner === bot.id);

    // Önce yalnızca grubunda HİÇ ev olmayan tapuları ipotek et
    const mortgageable = botTiles.find(t =>
      !props[t.id].mortgaged &&
      (props[t.id].houses || 0) === 0 &&
      !groupHasAnyHouses(t.group, props)
    );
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

    // Grubunda ev varsa önce evleri dengeli şekilde sat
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

    // Evler bittiyse takas / satış için grubunda ev olmayan tapuları seç
    const cleanTiles = botTiles.filter(t =>
      (props[t.id].houses || 0) === 0 &&
      !groupHasAnyHouses(t.group, props)
    );

    if (!roomState.pendingTrade && cleanTiles.length > 0) {
      const targetTile = cleanTiles[0];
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
              [`rejectedTrades/${sig}`]: true,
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

    // Bankaya satış (ipoteksiz: %90, ipotekli: kalan %40 -> toplam %90)
    if (cleanTiles.length > 0) {
      const sellTile = cleanTiles[0];
      const isMort = !!props[sellTile.id]?.mortgaged;
      const sellRatio = isMort ? 0.4 : 0.9;
      const bankPay = Math.round((sellTile.price * sellRatio) / 1000) * 1000;
      const nextM = bot.money + bankPay;
      await patchRoomState({
        [`players/${bot.id}/money`]: nextM,
        [`properties/${sellTile.id}`]: null,
        logs: pushLogs(
          roomState.logs,
          `🏛️ ${bot.name}, ${sellTile.name} tapusunu bankaya ${isMort ? "ipotekli (kalan %40)" : "%90"} değerine (${fmt(bankPay)}) sattı ${fmtBal(bot.money, bankPay, nextM)}.`
        )
      });
      return;
    }

    await handlers.handlePlayerBankruptcy(bot, [`🏳️ ${bot.name} borcunu ödeyemedi ve iflas etti!`], {}, debt.creditorId || null);
    return;
  }

  // 3. Zar Atma Öncesi Yatırım & Seyreltilmiş Takas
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

    const lastOfferTurn = store.botTradeCooldowns[bot.id] ?? -99;
    const canProposeTrade = !roomState.pendingTrade && (roomState.turnIndex - lastOfferTurn >= 6) && Math.random() < (prof.tradeOfferChance * 0.30);

    if (canProposeTrade) {
      const tradeProposal = findSmartBotTrade(bot, props, prof);
      if (tradeProposal) {
        store.botTradeCooldowns[bot.id] = roomState.turnIndex;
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
          const leftSide = [offNames, tradeProposal.offerCash ? `${fmt(tradeProposal.offerCash)} Nakit` : ""].filter(Boolean).join(" + ") || "Karşılıksız";
          const rightSide = [reqNames, tradeProposal.requestCash ? `${fmt(tradeProposal.requestCash)} Nakit` : ""].filter(Boolean).join(" + ") || "Karşılıksız";

          trUpdates["logs"] = pushLogs(
            roomState.logs,
            `🤝 Takas Tamamlandı: ${bot.name} (${leftSide}) ⇄ ${tradeProposal.targetPlayer.name} (${rightSide})`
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
            logs: pushLogs(roomState.logs, `🤝 ${bot.name}, ${tradeProposal.targetPlayer.name} oyuncusuna tekel tamamlamak için takas teklif etti.`)
          });
          return;
        }
      }
    }

    if (bot.inJail) {
      if (bot.jailCards > 0) { await handlers.useJailCard(bot); return; }
      if (bot.money >= 5000 + prof.buyBuffer) { await handlers.payJailBail(bot); return; }
    }
    await handlers.handleRollDice(bot);
  } else if (roomState.phase === "decision") {
    const tile = TILES[bot.pos];
    const isBuyable = ["prop", "station", "utility"].includes(tile.type) && !props[tile.id];
    if (isBuyable) {
      if (bot.money >= tile.price + prof.buyBuffer) await handlers.buyProperty(bot, tile);
      else await handlers.startAuction(tile);
    } else {
      await handlers.finishDecision(bot);
    }
  }
}

function findSmartBotTrade(bot, props, prof) {
  const rejectedMap = store.roomState.rejectedTrades || {};
  const otherPlayers = getOrderedPlayers().filter(p => p.id !== bot.id && !p.bankrupt);

  for (const group of GROUP_ORDER) {
    if (group === "station" || group === "utility") continue;
    const gTiles = TILES.filter(t => t.group === group);
    const botOwned = gTiles.filter(t => props[t.id]?.owner === bot.id);
    const missing = gTiles.filter(t => props[t.id]?.owner && props[t.id]?.owner !== bot.id && (props[t.id]?.houses || 0) === 0);

    if (botOwned.length === gTiles.length - 1 && missing.length === 1) {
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