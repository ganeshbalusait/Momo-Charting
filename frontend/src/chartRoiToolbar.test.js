import assert from "node:assert/strict";
import test from "node:test";
import { oddsButtonTap, phoneSideButtonTap, roiButtonTap } from "./chartRoiToolbar.js";

const fresh = () => ({ side: "CALL", hidden: false, createdAt: 1 });

test("ROI on does not open the card; it brings back the kept plan", () => {
  const kept = { side: "PUT", hidden: true, createdAt: 7 };
  const out = roiButtonTap(kept, fresh);
  assert.deepEqual(out.plan, { side: "PUT", hidden: false, createdAt: 7 });
  assert.equal(out.closeCard, false);
});

test("ROI on with no plan starts a fresh one, card still closed", () => {
  const out = roiButtonTap(null, fresh);
  assert.deepEqual(out.plan, fresh());
  assert.equal(out.closeCard, false);
});

test("ROI off keeps the plan and closes the card", () => {
  const out = roiButtonTap({ side: "CALL", createdAt: 3 }, fresh);
  assert.equal(out.plan.hidden, true);
  assert.equal(out.plan.createdAt, 3);
  assert.equal(out.closeCard, true);
});

test("Odds flips the labels on and off and keeps the rest of the plan", () => {
  const on = oddsButtonTap({ side: "CALL", show: "roi", createdAt: 5 });
  assert.equal(on.show, "both");
  assert.equal(on.createdAt, 5);
  assert.equal(oddsButtonTap(on).show, "roi");
  assert.equal(oddsButtonTap({ side: "CALL", show: "odds" }).show, "roi");
  assert.equal(oddsButtonTap({ side: "CALL" }).show, "both", "an old plan with no show reads as ROI only");
});

test("phone C button opens and closes the card", () => {
  assert.equal(phoneSideButtonTap(false), true);
  assert.equal(phoneSideButtonTap(true), false);
});
