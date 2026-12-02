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

/** "Chain price as of 10:41" (ET clock). */
export function chainAsOfText(ms) {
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
  };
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
const modeOf = (mode) => (mode === "off" || WEBULL[mode] ? mode : "margin");

/** "Ticker trader + Webull Margin": where Trade sends it, by the Bot page switch (Margin is the default). */
export function entryDestination(mode) {
  const key = modeOf(mode);
  return key === "off" ? "Ticker trader only" : `Ticker trader${WEBULL[key]}`;
}

/** "NVDA 104 Call Dec 5: limit buy 1 at $1.05 sent. Ticker trader + Webull Margin." */
export function entryDoneText(label, qty, price, mode) {
  const key = modeOf(mode);
  return `${label}: limit buy ${qty} at $${Number(price).toFixed(2)} sent. Ticker trader${key === "off" ? "" : WEBULL[key]}.`;
}
