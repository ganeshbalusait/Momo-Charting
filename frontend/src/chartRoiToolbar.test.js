import assert from "node:assert/strict";
import test from "node:test";
import { oddsButtonTap } from "./chartRoiToolbar.js";

test("Odds turns the odds on (ROI boxes kept) and the rest of the plan stays", () => {
  const on = oddsButtonTap({ side: "CALL", show: "roi", createdAt: 5 });
  assert.equal(on.show, "both");
  assert.equal(on.side, "CALL");
  assert.equal(on.createdAt, 5);
});

test("Odds turns the odds off from Both or from Odds only", () => {
  assert.equal(oddsButtonTap({ show: "both" }).show, "roi");
  assert.equal(oddsButtonTap({ show: "odds" }).show, "roi");
});

test("an old plan with no show reads as ROI only, so the first tap turns the odds on", () => {
  assert.equal(oddsButtonTap({ side: "PUT" }).show, "both");
  assert.equal(oddsButtonTap({ side: "PUT", show: "BOTH" }).show, "roi");
});
