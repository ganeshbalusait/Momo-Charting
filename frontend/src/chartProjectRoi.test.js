import test from "node:test";
import assert from "node:assert/strict";
import {
  buildProjectRoi,
  projectRoiChartLines,
  projectRoiOtherPlan,
  projectRoiQuoteSpot,
  projectRoiChainEntry,
  projectRoiChainPrice,
  projectRoiPlanLines,
  projectRoiSwapSide,
  projectRoiExpiries,
  projectRoiFirstLiveExpiry,
  projectRoiOptionValue,
  projectRoiStopStock,
  projectRoiStopAt,
  projectRoiStopDragLimits,
  projectRoiClampStop,
  readProjectRoiPlans,
  writeProjectRoiPlans,
  formatPercent,
  formatDollars,
} from "./chartProjectRoi.js";

const SPOT = 200.4;
const MOVE = 5;
const DAY1 = "2026-11-12";
const DAY2 = "2026-11-13";
const NOW = new Date("2026-11-11T15:00:00Z"); // 10:00 ET, Wednesday
const priceOf = (side, strike) => {
  const intrinsic = side === "CALL" ? Math.max(SPOT - strike, 0) : Math.max(strike - SPOT, 0);
  return Math.round((intrinsic + Math.max(0.1, 2.2 - Math.abs(SPOT - strike) * 0.2)) * 100) / 100;
};
const row = (side, strike, expiry = DAY1, dte = 1) => {
  const mark = priceOf(side, strike);
  return {
    side, strike, expiry, days_to_expiration: dte, mark, bid: mark - 0.05, ask: Math.round((mark + 0.05) * 100) / 100,
    delta: side === "CALL" ? 0.45 : -0.45, gamma: 0.04, open_interest: 500, expected_move: MOVE,
  };
};
const STRIKES = [190, 195, 200, 205, 210, 215];
const ROWS = [
  ...STRIKES.flatMap((strike) => [row("CALL", strike), row("PUT", strike)]),
  ...STRIKES.map((strike) => row("CALL", strike, DAY2, 2)),
];
const WALLS = [{ price: 205, side: "C", title: "9K" }, { price: 195, side: "P", title: "8K" }, { price: 215, side: "CALL", title: "3K" }];

test("expiries are listed nearest first", () => {
  assert.deepEqual(projectRoiExpiries(ROWS, NOW).map((item) => item.expiry), [DAY1, DAY2]);
});

test("auto plan without a 0.20-delta contract: full-move target, strike from the wall nearest the exit, entry at the chain price", () => {
  const result = buildProjectRoi({ now: NOW, rows: ROWS, spot: SPOT, walls: WALLS, defaultExpiry: DAY1, expiryExpectedMoves: { [DAY1]: MOVE } });
  assert.equal(result.ready, true);
  assert.equal(result.expiry, DAY1);
  assert.equal(result.target, 205.4);
  assert.equal(result.strike, 205);
  assert.equal(result.strikeReason, "strike from 205C 9K wall — the OI / level nearest your exit");
  // Entry = the chain price (bid/ask middle), the same number the Options chain shows.
  const mid205 = Math.round(((row("CALL", 205).bid + row("CALL", 205).ask) / 2) * 100) / 100;
  assert.equal(result.entry, mid205);
  assert.equal(result.entryTyped, false);
  assert.deepEqual(result.ladder.map((item) => item.strike), [200, 205, 210, 215]);
  assert.ok(result.roiPercent > 0, "a call that reaches the full move gains");
  assert.ok(result.stopStock < SPOT, "a call stop sits below spot");
  assert.equal(result.stopPremium, Math.round(mid205 * 50) / 100);
});

test("puts mirror: target below spot, wall below spot, stop above spot", () => {
  const result = buildProjectRoi({ now: NOW, rows: ROWS, spot: SPOT, walls: WALLS, defaultExpiry: DAY1, plan: { side: "PUT" } });
  assert.equal(result.target, 195.4);
  assert.equal(result.strike, 195);
  assert.ok(result.stopStock > SPOT);
  assert.equal(result.sideLetter, "P");
});

test("without walls the first OTM strike is picked", () => {
  const result = buildProjectRoi({ now: NOW, rows: ROWS, spot: SPOT, defaultExpiry: DAY1 });
  assert.equal(result.strike, 205);
  assert.equal(result.strikeReason, "first OTM strike");
});

test("typed fill, target, strike and contracts are kept", () => {
  const result = buildProjectRoi({
    now: NOW, rows: ROWS, spot: SPOT, walls: WALLS, defaultExpiry: DAY1,
    plan: { strike: 210, entry: 0.5, target: 212, contracts: 3, entrySpot: 199.9 },
  });
  assert.equal(result.strike, 210);
  assert.equal(result.strikeReason, "your pick");
  assert.equal(result.entry, 0.5);
  assert.equal(result.entryTyped, true);
  assert.equal(result.target, 212);
  assert.equal(result.contracts, 3);
  assert.equal(result.entrySpot, 199.9);
  // value at 212 is at least intrinsic 2.00 -> ROI >= 300%, profit 3 contracts
  assert.ok(result.projectedValue >= 2);
  assert.equal(result.profit, Math.round((result.projectedValue - 0.5) * 300 * 100) / 100);
  assert.equal(result.stopLoss, -75);
});

test("an expiry that is not in the chain falls back to the nearest one", () => {
  const result = buildProjectRoi({ now: NOW, rows: ROWS, spot: SPOT, plan: { expiry: "2030-01-01" } });
  assert.equal(result.expiry, DAY1);
  const later = buildProjectRoi({ now: NOW, rows: ROWS, spot: SPOT, plan: { expiry: DAY2 } });
  assert.equal(later.expiry, DAY2);
});

test("empty chain is not ready and draws no lines", () => {
  const result = buildProjectRoi({ rows: [], spot: SPOT });
  assert.equal(result.ready, false);
  assert.deepEqual(projectRoiChartLines(result), []);
});

test("option value: delta-gamma path, intrinsic floor, one-cent floor", () => {
  // +5 move, delta .5, gamma .04: end delta .7, gain .6*5 = 3
  assert.equal(projectRoiOptionValue({ side: "CALL", spot: 100, price: 1, delta: 0.5, gamma: 0.04, strike: 102, target: 105 }), 4);
  // intrinsic beats a tiny model value
  assert.equal(projectRoiOptionValue({ side: "CALL", spot: 100, price: 0.1, delta: 0.01, gamma: 0, strike: 95, target: 110 }), 15);
  // a big adverse move floors at a cent
  assert.equal(projectRoiOptionValue({ side: "PUT", spot: 100, price: 0.5, delta: -0.4, gamma: 0.01, strike: 98, target: 110 }), 0.01);
});

test("stop stock: where the contract is worth half; already below gives spot", () => {
  const stop = projectRoiStopStock({ side: "CALL", spot: 100, price: 1, delta: 0.5, gamma: 0, strike: 101, stopPremium: 0.5 });
  assert.equal(stop, 99);
  assert.equal(projectRoiStopStock({ side: "CALL", spot: 100, price: 0.4, delta: 0.5, gamma: 0, strike: 101, stopPremium: 0.5 }), 100);
  assert.equal(projectRoiStopStock({ side: "PUT", spot: 100, price: 1, delta: -0.5, gamma: 0, strike: 99, stopPremium: 0.5 }), 101);
});

test("chart lines carry the entry, target and stop labels", () => {
  const result = buildProjectRoi({ now: NOW, rows: ROWS, spot: SPOT, walls: WALLS, defaultExpiry: DAY1, plan: { entrySpot: 200.1 } });
  const lines = projectRoiChartLines(result);
  // Three targets: half the move (202.90), the full move (205.40), and the
  // biggest-OI strike past the move within two moves (210).
  assert.deepEqual(lines.map((line) => line.key), ["entry", "t1", "target", "t3", "stop"]);
  assert.deepEqual(result.targets.map((level) => [level.label, level.stock]), [["T1", 202.9], ["T2", 205.4], ["T3", 210]]);
  // No fill typed: the entry is the live chain price, so the Entry line is the
  // live stock price (200.40), not the 200.10 the plan was made at.
  assert.equal(lines[0].price, SPOT);
  assert.match(lines[0].title, /^Entry 200\.40 {2}205C \$\d+\.\d\d$/);
  // Target and stop boxes carry the contract price to type into the broker:
  // the projected price at each target, and half the entry at the stop.
  assert.match(lines[1].title, /^T1 202\.90 {2}[+−]\d+% {2}205C \$\d+\.\d\d$/);
  assert.match(lines[2].title, /^T2 205\.40 {2}[+−]\d+% {2}205C \$\d+\.\d\d$/);
  assert.ok(lines[2].title.endsWith(`$${result.projectedValue.toFixed(2)}`));
  assert.match(lines[3].title, /^T3 210\.00 {2}[+−]\d+% {2}205C \$\d+\.\d\d$/);
  const values = result.targets.map((level) => level.value);
  assert.ok(values[0] < values[1] && values[1] < values[2], "a farther call target is worth more");
  assert.match(lines[4].title, /^Stop \d+\.\d\d {2}−50% {2}205C \$\d+\.\d\d$/);
  assert.ok(lines[4].title.endsWith(`$${result.stopPremium.toFixed(2)}`));
  assert.equal(result.stopPremium, Math.round(result.entry * 50) / 100);
});

test("puts get three targets below spot, nearest first; a dragged target equal to T1 shows once", () => {
  const put = buildProjectRoi({ now: NOW, rows: ROWS, spot: SPOT, walls: WALLS, defaultExpiry: DAY1, plan: { side: "PUT" } });
  assert.deepEqual(put.targets.map((level) => level.stock), [197.9, 195.4, 195]); // 190 is past two moves (190.4); 195 is the OI level past the move
  assert.deepEqual(put.targets.map((level) => level.label), ["T1", "T2", "T3"]);
  const dragged = buildProjectRoi({ now: NOW, rows: ROWS, spot: SPOT, walls: WALLS, defaultExpiry: DAY1, plan: { target: 202.9 } });
  // Two distinct levels, three wanted: the first runner fills the third slot.
  assert.deepEqual(dragged.targets.map((level) => level.stock), [202.9, 210, 212.5]);
  // A target dragged past the OI level becomes T3, the OI level T2.
  const far = buildProjectRoi({ now: NOW, rows: ROWS, spot: SPOT, walls: WALLS, defaultExpiry: DAY1, plan: { target: 212 } });
  assert.deepEqual(far.targets.map((level) => [level.label, level.key, level.stock]), [["T1", "t1", 202.9], ["T2", "t3", 210], ["T3", "target", 212]]);
});

test("formatters and saved plans", () => {
  assert.equal(formatPercent(497.4), "+497%");
  assert.equal(formatPercent(-50), "−50%");
  assert.equal(formatDollars(1104.2), "+$1,104");
  assert.equal(formatDollars(-10), "−$10");
  const memory = new Map();
  const storage = { getItem: (key) => memory.get(key) ?? null, setItem: (key, value) => memory.set(key, value) };
  writeProjectRoiPlans({ QQQ: { strike: 695 } }, storage);
  assert.deepEqual(readProjectRoiPlans(storage), { QQQ: { strike: 695 } });
  assert.deepEqual(readProjectRoiPlans({ getItem: () => "not json" }), {});
  assert.deepEqual(readProjectRoiPlans({ getItem: () => { throw new Error("blocked"); } }), {});
  writeProjectRoiPlans({}, { setItem: () => { throw new Error("full"); } });
});

test("an expired 0DTE is never offered after the close", () => {
  assert.equal(projectRoiFirstLiveExpiry(new Date("2026-11-11T20:00:00Z")), "2026-11-11"); // 15:00 ET
  assert.equal(projectRoiFirstLiveExpiry(new Date("2026-11-11T21:20:00Z")), "2026-11-12"); // 16:20 ET
  assert.equal(projectRoiFirstLiveExpiry(new Date("2026-11-30T23:30:00Z")), "2026-12-01"); // month end, 18:30 ET
  const today = [row("CALL", 205, "2026-11-11", 0), ...ROWS];
  assert.deepEqual(projectRoiExpiries(today, new Date("2026-11-11T19:00:00Z")).map((item) => item.expiry), ["2026-11-11", DAY1, DAY2]);
  const after = buildProjectRoi({ now: new Date("2026-11-11T23:00:00Z"), rows: today, spot: SPOT, defaultExpiry: "2026-11-11" });
  assert.equal(after.expiry, DAY1);
  assert.deepEqual(after.expiries.map((item) => item.expiry), [DAY1, DAY2]);
});

test("both sides: switching Call <-> Put keeps each side's strike, fill and target", () => {
  const plan = { side: "CALL", both: true, strike: 210, entry: 0.9, target: 207, contracts: 2, entrySpot: 200.4 };
  const put = projectRoiSwapSide(plan, "PUT");
  assert.equal(put.side, "PUT");
  assert.deepEqual([put.strike, put.entry, put.target], [null, null, null], "the put side starts on live values");
  assert.deepEqual(put.other, { strike: 210, entry: 0.9, target: 207, stop: null });
  assert.equal(put.contracts, 2);
  assert.equal(put.both, true);
  const back = projectRoiSwapSide({ ...put, strike: 195, entry: 1.5 }, "CALL");
  assert.deepEqual([back.side, back.strike, back.entry, back.target], ["CALL", 210, 0.9, 207]);
  assert.deepEqual(back.other, { strike: 195, entry: 1.5, target: null, stop: null });
  assert.equal(projectRoiSwapSide(plan, "CALL"), plan, "same side is a no-op");
  const other = projectRoiOtherPlan(back);
  assert.deepEqual([other.side, other.strike, other.entry], ["PUT", 195, 1.5]);
  assert.equal(other.other, undefined);
});

test("both sides on the chart: one Entry naming both contracts, call targets up, put targets down", () => {
  const plan = { side: "CALL", both: true, entrySpot: 200.4 };
  const call = buildProjectRoi({ now: NOW, rows: ROWS, spot: SPOT, walls: WALLS, defaultExpiry: DAY1, plan });
  const put = buildProjectRoi({ now: NOW, rows: ROWS, spot: SPOT, walls: WALLS, defaultExpiry: DAY1, plan: projectRoiOtherPlan(plan) });
  const lines = projectRoiPlanLines(call, put);
  assert.deepEqual(lines.map((line) => line.key), ["entry", "c-t1", "c-target", "c-t3", "c-stop", "p-t1", "p-target", "p-t3", "p-stop"]);
  assert.match(lines[0].title, /^Entry 200\.40 {2}205C \$\d+\.\d\d · 195P \$\d+\.\d\d$/);
  const byKey = Object.fromEntries(lines.map((line) => [line.key, line]));
  ["c-t1", "c-target", "c-t3"].forEach((key) => assert.ok(byKey[key].price > SPOT && / 205C \$/.test(byKey[key].title), key));
  ["p-t1", "p-target", "p-t3"].forEach((key) => assert.ok(byKey[key].price < SPOT && / 195P \$/.test(byKey[key].title), key));
  assert.ok(byKey["c-stop"].price < SPOT && byKey["p-stop"].price > SPOT, "each stop is on its losing side");
  // The put side's order does not change which is primary.
  assert.deepEqual(projectRoiPlanLines(put, call).map((line) => line.key), lines.map((line) => line.key));
  // One side only, or no second side: the single-side keys.
  assert.deepEqual(projectRoiPlanLines(call, null).map((line) => line.key), ["entry", "t1", "target", "t3", "stop"]);
});

test("quotes from the close: the stock the quotes imply drives the value, and the card warns", () => {
  // The fixture prices every contract around spot 200.40: parity agrees.
  assert.ok(Math.abs(projectRoiQuoteSpot({ rows: ROWS, expiry: DAY1, spot: SPOT }) - SPOT) < 0.5);
  const calm = buildProjectRoi({ now: NOW, rows: ROWS, spot: SPOT, defaultExpiry: DAY1 });
  assert.equal(calm.quoteMismatch, false);
  // Overnight the live price drops 6% but the quotes still belong to 200.40.
  const dropped = SPOT * 0.94;
  const stale = buildProjectRoi({ now: NOW, rows: ROWS, spot: dropped, defaultExpiry: DAY1 });
  assert.equal(stale.quoteMismatch, true);
  assert.ok(Math.abs(stale.quoteSpot - SPOT) < 0.5);
  // Each target is valued from the stock price the quote belongs to (not the
  // live price): the quote is a snapshot of that moment. The entry itself is
  // stale, which is why the card warns instead of pretending the % is real.
  const put = buildProjectRoi({ now: NOW, rows: ROWS, spot: dropped, defaultExpiry: DAY1, plan: { side: "PUT" } });
  const row = ROWS.find((item) => item.side === "PUT" && item.strike === put.strike && item.expiry === put.expiry);
  put.targets.forEach((level) => {
    assert.equal(level.value, projectRoiOptionValue({
      side: "PUT", spot: put.quoteSpot, price: row.mark, delta: row.delta, gamma: row.gamma, strike: row.strike, target: level.stock,
    }));
  });
  assert.match(projectRoiChartLines(stale)[0].title, /⚠ quotes old$/);
  assert.doesNotMatch(projectRoiChartLines(calm)[0].title, /quotes old/);
  assert.equal(projectRoiQuoteSpot({ rows: ROWS.filter((row) => row.side === "CALL"), expiry: DAY1, spot: SPOT }), 0, "no puts: no parity");
});

test("the result carries the live spot the card's stale-quote warning prints", () => {
  const stale = buildProjectRoi({ now: NOW, rows: ROWS, spot: SPOT * 0.94, defaultExpiry: DAY1 });
  assert.equal(stale.spot, Math.round(SPOT * 0.94 * 100) / 100);
  assert.equal(typeof stale.quoteSpot.toFixed, "function");
});

test("target switch 1-6: default 3, runners T4-T6 past T3", () => {
  const plan = { entrySpot: 200.4 };
  const build = (extra = {}) => buildProjectRoi({ now: NOW, rows: ROWS, spot: SPOT, walls: WALLS, defaultExpiry: DAY1, plan: { ...plan, ...extra } });
  const three = build();
  assert.equal(three.targetCount, 3, "default is three targets");
  assert.deepEqual(three.targets.map((level) => level.stock), [202.9, 205.4, 210]);
  assert.deepEqual(build({ targetCount: 1 }).targets.map((level) => [level.label, level.stock]), [["T1", 202.9]]);
  assert.deepEqual(build({ targetCount: 2 }).targets.map((level) => level.label), ["T1", "T2"]);
  // T3 is the OI level at 210. Runners: 2x the move (210.40) is only 0.40
  // past T3, so T4 = T3 + half a move = 212.50; 2.5x (212.90) is only 0.40
  // past T4, so T5 = 215; 3x (215.40) likewise, so T6 = 217.50.
  const six = build({ targetCount: 6 });
  assert.equal(six.targetCount, 6);
  assert.deepEqual(six.targets.map((level) => [level.label, level.key, level.stock]), [
    ["T1", "t1", 202.9], ["T2", "target", 205.4], ["T3", "t3", 210],
    ["T4", "t4", 212.5], ["T5", "t5", 215], ["T6", "t6", 217.5],
  ]);
  const values = six.targets.map((level) => level.value);
  assert.ok(values.every((value, index) => !index || value > values[index - 1]), "each farther call target pays more");
  assert.deepEqual(projectRoiChartLines(six).map((line) => line.key), ["entry", "t1", "target", "t3", "t4", "t5", "t6", "stop"]);
  assert.match(projectRoiChartLines(six)[6].title, /^T6 217\.50 {2}\+\d+% {2}205C \$\d+\.\d\d$/);
  assert.deepEqual(build({ targetCount: 5 }).targets.map((level) => level.label), ["T1", "T2", "T3", "T4", "T5"]);
  assert.equal(build({ targetCount: 9 }).targetCount, 6, "capped at six");
  assert.equal(build({ targetCount: 0 }).targetCount, 3, "nonsense falls back to three");
  // Puts: runners below T3 (195). 2x = 190.40, 2.5x = 187.90, 3x = 185.40.
  const put = build({ side: "PUT", targetCount: 6 });
  assert.deepEqual(put.targets.map((level) => level.stock), [197.9, 195.4, 195, 190.4, 187.9, 185.4]);
});

test("the chart picks the same ENTRY as the Options chain: OTM, delta just under 0.20, bid/ask middle", () => {
  // CRM-like chain: calls 217.5-227.5, deltas falling with the strike.
  const crm = [
    [217.5, 0.53, 3.10, 3.26], [220, 0.40, 1.95, 2.07], [222.5, 0.27, 1.15, 1.23],
    [225, 0.17, 0.63, 0.71], [227.5, 0.10, 0.31, 0.37],
  ].map(([strike, delta, bid, ask]) => ({ side: "CALL", strike, expiry: DAY1, days_to_expiration: 1, bid, ask, mark: (bid + ask) / 2, delta, gamma: 0.03, open_interest: 300, expected_move: 5.5 }));
  const puts = [
    [215, -0.34, 0.33, 0.37], [212.5, -0.24, 0.22, 0.26], [210, -0.16, 0.14, 0.18], [207.5, -0.09, 0.08, 0.12],
  ].map(([strike, delta, bid, ask]) => ({ side: "PUT", strike, expiry: DAY1, days_to_expiration: 1, bid, ask, mark: (bid + ask) / 2, delta, gamma: 0.03, open_interest: 300, expected_move: 5.5 }));
  const rows = [...crm, ...puts];
  assert.deepEqual(projectRoiChainEntry({ rows, spot: 217.3, side: "CALL", expiry: DAY1 }), { strike: 225, price: 0.67, delta: 0.17 });
  assert.deepEqual(projectRoiChainEntry({ rows, spot: 217.3, side: "PUT", expiry: DAY1 }), { strike: 210, price: 0.16, delta: 0.16 });
  const call = buildProjectRoi({ now: NOW, rows, spot: 217.3, walls: [{ price: 222.5, side: "C", title: "188" }], defaultExpiry: DAY1 });
  assert.equal(call.strike, 225, "the chain ENTRY beats the wall rule");
  assert.equal(call.entry, 0.67);
  assert.match(call.strikeReason, /chain ENTRY/);
  assert.ok(call.ladder.some((item) => item.strike === 225), "the ENTRY strike is in the ladder even past the move");
  // A typed strike or fill still wins.
  const typed = buildProjectRoi({ now: NOW, rows, spot: 217.3, defaultExpiry: DAY1, plan: { strike: 222.5, entry: 1.1 } });
  assert.deepEqual([typed.strike, typed.entry, typed.strikeReason], [222.5, 1.1, "your pick"]);
  // The server's own ENTRY mark, when the chain carries one, is used as-is.
  const marked = rows.map((item) => (item.side === "CALL" && item.strike === 227.5
    ? { ...item, roiEstimate: { kind: "entry", source: "chain-mark", entryStrike: 227.5, entryPrice: 0.33, entryDelta: 0.1 } } : item));
  assert.deepEqual(projectRoiChainEntry({ rows: marked, spot: 217.3, side: "CALL", expiry: DAY1 }), { strike: 227.5, price: 0.33, delta: 0.1 });
  assert.equal(projectRoiChainPrice({ bid: 0, ask: 0, mark: 0, last: 0.4 }), 0.4);
});

test("the stop is never on the wrong side of the entry (SPY 2026-11-12: stop drew above entry)", () => {
  // Plan made at 198.00, stock has since risen to 200.40.
  const old = { createdAt: 1, entrySpot: 198 };
  for (const side of ["CALL", "PUT"]) {
    const live = buildProjectRoi({ now: NOW, rows: ROWS, spot: SPOT, walls: WALLS, defaultExpiry: DAY1, plan: { ...old, side } });
    assert.equal(live.entrySpot, SPOT, `${side}: with no fill typed the entry follows the live price`);
    if (side === "CALL") assert.ok(live.stopStock < live.entrySpot, `call stop ${live.stopStock} above entry ${live.entrySpot}`);
    else assert.ok(live.stopStock > live.entrySpot, `put stop ${live.stopStock} below entry ${live.entrySpot}`);
    // A typed fill keeps the stock price it was typed at, and the stop is
    // measured from that same point with the fill price.
    const filled = buildProjectRoi({ now: NOW, rows: ROWS, spot: SPOT, walls: WALLS, defaultExpiry: DAY1, plan: { ...old, side, entry: 1.2 } });
    assert.equal(filled.entrySpot, 198);
    if (side === "CALL") assert.ok(filled.stopStock < 198, `call stop ${filled.stopStock} above the fill's 198`);
    else assert.ok(filled.stopStock > 198, `put stop ${filled.stopStock} below the fill's 198`);
    const lines = projectRoiChartLines(filled);
    const entryLine = lines.find((line) => line.key === "entry");
    const stopLine = lines.find((line) => line.key === "stop");
    assert.ok(side === "CALL" ? stopLine.price < entryLine.price : stopLine.price > entryLine.price, `${side} stop line on the wrong side`);
  }
});

test("quotes from the close: the stop is still on the losing side of the Entry line (QBTS 2026-12-03)", () => {
  // Ganesh, premarket: "In auto, see the stop loss should be above the entry?" QBTS was up 7.8% (10.10) while the
  // option quotes still belonged to the close (~9.38); the 8.5P stop was measured from 9.38 (9.70) and drew BELOW the
  // Entry line at 10.10. The move that halves the contract is now measured from the Entry line.
  for (const moved of [1.078, 0.94]) {
    const live = Math.round(SPOT * moved * 100) / 100;
    for (const side of ["CALL", "PUT"]) {
      const result = buildProjectRoi({ now: NOW, rows: ROWS, spot: live, walls: WALLS, defaultExpiry: DAY1, plan: { side } });
      assert.equal(result.quoteMismatch, true, `${side} ${moved}: the quotes are stale`);
      assert.equal(result.entrySpot, live);
      assert.ok(result.stopStock > 0, `${side} ${moved}: a stop`);
      if (side === "CALL") assert.ok(result.stopStock < result.entrySpot, `${moved}: call stop ${result.stopStock} not below entry ${result.entrySpot}`);
      else assert.ok(result.stopStock > result.entrySpot, `${moved}: put stop ${result.stopStock} not above entry ${result.entrySpot}`);
      // Same distance as the option model gives from the quote's own stock price.
      const row = ROWS.find((item) => item.side === side && item.strike === result.strike && item.expiry === result.expiry);
      const fromQuote = projectRoiStopStock({ side, spot: result.quoteSpot, price: result.entry, delta: row.delta, gamma: row.gamma, strike: row.strike, stopPremium: result.stopPremium });
      assert.ok(Math.abs((result.stopStock - result.entrySpot) - (fromQuote - result.quoteSpot)) < 0.011, `${side} ${moved}: same adverse move`);
      const lines = projectRoiChartLines(result);
      const entryLine = lines.find((line) => line.key === "entry");
      const stopLine = lines.find((line) => line.key === "stop");
      assert.ok(side === "CALL" ? stopLine.price < entryLine.price : stopLine.price > entryLine.price, `${side} ${moved}: stop line on the wrong side`);
    }
  }
});

// 2026-12-03 Ganesh (IBM put chart): "270 is the next target in puts" ... "Use this reference [C/P Levels] for calls and
// puts for targets". The targets are the C/P Levels strikes past the stock in the trade's direction, nearest first,
// from a quarter of the expected move out to 4 expected moves; the old levels only fill when there are too few.
const LEVELS = [
  { side: "CALL", strike: 200.5, liquidity_labels: ["HIGH VOL"] },          // 0.10 away: under a quarter move
  { side: "CALL", strike: 205, liquidity_labels: ["OI WALL", "HIGH VOL"] },
  { side: "CALL", strike: 210, liquidity_labels: [] },
  { side: "CALL", strike: 215, liquidity_labels: ["HIGH OI"] },
  { side: "CALL", strike: 230, liquidity_labels: [] },                      // past 4 moves (220.40)
  { side: "PUT", strike: 197.5, liquidity_labels: ["OI WALL"] },
  { side: "PUT", strike: 195, liquidity_labels: [] },
  { side: "PUT", strike: 150, liquidity_labels: ["HIGH OI"] },              // the far 0-delta junk
  { side: "PUT", strike: 202.5, liquidity_labels: [] },                     // above the stock: never a put target
];

test("C/P Levels targets: past the stock, nearest first, a quarter move to four moves out", async () => {
  const { projectRoiLevelTargets } = await import("./chartProjectRoi.js");
  assert.deepEqual(projectRoiLevelTargets({ levelRows: LEVELS, side: "CALL", spot: SPOT, expectedMove: MOVE }),
    [{ stock: 205, reason: "C/P Levels OI WALL · HIGH VOL" }, { stock: 210, reason: "C/P Levels" }, { stock: 215, reason: "C/P Levels HIGH OI" }]);
  assert.deepEqual(projectRoiLevelTargets({ levelRows: LEVELS, side: "PUT", spot: SPOT, expectedMove: MOVE }).map((l) => l.stock), [197.5, 195]);
  assert.deepEqual(projectRoiLevelTargets({ levelRows: LEVELS, side: "CALL", spot: SPOT, expectedMove: 0 }), [], "no move, no reach");
  assert.deepEqual(projectRoiLevelTargets({ levelRows: null, side: "CALL", spot: SPOT, expectedMove: MOVE }), []);
});

test("the chart's targets are the C/P Levels; the old levels only fill when there are too few", () => {
  const call = buildProjectRoi({ now: NOW, rows: ROWS, spot: SPOT, walls: WALLS, levelRows: LEVELS, defaultExpiry: DAY1, plan: { entrySpot: SPOT } });
  assert.deepEqual(call.targets.map((l) => [l.label, l.stock, l.reason]),
    [["T1", 205, "C/P Levels OI WALL · HIGH VOL"], ["T2", 210, "C/P Levels"], ["T3", 215, "C/P Levels HIGH OI"]]);
  // Two put levels, three wanted: the nearest of the old levels past them fills T3 (197.90 half move sits between).
  const put = buildProjectRoi({ now: NOW, rows: ROWS, spot: SPOT, walls: WALLS, levelRows: LEVELS, defaultExpiry: DAY1, plan: { side: "PUT" } });
  assert.deepEqual(put.targets.map((l) => l.stock), [197.9, 197.5, 195]);
  const six = buildProjectRoi({ now: NOW, rows: ROWS, spot: SPOT, walls: WALLS, levelRows: LEVELS, defaultExpiry: DAY1, plan: { targetCount: 6 } });
  assert.deepEqual(six.targets.map((l) => l.stock), [202.9, 205, 205.4, 210, 215, 217.5]);
  // a typed target is always one of them
  const typed = buildProjectRoi({ now: NOW, rows: ROWS, spot: SPOT, walls: WALLS, levelRows: LEVELS, defaultExpiry: DAY1, plan: { target: 207 } });
  assert.deepEqual(typed.targets.map((l) => l.stock), [205, 207, 210]);
  // no C/P Levels: exactly the old three
  const old = buildProjectRoi({ now: NOW, rows: ROWS, spot: SPOT, walls: WALLS, defaultExpiry: DAY1 });
  assert.deepEqual(old.targets.map((l) => l.stock), [202.9, 205.4, 210]);
});

// 2026-12-06, Ganesh (SPY 735C, -50% stop 720.37 just above the 720 43.8K OI level): "Auto set SL next high oi ... set
// SL 0.5 below here 719.5". The stop now sits 0.5 past the first high-OI level at or beyond the -50% point (below it
// for a call, above it for a put), never tighter than -50%. A weak level is not a high-OI level. A level so far that
// the stop would lose more than OI_STOP_MAX_LOSS keeps the -50% stop.
const halfStopOf = (side) => buildProjectRoi({ now: NOW, rows: ROWS, spot: SPOT, walls: [], defaultExpiry: DAY1, plan: { side, entry: 1.2, entrySpot: SPOT } });

test("OI stop: a call stop goes 0.5 under the first high-OI level past the -50% point", () => {
  const half = halfStopOf("CALL");
  assert.equal(half.stopPct, -50);
  assert.equal(half.stopWall, null);
  const level = Math.round((half.stopStock - 0.2) * 100) / 100;   // like 720 under the 720.37 stop
  const walls = [{ price: level, side: "P", openInterest: 43800, title: "43.8K 12/18", strength: "strong" }];
  const result = buildProjectRoi({ now: NOW, rows: ROWS, spot: SPOT, walls, defaultExpiry: DAY1, plan: { side: "CALL", entry: 1.2, entrySpot: SPOT, strike: half.strike } });
  assert.equal(result.stopStock, Math.round((level - 0.5) * 100) / 100);
  assert.deepEqual(result.stopWall, { price: level, openInterest: 43800, title: "43.8K 12/18" });
  assert.ok(result.stopPct < -50 && result.stopPct >= -75, `loss ${result.stopPct}%`);
  assert.equal(result.stopPremium, Math.floor(1.2 * (100 + result.stopPct) + 1e-6) / 100);   // whole cents down, as the robot
  assert.ok(result.stopValue > 0 && result.stopPremium <= result.stopValue + 1e-9, `value ${result.stopValue} at the stop`);
  assert.equal(result.stopLoss, Math.round(-(1.2 - result.stopPremium) * 100 * result.contracts * 100) / 100);
  const stopLine = projectRoiChartLines(result).find((line) => line.key === "stop");
  assert.equal(stopLine.price, result.stopStock);
  assert.equal(stopLine.title, `Stop ${result.stopStock.toFixed(2)}  −${-result.stopPct}%  ${result.strike}C $${result.stopPremium.toFixed(2)}  0.5 under ${level.toFixed(2)} OI`);
});

test("OI stop: a level closer than the -50% point is passed over for the next one beyond it", () => {
  const half = halfStopOf("CALL");
  const near = Math.round((half.stopStock + 0.6) * 100) / 100;   // stop would be tighter than -50%
  const past = Math.round((half.stopStock - 0.1) * 100) / 100;
  const walls = [{ price: near, side: "P", openInterest: 90000, strength: "strong" }, { price: past, side: "P", openInterest: 20000, strength: "moderate" }];
  const result = buildProjectRoi({ now: NOW, rows: ROWS, spot: SPOT, walls, defaultExpiry: DAY1, plan: { side: "CALL", entry: 1.2, entrySpot: SPOT, strike: half.strike } });
  assert.equal(result.stopWall.price, past);
  assert.equal(result.stopStock, Math.round((past - 0.5) * 100) / 100);
});

test("OI stop: a weak level, or one too far (over 75% lost), keeps the -50% stop", () => {
  const half = halfStopOf("CALL");
  const weak = [{ price: Math.round((half.stopStock - 0.2) * 100) / 100, side: "P", openInterest: 900, strength: "weak" }];
  const far = [{ price: Math.round((half.stopStock - 6) * 100) / 100, side: "P", openInterest: 80000, strength: "strong" }];
  for (const walls of [weak, far]) {
    const result = buildProjectRoi({ now: NOW, rows: ROWS, spot: SPOT, walls, defaultExpiry: DAY1, plan: { side: "CALL", entry: 1.2, entrySpot: SPOT, strike: half.strike } });
    assert.equal(result.stopStock, half.stopStock);
    assert.equal(result.stopPct, -50);
    assert.equal(result.stopWall, null);
    assert.match(projectRoiChartLines(result).find((line) => line.key === "stop").title, /^Stop \d+\.\d\d {2}−50% {2}\d+C \$\d+\.\d\d$/);
  }
});

test("OI stop: puts mirror, 0.5 over the first high-OI level above the -50% point", () => {
  const half = halfStopOf("PUT");
  const level = Math.round((half.stopStock + 0.2) * 100) / 100;
  const walls = [{ price: level, side: "C", openInterest: 30000, strength: "strong" }];
  const result = buildProjectRoi({ now: NOW, rows: ROWS, spot: SPOT, walls, defaultExpiry: DAY1, plan: { side: "PUT", entry: 1.2, entrySpot: SPOT, strike: half.strike } });
  assert.equal(result.stopStock, Math.round((level + 0.5) * 100) / 100);
  assert.ok(result.stopStock > SPOT);
  assert.ok(result.stopPct < -50 && result.stopPct >= -75);
  assert.match(projectRoiChartLines(result).find((line) => line.key === "stop").title, / 0\.5 over \d+\.\d\d OI$/);
});

// 2026-12-06 review: a level up to 0.5 on the near side of the -50% point is NOT beyond it. Before the fix it was
// picked (its stop, level - 0.5, is past the -50% point) and won as the highest, so the stop landed right on the big
// level (720.5 picked -> stop 720.00 on the 43.8K 720 level, instead of 719.50).
test("OI stop: a level inside the 0.5 band before the -50% point is not picked", () => {
  for (const side of ["CALL", "PUT"]) {
    const half = halfStopOf(side);
    const sign = side === "CALL" ? 1 : -1;
    const inside = Math.round((half.stopStock + sign * 0.3) * 100) / 100;   // like 720.5 over the 720.37 stop
    const past = Math.round((half.stopStock - sign * 0.2) * 100) / 100;     // like 720
    const walls = [{ price: inside, side: "C", openInterest: 90000, strength: "strong" }, { price: past, side: "P", openInterest: 43800, strength: "strong" }];
    const result = buildProjectRoi({ now: NOW, rows: ROWS, spot: SPOT, walls, defaultExpiry: DAY1, plan: { side, entry: 1.2, entrySpot: SPOT, strike: half.strike } });
    assert.equal(result.stopWall?.price, past, `${side}: ${JSON.stringify(result.stopWall)}`);
    assert.equal(result.stopStock, Math.round((past - sign * 0.5) * 100) / 100);
  }
});

// 2026-12-06 review: with no typed fill the entry is the bid/ask middle, which can sit over the mark the stock model
// prices from. The OI stop's loss is measured against the entry (what the robot pays), so the robot's option stop
// (entry x (1 - loss)) never sells before the stock reaches the OI stop.
test("OI stop: with a live entry over the mark, the robot's option stop is not above the option's value at the stop", () => {
  const isIt = (item) => item.side === "CALL" && item.strike === 200 && item.expiry === DAY1;
  const wide = ROWS.map((item) => (isIt(item) ? { ...item, ask: Math.round((item.mark + 0.6) * 100) / 100 } : item));
  const live = wide.find(isIt);
  const half = buildProjectRoi({ now: NOW, rows: wide, spot: SPOT, walls: [], defaultExpiry: DAY1, plan: { side: "CALL", strike: 200 } });
  assert.ok(half.entry > live.mark, `entry ${half.entry} over mark ${live.mark}`);
  const level = Math.round((half.stopStock - 0.2) * 100) / 100;
  const walls = [{ price: level, side: "P", openInterest: 43800, strength: "strong" }];
  const result = buildProjectRoi({ now: NOW, rows: wide, spot: SPOT, walls, defaultExpiry: DAY1, plan: { side: "CALL", strike: 200 } });
  assert.equal(result.entryTyped, false);
  assert.ok(result.stopWall, "the OI stop applies");
  const there = projectRoiOptionValue({ side: "CALL", spot: SPOT, price: live.mark, delta: live.delta, gamma: live.gamma, strike: 200, target: result.stopStock });
  assert.ok(result.stopPremium <= there + 0.01, `option stop $${result.stopPremium} vs value $${there} at ${result.stopStock}`);
});

// 2026-12-06 2nd review: the -50% stop has no OI value to carry.
test("OI stop: the -50% stop carries no stopValue", () => {
  assert.equal(halfStopOf("CALL").stopValue, null);
});

// 2026-12-06 drag the Stop (Ganesh: "HOLD the SL to move above or below"): plan.stop is his stock stop. It is priced
// with the same option model and frame as the OI stop, may be tighter than -50%, never past the 75% loss point, and
// always on the losing side of the Entry line; a saved stop that is no longer valid falls back to the auto stop.
const manualOf = (side, stop, extra = {}) => buildProjectRoi({ now: NOW, rows: ROWS, spot: SPOT, walls: [], defaultExpiry: DAY1, plan: { side, entry: 1.2, entrySpot: SPOT, stop, ...extra } });

test("drag stop: a call stop tighter than -50% is priced with the option model and labelled your stop", () => {
  const half = halfStopOf("CALL");
  const stop = Math.round((half.stopStock + 0.4) * 100) / 100;
  const result = manualOf("CALL", stop, { strike: half.strike });
  assert.equal(result.stopManual, true);
  assert.equal(result.stopInvalid, false);
  assert.equal(result.stopStock, stop);
  assert.equal(result.stopWall, null);
  assert.equal(result.autoStopStock, half.stopStock);
  assert.equal(result.autoStopPct, -50);
  const value = projectRoiOptionValue({ side: "CALL", spot: SPOT, price: 1.2, delta: 0.45, gamma: 0.04, strike: half.strike, target: stop });
  assert.ok(Math.abs(result.stopValue - value) <= 0.011, `value ${result.stopValue} vs ${value}`);
  assert.equal(result.stopPct, -Math.max(1, Math.ceil((1 - result.stopValue / 1.2) * 100 - 1e-9)) , "the real loss");
  assert.ok(result.stopPct > -50 && result.stopPct < 0, `tight stop ${result.stopPct}%`);
  assert.equal(result.stopPremium, Math.floor(1.2 * (100 + result.stopPct) + 1e-6) / 100);
  assert.equal(result.stopLoss, Math.round(-(1.2 - result.stopPremium) * 100 * 100) / 100);
  const line = projectRoiChartLines(result).find((item) => item.key === "stop");
  assert.equal(line.price, stop);
  assert.equal(line.title, `Stop ${stop.toFixed(2)}  −${-result.stopPct}%  ${half.strike}C $${result.stopPremium.toFixed(2)}  your stop`);
});

test("drag stop: a put stop above the Entry line mirrors, and a wider stop up to -75% is kept", () => {
  const half = halfStopOf("PUT");
  const limits = projectRoiStopDragLimits(half);
  assert.ok(limits.min > SPOT && limits.min <= Math.round((SPOT + 0.01) * 100) / 100 + 1e-9, `min ${limits.min}`);
  assert.ok(limits.max > half.stopStock, `75% point ${limits.max} past the -50% stop ${half.stopStock}`);
  const wide = Math.round(((half.stopStock + limits.max) / 2) * 100) / 100;
  const result = manualOf("PUT", wide, { strike: half.strike });
  assert.equal(result.stopManual, true);
  assert.equal(result.stopStock, wide);
  assert.ok(result.stopPct < -50 && result.stopPct >= -75, `loss ${result.stopPct}`);
  const atLimit = manualOf("PUT", limits.max, { strike: half.strike });
  assert.equal(atLimit.stopManual, true, "the 75% point itself is allowed");
  assert.ok(atLimit.stopPct >= -75, `${atLimit.stopPct}`);
});

test("drag stop: the drag limits are the losing side of the Entry line up to the 75% loss point", () => {
  const half = halfStopOf("CALL");
  const limits = projectRoiStopDragLimits(half);
  assert.equal(limits.max, Math.round((SPOT - 0.01) * 100) / 100);
  assert.ok(limits.min < half.stopStock && limits.min > 0, `75% point ${limits.min}`);
  const atMin = manualOf("CALL", limits.min, { strike: half.strike });
  assert.equal(atMin.stopManual, true);
  assert.ok(atMin.stopPct >= -75 && atMin.stopPct <= -74, `${atMin.stopPct}`);
  assert.equal(projectRoiClampStop(half, limits.min - 3), limits.min);
  assert.equal(projectRoiClampStop(half, SPOT + 3), limits.max);
  assert.equal(projectRoiClampStop(half, 198.456), 198.46);
  assert.equal(projectRoiStopDragLimits(null), null);
  assert.equal(projectRoiStopDragLimits(buildProjectRoi({ now: NOW, rows: [], spot: SPOT })), null);
});

test("drag stop: a saved stop on the wrong side of the Entry line, or past 75%, falls back to the auto stop", () => {
  const half = halfStopOf("CALL");
  const limits = projectRoiStopDragLimits(half);
  for (const stop of [SPOT + 1, SPOT, Math.round((limits.min - 0.5) * 100) / 100]) {
    const result = manualOf("CALL", stop, { strike: half.strike });
    assert.equal(result.stopInvalid, true, `${stop}`);
    assert.equal(result.stopManual, false);
    assert.equal(result.stopStock, half.stopStock);
    assert.equal(result.stopPct, -50);
    assert.doesNotMatch(projectRoiChartLines(result).find((item) => item.key === "stop").title, /your stop/);
  }
  const put = manualOf("PUT", SPOT - 1);
  assert.equal(put.stopInvalid, true);
  assert.equal(put.stopManual, false);
});

test("drag stop: null or no stop is the auto stop, and projectRoiStopAt prices a drag the same way", () => {
  const half = halfStopOf("CALL");
  for (const stop of [null, undefined, 0, ""]) {
    const result = manualOf("CALL", stop, { strike: half.strike });
    assert.equal(result.stopManual, false);
    assert.equal(result.stopInvalid, false);
    assert.equal(result.stopStock, half.stopStock);
  }
  const at = Math.round((half.stopStock - 0.7) * 100) / 100;
  const saved = manualOf("CALL", at, { strike: half.strike });
  const live = projectRoiStopAt(half, at);
  for (const key of ["stopStock", "stopPct", "stopValue", "stopPremium", "stopLoss", "stopManual"]) {
    assert.equal(live[key], saved[key], key);
  }
  assert.equal(live.stopWall, null);
  assert.equal(projectRoiStopAt(null, at), null);
});

test("drag stop: switching Call <-> Put keeps each side's own stop", () => {
  const plan = { side: "CALL", strike: 210, entry: 0.9, target: 207, stop: 198.5 };
  const put = projectRoiSwapSide(plan, "PUT");
  assert.equal(put.stop, null, "a call stop never becomes a put stop");
  assert.equal(put.other.stop, 198.5);
  const back = projectRoiSwapSide({ ...put, stop: 203.2 }, "CALL");
  assert.equal(back.stop, 198.5);
  assert.equal(back.other.stop, 203.2);
  assert.equal(projectRoiOtherPlan(back).stop, 203.2);
  assert.equal(projectRoiOtherPlan(plan).stop, null);
});

// 2026-12-07 drag a target ("Target also I want move up and down like SL"): the trader presses a target line (T1..T6)
// and drops it; that one line becomes "your target" (plan.target + plan.targetKey), every other target stays where
// it was, and the main target / ROI / profit use it. No targetKey = today's typed-target path, unchanged.
const dragOf = (extra = {}, more = {}) => buildProjectRoi({ now: NOW, rows: ROWS, spot: SPOT, walls: WALLS, defaultExpiry: DAY1, ...more, plan: { entrySpot: SPOT, ...extra } });
const stocks = (result) => result.targets.map((level) => [level.label, level.key, level.stock]);

test("drag target: T1 dropped higher becomes your target; T2 and T3 stay where they were", async () => {
  const { PROJECT_ROI_YOUR_TARGET } = await import("./chartProjectRoi.js");
  assert.equal(PROJECT_ROI_YOUR_TARGET, "your target");
  const auto = dragOf();
  assert.deepEqual(stocks(auto), [["T1", "t1", 202.9], ["T2", "target", 205.4], ["T3", "t3", 210]]);
  const result = dragOf({ target: 203.5, targetKey: "t1" });
  assert.deepEqual(stocks(result), [["T1", "mine", 203.5], ["T2", "target", 205.4], ["T3", "t3", 210]]);
  assert.equal(result.targetMine, true);
  assert.equal(result.targetInvalid, false);
  assert.equal(result.targetKey, "t1");
  assert.equal(result.autoTarget, 205.4, "the auto main target, for the card's ↺ auto");
  assert.equal(result.target, 203.5, "the main target is his");
  const mine = result.targets[0];
  assert.equal(mine.reason, "your target");
  assert.equal(result.projectedValue, mine.value);
  assert.equal(result.roiPercent, mine.roiPercent);
  assert.equal(result.profit, mine.profit);
  assert.ok(result.roiPercent < auto.roiPercent, "a nearer target pays less than the full move");
  const line = projectRoiChartLines(result).find((item) => item.key === "mine");
  assert.match(line.title, /^T1 203\.50 {2}\+\d+% {2}205C \$\d+\.\d\d {2}your target$/);
  assert.equal(line.price, 203.5);
});

test("drag target: T2 and T3 dropped are replaced in place; a drop past another target re-sorts the labels", () => {
  assert.deepEqual(stocks(dragOf({ target: 207, targetKey: "target" })), [["T1", "t1", 202.9], ["T2", "mine", 207], ["T3", "t3", 210]]);
  assert.deepEqual(stocks(dragOf({ target: 212, targetKey: "t3" })), [["T1", "t1", 202.9], ["T2", "target", 205.4], ["T3", "mine", 212]]);
  // T1 dragged past T2: nearest first again, so it is T2 now and the old T2 is T1.
  assert.deepEqual(stocks(dragOf({ target: 206, targetKey: "t1" })), [["T1", "target", 205.4], ["T2", "mine", 206], ["T3", "t3", 210]]);
});

test("drag target: a C/P Levels target and a runner are replaced; the others stay", () => {
  const levels = dragOf({ target: 211, targetKey: "lvl-210" }, { levelRows: LEVELS });
  assert.deepEqual(stocks(levels), [["T1", "lvl-205", 205], ["T2", "mine", 211], ["T3", "lvl-215", 215]]);
  const runner = dragOf({ target: 216, targetKey: "t5", targetCount: 6 });
  assert.deepEqual(stocks(runner), [
    ["T1", "t1", 202.9], ["T2", "target", 205.4], ["T3", "t3", 210], ["T4", "t4", 212.5], ["T5", "mine", 216], ["T6", "t6", 217.5],
  ]);
});

test("drag target: a key no level has any more replaces the level nearest in price", () => {
  assert.deepEqual(stocks(dragOf({ target: 209, targetKey: "lvl-999" })), [["T1", "t1", 202.9], ["T2", "target", 205.4], ["T3", "mine", 209]]);
});

test("drag target: a saved target on the losing side of Entry, or past four moves, falls back to the auto targets", () => {
  for (const target of [199, 200.4, 221]) {
    const result = dragOf({ target, targetKey: "t1" });
    assert.equal(result.targetMine, false, `${target}`);
    assert.equal(result.targetInvalid, true, `${target}`);
    assert.deepEqual(stocks(result), stocks(dragOf()), `${target}: the auto targets`);
    assert.equal(result.target, 205.4);
  }
  const put = dragOf({ side: "PUT", target: 201, targetKey: "t1" });
  assert.equal(put.targetInvalid, true, "a put target over the Entry line");
  const putMine = dragOf({ side: "PUT", target: 196.5, targetKey: "t1" });
  assert.equal(putMine.targetMine, true);
  assert.deepEqual(putMine.targets.map((level) => level.stock), [196.5, 195.4, 195]);
});

test("drag target: no targetKey is today's typed target, and a drag never changes the strike", () => {
  const typed = dragOf({ target: 214 });
  assert.equal(typed.targetMine, false);
  assert.equal(typed.targetInvalid, false);
  assert.equal(typed.targetTyped, true);
  assert.equal(typed.strike, 215, "a typed target picks the strike from the wall nearest it (today's rule)");
  const dragged = dragOf({ target: 214, targetKey: "t3" });
  assert.equal(dragged.strike, dragOf().strike, "a dragged target keeps the auto strike");
  assert.equal(dragged.strike, 205);
  assert.equal(dragged.target, 214);
  assert.equal(dragged.targetTyped, false);
});

test("drag target: switching Call <-> Put keeps each side's own dragged target", () => {
  const plan = { side: "CALL", strike: 210, target: 203.5, targetKey: "t1" };
  const put = projectRoiSwapSide(plan, "PUT");
  assert.equal(put.targetKey, null, "a call target never becomes a put target");
  assert.equal(put.target, null);
  assert.equal(put.other.targetKey, "t1");
  assert.equal(put.other.target, 203.5);
  const back = projectRoiSwapSide({ ...put, target: 196.5, targetKey: "lvl-197.5" }, "CALL");
  assert.equal(back.targetKey, "t1");
  assert.equal(back.target, 203.5);
  assert.equal(back.other.targetKey, "lvl-197.5");
  assert.equal(projectRoiOtherPlan(back).targetKey, "lvl-197.5");
  assert.equal(projectRoiOtherPlan(plan).targetKey, null);
});

test("drag target: limits are the winning side of Entry up to four expected moves; clamp and price a drag", async () => {
  const { projectRoiTargetDragLimits, projectRoiClampTarget, projectRoiTargetAt, projectRoiDraggedTargetKey } = await import("./chartProjectRoi.js");
  const call = dragOf();
  assert.deepEqual(projectRoiTargetDragLimits(call), { min: 200.41, max: 220.4 });
  const put = dragOf({ side: "PUT" });
  assert.deepEqual(projectRoiTargetDragLimits(put), { min: 180.4, max: 200.39 });
  // No expected move: 5% of the stock per move.
  assert.deepEqual(projectRoiTargetDragLimits({ ready: true, side: "CALL", spot: 100, entrySpot: 100, expectedMove: 0 }), { min: 100.01, max: 120 });
  assert.equal(projectRoiTargetDragLimits({ ready: false }), null);
  assert.equal(projectRoiTargetDragLimits(null), null);
  assert.equal(projectRoiClampTarget(call, 250), 220.4);
  assert.equal(projectRoiClampTarget(call, 150), 200.41);
  assert.equal(projectRoiClampTarget(call, 203.456), 203.46);
  assert.equal(projectRoiClampTarget(call, Number.NaN), null);
  assert.equal(projectRoiClampTarget(null, 203), null);
  // A drag at 203.50 is priced exactly as the saved target will be.
  const mine = dragOf({ target: 203.5, targetKey: "t1" }).targets[0];
  assert.deepEqual(projectRoiTargetAt(call, 203.5), { stock: 203.5, value: mine.value, roiPercent: mine.roiPercent, profit: mine.profit });
  assert.equal(projectRoiTargetAt(call, 0), null);
  assert.equal(projectRoiTargetAt({}, 203), null, "no contract: nothing to price");
  // Dragging "your target" again keeps the key it replaced; a drag on another line takes that line's key.
  assert.equal(projectRoiDraggedTargetKey({ targetKey: "t1" }, "mine"), "t1");
  assert.equal(projectRoiDraggedTargetKey({ targetKey: "t1" }, "t3"), "t3");
  assert.equal(projectRoiDraggedTargetKey({}, "mine"), "target");
  // The Odds view draws one Target line (key "target"): with his target saved it is his target.
  assert.equal(projectRoiDraggedTargetKey({ targetKey: "lvl-210" }, "target", { oddsView: true }), "lvl-210");
  assert.equal(projectRoiDraggedTargetKey({}, "target", { oddsView: true }), "target");
});

// Review 2026-12-07: with a typed fill, entrySpot is the stock when he typed it, not the live price. A target between
// the two is one the stock is already past: the Entry would buy and sell at once. It is not "your target" and the drag
// cannot drop there; the edge is a cent past whichever of the Entry line and the live price is farther on.
test("drag target: a target the live price is already past is not his target, and the drag stops short of it", async () => {
  const { projectRoiTargetDragLimits, projectRoiClampTarget } = await import("./chartProjectRoi.js");
  const typed = { entry: 1.05, entrySpot: 195 };            // typed at NVDA 195; live 200.40
  const past = dragOf({ ...typed, target: 198, targetKey: "t1" });
  assert.equal(past.entrySpot, 195);
  assert.equal(past.targetMine, false);
  assert.equal(past.targetInvalid, true);
  assert.equal(projectRoiTargetDragLimits(past).min, 200.41);
  assert.equal(projectRoiClampTarget(past, 198), 200.41);
  assert.equal(dragOf({ ...typed, target: 203.5, targetKey: "t1" }).targetMine, true);
  // A put typed over the live price: a target between them is past too.
  const putTyped = { side: "PUT", entry: 1.05, entrySpot: 205 };
  const putPast = dragOf({ ...putTyped, target: 202, targetKey: "t1" });
  assert.equal(putPast.targetInvalid, true);
  assert.equal(projectRoiTargetDragLimits(putPast).max, 200.39);
  assert.equal(dragOf({ ...putTyped, target: 199, targetKey: "t1" }).targetMine, true);
});

// Review 2026-12-07: the card's slider or a typed target replaces his dragged target on the card ("your exit"), so a
// running chart trade must lose it too (else it still sells all at a price the card no longer shows). Only when a
// dragged target was saved: a slider move on the card's own target sends nothing.
test("drag target: a slider or typed target replaces his dragged target and takes it off a running trade", async () => {
  const { projectRoiTypedTarget } = await import("./chartProjectRoi.js");
  assert.deepEqual(projectRoiTypedTarget({ target: 203.5, targetKey: "t1" }, 208),
    { changes: { target: 208, targetKey: null }, clearRunning: true });
  assert.deepEqual(projectRoiTypedTarget({ target: 207 }, 208), { changes: { target: 208, targetKey: null }, clearRunning: false });
  assert.deepEqual(projectRoiTypedTarget(null, null), { changes: { target: null, targetKey: null }, clearRunning: false });
  // after the change the saved plan has no targetKey: the next slider step sends nothing more
  const next = { target: 203.5, targetKey: "t1", ...projectRoiTypedTarget({ targetKey: "t1" }, 208).changes };
  assert.equal(projectRoiTypedTarget(next, 209).clearRunning, false);
});

// 2026-12-08 his "Chart I see different target/SL": a plan opened from a Bot-page Webull trade draws that trade's own
// exits - the exit rule's +100% target and its option stop - not the chart's levels.
const tradeOf = (extra = {}) => buildProjectRoi({ now: NOW, rows: ROWS, spot: SPOT, walls: WALLS, defaultExpiry: DAY1,
  plan: { side: "CALL", strike: 205, expiry: DAY1, entry: 1.2, contracts: 1, stop: 198, fromTrade: true,
    tradeExit: { target: 2.4, optionStop: 0.6 }, ...extra } });

test("a Bot-page trade: one target, where the option is worth the rule's +100%, and the option stop drawn", () => {
  const result = tradeOf();
  assert.equal(result.fromTrade, true);
  assert.equal(result.targets.length, 1);
  const [t1] = result.targets;
  assert.equal(t1.key, "target");
  assert.equal(t1.label, "T1");
  assert.ok(t1.stock > SPOT, "a call's target is above the stock");
  assert.ok(Math.abs(t1.value - 2.4) <= 0.02, `worth the +100% there: ${t1.value}`);
  assert.equal(result.target, t1.stock);
  assert.equal(result.stopStock, 198, "his stock stop, as on the Bot page");
  assert.equal(result.stopInvalid, false);
  // The same stop on an ordinary plan is past the 75% point a drag stops at, so the card used its own stop there.
  const ordinary = tradeOf({ fromTrade: false });
  assert.equal(ordinary.stopInvalid, true);
  assert.notEqual(ordinary.stopStock, 198);
  assert.equal(result.tradeOptionStop, 0.6);
  assert.ok(result.tradeOptionStopStock > 0 && result.tradeOptionStopStock < SPOT, String(result.tradeOptionStopStock));
  const lines = projectRoiChartLines(result);
  assert.deepEqual(lines.map((line) => line.key), ["entry", "target", "stop", "option-stop"]);
  assert.match(lines.find((line) => line.key === "option-stop").title, /^Option stop \d+\.\d\d {2}205C \$0\.60$/);
  assert.match(lines.find((line) => line.key === "target").title, /^T1 \d+\.\d\d {2}\+100% {2}205C \$2\.(39|40|41)$/);
});

test("a Bot-page trade: the Entry line sits where the contract is worth the fill, not at today's price", () => {
  // The 205C is 1.28 now at 200.40; the trade paid 1.20, so the stock was a little lower at the fill.
  const result = tradeOf();
  assert.ok(result.entrySpot < SPOT && result.entrySpot > SPOT - 1, String(result.entrySpot));
  const entryLine = projectRoiChartLines(result).find((line) => line.key === "entry");
  assert.equal(entryLine.price, result.entrySpot);
  // The stop's option price reads in that same frame: under the fill, above nothing.
  assert.ok(result.stopValue > 0 && result.stopValue < 1.2, String(result.stopValue));
  // The stop is priced from the contract now (1.28 at 200.40), the same way as the option stop line.
  const now = projectRoiOptionValue({ side: "CALL", spot: SPOT, price: result.livePrice, delta: 0.45, gamma: 0.04, strike: 205, target: 198 });
  assert.ok(Math.abs(result.stopValue - now) <= 0.011, `${result.stopValue} vs ${now}`);
  assert.ok(Math.abs(result.stopPct + (1 - now / 1.2) * 100) <= 1.5, `${result.stopPct} vs ${now}`);
  // A plan he typed a fill into on the chart keeps today's price, as before.
  const typed = buildProjectRoi({ now: NOW, rows: ROWS, spot: SPOT, walls: WALLS, defaultExpiry: DAY1, plan: { side: "CALL", strike: 205, expiry: DAY1, entry: 1.2 } });
  assert.equal(typed.entrySpot, SPOT);
});

test("a Bot-page trade with his own target keeps the rule's +100% beside it, not dragged", () => {
  const plain = tradeOf();
  const mine = round2Of(plain.targets[0].stock + 1);
  const result = tradeOf({ target: mine, targetKey: "target" });
  assert.equal(result.targetMine, true);
  assert.deepEqual(result.targets.map((level) => level.key).sort(), ["mine", "rule-target"]);
  assert.equal(result.targets.find((level) => level.key === "mine").stock, mine);
  assert.equal(result.targets.find((level) => level.key === "rule-target").stock, plain.targets[0].stock);
});

test("an ordinary plan, or one from a trade with no exit levels, keeps the chart's targets and no option stop", () => {
  const ordinary = buildProjectRoi({ now: NOW, rows: ROWS, spot: SPOT, walls: WALLS, defaultExpiry: DAY1,
    plan: { side: "CALL", strike: 205, expiry: DAY1, entry: 1.2, tradeExit: { target: 2.4, optionStop: 0.6 } } });
  assert.equal(ordinary.fromTrade, false, "tradeExit counts only on a plan from a trade");
  assert.ok(ordinary.targets.length >= 2);
  assert.equal(ordinary.tradeOptionStopStock, 0);
  const bare = tradeOf({ tradeExit: null });
  assert.equal(bare.fromTrade, false);
  assert.ok(bare.targets.length >= 2);
});

function round2Of(value) {
  return Math.round(value * 100) / 100;
}

test("a Bot-page trade up 100% also draws the rule's trailing stop, as the journal lists it", () => {
  const result = tradeOf({ tradeExit: { target: 2.4, optionStop: 0.6, trailStop: 1.0 } });
  assert.equal(result.tradeTrailStop, 1);
  assert.ok(result.tradeTrailStopStock > 0 && result.tradeTrailStopStock < SPOT, String(result.tradeTrailStopStock));
  const line = projectRoiChartLines(result).find((item) => item.key === "trail-stop");
  assert.match(line.title, /^Trailing stop \d+\.\d\d {2}205C \$1\.00$/);
  assert.equal(projectRoiChartLines(tradeOf()).some((item) => item.key === "trail-stop"), false, "no trail before +100%");
});
