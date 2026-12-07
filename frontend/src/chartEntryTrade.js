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
    // His dragged target (2026-12-07): the new trade sells everything there too. Only a target he dragged; the
    // request is otherwise exactly as before.
    ...(result.targetMine && positive(result.target) ? { targetStock: round2(positive(result.target)) } : {}),
  };
}

/** "Sells all at your target 195.00.": the Entry box line when his dragged target goes with the Entry (2026-12-07).
 *  The running worker learns targets at the next PC restart: its entry read has no `targetSell`, and the line says
 *  so. While reading, or when the read failed, no restart is claimed. "" without his target. */
export function entryTargetText(result, info) {
  const at = result?.targetMine ? positive(result.target) : 0;
  if (!at) return "";
  const later = info?.ok === true && info.targetSell !== true ? " (starts after the next PC restart)" : "";
  return `Sells all at your target ${round2(at).toFixed(2)}${later}.`;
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

// ---- Every Entry is its own order (2026-12-07, "Same as Webull") -------------------------------------------------
// Ganesh: "Not only same cons it will add different strike or different cons or different mid prize. Same as Webull."
// The new worker's entry read says `independent: true` and lists what already runs on the ticker and side
// (`entries`); a Trade then always adds a new order next to them and never cancels or replaces anything. The worker
// running until the next PC restart is older code: it would refuse a second order on the side, or REPLACE a waiting
// one, so with any order running there Trade stays off with SECOND_ORDER_RESTART_TEXT. The replace bridge (cancel the
// pending run, poll, retry on "Cancelling your pending") is gone.
export const SECOND_ORDER_RESTART_TEXT = "already has an order running. A second order next to it starts after the next PC restart.";

/** "NVDA Call already has an order running. A second order next to it starts after the next PC restart." */
export function secondOrderRestartText(ticker, side) {
  const name = String(ticker || "").trim().toUpperCase();
  return `${name ? `${name} ${sideOf(side) === "PUT" ? "Put" : "Call"}` : "This ticker and side"} ${SECOND_ORDER_RESTART_TEXT}`;
}

/** Why Trade is greyed out ("" = it is not). `info` is the entry route's read, null when that read failed (then only
 *  the clock decides; the server checks again on Trade). The new worker (`independent`) never blocks for orders
 *  already running; the old one does while anything runs on the side (busy, or a pending buy it would replace). */
export function entryBlock(info, nowMs, ticker = "", side = "CALL") {
  if (info && info.independent !== true && (info.busy || (info.pending && typeof info.pending === "object"))) {
    return secondOrderRestartText(ticker, side);
  }
  if ((info && info.windowOpen === false) || !tradeWindowOpen(nowMs)) return WINDOW_TEXT;
  return "";
}

// Review 2026-12-07: a failed, slow or old read must never let a Trade reach the old worker blind (it would cancel
// and replace a waiting order). Unless the read said the worker takes many orders (`independent`), the box reads
// again just before it sends, and sends only when that fresh read shows nothing running on the side.
export const ENTRY_CHECK_FAILED_TEXT = "Could not check what already runs on this ticker and side, so nothing was sent. Tap Trade to try again.";

/** True when a Trade must read the entry route again first: the last read failed, is missing or is the old worker. */
export function entryNeedsCheck(info) {
  return !(info?.ok === true && info.independent === true);
}

/** What the fresh read before a Trade allows: {go: true, text: ""}, or {go: false, text} (why nothing was sent). */
export function entryCheckStep(fresh, nowMs, ticker = "", side = "CALL") {
  if (fresh?.ok !== true) return { go: false, text: ENTRY_CHECK_FAILED_TEXT };
  const text = entryBlock(fresh, nowMs, ticker, side);
  return { go: !text, text };
}

/** True while the box still reads the entry route (null): Trade waits for it (2026-12-07 ABNB: a Trade tapped in
 *  those 2-4 s went out before the box knew what was running, and the running worker refused it). */
export function entryTradeWaiting(info) {
  return info == null;
}

/** One order already running, as the box lists it: "Waiting · 190C Dec 19 · 2 @ $3.10" (its limit and count),
 *  "Holding · 185C Dec 19 · 1 @ $2.85" (what it holds and paid), "Stopping · ...". Only what is known is said. */
function entryRunningLine(entry, side) {
  const state = entry?.status === "open" ? "Holding" : entry?.status === "stopping" ? "Stopping" : "Waiting";
  const strike = positive(entry?.strike);
  const [, month, day] = String(entry?.expiry || "").split("-").map(Number);
  const when = month >= 1 && month <= 12 && day ? ` ${MONTHS[month - 1]} ${day}` : "";
  const contract = strike ? `${formatStrike(strike)}${sideOf(side) === "PUT" ? "P" : "C"}${when}` : "";
  const holds = positive(entry?.held) > 0 && entry?.status !== "waiting";
  const qty = holds ? positive(entry.held) : positive(entry?.qty);
  const paid = holds ? positive(entry.entry) || positive(entry.limit) : positive(entry?.limit);
  const size = qty && paid ? `${qty} @ $${paid.toFixed(2)}` : qty ? String(qty) : "";
  return [state, contract, size].filter(Boolean).join(" · ");
}

/** What already runs on this ticker and side, from the new worker's read: {header, lines}, or null (nothing running,
 *  the old worker, or no read). */
export function entryRunningLines(info, ticker, side) {
  if (!info || info.independent !== true || !Array.isArray(info.entries) || !info.entries.length) return null;
  const n = info.entries.length;
  const who = `${String(ticker || "").trim().toUpperCase()} ${sideOf(side) === "PUT" ? "Put" : "Call"}`;
  return {
    header: `Already running on ${who}: ${n} ${n === 1 ? "order" : "orders"}. This one is added; nothing is cancelled.`,
    lines: info.entries.map((entry) => entryRunningLine(entry, side)),
  };
}

/** " (order #2)" after the sent line, from the run id the POST returned (NVDA-CALL-2); "" for the first order or an
 *  id that is not of this ticker and side. The number follows the whole group, so a dashed ticker (BRK-B) is safe. */
export function entryOrderSuffix(runId, ticker, side) {
  const group = `${String(ticker || "").trim().toUpperCase()}-${sideOf(side)}`;
  const id = String(runId || "");
  const rest = id.startsWith(`${group}-`) ? id.slice(group.length + 1) : "";
  return /^\d+$/.test(rest) && Number(rest) > 1 ? ` (order #${Number(rest)})` : "";
}

/** The Trade button's words: sending, still reading, after an order went with the new worker ("Place another"). */
export function entryGoLabel({ sending = false, reading = false, placed = false } = {}) {
  if (sending) return "Sending...";
  if (reading) return "Checking…";
  return placed ? "Place another" : "Trade";
}

/** A new client key for one tap (<= 36 chars). The worker answers a repeat of a key it took in the last 120 s with
 *  that same order (`repeat: true`), never a second one: a double tap or a retried POST on a money path. */
export function newClientKey(cryptoImpl = globalThis.crypto) {
  if (typeof cryptoImpl?.randomUUID === "function") return cryptoImpl.randomUUID().slice(0, 36);
  // No randomUUID (a page over plain http is not a secure context): time + random, still unique per tap.
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}-${Math.random().toString(36).slice(2, 12)}`.slice(0, 36);
}

/** The key for this tap: the same one when the last tap got NO answer and the request is the same (a retry of that
 *  tap, which the server may already have taken), else a new one. Returns {key, body} to keep until answered. */
export function entryClientKey(unanswered, request, make = newClientKey) {
  const body = JSON.stringify(request);
  if (unanswered && unanswered.body === body && unanswered.key) return unanswered;
  return { key: make(), body };
}

/** The running (old) worker's refusal of a second order on the side ("Already in the Ticker trader ...", "Already
 *  holding ...", or its replace of a waiting one): said as SECOND_ORDER_RESTART_TEXT. The new worker's per-side cap ("... already has 20 orders") is not. */
export function isAlreadyReply(status, body) {
  // Review 2026-12-07: the old worker's replace answers ("Cancelling your pending ...", "Your pending Entry went to
  // Webull practice ...") are the same block: never "tap Trade again", which would finish the replace.
  return status === 409 && typeof body?.error === "string"
    && /^(Already|Cancelling your pending|Your pending Entry)/.test(body.error);
}

// Cancel while the Entry request is on its way (2026-12-07): the server still acts on it, so the box waits for that
// one answer and says what happened instead of closing on a guess.
export const CLOSE_WAIT_TEXT = "Waiting for the answer to the request already sent, so you know what happened. "
  + "Cancel again to close now.";
export const CLOSE_UNKNOWN_TEXT = "No answer to the request already sent: it may have gone through. Check the Ticker trader.";

/** What Cancel does: "wait" for the answer to a request already on its way (first press), else "close". */
export function closeStep(inFlight, closing) {
  return inFlight && !closing ? "wait" : "close";
}

/** After Cancel, the answer to the Entry that was on its way: "done" (taken: show it), "unknown" (no answer: it may
 *  have gone), "close" (refused: nothing happened, close the box). */
export function closedReplyStep(status, body) {
  if (!status) return "unknown";
  return status >= 200 && status < 300 && body?.ok ? "done" : "close";
}

const WEBULL = { cash:" + Webull Cash", margin: " + Webull Margin", both: " + Webull Cash and Margin" };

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
