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

const dailyChart = (fakeReads, options = {}) => ({
  ...options,
  workspace: { symbols: ["AAPL"], timeframes: ["D"] },
  fakeReads: { "GET /api/chart-events": events, ...fakeReads },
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

    // The newest headlines' icon: two stories under one candle.
    const bolt = chart.locator(".chart-events-icon.is-news:visible").last();
    assert.match(await bolt.getAttribute("aria-label"), /^2 AAPL headlines/);
    // Both of that candle's stories are good news: the bolt is the positive (green) one.
    assert.equal(await bolt.getAttribute("data-tone"), "positive");
    assert.equal(await chart.locator('.chart-events-icon.is-news[data-tone="negative"]').count(), 2);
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
    const text = await earnings.innerText();
    assert.match(text, /AAPL earnings/);
    assert.match(text, /After market close/);
    assert.match(text, /2\.68 vs 2\.49 expected/);
    assert.match(text, /\+7\.6% \(beat\)/);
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
    // On a phone the toolbar row has no room for the on/off button: it is a chip at the left of the icon row.
    assert.equal(await chart.locator(TOGGLE).isVisible(), false);
    const chip = chart.locator("button.chart-events-phone-toggle");
    await chip.waitFor({ state: "visible", timeout: 15_000 });
    assert.equal(await chip.getAttribute("aria-pressed"), "true");
    const chipBox = await chip.boundingBox();
    const iconLefts = await chart.locator(".chart-events-icon:visible").evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().left));
    assert.ok(iconLefts.every((left) => left >= chipBox.x + chipBox.width), "an icon sits under the on/off chip");
    await chip.click();
    await chart.locator(".chart-events-icon").first().waitFor({ state: "detached", timeout: 10_000 });
    assert.equal(await readStorage(page, "oiFinderChartEvents"), "off");
    assert.equal(await chip.getAttribute("aria-pressed"), "false");
    await chip.click();
    await chart.locator(".chart-events-icon.is-news:visible").first().waitFor({ timeout: 30_000 });
    await chart.locator(".chart-events-icon.is-news:visible").last().click();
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

e2eTest("on a phone's 5-minute chart the news icons sit along the day at the times the news came out, and a tap opens that candle's headlines first", async () => {
  await withCharts({
    viewport: PHONE, workspace: { symbols: ["AAPL"], timeframes: ["5m"] },
    fakeReads: { "GET /api/chart-events": sessionEvents, "GET /api/ai/headlines": AI_OFF },
  }, async (app) => {
    const { page } = app;
    await waitForTape(page, { symbol: "AAPL", timeframe: "5m", timeout: 120_000 });
    const chart = card(page, 0);
    await chart.locator(".chart-events-icon.is-news:visible").nth(1).waitFor({ timeout: 60_000 });
    const icons = await chart.locator(".chart-events-icon.is-news:visible").evaluateAll((nodes) => nodes.map((node) => ({
      left: Math.round(node.getBoundingClientRect().left), stamps: node.dataset.stamps.split(","),
    })));
    // More than one icon across the day, each at its own place (before: the day's stories were all late ones).
    assert.ok(new Set(icons.map((icon) => icon.left)).size >= 2, `the day has one icon place only: ${JSON.stringify(icons)}`);
    // Each icon stands for the stories of its own candle: no two icons share a story.
    const all = icons.flatMap((icon) => icon.stamps);
    assert.equal(new Set(all).size, all.length);
    // An ordinary headline gets no bolt ("Too many icons"): no icon anywhere stands for an opinion story.
    const everyStamp = await chart.locator(".chart-events-icon.is-news").evaluateAll((nodes) => nodes.flatMap((node) => node.dataset.stamps.split(",")));
    const opinions = new Set(SESSION_NEWS.filter((item) => !item.important).map((item) => item.publishedAt));
    assert.ok(everyStamp.length >= 2 && everyStamp.every((stamp) => !opinions.has(stamp)));

    // Tap the earliest icon on screen: its own stories head the list, newest first.
    const first = chart.locator(".chart-events-icon.is-news:visible").first();
    const stamps = (await first.getAttribute("data-stamps")).split(",");
    const expected = SESSION_NEWS.filter((item) => stamps.includes(item.publishedAt))
      .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt)).map((item) => item.headline);
    assert.ok(expected.length >= 1);
    await first.click();
    const popup = page.locator(NEWS);
    await popup.waitFor({ state: "visible", timeout: 15_000 });
    const shown = await popup.locator(".chart-events-list li > a, .chart-events-list li > span").allInnerTexts();
    assert.deepEqual(shown.slice(0, expected.length), expected);
    assert.equal(shown.length, SESSION_NEWS.length, "the rest of the headlines follow, the ordinary ones too");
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
    // Before: a wrong answer was never asked again, and the chart kept no icons until the ticker changed.
    await chart.locator(".chart-events-icon.is-news:visible").first().waitFor({ timeout: 30_000 });
    assert.ok(asked >= 2, "the chart asked a second time");
    noPageErrors(app);
  });
}, { timeout: 300_000 });
