import assert from "node:assert/strict";
import test from "node:test";
import { entryTradeQuestion, entryTradeRequest, labelAt } from "./chartEntryTrade.js";

const boxes = { entry: { x: 10, y: 100, w: 120, h: 14 }, target: { x: 10, y: 40, w: 140, h: 14 } };

test("a tap on the Entry box is the entry, a tap on Target is the target", () => {
  assert.equal(labelAt(boxes, { x: 50, y: 107 }), "entry");
  assert.equal(labelAt(boxes, { x: 140, y: 45 }), "target");
});

test("a tap a finger's width off the box still counts; further away does not", () => {
  assert.equal(labelAt(boxes, { x: 131, y: 115 }), "entry");
  assert.equal(labelAt(boxes, { x: 200, y: 107 }), null);
  assert.equal(labelAt(boxes, { x: 50, y: 80 }), null);
});

test("no boxes or no point is no label", () => {
  assert.equal(labelAt(null, { x: 1, y: 1 }), null);
  assert.equal(labelAt(boxes, null), null);
  assert.equal(labelAt(boxes, { x: NaN, y: 1 }), null);
});

test("the trade request is the chart's ticker and side; Both/Auto use the plan's side", () => {
  assert.deepEqual(entryTradeRequest("aapl", { side: "PUT", both: true }), { ticker: "AAPL", side: "PUT" });
  assert.deepEqual(entryTradeRequest("NVDA", { side: "CALL", auto: true }), { ticker: "NVDA", side: "CALL" });
  assert.deepEqual(entryTradeRequest("TSLA", {}), { ticker: "TSLA", side: "CALL" });
});

test("nothing to trade with no ticker, no plan or a hidden plan", () => {
  assert.equal(entryTradeRequest("", { side: "CALL" }), null);
  assert.equal(entryTradeRequest("AAPL", null), null);
  assert.equal(entryTradeRequest("AAPL", { side: "CALL", hidden: true }), null);
});

test("the question names the ticker and side", () => {
  assert.equal(entryTradeQuestion({ ticker: "AAPL", side: "PUT" }), "Trade AAPL Put in the Ticker trader?");
  assert.equal(entryTradeQuestion(null), "");
});
