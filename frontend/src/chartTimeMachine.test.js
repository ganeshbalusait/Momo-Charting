// Unit (2026-11-15, feature chart-time-machine): what the chart's Odds card
// shows from a /api/time-machine answer.
import assert from "node:assert/strict";
import test from "node:test";

import { roiAtPrice, timeMachineFan, timeMachinePlan, timeMachineUrl, timeMachineView } from "./chartTimeMachine.js";

const ANSWER = {
  ok: true, symbol: "NVDA", side: "CALL", spot: 182.4, target: 185.6, stop: 180.8, mode: "today",
  startLabel: "10:15", flatLabel: "3:55 PM", steps: 3, paths: 10000, sessions: 4,
  odds: { target: 34.04, stop: 29.0, neither: 36.96 },
  bands: { 10: [181, 180.5, 180], 25: [181.8, 181.5, 181.2], 50: [182.4, 182.5, 182.6], 75: [183, 183.4, 183.8], 90: [183.6, 184.4, 185] },
  sample: [{ outcome: "target", closes: [183, 184.5, 185.7] }, { outcome: "stop", closes: [181.2, 180.7] }],
  history: [{ day: "2026-11-10", outcome: "target" }, { day: "2026-11-11", outcome: "stop" }, { day: "2026-11-12", outcome: "neither" }, { day: "2026-11-13", outcome: "target" }],
  historyCounts: { target: 2, stop: 1, neither: 1 },
  neitherMedianClose: 182.9,
  verdict: "Slight edge to the target, not a sure thing",
};

test("the request carries the plan, and nothing is asked without a full plan", () => {
  assert.equal(timeMachineUrl({ symbol: "nvda", side: "call", spot: 182.4, target: 185.6, stop: 180.8 }),
    "/api/time-machine?symbol=NVDA&side=CALL&spot=182.40&target=185.60&stop=180.80");
  assert.equal(timeMachineUrl({ symbol: "SPY", side: "put", spot: 600, target: 595, stop: 603 }).includes("side=PUT"), true);
  assert.equal(timeMachineUrl({ symbol: "NVDA", spot: 182.4, target: 185.6 }), "");
  assert.deepEqual(timeMachinePlan(null), { url: "", reason: "Waiting for the option chain." });
  assert.match(timeMachinePlan({ ready: true, side: "CALL", spot: 1, target: 2, stopStock: null }).reason, /no stop/);
  assert.match(timeMachinePlan({ ready: true, side: "CALL", spot: 182.4, target: 185.6, stopStock: 180.8 }, "NVDA").url, /stop=180\.80/);
});

test("the card shows three odds rows, the history and the average option outcome", () => {
  const view = timeMachineView(ANSWER, { roiAtTarget: 57, roiAtStop: -50, roiAtNeither: 4 });
  assert.equal(view.ready, true);
  assert.deepEqual(view.rows.map((row) => [row.key, row.label, row.pct]), [
    ["target", "Target hit first", 34], ["stop", "Stop hit first", 29], ["neither", "Neither by 3:55 PM", 37],
  ]);
  assert.equal(view.averageRoi, Math.round((34 * 57 + 29 * -50 + 37 * 4) / 10) / 10);
  assert.equal(view.historyTotal, 4);
  assert.deepEqual(view.historyCounts, { target: 2, stop: 1, neither: 1 });
  assert.equal(view.subtitle, "10,000 replays · from 10:15 ET to 3:55 PM");
  assert.match(view.historyNote, /last 4 sessions \(11-10 – 11-13\)/);
  assert.equal(view.verdict, ANSWER.verdict);
});

test("without an option price the average is left out; a closed market says so; a refusal keeps its reason", () => {
  assert.equal(timeMachineView(ANSWER, { roiAtTarget: null, roiAtStop: -50 }).averageRoi, null);
  assert.match(timeMachineView({ ...ANSWER, mode: "next-session", startLabel: "9:30" }).when, /market closed/);
  assert.deepEqual(timeMachineView({ ok: false, reason: "Only 3 full sessions" }), { ready: false, reason: "Only 3 full sessions" });
  assert.equal(timeMachineView(null).ready, false);
});

test("the option % at a price uses the ROI card's contract model", () => {
  const result = { side: "CALL", spot: 182.4, entry: 1.85, livePrice: 1.85, strike: 185, contract: { delta: 0.32, gamma: 0.04 } };
  const atTarget = roiAtPrice(result, 185.6);
  assert.ok(atTarget > 40 && atTarget < 80, String(atTarget));
  assert.ok(roiAtPrice(result, 181) < 0);
  assert.equal(roiAtPrice({ ...result, contract: null }, 185), null);
});

test("the fan keeps every line inside the drawing and colours paths by outcome", () => {
  const fan = timeMachineFan(ANSWER, { width: 300, height: 150 });
  assert.equal(fan.paths.length, 2);
  assert.deepEqual(fan.paths.map((path) => path.outcome), ["target", "stop"]);
  for (const level of fan.levels) assert.ok(level.y >= 0 && level.y <= 150, level.key);
  const numbers = [fan.outer, fan.inner, fan.median, ...fan.paths.map((path) => path.d)].join(" ").match(/-?\d+\.\d/g).map(Number);
  assert.ok(numbers.every((value) => value >= 0 && value <= 300));
  assert.ok(fan.levels.find((level) => level.key === "target").y < fan.levels.find((level) => level.key === "stop").y);
  assert.equal(timeMachineFan({ ok: false }), null);
});

test("the odds go on the Target, Stop and Entry lines of the same plan only", async () => {
  const { withOddsOnLines } = await import("./chartTimeMachine.js");
  const lines = [
    { key: "entry", title: "Entry 749.60  744P $0.99" },
    { key: "t1", title: "T1 745.99  +92%" },
    { key: "target", title: "T2 742.38  +226%" },
    { key: "stop", title: "Stop 753.14  −50%" },
  ];
  const result = { side: "PUT", target: 742.38, stopStock: 753.14 };
  const answer = { ok: true, side: "PUT", target: 742.38, stop: 753.14, odds: { target: 13.2, stop: 40.4, neither: 46.6 } };
  assert.deepEqual(withOddsOnLines(lines, answer, result).map((line) => line.title), [
    "Entry 749.60  744P $0.99 · 47% neither", "T1 745.99  +92%", "T2 742.38  +226% · 13%", "Stop 753.14  −50% · 40%",
  ]);
  // A moved target (or the other side) is a different plan: no odds shown.
  assert.equal(withOddsOnLines(lines, answer, { ...result, target: 741 }), lines);
  assert.equal(withOddsOnLines(lines, { ...answer, side: "CALL" }, result), lines);
  assert.equal(withOddsOnLines(lines, null, result), lines);
  // With Both on, only the planned side's lines get the odds.
  const both = [{ key: "entry", title: "Entry" }, { key: "c-target", title: "C" }, { key: "p-target", title: "P" }, { key: "p-stop", title: "PS" }];
  assert.deepEqual(withOddsOnLines(both, answer, result).map((line) => line.title), ["Entry · 47% neither", "C", "P · 13%", "PS · 40%"]);
});

test("the chart switch: ROI boxes, only the three odds lines, or both", async () => {
  const { chartPlanLines, oddsOnlyLines } = await import("./chartTimeMachine.js");
  const result = { ready: true, side: "CALL", spot: 355.4, entrySpot: 355.4, target: 359.55, stopStock: 353.82, roiPercent: 327, stopPremium: 0.11, strike: 362.5, sideLetter: "C", entry: 0.22, projectedValue: 0.94 };
  const answer = { ok: true, side: "CALL", target: 359.55, stop: 353.82, odds: { target: 33.2, stop: 60.9, neither: 5.9 } };
  const roi = [{ key: "entry", title: "Entry 355.40  362.5C $0.22" }, { key: "t1", title: "T1" }, { key: "target", title: "T2 359.55" }, { key: "stop", title: "Stop 353.82" }];
  assert.equal(chartPlanLines("roi", roi, result, answer), roi);
  assert.deepEqual(chartPlanLines("odds", roi, result, answer).map((line) => [line.key, line.price, line.title]), [
    ["entry", 355.4, "Entry 355.40  362.5C  $0.22 · 6% neither"], ["target", 359.55, "Target 359.55  +327%  $0.94 · 33% odds"], ["stop", 353.82, "Stop 353.82  −50%  $0.11 · 61% odds"],
  ]);
  assert.deepEqual(chartPlanLines("both", roi, result, answer).map((line) => line.title), [
    "Entry 355.40  362.5C $0.22 · 6% neither", "T1", "T2 359.55 · 33%", "Stop 353.82 · 61%",
  ]);
  // Still asking, or an answer for another target: "odds…" instead of a number.
  assert.deepEqual(oddsOnlyLines(result, null).map((line) => line.title), ["Entry 355.40  362.5C  $0.22 · odds…", "Target 359.55  +327%  $0.94 · odds…", "Stop 353.82  −50%  $0.11 · odds…"]);
  // No option price yet: the odds without a %.
  assert.equal(oddsOnlyLines({ ...result, roiPercent: null, stopPremium: 0, projectedValue: 0 }, answer)[1].title, "Target 359.55 · 33% odds");
  assert.match(oddsOnlyLines({ ...result, target: 360 }, answer)[1].title, /odds…$/);
  assert.deepEqual(oddsOnlyLines({ ...result, stopStock: null }, answer), []);
  // 2026-12-02 ANT: the server answered "cannot" and the lines said "odds…" forever. They say so instead,
  // with the reason on the Entry line.
  const refused = { ok: false, reason: "Only 8 full sessions of five-minute candles; at least 10 are needed." };
  assert.deepEqual(oddsOnlyLines(result, refused).map((line) => line.title), [
    "Entry 355.40  362.5C  $0.22 · no odds: Only 8 full sessions of five-minute candles; at least 10 are needed",
    "Target 359.55  +327%  $0.94 · no odds",
    "Stop 353.82  −50%  $0.11 · no odds",
  ]);
  const long = oddsOnlyLines(result, { ok: false, reason: "x".repeat(120) })[0].title;
  assert.ok(long.endsWith("…") && long.length < 140, long);
  assert.match(oddsOnlyLines(result, { ok: false })[0].title, / · no odds$/);
});

test("C/P Levels targets: the target odds go on the line at the target's price, whatever its name", async () => {
  // 2026-12-03: the chart's T1..T3 became the C/P Levels strikes ("lvl-<strike>"), so no line is called "target"
  // any more and Both lost the odds of reaching the target (chart-time-machine e2e: no "· 41%" line).
  const { withOddsOnLines } = await import("./chartTimeMachine.js");
  const lines = [
    { key: "entry", price: 346.4, title: "Entry 346.40" },
    { key: "lvl-347.5", price: 347.5, title: "T1 347.50  +63%" },
    { key: "lvl-350", price: 350, title: "T2 350.00  +275%" },
    { key: "lvl-352.5", price: 352.5, title: "T3 352.50  +596%" },
    { key: "stop", price: 344.88, title: "Stop 344.88  −50%" },
  ];
  const result = { side: "CALL", target: 352.5, stopStock: 344.88 };
  const answer = { ok: true, side: "CALL", target: 352.5, stop: 344.88, odds: { target: 41, stop: 28, neither: 31 } };
  assert.deepEqual(withOddsOnLines(lines, answer, result).map((line) => line.title), [
    "Entry 346.40 · 31% neither", "T1 347.50  +63%", "T2 350.00  +275%", "T3 352.50  +596% · 41%", "Stop 344.88  −50% · 28%",
  ]);
  // calls and puts drawn together: only the planned side's line at that price
  const both = [{ key: "entry", price: 346.4, title: "Entry" }, { key: "c-lvl-352.5", price: 352.5, title: "C" },
    { key: "p-lvl-340", price: 340, title: "P" }, { key: "c-stop", price: 344.88, title: "CS" }];
  assert.deepEqual(withOddsOnLines(both, answer, result).map((line) => line.title), ["Entry · 31% neither", "C · 41%", "P", "CS · 28%"]);
  // no box at the target's price (the odds are for the full move, the boxes are C/P Levels strikes): the odds are
  // not put on some other strike; the Odds view's own Target line is added, so the target's odds still show
  const elsewhere = lines.filter((line) => line.key !== "lvl-352.5");
  const full = { ...result, ready: true, target: 352.38, roiPercent: 590, projectedValue: 1.66 };
  const out = withOddsOnLines(elsewhere, { ...answer, target: 352.38 }, full);
  assert.deepEqual(out.map((line) => line.key), ["entry", "lvl-347.5", "lvl-350", "stop", "target"]);
  assert.deepEqual(out.filter((line) => / · 41%/.test(line.title)).map((line) => [line.key, line.price, line.title]),
    [["target", 352.38, "Target 352.38  +590%  $1.66 · 41% odds"]]);
  // calls and puts together: the added line carries the side's prefix
  const sides = withOddsOnLines([{ key: "entry", price: 346.4, title: "Entry" }, { key: "c-lvl-350", price: 350, title: "C" }],
    { ...answer, target: 352.38 }, full);
  assert.deepEqual(sides.map((line) => line.key), ["entry", "c-lvl-350", "c-target"]);
});

// 2026-12-06 OI stop: the odds-only Stop line says the stop's real loss and the OI level it sits past.
test("odds-only stop line: the OI stop's loss and level", async () => {
  const { oddsOnlyLines } = await import("./chartTimeMachine.js");
  const result = { ready: true, side: "CALL", spot: 723.3, entrySpot: 723.3, target: 735, stopStock: 719.5, roiPercent: 200, stopPremium: 0.32,
    stopPct: -60, stopWall: { price: 720, openInterest: 43800, title: "43.8K 12/18" }, strike: 735, sideLetter: "C", entry: 0.81, projectedValue: 2.4 };
  const answer = { ok: true, side: "CALL", target: 735, stop: 719.5, odds: { target: 10, stop: 70, neither: 20 } };
  assert.equal(oddsOnlyLines(result, answer)[2].title, "Stop 719.50  \u221260%  $0.32  0.5 under 720.00 OI · 70% odds");
  assert.equal(oddsOnlyLines({ ...result, stopPct: -50, stopWall: null, stopPremium: 0.41, stopStock: 720.37 }, { ...answer, stop: 720.37 })[2].title,
    "Stop 720.37  \u221250%  $0.41 · 70% odds");
});

// 2026-12-06 drag the Stop: the odds are asked for his stop, and the odds-only Stop line says "your stop".
test("odds-only stop line: his dragged stop says your stop, and the odds plan asks about it", async () => {
  const { oddsOnlyLines } = await import("./chartTimeMachine.js");
  const result = { ready: true, side: "CALL", spot: 723.3, entrySpot: 723.3, target: 735, stopStock: 721.1, roiPercent: 200, stopPremium: 0.56,
    stopPct: -31, stopWall: null, stopManual: true, strike: 735, sideLetter: "C", entry: 0.81, projectedValue: 2.4 };
  const answer = { ok: true, side: "CALL", target: 735, stop: 721.1, odds: { target: 30, stop: 50, neither: 20 } };
  assert.equal(oddsOnlyLines(result, answer)[2].title, "Stop 721.10  −31%  $0.56  your stop · 50% odds");
  assert.match(timeMachinePlan({ ...result, spot: 723.3 }, "SPY").url, /stop=721\.10/);
});

// 2026-12-07 drag a target: the odds are asked for his target; the odds-only Target line says "your target", and with
// ROI boxes the target odds go on his line ("mine"), never on the auto "target" line left at another price.
test("odds: his dragged target says your target and carries the target odds", async () => {
  const { oddsOnlyLines, withOddsOnLines } = await import("./chartTimeMachine.js");
  const result = { ready: true, side: "CALL", spot: 723.3, entrySpot: 723.3, target: 730, stopStock: 719.5, roiPercent: 120, stopPremium: 0.4,
    stopPct: -50, stopWall: null, targetMine: true, strike: 735, sideLetter: "C", entry: 0.81, projectedValue: 1.78 };
  const answer = { ok: true, side: "CALL", target: 730, stop: 719.5, odds: { target: 35, stop: 45, neither: 20 } };
  assert.equal(oddsOnlyLines(result, answer)[1].title, "Target 730.00  +120%  $1.78  your target · 35% odds");
  assert.equal(oddsOnlyLines({ ...result, targetMine: false }, answer)[1].title, "Target 730.00  +120%  $1.78 · 35% odds");
  assert.match(timeMachinePlan(result, "SPY").url, /target=730\.00/);
  const lines = [
    { key: "entry", price: 723.3, title: "Entry" },
    { key: "mine", price: 730, title: "T1 730.00  +120%  your target" },
    { key: "target", price: 735.2, title: "T2 735.20  +300%" },
    { key: "stop", price: 719.5, title: "Stop 719.50" },
  ];
  assert.deepEqual(withOddsOnLines(lines, answer, result).map((line) => line.title), [
    "Entry · 20% neither", "T1 730.00  +120%  your target · 35%", "T2 735.20  +300%", "Stop 719.50 · 45%",
  ]);
});
