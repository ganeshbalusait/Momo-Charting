// The Bot page's simple trade chart (2026-12-08, "Simple chart see the chart in image like this").
import assert from "node:assert/strict";
import test from "node:test";

import { dayChartModel } from "./momxDayChart.js";
import { buildProjectRoi, projectRoiChartLines } from "./chartProjectRoi.js";
import { legChartLink, legChartPlan, legFills, legRows } from "./webullPractice.js";
import { finishedTradeMarks, labelGap, optionLevelStock, optionValue, yearsToExpiry, labelParts, pctTag, spreadLabels, tagSides, tradeChartDays, tradeChartMarks, tradeChartResult } from "./webullTradeChart.js";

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
  assert.deepEqual(marks.map((m) => m.label), ["Entry $1.20", "Target $2.40 (+100%)", "Stop 198.00 (−1.1%)", "Opt stop $0.60 (−50%)"]);
  assert.deepEqual(marks.map((m) => m.tone), ["entry", "target", "stop", "stop"]);
});

test("his own target and, up 100%, the trailing stop are drawn too", () => {
  const link = legChartLink({ ...LEG, targetStock: 204, levels: { ...LEG.levels, trailStop: 1.0 } });
  const { marks } = tradeChartMarks(link, CHAIN);
  const byKey = Object.fromEntries(marks.map((m) => [m.key, m]));
  assert.equal(byKey.mine.label, "Your target 204.00 (+1.9%)");
  assert.equal(byKey["rule-target"].label, "Target $2.40 (+100%)");
  assert.equal(byKey["trail-stop"].label, "Trail $1.00 (−17%)");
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
  assert.equal(fills[1].label, "Sold 3 at $0.09 (−65%) · Option stop");
  assert.equal(fills[0].label, "Bought 3 at $0.26", "the buy has no percent");
  assert.equal(fills[0].short, "B 3 @0.26");

  // the trailing stop sold a winner (SPY 12-08); Webull's own close comes after it, in time order
  const won = legFills({ ...STOPPED, paid: 0.46, buy: { filled: 1, price: 0.46, filledAt: "2026-12-08T10:40:00-05:00" },
    sells: [{ filled: 1, price: 0.59, filledAt: "2026-12-08T10:48:30-05:00" }],
    outsideCloses: [{ at: Date.parse("2026-12-08T11:00:00-05:00") / 1000, n: 1, price: 0.4 }],
    events: [{ at: "2026-12-08T10:48:20-05:00", text: "Trailing stop: the bid $0.59 is at or under the stop $0.60 (...), selling 1 at $0.59." }] });
  assert.deepEqual(won.map((f) => [f.kind, f.why, f.tone]), [["buy", "", "buy"], ["sell", "Trailing stop", "up"], ["sell", "Closed in Webull", "down"]]);
  // 2026-12-08 "Sold I don't see the percentage": each sell from the $0.46 paid
  assert.deepEqual(won.map((f) => f.label), ["Bought 1 at $0.46", "Sold 1 at $0.59 (+28%) · Trailing stop", "Sold 1 at $0.40 (−13%) · Closed in Webull"]);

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

// 2026-12-08 evening, his "I dont see the entry, exit & stop loss" on a finished SPY 717 put (bought $0.46, sold $0.59
// on the trailing stop, stock stop 724.50, target $0.92): a finished trade draws its own Entry, Exit and stock stop.
test("a finished trade draws Entry where it bought, Exit where it sold and its stock stop", () => {
  const t = (h, m) => Date.UTC(2026, 11, 8, h + 5, m) / 1000;
  const bars = [[t(10, 30), 723.1], [t(10, 35), 722.4], [t(10, 40), 721.2], [t(10, 45), 720.6], [t(10, 50), 722.9]];
  const put = { ...LEG, ticker: "SPY", side: "PUT", strike: 717, expiry: "2026-12-08", status: "closed", paid: 0.46, held: 0, sold: 1,
    buy: { filled: 1, price: 0.46, filledAt: at("2026-12-08T10:40:12-05:00") },
    sells: [{ filled: 1, price: 0.59, filledAt: at("2026-12-08T10:48:30-05:00"), status: "FILLED" }],
    events: [{ at: "2026-12-08T10:48:20-05:00", text: "Trailing stop: the bid $0.59 fell under the $0.60 trail, selling 1." }],
    stopStock: 724.5, levels: { target: 0.92, targetHit: true, optionStop: 0.15, stopPct: 66, stopStock: 724.5, trailStop: 0.6 } };
  const [row] = legRows({ legs: [put] });
  assert.equal(row.chart, null);
  assert.deepEqual(row.chartLevels, { stopStock: 724.5, targetStock: null, target: 0.92, optionStop: 0.15, trailStop: 0.6, side: "PUT", strike: 717, expiry: "2026-12-08" });
  const placed = dayChartModel(bars, null, { width: 360, height: 180, points: row.fills });
  const { marks, note } = finishedTradeMarks(row.chartLevels, placed.points);
  assert.deepEqual(marks.map((m) => [m.key, m.price, m.label, m.tone]), [
    ["entry", 721.2, "Entry $0.46", "entry"],
    ["exit-0", 720.6, "Exit $0.59 (+28%)", "exit-up"],
    ["stop", 724.5, "Stock stop 724.50 (+0.5%)", "stop"],
    // 2026-12-08 "In chart I don't see the target lines ... stop loss line": the option levels, placed from the fills
    // (an option model from the $0.46 paid with SPY at 721.20), marked as estimates
    ["rule-target", 719.3, "≈ Target $0.92 (+100%)", "target"],
    ["trail-stop", 720.51, "≈ Trail $0.60 (+30%)", "trail"],
    ["option-stop", 723.76, "≈ Opt stop $0.15 (−67%)", "stop"],
  ]);
  assert.match(note, /estimates/);
  // The drawn chart keeps every line in view, the stop above the day's line included.
  const model = dayChartModel(bars, null, { width: 360, height: 180, marks, points: row.fills });
  assert.deepEqual(model.marks.map((m) => m.key), ["entry", "exit-0", "stop", "rule-target", "trail-stop", "option-stop"]);
  assert.ok(model.marks.every((m) => m.y >= 0 && m.y <= 180));
  assert.ok(model.marks[2].y < model.marks[0].y, "the stock stop of a put sits above the entry");
  assert.ok(model.marks[3].y > model.marks[0].y, "a put's target sits below the entry");
  assert.ok(model.marks[5].y < model.marks[0].y, "a put's option stop sits above the entry");
});

test("a finished trade sold at a loss gets a red Exit; his own stock target is drawn; no levels, no note", () => {
  const pts = [{ kind: "buy", price: 1.2, stock: 100, tone: "buy" }, { kind: "sell", price: 0.6, stock: 98, tone: "down" },
    { kind: "sell", price: 2.0, stock: 104, tone: "up" }];
  const { marks, note } = finishedTradeMarks({ stopStock: 97, targetStock: 105 }, pts);
  assert.deepEqual(marks.map((m) => [m.key, m.label, m.tone]), [
    ["entry", "Entry $1.20", "entry"], ["exit-0", "Exit $0.60 (−50%)", "exit-down"], ["exit-1", "Exit $2.00 (+67%)", "exit-up"],
    ["stop", "Stock stop 97.00 (−3.0%)", "stop"], ["mine", "Your target 105.00 (+5.0%)", "target"]]);
  assert.equal(note, "");
  assert.deepEqual(finishedTradeMarks(null, []), { marks: [], note: "" });
  assert.deepEqual(finishedTradeMarks({ stopStock: 0, targetStock: null }, [{ kind: "buy", price: 1, stock: NaN }]), { marks: [], note: "" });
});

// 2026-12-08 his "Add the percentage also for target/SL in charts": each level says how far it is from the entry.
test("pctTag gives the percent from the entry, option prices whole, stock prices to one decimal", () => {
  assert.equal(pctTag(0.92, 0.46), " (+100%)");
  assert.equal(pctTag(0.15, 0.46), " (−67%)");
  assert.equal(pctTag(0.59, 0.46), " (+28%)");
  assert.equal(pctTag(724.5, 721.2, 1), " (+0.5%)");
  assert.equal(pctTag(1, 1), " (0%)");
  assert.equal(pctTag(1, 0), "");
  assert.equal(pctTag(1, null), "");
  assert.equal(pctTag(0, 1), "");
});

test("a label's percent goes on its own line, and two-line labels are spaced further apart", () => {
  assert.deepEqual(labelParts("Stock stop 724.50 (+0.6%)"), { name: "Stock stop 724.50", pct: "(+0.6%)" });
  assert.deepEqual(labelParts("Opt stop $0.15 (\u221267%)"), { name: "Opt stop $0.15", pct: "(\u221267%)" });
  assert.deepEqual(labelParts("Entry $0.46"), { name: "Entry $0.46", pct: "" });
  assert.deepEqual(labelParts("Up 100% (ROI)"), { name: "Up 100% (ROI)", pct: "" });
  assert.deepEqual(labelParts(undefined), { name: "", pct: "" });
  assert.equal(labelGap([{ label: "Entry $0.46" }], 13, 24), 13);
  assert.equal(labelGap([{ label: "Entry $0.46" }, { label: "Exit $0.59 (+28%)" }], 13, 24), 24);
  assert.equal(labelGap(null), 13);
});

test("a finished trade whose fills cannot place the option levels keeps them listed, with the reason", () => {
  const at = Date.parse("2026-12-08T10:00:00-05:00") / 1000;
  const pts = [{ kind: "buy", price: 0.5, stock: 100.8, at }, { kind: "sell", price: 0.2, stock: 100.8, tone: "down", at: at + 60 }];
  // no strike / expiry known
  const bare = finishedTradeMarks({ target: 1, optionStop: 0.25, side: "CALL" }, pts);
  assert.deepEqual(bare.marks.map((m) => m.key), ["entry", "exit-0"]);
  assert.match(bare.note, /could not place them/);
  // paid less than the option was already worth in the money: the model cannot match it
  const deep = finishedTradeMarks({ target: 1, optionStop: 0.25, side: "CALL", strike: 90, expiry: "2026-12-11" }, pts);
  assert.deepEqual(deep.marks.map((m) => m.key), ["entry", "exit-0"]);
  assert.match(deep.note, /could not place them/);
});

test("the option model: the stock price where the option is worth a level, from its price at the buy", () => {
  // a fair value check against a textbook Black-Scholes value (S=K=100, 1 year, 20% vol: 7.97)
  assert.ok(Math.abs(optionValue(false, 100, 100, 1, 0.2) - 7.97) < 0.01);
  assert.ok(Math.abs(optionValue(true, 100, 100, 1, 0.2) - 7.97) < 0.01);
  // his SPY 717 put: $0.46 with SPY 720.11 at 10:40 ET on its expiry day
  const years = yearsToExpiry("2026-12-08", Date.parse("2026-12-08T10:40:00-05:00") / 1000);
  assert.ok(Math.abs(years * 365 * 24 - 5 / 3 - 3.6667) < 0.01, "5h20m to the 16:00 ET close");
  const put = { put: true, strike: 717, spot: 720.11, paid: 0.46, years };
  assert.equal(optionLevelStock({ ...put, value: 0.92 }), 718.45, "worth double lower down");
  assert.equal(optionLevelStock({ ...put, value: 0.15 }), 722.32, "the option stop higher up");
  assert.equal(optionLevelStock({ ...put, value: 0.46 }), 720.11, "worth what it cost where it was bought");
  // a call mirrors it: the target above, the stop below
  const call = { put: false, strike: 105, spot: 100, paid: 1, years: 7 / 365 };
  assert.ok(optionLevelStock({ ...call, value: 2 }) > 100 && optionLevelStock({ ...call, value: 0.5 }) < 100);
  // summer time: the close is 20:00 UTC
  assert.ok(Math.abs(yearsToExpiry("2026-07-10", Date.UTC(2026, 6, 10, 19) / 1000) * 365 * 24 - 1) < 1e-9);
  assert.equal(yearsToExpiry("", 1), null);
  assert.equal(optionLevelStock({ ...put, paid: 0 , value: 1 }), null);
  assert.equal(optionLevelStock({ ...put, strike: 750, value: 1 }), null, "paid under what it was already worth");
});
