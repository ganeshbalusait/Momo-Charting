// Chart "Project ROI" card (2026-11-11): pick an option from the chart's live
// chain and see, on the chart itself, where it pays and where it is stopped.
//
//  - strike ladder: the ATM + OTM strikes inside ±EM (same ladder as ROI Calc),
//  - default exit (target): the full expected move in the trade's direction,
//  - default strike: the ladder strike nearest the OI wall / level closest to
//    that exit ("strike from <wall> - the OI / level nearest your exit"),
//  - entry: the picked contract's live ask until the trader types a fill,
//  - projected value at the target: the Delta + Gamma path (same model as the
//    ROI Calc stop), floored at intrinsic value,
//  - stop: the stock price where the contract is down 50% from the entry, or 0.5 past the first high-OI level
//    beyond that point (the OI stop, up to 75% lost; 2026-12-06).
//
// The plan (side, expiry, strike, typed entry/target, contracts, the stock
// price when it was made) is saved per ticker so the Entry / Target / Stop
// lines stay on the chart after a reload.

import { buildRoiAutofill, roiAutoTargets, roiEntryPrice, roiContractPrice, roiExpiryExpectedMove } from "./roiCalcAutofill.js";

export const PROJECT_ROI_STORAGE_KEY = "agx.chartProjectRoi.v1";

function sideOf(side) {
  return String(side || "CALL").toUpperCase() === "PUT" ? "PUT" : "CALL";
}

function round2(value) {
  return Math.round(Number(value) * 100) / 100;
}

function positive(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

// The first expiry date still trading at `now`: today until 16:15 ET (the
// last option prints), tomorrow after that. An expired 0DTE after the close
// has a stale ask and almost no expected move, so it is never offered.
export function projectRoiFirstLiveExpiry(now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(now).map((part) => [part.type, part.value]));
  const today = `${parts.year}-${parts.month}-${parts.day}`;
  const minutes = Number(parts.hour) * 60 + Number(parts.minute);
  if (minutes < 16 * 60 + 15) return today;
  const next = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day) + 1));
  return next.toISOString().slice(0, 10);
}

// Expiries in the loaded chain that are still trading, nearest first (the
// card shows three chips).
export function projectRoiExpiries(rows = [], now = new Date()) {
  const firstLive = projectRoiFirstLiveExpiry(now);
  const byExpiry = new Map();
  (Array.isArray(rows) ? rows : []).forEach((row) => {
    const expiry = String(row?.expiry || "").slice(0, 10);
    if (!expiry || expiry < firstLive || byExpiry.has(expiry)) return;
    byExpiry.set(expiry, Number(row?.days_to_expiration ?? 0));
  });
  return [...byExpiry.entries()]
    .map(([expiry, dte]) => ({ expiry, dte }))
    .sort((left, right) => left.dte - right.dte || left.expiry.localeCompare(right.expiry));
}

// The stock price the option quotes were taken at, from put-call parity
// (strike + call - put) on the strikes nearest spot, median of up to five.
// Overnight the app's live price moves (NVDA 2026-11-11: $158.76, -6%) while
// the option quotes still belong to the close (parity said ~$174), and mixing
// the two priced a put at +8,471%.
export function projectRoiQuoteSpot({ rows = [], expiry = "", spot = 0 } = {}) {
  const key = String(expiry || "").slice(0, 10);
  const byStrike = new Map();
  (Array.isArray(rows) ? rows : []).forEach((row) => {
    if (String(row?.expiry || "").slice(0, 10) !== key) return;
    const strike = Number(row?.strike);
    const mark = roiContractPrice(row);
    if (!(strike > 0) || !(mark > 0)) return;
    const entry = byStrike.get(strike) || {};
    entry[sideOf(row?.side)] = mark;
    byStrike.set(strike, entry);
  });
  const implied = [...byStrike.entries()]
    .filter(([, pair]) => pair.CALL > 0 && pair.PUT > 0)
    .sort((left, right) => Math.abs(left[0] - spot) - Math.abs(right[0] - spot))
    .slice(0, 5)
    .map(([strike, pair]) => strike + pair.CALL - pair.PUT)
    .sort((left, right) => left - right);
  if (!implied.length) return 0;
  return round2(implied[Math.floor(implied.length / 2)]);
}

// The Options chain's contract price (App.jsx optionSnapshotPrice): the
// bid/ask middle, else the mark, else the last trade.
export function projectRoiChainPrice(row) {
  if (!row) return 0;
  const bid = Number(row.bid || 0);
  const ask = Number(row.ask || 0);
  if (bid > 0 && ask > 0) return (bid + ask) / 2;
  const mark = Number(row.mark || 0);
  if (mark > 0) return mark;
  const last = Number(row.last || 0);
  return last > 0 ? last : 0;
}

// The ENTRY contract the Options chain marks (App.jsx buildOptionRoiEstimates):
// the server's own "entry" estimate when the chain carries one, else the OTM
// contract with |delta| below 0.20 closest to 0.20 (ties: nearest spot).
export function projectRoiChainEntry({ rows = [], spot = 0, side = "CALL", expiry = "", threshold = 0.2 } = {}) {
  const price = positive(spot);
  if (!price) return null;
  const isCall = sideOf(side) === "CALL";
  const key = String(expiry || "").slice(0, 10);
  const otm = (Array.isArray(rows) ? rows : []).filter((row) => {
    const strike = Number(row?.strike);
    return String(row?.expiry || "").slice(0, 10) === key
      && sideOf(row?.side) === sideOf(side)
      && (isCall ? strike > price : strike < price)
      && projectRoiChainPrice(row) > 0;
  });
  const marked = otm.find((row) => row?.roiEstimate?.kind === "entry"
    && (row.roiEstimate.source === "chain-mark" || row.roiEstimate.model === "live target-strike mark"));
  if (marked) {
    const strike = Number(marked.roiEstimate.entryStrike ?? marked.strike);
    const price2 = Number(marked.roiEstimate.entryPrice ?? projectRoiChainPrice(marked));
    return { strike, price: round2(price2), delta: Math.abs(Number(marked.roiEstimate.entryDelta ?? marked.delta ?? 0)) };
  }
  const best = otm
    .filter((row) => {
      const delta = Math.abs(Number(row.delta || 0));
      return delta > 0 && delta < threshold;
    })
    .sort((left, right) => {
      const gap = Math.abs(threshold - Math.abs(Number(left.delta || 0))) - Math.abs(threshold - Math.abs(Number(right.delta || 0)));
      return gap || Math.abs(Number(left.strike) - price) - Math.abs(Number(right.strike) - price);
    })[0];
  return best ? { strike: Number(best.strike), price: round2(projectRoiChainPrice(best)), delta: Math.abs(Number(best.delta || 0)) } : null;
}

// Option value when the stock moves from `spot` to `target`: today's price
// plus the average of the start and end delta times the move, never below
// intrinsic value at the target and never below one cent.
export function projectRoiOptionValue(input = {}) {
  const value = optionValueRaw(input);
  return value > 0 ? round2(value) : 0;
}

function optionValueRaw({ side = "CALL", spot = 0, price = 0, delta = 0, gamma = 0, strike = 0, target = 0 } = {}) {
  const from = positive(spot);
  const to = positive(target);
  const now = positive(price);
  if (!from || !to || !now) return 0;
  const isCall = sideOf(side) === "CALL";
  const favourable = isCall ? to - from : from - to;
  const d = Math.min(Math.abs(Number(delta) || 0), 1);
  const g = Math.abs(Number(gamma) || 0);
  const endDelta = Math.min(Math.max(d + g * favourable, 0), 1);
  const modelled = now + ((d + endDelta) / 2) * favourable;
  const intrinsic = Math.max(isCall ? to - Number(strike) : Number(strike) - to, 0);
  return Math.max(modelled, intrinsic, 0.01);
}

// The OI stop (2026-12-06, Ganesh: "Auto set SL next high oi ... set SL 0.5 below here 719.5"). The -50% stop
// often sat just above a big OI level (SPY 735C: 720.37 over the 720 43.8K level), so a poke to the level stopped
// him out. The stop now goes OI_STOP_OFFSET past the first high-OI level at or beyond the -50% point: under it for a
// call, over it for a put. Never tighter than -50%; weak levels are not high-OI levels; a level so far that the stop
// would lose more than OI_STOP_MAX_LOSS keeps the -50% stop. Not back-tested: his rule, by his choice.
export const OI_STOP_OFFSET = 0.5;
export const OI_STOP_MAX_LOSS = 0.75;

// The high-OI level the stop goes past, or null. `halfStop` is the -50% stop stock price; `walls` the chart's
// drawn OI levels ({price, strength, openInterest, title}).
export function projectRoiOiStopWall({ side = "CALL", halfStop = 0, walls = [], offset = OI_STOP_OFFSET } = {}) {
  const half = positive(halfStop);
  if (!half || !Array.isArray(walls)) return null;
  const isCall = sideOf(side) === "CALL";
  let best = null;
  for (const wall of walls) {
    const level = positive(wall?.price);
    if (!level || String(wall?.strength || "").toLowerCase() === "weak") continue;
    // The level itself must be at or beyond the -50% point: one up to 0.5 short of it would put the stop right on
    // that big level (720.5 over a 720.37 stop -> stop 720.00 on the 720 level), the poke-out this rule avoids.
    if (isCall ? !(level <= half) : !(level >= half)) continue;
    if (!best || (isCall ? level > best.price : level < best.price)) {
      best = { price: round2(level), openInterest: Number(wall.openInterest) || 0, title: String(wall.title || "") };
    }
  }
  return best;
}

// Stock price where the contract is worth `stopPremium`, walking against the
// trade from `spot`. Null when no adverse move within the stock price gets
// there (deep ITM with no delta data).
export function projectRoiStopStock(input = {}) {
  const raw = stopStockRaw(input);
  return raw == null ? null : round2(raw);
}

// Stock price where the contract is worth `value`, walking WITH the trade from `spot` (2026-12-08: the exit rule's
// +100% target of a Bot-page Webull trade, drawn on its chart). Null when no move gets there.
function winStockRaw({ side = "CALL", spot = 0, price = 0, delta = 0, gamma = 0, strike = 0, value = 0 } = {}) {
  const from = positive(spot);
  const now = positive(price);
  if (!from || !now || !(value > 0)) return null;
  if (now >= value) return from;
  const isCall = sideOf(side) === "CALL";
  const valueAt = (move) => optionValueRaw({ side, spot: from, price: now, delta, gamma, strike, target: isCall ? from + move : from - move });
  let low = 0;
  let high = isCall ? from : from * 0.99;
  if (valueAt(high) < value) return null;
  for (let step = 0; step < 60; step += 1) {
    const mid = (low + high) / 2;
    if (valueAt(mid) < value) low = mid; else high = mid;
  }
  const move = (low + high) / 2;
  return isCall ? from + move : from - move;
}

function stopStockRaw({ side = "CALL", spot = 0, price = 0, delta = 0, gamma = 0, strike = 0, stopPremium = 0 } = {}) {
  const from = positive(spot);
  const now = positive(price);
  if (!from || !now || !(stopPremium > 0)) return null;
  if (now <= stopPremium) return from;
  const isCall = sideOf(side) === "CALL";
  const valueAt = (adverse) => optionValueRaw({
    side, spot: from, price: now, delta, gamma, strike, target: isCall ? from - adverse : from + adverse,
  });
  let low = 0;
  let high = isCall ? from : from * 2;
  if (valueAt(high) > stopPremium) return null;
  for (let step = 0; step < 60; step += 1) {
    const mid = (low + high) / 2;
    if (valueAt(mid) > stopPremium) low = mid; else high = mid;
  }
  const adverse = (low + high) / 2;
  return isCall ? from - adverse : from + adverse;
}

// His dragged stop (2026-12-06, "HOLD the SL to move above or below"): the option priced at that stock price with
// the same model and frame as the OI stop. The loss is the real one (a tight stop shows -30%), never under 1% and
// never over the 75% the drag clamps at. null without a model (no contract or price yet).
function manualStopAt(model, stock, contracts = 1) {
  const at = round2(stock);
  if (!model || !(model.entry > 0) || !(at > 0)) return null;
  const valueThere = optionValueRaw({
    side: model.side, spot: model.stopFrom, price: model.base, delta: model.delta, gamma: model.gamma, strike: model.strike,
    target: model.stopFrom + (at - model.entrySpot),
  });
  const loss = 1 - valueThere / model.entry;
  const stopPct = -Math.min(Math.round(OI_STOP_MAX_LOSS * 100), Math.max(1, Math.ceil(loss * 100 - 1e-9)));
  const stopPremium = Math.floor(model.entry * (100 + stopPct) + 1e-6) / 100;
  return {
    stopStock: at,
    stopPct,
    stopValue: Math.floor(valueThere * 100 + 1e-6) / 100,
    stopPremium,
    stopLoss: round2(-(model.entry - stopPremium) * 100 * Math.max(1, Number(contracts) || 1)),
    stopWall: null,
    stopManual: true,
    loss,
  };
}

// The stop a drag at `stock` would save, priced exactly as buildProjectRoi prices a saved plan.stop (the live label
// while the finger moves). null when the result has no stop model.
export function projectRoiStopAt(result, stock) {
  const priced = manualStopAt(result?.stopModel, stock, result?.contracts);
  if (!priced) return null;
  const { loss, ...fields } = priced;
  return fields;
}

// Where a dragged stop may go, as stock prices: the losing side of the Entry line (a cent past it) up to the 75%
// loss point (OI_STOP_MAX_LOSS). null when there is no stop to drag.
export function projectRoiStopDragLimits(result) {
  if (!result?.ready || !result.stopModel || !(result.entrySpot > 0) || !(result.stopLimitStock > 0)) return null;
  const limits = result.side === "PUT"
    ? { min: round2(result.entrySpot + 0.01), max: result.stopLimitStock }
    : { min: result.stopLimitStock, max: round2(result.entrySpot - 0.01) };
  return limits.min <= limits.max ? limits : null;
}

// A dragged price kept inside the limits, in whole cents. null when there is nothing to drag.
export function projectRoiClampStop(result, price) {
  const limits = projectRoiStopDragLimits(result);
  const value = Number(price);
  if (!limits || !Number.isFinite(value)) return null;
  return round2(Math.min(limits.max, Math.max(limits.min, value)));
}

// A target priced at `stock`: the contract's projected value there, its ROI and profit against the entry. The same
// numbers whether drawn from the plan or from a finger mid-drag (2026-12-07). No model (no contract yet): value 0.
function targetPricedAt(model, stock, entry, contracts) {
  const at = positive(stock);
  const value = model && at ? projectRoiOptionValue({
    side: model.side, spot: model.valueSpot, price: model.livePrice, delta: model.delta, gamma: model.gamma, strike: model.strike, target: at,
  }) : 0;
  const roiPercent = entry > 0 && value > 0 ? round2(((value - entry) / entry) * 100) : null;
  return { stock: round2(at), value, roiPercent, profit: roiPercent == null ? null : round2((value - entry) * 100 * contracts) };
}

// The target a drag at `stock` would save (2026-12-07), priced as buildProjectRoi prices his saved target: the live
// label while the finger moves. null without a contract or a price.
export function projectRoiTargetAt(result, stock) {
  const model = result?.targetModel;
  if (!model || !positive(stock)) return null;
  return targetPricedAt(model, stock, model.entry, model.contracts);
}

// Where a dragged target may go (2026-12-07), as stock prices: the winning side of the Entry line (a cent past it) out
// to four expected moves from the stock (5% of the stock per move without an expected move). null when there is
// nothing to drag. Review 2026-12-07: and a cent past the live price too. With a typed fill the Entry line is the
// stock when he typed it, so a call target between it and a higher live price is one the stock is already past: the
// Entry would buy and its target would sell everything on the next check.
export function projectRoiTargetDragLimits(result) {
  if (!result?.ready || !(result.entrySpot > 0) || !(result.spot > 0)) return null;
  const move = positive(result.expectedMove) || result.spot * 0.05;
  const limits = result.side === "PUT"
    ? { min: Math.max(0.01, round2(result.spot - 4 * move)), max: round2(Math.min(result.entrySpot, result.spot) - 0.01) }
    : { min: round2(Math.max(result.entrySpot, result.spot) + 0.01), max: round2(result.spot + 4 * move) };
  return limits.min <= limits.max ? limits : null;
}

// A dragged target kept inside the limits, in whole cents. null when there is nothing to drag.
export function projectRoiClampTarget(result, price) {
  const limits = projectRoiTargetDragLimits(result);
  const value = Number(price);
  if (!limits || !Number.isFinite(value)) return null;
  return round2(Math.min(limits.max, Math.max(limits.min, value)));
}

// The targetKey a drop saves (2026-12-07): the key of the line he dragged. "your target" dragged again keeps the key it
// replaced, and so does the Odds view's one Target line once his target is saved (it is his target).
export function projectRoiDraggedTargetKey(plan, key, { oddsView = false } = {}) {
  const saved = typeof plan?.targetKey === "string" && plan.targetKey ? plan.targetKey : null;
  if (key === "mine" || (oddsView && key === "target")) return saved || "target";
  return String(key || "") || "target";
}

// The card's slider or a typed target (review 2026-12-07): the card's own target again, so his dragged target is gone
// from the card ("your exit", no "↺ auto"). clearRunning: a dragged target was saved, so a running chart trade loses
// it too; else it would still sell all at a price the card no longer shows. A plain slider move sends nothing.
export function projectRoiTypedTarget(plan, target) {
  return { changes: { target, targetKey: null }, clearRunning: Boolean(typeof plan?.targetKey === "string" && plan.targetKey) };
}

// The OI wall / level in the trade's direction closest to the exit price.
function wallNearestExit({ walls = [], spot, target, isCall }) {
  return (Array.isArray(walls) ? walls : [])
    .filter((wall) => {
      const level = positive(wall?.price);
      return level && (isCall ? level > spot : level < spot);
    })
    .sort((left, right) => Math.abs(Number(left.price) - target) - Math.abs(Number(right.price) - target))[0] || null;
}

// The C/P Levels targets (Ganesh 2026-12-03, IBM put chart: "270 is the next target in puts" ... "Use this reference
// for calls and puts for targets"): the strikes of the C/P Levels side table (the chain payload's callRows / putRows)
// past the stock in the trade's direction, nearest first. A strike closer than a quarter of the expected move is no
// target (IBM 275 call with the stock at 274.65), nor one past four expected moves (the 0-delta 150-170 puts).
// momx/chart_plan.py level_targets() is the same rule.
export const LEVEL_TARGET_MIN_MOVES = 0.25;
export const LEVEL_TARGET_MAX_MOVES = 4;

export function projectRoiLevelTargets({ levelRows = [], side = "CALL", spot = 0, expectedMove = 0 } = {}) {
  const price = positive(spot);
  const move = positive(expectedMove);
  if (!price || !move) return [];
  const isCall = sideOf(side) === "CALL";
  const sign = isCall ? 1 : -1;
  const seen = new Set();
  const out = [];
  for (const row of Array.isArray(levelRows) ? levelRows : []) {
    if (sideOf(row?.side) !== sideOf(side)) continue;
    const strike = round2(Number(row?.strike));
    if (!(strike > 0) || seen.has(strike)) continue;
    const away = round2(sign * (strike - price));
    if (away < round2(move * LEVEL_TARGET_MIN_MOVES) || away > round2(move * LEVEL_TARGET_MAX_MOVES)) continue;
    seen.add(strike);
    const labels = (Array.isArray(row?.liquidity_labels) ? row.liquidity_labels : []).map((label) => String(label || "").trim()).filter(Boolean);
    out.push({ stock: strike, reason: labels.length ? `C/P Levels ${labels.join(" · ")}` : "C/P Levels" });
  }
  return out.sort((left, right) => sign * (left.stock - right.stock));
}

// Everything the card and the chart lines show, from the live chain plus the
// trader's choices. `plan` fields left null/undefined fall back to live values.
export function buildProjectRoi({
  rows = [],
  spot = 0,
  expiryExpectedMoves = null,
  defaultExpiry = "",
  walls = [],
  levelRows = [],
  plan = {},
  now = new Date(),
} = {}) {
  const price = positive(spot);
  const side = sideOf(plan?.side);
  const isCall = side === "CALL";
  const sign = isCall ? 1 : -1;
  const expiries = projectRoiExpiries(rows, now);
  const wanted = String(plan?.expiry || defaultExpiry || "").slice(0, 10);
  const expiry = expiries.some((item) => item.expiry === wanted) ? wanted : expiries[0]?.expiry || "";
  const contracts = Math.max(1, Math.round(Number(plan?.contracts) || 1));
  const fill = buildRoiAutofill({ rows, spot: price, side, expiry, expiryExpectedMoves });
  const expectedMove = fill.expectedMove || roiExpiryExpectedMove({ rows, expiry, expiryExpectedMoves });
  const ready = Boolean(price && fill.ladder.length);

  const liveTarget = price && expectedMove ? round2(price + sign * expectedMove) : 0;
  // His dragged target (plan.targetKey, 2026-12-07): every target is first built as if none was typed (the strike
  // too: a target drag never changes the contract), then the dragged line is swapped for his price below. Without a
  // targetKey, plan.target is the card's typed / slider target, exactly as before.
  const targetKey = typeof plan?.targetKey === "string" && plan.targetKey ? plan.targetKey : null;
  const typedTarget = targetKey ? 0 : positive(plan?.target);
  const target = typedTarget || liveTarget;
  const targetMin = price ? round2(isCall ? price : Math.max(price - 2 * (expectedMove || price * 0.02), 0.01)) : 0;
  const targetMax = price ? round2(isCall ? price + 2 * (expectedMove || price * 0.02) : price) : 0;

  // Default strike: the ladder strike nearest the OI / level closest to the
  // exit. Without a wall on that side, the first OTM strike that trades.
  const wall = ready && target ? wallNearestExit({ walls, spot: price, target, isCall }) : null;
  const tradable = fill.ladder.filter((item) => item.entry > 0);
  let autoStrike = fill.defaultStrike;
  let strikeReason = "first OTM strike";
  if (wall && tradable.length) {
    const nearest = tradable.reduce((best, item) => (
      Math.abs(item.strike - Number(wall.price)) < Math.abs(best.strike - Number(wall.price)) ? item : best
    ), tradable[0]);
    autoStrike = nearest.strike;
    const wallSide = String(wall.side || "").trim().charAt(0).toUpperCase();
    const wallName = `${formatStrike(wall.price)}${wallSide === "C" || wallSide === "P" ? wallSide : ""}`;
    const wallOi = String(wall.title || "").trim();
    strikeReason = `strike from ${wallName}${wallOi ? ` ${wallOi}` : ""} wall — the OI / level nearest your exit`;
  }
  // First choice: the same ENTRY the Options chain marks (Ganesh 2026-11-11:
  // "I need same entry price/strike price in chart"), so the chart and the
  // chain never disagree. The wall rule above is the fallback.
  const chainEntry = ready ? projectRoiChainEntry({ rows, spot: price, side, expiry }) : null;
  if (chainEntry) {
    autoStrike = chainEntry.strike;
    strikeReason = "chain ENTRY · nearest 0.20 delta (same as the Options chain)";
  }
  const strike = positive(plan?.strike) || autoStrike;
  if (positive(plan?.strike)) strikeReason = "your pick";
  const row = (Array.isArray(rows) ? rows : []).find((item) => (
    String(item?.expiry || "").slice(0, 10) === expiry
    && sideOf(item?.side) === side
    && Number(item?.strike) === strike
  )) || null;
  const livePrice = roiContractPrice(row);
  // Entry price: the chain's price for that contract (bid/ask middle, as the
  // Options chain shows it) until the trader types a fill. `askEntry` keeps
  // its old name for the "↺ live" reset.
  const askEntry = round2(projectRoiChainPrice(row));
  const entry = positive(plan?.entry) || askEntry;
  const delta = Number(row?.delta || 0);
  const gamma = Number(row?.gamma || 0);

  // Value the contract from the stock price its quote belongs to. When that
  // differs from the live price by more than 1.5% (overnight, a halt), the
  // card warns that the option prices are stale.
  const quoteSpot = projectRoiQuoteSpot({ rows, expiry, spot: price });
  const quoteMismatch = Boolean(price && quoteSpot && Math.abs(quoteSpot - price) / price > 0.015);
  const valueSpot = quoteMismatch ? quoteSpot : price;
  const value = row && target ? projectRoiOptionValue({ side, spot: valueSpot, price: livePrice, delta, gamma, strike, target }) : 0;
  const roiPercent = entry > 0 && value > 0 ? round2(((value - entry) / entry) * 100) : null;
  const profit = roiPercent == null ? null : round2((value - entry) * 100 * contracts);

  // Three targets (Ganesh 2026-11-11: "give me at least 3 target"), picked
  // the same way as ROI Calc: half the expected move, the target on the
  // slider (the full move unless he moved it), and the biggest-OI strike
  // past the full move (1.5x the move without OI). Each carries the
  // contract's projected price there - the limit-sell for the broker.
  const [halfMove, , wallLevel] = roiAutoTargets({ rows, spot: price, side, expiry, expectedMove });
  // What prices a target (projectRoiTargetAt prices a target drag the same way, 2026-12-07).
  const targetModel = row ? { side, valueSpot, livePrice, delta, gamma, strike, entry, contracts } : null;
  const levelAt = (key, stock, reason) => {
    const { stock: at, value: levelValue, roiPercent: levelRoi, profit: levelProfit } = targetPricedAt(targetModel, stock, entry, contracts);
    return { key, stock: at, reason, value: levelValue, roiPercent: levelRoi, profit: levelProfit };
  };
  const candidates = [
    levelAt("t1", halfMove, "half the expected move"),
    levelAt("target", target, typedTarget ? "your target" : "full expected move"),
    levelAt("t3", wallLevel, "OI level past the move"),
  ].filter((level) => level.stock > 0);
  // How many targets to show: 1-6 (Ganesh 2026-11-11: "I use 1,2,3,4,5,6
  // give switch"), default 3. T4-T6 are runner levels past T3 ("if it
  // reaches T3, where is T4, T5?"): 2x, 2.5x and 3x the expected move, or
  // half a move past the previous target when T3 is already out there.
  const wantedCount = Math.round(Number(plan?.targetCount) || 3);
  const targetCount = Math.min(6, Math.max(1, wantedCount));
  const unique = (levels) => levels
    .filter((level, index) => levels.findIndex((other) => Math.abs(other.stock - level.stock) < 0.005) === index);
  const nearestFirst = (left, right) => sign * (left.stock - right.stock);
  // C/P Levels first (2026-12-03): every level is a target, a typed target too; the old levels above fill only the
  // slots the levels leave, nearest first. Without levels: the old three. A repeat of another level is shown once.
  const levelTargets = row && expectedMove ? projectRoiLevelTargets({ levelRows, side, spot: price, expectedMove })
    .map((level) => ({ ...levelAt(`lvl-${level.stock}`, level.stock, level.reason) })) : [];
  let nearTargets;
  if (levelTargets.length) {
    const kept = unique([...levelTargets, ...(typedTarget ? [levelAt("target", target, "your target")] : [])]);
    const fill = unique([...kept, ...candidates.filter((level) => level.key !== "target" || !typedTarget)
      .sort(nearestFirst)]).slice(kept.length);
    nearTargets = [...kept, ...fill.slice(0, Math.max(0, targetCount - kept.length))].sort(nearestFirst);
  } else {
    // Nearest first; a level that repeats another (a slider target dragged
    // onto the half move) is shown once.
    nearTargets = unique(candidates).sort(nearestFirst);
  }
  const runners = [];
  if (targetCount > nearTargets.length && expectedMove > 0 && price > 0 && nearTargets.length) {
    let farthest = nearTargets.at(-1).stock;
    [[2, "t4"], [2.5, "t5"], [3, "t6"]].slice(0, targetCount - nearTargets.length).forEach(([moves, key]) => {
      const byMove = round2(price + sign * moves * expectedMove);
      const minimum = round2(farthest + sign * expectedMove * 0.5);
      const stock = sign * (byMove - minimum) >= 0 ? byMove : minimum;
      if (!(stock > 0)) return;
      runners.push(levelAt(key, stock, `runner: ${moves}x the expected move`));
      farthest = stock;
    });
  }
  const autoTargets = [...nearTargets, ...runners]
    .slice(0, targetCount)
    .map((level, index) => ({ ...level, label: `T${index + 1}` }));
  // Entry and stop share one starting point (SPY 2026-11-12: the Entry line
  // sat at the 754.30 the plan was made at while the stop was measured from
  // the live 757.61, so the stop drew ABOVE the entry).
  //  - No typed fill: the entry is the live chain price, so the Entry line is
  //    the live stock price and the stop is measured from there.
  //  - Typed fill: the Entry line is the stock price when the fill was typed
  //    (`entrySpot`, saved by the card) and the stop is measured from that
  //    point with the fill price, so it always sits on the losing side.
  const entryTyped = positive(plan?.entry) > 0;
  // A Bot-page Webull trade knows its fill but not the stock price at the fill (2026-12-08). The Entry line goes where
  // the contract is worth that fill now, by the same model as the targets and stops, so the Entry, stop and target
  // all read in one frame instead of the fill being pinned to today's price.
  const fillSpot = entryTyped && !positive(plan?.entrySpot) && plan?.fromTrade === true && row && livePrice > 0 && valueSpot > 0
    ? (entry > livePrice
      ? winStockRaw({ side, spot: valueSpot, price: livePrice, delta, gamma, strike, value: entry })
      : stopStockRaw({ side, spot: valueSpot, price: livePrice, delta, gamma, strike, stopPremium: entry }))
    : null;
  const entrySpot = entryTyped ? (positive(plan?.entrySpot) || (fillSpot ? round2(fillSpot) : 0) || price) : price;
  const halfPremium = entry > 0 ? round2(entry * 0.5) : 0;
  const stopFrom = entryTyped ? entrySpot : valueSpot;
  const modelStop = row && halfPremium ? projectRoiStopStock(entryTyped
    ? { side, spot: entrySpot, price: entry, delta, gamma, strike, stopPremium: halfPremium }
    : { side, spot: valueSpot, price: livePrice, delta, gamma, strike, stopPremium: halfPremium }) : null;
  // The move that halves the contract is measured from the stock price its quote belongs to, then drawn from the
  // Entry line (QBTS 2026-12-03, premarket: quotes from the 9.38 close, stock at 10.10; the put stop drew at 9.70,
  // BELOW the entry. Ganesh: "the stop loss should be above the entry?"). With fresh quotes the two are the same point.
  const halfStop = modelStop == null ? null : Math.max(0, round2(entrySpot + (modelStop - stopFrom)));
  // The OI stop: past the first high-OI level beyond the -50% point, priced with the same option model.
  let stopStock = halfStop;
  let stopPremium = halfPremium;
  let stopPct = halfPremium ? -50 : null;
  let stopWall = null;
  let stopValue = null;
  const oiWall = halfStop ? projectRoiOiStopWall({ side, halfStop, walls }) : null;
  if (oiWall) {
    const oiStock = Math.max(0, round2(isCall ? oiWall.price - OI_STOP_OFFSET : oiWall.price + OI_STOP_OFFSET));
    const base = entryTyped ? entry : livePrice;
    const valueThere = optionValueRaw({ side, spot: stopFrom, price: base, delta, gamma, strike, target: stopFrom + (oiStock - entrySpot) });
    // The loss is against the entry (what the robot pays), rounded up, so the option stop it sells at (entry x
    // (1 - loss)) is never above the option's value when the stock reaches the OI stop.
    const lossShare = entry > 0 ? Math.max(0.5, 1 - valueThere / entry) : 1;
    if (oiStock > 0 && lossShare <= OI_STOP_MAX_LOSS) {
      stopPct = -Math.ceil(lossShare * 100 - 1e-9);
      stopStock = oiStock;
      // Whole cents down, the robot's own rule (runner_exit.option_stop_price), so chart and robot show one price.
      stopPremium = Math.floor(entry * (100 + stopPct) + 1e-6) / 100;
      // The option's value when the stock reaches the OI stop: the Entry request works the loss out again from it
      // against the price the robot really pays (chartEntryTrade.js).
      stopValue = Math.floor(valueThere * 100 + 1e-6) / 100;
      stopWall = oiWall;
    }
  }
  let stopLoss = stopPremium ? round2(-(entry - stopPremium) * 100 * contracts) : null;
  const autoStopStock = stopStock;
  const autoStopPct = stopPct;
  // His dragged stop (plan.stop, 2026-12-06): same model and frame as the OI stop; the drag stays between the Entry
  // line and the 75% loss point. A saved stop outside that (the Entry line moved past it) falls back to the auto stop.
  const stopModel = row && entry > 0 && halfStop != null
    ? { side, stopFrom, base: entryTyped ? entry : livePrice, delta, gamma, strike, entry, entrySpot }
    : null;
  let stopLimitStock = null;
  if (stopModel) {
    const limitRaw = stopStockRaw({ side, spot: stopFrom, price: stopModel.base, delta, gamma, strike, stopPremium: entry * (1 - OI_STOP_MAX_LOSS) });
    if (limitRaw == null) stopLimitStock = isCall ? 0.01 : round2(entrySpot * 2);
    else {
      const shifted = entrySpot + (limitRaw - stopFrom);
      // Whole cents on the safe side of the 75% point.
      stopLimitStock = isCall ? Math.max(0.01, Math.ceil(shifted * 100 - 1e-6) / 100) : Math.floor(shifted * 100 + 1e-6) / 100;
    }
  }
  const wantedStop = positive(plan?.stop);
  let stopManual = false;
  let stopInvalid = false;
  if (wantedStop && stopModel) {
    const at = round2(wantedStop);
    const losingSide = isCall ? at < round2(entrySpot) : at > round2(entrySpot);
    // A Bot-page Webull trade's stock stop is what the robot sells at (2026-12-08): drawn where it is, even past the
    // 75% point a drag stops at; the card would otherwise swap in its own stop and disagree with the Bot page.
    const withinLimit = plan?.fromTrade === true
      || (stopLimitStock > 0 && (isCall ? at >= stopLimitStock - 1e-9 : at <= stopLimitStock + 1e-9));
    const priced = losingSide && withinLimit ? manualStopAt(stopModel, at, contracts) : null;
    if (priced) {
      ({ stopStock, stopPct, stopValue, stopPremium, stopLoss, stopWall } = priced);
      stopManual = true;
      if (plan?.fromTrade === true && row && livePrice > 0 && valueSpot > 0 && entry > 0) {
        // A Bot-page trade (2026-12-08): what the contract is worth at the stop is read from its price NOW (the
        // fill's stock price is only estimated, and time has passed), so it agrees with the option stop line.
        const liveThere = optionValueRaw({ side, spot: valueSpot, price: livePrice, delta, gamma, strike, target: stopStock });
        stopValue = Math.floor(liveThere * 100 + 1e-6) / 100;
        stopPremium = stopValue;
        stopPct = -Math.min(99, Math.max(1, Math.ceil((1 - liveThere / entry) * 100 - 1e-9)));
        stopLoss = round2(-(entry - stopPremium) * 100 * contracts);
      }
    } else {
      stopInvalid = true;
    }
  }

  // His dragged target (2026-12-07): the line he dragged (targetKey; the level nearest his price when no level has that
  // key any more, the levels moved) becomes "mine" at his price; the others stay where they were. Valid only on the
  // winning side of the Entry line and inside projectRoiTargetDragLimits; else the auto targets with targetInvalid.
  // A plan set from a Bot-page Webull trade (fromTrade + tradeExit, 2026-12-08 his "Chart I see different target/SL"):
  // the targets are the trade's own, not the chart's levels. The exit rule's +100% target (the option at 2x what was
  // paid) is drawn at the stock price where the contract is worth that; his own target, when he set one, beside it.
  const tradeExit = plan?.fromTrade === true && plan?.tradeExit && typeof plan.tradeExit === "object" ? plan.tradeExit : null;
  const ruleValue = tradeExit ? positive(tradeExit.target) : 0;
  const ruleStock = ruleValue && targetModel
    ? winStockRaw({ side, spot: valueSpot, price: livePrice, delta, gamma, strike, value: ruleValue }) : null;
  const ruleTarget = ruleStock ? { ...levelAt("target", ruleStock, "the exit rule's +100%"), label: "T1" } : null;
  const baseTargets = ruleTarget ? [ruleTarget] : autoTargets;
  let targets = baseTargets;
  let mainTarget = ruleTarget ? ruleTarget.stock : target;
  let mainValue = ruleTarget ? ruleTarget.value : value;
  let mainRoi = ruleTarget ? ruleTarget.roiPercent : roiPercent;
  let mainProfit = ruleTarget ? ruleTarget.profit : profit;
  let targetMine = false;
  let targetInvalid = false;
  const wantedTarget = targetKey ? positive(plan?.target) : 0;
  if (wantedTarget && ready && baseTargets.length) {
    const at = round2(wantedTarget);
    const limits = projectRoiTargetDragLimits({ ready, side, spot: round2(price), entrySpot: round2(entrySpot), expectedMove });
    // past the Entry line and the live price both (review 2026-12-07: the limits hold the live price too)
    const winning = isCall ? at > round2(Math.max(entrySpot, price)) : at < round2(Math.min(entrySpot, price));
    if (limits && winning && at >= limits.min - 1e-9 && at <= limits.max + 1e-9) {
      const mine = levelAt("mine", at, PROJECT_ROI_YOUR_TARGET);
      let index = baseTargets.findIndex((level) => level.key === targetKey);
      if (index < 0) {
        index = baseTargets.reduce((best, level, i) => (
          Math.abs(level.stock - at) < Math.abs(baseTargets[best].stock - at) ? i : best), 0);
      }
      // The exit rule's +100% stays on the chart beside his target (it still sells there); it is not dragged.
      const kept = ruleTarget ? [{ ...ruleTarget, key: "rule-target" }] : [];
      targets = [...baseTargets.map((level, i) => (i === index ? mine : level)), ...kept]
        .sort(nearestFirst)
        .map((level, i) => ({ ...level, label: `T${i + 1}` }));
      mainTarget = at;
      mainValue = mine.value;
      mainRoi = mine.roiPercent;
      mainProfit = mine.profit;
      targetMine = true;
    } else {
      targetInvalid = true;
    }
  }

  return {
    ready,
    spot: round2(price),
    quoteSpot,
    quoteMismatch,
    side,
    sideLetter: isCall ? "C" : "P",
    expiries: expiries.slice(0, 3),
    expiry,
    expectedMove,
    // The picked contract is always in the ladder, even past the expected move
    // (the chain's 0.20-delta ENTRY often is), so it shows as "picked".
    ladder: !row || fill.ladder.some((item) => item.strike === strike) ? fill.ladder : [...fill.ladder, {
      strike,
      price: roiContractPrice(row),
      entry: projectRoiChainPrice(row),
      delta: Number(row.delta || 0),
      gamma: Number(row.gamma || 0),
      openInterest: Number(row.open_interest || 0),
      distance: round2(strike - price),
      isAtm: false,
    }],
    strike,
    strikeReason,
    contract: row,
    livePrice: round2(livePrice),
    askEntry,
    entry: round2(entry),
    entryTyped: positive(plan?.entry) > 0,
    entrySpot: round2(entrySpot),
    target: round2(mainTarget),
    targetTyped: typedTarget > 0,
    // His dragged target (2026-12-07): in use, or saved but no longer valid (the auto targets are shown instead); the
    // key of the line it replaced, the auto main target (the card's "↺ auto"), and what prices a drag.
    targetMine,
    targetInvalid,
    targetKey,
    autoTarget: round2(target),
    targetModel,
    targetMin,
    targetMax,
    contracts,
    projectedValue: mainValue,
    roiPercent: mainRoi,
    profit: mainProfit,
    targets,
    targetCount,
    stopPremium,
    stopStock,
    stopLoss,
    // -50, or the OI stop's loss (-51 to -75), and the high-OI level it sits past (null for the -50% stop).
    stopPct,
    stopWall,
    stopValue,
    // His dragged stop (plan.stop): in use, or saved but no longer valid (the auto stop is shown instead).
    stopManual,
    stopInvalid,
    // The auto (-50% / OI) stop, for the card's "↺ auto" hint.
    autoStopStock,
    autoStopPct,
    // The 75% loss point the drag clamps at, and what prices a drag (projectRoiStopAt).
    stopLimitStock,
    stopModel,
    // A Bot-page Webull trade's option stop (2026-12-08): the exit rule also sells when the bid falls to this price;
    // drawn at the stock price where the contract is worth it. 0 when the plan is not from a trade.
    tradeOptionStop: tradeExit ? positive(tradeExit.optionStop) : 0,
    tradeOptionStopStock: tradeExit && positive(tradeExit.optionStop) && row && livePrice
      ? (projectRoiStopStock({ side, spot: valueSpot, price: livePrice, delta, gamma, strike, stopPremium: positive(tradeExit.optionStop) }) || 0) : 0,
    tradeTrailStop: tradeExit ? positive(tradeExit.trailStop) : 0,
    tradeTrailStopStock: tradeExit && positive(tradeExit.trailStop) && row && livePrice
      ? (projectRoiStopStock({ side, spot: valueSpot, price: livePrice, delta, gamma, strike, stopPremium: positive(tradeExit.trailStop) }) || 0) : 0,
    fromTrade: Boolean(tradeExit),
  };
}

// Call AND put on one plan (Ganesh 2026-11-11: "I see only up side, I don't
// see down side" -> both). The plan's top-level side/strike/entry/target are
// the side the card is editing; `other` keeps the opposite side's choices, so
// flipping Call <-> Put never loses either one. `both` draws the two sides.
// Appended to the Entry box when the option quotes belong to another stock
// price (see projectRoiQuoteSpot).
export const STALE_NOTE = "  ⚠ quotes old";
// The words on a stop he dragged (line, card, odds).
export const PROJECT_ROI_YOUR_STOP = "your stop";
// The words on a target he dragged (line, card, odds; 2026-12-07).
export const PROJECT_ROI_YOUR_TARGET = "your target";

export function projectRoiOppositeSide(side) {
  return sideOf(side) === "CALL" ? "PUT" : "CALL";
}

export function projectRoiOtherPlan(plan = {}) {
  const other = plan?.other || {};
  return {
    ...plan,
    side: projectRoiOppositeSide(plan?.side),
    strike: other.strike ?? null,
    entry: other.entry ?? null,
    target: other.target ?? null,
    targetKey: other.targetKey ?? null,
    stop: other.stop ?? null,
    other: undefined,
  };
}

export function projectRoiSwapSide(plan = {}, side = "CALL") {
  const wanted = sideOf(side);
  if (sideOf(plan?.side) === wanted) return plan;
  const other = plan?.other || {};
  return {
    ...plan,
    side: wanted,
    strike: other.strike ?? null,
    entry: other.entry ?? null,
    target: other.target ?? null,
    // Each side keeps its own dragged stop: a call stop under the price never becomes a put stop. And its own dragged
    // target (2026-12-07).
    targetKey: other.targetKey ?? null,
    stop: other.stop ?? null,
    other: {
      strike: plan?.strike ?? null, entry: plan?.entry ?? null, target: plan?.target ?? null,
      ...(plan?.targetKey ? { targetKey: plan.targetKey } : {}),
      stop: plan?.stop ?? null,
    },
  };
}

// Lines for one side, or for both: one Entry box naming both contracts, the
// call targets/stop keyed "c-...", the put targets/stop keyed "p-...". The
// contract in each box (222.5C / 210P) tells the sides apart.
export function projectRoiPlanLines(primary, secondary = null) {
  const first = projectRoiChartLines(primary);
  const second = secondary ? projectRoiChartLines(secondary) : [];
  if (!second.length) return first;
  if (!first.length) return second;
  const call = primary.side === "CALL" ? primary : secondary;
  const put = primary.side === "CALL" ? secondary : primary;
  const callLines = primary.side === "CALL" ? first : second;
  const putLines = primary.side === "CALL" ? second : first;
  const name = (result) => `${formatStrike(result.strike)}${result.sideLetter} $${result.entry.toFixed(2)}`;
  return [
    { key: "entry", price: call.entrySpot, color: "#e8f4ff", title: `Entry ${call.entrySpot.toFixed(2)}  ${name(call)} · ${name(put)}${call.quoteMismatch || put.quoteMismatch ? STALE_NOTE : ""}` },
    ...callLines.filter((line) => line.key !== "entry").map((line) => ({ ...line, key: `c-${line.key}` })),
    ...putLines.filter((line) => line.key !== "entry").map((line) => ({ ...line, key: `p-${line.key}` })),
  ];
}

// The three chart lines. Entry sits at the stock price when the plan was made.
// "−60%" (the stop's loss), "−50%" when no OI stop applies.
export function projectRoiStopPctText(result) {
  return `−${Math.abs(Number(result?.stopPct) || 50)}%`;
}

// "  0.5 under 720.00 OI" (call) / "  0.5 over 650.00 OI" (put), "" for the -50% stop, "  your stop" for his dragged one.
export function projectRoiStopWallText(result) {
  if (result?.stopManual) return `  ${PROJECT_ROI_YOUR_STOP}`;
  const wall = result?.stopWall;
  if (!wall?.price) return "";
  return `  ${OI_STOP_OFFSET} ${result.side === "PUT" ? "over" : "under"} ${wall.price.toFixed(2)} OI`;
}

// A target box: "T2 207.00  +64%  205C $2.95", ending "  your target" on the one he dragged (key "mine", 2026-12-07).
export function projectRoiTargetTitle(result, level) {
  const contract = `${formatStrike(result?.strike)}${result?.sideLetter || ""}`;
  const stock = Number(level?.stock) || 0;
  const value = Number(level?.value) || 0;
  return `${level?.label || ""} ${stock.toFixed(2)}${level?.roiPercent == null ? "" : `  ${formatPercent(level.roiPercent)}`}`
    + `${value > 0 ? `  ${contract} $${value.toFixed(2)}` : ""}${level?.key === "mine" ? `  ${PROJECT_ROI_YOUR_TARGET}` : ""}`;
}

export function projectRoiChartLines(result) {
  if (!result?.ready || !result.contract) return [];
  const contract = `${formatStrike(result.strike)}${result.sideLetter}`;
  const lines = [{
    key: "entry",
    price: result.entrySpot,
    color: "#e8f4ff",
    title: `Entry ${result.entrySpot.toFixed(2)}  ${contract} $${result.entry.toFixed(2)}${result.quoteMismatch ? STALE_NOTE : ""}`,
  }];
  // One box per target: stock level, ROI, and the contract's projected price
  // there - the limit-sell price for the broker (Ganesh 2026-11-11: "target
  // and exit price to set my broker", "give me at least 3 target").
  (result.targets || []).forEach((level) => {
    lines.push({ key: level.key, price: level.stock, color: "#3dff8a", title: projectRoiTargetTitle(result, level) });
  });
  if (result.stopStock > 0) {
    // Stock stop and the contract's stop price for the broker; past a high-OI level when the OI stop is on.
    lines.push({ key: "stop", price: result.stopStock, color: "#ff5a6a", title: `Stop ${result.stopStock.toFixed(2)}  ${projectRoiStopPctText(result)}  ${contract} $${result.stopPremium.toFixed(2)}${projectRoiStopWallText(result)}` });
  }
  if (result.tradeOptionStopStock > 0 && result.tradeOptionStop > 0) {
    // The Webull trade's option stop (2026-12-08), as the Bot page names it. Not dragged: it moves with the stock stop.
    lines.push({ key: "option-stop", price: result.tradeOptionStopStock, color: "#ff5a6a",
      title: `Option stop ${result.tradeOptionStopStock.toFixed(2)}  ${contract} $${result.tradeOptionStop.toFixed(2)}` });
  }
  if (result.tradeTrailStopStock > 0 && result.tradeTrailStop > 0) {
    // Up 100%, the exit rule's trailing stop (the journal's "Trailing stop $0.60"). Not dragged.
    lines.push({ key: "trail-stop", price: result.tradeTrailStopStock, color: "#ffb020",
      title: `Trailing stop ${result.tradeTrailStopStock.toFixed(2)}  ${contract} $${result.tradeTrailStop.toFixed(2)}` });
  }
  return lines;
}

export function formatStrike(strike) {
  const value = Number(strike);
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/0$/, "");
}

export function formatPercent(value) {
  const number = Math.round(Number(value) || 0);
  return `${number >= 0 ? "+" : "−"}${Math.abs(number)}%`;
}

export function formatDollars(value) {
  const number = Math.round(Number(value) || 0);
  return `${number >= 0 ? "+" : "−"}$${Math.abs(number).toLocaleString("en-US")}`;
}

// Saved plans, one per ticker. Storage can be missing or throw (private
// window, phone storage full); the card then works for the session only.
export function readProjectRoiPlans(storage = globalThis.localStorage) {
  try {
    const parsed = JSON.parse(storage?.getItem(PROJECT_ROI_STORAGE_KEY) || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function writeProjectRoiPlans(plans, storage = globalThis.localStorage) {
  try {
    storage?.setItem(PROJECT_ROI_STORAGE_KEY, JSON.stringify(plans || {}));
  } catch {
    /* Storage unavailable: the plan lives until the page reloads. */
  }
}
