// Tap the chart's Entry label -> trade it in the Ticker trader (2026-11-30).
// Ganesh: "In chart from entry ... if clicked the entry from the chart take trade 'ticker trade'".
// 2026-12-01: "When I click the entry give me popup with mid price, no of cons". The tap opens a box with the
// chart's own contract, a Price (the live mid, editable) and Contracts; Trade sends a limit buy to the Ticker
// trader (simulated) and to the Webull practice account(s) chosen on the Bot page.
import { formatStrike } from "./chartProjectRoi.js";
import { etParts } from "./marketSession.js";

export const ENTRY_URL = "/api/momx-scanner/ticker-trader/entry";
export const WINDOW_TEXT = "Trades are taken 9:30 to 3:50 PM ET.";
export const MAX_QTY = 20;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// Whole cents; the tiny nudge keeps 1.025 (stored as 1.02499...) from rounding down.
const round2 = (value) => Math.round(value * 100 + 1e-7) / 100;
const positive = (value) => {
  const n = Number(value);
  return value !== null && value !== "" && Number.isFinite(n) && n > 0 ? n : 0;
};
const sideOf = (side) => (String(side || "CALL").toUpperCase() === "PUT" ? "PUT" : "CALL");

// Which label box (if any) a click at {x, y} landed on. boxes: {key: {x, y, w, h}} in the pane's media pixels.
export function labelAt(boxes, point) {
  if (!boxes || !point) return null;
  const x = Number(point.x);
  const y = Number(point.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  for (const [key, box] of Object.entries(boxes)) {
    if (!box) continue;
    if (x >= box.x - 2 && x <= box.x + box.w + 2 && y >= box.y - 2 && y <= box.y + box.h + 2) return key;
  }
  return null;
}

/** "NVDA 104 Call Dec 5": the chart plan's contract as a trader says it. */
export function entryContractLabel(ticker, result) {
  const name = String(ticker || "").trim().toUpperCase();
  if (!result || !(Number(result.strike) > 0)) return name;
  const [, month, day] = String(result.expiry || "").split("-").map(Number);
  const when = month >= 1 && month <= 12 && day ? ` ${MONTHS[month - 1]} ${day}` : "";
  return `${name} ${formatStrike(result.strike)} ${sideOf(result.side) === "PUT" ? "Put" : "Call"}${when}`;
}

/** The chain's price for the contract: the bid/ask middle, else the ask the card used. null when none. */
export function chainMid(result) {
  const bid = positive(result?.contract?.bid);
  const ask = positive(result?.contract?.ask);
  if (bid && ask) return round2((bid + ask) / 2);
  const fallback = positive(result?.askEntry) || ask;
  return fallback ? round2(fallback) : null;
}

/** The note under a price that is not live: "Chain price as of 10:41" (ET clock) from the quote's own time
 *  (the entry route's quoteAt: ISO text, epoch seconds or epoch ms), else "Chain price (not live)". Never the
 *  time he tapped: that would call an old chain price current. */
export function chainPriceNote(quoteAt) {
  let ms = NaN;
  if (typeof quoteAt === "number") ms = quoteAt > 0 ? (quoteAt < 1e12 ? quoteAt * 1000 : quoteAt) : NaN;
  else if (typeof quoteAt === "string" && quoteAt.trim()) ms = Date.parse(quoteAt);
  if (!Number.isFinite(ms)) return "Chain price (not live)";
  const { hour, minute } = etParts(ms);
  return `Chain price as of ${hour % 12 || 12}:${String(minute).padStart(2, "0")}`;
}

// The request the entry route takes: the chart's exact contract, his limit price and his contracts.
// null when there is nothing to trade or the price / contracts are not usable.
export function entryTradeRequest(ticker, plan, result, form) {
  const name = String(ticker || "").trim().toUpperCase();
  if (!name || !plan || plan.hidden === true || !result?.contract) return null;
  const contract = String(result.contract.symbol || "").trim();
  if (!contract) return null;
  const price = positive(form?.price);
  const qty = form?.qty === "" || form?.qty == null ? NaN : Number(form.qty);
  if (!price || !Number.isInteger(qty) || qty < 1 || qty > MAX_QTY) return null;
  return {
    ticker: name,
    side: sideOf(result.side || plan.side),
    contract,
    strike: Number(result.strike),
    expiry: String(result.expiry || "").slice(0, 10),
    price: round2(price),
    qty,
    stopStock: positive(result.stopStock) || null,
    // The stop's loss (50, or the OI stop's 51-75): the robot's option stop sells at this loss, so its fixed -50%
    // sale cannot fire before the stock reaches the OI stop (2026-12-06). Only with a stock stop.
    stopLossPct: entryStopLossPct(result, price),
  };
}

// The OI stop's loss against the price the robot pays (the chart worked it out against its own entry): the option's
// value at the stop over that price, rounded up, 50 to 75, so the option stop is never above that value. The -50%
// stop sends 50; no stock stop sends null. His dragged stop (2026-12-06) carries its option value too; one tighter than
// -50% sends 50 (the stock stop sells first, the option stop is only a backstop). Never outside 50..75: the Ticker
// trader and the Webull practice refuse anything else.
function entryStopLossPct(result, price) {
  if (!positive(result.stopStock) || !(Number(result.stopPct) < 0)) return null;
  const clamp = (pct) => Math.min(75, Math.max(50, pct));
  const value = positive(result.stopValue);
  if (!value || !price) return clamp(Math.abs(Math.round(Number(result.stopPct))));
  return clamp(Math.ceil((1 - value / price) * 100 - 1e-9));
}

export function entryTradeQuestion(request) {
  if (!request) return "";
  return `Trade ${request.ticker} ${request.side === "PUT" ? "Put" : "Call"} in the Ticker trader?`;
}

/** Weekday, 9:30 <= ET < 15:50: when the Ticker trader takes a new trade. */
export function tradeWindowOpen(nowMs) {
  const { weekday, hour, minute } = etParts(nowMs);
  if (weekday === "Sat" || weekday === "Sun") return false;
  const minutes = hour * 60 + minute;
  return minutes >= 9 * 60 + 30 && minutes < 15 * 60 + 50;
}

/** Why Trade is greyed out ("" = it is not). `info` is the entry route's read, null when that read failed
 *  (then only the clock decides; the server checks again on Trade). */
export function entryBlock(info, nowMs) {
  if (info?.busy) return String(info.busyText || "Already in the Ticker trader, stop it first");
  if ((info && info.windowOpen === false) || !tradeWindowOpen(nowMs)) return WINDOW_TEXT;
  return "";
}

const WEBULL = { cash: " + Webull Cash", margin: " + Webull Margin", both: " + Webull Cash and Margin" };

/** "Ticker trader + Webull Margin": where Trade sends it, by the Bot page switch. No mode known (the read
 *  failed): no account is claimed. */
export function entryDestination(mode) {
  if (mode === "off") return "Ticker trader only";
  return WEBULL[mode] ? `Ticker trader${WEBULL[mode]}` : "Ticker trader + Webull (per the Bot page switch)";
}

/** "NVDA 104 Call Dec 5: limit buy 1 at $1.05 sent. Ticker trader + Webull Margin." from the POST reply's
 *  `webull` ({mode, accounts, error}). Webull is named only when it took the order: an error, an empty
 *  account list or no mode names the Ticker trader alone (the Webull error is shown under it). */
export function entryDoneText(label, qty, price, webull) {
  const failed = !webull || (typeof webull.error === "string" && webull.error.trim() !== "")
    || (Array.isArray(webull.accounts) && webull.accounts.length === 0);
  const where = !failed && WEBULL[webull.mode] ? WEBULL[webull.mode] : "";
  return `${label}: limit buy ${qty} at $${Number(price).toFixed(2)} sent. Ticker trader${where}.`;
}

// The option chain (2026-12-04, "from any strike like Webull option chain"): a tap on a row's call or put side
// opens the same Entry box for that contract. A chain contract in the shape the box reads (buildProjectRoi's
// result): 1 contract to start (the entry route may suggest its default), priced at the bid/ask middle, no stock
// stop (there is no chart plan; the option stop and the trail sell). null when the row has no contract.
export function chainEntryResult(row, side) {
  const symbol = String(row?.symbol || "").trim();
  const strike = positive(row?.strike);
  if (!row || !symbol || !strike) return null;
  return {
    side: sideOf(side || row.side),
    strike,
    expiry: String(row.expiry || "").slice(0, 10),
    contracts: 1,
    askEntry: positive(row.mark) || null,
    contract: { symbol, bid: positive(row.bid), ask: positive(row.ask) },
  };
}

/** Which half of a chain row a tapped cell is on, from its class: "CALL", "PUT", or null (the strike). */
export function chainCellSide(className) {
  const classes = String(className || "").split(/\s+/);
  if (classes.includes("call-value")) return "CALL";
  if (classes.includes("put-value")) return "PUT";
  return null;
}
