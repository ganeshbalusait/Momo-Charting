// The Bot page's simple trade chart (2026-12-08, "Simple chart see the chart in image like this").
import assert from "node:assert/strict";
import test from "node:test";

import { dayChartModel } from "./momxDayChart.js";
import { buildProjectRoi, projectRoiChartLines } from "./chartProjectRoi.js";
import { legChartLink, legChartPlan, legFills, legRows } from "./webullPractice.js";
import { spreadLabels, tagSides, tradeChartDays, tradeChartMarks, tradeChartResult } from "./webullTradeChart.js";

const SPOT = 200.4;
const DAY = "2026-12-08";
// The contract's expiry. Not DAY: after 16:00 ET on DAY the chart model treats a DAY expiry as gone and draws
// nothing, so these tests failed every evening. A far date keeps them independent of the clock.
const EXPIRY = "2099-12-18";
const priceOf = (side, strike) => {
  const intrinsic = side === "CALL" ? Math.max(SPOT - strike, 0) : Math.max(strike - SPOT, 0);
  return Math.round((intrinsic + Math.max(0.1, 2.2 - Math.abs(SPOT - strike) * 0.2)) * 100) / 100;
};
const row = (side, strike) => {
  const mark = priceOf(side, strike);
  return { side, strike, expiry: EXPIRY, days_to_expiration: 1, mark, bid: mark - 0.05, ask: Math.round((mark + 0.05) * 100) / 100,
    delta: side === "CALL" ? 0.45 : -0.45, gamma: 0.04, open_interest: 500, expected_move: 5 };
};
const CHAIN = {
  underlyingPrice: SPOT, currentAtm: { expiry: EXPIRY, expectedMove: 5 }, expiryExpectedMoves: { [EXPIRY]: 5 },
  selectedExpiryChainRows: [190, 195, 200, 205, 210].flatMap((k) => [row("CALL", k), row("PUT", k)]),
};
const LEG = {
  entryId: "e1", account: "margin", name: "Margin", ticker: "XYZ", side: "CALL", strike: 205, expiry: EXPIRY, status: "open",
  paid: 1.2, filled: 1, held: 1, qty: 1, stopStock: 198, targetStock: null,
  levels: { target: 2.4, optionStop: 0.6, stopPct: 50, stopStock: 198, trailStop: null },
};
const LINK = legChartLink(LEG);

test("the simple chart draws the same lines as the full chart, named as the Journal names them", () => {
  const { marks, note } = tradeChartMarks(LINK, CHAIN);
  assert.equal(note, "");
  const full = projectRoiChartLines(buildProjectRoi({ rows: CHAIN.selectedExpiryChainRows, spot: SPOT, defaultExpiry: EXPIRY,
    expiryExpectedMoves: CHAIN.expiryExpectedMoves, plan: legChartPlan(undefined, LINK) }));
  assert.deepEqual(marks.map((m) => [m.key, m.price]), full.map((l) => [l.key, l.price]));
  assert.deepEqual(marks.map((m) => m.label), ["Entry $1.20", "Target $2.40", "Stop 198.00", `Opt stop $0.60`]);
  assert.deepEqual(marks.map((m) => m.tone), ["entry", "target", "stop", "stop"]);
});

test("his own target and, up 100%, the trailing stop are drawn too", () => {
  const link = legChartLink({ ...LEG, targetStock: 204, levels: { ...LEG.levels, trailStop: 1.0 } });
  const { marks } = tradeChartMarks(link, CHAIN);
  const byKey = Object.fromEntries(marks.map((m) => [m.key, m]));
  assert.equal(byKey.mine.label, "Your target 204.00");
  assert.equal(byKey["rule-target"].label, "Target $2.40");
  assert.equal(byKey["trail-stop"].label, "Trail $1.00");
  assert.equal(byKey["trail-stop"].tone, "trail");
});

test("without the option chain: the stock-price levels only, and a note saying why", () => {
  const link = legChartLink({ ...LEG, targetStock: 204 });
  const { marks, note } = tradeChartMarks(link, null);
  assert.deepEqual(marks.map((m) => [m.key, m.price, m.label]), [["mine", 204, "Your target 204.00"], ["stop", 198, "Stop 198.00"]]);
  assert.match(note, /option prices did not load/);
  assert.equal(tradeChartResult(LINK, { underlyingPrice: 0, selectedExpiryChainRows: CHAIN.selectedExpiryChainRows }), null);
  assert.deepEqual(tradeChartMarks(null, CHAIN), { marks: [], note: "" });
});

test("the day chart keeps every trade level in view, however far, and places it", () => {
  const at = (h, m) => Date.UTC(2026, 11, 8, h + 5, m) / 1000;
  const bars = [[at(9, 30), 200], [at(10, 0), 200.5], [at(10, 30), 201]];
  const model = dayChartModel(bars, null, { width: 360, height: 180, marks: [{ key: "stop", price: 190, label: "Stop", tone: "stop" }, { key: "x", price: "bad" }] });
  assert.equal(model.marks.length, 1, "a level that is not a price is dropped");
  assert.ok(model.marks[0].y > 170 && model.marks[0].y <= 180, "the far stop is drawn at the bottom, not cut off");
  assert.equal(dayChartModel(bars, null).marks.length, 0, "the ticker card draws no marks");
});

test("labels of near levels are pushed apart and stay inside the chart", () => {
  assert.deepEqual(spreadLabels([{ y: 50 }, { y: 52 }, { y: 120 }], 180, 13), [50, 63, 120]);
  assert.deepEqual(spreadLabels([{ y: 178 }, { y: 179 }], 180, 13), [167, 180]);
  assert.deepEqual(spreadLabels([], 180, 13), []);
});

// 2026-12-08 "Show that also where it hit ?": where the trade was bought and sold, and why it sold.
const at = (iso) => iso;   // ET wall clock, as the app stamps it
const STOPPED = {
  ...LEG, status: "closed", paid: 0.26, held: 0, sold: 3,
  buy: { filled: 3, price: 0.26, filledAt: at("2026-12-07T09:57:49-05:00") },
  sells: [
    { filled: 0, price: null, status: "CANCELLED" },
    { filled: 3, price: 0.09, filledAt: at("2026-12-08T09:42:11-05:00"), status: "FILLED" },
  ],
  events: [
    { at: "2026-12-07T09:57:49-05:00", text: "Bought 3 at $0.26." },
    { at: "2026-12-08T09:42:05-05:00", text: "Option stop: the bid $0.09 is down 65% from the $0.26 paid (the stop is 62%), selling 3 at $0.09." },
    { at: "2026-12-08T09:42:05-05:00", text: "Sent to Webull: sell 3 at $0.09 (try 1)." },
    { at: "2026-12-08T09:42:11-05:00", text: "Sold 3 at $0.09." },
  ],
};

test("a trade's fills: the buy, each filled sell with why it sold, a Webull-side close; unfilled sells left out", () => {
  const fills = legFills(STOPPED);
  assert.deepEqual(fills.map((f) => [f.kind, f.day, f.time, f.qty, f.price, f.why, f.tone]), [
    ["buy", "2026-12-07", "9:57 AM", 3, 0.26, "", "buy"],
    ["sell", "2026-12-08", "9:42 AM", 3, 0.09, "Option stop", "down"],
  ]);
  assert.equal(fills[1].label, "Sold 3 at $0.09 · Option stop");
  assert.equal(fills[0].short, "B 3 @0.26");

  // the trailing stop sold a winner (SPY 12-08); Webull's own close comes after it, in time order
  const won = legFills({ ...STOPPED, paid: 0.46, buy: { filled: 1, price: 0.46, filledAt: "2026-12-08T10:40:00-05:00" },
    sells: [{ filled: 1, price: 0.59, filledAt: "2026-12-08T10:48:30-05:00" }],
    outsideCloses: [{ at: Date.parse("2026-12-08T11:00:00-05:00") / 1000, n: 1, price: 0.4 }],
    events: [{ at: "2026-12-08T10:48:20-05:00", text: "Trailing stop: the bid $0.59 is at or under the stop $0.60 (...), selling 1 at $0.59." }] });
  assert.deepEqual(won.map((f) => [f.kind, f.why, f.tone]), [["buy", "", "buy"], ["sell", "Trailing stop", "up"], ["sell", "Closed in Webull", "down"]]);

  // a reason from before an earlier fill is not this sell's reason
  const two = legFills({ ...STOPPED, sells: [{ filled: 1, price: 0.5, filledAt: "2026-12-08T10:00:00-05:00" }, { filled: 2, price: 0.3, filledAt: "2026-12-08T11:00:00-05:00" }],
    events: [{ at: "2026-12-08T09:59:58-05:00", text: "Up 100%: selling 1 at $0.50. The other 2 trail $0.25 (...)." },
      { at: "2026-12-08T10:00:00-05:00", text: "Sold 1 at $0.50." }, { at: "2026-12-08T11:00:00-05:00", text: "Sold 2 at $0.30." }] });
  assert.deepEqual(two.filter((f) => f.kind === "sell").map((f) => f.why), ["Up 100%", ""]);
  assert.deepEqual(legFills(null), []);
  assert.deepEqual(legFills({ buy: { filled: 0, filledAt: "2026-12-08T10:00:00-05:00" } }), [], "nothing filled, no dot");
});

test("a finished trade with fills still opens the simple chart: its row carries the ticker and fills", () => {
  const [row] = legRows({ legs: [STOPPED] });
  assert.equal(row.chart, null, "no Full chart: nothing left to move");
  assert.equal(row.open, false);
  assert.equal(row.ticker, "XYZ");
  assert.equal(row.fills.length, 2);
});

test("the chart's days: each day with a fill, and today while open; the last is shown first", () => {
  const now = Date.parse("2026-12-08T12:00:00-05:00");
  const fills = legFills(STOPPED);
  assert.deepEqual(tradeChartDays(fills, false, now), [
    { day: "2026-12-07", today: false, label: "Dec 7 · bought" }, { day: "2026-12-08", today: true, label: "Today · sold" }]);
  const open = tradeChartDays(fills.slice(0, 1), true, now);
  assert.deepEqual(open.map((d) => d.label), ["Dec 7 · bought", "Today"]);
  assert.deepEqual(tradeChartDays([], false, now), []);
});

test("buys and sells sit on that day's stock line at their time; other days are left out", () => {
  const t = (h, m) => Date.UTC(2026, 11, 8, h + 5, m) / 1000;
  const bars = [[t(9, 30), 100], [t(9, 35), 101], [t(9, 40), 102], [t(9, 45), 103]];
  const model = dayChartModel(bars, null, { width: 360, height: 180, points: [
    { key: "buy-0", at: t(9, 37) }, { key: "sell-0", at: t(9, 45) + 20 }, { key: "old", at: t(9, 37) - 86400 }, { key: "late", at: t(20, 30) },
  ] });
  assert.deepEqual(model.points.map((p) => [p.key, p.stock]), [["buy-0", 101], ["sell-0", 103]]);
  assert.ok(model.points[0].x < model.points[1].x && model.points[0].y > model.points[1].y);
});

test("tags of a quick in-and-out go either side of the line: the higher dot's above", () => {
  assert.deepEqual(tagSides([{ x: 100, y: 120 }, { x: 110, y: 100 }], 180), ["below", "above"]);
  assert.deepEqual(tagSides([{ x: 100, y: 100 }, { x: 110, y: 120 }], 180), ["above", "below"]);
  assert.deepEqual(tagSides([{ x: 10, y: 20 }, { x: 300, y: 120 }], 180), ["below", "above"], "far apart: above unless near the top");
  assert.deepEqual(tagSides([], 180), []);
});
