// Bot page open Webull trade -> its chart (2026-12-08, his "When I click the open position take me to the chart
// ... with trade took entry/target/stop loss. I can move SL or target", and "Positive trade make color green and
// red for loss").
import assert from "node:assert/strict";
import test from "node:test";

import { legChartLink, legChartPlan, legRows } from "./webullPractice.js";
import { roiPlanOnArrival } from "./chartRoiCarry.js";

// The MSFT trade in his screenshot: 1 x 487.5 Call, paid 1.08, stock stop 466.03, simulation +$25.
const MSFT = {
  entryId: "e-msft", account: "margin", name: "Margin", ticker: "MSFT", side: "CALL", strike: 487.5, expiry: "2026-12-09",
  status: "open", paid: 1.08, filled: 1, held: 1, sold: 0, qty: 1, stopStock: 466.03, targetStock: null, stopLossPct: 50,
  pl: null, sim: { status: "open", qty: 1, entry: 1.08, pl: 25 },
  levels: { target: 2.16, optionStop: 0.54, stopPct: 50, stopStock: 466.03, trailStop: null, targetHit: false, stopHit: null },
};

test("an open trade links to its chart with its own contract, fill, contracts and stop", () => {
  assert.deepEqual(legChartLink(MSFT), {
    ticker: "MSFT", side: "CALL", expiry: "2026-12-09", strike: 487.5, entry: 1.08, contracts: 1, stop: 466.03, target: null,
    ruleTarget: 2.16, optionStop: 0.54, trailStop: null,
  });
  assert.equal(legChartLink({ ...MSFT, levels: { ...MSFT.levels, trailStop: 1.3 } }).trailStop, 1.3);
  assert.deepEqual([legChartLink({ ...MSFT, levels: null }).ruleTarget, legChartLink({ ...MSFT, levels: null }).optionStop], [null, null]);
  assert.equal(legChartLink({ ...MSFT, targetStock: 480 }).target, 480);
  assert.equal(legChartLink({ ...MSFT, side: "P" }).side, "PUT");
  assert.equal(legChartLink({ ...MSFT, expiry: "20261209" }).expiry, "2026-12-09", "Webull's 8-digit date too");
  assert.equal(legChartLink({ ...MSFT, held: 0, qty: 3, paid: null, status: "buying" }).contracts, 3, "still buying: the order's size");
  assert.equal(legChartLink({ ...MSFT, paid: null, status: "buying" }).entry, null);
});

test("a finished trade or one missing its contract has no chart link", () => {
  assert.equal(legChartLink({ ...MSFT, status: "closed" }), null);
  assert.equal(legChartLink({ ...MSFT, status: "cancelled" }), null);
  assert.equal(legChartLink({ ...MSFT, expiry: "" }), null);
  assert.equal(legChartLink({ ...MSFT, strike: 0 }), null);
  assert.equal(legChartLink({ ...MSFT, ticker: "<b>" }), null);
  assert.equal(legChartLink(null), null);
});

test("the chart's plan becomes that trade; Auto off, ROI on, marked as from the trade", () => {
  const link = legChartLink({ ...MSFT, targetStock: 480 });
  const plan = legChartPlan(undefined, link);
  assert.deepEqual(plan, {
    side: "CALL", auto: false, both: false, expiry: "2026-12-09", strike: 487.5, contracts: 1, hidden: false, fromTrade: true,
    entry: 1.08, stop: 466.03, target: 480, targetKey: "target", tradeExit: { target: 2.16, optionStop: 0.54, trailStop: null },
  });
  assert.equal("tradeExit" in legChartPlan({ tradeExit: { target: 1 } }, { ...link, ruleTarget: null, optionStop: null }), false);
});

test("the same contract keeps the card's own fill point and choices; another contract is replaced", () => {
  const link = legChartLink(MSFT);
  const same = { side: "CALL", expiry: "2026-12-09", strike: 487.5, entry: 1.1, entrySpot: 471.2, show: "both", targetCount: 4, auto: true, hidden: true };
  const kept = legChartPlan(same, link);
  assert.equal(kept.entrySpot, 471.2, "where the stock was at the fill stays");
  assert.equal(kept.show, "both");
  assert.equal(kept.targetCount, 4);
  assert.equal(kept.entry, 1.08, "his Webull fill");
  assert.equal(kept.auto, false);
  assert.equal(kept.hidden, false);
  const other = legChartPlan({ side: "CALL", expiry: "2026-12-12", strike: 500, entry: 2, entrySpot: 470, stop: 460 }, link);
  assert.equal(other.entrySpot, undefined, "another contract's fill point is not reused");
  assert.equal(other.strike, 487.5);
  assert.equal(other.stop, 466.03);
  const noStop = legChartPlan({ ...same, stop: 455 }, { ...link, stop: null });
  assert.equal("stop" in noStop, false, "no stock stop on the trade: the card's auto stop, not an old one");
  assert.equal(legChartPlan(same, null), same, "no link: nothing changes");
});

test("a plan from a trade is not switched to Auto or hidden when the chart comes on screen", () => {
  const plan = legChartPlan(undefined, legChartLink(MSFT));
  assert.equal(roiPlanOnArrival(plan, { on: false, show: "odds", auto: true }, 470), null);
  // An ordinary plan still follows the last choice, as before.
  assert.notEqual(roiPlanOnArrival({ ...plan, fromTrade: false }, { on: false, show: "odds", auto: true }, 470), null);
});

test("the row: simulation result green when up, red when down; open trades carry the chart link", () => {
  const [up] = legRows({ legs: [MSFT] });
  assert.equal(up.simTone, "is-up");
  assert.match(up.sim, /^Simulation: \+\$25\.00\s·\s\+23\.1%$/);
  assert.deepEqual(up.chart, legChartLink(MSFT));
  assert.equal(legRows({ legs: [{ ...MSFT, sim: { ...MSFT.sim, pl: -12 } }] })[0].simTone, "is-down");
  assert.equal(legRows({ legs: [{ ...MSFT, sim: { ...MSFT.sim, pl: 0 } }] })[0].simTone, "");
  assert.equal(legRows({ legs: [{ ...MSFT, sim: null }] })[0].simTone, "");
  assert.equal(legRows({ legs: [{ ...MSFT, status: "closed", pl: 25 }] })[0].chart, null);
});
