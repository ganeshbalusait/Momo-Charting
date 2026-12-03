// Unit (2026-11-26, "I have to choose call or puts or both, can we do automatic based on trend" -> "Build it now";
// 2026-12-03, "Auto, if it ema 9 or 20 ema above or below" -> "20 ema"): Auto picks the ROI side from the 20 EMA on
// 5-minute candles. Above the line = Call, below = Put, the same on every screen and timeframe.
import assert from "node:assert/strict";
import test from "node:test";

import { AUTO_EMA_MINUTES, AUTO_EMA_PERIOD, AUTO_RULE_TEXT, AUTO_SIDE_BAND, getRoiAutoReading, publishRoiAutoReading, roiAutoEma, roiAutoNote, roiAutoReading, roiAutoSide, roiNextView, roiViewOf, subscribeRoiAutoReadings } from "./chartRoiAutoSide.js";

const et = (text) => Math.floor(new Date(`${text}-05:00`).getTime() / 1000); // November: ET = UTC-5
// One-minute candles from a start time, closing at the given prices.
const minutes = (start, closes) => closes.map((close, index) => ({ time: et(start) + index * 60, open: close, high: close, low: close, close, volume: 1 }));
// Plain 20 EMA of a list of closes, seeded with the first (as the chart's EMA lines are).
function ema20(closes) {
  let value = closes[0];
  for (const close of closes.slice(1)) value = close * (2 / 21) + value * (19 / 21);
  return Math.round(value * 1e4) / 1e4;
}

test("the rule is the 20 EMA on 5-minute candles", () => {
  assert.equal(AUTO_EMA_PERIOD, 20);
  assert.equal(AUTO_EMA_MINUTES, 5);
  assert.equal(AUTO_RULE_TEXT, "Auto: Call when the price is above the 20 EMA (5m), Put when it is below");
});

test("above the 20 EMA is a call, below is a put", () => {
  assert.equal(roiAutoSide({ spot: 101, level: 100, current: "PUT" }), "CALL");
  assert.equal(roiAutoSide({ spot: 99, level: 100, current: "CALL" }), "PUT");
});

test("right at the line the side does not flip back and forth", () => {
  assert.equal(AUTO_SIDE_BAND, 0.0005);
  assert.equal(roiAutoSide({ spot: 100.04, level: 100, current: "PUT" }), "PUT", "inside the band: stay");
  assert.equal(roiAutoSide({ spot: 99.96, level: 100, current: "CALL" }), "CALL", "inside the band: stay");
  assert.equal(roiAutoSide({ spot: 100.05, level: 100, current: "PUT" }), "CALL", "at the band edge it switches");
  assert.equal(roiAutoSide({ spot: 99.95, level: 100, current: "CALL" }), "PUT");
});

test("with no EMA or no price Auto decides nothing", () => {
  assert.equal(roiAutoSide({ spot: 101, level: 0, current: "PUT" }), null);
  assert.equal(roiAutoSide({ spot: 0, level: 100, current: "PUT" }), null);
  assert.equal(roiAutoSide({ spot: Number.NaN, level: 100 }), null);
});

test("the 20 EMA is worked out on 5-minute closes, not 1-minute closes", () => {
  // 30 five-minute candles from 10:00; inside each the price drifts, the 5-minute close is the 5th minute's.
  const closes5 = Array.from({ length: 30 }, (_, index) => 100 + index * 0.5);
  const liveBars = closes5.flatMap((close, index) => minutes(`2026-11-24T10:${"00"}:00`, [close - 2, close - 1, close + 1, close + 2, close])
    .map((bar, minute) => ({ ...bar, time: et("2026-11-24T10:00:00") + (index * 5 + minute) * 60 })));
  assert.equal(roiAutoEma({ liveBars }), ema20(closes5));
});

test("fewer than 20 five-minute candles: no EMA yet", () => {
  const liveBars = minutes("2026-11-24T10:00:00", Array.from({ length: 19 * 5 }, () => 100));
  assert.equal(roiAutoEma({ liveBars }), 0);
  assert.equal(roiAutoEma({}), 0);
  assert.equal(roiAutoEma({ liveBars: minutes("2026-11-24T10:00:00", Array.from({ length: 20 * 5 }, () => 100)) }), 100);
});

test("the server's 5-minute tape gives the history; the live minute candles win their own buckets", () => {
  const fineBars = Array.from({ length: 40 }, (_, index) => ({ time: et("2026-11-24T09:30:00") + index * 300, open: 100, high: 100, low: 100, close: 100 + index }));
  // The live tape re-tells the last 5-minute candle with a newer close.
  const lastStart = fineBars[39].time;
  const liveBars = [0, 1, 2].map((minute) => ({ time: lastStart + minute * 60, open: 139, high: 160, low: 130, close: minute === 2 ? 150 : 139 }));
  const want = ema20([...fineBars.slice(0, 39).map((bar) => bar.close), 150]);
  assert.equal(roiAutoEma({ fineBars, liveBars }), want);
  assert.equal(roiAutoEma({ fineBars }), ema20(fineBars.map((bar) => bar.close)));
});

test("phone and web agree: the EMA does not depend on the chart's timeframe or saved side", () => {
  // roiAutoEma reads only the two shared tapes, so every timeframe gets the same line and the same side.
  const fineBars = Array.from({ length: 60 }, (_, index) => ({ time: et("2026-11-24T09:30:00") + index * 300, open: 1, high: 1, low: 1, close: 200 - index * 0.2 }));
  const level = roiAutoEma({ fineBars });
  assert.ok(level > 0);
  assert.deepEqual(["PUT", "CALL"].map((current) => roiAutoSide({ spot: level * 1.01, level, current })), ["CALL", "CALL"]);
  assert.deepEqual(["PUT", "CALL"].map((current) => roiAutoSide({ spot: level * 0.99, level, current })), ["PUT", "PUT"]);
});

test("the card says why it picked the side", () => {
  assert.equal(roiAutoNote({ ticker: "AAPL", spot: 173.2, level: 172.5, side: "CALL" }), "Auto: Call · AAPL 173.20 is above the 20 EMA (5m) 172.50");
  assert.equal(roiAutoNote({ ticker: "AAPL", spot: 171, level: 172.5, side: "PUT" }), "Auto: Put · AAPL 171.00 is below the 20 EMA (5m) 172.50");
  assert.equal(roiAutoNote({ ticker: "AAPL", spot: 172.52, level: 172.5, side: "PUT" }), "Auto: Put · AAPL 172.52 is right at the 20 EMA (5m) 172.50, side kept");
  assert.equal(roiAutoNote({ ticker: "AAPL", spot: 171, level: 0, side: "PUT" }), "Auto: waiting for the 20 EMA (5m) · Put kept");
});


// 2026-12-03 (his "From chart remove both"): Call, Put and Auto only. A plan saved with Both on shows its own side.
test("which toolbar button is lit, and the phone button's order", () => {
  assert.equal(roiViewOf(null), "");
  assert.equal(roiViewOf({ side: "PUT" }), "PUT");
  assert.equal(roiViewOf({ side: "CALL", both: true }), "CALL", "an old Both plan draws its own side");
  assert.equal(roiViewOf({ side: "PUT", both: true }), "PUT");
  assert.equal(roiViewOf({ side: "PUT", auto: true }), "AUTO");
  assert.deepEqual(["CALL", "PUT", "AUTO"].map(roiNextView), ["PUT", "AUTO", "CALL"]);
  assert.equal(roiNextView("BOTH"), "CALL", "no Both step left");
});

// 2026-12-03 e2e: two AAPL panels (5m and 1h) before the bell; the 1h panel's minute tape had fallen behind (348.46
// against 350.95), so the two read different prices and 20 EMAs. Every panel of a ticker now uses the freshest reading.
test("a reading names its newest candle, price and 20 EMA", () => {
  const fineBars = Array.from({ length: 30 }, (_, index) => ({ time: et("2026-11-24T09:30:00") + index * 300, open: 1, high: 1, low: 1, close: 100 + index }));
  const liveBars = minutes("2026-11-24T12:00:00", [140, 141]);
  assert.deepEqual(roiAutoReading({ liveBars, fineBars }), { at: et("2026-11-24T12:01:00"), spot: 141, level: roiAutoEma({ liveBars, fineBars }) });
  assert.deepEqual(roiAutoReading({}), { at: 0, spot: 0, level: 0 });
});

test("panels of one ticker share the freshest reading; an older one never replaces it", () => {
  const seen = [];
  const stop = subscribeRoiAutoReadings(() => seen.push(getRoiAutoReading("ZZZ")));
  const fresh = { at: 2000, spot: 350.95, level: 348.39 };
  const stale = { at: 1000, spot: 348.46, level: 348.15 };
  assert.deepEqual(publishRoiAutoReading("ZZZ", stale), stale);
  assert.deepEqual(publishRoiAutoReading("ZZZ", fresh), fresh);
  assert.deepEqual(publishRoiAutoReading("ZZZ", stale), fresh, "the stale panel gets the fresh panel's reading");
  assert.deepEqual(getRoiAutoReading("zzz"), fresh, "ticker case does not matter");
  assert.deepEqual(publishRoiAutoReading("ZZZ", { at: 2000, spot: 351, level: 348.4 }), { at: 2000, spot: 351, level: 348.4 }, "same minute: the newer price");
  assert.deepEqual(publishRoiAutoReading("ZZZ", { at: 0, spot: 0, level: 0 }), { at: 2000, spot: 351, level: 348.4 }, "an empty tape changes nothing");
  assert.equal(getRoiAutoReading("NONE"), null);
  stop();
  assert.equal(seen.length, 3, "listeners hear only real changes");
});
