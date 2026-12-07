// The Webull ticker page (2026-12-07, his "When I click on this tickers it should show me when I took the trade like
// journal. Date/time, when I took cons all the details pnl, target and stop loss. See Webull screenshot I want same").
import assert from "node:assert/strict";
import test from "node:test";
import { pnlTickerPage, positionTicker } from "./webullTickerPage.js";

const LEVELS = { target: 2.4, optionStop: 0.6, stopPct: 50, stopStock: 380.5, trailStop: null, targetHit: false, stopHit: null };
const ACCT = {
  days: [
    { day: "2026-12-03", pl: 70, byTicker: { ANT: 69.94, QQQ: 0.06 }, byClass: { options: 70 } },
    { day: "2026-12-04", pl: -30.11, byTicker: { ABNB: -30.11 }, byClass: { options: -30.11 } },
    { day: "2026-11-20", pl: 500, byTicker: { ANT: 500 }, byClass: { options: 500 } },
  ],
  trades: [
    { contract: "ANT261218C00520000", ticker: "ANT", kind: "CALL", strike: 520, expiry: "2026-12-18", qty: 1, paid: 1.2, sold: 1.9,
      pl: 69.94, pct: 58.3, fees: 0.06, openedAt: "2026-12-03T10:31:05-05:00", closedAt: "2026-12-03T11:02:40-05:00",
      day: "2026-12-03", how: "Sold", entryId: "e1", levels: { ...LEVELS, target: 2.4 },
      outcome: { key: "you", label: "Stopped by you", detail: "Stop pressed in the app" } },
    { contract: "ANT261204P00500000", ticker: "ANT", kind: "PUT", strike: 500, expiry: "2026-12-04", qty: 2, paid: 0.5, sold: 0,
      pl: -100, pct: -100, fees: 0, openedAt: "2026-12-03T14:00:00-05:00", closedAt: null, day: "2026-12-04", how: "Expired",
      entryId: null, outcome: null, levels: null },
    { contract: "ANT261120C00480000", ticker: "ANT", kind: "CALL", strike: 480, expiry: "2026-11-20", qty: 1, paid: 1, sold: 6,
      pl: 500, pct: 500, fees: 0, openedAt: "2026-11-20T09:45:00-05:00", closedAt: "2026-11-20T15:00:00-05:00", day: "2026-11-20", how: "Sold" },
    { contract: "ABNB261205C00130000", ticker: "ABNB", kind: "CALL", strike: 130, expiry: "2026-12-05", qty: 1, paid: 0.42, sold: 0.12,
      pl: -30.11, pct: -71.7, fees: 0.11, openedAt: "2026-12-04T12:39:00-05:00", closedAt: "2026-12-04T12:53:00-05:00", day: "2026-12-04", how: "Sold" },
  ],
  open: [
    { contract: "ANT261218C00540000", ticker: "ANT", kind: "CALL", strike: 540, expiry: "2026-12-18", qty: 3, paid: 0.95,
      openedAt: "2026-12-07T09:41:00-05:00", entryId: "e7", outcome: { key: "open", label: "Still open", detail: "" },
      levels: { target: 1.9, optionStop: 0.48, stopPct: 50, stopStock: 512, targetStock: 560, targetStockHit: false, trailStop: null, targetHit: false, stopHit: null } },
  ],
};
const POSITIONS = [{ symbol: "ANT261218C00540000", qty: 3, cost: 0.95, value: 390, pl: 105, last: 1.3, plPct: 36.84 },
  { symbol: "NFLX261218C01000000", qty: 1, cost: 1, value: 104.5, pl: 4.5, last: 1.045, plPct: 4.5 }];
const TODAY = "2026-12-07";   // a Monday
const opts = (more = {}) => ({ range: "5D", today: TODAY, positions: POSITIONS, ...more });

test("position symbols name their ticker", () => {
  assert.equal(positionTicker("ANT261218C00540000"), "ANT");
  assert.equal(positionTicker("BRK.B 261218C00540000"), "BRK.B");
  assert.equal(positionTicker("NFLX"), "NFLX");
  assert.equal(positionTicker(""), "");
});

test("the head: cumulative = realized in the range + unrealized now, as in Webull", () => {
  const p = pnlTickerPage(ACCT, "ANT", opts());
  assert.equal(p.ticker, "ANT");
  assert.equal(p.rangeText, "Range: 12/01/2026 - 12/07/2026");
  assert.deepEqual([p.realized.money, p.unrealized.money, p.cumulative.money], ["+$69.94", "+$105.00", "+$174.94"]);
  assert.equal(p.cumulative.tone, "is-up");
  assert.deepEqual(p.byClass.map((c) => [c.label, c.money]), [["Stocks", "$0.00"], ["Options", "+$174.94"]]);
});

test("trades in the range, newest first, with when, the contract, prices and P&L", () => {
  const p = pnlTickerPage(ACCT, "ANT", opts());
  assert.equal(p.trades.length, 2, "the November trade is outside 5D; ABNB is another ticker");
  const [put, call] = p.trades;
  assert.equal(call.title, "ANT 520 Call");
  assert.equal(call.contract, "exp Dec 18 · 1 contract");
  assert.equal(call.bought, "Bought Thu, Dec 3, 10:31 AM ET at $1.20");
  assert.equal(call.sold, "Sold Thu, Dec 3, 11:02 AM ET at $1.90");
  assert.equal(call.hold, "Held 32 min");
  assert.deepEqual([call.money, call.pct, call.tone, call.fees], ["+$69.94", "+58%", "is-up", "Fees $0.06"]);
  assert.equal(call.outcome, "Stopped by you");
  assert.equal(call.target, "Option $2.40 (+100%)");
  assert.equal(call.stop, "Option $0.60 (−50%) · stock 380.50");
  assert.equal(put.sold, "Expired worthless Fri, Dec 4");
  assert.equal(put.outcome, "Your own Webull trade");
  assert.equal(put.target, "");
  assert.equal(put.stop, "");
  assert.equal(put.note, "Placed in Webull: no app target or stop.");
  assert.deepEqual([p.counts.trades, p.counts.won, p.counts.lost, p.counts.winRate], [2, 1, 1, "50%"]);
});

test("the open position: bought when, now, unrealized, its target and stop", () => {
  const p = pnlTickerPage(ACCT, "ANT", opts());
  const [o] = p.open;
  assert.equal(o.title, "ANT 540 Call");
  assert.equal(o.contract, "exp Dec 18 · 3 contracts");
  assert.equal(o.bought, "Bought Mon, Dec 7, 9:41 AM ET at $0.95");
  assert.equal(o.now, "Now $1.30");
  assert.deepEqual([o.money, o.pct, o.tone], ["+$105.00", "+37%", "is-up"]);
  assert.equal(o.target, "Option $1.90 (+100%) · your stock target 560.00");
  assert.equal(o.stop, "Option $0.48 (−50%) · stock 512.00");
});

test("hits are marked", () => {
  const acct = { ...ACCT, trades: [{ ...ACCT.trades[0], levels: { ...LEVELS, targetStock: 400, targetStockHit: true, stopHit: null } },
    { ...ACCT.trades[0], openedAt: "2026-12-03T09:31:00-05:00", levels: { ...LEVELS, stopHit: "stock", trailStop: 1.3 } }] };
  const [a, b] = pnlTickerPage(acct, "ANT", opts()).trades;
  assert.equal(a.target, "Option $2.40 (+100%) · your stock target 400.00 hit", "hit goes on the target reached");
  assert.equal(b.stop, "Option $0.60 (−50%) · stock 380.50 · trail $1.30 · stock stop hit");
});

test("an app trade from an older engine finds its levels in the history, else says they were not saved", () => {
  const bare = { ...ACCT.trades[0], levels: undefined };
  const acct = { ...ACCT, trades: [bare] };
  const history = [{ entryId: "e1", account: "margin", levels: { ...LEVELS, target: 3 } }];
  assert.equal(pnlTickerPage(acct, "ANT", opts({ history })).trades[0].target, "Option $3.00 (+100%)");
  const none = pnlTickerPage(acct, "ANT", opts()).trades[0];
  assert.deepEqual([none.target, none.stop, none.note], ["", "", "Target and stop were not saved for this trade."]);
});

test("a calendar pick narrows the trades and realized P&L", () => {
  const p = pnlTickerPage(ACCT, "ANT", opts({ period: { from: "2026-11-20", to: "2026-11-20", label: "Fri, Nov 20" } }));
  assert.equal(p.rangeText, "Fri, Nov 20");
  assert.equal(p.realized.money, "+$500.00");
  assert.deepEqual(p.trades.map((t) => t.title), ["ANT 480 Call"]);
  assert.equal(p.trades[0].note, "Target and stop were not saved for this trade.");
});

test("no open position: no unrealized; a ticker with nothing is empty, not broken", () => {
  const p = pnlTickerPage(ACCT, "ABNB", opts());
  assert.equal(p.unrealized, null);
  assert.deepEqual([p.realized.money, p.cumulative.money, p.cumulative.tone], ["−$30.11", "−$30.11", "is-down"]);
  assert.equal(p.open.length, 0);
  const empty = pnlTickerPage(null, "ZZZ", opts({ positions: undefined }));
  assert.deepEqual([empty.trades, empty.open, empty.cumulative.money], [[], [], "$0.00"]);
});

test("a position Webull holds that the journal has no open row for still shows", () => {
  const p = pnlTickerPage({ ...ACCT, open: [] }, "NFLX", opts());
  const [o] = p.open;
  assert.equal(o.title, "NFLX 1000 Call");
  assert.equal(o.bought, "Bought at $1.00");
  assert.deepEqual([o.money, o.target, o.note], ["+$4.50", "", "Target and stop were not saved for this trade."]);
});

test("ALL range has no start date", () => {
  assert.equal(pnlTickerPage(ACCT, "ANT", opts({ range: "ALL" })).rangeText, "Range: all - 12/07/2026");
  assert.equal(pnlTickerPage(ACCT, "ANT", opts({ range: "ALL" })).trades.length, 3);
});

test("hit on the +100% option target marks that one, not the stock target", () => {
  const acct = { ...ACCT, trades: [{ ...ACCT.trades[0], levels: { ...LEVELS, targetHit: true, targetStock: 400, targetStockHit: false } }] };
  assert.equal(pnlTickerPage(acct, "ANT", opts()).trades[0].target, "Option $2.40 (+100%) hit · your stock target 400.00");
});

test("two Entries on one contract: a card each, own time, price, target and stop; dollars counted once", () => {
  const row = (entryId, qty, paid, at, target) => ({ contract: "NVDA261218C00100000", ticker: "NVDA", kind: "CALL", strike: 100,
    expiry: "2026-12-18", qty, paid, openedAt: at, entryId, outcome: { key: "open", label: "Still open", detail: "" },
    levels: { target, optionStop: paid / 2, stopPct: 50, stopStock: 95, trailStop: null, targetHit: false, stopHit: null } });
  const acct = { days: [], trades: [], open: [row("e2", 3, 1.2, "2026-12-07T10:05:00-05:00", 2.4), row("e1", 3, 1.1, "2026-12-07T10:00:00-05:00", 2.2)] };
  const positions = [{ symbol: "NVDA261218C00100000", qty: 6, cost: 1.15, pl: 30, last: 1.2, plPct: 4.35 }];
  const p = pnlTickerPage(acct, "NVDA", opts({ positions }));
  assert.deepEqual(p.open.map((o) => [o.contract, o.bought, o.target, o.money]), [
    ["exp Dec 18 · 3 contracts", "Bought Mon, Dec 7, 10:05 AM ET at $1.20", "Option $2.40 (+100%)", "$0.00"],
    ["exp Dec 18 · 3 contracts", "Bought Mon, Dec 7, 10:00 AM ET at $1.10", "Option $2.20 (+100%)", "+$30.00"],
  ]);
  assert.equal(new Set(p.open.map((o) => o.key)).size, 2, "keys are unique");
  assert.equal(p.unrealized.money, "+$30.00", "the position's P&L once");
  // Webull has not listed the position yet: still a card each, unique keys
  const later = pnlTickerPage(acct, "NVDA", opts({ positions: [] }));
  assert.equal(later.open.length, 2);
  assert.equal(new Set(later.open.map((o) => o.key)).size, 2);
});

test("a picked past day is realized only: today's open P&L is not added to it", () => {
  const p = pnlTickerPage(ACCT, "ANT", opts({ period: { from: "2026-11-20", to: "2026-11-20", label: "Fri, Nov 20" } }));
  assert.equal(p.cumulative.money, "+$500.00");
  assert.equal(p.byClass.find((c) => c.key === "options").money, "+$500.00");
  assert.equal(p.unrealized.money, "+$105.00", "the held position still shows on its own line");
  const today = pnlTickerPage(ACCT, "ANT", opts({ period: { from: "2026-12-07", to: "2026-12-07", label: "Mon, Dec 7" } }));
  assert.equal(today.cumulative.money, "+$105.00");
});

test("realized by class: the engine's per-ticker split, else shares when the ticker only ever traded shares", () => {
  const days = [{ day: "2026-12-04", pl: 50, byTicker: { AAPL: 50 }, byClass: { stocks: 50 } }];
  const open = [{ contract: "AAPL", ticker: "AAPL", kind: "STOCK", qty: 5, paid: 200, openedAt: "2026-12-03T10:00:00-05:00" }];
  const old = pnlTickerPage({ days, trades: [], open }, "AAPL", opts({ positions: [] }));
  assert.deepEqual(old.byClass.map((c) => c.money), ["+$50.00", "$0.00"], "sold 5 of 10 shares: Stocks, not Options");
  const split = [{ ...days[0], byTicker: { AAPL: 70 }, byTickerClass: { AAPL: { stocks: 50, options: 20 } } }];
  const now = pnlTickerPage({ days: split, trades: [], open }, "AAPL", opts({ positions: [] }));
  assert.deepEqual(now.byClass.map((c) => c.money), ["+$50.00", "+$20.00"]);
});

test("an option that expired is listed by its 4:00 PM end, above an earlier sale that day", () => {
  const acct = { days: [], open: [], trades: [
    { ...ACCT.trades[3], ticker: "ABNB" },
    { contract: "ABNB261204P00120000", ticker: "ABNB", kind: "PUT", strike: 120, expiry: "2026-12-04", qty: 1, paid: 0.3, sold: 0,
      pl: -30, pct: -100, fees: 0, openedAt: "2026-12-04T09:40:00-05:00", closedAt: null, day: "2026-12-04", how: "Expired" },
  ] };
  assert.deepEqual(pnlTickerPage(acct, "ABNB", opts()).trades.map((t) => t.title), ["ABNB 120 Put", "ABNB 130 Call"]);
});
