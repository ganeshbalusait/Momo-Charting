// The VCP plan on the chart, end to end (2026-12-05). Ganesh: "Can we build
// like this for VCP scanner?" ... "In chart I will get the vcp entry target
// and exit?" ... "Go". The chart specs answer the chart's candles with a fixed
// daily tape and GET /api/momx-scanner/chart-pattern with a VCP on that tape.
// The VCP list itself moved to the Long Term page on 2026-12-06 ("Move it to
// long term and use our watchlist tickers"): its specs are in
// long-term-vcp.e2e.test.mjs.

import assert from "node:assert/strict";

import { PHONE, e2eTest, overflowsSideways } from "./harness.mjs";
import { card, openIndicators, studyCheckbox, waitForTape, withCharts } from "./charts-core.helpers.mjs";
import { chartAggregationBucketTime } from "../../frontend/src/chartAggregation.js";

const PATTERN = "GET /api/momx-scanner/chart-pattern";

function setup(overrides = {}) {
  return {
    status: "near", trendOk: true, rs: 91, pivot: 85.32, entry: 85.33, close: 83.1, distancePct: -2.6, extended: false,
    contractions: [
      { from: "2026-09-24", fromPrice: 85.32, to: "2026-10-09", toPrice: 74.1, depthPct: 13.2 },
      { from: "2026-10-27", fromPrice: 84.9, to: "2026-11-06", toPrice: 78.9, depthPct: 7.1 },
      { from: "2026-11-20", fromPrice: 85.1, to: "2026-11-26", toPrice: 81.6, depthPct: 4.1 },
    ],
    baseStart: "2026-09-24", baseBars: 50, volumeRatio: 0.64, volumeDry: true, avgVolume: 6_400_000,
    breakoutVolume: 8_960_000, todayVolumeRatio: null, breakoutPeriod: null,
    stop: 79.86, stopPct: 6.4, target2R: 96.26, target20: 102.38, exitMa: 80.95, exitMaLabel: "50-day",
    ...overrides,
  };
}

// ---- the chart -------------------------------------------------------------
// A fixed daily tape (no live feed needed): a 230-session rise from 50 to 100,
// then a three-contraction base (-14%, -6.1%, -4%) ending Fri 2026-12-04.

function tradingDays(count, end = Date.UTC(2026, 11, 4)) {
  const out = [];
  for (let t = end; out.length < count; t -= 86_400_000) {
    const day = new Date(t).getUTCDay();
    if (day !== 0 && day !== 6) out.unshift(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

const legs = (points, steps) => points.slice(1).flatMap((to, i) => {
  const from = points[i];
  return Array.from({ length: steps[i] }, (_, k) => from + ((to - from) * (k + 1)) / steps[i]);
});
const BASE_POINTS = [100, 86, 98, 92, 97.5, 93.6, 96];
const BASE_STEPS = [8, 8, 6, 6, 5, 4];
const CLOSES = [50, ...legs([50, 100], [230]), ...legs(BASE_POINTS, BASE_STEPS)];
const DATES = tradingDays(CLOSES.length);
const BASE_AT = 231;                       // index of the base's first high (100)
const turn = (n) => DATES[BASE_AT + BASE_STEPS.slice(0, n).reduce((a, b) => a + b, 0)];
const bucket = (date) => {
  const [y, m, d] = date.split("-").map(Number);
  return chartAggregationBucketTime(Date.UTC(y, m - 1, d, 15) / 1000, 1440);
};
const DAILY = CLOSES.map((close, i) => ({
  time: bucket(DATES[i]), open: close * 0.998, high: close * 1.004, low: close * 0.996, close, volume: 1_000_000,
}));
const LAST_MINUTES = Array.from({ length: 30 }, (_, i) => ({
  time: Date.UTC(2026, 11, 4, 20, 30 + i) / 1000, open: 96, high: 96.1, low: 95.9, close: 96, volume: 1000,
}));

const tape = (read) => (/historyStatus=true/.test(read.search)
  ? { json: { symbol: "AAPL", historyReady: true, refreshing: false, hasBars: true, warming: false } }
  : { json: {
    symbol: "AAPL", source: "e2e fixture", bars: LAST_MINUTES, fineStudyBars: LAST_MINUTES, studyBars: [], dailyBars: DAILY,
    historyLoading: false, refreshing: false, error: "", tapeStale: false, updatedAt: new Date().toISOString(),
  } });

const VCP_PLAN = setup({
  baseStart: turn(0),
  contractions: [
    { from: turn(0), fromPrice: 100, to: turn(1), toPrice: 86, depthPct: 14 },
    { from: turn(2), fromPrice: 98, to: turn(3), toPrice: 92, depthPct: 6.1 },
    { from: turn(4), fromPrice: 97.5, to: turn(5), toPrice: 93.6, depthPct: 4 },
  ],
  pivot: 100, entry: 100.01, close: 96, stop: 92, target2R: 116.03, target20: 120, exitMa: 95.2,
});

const chartReads = (withVcp) => ({
  "GET /api/oi-finder-chart": tape,
  "GET /api/live-chart-quotes": { json: { rows: [] } },
  "GET /api/live-market-stream": { status: 503, json: { error: "e2e: no live stream for the fixture chart" } },
  [PATTERN]: (read) => {
    const symbol = new URLSearchParams(read.search).get("symbol");
    return { json: { ok: true, symbol, source: "fetched", patterns: { Monthly: null, Weekly: null, Daily: null },
      vcp: { Daily: withVcp() ? VCP_PLAN : null, Weekly: null } } };
  },
});

const vcpTags = (page) => card(page).getAttribute("data-chart-vcp");
const EXPECTED_TAGS = "D VCP Near pivot · entry 100.01 | VCP stop 92.00 | VCP 2R 116.03 | VCP +20% 120.00 | VCP exit < 50-day 95.20";

e2eTest("a Daily chart draws the VCP plan: contractions, entry, stop, targets and exit; the switch turns it off and on", async () => {
  await withCharts({ workspace: { symbols: ["AAPL"], timeframes: ["D"] }, fakeReads: chartReads(() => true) }, async (app) => {
    const { page } = app;
    await waitForTape(page, { symbol: "AAPL", timeframe: "D" });
    await page.waitForFunction(() => /VCP/.test(document.querySelector("section.oi-finder-chart-card[data-tape-length]")?.dataset.chartVcp || ""),
      null, { timeout: 30_000 });
    assert.equal(await vcpTags(page), EXPECTED_TAGS);
    // 3 contractions + entry, stop, 2 targets, exit; 6 turns circled; the base shaded.
    assert.equal(Number(await card(page).getAttribute("data-chart-pattern-lines")), 8);
    assert.equal(Number(await card(page).getAttribute("data-chart-pattern-marks")), 6);
    assert.equal(Number(await card(page).getAttribute("data-chart-pattern-fills")), 1);
    const popover = await openIndicators(page);
    const box = studyCheckbox(popover, "VCP plan");
    assert.equal(await box.isChecked(), true, "the VCP plan is on by default on a Daily chart");
    await box.click();
    await page.waitForFunction(() => document.querySelector("section.oi-finder-chart-card[data-tape-length]")?.dataset.chartVcp === "",
      null, { timeout: 15_000 });
    assert.equal(Number(await card(page).getAttribute("data-chart-pattern-lines")), 0);
    await box.click();
    await page.waitForFunction(() => /VCP/.test(document.querySelector("section.oi-finder-chart-card[data-tape-length]")?.dataset.chartVcp || ""),
      null, { timeout: 15_000 });
    assert.deepEqual(app.pageErrors, []);
  });
}, { timeout: 240_000 });

e2eTest("a ticker with no VCP draws nothing on its Daily chart", async () => {
  await withCharts({ workspace: { symbols: ["AAPL"], timeframes: ["D"] }, fakeReads: chartReads(() => false) }, async (app) => {
    const { page } = app;
    await waitForTape(page, { symbol: "AAPL", timeframe: "D" });
    await page.waitForTimeout(1_500);
    assert.ok(app.reads.some((read) => read.path === "/api/momx-scanner/chart-pattern"), "the D chart asked");
    assert.equal(await vcpTags(page), "");
    assert.deepEqual(app.pageErrors, []);
  });
}, { timeout: 240_000 });

e2eTest("on a phone the Daily VCP plan is drawn with nothing pushed off the side", async () => {
  await withCharts({ viewport: PHONE, workspace: { symbols: ["AAPL"], timeframes: ["D"] }, fakeReads: chartReads(() => true) }, async (app) => {
    const { page } = app;
    await waitForTape(page, { symbol: "AAPL", timeframe: "D" });
    await page.waitForFunction(() => /VCP/.test(document.querySelector("section.oi-finder-chart-card[data-tape-length]")?.dataset.chartVcp || ""),
      null, { timeout: 30_000 });
    assert.equal(await vcpTags(page), EXPECTED_TAGS);
    assert.equal(await overflowsSideways(page), false);
    assert.deepEqual(app.pageErrors, []);
  });
}, { timeout: 240_000 });
