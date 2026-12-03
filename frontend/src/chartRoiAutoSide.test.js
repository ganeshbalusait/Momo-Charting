// Unit (2026-11-26, "I have to choose call or puts or both, can we do automatic based on trend" -> "Build it now"):
// Auto picks the ROI side from today's open. Above the open = Call, below = Put. It was the one trend rule that
// pointed the right way in every sample of the Mag7 back-test (a small lean, not a sure thing).
import assert from "node:assert/strict";
import test from "node:test";

import { AUTO_SIDE_BAND, roiAutoNote, roiAutoOpen, roiAutoPhase, roiAutoSide, roiNextView, roiSessionOpen, roiViewOf } from "./chartRoiAutoSide.js";

const et = (text) => Math.floor(new Date(`${text}-05:00`).getTime() / 1000); // November: ET = UTC-5
const NOON = new Date("2026-11-25T12:00:00-05:00");
const bar = (text, open) => ({ time: et(text), open, high: open + 1, low: open - 1, close: open });

test("above today's open is a call, below is a put", () => {
  assert.equal(roiAutoSide({ spot: 101, open: 100, current: "PUT" }), "CALL");
  assert.equal(roiAutoSide({ spot: 99, open: 100, current: "CALL" }), "PUT");
});

test("right at the open the side does not flip back and forth", () => {
  assert.equal(AUTO_SIDE_BAND, 0.0005);
  assert.equal(roiAutoSide({ spot: 100.04, open: 100, current: "PUT" }), "PUT", "inside the band: stay");
  assert.equal(roiAutoSide({ spot: 99.96, open: 100, current: "CALL" }), "CALL", "inside the band: stay");
  assert.equal(roiAutoSide({ spot: 100.05, open: 100, current: "PUT" }), "CALL", "at the band edge it switches");
  assert.equal(roiAutoSide({ spot: 99.95, open: 100, current: "CALL" }), "PUT");
});

test("with no open or no price Auto decides nothing", () => {
  assert.equal(roiAutoSide({ spot: 101, open: 0, current: "PUT" }), null);
  assert.equal(roiAutoSide({ spot: 0, open: 100, current: "PUT" }), null);
  assert.equal(roiAutoSide({ spot: Number.NaN, open: 100 }), null);
});

test("today's open is the 9:30 candle's open on an intraday chart", () => {
  const chartBars = [bar("2026-11-24T15:55:00", 170), bar("2026-11-25T08:00:00", 171.2), bar("2026-11-25T09:30:00", 172.5), bar("2026-11-25T09:35:00", 173)];
  assert.equal(roiSessionOpen({ chartBars, now: NOON }), 172.5);
});

test("on a daily chart today's open comes from today's daily candle", () => {
  const dailyBars = [{ date: "2026-11-24", open: 169, high: 171, low: 168, close: 170 }, { date: "2026-11-25", open: 172.4, high: 174, low: 172, close: 173 }];
  assert.equal(roiSessionOpen({ dailyBars, chartBars: [], now: NOON }), 172.4);
  assert.equal(roiSessionOpen({ dailyBars: [{ time: et("2026-11-25T00:00:00"), open: 172.4 }], now: NOON }), 172.4, "a daily bar with a time, no date");
});

test("the intraday 9:30 candle wins over the daily candle for the same day", () => {
  const dailyBars = [{ date: "2026-11-25", open: 171.9 }];
  assert.equal(roiSessionOpen({ dailyBars, chartBars: [bar("2026-11-25T09:30:00", 172.5)], now: NOON }), 172.5);
});

test("no open before 9:30, on a day with no session, or from yesterday's candles", () => {
  const chartBars = [bar("2026-11-25T09:30:00", 172.5)];
  assert.equal(roiSessionOpen({ chartBars: [bar("2026-11-25T08:00:00", 171)], dailyBars: [{ date: "2026-11-25", open: 171 }], now: new Date("2026-11-25T09:10:00-05:00") }), 0, "premarket");
  assert.equal(roiSessionOpen({ chartBars, dailyBars: [{ date: "2026-11-25", open: 172.4 }], now: new Date("2026-11-26T12:00:00-05:00") }), 0, "holiday: yesterday's open is not today's");
  assert.equal(roiSessionOpen({ chartBars: [bar("2026-11-25T12:00:00", 174)], now: NOON }), 0, "a 4-hour candle starting at noon is not the open");
  assert.equal(roiSessionOpen({}), 0);
});

// 2026-12-03 (his "I clicked auto and ROI ... it says puts on my app but the web version says calls"): before 9:30,
// on a weekend or a holiday there was no open, so Auto kept whatever side each browser had saved, and his phone and
// the web disagreed. Now Auto reads the last session's 9:30 open then, so every screen works from the same numbers.
test("before 9:30 Auto uses the last session's 9:30 open, not what the browser saved", () => {
  const chartBars = [bar("2026-11-24T09:30:00", 170), bar("2026-11-24T09:35:00", 170.4), bar("2026-11-24T15:55:00", 171),
    bar("2026-11-24T19:00:00", 171.5), bar("2026-11-25T04:00:00", 171.2), bar("2026-11-25T08:00:00", 171.8)];
  const early = new Date("2026-11-25T09:10:00-05:00");
  assert.deepEqual(roiAutoOpen({ chartBars, now: early }), { open: 170, day: "2026-11-24", today: false });
  assert.equal(roiSessionOpen({ chartBars, now: early }), 0, "today's open alone still waits for 9:30");
  // The phone saved Put, the web saved Call: both now draw the same side.
  const { open } = roiAutoOpen({ chartBars, now: early });
  assert.equal(roiAutoSide({ spot: 171.8, open, current: "PUT" }), "CALL");
  assert.equal(roiAutoSide({ spot: 171.8, open, current: "CALL" }), "CALL");
  assert.equal(roiAutoSide({ spot: 168, open, current: "CALL" }), "PUT");
  assert.equal(roiAutoSide({ spot: 168, open, current: "PUT" }), "PUT");
});

test("after 9:30 it is today's open, from the 9:30 candle or today's daily candle", () => {
  const chartBars = [bar("2026-11-24T09:30:00", 170), bar("2026-11-25T08:00:00", 171), bar("2026-11-25T09:30:00", 172.5), bar("2026-11-25T09:35:00", 173)];
  assert.deepEqual(roiAutoOpen({ chartBars, now: NOON }), { open: 172.5, day: "2026-11-25", today: true });
  assert.deepEqual(roiAutoOpen({ dailyBars: [{ date: "2026-11-24", open: 169 }, { date: "2026-11-25", open: 172.4 }], now: NOON }),
    { open: 172.4, day: "2026-11-25", today: true });
  // A 4-hour chart has no 9:30 candle: today's daily candle is newer than any intraday open, so it wins.
  assert.deepEqual(roiAutoOpen({ chartBars: [bar("2026-11-24T09:30:00", 170), bar("2026-11-25T12:00:00", 174)],
    dailyBars: [{ date: "2026-11-25", open: 172.4 }], now: NOON }), { open: 172.4, day: "2026-11-25", today: true });
});

test("weekends, holidays and a premarket daily candle use the last real session", () => {
  const dailyBars = [{ date: "2026-11-25", open: 172.4 }, { date: "2026-11-27", open: 180 }];
  assert.deepEqual(roiAutoOpen({ dailyBars, now: new Date("2026-11-28T12:00:00-05:00") }), { open: 180, day: "2026-11-27", today: false }, "Saturday");
  assert.deepEqual(roiAutoOpen({ dailyBars: dailyBars.slice(0, 1), now: new Date("2026-11-26T12:00:00-05:00") }),
    { open: 172.4, day: "2026-11-25", today: false }, "Thanksgiving: Wednesday's open");
  // A daily candle for today that shows up before 9:30 has a premarket open, not the session's.
  assert.deepEqual(roiAutoOpen({ dailyBars: [{ date: "2026-11-24", open: 169 }, { date: "2026-11-25", open: 171 }], now: new Date("2026-11-25T08:00:00-05:00") }),
    { open: 169, day: "2026-11-24", today: false });
  assert.deepEqual(roiAutoOpen({ dailyBars: [{ time: et("2026-11-24T00:00:00") + 5 * 3600, open: 169 }], now: new Date("2026-11-25T08:00:00-05:00") }),
    { open: 169, day: "2026-11-24", today: false }, "a daily bar with a time, no date");
  assert.deepEqual(roiAutoOpen({}), { open: 0, day: "", today: false });
  assert.deepEqual(roiAutoOpen({ chartBars: [bar("2026-11-25T12:00:00", 174)], now: NOON }), { open: 0, day: "", today: false }, "no 9:30 candle and no daily: nothing");
});

test("across a clock change the last session's 9:30 candle is still found", () => {
  // Friday 2026-10-30 is daylight time (UTC-4); Monday 2026-11-02 is standard time (UTC-5).
  const chartBars = [{ time: Math.floor(new Date("2026-10-30T09:30:00-04:00").getTime() / 1000), open: 250 },
    { time: Math.floor(new Date("2026-10-30T09:35:00-04:00").getTime() / 1000), open: 251 },
    { time: Math.floor(new Date("2026-11-02T07:00:00-05:00").getTime() / 1000), open: 252 }];
  assert.deepEqual(roiAutoOpen({ chartBars, now: new Date("2026-11-02T08:00:00-05:00") }), { open: 250, day: "2026-10-30", today: false });
});

// 2026-12-03 review: the open must not depend on the chart's timeframe. A 1h / 2h / 4h / daily chart has no candle
// starting at 9:30, so it used the daily candle, whose open can be an overnight print (AAPL 12-01: 353.88 vs the real
// 9:30 open 350.82), and a phone on 1h and the web on 5m disagreed. The open now comes from the same minute tape that
// every timeframe is built from.
test("every timeframe uses the same open: the minute tape's 9:30 candle, not the chart's own candles", () => {
  const liveBars = [bar("2026-11-24T04:00:00", 165), bar("2026-11-24T09:29:00", 166), bar("2026-11-24T09:30:00", 170),
    bar("2026-11-24T09:31:00", 170.5), bar("2026-11-24T16:00:00", 168)];
  const hourly = [bar("2026-11-24T09:00:00", 166), bar("2026-11-24T10:00:00", 170.4)];
  const fourHour = [bar("2026-11-24T05:00:00", 165), bar("2026-11-24T09:00:00", 166)];
  const dailyBars = [{ date: "2026-11-24", open: 165 }];   // built from the extended tape: its open is the 04:00 print
  const night = new Date("2026-11-24T22:00:00-05:00");
  const want = { open: 170, day: "2026-11-24", today: true };
  for (const chartBars of [liveBars, hourly, fourHour, dailyBars, []]) {
    assert.deepEqual(roiAutoOpen({ liveBars, chartBars, dailyBars, now: night }), want);
  }
  assert.equal(roiAutoSide({ spot: 168, open: roiAutoOpen({ liveBars, chartBars: hourly, dailyBars, now: night }).open, current: "CALL" }), "PUT");
});

test("the minute tape wins over the 5-minute tape; each is used when it is the one that has the newest session", () => {
  const night = new Date("2026-11-25T08:00:00-05:00");
  const liveBars = [bar("2026-11-24T09:30:00", 170), bar("2026-11-25T07:00:00", 171)];
  const fineBars = [bar("2026-11-24T09:30:00", 170.2), bar("2026-11-25T07:00:00", 171)];
  assert.deepEqual(roiAutoOpen({ liveBars, fineBars, now: night }), { open: 170, day: "2026-11-24", today: false });
  // A slim first paint whose minute tape starts after the last 9:30: the 5-minute tape still has it.
  assert.deepEqual(roiAutoOpen({ liveBars: [bar("2026-11-24T15:00:00", 169)], fineBars, now: night }), { open: 170.2, day: "2026-11-24", today: false });
  // A newer session in the 5-minute tape beats an older one in the minute tape.
  assert.deepEqual(roiAutoOpen({ liveBars: [bar("2026-11-21T09:30:00", 160)], fineBars, now: night }), { open: 170.2, day: "2026-11-24", today: false });
  // The daily candle only when no tape has that session at all.
  assert.deepEqual(roiAutoOpen({ liveBars, dailyBars: [{ date: "2026-11-24", open: 165 }], now: night }), { open: 170, day: "2026-11-24", today: false });
});

test("the clock phase changes at midnight ET and at 9:30 ET, so a screen left open relabels its open", () => {
  assert.equal(roiAutoPhase(new Date("2026-11-27T14:00:00-05:00")), "2026-11-27|open");
  assert.equal(roiAutoPhase(new Date("2026-11-28T00:01:00-05:00")), "2026-11-28|pre");
  assert.equal(roiAutoPhase(new Date("2026-11-28T09:29:00-05:00")), "2026-11-28|pre");
  assert.equal(roiAutoPhase(new Date("2026-11-28T09:30:00-05:00")), "2026-11-28|open");
});

test("the note names the last session's open when there is no open today yet", () => {
  assert.equal(roiAutoNote({ ticker: "AAPL", spot: 171, open: 172.5, openDay: "2026-11-24", side: "PUT" }),
    "Auto: Put · AAPL 171.00 is below the last session's open 172.50 (Nov 24)");
  assert.equal(roiAutoNote({ ticker: "AAPL", spot: 173.2, open: 172.5, openDay: "2026-11-27", side: "CALL" }),
    "Auto: Call · AAPL 173.20 is above the last session's open 172.50 (Nov 27)");
  assert.equal(roiAutoNote({ ticker: "AAPL", spot: 172.52, open: 172.5, openDay: "2026-11-24", side: "PUT" }),
    "Auto: Put · AAPL 172.52 is right at the last session's open 172.50 (Nov 24), side kept");
});

test("the note says the side and why, in plain words", () => {
  assert.equal(roiAutoNote({ ticker: "AAPL", spot: 173.2, open: 172.5, side: "CALL" }), "Auto: Call · AAPL 173.20 is above today's open 172.50");
  assert.equal(roiAutoNote({ ticker: "AAPL", spot: 171, open: 172.5, side: "PUT" }), "Auto: Put · AAPL 171.00 is below today's open 172.50");
  assert.equal(roiAutoNote({ ticker: "AAPL", spot: 172.52, open: 172.5, side: "PUT" }), "Auto: Put · AAPL 172.52 is right at today's open 172.50, side kept");
  assert.equal(roiAutoNote({ ticker: "AAPL", spot: 171, open: 0, side: "PUT" }), "Auto: waiting for today's open (9:30 AM ET) · Put kept");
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
