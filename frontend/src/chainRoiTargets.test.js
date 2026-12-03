// Unit: option chain ROI targets = the tagged strikes (2026-12-03, Ganesh: "we have high vol, high oi, strong oi
// like this why we cannot use the targets?"; he chose "Tagged strikes only"). The ROI / Γ ROI columns show the ENTRY
// and a % only on strikes tagged HIGH VOL, OI WALL, STRONG / MOD OI or EM HIGH / LOW on the trade side of the stock,
// before AND past the entry. Past the entry, ROI is what the entry contract is worth at that stock price.
import assert from "node:assert/strict";
import test from "node:test";
import { chainTaggedStrikes, taggedRoiTargets } from "./chainRoiTargets.js";

// QQQ 1D from his screenshot (Dec 4): stock 275.3, call entry 285 at 0.66, put entry 267.5 at 0.80 (made up put mark)
const SPOT = 275.3;
const ROWS = [
  { strike: 260, call: {}, put: { is_high_volume: true } },
  { strike: 262.5, call: {}, put: {} },
  { strike: 265, call: {}, put: {} },
  { strike: 267.5, call: {}, put: { is_high_volume: true } },
  { strike: 270, call: { is_high_volume: true }, put: {} },
  { strike: 275, call: { is_high_volume: true }, put: {} },
  { strike: 280, call: { is_high_volume: true }, put: {} },
  { strike: 285, call: {}, put: {} },
  { strike: 290, call: { is_high_volume: true }, put: {} },
  { strike: 295, call: {}, put: {} },
  { strike: 300, call: { is_liquidity_wall: true }, put: {} },
  { strike: 305, call: {}, put: {} },
];
const MODEL = { callLevels: [{ strike: 295, strength: "weak" }, { strike: 305, strength: "strong" }], putLevels: [{ strike: 262.5, strength: "moderate" }] };

test("tagged strikes: HIGH VOL, OI WALL, STRONG / MOD OI and the EM strikes; weak OI and plain strikes are not", () => {
  const tagged = chainTaggedStrikes(ROWS, { oiLevelModel: MODEL, emHighStrike: 280, emLowStrike: 270 });
  assert.deepEqual([...tagged].sort((a, b) => a - b), [260, 262.5, 267.5, 270, 275, 280, 290, 300, 305]);
  assert.equal(tagged.has(295), false, "a weak OI level is not shown as a badge, so it is no target");
  assert.equal(tagged.has(285), false);
  assert.deepEqual([...chainTaggedStrikes(null, {})], []);
});

const gammaAt = ({ strike, entryPrice, targetPrice, side }) => {
  // a stand-in for App.jsx calculateGammaRoiEstimate: intrinsic + 1
  const exit = Math.max(0, side === "PUT" ? strike - targetPrice : targetPrice - strike) + 1;
  return { estimatedExitPrice: exit, roiPercent: (exit / entryPrice - 1) * 100, gamma: 0.04 };
};

test("calls: only tagged strikes keep a %, and a tagged strike past the entry gets the entry's value there", () => {
  const tagged = chainTaggedStrikes(ROWS, { oiLevelModel: MODEL, emHighStrike: 280, emLowStrike: 270 });
  const base = new Map([
    [285, { kind: "entry", entryStrike: 285, entryPrice: 0.66, entryDelta: 0.14 }],
    [280, { kind: "target", percent: 115, entryStrike: 285, entryPrice: 0.66, estimatedExitPrice: 1.42, targetStrike: 280, source: "chain-mark" }],
    [277.5, { kind: "target", percent: 300, entryStrike: 285, entryPrice: 0.66, estimatedExitPrice: 2.64, targetStrike: 277.5, source: "chain-mark" }],
  ]);
  const out = taggedRoiTargets(base, { side: "CALL", spot: SPOT, tagged });
  assert.deepEqual([...out.keys()].sort((a, b) => a - b), [280, 285, 290, 300, 305]);
  assert.equal(out.get(285).kind, "entry");
  assert.equal(out.get(280).percent, 115, "a tagged target before the entry keeps its own number");
  assert.equal(out.has(277.5), false, "an untagged strike shows no %");
  // 290: the 285 call is worth at least its $5 intrinsic with the stock at 290: (5 / 0.66 - 1) x 100 = 658%
  assert.deepEqual([out.get(290).percent, out.get(290).estimatedExitPrice, out.get(290).source], [658, 5, "intrinsic"]);
  assert.equal(out.get(305).percent, Math.round((20 / 0.66 - 1) * 100));
  assert.equal(out.has(275), false, "a strike under the stock price is no call target");
});

test("Γ ROI past the entry uses the same delta-gamma projection as before the entry", () => {
  const tagged = new Set([280, 290]);
  const base = new Map([[285, { kind: "entry", entryStrike: 285, entryPrice: 0.66, entryDelta: 0.14, gamma: 0.04 }]]);
  const out = taggedRoiTargets(base, { side: "CALL", spot: SPOT, tagged, project: gammaAt });
  assert.deepEqual([...out.keys()].sort((a, b) => a - b), [285, 290]);
  assert.equal(out.get(290).percent, Math.round((6 / 0.66 - 1) * 100));
  assert.equal(out.get(290).source, "delta-gamma");
  assert.equal(out.get(290).gamma, 0.04);
});

test("puts mirror calls: targets below the stock, past the entry is further down", () => {
  const tagged = chainTaggedStrikes(ROWS, { oiLevelModel: MODEL, emHighStrike: 280, emLowStrike: 270 });
  const base = new Map([
    [267.5, { kind: "entry", entryStrike: 267.5, entryPrice: 0.8, entryDelta: 0.15 }],
    [270, { kind: "target", percent: 90, entryStrike: 267.5, entryPrice: 0.8, estimatedExitPrice: 1.52, targetStrike: 270, source: "chain-mark" }],
  ]);
  const out = taggedRoiTargets(base, { side: "PUT", spot: SPOT, tagged });
  assert.deepEqual([...out.keys()].sort((a, b) => a - b), [260, 262.5, 267.5, 270]);
  assert.equal(out.get(262.5).percent, Math.round((5 / 0.8 - 1) * 100));
  assert.equal(out.get(260).percent, Math.round((7.5 / 0.8 - 1) * 100));
  assert.equal(out.has(290), false);
});

test("no entry: nothing to project, so no targets; bad inputs give an empty map", () => {
  const base = new Map([[280, { kind: "target", percent: 50, entryStrike: 285, entryPrice: 0.66, targetStrike: 280 }]]);
  assert.equal(taggedRoiTargets(base, { side: "CALL", spot: SPOT, tagged: new Set([280]) }).size, 0);
  assert.equal(taggedRoiTargets(null, { side: "CALL", spot: SPOT, tagged: new Set([280]) }).size, 0);
  const entryOnly = new Map([[285, { kind: "entry", entryStrike: 285, entryPrice: 0, entryDelta: 0.14 }]]);
  assert.deepEqual([...taggedRoiTargets(entryOnly, { side: "CALL", spot: SPOT, tagged: new Set([290]) }).keys()], [285],
    "an entry with no price gets no past-entry %");
});

