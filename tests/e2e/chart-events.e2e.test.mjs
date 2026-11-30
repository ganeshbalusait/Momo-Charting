// Chart news and earnings icons (2026-11-28), end to end in the real app.
//
// Under the candles: a green E on an earnings day, a purple bolt on a day with
// headlines. Tapping the bolt opens "Headlines for AAPL" (AI bullets, then the
// headlines); tapping the E opens the earnings card. One toolbar button hides
// the icons.
//
// The real AAPL daily chart is used (read only). The news, the earnings and
// the AI bullets are fixtures dated relative to today, so the icons always land
// on candles the chart has, and no AI call is made.
import assert from "node:assert/strict";

import { PHONE, e2eTest, overflowsSideways } from "./harness.mjs";
import { noPageErrors, readStorage } from "./charts-studies-helpers.mjs";
import { card, waitForTape, withCharts } from "./charts-core.helpers.mjs";

const STRIP = '[data-testid="chart-events"]';
const NEWS = '[data-testid="chart-events-news"]';
const EARNINGS = '[data-testid="chart-events-earnings"]';
const TOGGLE = 'button.oi-finder-chart-events-toggle';

const DAY = 86_400_000;
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
// A weekday at least `back` days ago (an earnings report is never on a weekend).
function weekdayAgo(back) {
  let at = Date.now() - back * DAY;
  while ([0, 6].includes(new Date(at).getUTCDay())) at -= DAY;
  return isoDay(at);
}
const REPORTED = weekdayAgo(9);
const UPCOMING = isoDay(Date.now() + 40 * DAY);

const events = () => ({
  json: {
    symbol: "AAPL",
    news: [
      { headline: "Apple fixture headline one", url: "https://example.com/apple-1", source: "Benzinga", publishedAt: new Date(Date.now() - 0.5 * DAY).toISOString(), tone: "positive", toneBy: "ai", toneP: 0.93, tickers: ["AAPL", "META"], important: true },
      { headline: "Apple fixture headline two", url: "https://example.com/apple-2", source: "Stocktwits", publishedAt: new Date(Date.now() - 0.6 * DAY).toISOString(), tone: "positive", toneBy: "ai", toneP: 0.88, important: true },
      { headline: "Apple fixture headline from last week", url: "", source: "Alpaca", publishedAt: new Date(Date.now() - 6 * DAY).toISOString(), tone: "negative", toneBy: "keywords", toneP: null, important: true },
      // An SEC 8-K as the server words it (plain words from the filing's item codes), 12 days back.
      { headline: "8-K filing: delisting notice or listing rule failure", url: "https://www.sec.gov/Archives/edgar/data/1/x-index.htm", source: "SEC EDGAR", publishedAt: new Date(Date.now() - 12 * DAY).toISOString(), tone: "negative", toneBy: "filing", toneP: null, filing: true, important: true },
    ],
    newsLookbackDays: 45,
    newsError: "",
    earnings: [
      { date: REPORTED, timingCode: "amc", timing: "After market close", epsEstimate: 2.49, epsActual: 2.68, revenueEstimate: 109280400000, revenueActual: 115844000000, surprisePct: 7.6, upcoming: false },
      { date: UPCOMING, timingCode: "amc", timing: "After market close", epsEstimate: 2.94, epsActual: null, revenueEstimate: null, revenueActual: null, surprisePct: null, upcoming: true },
    ],
    earningsPending: false,
    earningsError: "",
  },
});

const BULLETS = {
  json: { available: true, reason: "", provider: "fake", symbol: "AAPL", headlinesConsidered: 3, bullets: ["Fixture bullet about the first story.", "Fixture bullet about the second story."], bulletTones: ["positive", "negative"] },
};
const AI_OFF = {
  json: { available: false, reason: "The AI summary is off (no AI key is set). The headlines are below.", provider: null, symbol: "AAPL", headlinesConsidered: 0, bullets: [], bulletTones: [] },
};

// The earnings card also reads the company's financials and the AI's summary of the earnings release
// (2026-11-29). Both are answered here as "nothing to show": the card's own flow, with full fixtures, is
// tests/e2e/chart-earnings-board.e2e.test.mjs.
const NO_FINANCIALS = { json: { symbol: "AAPL", available: false, pending: false, reason: "Not part of this test.", annual: [], quarterly: [] } };
const NO_EARNINGS_SUMMARY = { json: { available: false, pending: false, reason: "Not part of this test.", symbol: "AAPL" } };

const dailyChart = (fakeReads, options = {}) => ({
  ...options,
  workspace: { symbols: ["AAPL"], timeframes: ["D"] },
  fakeReads: { "GET /api/chart-events": events, "GET /api/chart-financials": NO_FINANCIALS, "GET /api/ai/earnings-summary": NO_EARNINGS_SUMMARY, ...fakeReads },
});

// The strip once the chart has candles and the icons have been placed under them.
async function iconsOn(page) {
  await waitForTape(page, { symbol: "AAPL", timeframe: "D", timeout: 120_000 });
  const chart = card(page, 0);
  const strip = chart.locator(STRIP);
  await strip.waitFor({ state: "attached", timeout: 30_000 });
  await page.waitForFunction((node) => Number(node?.dataset.count || 0) >= 3, await strip.elementHandle(), { timeout: 60_000 });
  await chart.locator(".chart-events-icon.is-news:visible").first().waitFor({ timeout: 30_000 });
  return { chart, strip };
}

// Every icon on screen sits inside the chart and in the band just above the dates.
async function iconsInsideChart(chart) {
  const frame = await chart.locator(".oi-finder-chart-canvas").boundingBox();
  const boxes = await chart.locator(".chart-events-icon:visible").evaluateAll((nodes) => nodes.map((node) => {
    const box = node.getBoundingClientRect();
    return { left: box.left, right: box.right, top: box.top, bottom: box.bottom };
  }));
  assert.ok(boxes.length >= 2, "at least a news icon and an earnings icon are on screen");
  for (const box of boxes) {
    assert.ok(box.left >= frame.x - 1 && box.right <= frame.x + frame.width + 1, "an icon is cut off sideways");
    assert.ok(box.top >= frame.y && box.bottom <= frame.y + frame.height, "an icon is outside the chart");
  }
}

e2eTest("news and earnings icons sit under the daily candles; the bolt opens AI headlines and the E opens the earnings card", async () => {
  await withCharts(dailyChart({ "GET /api/ai/headlines": BULLETS }), async (app) => {
    const { page } = app;
    const { chart } = await iconsOn(page);
    assert.ok(app.reads.some((read) => read.path === "/api/chart-events" && /symbol=AAPL/.test(read.search)), "the chart asked for AAPL's events");
    await iconsInsideChart(chart);

    // One bolt for the news, as TradingView has (2026-11-29: "TradingView have only one icon with everything").
    assert.equal(await chart.locator(".chart-events-icon.is-news").count(), 1);
    const bolt = chart.locator(".chart-events-icon.is-news:visible");
    assert.equal(await bolt.getAttribute("aria-label"), "Latest AAPL headlines (4)");
    await bolt.click();
    const popup = page.locator(NEWS);
    await popup.waitFor({ state: "visible", timeout: 15_000 });
    assert.match(await popup.locator("header b").innerText(), /Headlines for AAPL/);
    await popup.locator('[data-testid="chart-events-ai"][data-status="ready"]').waitFor({ timeout: 15_000 });
    // Each AI bullet says whether it is good or bad news.
    assert.deepEqual(await popup.locator(".chart-events-ai li").evaluateAll((nodes) => nodes.map((node) => [node.dataset.tone, node.innerText.replace(/\s+/g, " ").trim()])), [
      ["positive", "Fixture bullet about the first story. ▲ Positive"], ["negative", "Fixture bullet about the second story. ▼ Negative"],
    ]);
    // The tapped day's mood in one line, and a tag on every headline that leans one way.
    assert.match(await popup.locator('[data-testid="chart-events-mood"]').innerText(), /^AI summary, not advice · 2 positive · 2 negative$/);
    assert.deepEqual(await popup.locator(".chart-events-list li").evaluateAll((nodes) => nodes.map((node) => [node.dataset.tone, node.querySelector(".chart-events-tone")?.innerText || ""])), [
      ["positive", "▲ Positive"], ["positive", "▲ Positive"], ["negative", "▼ Negative"], ["negative", "▼ Negative"],
    ]);
    // Time, date and source over the headline, as TradingView lays it out.
    assert.match(await popup.locator(".chart-events-list li .chart-events-stamp").first().innerText(), /^\d{2}:\d{2} · [A-Z][a-z]{2} \d{1,2} · Benzinga$/);
    // Like TradingView: a logo for each ticker the story is about (two here), and no section titles in the list.
    assert.equal(await popup.locator(".chart-events-list li").first().locator(".chart-events-logo").count(), 2);
    assert.equal(await popup.locator(".chart-events-scroll h4").count(), 0);
    // The tapped day's two stories first, then the older one.
    assert.deepEqual(await popup.locator(".chart-events-list li > a, .chart-events-list li > span").allInnerTexts(), [
      "Apple fixture headline one", "Apple fixture headline two", "Apple fixture headline from last week",
      "8-K filing: delisting notice or listing rule failure",
    ]);
    // The filing row names its source and opens the filing itself.
    assert.match(await popup.locator(".chart-events-list li .chart-events-stamp").last().innerText(), /· SEC EDGAR$/);
    assert.match(await popup.locator(".chart-events-list li a").last().getAttribute("href"), /^https:\/\/www\.sec\.gov\//);
    assert.equal(await popup.locator(".chart-events-list li a").first().getAttribute("href"), "https://example.com/apple-1");
    await page.keyboard.press("Escape");
    await popup.waitFor({ state: "detached", timeout: 10_000 });

    // The earnings icon of the reported quarter.
    const letter = chart.locator(`.chart-events-icon.is-earnings[data-date="${REPORTED}"]`);
    await letter.waitFor({ state: "visible", timeout: 15_000 });
    await letter.click();
    const earnings = page.locator(EARNINGS);
    await earnings.waitFor({ state: "visible", timeout: 15_000 });
    // The card is laid out like TradingView's "Earnings & Revenue" since 2026-11-29 (before: "2.68 vs 2.49
    // expected" and "+7.6% (beat)" on one line each).
    const text = (await earnings.innerText()).replace(/\s+/g, " ");
    assert.match(text, /Earnings & Revenue/);
    assert.match(text, /After market close/);
    assert.match(text, /EARNINGS Reported 2\.68 Estimate 2\.49 Surprise 0\.19 \(7\.63%\)/);
    assert.match(text, /REVENUE Reported 115\.84B Estimate 109\.28B Surprise 6\.56B \(6\.01%\)/);
    assert.match(text, /See all AAPL earnings/);
    await earnings.locator("button.chart-events-close").click();
    await earnings.waitFor({ state: "detached", timeout: 10_000 });

    // The toolbar button hides the icons and remembers it.
    const toggle = chart.locator(TOGGLE);
    assert.equal(await toggle.getAttribute("aria-pressed"), "true");
    await toggle.click();
    await chart.locator(STRIP).waitFor({ state: "detached", timeout: 10_000 });
    assert.equal(await readStorage(page, "oiFinderChartEvents"), "off");
    await toggle.click();
    await chart.locator(".chart-events-icon.is-news:visible").first().waitFor({ timeout: 30_000 });
    assert.equal(await readStorage(page, "oiFinderChartEvents"), "on");
    noPageErrors(app);
  });
}, { timeout: 420_000 });

e2eTest("with the icons switched off the chart asks for no events and draws none", async () => {
  await withCharts(dailyChart({}, { storage: { oiFinderChartEvents: "off" } }), async (app) => {
    const { page } = app;
    await waitForTape(page, { symbol: "AAPL", timeframe: "D", timeout: 120_000 });
    const chart = card(page, 0);
    assert.equal(await chart.locator(TOGGLE).getAttribute("aria-pressed"), "false");
    assert.equal(await chart.locator(STRIP).count(), 0);
    assert.equal(app.reads.filter((read) => read.path === "/api/chart-events").length, 0);
    noPageErrors(app);
  });
}, { timeout: 300_000 });

e2eTest("on a phone the headlines open as a sheet from the bottom, the headlines show even with the AI off, and nothing is cut off", async () => {
  await withCharts(dailyChart({ "GET /api/ai/headlines": AI_OFF }, { viewport: PHONE }), async (app) => {
    const { page } = app;
    const { chart } = await iconsOn(page);
    await iconsInsideChart(chart);
    // On a phone the toolbar row has no room for the on/off button. While the icons are on there is no on/off
    // chip in the icon row either: it looked like the news bolt, and a tap on it switched the icons off instead
    // of opening the headlines (2026-11-29, Ganesh: "popup is not working").
    assert.equal(await chart.locator(TOGGLE).isVisible(), false);
    const chip = chart.locator("button.chart-events-phone-toggle");
    assert.equal(await chip.count(), 0);
    const bolt = chart.locator(".chart-events-icon.is-news:visible");

    // The bolt moves with the latest candle (2026-11-29, Ganesh: "News icon is not moving"): scrolling back in
    // time carries it to the right and off the chart with its candle, and the latest view brings it back.
    const back = chart.locator(".oi-chart-scrollbar-arrow").first();
    for (let taps = 0; taps < 14 && (await bolt.count()) > 0; taps += 1) {
      await back.click();
      await page.waitForTimeout(300);
    }
    assert.equal(await bolt.count(), 0, "the bolt stayed on screen after its candle scrolled out of view");
    await chart.locator(".oi-chart-scrollbar-arrow.is-live").click();
    await bolt.waitFor({ timeout: 15_000 });

    // The off switch is at the end of the headlines sheet; a dim chip then turns the icons back on.
    await bolt.click();
    const offSheet = page.locator(NEWS);
    await offSheet.waitFor({ state: "visible", timeout: 15_000 });
    await offSheet.locator('[data-testid="chart-events-hide"]').click();
    await offSheet.waitFor({ state: "detached", timeout: 10_000 });
    await chart.locator(".chart-events-icon").first().waitFor({ state: "detached", timeout: 10_000 });
    assert.equal(await readStorage(page, "oiFinderChartEvents"), "off");
    await chip.waitFor({ state: "visible", timeout: 15_000 });
    assert.equal(await chip.getAttribute("aria-pressed"), "false");
    await chip.click();
    await bolt.waitFor({ timeout: 30_000 });
    assert.equal(await chip.count(), 0);
    await bolt.click();
    const popup = page.locator(NEWS);
    await popup.waitFor({ state: "visible", timeout: 15_000 });
    await popup.locator('[data-testid="chart-events-ai"][data-status="off"]').waitFor({ timeout: 15_000 });
    assert.match(await popup.locator(".chart-events-ai-note").innerText(), /AI summary is off/);
    assert.equal(await popup.locator(".chart-events-list li").count(), 4);
    assert.equal(await popup.locator(".chart-events-grab").isVisible(), true, "the phone sheet has its grab bar");
    const box = await popup.boundingBox();
    const view = page.viewportSize();
    assert.ok(box.x <= 1 && Math.abs(box.width - view.width) <= 2, "the sheet spans the phone's width");
    assert.ok(Math.abs(box.y + box.height - view.height) <= 2, "the sheet sits on the bottom edge");
    assert.ok(box.height <= view.height * 0.75, "the sheet leaves the chart visible above it");
    assert.equal(await overflowsSideways(page), false);
    await popup.locator("button.chart-events-close").click();
    await popup.waitFor({ state: "detached", timeout: 10_000 });

    const letter = chart.locator(`.chart-events-icon.is-earnings[data-date="${REPORTED}"]`);
    await letter.waitFor({ state: "visible", timeout: 15_000 });
    await letter.click();
    const earnings = page.locator(EARNINGS);
    await earnings.waitFor({ state: "visible", timeout: 15_000 });
    const sheet = await earnings.boundingBox();
    assert.ok(sheet.x <= 1 && Math.abs(sheet.width - view.width) <= 2);
    assert.equal(await overflowsSideways(page), false);
    noPageErrors(app);
  });
}, { timeout: 420_000 });

// ---- icons at the time the news came out (2026-11-29, Ganesh on his phone's 5-minute chart: "in TradingView
// news icon ... when the news come with that time icon will come") ----------------------------------------

// A New York clock time on a calendar day, as an ISO instant (whatever the daylight-saving offset is that day).
function newYork(day, clock) {
  for (const offset of [5, 4]) {
    const at = new Date(`${day}T${clock}:00Z`).getTime() + offset * 3_600_000;
    const shown = new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(at));
    if (shown === clock) return new Date(at).toISOString();
  }
  throw new Error(`no New York time for ${day} ${clock}`);
}
// The last three weekdays before today, newest first (a holiday among them only moves that day's icons onto the
// candle before it, which the checks below allow for).
function lastWeekdays(count) {
  const days = [];
  for (let at = Date.now() - DAY; days.length < count; at -= DAY) if (![0, 6].includes(new Date(at).getUTCDay())) days.push(isoDay(at));
  return days;
}
// Press releases get a bolt (important); the "opinion" story is an ordinary headline and gets none.
const SESSION_NEWS = lastWeekdays(3).flatMap((day) => [["14:32", "early"], ["15:11", "middle"], ["15:13", "middle again"], ["15:31", "opinion"], ["15:48", "late"]].map(([clock, name]) => ({
  headline: `Apple ${name} story ${day}`, url: "", source: name === "opinion" ? "Motley Fool" : "PR Newswire", publishedAt: newYork(day, clock),
  tone: "neutral", toneBy: "", toneP: null, important: name !== "opinion",
})));
const sessionEvents = () => ({ json: { symbol: "AAPL", news: SESSION_NEWS, newsLookbackDays: 45, newsError: "", earnings: [], earningsPending: false, earningsError: "" } });

e2eTest("on a phone's 5-minute chart there is one news bolt, on the latest candle, and it opens every headline newest first", async () => {
  await withCharts({
    viewport: PHONE, workspace: { symbols: ["AAPL"], timeframes: ["5m"] },
    fakeReads: { "GET /api/chart-events": sessionEvents, "GET /api/ai/headlines": AI_OFF },
  }, async (app) => {
    const { page } = app;
    await waitForTape(page, { symbol: "AAPL", timeframe: "5m", timeout: 120_000 });
    const chart = card(page, 0);
    const bolt = chart.locator(".chart-events-icon.is-news:visible");
    await bolt.first().waitFor({ timeout: 60_000 });
    await chart.locator(`${STRIP}[data-loaded="yes"]`).waitFor({ state: "attached", timeout: 30_000 });
    // Fifteen headlines over three days: still one bolt (before: a bolt for each, "so many news").
    assert.equal(await chart.locator(".chart-events-icon.is-news").count(), 1);
    assert.equal(await bolt.getAttribute("aria-label"), `Latest AAPL headlines (${SESSION_NEWS.length})`);
    // It sits at the latest candle: in the right half of the chart, inside it, clear of the on/off chip.
    const frame = await chart.locator(".oi-finder-chart-canvas").boundingBox();
    const box = await bolt.boundingBox();
    assert.ok(box.x > frame.x + frame.width / 2 && box.x + box.width <= frame.x + frame.width + 1, `the bolt is not at the latest candle: ${JSON.stringify(box)}`);
    await bolt.click();
    const popup = page.locator(NEWS);
    await popup.waitFor({ state: "visible", timeout: 15_000 });
    const shown = await popup.locator(".chart-events-list li > a, .chart-events-list li > span").allInnerTexts();
    const expected = [...SESSION_NEWS].sort((x, y) => Date.parse(y.publishedAt) - Date.parse(x.publishedAt)).map((item) => item.headline);
    assert.deepEqual(shown, expected);
    assert.equal(await overflowsSideways(page), false);
    noPageErrors(app);
  });
}, { timeout: 420_000 });

e2eTest("when the first read of the news fails the chart asks again within seconds and the icons appear", async () => {
  let asked = 0;
  const flaky = () => { asked += 1; return asked === 1 ? { status: 502, json: { error: "Bad gateway" } } : events(); };
  await withCharts(dailyChart({ "GET /api/chart-events": flaky, "GET /api/ai/headlines": AI_OFF }), async (app) => {
    const { page } = app;
    await waitForTape(page, { symbol: "AAPL", timeframe: "D", timeout: 120_000 });
    const chart = card(page, 0);
    // The bolt is there with the candles, before any headlines have arrived.
    const bolt = chart.locator(".chart-events-icon.is-news:visible");
    await bolt.waitFor({ timeout: 30_000 });
    // Before: a wrong answer was never asked again, and the chart kept no headlines until the ticker changed.
    await chart.locator(`${STRIP}[data-loaded="yes"]`).waitFor({ state: "attached", timeout: 30_000 });
    assert.ok(asked >= 2, "the chart asked a second time");
    await page.waitForFunction((node) => /\(4\)$/.test(node.getAttribute("aria-label")), await bolt.elementHandle(), { timeout: 15_000 });
    noPageErrors(app);
  });
}, { timeout: 300_000 });

// 2026-11-29, Ganesh chose "The stock's" (a leveraged ETF shows its stock's icons) and "Yes, marked estimated"
// (a next report not announced yet gets an estimated E). The fixture says the icons are NVDA's, as the server
// says for AAPU -> AAPL; the AAPL chart is used because it is the one the tests load.
e2eTest("a chart whose icons are another stock's says so, and an estimated E is drawn faded and named estimated", async () => {
  const owned = () => {
    const body = events().json;
    return { json: { ...body, eventsFor: "NVDA", earnings: body.earnings.map((row) => (row.upcoming ? { ...row, estimated: true, timingCode: "tbd", timing: "Time not confirmed" } : row)) } };
  };
  await withCharts(dailyChart({ "GET /api/chart-events": owned, "GET /api/ai/headlines": AI_OFF }), async (app) => {
    const { page } = app;
    await waitForTape(page, { symbol: "AAPL", timeframe: "D", timeout: 120_000 });
    const chart = card(page, 0);
    await chart.locator(`${STRIP}[data-loaded="yes"]`).waitFor({ state: "attached", timeout: 30_000 });
    const estimated = chart.locator(".chart-events-icon.is-earnings.is-estimated");
    assert.equal(await estimated.count(), 1);
    assert.match(await estimated.getAttribute("aria-label"), /^NVDA earnings expected around .+ \(estimated date\)$/);
    const bolt = chart.locator(".chart-events-icon.is-news:visible");
    assert.equal(await bolt.getAttribute("aria-label"), "Latest NVDA headlines (4)");
    await bolt.click();
    const popup = page.locator(NEWS);
    await popup.waitFor({ state: "visible", timeout: 15_000 });
    assert.match(await popup.locator("header b").innerText(), /Headlines for NVDA/);
    assert.equal(await popup.locator('[data-testid="chart-events-follows"]').innerText(), "AAPL follows NVDA: these are NVDA's headlines.");
    noPageErrors(app);
  });
}, { timeout: 300_000 });

// 2026-11-29, Ganesh on his phone: "It takes time to show. Both earnings and news". The bolts come from the
// news reader's readings; the first answer after a restart had none yet, and the chart asked again a minute later.
e2eTest("while the server's news reader is still reading, the chart asks again within seconds and the bolts appear", async () => {
  let asked = 0;
  const unread = () => {
    const body = events().json;
    return { json: { ...body, newsPending: true, news: body.news.map((item) => ({ ...item, tone: "neutral", toneBy: "", toneP: null, important: false })) } };
  };
  const read = () => {
    const body = events().json;
    return { json: { ...body, newsPending: false, news: body.news.map((item) => ({ ...item, tone: "positive", toneBy: "ai", toneP: 0.9, important: true })) } };
  };
  const reading = () => { asked += 1; return asked <= 2 ? unread() : read(); };
  await withCharts(dailyChart({ "GET /api/chart-events": reading, "GET /api/ai/headlines": AI_OFF }), async (app) => {
    const { page } = app;
    await waitForTape(page, { symbol: "AAPL", timeframe: "D", timeout: 120_000 });
    const chart = card(page, 0);
    await chart.locator(`${STRIP}[data-loaded="yes"]`).waitFor({ state: "attached", timeout: 30_000 });
    const firstAsk = Date.now();
    // Open the bolt while nothing is read yet: the headlines are there, with no good / bad news tags.
    await chart.locator(".chart-events-icon.is-news:visible").click();
    const popup = page.locator(NEWS);
    await popup.waitFor({ state: "visible", timeout: 15_000 });
    // The readings arrive on their own while the popup is open, well inside a minute (before: a minute later).
    await popup.locator(".chart-events-tone.is-positive").first().waitFor({ state: "visible", timeout: 15_000 });
    assert.equal(await popup.locator(".chart-events-tone.is-positive").count(), 4);
    assert.ok(asked >= 3, "the chart asked again while the reader was busy");
    assert.ok(Date.now() - firstAsk < 15_000);
    assert.equal(await chart.locator(".chart-events-icon.is-earnings").count(), 2, "the E icons are there too");
    noPageErrors(app);
  });
}, { timeout: 300_000 });
