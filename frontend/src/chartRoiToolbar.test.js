import assert from "node:assert/strict";
import test from "node:test";
import { oddsButtonTap, roiButtonTap, roiToolbarState } from "./chartRoiToolbar.js";

const fresh = () => ({ side: "CALL", hidden: false, createdAt: 1 });

test("ROI on, tap Odds: ROI turns off and only the odds show; the card is left alone", () => {
  const out = oddsButtonTap({ side: "CALL", show: "roi", hidden: false, createdAt: 5 }, fresh);
  assert.equal(out.plan.show, "odds");
  assert.equal(out.plan.createdAt, 5);
  assert.equal(out.card, "keep");
  assert.deepEqual(roiToolbarState(out.plan), { on: true, roi: false, odds: true });
});

test("Odds on, tap ROI: Odds turns off, ROI lines show and the card opens", () => {
  const out = roiButtonTap({ side: "PUT", show: "odds", hidden: false }, fresh);
  assert.equal(out.plan.show, "roi");
  assert.equal(out.card, "open");
  assert.deepEqual(roiToolbarState(out.plan), { on: true, roi: true, odds: false });
});

test("tapping the lit button alone hides everything, plan kept, card closed", () => {
  const off = oddsButtonTap({ side: "CALL", show: "odds", hidden: false, createdAt: 9 }, fresh);
  assert.equal(off.plan.hidden, true);
  assert.equal(off.plan.createdAt, 9);
  assert.equal(off.card, "close");
  assert.equal(roiButtonTap({ show: "roi", hidden: false }, fresh).plan.hidden, true);
});

test("from nothing: Odds shows the odds alone (no card), ROI shows ROI (card opens)", () => {
  const odds = oddsButtonTap(null, fresh);
  assert.deepEqual(roiToolbarState(odds.plan), { on: true, roi: false, odds: true });
  assert.equal(odds.card, "keep");
  const roi = roiButtonTap({ side: "CALL", hidden: true, show: "odds" }, fresh);
  assert.deepEqual(roiToolbarState(roi.plan), { on: true, roi: true, odds: false });
  assert.equal(roi.card, "open");
});

test("with Both on, tapping one leaves the other", () => {
  const both = { side: "CALL", show: "both", hidden: false };
  assert.deepEqual(roiToolbarState(both), { on: true, roi: true, odds: true });
  assert.equal(oddsButtonTap(both, fresh).plan.show, "roi");
  assert.equal(roiButtonTap(both, fresh).plan.show, "odds");
});

test("an old plan with no show is ROI only", () => {
  assert.deepEqual(roiToolbarState({ side: "CALL" }), { on: true, roi: true, odds: false });
});
