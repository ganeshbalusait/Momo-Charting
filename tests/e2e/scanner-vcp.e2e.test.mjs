// VCP Daily / Weekly list and the VCP plan on the chart, end to end
// (2026-12-05). Ganesh: "Can we build like this for VCP scanner?" ... "In
// chart I will get the vcp entry target and exit?" ... "Go".
// The list is a fixture (fakeReads) so nothing depends on the market; the
// chart specs answer the chart's candles with a fixed daily tape and
// GET /api/momx-scanner/chart-pattern with a VCP on that tape.

import assert from "node:assert/strict";

import { PHONE, e2eTest, overflowsSideways, withApp } from "./harness.mjs";
import { STAMP, boardReads, boardReady } from "./scanner-board-fixtures.mjs";
import { card, openIndicators, studyCheckbox, waitForTape, withCharts } from "./charts-core.helpers.mjs";
import { chartAggregationBucketTime } from "../../frontend/src/chartAggregation.js";

const VIEW = "MomX Scanner";
const BLOCK = "[data-testid='momx-vcp']";
const PATTERN = "GET /api/momx-scanner/chart-pattern";

const entry = (name, count, { builtIn = true, derived = false, ...extra } = {}) => ({
  name, count, builtAt: STAMP, warming: false, builtIn, derived, ...extra,
});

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

function vcpLists(active, tf = "Daily", { market = true } = {}) {
  const weekly = tf === "Weekly";
  return {
    active,
    maxLists: 6,
    lists: [
      entry("Mag7", 10),
      entry("Watchlist", 370),
      entry(`VCP ${tf}`, weekly ? 1 : 2, {
        derived: true,
        vcp: true,
        timeframe: tf,
        timeframes: ["Daily", "Weekly"],
        market: {
          ok: market,
          symbols: {
            SPY: { close: 681.2, ema: 640.4, above: market, period: "2026-11" },
            QQQ: { close: 612.9, ema: 571.3, above: market, period: "2026-11" },
          },
        },
        vcpSetups: weekly ? {
          RTX: setup({ pivot: 180.5, entry: 180.51, close: 176.2, distancePct: -2.4, baseBars: 14, exitMaLabel: "10-week", stop: 166.06, target2R: 209.4, target20: 216.6, exitMa: 170.3 }),
        } : {
          NVDA: setup({ status: "breakout", pivot: 160.5, entry: 160.51, close: 166.4, distancePct: 3.7, breakoutPeriod: "2026-12-03", todayVolumeRatio: 1.9, stop: 147.66, target2R: 186.2, target20: 192.6, exitMa: 151.2 }),
          DAL: setup(),
          WRBY: setup({ trendOk: false, status: "forming", pivot: 18.4, entry: 18.41, close: 16.9, distancePct: -8.2, stop: 16.93, target2R: 21.36, target20: 22.08, exitMa: 17.1 }),
        },
      }),
    ],
  };
}

const storage = (active) => ({ "momx.scanner.activeList": active, "momx-auto-cards-on": "0" });
const reads = (active, tf, options) => boardReads({ lists: () => vcpLists(active, tf, options) });
const rowTexts = async (page) => (await page.locator(`${BLOCK} [data-testid='momx-vcp-row']`).allInnerTexts())
  .map((text) => text.replace(/\s+/g, " ").trim());

e2eTest("the VCP Daily list shows the market filter, stage counts and each setup's entry, stop, targets and exit", async () => {
  await withApp({ view: VIEW, storage: storage("VCP Daily"), fakeReads: reads("VCP Daily") }, async (app) => {
    await boardReady(app.page);
    const block = app.page.locator(BLOCK);
    await block.waitFor({ timeout: 10_000 });
    assert.equal((await block.locator("[data-testid='momx-vcp-market']").innerText()).trim(), "Market filter: GREEN");
    const head = (await block.locator(".momx-vcp-head").innerText()).replace(/\s+/g, " ");
    assert.match(head, /1 breakout 1 near pivot 0 forming 1 shape only/);
    const rows = await rowTexts(app.page);
    assert.equal(rows.length, 3);
    assert.match(rows[0], /^NVDA Breakout Dec 3 13\.2 → 7\.1 → 4\.1/);
    assert.match(rows[1], /^DAL Near pivot .*85\.33 pivot 85\.32 .*79\.86 .*96\.26 2R · \+20% 102\.38 close < 50-day 80\.95/);
    assert.match(rows[2], /^WRBY Forming/);
    // The shape-only setup sits under its own heading, below the members.
    assert.match(await block.locator("tbody.is-shape .momx-vcp-group").innerText(), /Shape only/);
    assert.equal(await block.locator("tbody.is-shape [data-testid='momx-vcp-row']").count(), 1);
    assert.match(await block.locator(".momx-breakout-note").innerText(), /Minervini trend template/);
    // The same chart dropdown as the Breakout lists: Daily / Weekly.
    const dropdown = app.page.locator("[data-testid='momx-ema-tf']");
    assert.equal(await dropdown.inputValue(), "Daily");
    assert.deepEqual(await dropdown.locator("option").allInnerTexts(), ["Daily", "Weekly"]);
    assert.equal((await app.page.locator("label[for='momx-ema-tf']").innerText()).trim(), "Chart:");
    assert.ok(app.reads.some((read) => read.path === "/api/momx-scanner" && /list=VCP(\+|%20)Daily/.test(read.search)));
    assert.deepEqual(app.pageErrors, []);
  });
});

e2eTest("a RED market filter says to halve size or wait", async () => {
  await withApp({ view: VIEW, storage: storage("VCP Daily"), fakeReads: reads("VCP Daily", "Daily", { market: false }) }, async (app) => {
    await boardReady(app.page);
    const badge = app.page.locator(`${BLOCK} [data-testid='momx-vcp-market']`);
    await badge.waitFor({ timeout: 10_000 });
    assert.equal((await badge.innerText()).trim(), "Market filter: RED");
    assert.match(await app.page.locator(`${BLOCK} .momx-vcp-market-detail`).innerText(), /Half size, or wait/);
    assert.deepEqual(app.pageErrors, []);
  });
});

e2eTest("the Chart dropdown switches VCP Daily to VCP Weekly", async () => {
  let tf = "Daily";
  const fakeReads = boardReads({ lists: () => vcpLists(`VCP ${tf}`, tf) });
  const fakeWrites = { "POST /api/momx-scanner/ema-timeframe": () => {
    tf = "Weekly";
    return { json: { ok: true, list: "VCP Weekly", previous: "VCP Daily", active: "VCP Weekly" } };
  } };
  await withApp({ view: VIEW, storage: storage("VCP Daily"), fakeReads, fakeWrites }, async (app) => {
    await boardReady(app.page);
    const dropdown = app.page.locator("[data-testid='momx-ema-tf']");
    await dropdown.waitFor({ timeout: 10_000 });
    await dropdown.selectOption("Weekly");
    await app.page.waitForFunction(() => document.querySelector(".momx-listbtn-name")?.textContent.trim() === "VCP Weekly", null, { timeout: 15_000 });
    const sent = app.writes.filter((write) => write.path === "/api/momx-scanner/ema-timeframe");
    assert.equal(sent.length, 1);
    assert.deepEqual(JSON.parse(sent[0].body), { vcp: true, timeframe: "Weekly" });
    await app.page.waitForFunction(() => /RTX/.test(document.querySelector("[data-testid='momx-vcp']")?.textContent || ""), null, { timeout: 10_000 });
    const rows = await rowTexts(app.page);
    assert.equal(rows.length, 1);
    assert.match(rows[0], /^RTX Near pivot .*14-wk base .*close < 10-week 170\.30/);
    assert.match(await app.page.locator(`${BLOCK} .momx-breakout-note`).innerText(), /Weekly VCP/);
    assert.equal(await app.page.locator(".momx-ema-tf-error").count(), 0);
    assert.deepEqual(app.pageErrors, []);
  });
});

e2eTest("an empty VCP list says so", async () => {
  const lists = () => {
    const doc = vcpLists("VCP Daily");
    doc.lists[2] = { ...doc.lists[2], count: 0, vcpSetups: {} };
    return doc;
  };
  await withApp({ view: VIEW, storage: storage("VCP Daily"), fakeReads: boardReads({ lists }) }, async (app) => {
    await boardReady(app.page);
    const empty = app.page.locator(`${BLOCK} [data-testid='momx-vcp-empty']`);
    await empty.waitFor({ timeout: 10_000 });
    assert.equal((await empty.innerText()).trim(), "No daily VCP setups on the Watchlist right now.");
    assert.deepEqual(app.pageErrors, []);
  });
});

e2eTest("on a phone the VCP table scrolls inside itself and the page never scrolls sideways", async () => {
  await withApp({ view: VIEW, viewport: PHONE, storage: storage("VCP Daily"), fakeReads: reads("VCP Daily") }, async (app) => {
    await boardReady(app.page);
    const block = app.page.locator(BLOCK);
    await block.waitFor({ timeout: 10_000 });
    for (const selector of ["[data-testid='momx-vcp-market']", ".momx-vcp-scroll", ".momx-breakout-note", "[data-testid='momx-ema-tf']"]) {
      const box = await app.page.locator(selector).first().boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= PHONE.width + 1, `${selector} at ${JSON.stringify(box)} is cut off`);
    }
    const ticker = await block.locator("[data-testid='momx-vcp-ticker']").first().boundingBox();
    assert.ok(ticker && ticker.x >= 0 && ticker.x + ticker.width <= PHONE.width, "the first ticker is on screen");
    assert.equal(await overflowsSideways(app.page), false);
    assert.deepEqual(app.pageErrors, []);
  });
});

e2eTest("clicking a VCP ticker opens it on the Daily chart", async () => {
  await withApp({ view: VIEW, storage: storage("VCP Daily"), fakeReads: reads("VCP Daily") }, async (app) => {
    await boardReady(app.page);
    const ticker = app.page.locator(`${BLOCK} [data-testid='momx-vcp-ticker']`, { hasText: "DAL" });
    await ticker.waitFor({ timeout: 10_000 });
    await ticker.click();
    await app.page.waitForFunction(() => [...document.querySelectorAll("section.oi-finder-chart-card")]
      .some((node) => node.dataset.chartSymbol === "DAL" && node.dataset.chartTimeframe === "D"), null, { timeout: 60_000, polling: 500 });
    assert.deepEqual(app.pageErrors, []);
  });
}, { timeout: 180_000 });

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
