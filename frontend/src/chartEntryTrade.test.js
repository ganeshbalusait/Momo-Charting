import assert from "node:assert/strict";
import test from "node:test";
import {
  chainCellSide, chainEntryResult,
  ENTRY_URL, chainMid, chainPriceNote, entryBlock, entryContractLabel, entryDestination, entryDoneText,
  entryTradeQuestion, entryTradeRequest, labelAt, tradeWindowOpen,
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
