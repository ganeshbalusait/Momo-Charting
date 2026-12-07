import assert from "node:assert/strict";
import test from "node:test";
import {
  chainCellSide, chainEntryResult,
  ENTRY_URL, chainMid, chainPriceNote, entryBlock, entryContractLabel, entryDestination, entryDoneText,
  entryPendingText, entryTradeQuestion, entryTradeRequest, labelAt, tradeWindowOpen,
  REPLACE_LIMIT_MS, REPLACE_TIMEOUT_TEXT, cancellingText, cancellingWaitText, entryPending, entryRunId, entryRunOf,
  isCancellingReply, pendingLineText, replaceFilledText, replaceStep,
  CLOSE_UNKNOWN_TEXT, CLOSE_WAIT_TEXT, RUNS_READ_TIMEOUT_MS, closeStep, closedReplyStep, readRunsDoc, runStopping,
  stopTakenAfterCloseText, isOldBusyReply, entryTradeWaiting, addRestartText,
} from "./chartEntryTrade.js";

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

test("Trade is blocked outside the window or while that ticker and side is already running", () => {
  const open = et(10, 0);
  assert.equal(entryBlock({ windowOpen: true, busy: false }, open), "");
  assert.equal(entryBlock({ windowOpen: false, busy: false }, open), "Trades are taken 9:30 to 3:50 PM ET.");
  assert.equal(entryBlock({ windowOpen: true, busy: false }, et(16, 0)), "Trades are taken 9:30 to 3:50 PM ET.");
  assert.equal(entryBlock({ windowOpen: true, busy: true, busyText: "Already in the Ticker trader, stop it first" }, open),
    "Already in the Ticker trader, stop it first");
  // The read failed: only the clock decides; the server checks again on Trade.
  assert.equal(entryBlock(null, open), "");
  assert.equal(entryBlock(null, et(9, 0)), "Trades are taken 9:30 to 3:50 PM ET.");
});

test("a pending buy on that ticker and side is an info line and Trade stays enabled (2026-12-07)", () => {
  const open = et(10, 0);
  const pending = { windowOpen: true, busy: false, busyText: "",
    pending: { limit: 1.96, qty: 1, contract: "META  261207C00667500" } };
  assert.equal(entryBlock(pending, open), "");
  assert.equal(entryPendingText(pending), "Replaces your pending entry at $1.96 (1).");
  assert.equal(entryPendingText({ ...pending, pending: { limit: 2, qty: 3 } }), "Replaces your pending entry at $2.00 (3).");
  assert.equal(entryPendingText({ ...pending, pending: { limit: 1.5, qty: null } }), "Replaces your pending entry at $1.50.");
  // A Ticker-page buy waiting for its pick has no limit of its own.
  assert.equal(entryPendingText({ ...pending, pending: { limit: null, qty: null, contract: null } }),
    "Replaces your pending Ticker trader buy.");
  // Holding a trade: still blocked, and no pending line.
  const holding = { windowOpen: true, busy: true, pending: null,
    busyText: "Already holding META Call in the Ticker trader: stop it first." };
  assert.equal(entryBlock(holding, open), "Already holding META Call in the Ticker trader: stop it first.");
  assert.equal(entryPendingText(holding), "");
  assert.equal(entryPendingText({ ...holding, pending: { limit: 1.96, qty: 1 } }), "");
  // Nothing pending, or the read failed: no line.
  assert.equal(entryPendingText({ windowOpen: true, busy: false, pending: null }), "");
  assert.equal(entryPendingText({ windowOpen: true, busy: false }), "");
  assert.equal(entryPendingText(null), "");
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

// 2026-12-07 bridge: the worker running until the next PC restart is the old code (busy for a pending run).
const waitingRun = { id: "AAPL-CALL", ticker: "AAPL", side: "CALL", status: "waiting", open: null, stopping: false,
  chart: { limit: 0.15, qty: 2, contract: "AAPL  261207C00230000", follow: true } };
const oldBusy = { ok: true, windowOpen: true, busy: true, busyText: "Already in the Ticker trader, stop it first." };

test("pending: the new worker's read, or the old worker's busy plus a waiting run in the Ticker trader list", () => {
  assert.equal(entryRunId("aapl", "call"), "AAPL-CALL");
  assert.equal(entryRunId("META", "PUT"), "META-PUT");
  assert.equal(entryRunOf({ runs: [waitingRun] }, "AAPL", "CALL"), waitingRun);
  assert.equal(entryRunOf({ runs: [waitingRun] }, "AAPL", "PUT"), null);
  // New worker.
  const fresh = { ok: true, busy: false, pending: { limit: 1.96, qty: 1, contract: "AAPL  261207C00230000" } };
  assert.deepEqual(entryPending(fresh, null, "AAPL", "CALL"),
    { limit: 1.96, qty: 1, contract: "AAPL  261207C00230000", legacy: false, runId: "AAPL-CALL" });
  assert.equal(entryPending({ ok: true, busy: false, pending: null }, { runs: [waitingRun] }, "AAPL", "CALL"), null);
  // Old worker: busy, and the list shows the run only waiting.
  assert.deepEqual(entryPending(oldBusy, { runs: [waitingRun] }, "AAPL", "CALL"),
    { limit: 0.15, qty: 2, contract: "AAPL  261207C00230000", legacy: true, runId: "AAPL-CALL" });
  assert.equal(pendingLineText(entryPending(oldBusy, { runs: [waitingRun] }, "AAPL", "CALL")),
    "Replaces your pending entry at $0.15 (2).");
  // Already stopping (a cancel on its way): still pending, Trade waits for it.
  assert.equal(entryPending(oldBusy, { runs: [{ ...waitingRun, stopping: true }] }, "AAPL", "CALL")?.legacy, true);
  // A Ticker-page run waiting for its pick (no chart): pending without a price.
  const tickerPage = entryPending(oldBusy, { runs: [{ ...waitingRun, chart: null }] }, "AAPL", "CALL");
  assert.equal(pendingLineText(tickerPage), "Replaces your pending Ticker trader buy.");
  // Holding a trade, another side only, no list (the read failed) or a failed entry read: not pending.
  assert.equal(entryPending(oldBusy, { runs: [{ ...waitingRun, status: "open", open: { held: 2 } }] }, "AAPL", "CALL"), null);
  assert.equal(entryPending(oldBusy, { runs: [{ ...waitingRun, open: { held: 2 } }] }, "AAPL", "CALL"), null);
  assert.equal(entryPending(oldBusy, { runs: [{ ...waitingRun, id: "AAPL-PUT" }] }, "AAPL", "CALL"), null);
  assert.equal(entryPending(oldBusy, null, "AAPL", "CALL"), null);
  assert.equal(entryPending({ ok: false }, { runs: [waitingRun] }, "AAPL", "CALL"), null);
  assert.equal(entryPending(null, { runs: [waitingRun] }, "AAPL", "CALL"), null);
});

test("the new worker's cancelling refusal is retried; its holding refusal is not", () => {
  const cancelling = "Cancelling your pending $0.15 buy at Webull first, so it cannot fill twice. "
    + "Tap Trade again in a few seconds. If it fills first, it is kept and followed.";
  assert.equal(isCancellingReply(409, { ok: false, error: cancelling }), true);
  assert.equal(isCancellingReply(409, { ok: false, error: "Already holding AAPL Call in the Ticker trader: stop it first." }), false);
  assert.equal(isCancellingReply(409, { ok: false, error: "Already in the Ticker trader, stop it first." }), false);
  assert.equal(isCancellingReply(200, { ok: true, error: cancelling }), false);
  assert.equal(isCancellingReply(409, null), false);
  assert.equal(isCancellingReply(0, null), false);
  assert.equal(cancellingWaitText(cancelling), "Cancelling your pending $0.15 buy at Webull first, so it cannot fill twice. "
    + "If it fills first, it is kept and followed. Sending yours as soon as Webull confirms…");
  assert.equal(cancellingText(0.15), "Cancelling your pending $0.15 buy…");
  assert.equal(cancellingText(null), "Cancelling your pending buy…");
  assert.equal(replaceFilledText(0.15, false), "Your $0.15 buy filled before it could be cancelled: you hold it now. Nothing new sent.");
  assert.match(replaceFilledText(0.15, true), /^Your \$0\.15 buy filled before it could be cancelled: the Stop sent for it sells it\. Nothing new sent\./);
  assert.equal(REPLACE_TIMEOUT_TEXT, "Webull has not confirmed the cancel yet. Try Trade again in a moment.");
});

test("while the old worker cancels: filled aborts, waiting or stopping waits, stopped or idle sends, 45 s times out", () => {
  const list = (run) => ({ runs: [run] });
  assert.equal(replaceStep(list({ ...waitingRun, status: "open", open: { held: 2 } }), "AAPL-CALL", 3000), "filled");
  assert.equal(replaceStep(list({ ...waitingRun, open: { held: 2 }, stopping: true }), "AAPL-CALL", 3000), "filled");
  assert.equal(replaceStep(list(waitingRun), "AAPL-CALL", 1500), "wait");
  assert.equal(replaceStep(list({ ...waitingRun, stopping: true }), "AAPL-CALL", 1500), "wait");
  assert.equal(replaceStep(list({ ...waitingRun, status: "stopped" }), "AAPL-CALL", 1500), "send");
  assert.equal(replaceStep(list({ ...waitingRun, status: "idle" }), "AAPL-CALL", 1500), "send");
  assert.equal(replaceStep({ runs: [] }, "AAPL-CALL", 1500), "send", "no run at all: nothing pending");
  assert.equal(replaceStep(list({ ...waitingRun, stopping: true }), "AAPL-CALL", REPLACE_LIMIT_MS), "timeout");
  assert.equal(REPLACE_LIMIT_MS, 45000);
  // A failed list read never sends on a guess.
  assert.equal(replaceStep(null, "AAPL-CALL", 1500), "wait");
  assert.equal(replaceStep(null, "AAPL-CALL", REPLACE_LIMIT_MS), "timeout");
  // Filled wins even after the time is up: never a second buy.
  assert.equal(replaceStep(list({ ...waitingRun, status: "open", open: { held: 1 } }), "AAPL-CALL", REPLACE_LIMIT_MS), "filled");
});

// 2026-12-07 review fixes on the replace bridge.
test("new worker: busy while Webull already bought (pending key, null) is a hold, never an old-worker pending buy", () => {
  const holding = { ok: true, windowOpen: true, busy: true, pending: null,
    busyText: "Already holding AAPL Call in the Ticker trader: stop it first." };
  // The run is still "waiting" (open not set until the next follow tick): no Stop may be offered for it.
  assert.equal(entryPending(holding, { runs: [waitingRun] }, "AAPL", "CALL"), null);
  assert.equal(entryPending({ ...holding, busyText: "Already in the Ticker trader, stop it first." },
    { runs: [waitingRun] }, "AAPL", "CALL"), null, "any new-worker read (pending key present) is a real hold");
  // So the red holding text stays and Trade stays off.
  assert.match(entryBlock(holding, Date.UTC(2026, 11, 9, 15, 0)), /^Already holding AAPL Call/);
  // The old worker's read has no pending key: still the legacy path.
  assert.equal(entryPending(oldBusy, { runs: [waitingRun] }, "AAPL", "CALL")?.legacy, true);
});

test("a buy that filled while its Stop was already on the way is being sold, not held", () => {
  const filledStopping = { runs: [{ ...waitingRun, status: "open", open: { held: 2 }, stopping: true }] };
  const filledPlain = { runs: [{ ...waitingRun, status: "open", open: { held: 2 }, stopping: false }] };
  assert.equal(replaceStep(filledStopping, "AAPL-CALL", 0), "filled");
  assert.equal(runStopping(filledStopping, "AAPL-CALL"), true);
  assert.equal(runStopping(filledPlain, "AAPL-CALL"), false);
  assert.equal(runStopping({ runs: [] }, "AAPL-CALL"), false);
  assert.equal(runStopping(null, "AAPL-CALL"), false);
  assert.match(replaceFilledText(0.15, runStopping(filledStopping, "AAPL-CALL")), /the Stop sent for it sells it/);
  assert.match(replaceFilledText(0.15, runStopping(filledPlain, "AAPL-CALL")), /you hold it now/);
});

test("a Ticker trader list read that hangs counts as failed after its own time limit", async () => {
  assert.equal(RUNS_READ_TIMEOUT_MS, 10000);
  const hung = () => new Promise(() => {});
  const started = Date.now();
  assert.equal(await readRunsDoc("/x", new AbortController().signal, { fetchImpl: hung, timeoutMs: 50 }), null);
  assert.ok(Date.now() - started < 2000, "ended by its own timer");
  // The box's own abort still ends it at once.
  const box = new AbortController();
  const pendingRead = readRunsDoc("/x", box.signal, { fetchImpl: hung, timeoutMs: 60_000 });
  box.abort();
  assert.equal(await pendingRead, null);
  // A fetch that honours its signal is aborted by the timer too.
  let aborted = false;
  const honours = (url, init) => new Promise((resolve, reject) => init.signal.addEventListener("abort", () => {
    aborted = true; reject(new Error("aborted"));
  }));
  assert.equal(await readRunsDoc("/x", new AbortController().signal, { fetchImpl: honours, timeoutMs: 20 }), null);
  assert.equal(aborted, true);
  // A good read is the list; anything else is null.
  const reply = (ok, body) => async () => ({ ok, json: async () => body });
  assert.deepEqual(await readRunsDoc("/x", null, { fetchImpl: reply(true, { runs: [waitingRun] }) }), { runs: [waitingRun] });
  assert.equal(await readRunsDoc("/x", null, { fetchImpl: reply(true, { runs: null }) }), null);
  assert.equal(await readRunsDoc("/x", null, { fetchImpl: reply(false, { runs: [] }) }), null);
  assert.equal(await readRunsDoc("/x", null, { fetchImpl: async () => { throw new Error("down"); } }), null);
});

test("Cancel while an Entry or Stop is on its way waits for that answer and says what happened", () => {
  assert.equal(closeStep(true, false), "wait", "first Cancel with a request on its way waits");
  assert.equal(closeStep(true, true), "close", "second Cancel closes at once");
  assert.equal(closeStep(false, false), "close", "nothing on its way: close");
  assert.match(CLOSE_WAIT_TEXT, /Cancel again to close now.$/);
  // The Entry was taken: it is shown as sent (never a silent order).
  assert.equal(closedReplyStep("entry", 200, { ok: true }), "done");
  assert.equal(closedReplyStep("entry", 409, { ok: false, error: "Cancelling your pending $0.15 buy" }), "close");
  assert.equal(closedReplyStep("entry", 400, { ok: false }), "close");
  assert.equal(closedReplyStep("entry", 0, null), "unknown");
  // The old buy's Stop was taken: he is told it is being cancelled and nothing new went.
  assert.equal(closedReplyStep("stop", 200, { ok: true }), "stopped");
  assert.equal(closedReplyStep("stop", 200, null), "stopped");
  assert.equal(closedReplyStep("stop", 200, { ok: false }), "close");
  assert.equal(closedReplyStep("stop", 500, null), "close");
  assert.equal(closedReplyStep("stop", 0, null), "unknown");
  assert.equal(stopTakenAfterCloseText(0.15), "Your pending $0.15 buy is being cancelled (its Stop went before Cancel). Nothing new sent.");
  assert.equal(stopTakenAfterCloseText(null), "Your pending buy is being cancelled (its Stop went before Cancel). Nothing new sent.");
  assert.match(CLOSE_UNKNOWN_TEXT, /may have gone through/);
});

// 2026-12-07 ABNB ("See the error it's not fixed it yet"): Trade tapped while the box still read the Ticker trader
// went out the old way and the running worker refused it "Already in the Ticker trader, stop it first."
test("Trade waits for the box's read before it can go", () => {
  assert.equal(entryTradeWaiting(null), true);
  assert.equal(entryTradeWaiting({ ok: false }), false);
  assert.equal(entryTradeWaiting({ ok: true, busy: true }), false);
});

test("the running worker's busy refusal is told apart from every other refusal", () => {
  assert.equal(isOldBusyReply(409, { ok: false, error: "Already in the Ticker trader, stop it first." }), true);
  assert.equal(isOldBusyReply(409, { ok: false, error: "Already holding AAPL Call in the Ticker trader: stop it first." }), false);
  assert.equal(isOldBusyReply(409, { ok: false, error: "Cancelling your pending $0.15 buy at Webull first." }), false);
  assert.equal(isOldBusyReply(200, { ok: true, error: "Already in the Ticker trader, stop it first." }), false);
  assert.equal(isOldBusyReply(409, null), false);
  assert.equal(isOldBusyReply(0, null), false);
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

// 2026-12-07 ("Don't cancel it. Keep adding"): a waiting entry is never cancelled from the box. The running worker
// cannot add to it, so Trade is off with this line until the next PC restart.
test("a waiting entry is kept, and adding to it waits for the restart", () => {
  assert.equal(addRestartText(0.55), "Your $0.55 entry is still waiting and is kept. Adding contracts to it starts after the next PC restart.");
  assert.equal(addRestartText(null), "Your entry is still waiting and is kept. Adding contracts to it starts after the next PC restart.");
});
