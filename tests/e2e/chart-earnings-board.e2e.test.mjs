// The earnings card and the earnings and financials board (2026-11-29), end to end in the real app.
//
// Ganesh, with five TradingView screenshots: "One more feature, I want like this and futures earnings also".
// Tapping a chart's E icon opens TradingView's "Earnings & Revenue" card (the AI's line on the earnings release,
// the date, the period ending, EARNINGS and REVENUE as Reported / Estimate / Surprise). "See all" opens the
// board: Annual | Quarterly, a pill for every period including the ones still to come (analyst estimates), an
// EPS card and a Revenue card, and the Income statement and Balance sheet charts.
//
// The real AAPL daily chart is used (read only). The earnings rows, the financials and the AI summary are
// fixtures dated relative to today, so the E icons always land on candles the chart has, no AI call is made,
// and the spec does not depend on the server having the new routes yet.
import assert from "node:assert/strict";

import { PHONE, e2eTest, overflowsSideways } from "./harness.mjs";
import { noPageErrors } from "./charts-studies-helpers.mjs";
import { card, waitForTape, withCharts } from "./charts-core.helpers.mjs";

const STRIP = '[data-testid="chart-events"]';
const CARD = '[data-testid="chart-events-earnings"]';
const AI = '[data-testid="chart-earnings-ai"]';
const SEE_ALL = '[data-testid="chart-earnings-see-all"]';
const BOARD = '[data-testid="chart-earnings-board"]';
const PERIOD = '[data-testid="chart-earnings-period"]';
const PILLS = '[data-testid="chart-earnings-pills"]';
const INCOME = '[data-testid="chart-earnings-income"]';
const BALANCE = '[data-testid="chart-earnings-balance"]';

const DAY = 86_400_000;
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
// A weekday at least `back` days ago (an earnings report is never on a weekend).
function weekdayAgo(back) {
  let at = Date.now() - back * DAY;
  while ([0, 6].includes(new Date(at).getUTCDay())) at -= DAY;
  return isoDay(at);
}
// The next weekday after today: close enough to the last candle for its icon to be on screen.
function nextWeekday() {
  let at = Date.now() + DAY;
  while ([0, 6].includes(new Date(at).getUTCDay())) at += DAY;
  return isoDay(at);
}
const REPORTED = weekdayAgo(9);
const UPCOMING = nextWeekday();
// The same wording the screen uses: "Tue 17 Nov '26".
const shown = (day) => {
  const date = new Date(`${day}T00:00:00Z`);
  return `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][date.getUTCDay()]} ${date.getUTCDate()} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][date.getUTCMonth()]} '${String(date.getUTCFullYear()).slice(2)}`;
};

const events = () => ({
  json: {
    symbol: "AAPL", news: [], newsLookbackDays: 45, newsError: "",
    earnings: [
      { date: REPORTED, timingCode: "amc", timing: "After market close", epsEstimate: 2.49, epsActual: 2.68, revenueEstimate: 109280400000, revenueActual: 115844000000, surprisePct: 7.6, upcoming: false, fiscalQuarter: 3, fiscalYear: 2027, revenueSurprisePct: 6.0 },
      { date: UPCOMING, timingCode: "bmo", timing: "Before market open", epsEstimate: 2.94, epsActual: null, revenueEstimate: 126000000000, revenueActual: null, surprisePct: null, upcoming: true, fiscalQuarter: null, fiscalYear: null, revenueSurprisePct: null },
    ],
    earningsPending: false, earningsError: "",
  },
});

const reportedYear = (fiscalYear, revenue, netIncome, assets, liabilities, extra = {}) => ({
  label: `FY${fiscalYear}`, fiscalYear, periodEnd: `${fiscalYear}-01-25`, estimate: false, revenue, netIncome, netMarginPct: Math.round((netIncome / revenue) * 1000) / 10,
  eps: 4.77, epsBasis: "adjusted", epsEstimate: 4.69, revenueEstimate: Math.round(revenue * 0.99), epsSurprisePct: 1.71, revenueSurprisePct: 1.01, assets, liabilities, analysts: null, ...extra,
});
const aheadYear = (fiscalYear, epsEstimate, revenueEstimate, analysts) => ({
  label: `FY${fiscalYear}`, fiscalYear, periodEnd: `${fiscalYear}-01-25`, estimate: true, revenue: null, netIncome: null, netMarginPct: null, eps: null, epsBasis: "",
  epsEstimate, revenueEstimate, epsSurprisePct: null, revenueSurprisePct: null, assets: null, liabilities: null, analysts,
});
const reportedQuarter = (fiscalYear, fiscalQuarter, periodEnd, revenue, netIncome, extra = {}) => ({
  label: `Q${fiscalQuarter} FY${fiscalYear}`, fiscalYear, fiscalQuarter, periodEnd, estimate: false, reportDate: null, timingCode: "amc", timing: "After market close",
  revenue, netIncome, netMarginPct: Math.round((netIncome / revenue) * 1000) / 10, eps: 1.2, epsBasis: "adjusted", epsEstimate: 1.1, revenueEstimate: Math.round(revenue * 0.98),
  epsSurprisePct: 9.09, revenueSurprisePct: 2.04, assets: revenue * 3, liabilities: revenue, analysts: null, ...extra,
});

const FINANCIALS = {
  json: {
    symbol: "AAPL", available: true, pending: false, reason: "", name: "FIXTURE CORP", currency: "USD",
    annual: [
      // As the server sends an old filed year: GAAP earnings, no estimates, no surprise fields at all.
      (({ epsSurprisePct, revenueSurprisePct, ...row }) => row)(reportedYear(2021, 16_680_000_000, 4_330_000_000, 28_790_000_000, 11_900_000_000, { epsBasis: "gaap", epsEstimate: null, revenueEstimate: null })),
      // A loss year: its net income bar hangs below the zero line.
      reportedYear(2022, 26_910_000_000, -12_000_000_000, 44_190_000_000, 17_580_000_000, { eps: -0.12, epsBasis: "gaap" }),
      reportedYear(2023, 26_970_000_000, 4_370_000_000, 41_180_000_000, 19_080_000_000),
      reportedYear(2024, 60_920_000_000, 29_760_000_000, 65_730_000_000, 22_750_000_000),
      reportedYear(2025, 130_500_000_000, 72_880_000_000, 111_600_000_000, 32_270_000_000),
      reportedYear(2026, 215_938_000_000, 120_067_000_000, 206_803_000_000, 49_510_000_000, { revenueEstimate: 213_660_000_000 }),
      aheadYear(2027, 8.1, 470_000_000_000, 38), aheadYear(2028, 11.2, 590_000_000_000, 35), aheadYear(2029, 13.4, 700_000_000_000, 12),
    ],
    quarterly: [
      // An older quarter is GAAP (from the filing) beside recent adjusted ones.
      reportedQuarter(2025, 4, "2025-01-26", 39_330_000_000, 22_090_000_000, { eps: 0.89, epsBasis: "gaap", epsEstimate: null, revenueEstimate: null, epsSurprisePct: null, revenueSurprisePct: null }),
      reportedQuarter(2026, 1, "2025-04-27", 44_060_000_000, 18_780_000_000),
      reportedQuarter(2026, 2, "2025-07-27", 46_740_000_000, 26_420_000_000),
      reportedQuarter(2026, 3, "2025-10-26", 57_010_000_000, 31_910_000_000),
      reportedQuarter(2026, 4, "2026-01-25", 68_130_000_000, 42_960_000_000),
      reportedQuarter(2027, 1, "2026-04-26", 81_600_000_000, 46_500_000_000),
      reportedQuarter(2027, 2, "2026-07-26", 96_500_000_000, 52_000_000_000),
      reportedQuarter(2027, 3, "2026-10-25", 115_844_000_000, 65_300_000_000, { reportDate: REPORTED, eps: 2.68, epsEstimate: 2.49, revenueEstimate: 109_280_400_000 }),
      {
        label: "Q4 FY2027", fiscalYear: 2027, fiscalQuarter: 4, periodEnd: "2027-01-31", estimate: true, reportDate: UPCOMING, timingCode: "bmo", timing: "Before market open",
        revenue: null, netIncome: null, netMarginPct: null, eps: null, epsBasis: "", epsEstimate: 2.94, revenueEstimate: 126_000_000_000, epsSurprisePct: null,
        revenueSurprisePct: null, assets: null, liabilities: null, analysts: 41,
      },
      {
        label: "Q1 FY2028", fiscalYear: 2028, fiscalQuarter: 1, periodEnd: "2027-04-25", estimate: true, reportDate: null, timingCode: "tbd", timing: "Time not confirmed",
        revenue: null, netIncome: null, netMarginPct: null, eps: null, epsBasis: "", epsEstimate: 3.1, revenueEstimate: 133_000_000_000, epsSurprisePct: null,
        revenueSurprisePct: null, assets: null, liabilities: null, analysts: 30,
      },
    ],
    sources: ["SEC filings", "Finnhub", "FMP"], asOf: new Date().toISOString(),
  },
};

const FILING = "https://www.sec.gov/Archives/edgar/data/320193/000032019326000088/fixture-ex99.htm";
const SUMMARY = {
  json: {
    available: true, pending: false, reason: "", symbol: "AAPL", date: REPORTED, headline: "Q3 revenue surged 103% YoY as the new fixture line began shipping",
    bullets: ["Q3 FY27 revenue was $115.8B, up 20% QoQ and 103% YoY.", "Data Center revenue reached $107.6B, up 110% YoY.", "The board added $50B to the buyback."],
    filingUrl: FILING, form: "8-K",
  },
};
const SUMMARY_OFF = { json: { available: false, pending: false, reason: "No earnings release was found for this report.", symbol: "AAPL", date: REPORTED } };

const dailyChart = (fakeReads = {}, options = {}) => ({
  ...options,
  workspace: { symbols: ["AAPL"], timeframes: ["D"] },
  fakeReads: { "GET /api/chart-events": events, "GET /api/chart-financials": FINANCIALS, "GET /api/ai/earnings-summary": SUMMARY, "GET /api/ai/headlines": { json: { available: false, reason: "Off in this test.", bullets: [] } }, ...fakeReads },
});

// The E icon of a report, once the chart has candles and the icons are placed under them.
async function earningsIcon(page, day) {
  await waitForTape(page, { symbol: "AAPL", timeframe: "D", timeout: 120_000 });
  const chart = card(page, 0);
  await chart.locator(`${STRIP}[data-loaded="yes"]`).waitFor({ state: "attached", timeout: 60_000 });
  const letter = chart.locator(`.chart-events-icon.is-earnings[data-date="${day}"]`);
  await letter.waitFor({ state: "attached", timeout: 30_000 });
  // A report still to come sits in the empty space to the right of the last candle, which a chart opened on its
  // latest candle does not show: drag the candles to the left, as the trader does, until the icon is in view.
  const frame = await chart.locator(".oi-finder-chart-canvas").boundingBox();
  for (let drags = 0; drags < 4 && !(await letter.isVisible()); drags += 1) {
    await page.mouse.move(frame.x + frame.width * 0.6, frame.y + frame.height * 0.4);
    await page.mouse.down();
    await page.mouse.move(frame.x + frame.width * 0.6 - 120, frame.y + frame.height * 0.4, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(400);
  }
  await letter.waitFor({ state: "visible", timeout: 30_000 });
  return letter;
}

// E2E_SHOT_DIR=<folder> saves pictures of the card and the board there (for looking at a change; off otherwise).
const shot = async (page, name) => { if (process.env.E2E_SHOT_DIR) await page.screenshot({ path: `${process.env.E2E_SHOT_DIR}/${name}.png` }); };
const financialsReads = (app) => app.reads.filter((read) => read.path === "/api/chart-financials").length;
const squash = (text) => text.replace(/\s+/g, " ").trim();
// A card's or section's rows as ["Label value", ...].
const rowsOf = (scope, rows = "dl > div") => scope.locator(rows).evaluateAll((nodes) => nodes.map((node) => node.innerText.replace(/\s+/g, " ").trim()));
const pressed = (scope) => scope.locator('button[aria-pressed="true"]');
// The money scale's labels (right) and the margin scale's labels (left) of a chart, top first.
const moneyScale = (scope) => scope.locator("text.chart-fin-axis:not(.is-line):not(.is-period)").allTextContents();
const marginScale = (scope) => scope.locator("text.chart-fin-axis.is-line").allTextContents();
// What has the keyboard focus, by its accessible name (or its tag when it has none).
const focusName = (page) => page.evaluate(() => document.activeElement?.getAttribute("aria-label") || document.activeElement?.tagName || "");
const focusLands = async (page, name) => {
  await page.waitForFunction((wanted) => document.activeElement?.getAttribute("aria-label") === wanted, name, { timeout: 5_000 }).catch(() => {});
  assert.equal(await focusName(page), name);
};
const bars = (scope, series) => scope.locator(`rect.chart-fin-bar${series ? `[data-series="${series}"]` : ""}`);

// Nothing inside the board is wider than the board, and the page itself does not scroll sideways.
async function nothingCutOff(page) {
  assert.equal(await overflowsSideways(page), false, "the page scrolls sideways");
  const view = page.viewportSize();
  const scroll = page.locator('[data-testid="chart-earnings-board-scroll"]');
  assert.equal(await scroll.evaluate((node) => node.scrollWidth <= node.clientWidth + 1), true, "the board scrolls sideways");
  const boxes = await page.locator(`${BOARD} .chart-fin-seg, ${BOARD} .chart-fin-card, ${BOARD} .chart-fin-chart svg, ${BOARD} .chart-fin-values, ${BOARD} .chart-fin-foot, ${BOARD} > header`).evaluateAll((nodes) => nodes.map((node) => {
    const box = node.getBoundingClientRect();
    return { name: node.className?.baseVal ?? node.className ?? node.tagName, left: box.left, right: box.right, width: box.width };
  }));
  assert.ok(boxes.length >= 7, "the board's parts are on the page");
  for (const box of boxes) assert.ok(box.width > 0 && box.left >= -0.5 && box.right <= view.width + 0.5, `cut off sideways: ${JSON.stringify(box)}`);
  // Every label and number fits its own box.
  const clipped = await page.locator(`${BOARD} dd, ${BOARD} dt, ${BOARD} h4, ${BOARD} .chart-fin-values, ${BOARD} .chart-fin-period`).evaluateAll((nodes) => nodes.filter((node) => node.scrollWidth > node.clientWidth + 1).map((node) => node.innerText));
  assert.deepEqual(clipped, []);
}

e2eTest("the E icon opens TradingView's earnings card with the AI line, and See all opens the earnings and financials board", async () => {
  await withCharts(dailyChart(), async (app) => {
    const { page } = app;
    await (await earningsIcon(page, REPORTED)).click();
    const popup = page.locator(CARD);
    await popup.waitFor({ state: "visible", timeout: 15_000 });
    assert.equal(await popup.getAttribute("aria-label"), "Earnings for AAPL");
    assert.equal(squash(await popup.locator("header b").innerText()), "E Earnings & Revenue");
    // The keyboard lands inside the card, on its close button.
    await focusLands(page, "Close earnings");

    // The AI's reading of the release: one line, then "Keep reading" opens its points and the filing.
    const ai = popup.locator(`${AI}[data-status="ready"]`);
    await ai.waitFor({ timeout: 15_000 });
    assert.match(await ai.innerText(), /Earnings release summary/);
    assert.equal(await ai.locator(".chart-earn-ai-headline").innerText(), SUMMARY.json.headline);
    assert.equal(await ai.locator("li").count(), 0, "the points stay folded until asked for");
    await ai.getByRole("button", { name: "Keep reading" }).click();
    assert.deepEqual(await ai.locator("li").allInnerTexts(), SUMMARY.json.bullets);
    const link = ai.getByRole("link", { name: /Read the full release/ });
    assert.equal(await link.getAttribute("href"), FILING);
    assert.equal(await link.getAttribute("target"), "_blank");
    assert.ok(app.reads.some((read) => read.path === "/api/ai/earnings-summary" && read.search === `?symbol=AAPL&date=${REPORTED}`), "the summary was asked for by ticker and report date");

    // TradingView's rows. The period ending comes from the financials, read when the card opened.
    await popup.locator('[data-row="Period ending"]').waitFor({ timeout: 15_000 });
    assert.deepEqual(await rowsOf(popup, 'dl[data-section="when"] > div'), [
      `Date ${shown(REPORTED)} After market close`, "Period ending Oct '26 · Q3 FY2027",
    ]);
    assert.equal(await popup.locator('[data-row="Date"] svg').count(), 1, "a moon for a report after the close");
    assert.deepEqual(await rowsOf(popup.locator('section[data-section="earnings"]')), ["Reported 2.68", "Estimate 2.49", "Surprise 0.19 (7.63%)"]);
    assert.deepEqual(await rowsOf(popup.locator('section[data-section="revenue"]')), ["Reported 115.84B", "Estimate 109.28B", "Surprise 6.56B (6.01%)"]);
    assert.deepEqual(await popup.locator("section > h4").allInnerTexts(), ["EARNINGS", "REVENUE"]);
    // A beat is green.
    assert.equal(await popup.locator('section[data-section="earnings"] [data-row="Surprise"]').getAttribute("class"), "is-up");
    assert.equal(await popup.locator('section[data-section="earnings"] [data-row="Surprise"] dd').evaluate((node) => getComputedStyle(node).color), "rgb(70, 224, 168)");
    assert.equal(await popup.locator('[data-testid="chart-earnings-next"]').innerText(), `Next earnings: ${shown(UPCOMING)} · Before market open`);
    await shot(page, "desktop-card");
    // The whole card is inside the window.
    const cardBox = await popup.boundingBox();
    const view = page.viewportSize();
    assert.ok(cardBox.x >= 0 && cardBox.y >= 0 && cardBox.x + cardBox.width <= view.width && cardBox.y + cardBox.height <= view.height, `the card is cut off: ${JSON.stringify(cardBox)}`);

    // See all: the board takes the card's place.
    const seeAll = popup.locator(SEE_ALL);
    assert.equal(await seeAll.innerText(), "See all AAPL earnings");
    const readsBeforeBoard = financialsReads(app);
    assert.ok(readsBeforeBoard >= 1 && app.reads.some((read) => read.path === "/api/chart-financials" && read.search === "?symbol=AAPL"), "the card asked for AAPL's financials");
    await seeAll.click();
    const board = page.locator(`${BOARD}[data-state="ready"]`);
    await board.waitFor({ state: "visible", timeout: 15_000 });
    assert.equal(await page.locator(CARD).count(), 0);
    assert.equal(squash(await board.locator("header b").innerText()), "E AAPL earnings and financials");
    assert.match(await board.locator("header small").innerText(), /FIXTURE CORP · Currency: USD/);
    const box = await board.boundingBox();
    assert.ok(Math.abs(box.width - 720) <= 2, `the desktop board is about 720 px wide, not ${box.width}`);
    assert.ok(Math.abs(box.x + box.width / 2 - view.width / 2) <= 2 && box.y >= 0 && box.y + box.height <= view.height, "the board is centred and inside the window");
    assert.equal(financialsReads(app), readsBeforeBoard, "the board reuses what the card read");
    // The card's See all button is gone: the keyboard is on the board's close button, not lost on the page.
    await focusLands(page, "Close earnings and financials");

    // Annual first, on the latest year that has reported; the years still to come are pills too, marked as estimates.
    const period = board.locator(PERIOD);
    assert.equal(await pressed(period).innerText(), "Annual");
    const pillRow = board.locator(PILLS);
    assert.deepEqual(await pillRow.locator("button").evaluateAll((nodes) => nodes.map((node) => [node.innerText.replace(/\s+/g, " ").trim(), node.dataset.estimate])), [
      ["FY2021", "no"], ["FY2022", "no"], ["FY2023", "no"], ["FY2024", "no"], ["FY2025", "no"], ["FY2026", "no"], ["FY2027 est.", "yes"], ["FY2028 est.", "yes"], ["FY2029 est.", "yes"],
    ]);
    assert.equal(await pressed(pillRow).getAttribute("aria-label"), "FY2026");
    const eps = board.locator('[data-testid="chart-earnings-eps"]');
    const revenue = board.locator('[data-testid="chart-earnings-revenue"]');
    assert.equal(await eps.locator("h4").innerText(), "EPS");
    assert.deepEqual(await rowsOf(eps), ["Reported 4.77", "Estimate 4.69", "Surprise 0.08 (1.71%)"]);
    assert.deepEqual(await rowsOf(revenue), ["Reported 215.94B", "Estimate 213.66B", "Surprise 2.28B (1.07%)"]);

    // Both charts are drawn from the six reported years: the estimate years are not bars.
    const income = board.locator(INCOME);
    const balance = board.locator(BALANCE);
    assert.equal(await bars(income, "revenue").count(), 6);
    assert.equal(await bars(income, "netIncome").count(), 6);
    assert.equal(await income.locator("path.chart-fin-line").count(), 1);
    assert.equal(await income.locator("circle.chart-fin-dot").count(), 6);
    assert.equal(await bars(balance, "assets").count(), 6);
    assert.equal(await bars(balance, "liabilities").count(), 6);
    assert.deepEqual(await income.locator(".chart-fin-legend > span").allInnerTexts(), ["Revenue", "Net income", "Net margin %"]);
    assert.deepEqual(await balance.locator(".chart-fin-legend > span").allInnerTexts(), ["Assets", "Liabilities"]);
    // Bars have real sizes inside the picture, the biggest year is the tallest, and the loss year hangs below zero.
    const drawn = await bars(income).evaluateAll((nodes) => nodes.map((node) => {
      const box = node.getBoundingClientRect();
      const frame = node.ownerSVGElement.getBoundingClientRect();
      return { series: node.dataset.series, period: node.parentElement.dataset.period, top: box.top, bottom: box.bottom, height: box.height, inside: box.left >= frame.left - 1 && box.right <= frame.right + 1 && box.top >= frame.top - 1 && box.bottom <= frame.bottom + 1 };
    }));
    assert.ok(drawn.every((bar) => bar.height >= 1 && bar.inside), `a bar is missing or outside its chart: ${JSON.stringify(drawn)}`);
    const of = (series, year) => drawn.find((bar) => bar.series === series && bar.period === year);
    assert.ok(of("revenue", "FY2026").height > of("revenue", "FY2025").height && of("revenue", "FY2025").height > of("revenue", "FY2021").height);
    assert.ok(of("netIncome", "FY2022").top >= of("revenue", "FY2022").bottom - 1, "the loss is drawn below the zero line");
    // The latest year's figures in words; tapping another year's bars shows that year.
    assert.equal(await income.locator('[data-testid="chart-earnings-income-values"]').innerText(), "FY2026: Revenue 215.94B · Net income 120.07B · Net margin 55.6%");
    await income.locator('g[data-period="FY2024"] rect.chart-fin-hit').click();
    assert.equal(await income.locator('[data-testid="chart-earnings-income-values"]').innerText(), "FY2024: Revenue 60.92B · Net income 29.76B · Net margin 48.9%");
    assert.equal(await balance.locator('[data-testid="chart-earnings-balance-values"]').innerText(), "FY2026: Assets 206.80B · Liabilities 49.51B");
    // TradingView's scales: round money steps on the right (215.94B sits under a 240B line; the loss year adds
    // one step below zero), and a whole-number margin label on every one of those lines on the left.
    assert.deepEqual(await moneyScale(income), ["240B", "180B", "120B", "60B", "0", "-60B"]);
    assert.deepEqual(await marginScale(income), ["58%", "37%", "16%", "-5%", "-26%", "-47%"]);
    assert.deepEqual(await moneyScale(balance), ["240B", "180B", "120B", "60B", "0"]);
    assert.deepEqual(await marginScale(balance), []);
    const scaleLabels = await board.locator("text.chart-fin-axis").evaluateAll((nodes) => nodes.map((node) => {
      const box = node.getBoundingClientRect();
      const frame = node.ownerSVGElement.getBoundingClientRect();
      return { text: node.textContent, inside: box.left >= frame.left - 0.5 && box.right <= frame.right + 0.5 && box.top >= frame.top - 0.5 && box.bottom <= frame.bottom + 0.5 };
    }));
    assert.deepEqual(scaleLabels.filter((label) => !label.inside), [], "a scale label is cut off by its chart");

    // The same with the keyboard only: every period is a button that reads out its figures, Tab moves along
    // the periods, Enter and Space pick one.
    const period2021 = income.locator('g[data-period="FY2021"] rect.chart-fin-hit');
    assert.equal(await period2021.getAttribute("tabindex"), "0");
    assert.equal(await period2021.getAttribute("role"), "button");
    assert.equal(await period2021.getAttribute("aria-label"), "FY2021: Revenue 16.68B · Net income 4.33B · Net margin 26.0%");
    assert.equal(await income.locator('rect.chart-fin-hit[tabindex="0"][role="button"][aria-label]').count(), 6);
    assert.equal(await income.locator('svg[role="img"]').count(), 0, "a picture hides its buttons from a screen reader");
    await period2021.focus();
    await page.keyboard.press("Enter");
    assert.equal(await income.locator('[data-testid="chart-earnings-income-values"]').innerText(), "FY2021: Revenue 16.68B · Net income 4.33B · Net margin 26.0%");
    await page.keyboard.press("Tab");
    assert.equal(await focusName(page), "FY2022: Revenue 26.91B · Net income -12.00B · Net margin -44.6%");
    const scrolledTo = await board.locator('[data-testid="chart-earnings-board-scroll"]').evaluate((node) => node.scrollTop);
    await page.keyboard.press("Space");
    assert.equal(await income.locator('[data-testid="chart-earnings-income-values"]').innerText(), "FY2022: Revenue 26.91B · Net income -12.00B · Net margin -44.6%");
    assert.equal(await income.locator('g[data-period="FY2022"] rect.chart-fin-hit').getAttribute("aria-pressed"), "true");
    assert.equal(await board.locator('[data-testid="chart-earnings-board-scroll"]').evaluate((node) => node.scrollTop), scrolledTo, "Space picks the period, it does not scroll the board");
    assert.equal(await page.locator(BOARD).count(), 1);

    await shot(page, "desktop-board-annual");
    // A year that reported GAAP earnings says so and is not compared with the analysts' number.
    await pillRow.getByRole("button", { name: "FY2022", exact: true }).click();
    assert.equal(await eps.locator("h4").innerText(), "EPS (GAAP)");
    assert.deepEqual(await rowsOf(eps), ["Reported -0.12", "Estimate 4.69"], "no Surprise row when there is no surprise");
    assert.match(await eps.innerText(), /GAAP earnings from the SEC filing/);
    // A filed year the analysts never estimated: the Estimate rows are a dash, and there is no Surprise row.
    await pillRow.getByRole("button", { name: "FY2021", exact: true }).click();
    assert.equal(await eps.locator("h4").innerText(), "EPS (GAAP)");
    assert.deepEqual(await rowsOf(eps), ["Reported 4.77", "Estimate \u2013"]);
    assert.deepEqual(await rowsOf(revenue), ["Reported 16.68B", "Estimate \u2013"]);
    assert.doesNotMatch(await board.innerText(), /undefined|null|NaN|Not comparable|\u2014/);

    // "Futures earnings": a year still to come shows the analysts' estimate.
    await pillRow.getByRole("button", { name: "FY2028 (estimate)" }).click();
    assert.equal(await pressed(pillRow).getAttribute("aria-label"), "FY2028 (estimate)");
    assert.match(await board.locator('[data-testid="chart-earnings-selected"]').innerText(), /^FY2028 · Analyst estimate$/);
    assert.deepEqual(await rowsOf(eps), ["Reported Not reported yet", "Estimate 11.20"]);
    assert.match(await eps.innerText(), /Average of 35 analysts/);
    assert.deepEqual(await rowsOf(revenue), ["Reported Not reported yet", "Estimate 590.00B"]);

    // Quarterly: eight reported quarters and the two still to come; the charts follow.
    await period.getByRole("button", { name: "Quarterly" }).click();
    assert.equal(await pressed(period).innerText(), "Quarterly");
    assert.equal(await pillRow.locator("button").count(), 10);
    assert.equal(await pillRow.locator('button[data-estimate="yes"]').count(), 2);
    assert.equal(await pressed(pillRow).getAttribute("aria-label"), "Q3 FY2027");
    assert.equal(squash(await pressed(pillRow).innerText()), "Q3 '27");
    assert.deepEqual(await rowsOf(eps), ["Reported 2.68", "Estimate 2.49", "Surprise 0.19 (7.63%)"]);
    assert.deepEqual(await rowsOf(revenue), ["Reported 115.84B", "Estimate 109.28B", "Surprise 6.56B (6.01%)"]);
    assert.match(await board.locator('[data-testid="chart-earnings-selected"]').innerText(), new RegExp(`^Q3 FY2027 · Period ended Sun 25 Oct '26 · Reported ${shown(REPORTED)}$`));
    assert.equal(await board.locator(`${INCOME}[data-mode="quarterly"] rect.chart-fin-bar`).count(), 16);
    assert.equal(await board.locator(`${BALANCE}[data-mode="quarterly"] rect.chart-fin-bar`).count(), 16);
    assert.equal(await income.locator('[data-testid="chart-earnings-income-values"]').innerText(), "Q3 FY2027: Revenue 115.84B · Net income 65.30B · Net margin 56.4%");
    assert.deepEqual(await moneyScale(income), ["120B", "90B", "60B", "30B", "0"]);
    // One list, two kinds of EPS: the title follows the quarter that is picked.
    assert.equal(await eps.locator("h4").innerText(), "EPS");
    await pillRow.getByRole("button", { name: "Q4 FY2025", exact: true }).click();
    assert.equal(await eps.locator("h4").innerText(), "EPS (GAAP)");
    assert.deepEqual(await rowsOf(eps), ["Reported 0.89", "Estimate \u2013"]);
    assert.deepEqual(await rowsOf(revenue), ["Reported 39.33B", "Estimate \u2013"]);
    await pillRow.getByRole("button", { name: "Q3 FY2027", exact: true }).click();
    assert.equal(await eps.locator("h4").innerText(), "EPS");
    await pillRow.getByRole("button", { name: "Q4 FY2027 (estimate)" }).click();
    assert.deepEqual(await rowsOf(eps), ["Reported Not reported yet", "Estimate 2.94", `Expected report ${shown(UPCOMING)}`]);
    assert.deepEqual(await rowsOf(revenue), ["Reported Not reported yet", "Estimate 126.00B", `Expected report ${shown(UPCOMING)}`]);
    assert.equal(await board.locator('[data-testid="chart-earnings-selected"]').innerText(), `Q4 FY2027 · Analyst estimate · Expected ${shown(UPCOMING)} · Before market open`);
    await shot(page, "desktop-board-quarter-ahead");
    // Going back to Annual remembers the year that was picked there.
    await period.getByRole("button", { name: "Annual" }).click();
    assert.equal(await pressed(pillRow).getAttribute("aria-label"), "FY2028 (estimate)");

    assert.equal(await board.locator(".chart-fin-foot").innerText(), "Results and filings: SEC, Finnhub, FMP. Estimates are analyst averages. Not advice.");
    await nothingCutOff(page);

    // Escape closes the board back to the chart, not to the card.
    await page.keyboard.press("Escape");
    await page.locator(BOARD).waitFor({ state: "detached", timeout: 10_000 });
    assert.equal(await page.locator(CARD).count(), 0);
    // The keyboard goes back to the E icon that opened it all.
    assert.equal(await page.evaluate(() => document.activeElement?.matches?.(".chart-events-icon.is-earnings") ? document.activeElement.dataset.date : "elsewhere"), REPORTED);
    noPageErrors(app);
  });
}, { timeout: 420_000 });

e2eTest("on a phone the earnings card is a bottom sheet and the board is a full-height sheet with nothing cut off", async () => {
  await withCharts(dailyChart({}, { viewport: PHONE }), async (app) => {
    const { page } = app;
    const view = page.viewportSize();
    await (await earningsIcon(page, REPORTED)).click();
    const popup = page.locator(CARD);
    await popup.waitFor({ state: "visible", timeout: 15_000 });
    const ai = popup.locator(`${AI}[data-status="ready"]`);
    await ai.waitFor({ timeout: 15_000 });
    await popup.locator('[data-row="Period ending"]').waitFor({ timeout: 15_000 });
    await ai.getByRole("button", { name: "Keep reading" }).click();
    assert.equal(await ai.locator("li").count(), 3);
    assert.deepEqual(await rowsOf(popup.locator('section[data-section="earnings"]')), ["Reported 2.68", "Estimate 2.49", "Surprise 0.19 (7.63%)"]);
    assert.deepEqual(await rowsOf(popup.locator('section[data-section="revenue"]')), ["Reported 115.84B", "Estimate 109.28B", "Surprise 6.56B (6.01%)"]);
    await shot(page, "phone-card");
    // A sheet on the bottom edge, as wide as the phone, that leaves the chart visible above it.
    const sheet = await popup.boundingBox();
    assert.ok(sheet.x <= 1 && Math.abs(sheet.width - view.width) <= 2, "the card spans the phone's width");
    assert.ok(Math.abs(sheet.y + sheet.height - view.height) <= 2 && sheet.y > view.height * 0.15, `the card sits on the bottom edge: ${JSON.stringify(sheet)}`);
    assert.equal(await overflowsSideways(page), false);
    assert.deepEqual(await popup.locator("dd, dt, .chart-earn-ai-headline, li").evaluateAll((nodes) => nodes.filter((node) => node.scrollWidth > node.clientWidth + 1).map((node) => node.innerText)), []);
    // With the AI points open the card is taller than the sheet: it scrolls inside, down to the See all button.
    const seeAll = popup.locator(SEE_ALL);
    await seeAll.scrollIntoViewIfNeeded();
    const button = await seeAll.boundingBox();
    assert.ok(button.y + button.height <= view.height + 1 && button.x >= 0 && button.x + button.width <= view.width, "See all is reachable and not cut off");
    await seeAll.click();

    const board = page.locator(`${BOARD}[data-state="ready"]`);
    await board.waitFor({ state: "visible", timeout: 15_000 });
    assert.equal(await page.locator(CARD).count(), 0);
    const box = await board.boundingBox();
    assert.ok(box.x <= 1 && Math.abs(box.width - view.width) <= 2, "the board spans the phone's width");
    assert.ok(Math.abs(box.y + box.height - view.height) <= 2 && box.y <= 40 && box.y >= 0, `the board is a full-height sheet: ${JSON.stringify(box)}`);
    assert.equal(await board.locator(".chart-events-grab").isVisible(), true);
    await focusLands(page, "Close earnings and financials");

    // The pill row is the one thing that scrolls sideways, and it opens with the picked pill in view.
    const pillRow = board.locator(PILLS);
    assert.equal(await pillRow.evaluate((node) => node.scrollWidth > node.clientWidth + 1), true, "nine pills do not fit a phone: the row scrolls");
    const pill = await pressed(pillRow).boundingBox();
    assert.equal(await pressed(pillRow).getAttribute("aria-label"), "FY2026");
    assert.ok(pill.x >= 0 && pill.x + pill.width <= view.width, `the picked pill is out of view: ${JSON.stringify(pill)}`);
    await nothingCutOff(page);
    await shot(page, "phone-board-annual");

    // A future year, by scrolling the pill row to it.
    const future = pillRow.getByRole("button", { name: "FY2029 (estimate)" });
    await future.scrollIntoViewIfNeeded();
    await future.click();
    const eps = board.locator('[data-testid="chart-earnings-eps"]');
    assert.deepEqual(await rowsOf(eps), ["Reported Not reported yet", "Estimate 13.40"]);
    assert.match(await eps.innerText(), /Average of 12 analysts/);
    const picked = await pressed(pillRow).boundingBox();
    assert.ok(picked.x >= 0 && picked.x + picked.width <= view.width + 1, "the picked pill stays in view");

    // Quarterly, and both charts: one above the other, each inside the phone, readable without a hover.
    await board.locator(PERIOD).getByRole("button", { name: "Quarterly" }).click();
    assert.equal(await pressed(pillRow).getAttribute("aria-label"), "Q3 FY2027");
    const income = board.locator(INCOME);
    const balance = board.locator(BALANCE);
    assert.equal(await bars(income).count(), 16);
    assert.equal(await bars(balance).count(), 16);
    await balance.scrollIntoViewIfNeeded();
    const incomeBox = await income.boundingBox();
    const balanceBox = await balance.boundingBox();
    assert.ok(balanceBox.y >= incomeBox.y + incomeBox.height - 1, "the two charts are stacked on a phone");
    await income.locator('g[data-period="Q1 FY2027"] rect.chart-fin-hit').click();
    assert.equal(await income.locator('[data-testid="chart-earnings-income-values"]').innerText(), "Q1 FY2027: Revenue 81.60B · Net income 46.50B · Net margin 57.0%");
    await shot(page, "phone-board-charts");
    assert.deepEqual(await moneyScale(income), ["120B", "90B", "60B", "30B", "0"]);
    assert.equal((await marginScale(income)).length, 5);
    const labels = await board.locator("text.chart-fin-axis").evaluateAll((nodes) => nodes.map((node) => { const box = node.getBoundingClientRect(); return { text: node.textContent, left: box.left, right: box.right }; }));
    for (const label of labels) assert.ok(label.left >= 0 && label.right <= view.width, `a scale label is off the phone: ${JSON.stringify(label)}`);
    // The eight quarter names under the bars do not run into each other.
    const names = await income.locator("text.chart-fin-axis.is-period").evaluateAll((nodes) => nodes.map((node) => { const b = node.getBoundingClientRect(); return [b.left, b.right]; }));
    assert.equal(names.length, 8);
    for (let index = 1; index < names.length; index += 1) assert.ok(names[index][0] >= names[index - 1][1], `quarter names overlap: ${JSON.stringify(names)}`);
    await nothingCutOff(page);
    // The last line of the board can be scrolled to.
    const foot = board.locator(".chart-fin-foot");
    await foot.scrollIntoViewIfNeeded();
    const footBox = await foot.boundingBox();
    assert.ok(footBox.y + footBox.height <= view.height + 1, "the last line is reachable");

    await board.getByRole("button", { name: "Close earnings and financials" }).click();
    await page.locator(BOARD).waitFor({ state: "detached", timeout: 10_000 });
    assert.equal(await page.locator(CARD).count(), 0, "the board closes back to the chart");
    noPageErrors(app);
  });
}, { timeout: 420_000 });

e2eTest("the card of a report still to come shows only the estimates and asks for no AI summary", async () => {
  await withCharts(dailyChart(), async (app) => {
    const { page } = app;
    await (await earningsIcon(page, UPCOMING)).click();
    const popup = page.locator(CARD);
    await popup.waitFor({ state: "visible", timeout: 15_000 });
    assert.equal(squash(await popup.locator("header b").innerText()), "E Earnings expected");
    await popup.locator('[data-row="Period ending"]').waitFor({ timeout: 15_000 });
    assert.deepEqual(await rowsOf(popup, 'dl[data-section="when"] > div'), [
      `Date ${shown(UPCOMING)} Before market open`, "Period ending Jan '27 · Q4 FY2027",
    ]);
    assert.deepEqual(await rowsOf(popup.locator('section[data-section="earnings"]')), ["Estimate 2.94"]);
    assert.deepEqual(await rowsOf(popup.locator('section[data-section="revenue"]')), ["Estimate 126.00B"]);
    assert.doesNotMatch(await popup.innerText(), /Reported|Surprise|Next earnings/);
    await shot(page, "desktop-card-upcoming");
    // Nothing has been released yet: no AI box, and no AI call.
    assert.equal(await popup.locator(AI).count(), 0);
    assert.equal(app.reads.filter((read) => read.path === "/api/ai/earnings-summary").length, 0);
    assert.equal(await popup.locator(SEE_ALL).innerText(), "See all AAPL earnings");
    await focusLands(page, "Close earnings");
    await page.keyboard.press("Enter");
    await popup.waitFor({ state: "detached", timeout: 10_000 });
    assert.equal(await page.evaluate(() => document.activeElement?.matches?.(".chart-events-icon.is-earnings") ? document.activeElement.dataset.date : "elsewhere"), UPCOMING, "closing the card puts the keyboard back on its E icon");
    noPageErrors(app);
  });
}, { timeout: 300_000 });

e2eTest("with no financials on file the card still shows the report, and the board says why it is empty", async () => {
  let asked = 0;
  // The first answer says the server is still reading; the screen asks again and gets the real one.
  const nothing = () => {
    asked += 1;
    return asked === 1
      ? { json: { symbol: "AAPL", available: false, pending: true, reason: "", annual: [], quarterly: [] } }
      : { json: { symbol: "AAPL", available: false, pending: false, reason: "AAPL has no company filings to show (funds, indexes and futures do not report earnings).", annual: [], quarterly: [], sources: [] } };
  };
  await withCharts(dailyChart({ "GET /api/chart-financials": nothing, "GET /api/ai/earnings-summary": SUMMARY_OFF }, { viewport: PHONE }), async (app) => {
    const { page } = app;
    await (await earningsIcon(page, REPORTED)).click();
    const popup = page.locator(CARD);
    await popup.waitFor({ state: "visible", timeout: 15_000 });
    // The numbers of the tapped report are there at once, from the chart's own earnings row.
    assert.deepEqual(await rowsOf(popup.locator('section[data-section="earnings"]')), ["Reported 2.68", "Estimate 2.49", "Surprise 0.19 (7.63%)"]);
    assert.equal(await popup.locator('[data-row="Period"] dd').innerText(), "Q3 FY2027");
    assert.equal(await popup.locator('[data-row="Period ending"]').count(), 0);
    // No AI summary: no tinted box, one quiet line with the reason.
    const off = popup.locator(`${AI}[data-status="off"]`);
    await off.waitFor({ timeout: 15_000 });
    assert.equal(await off.innerText(), "No earnings release was found for this report.");
    assert.equal(await popup.locator(".chart-earn-ai").count(), 0);
    assert.equal(await popup.getByRole("button", { name: "Keep reading" }).count(), 0);

    await popup.locator(SEE_ALL).click();
    const empty = page.locator(`${BOARD} [data-testid="chart-earnings-board-empty"]`);
    await empty.waitFor({ state: "visible", timeout: 20_000 });
    assert.ok(asked >= 2, "the screen asked again while the server was still reading");
    assert.match(await empty.innerText(), /no company filings to show/);
    await shot(page, "phone-board-empty");
    assert.equal(await page.locator(`${BOARD} ${PERIOD}`).count(), 0);
    assert.equal(await page.locator(`${BOARD} svg`).count(), 0);
    assert.equal(await overflowsSideways(page), false);
    await page.keyboard.press("Escape");
    await page.locator(BOARD).waitFor({ state: "detached", timeout: 10_000 });
    noPageErrors(app);
  });
}, { timeout: 300_000 });
