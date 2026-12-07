import assert from "node:assert/strict";
import test from "node:test";
import {
  chainCellSide, chainEntryResult,
  ENTRY_URL, chainMid, chainPriceNote, entryBlock, entryContractLabel, entryDestination, entryDoneText,
  entryTradeQuestion, entryTradeRequest, labelAt, tradeWindowOpen,
  CLOSE_UNKNOWN_TEXT, CLOSE_WAIT_TEXT, closeStep, closedReplyStep, entryTradeWaiting,
  SECOND_ORDER_RESTART_TEXT, secondOrderRestartText, entryRunningLines, entryOrderSuffix, entryGoLabel, isAlreadyReply,
  newClientKey, entryClientKey, entryNeedsCheck, entryCheckStep, ENTRY_CHECK_FAILED_TEXT,
} from "./chartEntryTrade.js";
import * as chartEntryTrade from "./chartEntryTrade.js";

const boxes = { entry: { x: 10, y: 100, w: 120, h: 14 }, target: { x: 10, y: 40, w: 140, h: 14 } };

test("a tap on the Entry box is the entry, a tap on Target is the target", () => {
  assert.equal(labelAt(boxes, { x: 50, y: 107 }), "entry");
  assert.equal(labelAt(boxes, { x: 140, y: 45 }), "target");
});

test("a tap a finger's width off the box still counts; further away does not", () => {
  assert.equal(labelAt(boxes, { x: 131, y: 115 }), "entry");
  assert.equal(labelAt(boxes, { x: 200, y: 107 }), null);
  assert.equal(labelAt(boxes, { x: 50, y: 80 }), null);
});

test("no boxes or no point is no label", () => {
  assert.equal(labelAt(null, { x: 1, y: 1 }), null);
  assert.equal(labelAt(boxes, null), null);
  assert.equal(labelAt(boxes, { x: NaN, y: 1 }), null);
});

// The chart plan's contract (buildProjectRoi result): NVDA 104 Call expiring Fri Dec 5.
const nvda = {
  side: "CALL", strike: 104, expiry: "2026-12-05", stopStock: 101.37, askEntry: 1.2,
  contract: { symbol: "NVDA  261205C00104000", bid: 1.0, ask: 1.2, mark: 1.1, last: 1.15 },
};
const plan = { side: "CALL" };

test("the Entry box talks to the Ticker trader's entry route", () => {
  assert.equal(ENTRY_URL, "/api/momx-scanner/ticker-trader/entry");
});

test("the box names the contract like a trader says it", () => {
  assert.equal(entryContractLabel("nvda", nvda), "NVDA 104 Call Dec 5");
  assert.equal(entryContractLabel("AAPL", { side: "PUT", strike: 222.5, expiry: "2027-01-15" }), "AAPL 222.5 Put Jan 15");
  assert.equal(entryContractLabel("AAPL", null), "AAPL");
});

test("the trade request is the chart's exact contract at his price and contracts", () => {
  assert.deepEqual(entryTradeRequest("nvda", plan, nvda, { price: "1.05", qty: "3" }), {
    ticker: "NVDA", side: "CALL", contract: "NVDA  261205C00104000", strike: 104, expiry: "2026-12-05",
    price: 1.05, qty: 3, stopStock: 101.37, stopLossPct: null,
  });
  const put = { ...nvda, side: "PUT", stopStock: null, contract: { ...nvda.contract, symbol: "NVDA  261205P00104000" } };
  assert.equal(entryTradeRequest("NVDA", { side: "PUT", both: true }, put, { price: 1, qty: 1 }).side, "PUT");
  assert.equal(entryTradeRequest("NVDA", { side: "PUT" }, put, { price: 1, qty: 1 }).stopStock, null);
  assert.equal(entryTradeRequest("NVDA", plan, { ...nvda, stopStock: undefined }, { price: 1, qty: 1 }).stopStock, null);
});

test("nothing to trade: no ticker, no plan, hidden plan, no contract, price 0, contracts outside 1-20", () => {
  const form = { price: 1.1, qty: 3 };
  assert.equal(entryTradeRequest("", plan, nvda, form), null);
  assert.equal(entryTradeRequest("NVDA", null, nvda, form), null);
  assert.equal(entryTradeRequest("NVDA", { side: "CALL", hidden: true }, nvda, form), null);
  assert.equal(entryTradeRequest("NVDA", plan, { ...nvda, contract: null }, form), null);
  assert.equal(entryTradeRequest("NVDA", plan, null, form), null);
  assert.equal(entryTradeRequest("NVDA", plan, nvda, { price: 0, qty: 3 }), null);
  assert.equal(entryTradeRequest("NVDA", plan, nvda, { price: "", qty: 3 }), null);
  assert.equal(entryTradeRequest("NVDA", plan, nvda, { price: 1.1, qty: 0 }), null);
  assert.equal(entryTradeRequest("NVDA", plan, nvda, { price: 1.1, qty: 21 }), null);
  assert.equal(entryTradeRequest("NVDA", plan, nvda, { price: 1.1, qty: 2.5 }), null);
  assert.ok(entryTradeRequest("NVDA", plan, nvda, { price: 1.1, qty: 20 }));
});

test("the chain price is the bid/ask middle, else the ask the card used", () => {
  assert.equal(chainMid(nvda), 1.1);
  assert.equal(chainMid({ ...nvda, contract: { bid: 1.01, ask: 1.04 } }), 1.03);
  assert.equal(chainMid({ ...nvda, contract: { bid: 0, ask: 1.2 } }), 1.2);
  assert.equal(chainMid({ contract: null, askEntry: 0 }), null);
  assert.equal(chainMid(null), null);
});

// Monday 2026-11-30 (EST, UTC-5).
const et = (hour, minute, day = 30, month = 11) => Date.UTC(2026, month - 1, day, hour + 5, minute);

test("a price that is not live says the quote's own time, never the tap time", () => {
  // quoteAt from the entry route: ISO text, epoch seconds or epoch ms.
  assert.equal(chainPriceNote("2026-11-30T10:41:00-05:00"), "Chain price as of 10:41");
  assert.equal(chainPriceNote(et(14, 5) / 1000), "Chain price as of 2:05");
  assert.equal(chainPriceNote(et(14, 5)), "Chain price as of 2:05");
  // No real time: no time is claimed.
  assert.equal(chainPriceNote(null), "Chain price (not live)");
  assert.equal(chainPriceNote(undefined), "Chain price (not live)");
  assert.equal(chainPriceNote("garbage"), "Chain price (not live)");
  assert.equal(chainPriceNote(0), "Chain price (not live)");
});

test("trades are taken on a weekday from 9:30 up to 3:50 PM ET", () => {
  assert.equal(tradeWindowOpen(et(9, 29)), false);
  assert.equal(tradeWindowOpen(et(9, 30)), true);
  assert.equal(tradeWindowOpen(et(15, 49)), true);
  assert.equal(tradeWindowOpen(et(15, 50)), false);
  assert.equal(tradeWindowOpen(et(12, 0, 5, 12)), false, "Saturday");
});

test("where the trade goes, by the Bot page switch", () => {
  assert.equal(entryDestination("off"), "Ticker trader only");
  assert.equal(entryDestination("margin"), "Ticker trader + Webull Margin");
  assert.equal(entryDestination("cash"), "Ticker trader + Webull Cash");
  assert.equal(entryDestination("both"), "Ticker trader + Webull Cash and Margin");
  // The read failed (no mode known): no account is claimed.
  assert.equal(entryDestination(undefined), "Ticker trader + Webull (per the Bot page switch)");
  assert.equal(entryDestination(null), "Ticker trader + Webull (per the Bot page switch)");
});

test("Trade is blocked outside the window; the old worker's running order waits for the restart", () => {
  const open = et(10, 0);
  assert.equal(entryBlock({ windowOpen: true, busy: false }, open, "AAPL", "CALL"), "");
  assert.equal(entryBlock({ windowOpen: false, busy: false }, open, "AAPL", "CALL"), "Trades are taken 9:30 to 3:50 PM ET.");
  assert.equal(entryBlock({ windowOpen: true, busy: false }, et(16, 0), "AAPL", "CALL"), "Trades are taken 9:30 to 3:50 PM ET.");
  // 2026-12-07 independent entries: the running (old) worker would refuse or REPLACE a second order on the side, so
  // any running order there (busy, or pending) keeps Trade off with the restart line, never the old refusal.
  const restart = "AAPL Call already has an order running. A second order next to it starts after the next PC restart.";
  assert.equal(entryBlock({ windowOpen: true, busy: true, busyText: "Already in the Ticker trader, stop it first" }, open, "AAPL", "CALL"),
    restart);
  assert.equal(entryBlock({ windowOpen: true, busy: true, pending: null,
    busyText: "Already holding AAPL Call in the Ticker trader: stop it first." }, open, "aapl", "call"), restart);
  // The read failed: only the clock decides; the server checks again on Trade.
  assert.equal(entryBlock(null, open, "AAPL", "CALL"), "");
  assert.equal(entryBlock(null, et(9, 0), "AAPL", "CALL"), "Trades are taken 9:30 to 3:50 PM ET.");
});

// 2026-12-07 ("Same as Webull"): every Entry is its own order. The new worker's read says `independent`; then only
// the window, bad input or a send in flight stop Trade, never what already runs on the ticker and side.
test("the new worker never blocks Trade for orders already running; the old worker's pending buy does", () => {
  const open = et(10, 0);
  const entries = [{ id: "AAPL-CALL", status: "waiting", strike: 230, expiry: "2026-12-05", limit: 1.96, qty: 1 }];
  assert.equal(entryBlock({ windowOpen: true, independent: true, busy: false, pending: null, entries }, open, "AAPL", "CALL"), "");
  // Even a stray busy / pending from the new worker does not block (it always sends false / null).
  assert.equal(entryBlock({ windowOpen: true, independent: true, busy: true, busyText: "x", pending: { limit: 1 } }, open, "AAPL", "CALL"), "");
  assert.equal(entryBlock({ windowOpen: false, independent: true, entries }, open, "AAPL", "CALL"), "Trades are taken 9:30 to 3:50 PM ET.");
  assert.equal(entryBlock({ windowOpen: true, independent: true, entries }, et(15, 55), "AAPL", "CALL"), "Trades are taken 9:30 to 3:50 PM ET.");
  // Old worker (no `independent`): a pending buy on the side would be REPLACED there, so it waits for the restart.
  const pending = { windowOpen: true, busy: false, busyText: "", pending: { limit: 1.96, qty: 1, contract: "META  261207C00667500" } };
  assert.equal(entryBlock(pending, open, "META", "PUT"),
    "META Put already has an order running. A second order next to it starts after the next PC restart.");
  assert.equal(entryBlock({ windowOpen: true, busy: false, pending: null }, open, "META", "PUT"), "", "nothing running: goes through");
  assert.equal(SECOND_ORDER_RESTART_TEXT, "already has an order running. A second order next to it starts after the next PC restart.");
  assert.equal(secondOrderRestartText("nvda", "CALL"), `NVDA Call ${SECOND_ORDER_RESTART_TEXT}`);
  assert.equal(secondOrderRestartText("", "PUT"), `This ticker and side ${SECOND_ORDER_RESTART_TEXT}`);
});

test("the box lists what already runs on the ticker and side, one line each, and says the new one is added", () => {
  const info = { ok: true, independent: true, entries: [
    { id: "NVDA-CALL", status: "waiting", contract: "NVDA  261219C00190000", strike: 190, expiry: "2026-12-19", limit: 3.1, qty: 2, held: null, entry: null },
    { id: "NVDA-CALL-2", status: "open", contract: "NVDA  261219C00185000", strike: 185, expiry: "2026-12-19", limit: 2.9, qty: 1, held: 1, entry: 2.85 },
    { id: "NVDA-CALL-3", status: "stopping", strike: 187.5, expiry: "2026-12-19", limit: 2, qty: 3, held: 2, entry: 2.05 },
  ] };
  assert.deepEqual(entryRunningLines(info, "NVDA", "CALL"), {
    header: "Already running on NVDA Call: 3 orders. This one is added; nothing is cancelled.",
    lines: ["Waiting · 190C Dec 19 · 2 @ $3.10", "Holding · 185C Dec 19 · 1 @ $2.85", "Stopping · 187.5C Dec 19 · 2 @ $2.05"],
  });
  const one = entryRunningLines({ ...info, entries: [info.entries[0]] }, "NVDA", "CALL");
  assert.equal(one.header, "Already running on NVDA Call: 1 order. This one is added; nothing is cancelled.");
  assert.deepEqual(entryRunningLines({ ok: true, independent: true, entries: [
    { status: "waiting", strike: 600, expiry: "2026-12-12", limit: 1.5, qty: 4 }] }, "SPY", "PUT").lines, ["Waiting · 600P Dec 12 · 4 @ $1.50"]);
  // A Ticker-page buy still picking its contract: what is known, nothing made up.
  assert.deepEqual(entryRunningLines({ ok: true, independent: true, entries: [{ status: "waiting", strike: null, expiry: null, limit: null, qty: null }] },
    "SPY", "PUT").lines, ["Waiting"]);
  // Nothing running, the old worker's read, or no read: no list.
  assert.equal(entryRunningLines({ ...info, entries: [] }, "NVDA", "CALL"), null);
  assert.equal(entryRunningLines({ ok: true, busy: true, entries: info.entries }, "NVDA", "CALL"), null);
  assert.equal(entryRunningLines(null, "NVDA", "CALL"), null);
});

test("after a send: the order number from the run id, and Place another", () => {
  assert.equal(entryOrderSuffix("NVDA-CALL-2", "NVDA", "CALL"), " (order #2)");
  assert.equal(entryOrderSuffix("NVDA-CALL-13", "nvda", "call"), " (order #13)");
  assert.equal(entryOrderSuffix("NVDA-CALL", "NVDA", "CALL"), "", "slot 1 says nothing");
  // The ticker carries a dash (BRK-B): the number comes after the whole group, never a guess.
  assert.equal(entryOrderSuffix("BRK-B-PUT-2", "BRK-B", "PUT"), " (order #2)");
  assert.equal(entryOrderSuffix("BRK-B-PUT", "BRK-B", "PUT"), "");
  assert.equal(entryOrderSuffix("NVDA-PUT-2", "NVDA", "CALL"), "", "another side: nothing claimed");
  assert.equal(entryOrderSuffix("NVDA-CALL-x", "NVDA", "CALL"), "");
  assert.equal(entryOrderSuffix(undefined, "NVDA", "CALL"), "");
  assert.equal(entryGoLabel({ sending: true }), "Sending...");
  assert.equal(entryGoLabel({ reading: true }), "Checking…");
  assert.equal(entryGoLabel({ placed: true }), "Place another");
  assert.equal(entryGoLabel({}), "Trade");
});

test("every tap sends its own client key; a retry of an unanswered tap reuses it", () => {
  const a = newClientKey();
  const b = newClientKey();
  assert.equal(typeof a, "string");
  assert.ok(a.length > 8 && a.length <= 36, a);
  assert.notEqual(a, b);
  // No crypto.randomUUID (a page over plain http): still a key.
  assert.ok(newClientKey({}).length > 8);
  const sent = { ticker: "NVDA", side: "CALL", contract: "NVDA  261219C00190000", price: 3.1, qty: 2 };
  // Fresh tap: a new key. The same request again after NO answer (status 0): the same key, so the server takes it once.
  const first = entryClientKey(null, sent, () => "k1");
  assert.deepEqual(first, { key: "k1", body: JSON.stringify(sent) });
  assert.equal(entryClientKey(first, { ...sent }, () => "k2").key, "k1");
  // Any change (another price, count or contract) is a new order with a new key.
  assert.equal(entryClientKey(first, { ...sent, price: 3.2 }, () => "k3").key, "k3");
});

test("a 409 'Already ...' refusal is told apart from every other refusal", () => {
  assert.equal(isAlreadyReply(409, { ok: false, error: "Already in the Ticker trader, stop it first." }), true);
  assert.equal(isAlreadyReply(409, { ok: false, error: "Already holding AAPL Call in the Ticker trader: stop it first." }), true);
  assert.equal(isAlreadyReply(409, { ok: false, error: "AAPL Call already has 20 orders running. Stop one first." }), false);
  assert.equal(isAlreadyReply(200, { ok: true, error: "Already in the Ticker trader, stop it first." }), false);
  assert.equal(isAlreadyReply(409, null), false);
  assert.equal(isAlreadyReply(0, null), false);
  // Review 2026-12-07: the old worker's replace answers are the restart block too, never "tap Trade again".
  assert.equal(isAlreadyReply(409, { ok: false, error: "Cancelling your pending $1.96 buy at Webull first... Tap Trade again in a few seconds." }), true);
  assert.equal(isAlreadyReply(409, { ok: false, error: "Your pending Entry went to Webull practice, which is not running: stop it first." }), true);
});

test("review 2026-12-07: a Trade goes to a worker not known to take many orders only after a fresh read says it may", () => {
  const open = Date.UTC(2026, 11, 7, 15, 0);           // 10:00 ET
  const ok = { ok: true, windowOpen: true, busy: false, pending: null };
  // The new worker said so: no re-read.
  assert.equal(entryNeedsCheck({ ...ok, independent: true }), false);
  // Read failed, still reading, or the old worker: re-read first.
  assert.equal(entryNeedsCheck({ ok: false }), true);
  assert.equal(entryNeedsCheck(null), true);
  assert.equal(entryNeedsCheck(ok), true);
  // The fresh read decides.
  assert.deepEqual(entryCheckStep({ ...ok, independent: true }, open, "NVDA", "CALL"), { go: true, text: "" });
  assert.deepEqual(entryCheckStep(ok, open, "NVDA", "CALL"), { go: true, text: "" });
  assert.deepEqual(entryCheckStep({ ...ok, busy: true }, open, "NVDA", "CALL"),
    { go: false, text: secondOrderRestartText("NVDA", "CALL") });
  assert.deepEqual(entryCheckStep({ ...ok, pending: { limit: 1.96 } }, open, "NVDA", "CALL"),
    { go: false, text: secondOrderRestartText("NVDA", "CALL") });
  assert.deepEqual(entryCheckStep({ ok: false }, open, "NVDA", "CALL"), { go: false, text: ENTRY_CHECK_FAILED_TEXT });
  assert.deepEqual(entryCheckStep(null, open, "NVDA", "CALL"), { go: false, text: ENTRY_CHECK_FAILED_TEXT });
  assert.match(ENTRY_CHECK_FAILED_TEXT, /nothing was sent/);
});

test("the replace bridge is gone: nothing in the box can cancel or replace a running order", () => {
  for (const name of ["REPLACE_POLL_MS", "REPLACE_RETRY_MS", "REPLACE_LIMIT_MS", "REPLACE_TIMEOUT_TEXT", "entryPending",
    "entryPendingText", "pendingLineText", "cancellingText", "cancellingWaitText", "isCancellingReply", "replaceStep",
    "replaceFilledText", "runStopping", "readRunsDoc", "addRestartText", "isOldBusyReply", "stopTakenAfterCloseText"]) {
    assert.equal(Object.prototype.hasOwnProperty.call(chartEntryTrade, name), false, name);
  }
});

test("the sent line names the contract, contracts, price and where it went", () => {
  const label = "NVDA 104 Call Dec 5";
  assert.equal(entryDoneText(label, 1, 1.05, { mode: "margin", accounts: ["margin"], error: "" }),
    "NVDA 104 Call Dec 5: limit buy 1 at $1.05 sent. Ticker trader + Webull Margin.");
  assert.equal(entryDoneText(label, 3, 1.1, { mode: "off", accounts: [], error: "" }), "NVDA 104 Call Dec 5: limit buy 3 at $1.10 sent. Ticker trader.");
  assert.equal(entryDoneText(label, 2, 1.1, { mode: "both", accounts: ["cash", "margin"] }),
    "NVDA 104 Call Dec 5: limit buy 2 at $1.10 sent. Ticker trader + Webull Cash and Margin.");
});

test("when Webull did not take it, the sent line names only the Ticker trader", () => {
  const label = "NVDA 104 Call Dec 5";
  const only = "NVDA 104 Call Dec 5: limit buy 1 at $1.05 sent. Ticker trader.";
  assert.equal(entryDoneText(label, 1, 1.05, { mode: "margin", accounts: ["margin"], error: "Webull did not answer." }), only);
  assert.equal(entryDoneText(label, 1, 1.05, { mode: "margin", accounts: [], error: "" }), only);
  assert.equal(entryDoneText(label, 1, 1.05, null), only);
  assert.equal(entryDoneText(label, 1, 1.05, { error: "" }), only, "no mode in the reply: claim no account");
});

test("the question names the ticker and side", () => {
  assert.equal(entryTradeQuestion({ ticker: "AAPL", side: "PUT" }), "Trade AAPL Put in the Ticker trader?");
  assert.equal(entryTradeQuestion(null), "");
});

// 2026-12-04 "from any strike like Webull option chain": a tap on a chain row's call or put side opens the
// Entry box for that contract.
const CALL_ROW = { symbol: "SPY   261205C00795000", side: "CALL", strike: 795, expiry: "2026-12-05T00:00:00", bid: 3.4, ask: 3.5, mark: 3.45, delta: 0.18 };
test("a chain contract becomes the Entry box's contract, priced at its bid/ask middle, 1 contract", () => {
  const result = chainEntryResult(CALL_ROW, "call");
  assert.deepEqual(result, { side: "CALL", strike: 795, expiry: "2026-12-05", contracts: 1, askEntry: 3.45,
    contract: { symbol: "SPY   261205C00795000", bid: 3.4, ask: 3.5 } });
  assert.equal(chainMid(result), 3.45);
  assert.equal(entryContractLabel("spy", result), "SPY 795 Call Dec 5");
  const request = entryTradeRequest("SPY", { side: result.side }, result, { price: "3.45", qty: "1" });
  assert.deepEqual(request, { ticker: "SPY", side: "CALL", contract: "SPY   261205C00795000", strike: 795,
    expiry: "2026-12-05", price: 3.45, qty: 1, stopStock: null, stopLossPct: null }, "no chart plan: no stock stop");
});
test("a put row is a put; the side comes from the half of the row he tapped", () => {
  const put = { ...CALL_ROW, symbol: "SPY   261205P00730000", side: "PUT", strike: 730, bid: 0, ask: 0.6, mark: 0.55 };
  const result = chainEntryResult(put, "put");
  assert.equal(result.side, "PUT");
  assert.equal(chainMid(result), 0.55, "no bid: the chain Mark");
  assert.equal(entryContractLabel("SPY", result), "SPY 730 Put Dec 5");
});
test("a strike with no contract (no symbol) or no row opens nothing", () => {
  assert.equal(chainEntryResult(null, "call"), null);
  assert.equal(chainEntryResult({ ...CALL_ROW, symbol: "" }, "call"), null);
  assert.equal(chainEntryResult({ ...CALL_ROW, strike: 0 }, "call"), null);
});
test("which half of the row a tapped cell is on: call cells, put cells, the strike is neither", () => {
  assert.equal(chainCellSide("call-value option-mark"), "CALL");
  assert.equal(chainCellSide("call-value option-roi option-gamma-roi call-gamma-roi is-entry"), "CALL");
  assert.equal(chainCellSide("put-value is-delta is-itm"), "PUT");
  assert.equal(chainCellSide("tos-strike"), null);
  assert.equal(chainCellSide(""), null);
  assert.equal(chainCellSide(undefined), null);
});

// 2026-12-06 OI stop: the Trade request carries the stop's loss so the robot's option stop sells at the same
// loss as the chart stop (otherwise its fixed -50% sale fires first, before the stock reaches 719.5).
test("the trade request carries the stop's loss for the option stop", () => {
  assert.equal(entryTradeRequest("nvda", plan, { ...nvda, stopPct: -60 }, { price: "1.05", qty: "3" }).stopLossPct, 60);
  assert.equal(entryTradeRequest("nvda", plan, { ...nvda, stopPct: -50 }, { price: "1.05", qty: "3" }).stopLossPct, 50);
  assert.equal(entryTradeRequest("nvda", plan, { ...nvda, stopPct: null }, { price: "1.05", qty: "3" }).stopLossPct, null);
  assert.equal(entryTradeRequest("nvda", plan, { ...nvda, stopPct: -60, stopStock: null }, { price: "1.05", qty: "3" }).stopLossPct, null);
});

// 2026-12-06 2nd review: the chart works the OI stop's loss out against ITS entry; the robot pays the Entry box's
// price. The request works the loss out again against that price from the option's value at the stop, so the option
// stop (price x (1 - loss)) is never above that value; never under 50, never over 75.
test("the OI stop's loss is worked out against the price the robot pays", () => {
  const oi = { ...nvda, stopPct: -60, stopValue: 0.8, stopWall: { price: 101.87 } };
  const lossAt = (price) => entryTradeRequest("nvda", plan, oi, { price, qty: "1" }).stopLossPct;
  assert.equal(lossAt("2.00"), 60);
  assert.equal(lossAt("2.20"), 64);      // 1 - 0.80 / 2.20 = 63.6%, rounded up
  assert.equal(lossAt("1.50"), 50);      // never tighter than 50
  assert.equal(lossAt("4.00"), 75);      // never over 75
  assert.equal(entryTradeRequest("nvda", plan, { ...nvda, stopPct: -50 }, { price: "2.20", qty: "1" }).stopLossPct, 50);
});

// 2026-12-06 drag the Stop: his own stop carries the option's value there, like the OI stop. The request works the
// loss out from it against the price sent, always 50 to 75 (the backends refuse anything else): a stop tighter than
// -50% sends 50 (the stock stop sells first; the option stop is only a backstop).
test("a dragged stop's loss is worked out from its option value and clamped to 50-75", () => {
  const mine = (stopPct, stopValue) => ({ ...nvda, stopPct, stopValue, stopWall: null, stopManual: true });
  const lossAt = (result, price) => entryTradeRequest("nvda", plan, result, { price, qty: "1" }).stopLossPct;
  assert.equal(lossAt(mine(-30, 1.4), "2.00"), 50, "tight stop: 30% sends the 50 backstop");
  assert.equal(lossAt(mine(-62, 0.76), "2.00"), 62);
  assert.equal(lossAt(mine(-62, 0.76), "2.10"), 64);
  assert.equal(lossAt(mine(-75, 0.5), "2.40"), 75, "never over 75");
  assert.equal(lossAt(mine(-12, null), "2.00"), 50, "no value: the stop's own loss, clamped");
  assert.equal(lossAt(mine(-90, null), "2.00"), 75);
  for (const pct of [-1, -20, -49, -50, -51, -74, -75, -80, -99]) {
    const sent = lossAt({ ...nvda, stopPct: pct, stopManual: true }, "2.00");
    assert.ok(sent >= 50 && sent <= 75, `${pct} sent ${sent}`);
  }
});

// 2026-12-07 independent entries: the box sends only Entries now (never a Stop), so only the Entry's answer is read.
test("Cancel while an Entry is on its way waits for that answer and says what happened", () => {
  assert.equal(closeStep(true, false), "wait", "first Cancel with a request on its way waits");
  assert.equal(closeStep(true, true), "close", "second Cancel closes at once");
  assert.equal(closeStep(false, false), "close", "nothing on its way: close");
  assert.match(CLOSE_WAIT_TEXT, /Cancel again to close now.$/);
  // The Entry was taken: it is shown as sent (never a silent order).
  assert.equal(closedReplyStep(200, { ok: true }), "done");
  assert.equal(closedReplyStep(409, { ok: false, error: "Already in the Ticker trader, stop it first." }), "close");
  assert.equal(closedReplyStep(400, { ok: false }), "close");
  assert.equal(closedReplyStep(0, null), "unknown");
  assert.match(CLOSE_UNKNOWN_TEXT, /may have gone through/);
});

// 2026-12-07 ABNB ("See the error it's not fixed it yet"): Trade tapped while the box still read the Ticker trader
// went out the old way and the running worker refused it "Already in the Ticker trader, stop it first."
test("Trade waits for the box's read before it can go", () => {
  assert.equal(entryTradeWaiting(null), true);
  assert.equal(entryTradeWaiting({ ok: false }), false);
  assert.equal(entryTradeWaiting({ ok: true, busy: true }), false);
});

// 2026-12-07 drag a target: an Entry tapped while his dragged target is set sends it (targetStock), so the new trade
// sells everything there too. Only his dragged target: the auto / typed targets are not sent (the request is as before).
test("the Entry sends his dragged target, and only that", async () => {
  const { entryTargetText } = await import("./chartEntryTrade.js");
  const mine = { ...nvda, target: 106.25, targetMine: true };
  assert.equal(entryTradeRequest("NVDA", plan, mine, { price: 1.05, qty: 1 }).targetStock, 106.25);
  const auto = entryTradeRequest("NVDA", plan, { ...nvda, target: 106.25, targetMine: false }, { price: 1.05, qty: 1 });
  assert.equal(Object.prototype.hasOwnProperty.call(auto, "targetStock"), false, "no targetStock key without his target");
  assert.equal(Object.prototype.hasOwnProperty.call(entryTradeRequest("NVDA", plan, { ...nvda, targetMine: true, target: 0 }, { price: 1, qty: 1 }), "targetStock"), false);
  // The Entry box line; the running worker learns targets at the next PC restart (its GET entry has no targetSell).
  assert.equal(entryTargetText(mine, { ok: true, targetSell: true }), "Sells all at your target 106.25.");
  assert.equal(entryTargetText(mine, { ok: true }), "Sells all at your target 106.25 (starts after the next PC restart).");
  assert.equal(entryTargetText(mine, null), "Sells all at your target 106.25.", "still reading: no restart claim");
  assert.equal(entryTargetText(mine, { ok: false }), "Sells all at your target 106.25.", "a failed read: no restart claim");
  assert.equal(entryTargetText({ ...nvda, target: 106.25 }, { ok: true }), "");
  assert.equal(entryTargetText(null, { ok: true }), "");
});


test("review 2026-12-07: the running-orders list shows one order per line, in the info colour", async () => {
  const { readFileSync } = await import("node:fs");
  const box = readFileSync(new URL("./EntryTradeBox.jsx", import.meta.url), "utf8");
  const css = readFileSync(new URL("./chartTimeMachine.css", import.meta.url), "utf8");
  assert.match(box, /<div className="chart-entry-running" data-testid="chart-entry-running">/);
  // Each line is its own block (inline <small>s ran together: "...$3.10Holding · ..."); the header is info blue.
  assert.match(css, /\.chart-entry-trade \.chart-entry-running \{[^}]*display: grid;/);
  assert.match(css, /\.chart-entry-trade \.chart-entry-running small \{[^}]*display: block;/);
  assert.match(css, /\.chart-entry-trade \.chart-entry-running p \{[^}]*color: #9fd8ff;/);
});
