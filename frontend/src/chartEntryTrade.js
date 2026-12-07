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

/** Why Trade is greyed out ("" = it is not). `info` is the entry route's read, null when that read failed
 *  (then only the clock decides; the server checks again on Trade). */
export function entryBlock(info, nowMs) {
  if (info?.busy) return String(info.busyText || "Already in the Ticker trader, stop it first");
  if ((info && info.windowOpen === false) || !tradeWindowOpen(nowMs)) return WINDOW_TEXT;
  return "";
}

/** "Replaces your pending entry at $1.96 (1).": the info line when this ticker and side only WAIT for a buy (the
 *  entry route's `pending`, 2026-12-07 "I want to trade even it's pending"). Trade replaces that buy. "" when it
 *  holds a trade (busy) or nothing is pending. */
export function entryPendingText(info) {
  if (!info || info.busy || !info.pending || typeof info.pending !== "object") return "";
  return pendingLineText(info.pending);
}

/** The info line for a pending buy {limit, qty}: "Replaces your pending entry at $1.96 (1)." */
export function pendingLineText(pending) {
  if (!pending || typeof pending !== "object") return "";
  const limit = positive(pending.limit);
  if (!limit) return "Replaces your pending Ticker trader buy.";
  const qty = Number(pending.qty);
  return `Replaces your pending entry at $${limit.toFixed(2)}${Number.isInteger(qty) && qty > 0 ? ` (${qty})` : ""}.`;
}

// ---- Replacing a pending Entry with BOTH workers (2026-12-07 bridge) ---------------------------------------------
// The worker running until the next PC restart is the OLD code: its GET entry says busy for a run that only waits
// for its buy, and its POST entry refuses. The box then reads the Ticker trader list, and on Trade stops that run
// (the Stop button's own request), waits until the run settles and only then sends the Entry. The NEW worker
// answers a pending run itself: 409 "Cancelling your pending ..." while Webull cancels the old buy, so the box sends
// the same Entry again every 2 s until it is taken.
export const REPLACE_POLL_MS = 1500;
export const REPLACE_RETRY_MS = 2000;
export const REPLACE_LIMIT_MS = 45000;
export const REPLACE_TIMEOUT_TEXT = "Webull has not confirmed the cancel yet. Try Trade again in a moment.";

/** "AAPL-CALL": the Ticker trader run of this ticker and side. */
export function entryRunId(ticker, side) {
  return `${String(ticker || "").trim().toUpperCase()}-${sideOf(side)}`;
}

/** That run in the Ticker trader list (GET /api/momx-scanner/ticker-trader), or null. */
export function entryRunOf(doc, ticker, side) {
  const id = entryRunId(ticker, side);
  const runs = Array.isArray(doc?.runs) ? doc.runs : [];
  return runs.find((run) => run && run.id === id) || null;
}

/** The pending buy the Trade replaces, or null (nothing pending, holding a trade, or the read failed).
 *  New worker: the entry read's `pending` (not busy). Old worker: the read says busy, and the list (`doc`) shows the
 *  run only WAITING for its buy (nothing held). A run already stopping counts too: its cancel is on the way, Trade
 *  waits for it instead of sending a second Stop. {limit, qty, contract, legacy, runId}. */
export function entryPending(info, doc, ticker, side) {
  if (!info || info.ok !== true) return null;
  if (!info.busy) {
    const p = info.pending;
    if (!p || typeof p !== "object") return null;
    return { limit: positive(p.limit) || null, qty: p.qty ?? null, contract: p.contract || null, legacy: false,
      runId: entryRunId(ticker, side) };
  }
  // The NEW worker's read always carries `pending` (null when it holds, or Webull already bought for a run still
  // "waiting" for its next follow tick): its busy is a real hold. Only the OLD worker's read (no `pending` key) may
  // be a pending buy; a Stop on a filled run would sell it.
  if (Object.prototype.hasOwnProperty.call(info, "pending")) return null;
  const run = entryRunOf(doc, ticker, side);
  if (!run || run.status !== "waiting" || run.open) return null;
  const chart = run.chart && typeof run.chart === "object" ? run.chart : {};
  return { limit: positive(chart.limit) || null, qty: chart.qty ?? null, contract: chart.contract || null, legacy: true,
    runId: run.id };
}

/** True while the box still reads the entry route (null): Trade waits for it (2026-12-07 ABNB: a Trade tapped in
 *  those 2-4 s went out before the box knew the run only waited, and the running worker refused it). */
export function entryTradeWaiting(info) {
  return info == null;
}

/** The running worker's (old code) refusal for a run of this ticker and side: "Already in the Ticker trader, stop it
 *  first." It says the same for a buy that only waits, so the box reads the list once and replaces a waiting buy. The
 *  new worker's "Already holding ..." is a real hold and is never this. */
export function isOldBusyReply(status, body) {
  return status === 409 && typeof body?.error === "string" && body.error.startsWith("Already in the Ticker trader");
}

/** 2026-12-07 ("Don't cancel it. Keep adding"): the box never cancels a waiting entry. The running worker cannot add
 *  contracts to it, so Trade stays off with this line until the next PC restart loads the worker that can. */
export function addRestartText(limit) {
  const price = positive(limit);
  return `Your ${price ? `$${price.toFixed(2)} ` : ""}entry is still waiting and is kept. Adding contracts to it starts after the next PC restart.`;
}

/** "Cancelling your pending $0.15 buy…": shown while the old buy is cancelled. */
export function cancellingText(limit) {
  const price = positive(limit);
  return `Cancelling your pending ${price ? `$${price.toFixed(2)} ` : ""}buy…`;
}

/** The old buy filled before it could be cancelled: nothing new goes. `stopSent`: this Trade sent the run's Stop,
 *  which on the old worker also stops every Webull leg of the run, so what Webull bought is being sold; said
 *  plainly. Without a Stop sent he simply holds it. */
export function replaceFilledText(limit, stopSent = false) {
  const was = positive(limit) ? `$${positive(limit).toFixed(2)} ` : "";
  return stopSent
    ? `Your ${was}buy filled before it could be cancelled: the Stop sent for it sells it. Nothing new sent. Check the Ticker trader.`
    : `Your ${was}buy filled before it could be cancelled: you hold it now. Nothing new sent.`;
}

/** True when the NEW worker's POST entry answered "Cancelling your pending ...": send the same Entry again soon. */
export function isCancellingReply(status, body) {
  return status === 409 && typeof body?.error === "string" && body.error.startsWith("Cancelling your pending");
}

/** The new worker's cancelling words while the box retries on its own (no "Tap Trade again" for him to do). */
export function cancellingWaitText(error) {
  const text = String(error || "").replace(/\s*Tap Trade again in a few seconds\.?/i, "").trim();
  return `${text} Sending yours as soon as Webull confirms…`.trim();
}

/** What to do next while the old worker cancels the pending run (polled every 1.5 s):
 *  "filled" (the run bought: send nothing), "wait" (still waiting or stopping), "timeout" (waited `limitMs`),
 *  "send" (stopped, idle or gone: the Entry can go). */
export function replaceStep(doc, runId, elapsedMs, limitMs = REPLACE_LIMIT_MS) {
  const late = Number(elapsedMs) >= limitMs;
  // No list (the read failed): never send on a guess.
  if (!Array.isArray(doc?.runs)) return late ? "timeout" : "wait";
  const run = doc.runs.find((item) => item && item.id === runId) || null;
  if (!run) return "send";
  if (run.open || run.status === "open") return "filled";
  if (run.status === "waiting" || run.stopping) return late ? "timeout" : "wait";
  return "send";
}

/** True when the list shows this run's Stop already on its way (sent by an earlier Trade or the Ticker trader
 *  page). A buy that fills then is being SOLD by that Stop, so "you hold it now" would be wrong. */
export function runStopping(doc, runId) {
  const runs = Array.isArray(doc?.runs) ? doc.runs : [];
  const run = runs.find((item) => item && item.id === runId) || null;
  return Boolean(run?.stopping);
}

/** A read of the Ticker trader list during a replace counts as failed after this long (a hung read never stalls
 *  the 45 s limit). */
export const RUNS_READ_TIMEOUT_MS = 10000;

/** The Ticker trader list read used while replacing: the box's own abort OR its own time limit ends it. null when
 *  it failed, timed out or was not a list. */
export async function readRunsDoc(url, signal, { fetchImpl = fetch, timeoutMs = RUNS_READ_TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  const stop = () => controller.abort();
  if (signal?.aborted) return null;
  signal?.addEventListener?.("abort", stop, { once: true });
  const timer = setTimeout(stop, timeoutMs);
  // The race makes a fetch that ignores its signal still count as failed on time.
  const expired = new Promise((resolve) => controller.signal.addEventListener("abort", () => resolve(null), { once: true }));
  try {
    return await Promise.race([expired, (async () => {
      const res = await fetchImpl(url, { credentials: "include", cache: "no-store", signal: controller.signal });
      if (!res.ok) return null;
      const doc = await res.json();
      return doc && Array.isArray(doc.runs) ? doc : null;
    })().catch(() => null)]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.("abort", stop);
  }
}

// Cancel while a request that can place or cancel an order is on its way (2026-12-07): the server still acts on
// it, so the box waits for that one answer and says what happened instead of closing on a guess.
export const CLOSE_WAIT_TEXT = "Waiting for the answer to the request already sent, so you know what happened. "
  + "Cancel again to close now.";
export const CLOSE_UNKNOWN_TEXT = "No answer to the request already sent: it may have gone through. Check the Ticker trader.";

/** Your pending buy's Stop was taken before Cancel: it is being cancelled and nothing new was sent. */
export function stopTakenAfterCloseText(limit) {
  const was = positive(limit) ? `$${positive(limit).toFixed(2)} ` : "";
  return `Your pending ${was}buy is being cancelled (its Stop went before Cancel). Nothing new sent.`;
}

/** What Cancel does: "wait" for the answer to a request already on its way (first press), else "close". */
export function closeStep(inFlight, closing) {
  return inFlight && !closing ? "wait" : "close";
}

/** After Cancel, the answer to the request that was on its way ("entry" or "stop"):
 *  "done" (the Entry was taken: show it), "stopped" (the Stop was taken: the old buy is being cancelled),
 *  "unknown" (no answer: it may have gone), "close" (refused: nothing happened, close the box). */
export function closedReplyStep(kind, status, body) {
  if (!status) return "unknown";
  const ok = status >= 200 && status < 300;
  if (kind === "entry") return ok && body?.ok ? "done" : "close";
  return ok && body?.ok !== false ? "stopped" : "close";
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
