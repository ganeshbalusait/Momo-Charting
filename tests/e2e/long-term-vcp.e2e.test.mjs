// VCP on the Long Term page, end to end (2026-12-06). Ganesh: "Vcp scanner move
// to long term next to peter", "Move it to long term and use our watchlist
// tickers", and off the MomX list picker: "Yes, move it".
// The VCP button sits right after Peter; it shows the scanner's VCP list on the
// Watchlist (market filter, then the Rule #1 page's chips and cards: "do it
// like this in vcp") with a Daily / Weekly switch. The MomX WATCHLISTS picker no longer
// offers VCP, and a saved choice on it opens the Watchlist.
// Every read is a fixture (fakeReads); the one write (the Daily / Weekly switch)
// is answered by fakeWrites. Nothing reaches the backend.

import assert from "node:assert/strict";

import { PHONE, e2eTest, overflowsSideways, withApp } from "./harness.mjs";
import { STAMP, boardReads, boardReady } from "./scanner-board-fixtures.mjs";

const VIEW = "Long Term";
const BLOCK = "[data-testid='long-term-vcp-block']";
const CARD = "[data-testid^='long-term-vcp-card-']";
const SWITCH = "POST /api/momx-scanner/ema-timeframe";
const AS_OF = "2026-12-04T21:15:00+00:00"; // Fri Dec 4 4:15 PM ET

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

// The worker's lists reply, with its one VCP entry on `tf`.
function vcpLists(tf = "Daily", { market = true, active = "Watchlist", setups = null } = {}) {
  const weekly = tf === "Weekly";
  return {
    active,
    maxLists: 6,
    lists: [
      entry("Mag7", 10),
      entry("Watchlist", 370),
      entry(`VCP ${tf}`, weekly ? 1 : 5, {
        derived: true,
        vcp: true,
        timeframe: tf,
        timeframes: ["Daily", "Weekly"],
        asOf: AS_OF,
        market: {
          ok: market,
          symbols: {
            SPY: { close: 681.2, ema: 640.4, above: market, period: "2026-11" },
            QQQ: { close: 612.9, ema: 571.3, above: market, period: "2026-11" },
          },
        },
        vcpSetups: setups || (weekly ? {
          RTX: setup({ pivot: 180.5, entry: 180.51, close: 176.2, distancePct: -2.4, baseBars: 14, exitMaLabel: "10-week", stop: 166.06, target2R: 209.4, target20: 216.6, exitMa: 170.3 }),
        } : {
          NVDA: setup({ status: "breakout", pivot: 160.5, entry: 160.51, close: 166.4, distancePct: 3.7, breakoutPeriod: "2026-12-03", todayVolumeRatio: 1.9, stop: 147.66, target2R: 186.2, target20: 192.6, exitMa: 151.2 }),
          DAL: setup(),
          ANET: setup({ status: "forming", pivot: 98.2, entry: 98.21, close: 91.4, distancePct: -6.9, stop: 90.35, target2R: 113.9, target20: 117.8, exitMa: 92.1 }),
          WRBY: setup({ trendOk: false, status: "forming", pivot: 18.4, entry: 18.41, close: 16.9, distancePct: -8.2, stop: 16.93, target2R: 21.36, target20: 22.08, exitMa: 17.1 }),
          SMCI: setup({ status: "failed", trendOk: false, pivot: 44.2, entry: 44.21, close: 39.8, distancePct: -10, breakoutPeriod: "2026-11-24", stop: 40.67, target2R: 51.3, target20: 53.04, exitMa: 41.5 }),
        }),
      }),
    ],
  };
}

// The Long Term rows are a small fixture too, so the page around the VCP view is the real one.
const longTermRow = (over) => ({
  symbol: "AAPL", name: "Apple Inc", signal: "WAIT", leaps: false, price: 100, quoteTimeMs: Date.now(), refPrice: 100,
  buyBelow: 80, leapsBelow: 90, buyZonePct: -0.25, safetyBuy: 80, sticker: 200, buffett: 240, fairValue: 200,
  payback: 7.5, roic: 0.55, roe: 1.1, financial: false, big5: 5, big5Na: 0, quality: "HIGH", pe: 11.1,
  debtToEquity: 0.7, salesGrowth: 0.12, epsGrowth: 0.15, fcfGrowth: 0.11, equityGrowth: 0.2, marketCap: 1.5e12,
  filedEnd: "2026-09-26", years: 10, currency: "USD", young: false, reason: "price above safety buy", setup: null,
  setupPass: false, ...over,
});

function reads(lists = () => vcpLists()) {
  return {
    "GET /api/long-term": (read) => ({ json: {
      meta: {
        universe: 2, scored: 2, etfs: [], noFilings: [], lists: { Mag7: ["AAPL"], Watchlist: ["AAPL", "COST"] },
        refreshedAt: "2026-12-06T03:00:00-05:00", refreshing: null, deferredUntil: null,
        mos: Number(new URLSearchParams(read.search).get("mos") || 50),
      },
      rows: [longTermRow({}), longTermRow({ symbol: "COST", name: "Costco", pe: 52 })],
    } }),
    "GET /api/long-term/analyst": { status: 404, json: { error: "no analyst data" } },
    "GET /api/momx-scanner/lists": () => ({ json: lists() }),
  };
}

const cardTexts = async (page) => (await page.locator(`${BLOCK} ${CARD}`).allInnerTexts())
  .map((text) => text.replace(/\s+/g, " ").trim());
const cardSymbols = async (page) => (await page.locator(`${BLOCK} ${CARD}`).evaluateAll((els) => els.map((el) => el.dataset.testid.replace("long-term-vcp-card-", ""))));
const chipTexts = async (page) => (await page.locator(`${BLOCK} [data-testid^='long-term-vcp-chip-']`).allInnerTexts())
  .map((text) => text.replace(/\s+/g, " ").trim());

// The Rule #1 rows: a table on desktop, cards on a phone.
const AAPL_ROW = "[data-testid='long-term-row-AAPL'], [data-testid='long-term-card-AAPL']";

async function openVcp(page) {
  await page.locator(AAPL_ROW).first().waitFor({ timeout: 90_000 });
  await page.getByTestId("long-term-vcp").click();
  await page.locator(BLOCK).waitFor({ timeout: 20_000 });
}

e2eTest("VCP sits right after Peter and shows the Watchlist's VCP setups: market filter, stages, entry, stop, targets, exit", async () => {
  await withApp({ view: VIEW, fakeReads: reads() }, async (app) => {
    const p = app.page;
    await p.getByTestId("long-term-row-AAPL").waitFor({ timeout: 90_000 });
    assert.deepEqual(
      await p.locator(".long-term-head .long-term-switch button").evaluateAll((els) => els.map((el) => el.innerText.trim())),
      ["50% MOS", "30% MOS", "Peter", "VCP"],
    );
    await p.getByTestId("long-term-vcp").click();
    const block = p.locator(BLOCK);
    await block.waitFor({ timeout: 20_000 });
    assert.equal(await p.getByTestId("long-term-vcp").getAttribute("aria-pressed"), "true");
    assert.equal(await p.getByTestId("long-term-peter").getAttribute("aria-pressed"), "false");
    assert.equal(await p.getByTestId("long-term-mos-50").getAttribute("aria-pressed"), "false");
    // The Rule #1 table, its tiles and search step aside.
    assert.equal(await p.getByTestId("long-term-row-AAPL").count(), 0);
    assert.equal(await p.getByTestId("long-term-search").count(), 0);
    assert.equal(await p.getByTestId("long-term-tile-BUY").isVisible(), false);
    // Scope and as-of line, and the Daily / Weekly switch on the list's chart.
    assert.equal((await p.getByTestId("long-term-vcp-scope").innerText()).trim(), "Scans your Watchlist (370 tickers) · as of Fri Dec 4 4:15 PM ET");
    assert.equal(await p.getByTestId("long-term-vcp-tf-Daily").getAttribute("aria-pressed"), "true");
    assert.equal(await p.getByTestId("long-term-vcp-tf-Weekly").getAttribute("aria-pressed"), "false");
    // The market filter, then the Rule #1 chip row with counts and the cards.
    assert.equal((await block.locator("[data-testid='momx-vcp-market']").innerText()).trim(), "Market filter: GREEN");
    assert.deepEqual(await chipTexts(p), ["BREAKOUT 1", "NEAR PIVOT 1", "FORMING 1", "SHAPE ONLY 1", "FAILED 1", "No setup 365"]);
    assert.equal(await block.locator(".long-term-tile.is-buy[data-testid='long-term-vcp-chip-breakout']").count(), 1);
    assert.equal(await block.locator(".long-term-tile.is-muted[data-testid='long-term-vcp-chip-none']").count(), 1);
    assert.equal(await block.locator("table").count(), 0, "no table any more");
    assert.deepEqual(await cardSymbols(p), ["NVDA", "DAL", "ANET", "WRBY", "SMCI"], "breakout, near, forming, shape only, failed");
    const cards = await cardTexts(p);
    assert.match(cards[0], /^NVDA \$166\.40 BREAKOUT Dec 3 · \+3\.7% above pivot D Entry \$160\.51 · Stop \$147\.66 \(−6\.4%\) 2R \$186\.20 · \+20% \$192\.60 Exit close < 50-day \$151\.20/);
    assert.match(cards[0], /today 1\.9×/);
    assert.match(cards[1], /^DAL \$83\.10 NEAR PIVOT 2\.6% away D Entry \$85\.33 · Stop \$79\.86 \(−6\.4%\) 2R \$96\.26 · \+20% \$102\.38 Exit close < 50-day \$80\.95 Pivot \$85\.32 · 3 pullbacks 13\.2 → 7\.1 → 4\.1% · 50-day base Volume dry 0\.64× · breakout needs 9\.0M · RS 91$/);
    assert.match(cards[3], /^WRBY \$16\.90 SHAPE ONLY · forming 8\.2% away D/);
    assert.match(cards[4], /^SMCI \$39\.80 FAILED Nov 24 · 10\.0% below pivot D/);
    // Tap a chip: only its cards. Tap it again: every setup.
    await p.getByTestId("long-term-vcp-chip-near").click();
    assert.equal(await p.getByTestId("long-term-vcp-chip-near").getAttribute("aria-pressed"), "true");
    assert.deepEqual(await cardSymbols(p), ["DAL"]);
    await p.getByTestId("long-term-vcp-chip-shape").click();
    assert.deepEqual(await cardSymbols(p), ["WRBY"]);
    assert.equal(await p.getByTestId("long-term-vcp-chip-near").getAttribute("aria-pressed"), "false");
    await p.getByTestId("long-term-vcp-chip-none").click();
    assert.equal(await p.locator(`${BLOCK} ${CARD}`).count(), 0);
    assert.equal((await p.getByTestId("long-term-vcp-none-note").innerText()).trim(), "365 Watchlist tickers have no daily VCP setup right now.");
    await p.getByTestId("long-term-vcp-chip-none").click();
    assert.equal(await p.getByTestId("long-term-vcp-chip-none").getAttribute("aria-pressed"), "false");
    assert.deepEqual(await cardSymbols(p), ["NVDA", "DAL", "ANET", "WRBY", "SMCI"]);
    assert.match(await block.locator(".momx-vcp-note").innerText(), /Minervini trend template/);
    assert.equal(app.writes.length, 0, "opening the view sends nothing");
    // Back to the table with a MOS button.
    await p.getByTestId("long-term-mos-50").click();
    await p.getByTestId("long-term-row-AAPL").waitFor({ timeout: 20_000 });
    assert.equal(await p.locator(BLOCK).count(), 0);
    assert.deepEqual(app.pageErrors, []);
  });
});

e2eTest("the Daily / Weekly switch moves the VCP list to the weekly chart, and the server keeps it", async () => {
  let tf = "Daily";
  const fakeWrites = { [SWITCH]: (write) => {
    tf = JSON.parse(write.body).timeframe;
    return { json: { ok: true, list: `VCP ${tf}`, previous: "VCP Daily", active: "Watchlist" } };
  } };
  await withApp({ view: VIEW, fakeReads: reads(() => vcpLists(tf)), fakeWrites }, async (app) => {
    const p = app.page;
    await openVcp(p);
    await p.getByTestId("long-term-vcp-chip-forming").click();
    assert.deepEqual(await cardSymbols(p), ["ANET"]);
    await p.getByTestId("long-term-vcp-tf-Weekly").click();
    await p.waitForFunction(() => document.querySelector("[data-testid='long-term-vcp-tf-Weekly']")?.getAttribute("aria-pressed") === "true",
      null, { timeout: 15_000 });
    const sent = app.writes.filter((write) => write.path === "/api/momx-scanner/ema-timeframe");
    assert.equal(sent.length, 1);
    assert.deepEqual(JSON.parse(sent[0].body), { vcp: true, timeframe: "Weekly" });
    await p.waitForFunction(() => /RTX/.test(document.querySelector("[data-testid='long-term-vcp-block']")?.textContent || ""), null, { timeout: 10_000 });
    const cards = await cardTexts(p);
    assert.equal(cards.length, 1);
    assert.match(cards[0], /^RTX \$176\.20 NEAR PIVOT 2\.4% away W .*Exit close < 10-week \$170\.30 .*14-wk base/);
    // The chip chosen on Daily does not carry over: the Weekly list shows every setup.
    assert.equal(await p.getByTestId("long-term-vcp-chip-forming").getAttribute("aria-pressed"), "false");
    assert.deepEqual(await chipTexts(p), ["BREAKOUT 0", "NEAR PIVOT 1", "FORMING 0", "SHAPE ONLY 0", "FAILED 0", "No setup 369"]);
    assert.match(await p.locator(`${BLOCK} .momx-vcp-note`).innerText(), /Weekly VCP/);
    assert.equal(await p.getByTestId("long-term-vcp-error").count(), 0);
    assert.deepEqual(app.pageErrors, []);
  });
});

e2eTest("a testing card says it closed above the pivot and by how much, at desktop and phone width", async () => {
  const setups = {
    AAPL: setup({ status: "testing", pivot: 230.1, entry: 230.11, close: 231.94, distancePct: 0.8 }),
    DAL: setup(),
    WRBY: setup({ trendOk: false, status: "testing", pivot: 18.4, entry: 18.41, close: 18.5, distancePct: 0.5 }),
  };
  for (const viewport of [null, PHONE]) {
    await withApp({ view: VIEW, viewport: viewport || undefined, fakeReads: reads(() => vcpLists("Daily", { setups })) }, async (app) => {
      const p = app.page;
      await openVcp(p);
      assert.deepEqual(await cardSymbols(p), ["AAPL", "DAL", "WRBY"]);
      const pills = await p.locator(`${BLOCK} [data-testid='long-term-vcp-pill']`).allInnerTexts();
      assert.deepEqual(pills.map((t) => t.replace(/\s+/g, " ").trim()), [
        "NEAR PIVOT · testing +0.8%",
        "NEAR PIVOT 2.6% away",
        "SHAPE ONLY · testing pivot +0.5%",
      ]);
      assert.deepEqual(app.pageErrors, []);
    });
  }
});

e2eTest("a refused switch says so and keeps the chart that was on", async () => {
  const fakeWrites = { [SWITCH]: { json: { ok: false, error: "Timeframe must be one of Daily, Weekly." } } };
  await withApp({ view: VIEW, fakeReads: reads(), fakeWrites }, async (app) => {
    const p = app.page;
    await openVcp(p);
    await p.getByTestId("long-term-vcp-tf-Weekly").click();
    const error = p.getByTestId("long-term-vcp-error");
    await error.waitFor({ timeout: 10_000 });
    assert.match(await error.innerText(), /Daily, Weekly/);
    assert.equal(await p.getByTestId("long-term-vcp-tf-Daily").getAttribute("aria-pressed"), "true");
    assert.deepEqual(app.pageErrors, []);
  });
});

e2eTest("a RED market filter says to halve size or wait; an empty list says so", async () => {
  await withApp({ view: VIEW, fakeReads: reads(() => vcpLists("Daily", { market: false, setups: {} })) }, async (app) => {
    const p = app.page;
    await openVcp(p);
    assert.equal((await p.locator(`${BLOCK} [data-testid='momx-vcp-market']`).innerText()).trim(), "Market filter: RED");
    assert.match(await p.locator(`${BLOCK} .momx-vcp-market-detail`).innerText(), /Half size, or wait/);
    assert.equal((await p.locator(`${BLOCK} [data-testid='long-term-vcp-empty']`).innerText()).trim(), "No daily VCP setups on the Watchlist right now.");
    assert.deepEqual(await chipTexts(p), ["BREAKOUT 0", "NEAR PIVOT 0", "FORMING 0", "SHAPE ONLY 0", "FAILED 0", "No setup 370"]);
    assert.deepEqual(app.pageErrors, []);
  });
});

e2eTest("when the scanner stops answering, the last list stays with an amber line saying so", async () => {
  let down = false;
  const fakeReads = { ...reads(), "GET /api/momx-scanner/lists": () => (down ? { status: 503, json: { error: "down" } } : { json: vcpLists() }) };
  await withApp({ view: VIEW, fakeReads }, async (app) => {
    const p = app.page;
    await openVcp(p);
    assert.equal(await p.getByTestId("long-term-vcp-stale").count(), 0);
    down = true;
    // Leave the view and come back: it reads the lists again at once, and that read fails.
    await p.getByTestId("long-term-mos-50").click();
    await p.getByTestId("long-term-row-AAPL").waitFor({ timeout: 20_000 });
    await p.getByTestId("long-term-vcp").click();
    const stale = p.getByTestId("long-term-vcp-stale");
    await stale.waitFor({ timeout: 10_000 });
    assert.equal((await stale.innerText()).trim(), "Scanner not answering, showing the last list read");
    assert.deepEqual(await cardSymbols(p), ["NVDA", "DAL", "ANET", "WRBY", "SMCI"], "the last list stays");
    assert.deepEqual(app.pageErrors, []);
  });
});

for (const [tf, sym, letter] of [["Weekly", "RTX", "W"], ["Daily", "DAL", "D"]]) {
e2eTest(`tapping a ${tf} VCP card opens it on the ${tf} chart`, async () => {
  await withApp({ view: VIEW, fakeReads: reads(() => vcpLists(tf)) }, async (app) => {
    const p = app.page;
    await openVcp(p);
    const card = p.getByTestId(`long-term-vcp-card-${sym}`);
    assert.match(await card.getAttribute("title"), new RegExp(`Tap to open the ${tf} chart with the VCP plan$`));
    await card.click();
    await p.waitForFunction(({ s, l }) => [...document.querySelectorAll("section.oi-finder-chart-card")]
      .some((node) => node.dataset.chartSymbol === s && node.dataset.chartTimeframe === l), { s: sym, l: letter }, { timeout: 60_000, polling: 500 });
    assert.deepEqual(app.pageErrors, []);
  });
}, { timeout: 180_000 });
}

e2eTest("on a phone the VCP view fits: chips scroll sideways inside their row, cards are full width, the page never scrolls sideways", async () => {
  await withApp({ view: VIEW, viewport: PHONE, fakeReads: reads() }, async (app) => {
    const p = app.page;
    await openVcp(p);
    for (const selector of [
      "[data-testid='long-term-vcp']", "[data-testid='long-term-vcp-view']", "[data-testid='long-term-peter']", "[data-testid='long-term-vcp-tf-Weekly']",
      "[data-testid='long-term-vcp-scope']", "[data-testid='momx-vcp-market']", "[data-testid='long-term-vcp-chips']", ".momx-vcp-note",
    ]) {
      const box = await p.locator(selector).first().boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= PHONE.width + 1, `${selector} at ${JSON.stringify(box)} is cut off`);
    }
    // The chip row is one line that scrolls inside itself, like Rule #1's.
    const chips = await p.getByTestId("long-term-vcp-chips").evaluate((el) => {
      const style = getComputedStyle(el);
      const tops = [...el.children].map((c) => Math.round(c.getBoundingClientRect().top));
      return { client: el.clientWidth, scroll: el.scrollWidth, overflowX: style.overflowX, display: style.display, rows: new Set(tops).size };
    });
    assert.ok(chips.client <= PHONE.width, JSON.stringify(chips));
    assert.equal(chips.display, "flex", JSON.stringify(chips));
    assert.equal(chips.overflowX, "auto", JSON.stringify(chips));
    assert.equal(chips.rows, 1, "one row of chips");
    assert.ok(chips.scroll > chips.client, `six chips do not fit 375 px, so the row scrolls: ${JSON.stringify(chips)}`);
    await p.getByTestId("long-term-vcp-chips").evaluate((el) => { el.scrollLeft = el.scrollWidth; });
    assert.equal(await overflowsSideways(p), false, "scrolling the chips does not move the page");
    // Last chip reachable and tappable after the row scrolls.
    await p.getByTestId("long-term-vcp-chip-failed").tap();
    assert.deepEqual(await cardSymbols(p), ["SMCI"]);
    await p.getByTestId("long-term-vcp-chip-failed").tap();
    // Cards: full width of the content column, on screen.
    const boxes = await p.locator(`${BLOCK} ${CARD}`).evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return { x: r.x, w: r.width }; }));
    assert.equal(boxes.length, 5);
    for (const box of boxes) {
      assert.ok(box.x >= 0 && box.x + box.w <= PHONE.width + 1, JSON.stringify(box));
      assert.ok(box.w >= PHONE.width - 40, `card is full width: ${JSON.stringify(box)}`);
    }
    assert.equal(await overflowsSideways(p), false);
    // Away to another page and back: the VCP view and its chip are still the ones on (kept for the visit, like Peter).
    await p.getByTestId("long-term-vcp-chip-near").tap();
    assert.deepEqual(await cardSymbols(p), ["DAL"]);
    const sheet = '.mobile-more-sheet[role="menu"]';
    await p.locator('[data-testid="mobile-primary-more"]').tap();
    await p.locator(`${sheet} [role="menuitem"]`, { hasText: "Release Notes" }).tap();
    await p.getByTestId("release-notes-view").waitFor({ state: "visible", timeout: 30_000 });
    assert.equal(await p.getByTestId("long-term-panel").count(), 0, "the page really left");
    await p.locator('[data-testid="mobile-primary-more"]').tap();
    await p.locator(`${sheet} [role="menuitem"]`, { hasText: "Long Term" }).tap();
    await p.locator(BLOCK).waitFor({ timeout: 10_000 });
    assert.equal(await p.getByTestId("long-term-vcp").getAttribute("aria-pressed"), "true");
    assert.equal(await p.getByText("Loading the VCP list").count(), 0, "the last reply paints at once");
    assert.equal(await p.getByTestId("long-term-vcp-chip-near").getAttribute("aria-pressed"), "true", "the chip is kept");
    assert.deepEqual(await cardSymbols(p), ["DAL"]);
    assert.equal(await overflowsSideways(p), false);
    assert.deepEqual(app.pageErrors, []);
  });
});

// ---- the MomX scanner no longer offers VCP -----------------------------------

const PICKER = ".momx-picker[role='dialog'][aria-label='Watchlists']";

for (const viewport of [null, PHONE]) {
  const where = viewport ? "on a phone" : "on desktop";
  e2eTest(`${where}, the MomX picker has no VCP list and a saved VCP choice opens the Watchlist`, async () => {
    const storage = { "momx.scanner.activeList": "VCP Daily", "momx-auto-cards-on": "0" };
    const options = { view: "MomX Scanner", storage, fakeReads: boardReads({ lists: () => vcpLists("Daily", { active: "VCP Daily" }) }) };
    if (viewport) options.viewport = viewport;
    await withApp(options, async (app) => {
      const p = app.page;
      await boardReady(p);
      await p.waitForFunction(() => document.querySelector(".momx-listbtn-name")?.textContent.trim() === "Watchlist", null, { timeout: 15_000 });
      assert.equal(await p.evaluate(() => window.localStorage.getItem("momx.scanner.activeList")), "Watchlist");
      assert.ok(!app.reads.some((read) => read.path === "/api/momx-scanner" && /VCP/i.test(decodeURIComponent(read.search))),
        "the board never asks for the VCP list");
      await p.locator(".momx-listbtn[aria-haspopup='true']").click();
      const picker = p.locator(PICKER);
      await picker.waitFor({ timeout: 10_000 });
      assert.deepEqual(await picker.locator(".momx-picker-name").allInnerTexts(), ["Mag7", "Watchlist"]);
      assert.equal(await picker.getByText(/VCP/).count(), 0);
      assert.equal(await p.locator(BLOCK).count(), 0);
      assert.equal(await p.locator("[data-testid='momx-ema-tf']").count(), 0, "no VCP Chart: dropdown");
      assert.equal(await overflowsSideways(p), false);
      assert.deepEqual(app.pageErrors, []);
    });
  });
}
