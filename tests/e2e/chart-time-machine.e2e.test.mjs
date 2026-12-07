// Chart Time Machine (2026-11-15), end to end in the real app.
//
// On the AAPL chart: ROI on, then Odds (toolbar on a desktop, the Odds
// button on the chart on a phone, or the card's ROI / Odds / Both switch) shows the odds of target vs stop, the
// fan of replayed paths, the same trade on past days and the verdict. The
// replay answer (/api/time-machine) is faked so the numbers are fixed; the
// request it gets must carry the ROI card's own target and stop. The chart
// and chain are the real ones (read only).
import assert from "node:assert/strict";

import { PHONE, e2eTest, overflowsSideways, withApp } from "./harness.mjs";
import { chartAppOptions, chartCard, noPageErrors } from "./charts-studies-helpers.mjs";

const ROI = '[data-testid="chart-project-roi"]';
const ODDS = '[data-testid="chart-time-machine"]';

const answer = (read) => {
  const query = new URLSearchParams(read.search);
  const spot = Number(query.get("spot"));
  const target = Number(query.get("target"));
  const stop = Number(query.get("stop"));
  const steps = 6;
  const line = (end) => Array.from({ length: steps }, (_, i) => Math.round((spot + ((end - spot) * (i + 1)) / steps) * 100) / 100);
  return {
    json: {
      ok: true, symbol: query.get("symbol"), side: query.get("side"), spot, target, stop, mode: "today",
      startLabel: "10:15", flatLabel: "3:55 PM", steps, paths: 10000, sessions: 5, seed: 1,
      odds: { target: 41.2, stop: 27.5, neither: 31.3 },
      bands: { 10: line(stop), 25: line((spot + stop) / 2), 50: line(spot), 75: line((spot + target) / 2), 90: line(target) },
      sample: [{ outcome: "target", closes: line(target) }, { outcome: "stop", closes: line(stop).slice(0, 4) }],
      history: ["11-09", "11-10", "11-11", "11-12", "11-13"].map((day, i) => ({ day: `2026-${day}`, outcome: ["target", "stop", "target", "neither", "target"][i] })),
      historyCounts: { target: 3, stop: 1, neither: 1 },
      neitherMedianClose: spot, verdict: "Clear edge to the target",
    },
  };
};

function options(asked, extra = {}) {
  return chartAppOptions({
    ...extra,
    fakeReads: { "GET /api/time-machine": (read) => { asked.push(read.search); return answer(read); } },
  });
}

async function roiOn(chart) {
  const roiButton = chart.locator("button.oi-finder-chart-roi");
  if ((await roiButton.getAttribute("aria-pressed")) !== "true") await roiButton.click();
  const roi = chart.locator(ROI);
  await roi.waitFor({ state: "visible", timeout: 30_000 });
  await roi.locator(".chart-project-roi-title").waitFor({ state: "visible", timeout: 120_000 });
  return roi;
}

async function checkOdds(roi, asked) {
  const odds = roi.locator(ODDS);
  await odds.locator(".chart-time-machine-verdict").waitFor({ state: "visible", timeout: 30_000 });
  const rows = await odds.locator(".chart-time-machine-odds [role=listitem]").allInnerTexts();
  assert.deepEqual(rows.map((row) => row.replace(/\s+/g, " ").trim()), ["Target hit first 41%", "Stop hit first 28%", "Neither by 3:55 PM 31%"]);
  assert.equal(await odds.locator(".chart-time-machine-days i").count(), 5);
  assert.match(await odds.locator(".chart-time-machine-counts").innerText(), /Target 3 · Stop 1 · Neither 1/);
  assert.match(await odds.locator(".chart-time-machine-verdict").innerText(), /Clear edge to the target\. Odds only/);
  assert.equal(await odds.locator(".chart-time-machine-fan path.is-path").count(), 2);
  // The question carried the card's own target and stop.
  const query = new URLSearchParams(asked.at(-1));
  const target = Number(await roi.locator('input[aria-label="Target stock price input"]').inputValue());
  const stop = Number(await roi.locator('input[aria-label="Stop stock price"]').inputValue());
  assert.equal(query.get("symbol"), "AAPL");
  assert.equal(Number(query.get("target")), target);
  assert.equal(Number(query.get("stop")), stop);
  return odds;
}

const LINES = '[data-testid="chart-project-roi-lines"]';
async function drawn(chart) {
  return String(await chart.locator(LINES).getAttribute("data-lines")).split("|").map((item) => {
    const [key, price, ...rest] = item.split(":");
    return { key, price: Number(price), title: rest.join(":") };
  });
}
const pick = (roi, label) => roi.locator(`.chart-project-roi-show button`, { hasText: new RegExp(`^${label}$`) });
async function waitTitles(page, chart, test) {
  for (let i = 0; i < 100; i += 1) {
    if (await chart.locator(LINES).count() && test(await drawn(chart))) return drawn(chart);
    await page.waitForTimeout(100);
  }
  return drawn(chart);
}
const savedShow = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("agx.chartProjectRoi.v1") || "{}").AAPL?.show);

e2eTest("desktop: Odds on the toolbar swaps ROI for the odds; the card switch picks ROI, Odds or Both on the chart", async () => {
  const asked = [];
  await withApp(options(asked), async (app) => {
    const { page } = app;
    const chart = await chartCard(page, "AAPL");
    const roi = await roiOn(chart);
    // ROI only by default: no odds asked, none on the lines.
    assert.equal(await roi.locator(ODDS).count(), 0);
    assert.equal(asked.length, 0, "no replay asked while the chart shows ROI only");
    assert.equal(await pick(roi, "ROI").getAttribute("aria-pressed"), "true");
    await chart.locator('button.oi-finder-chart-roi-side[aria-pressed="true"]').click(); // close the card
    await roi.waitFor({ state: "hidden", timeout: 10_000 });
    const oddsButton = chart.locator("button.oi-finder-chart-roi-odds");
    await oddsButton.click();
    // 2026-11-30 ("When I click odds ROI is not turning off"): Odds swaps ROI out for the odds lines, and the
    // card stays closed.
    await waitTitles(page, chart, (all) => all.length === 3 && / · 41% odds$/.test(all[1].title));
    assert.equal(await oddsButton.getAttribute("aria-pressed"), "true");
    assert.equal(await chart.locator("button.oi-finder-chart-roi").getAttribute("aria-pressed"), "false", "ROI goes off");
    assert.equal(await roi.isVisible(), false, "Odds does not open the card");
    await chart.locator('button.oi-finder-chart-roi-side[aria-pressed="true"]').click(); // open the card
    await roi.waitFor({ state: "visible", timeout: 10_000 });
    const odds = await checkOdds(roi, asked);
    assert.equal(await pick(roi, "Odds").getAttribute("aria-pressed"), "true");
    await pick(roi, "Both").click();
    assert.equal(await chart.locator("button.oi-finder-chart-roi").getAttribute("aria-pressed"), "true", "Both lights ROI and Odds");
    // Both: the ROI boxes, with the odds on Entry / Target / Stop only.
    let lines = await waitTitles(page, chart, (all) => all.some((line) => / · 41%( odds)?$/.test(line.title)));
    // targets are the C/P Levels strikes ("lvl-<strike>") since 2026-12-03; "t1" when the chain has no levels
    assert.ok(lines.some((line) => line.key === "t1" || line.key.startsWith("lvl-")), "ROI targets still drawn");
    // the target's odds sit on ONE line: the C/P Levels box at the target's price, or (no box there, since the odds
    // are for the full move) the Odds view's own Target line (2026-12-03)
    const withTargetOdds = lines.filter((line) => / · 41%( odds)?$/.test(line.title));
    assert.equal(withTargetOdds.length, 1, "the target's odds are on one line");
    assert.ok(withTargetOdds[0].key === "target" || withTargetOdds[0].key.startsWith("lvl-"), withTargetOdds[0].key);
    assert.match(withTargetOdds[0].title, /^(T\d .* · 41%|Target .* · 41% odds)$/);
    // The stop's loss: -50%, or -51..-75% with "0.5 under X OI" when it sits past a high-OI level (2026-12-06 OI stop).
    assert.match(lines.find((line) => line.key === "stop").title, /−(50% .*|(5[1-9]|6\d|7[0-5])% .* 0\.5 (under|over) [\d.]+ OI) · 28%$/);
    assert.match(lines.find((line) => line.key === "entry").title, / · 31% neither$/);
    // Odds: just three lines, each only its price and odds.
    await pick(roi, "Odds").click();
    lines = await waitTitles(page, chart, (all) => all.length === 3);
    assert.deepEqual(lines.map((line) => line.key), ["entry", "target", "stop"]);
    assert.match(lines[0].title, /^Entry \d+\.\d\d  [\d.]+[CP]  \$\d+\.\d\d · 31% neither$/);
    assert.match(lines[1].title, /^Target \d+\.\d\d  [+−]\d+%  \$\d+\.\d\d · 41% odds$/);
    assert.match(lines[2].title, /^Stop \d+\.\d\d  −(50%  \$\d+\.\d\d|(5[1-9]|6\d|7[0-5])%  \$\d+\.\d\d  0\.5 (under|over) \d+\.\d\d OI) · 28% odds$/);
    assert.equal(await savedShow(page), "odds");
    // Run again asks once more.
    const before = asked.length;
    await odds.locator(".chart-time-machine-rerun").click();
    for (let i = 0; i < 50 && asked.length <= before; i += 1) await page.waitForTimeout(100);
    assert.ok(asked.length > before, "Run again asked the server again");
    // ROI: the ROI boxes without odds, the odds section goes, the toolbar Odds is off.
    await pick(roi, "ROI").click();
    await roi.locator(ODDS).waitFor({ state: "detached", timeout: 10_000 });
    lines = await waitTitles(page, chart, (all) => all.length > 3);
    assert.ok(lines.every((line) => !/ · \d+%( neither)?$/.test(line.title)), "no odds on the ROI boxes");
    assert.equal(await oddsButton.getAttribute("aria-pressed"), "false");
    noPageErrors(app);
  });
});

e2eTest("phone: the card switch shows the odds without sideways scroll", async () => {
  const asked = [];
  await withApp(options(asked, { viewport: PHONE }), async (app) => {
    const { page } = app;
    const chart = await chartCard(page, "AAPL");
    const roi = await roiOn(chart);
    await pick(roi, "Both").click();
    await checkOdds(roi, asked);
    assert.equal(await overflowsSideways(page), false);
    noPageErrors(app);
  });
});

// The toolbar row on a phone: every visible button inside, nothing scrolled off.
async function toolbarRow(chart) {
  return chart.locator(".oi-finder-chart-actions").first().evaluate((row) => ({
    fits: row.scrollWidth <= row.clientWidth + 1,
    size: `${row.scrollWidth}/${row.clientWidth}: ${[...row.children].filter((k) => k.getBoundingClientRect().width > 0).map((k) => `${k.className.split(" ")[0].replace("oi-finder-", "")}=${Math.round(k.getBoundingClientRect().width)}`).join(" ")}`,
    buttons: [...row.querySelectorAll("button")].filter((b) => b.getBoundingClientRect().width > 0).map((b) => (b.textContent || "").trim()),
  }));
}

// 2026-11-16 "I see odds in below chart move it to next to ROI top": the phone
// Odds button lives in the toolbar beside ROI (it was a floating button at the
// bottom of the chart). It opens the card with the odds, and the row still fits.
e2eTest("phone, ROI already on: Odds sits next to ROI in the toolbar and swaps ROI for the odds; Odds only stays after closing", async () => {
  const asked = [];
  const plan = { AAPL: { side: "CALL", both: false, contracts: 1, entrySpot: 0, createdAt: Date.now() - 60_000 } };
  await withApp(options(asked, { viewport: PHONE, storage: { "agx.chartProjectRoi.v1": JSON.stringify(plan) } }), async (app) => {
    const { page } = app;
    const chart = await chartCard(page, "AAPL");
    const oddsButton = chart.locator("button.oi-finder-chart-roi-odds");
    await oddsButton.waitFor({ state: "visible", timeout: 60_000 });
    assert.equal(await chart.locator(".chart-project-roi-odds-fab").count(), 0, "no floating Odds button on the chart");
    let row = await toolbarRow(chart);
    const at = row.buttons.indexOf("ROI");
    assert.equal(row.buttons[at + 1], "Odds", `Odds right after ROI: ${row.buttons.join(" | ")}`);
    assert.ok(row.fits, `375 px: the toolbar row fits without scrolling (${row.size})`);
    for (const width of [390, 430]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(300);
      const wide = await toolbarRow(chart);
      assert.ok(wide.fits, `${width} px: the toolbar row fits (${wide.size})`);
    }
    await page.setViewportSize(PHONE);
    assert.equal(await chart.locator(ROI).isVisible(), false, "the card starts closed");
    await oddsButton.click();
    // Odds swaps ROI out for the odds lines (2026-11-30) and opens no card.
    await waitTitles(page, chart, (all) => all.length === 3 && / · 41% odds$/.test(all[1].title));
    const roiButton = chart.locator("button.oi-finder-chart-roi");
    assert.equal(await roiButton.getAttribute("aria-pressed"), "false", "ROI goes off");
    assert.equal(await chart.locator(ROI).isVisible(), false, "Odds does not open the card");
    row = await toolbarRow(chart);
    assert.ok(row.fits, `the row fits with Odds alone on (${row.size})`);
    // ROI swaps back and opens the card; its switch picks Odds.
    await roiButton.click();
    assert.equal(await oddsButton.getAttribute("aria-pressed"), "false", "Odds goes off");
    const roi = chart.locator(ROI);
    await roi.locator(".chart-project-roi-title").waitFor({ state: "visible", timeout: 120_000 });
    await pick(roi, "Odds").click();
    await checkOdds(roi, asked);
    assert.equal(await oddsButton.getAttribute("aria-pressed"), "true");
    await roi.locator(".chart-project-roi-close").click();
    const lines = await waitTitles(page, chart, (all) => all.length === 3 && / · 41% odds$/.test(all[1].title));
    assert.deepEqual(lines.map((line) => line.title.replace(/\d+\.\d\d/, "#").replace(/  [+−]\d+%/, "  %").replace(/  [\d.]+[CP]/, "  K").replace(/  \$\d+\.\d\d/, "  $")), ["Entry #  K  $ · 31% neither", "Target #  %  $ · 41% odds", "Stop #  %  $ · 28% odds"]);
    row = await toolbarRow(chart);
    assert.ok(row.fits, `the row still fits with Odds on (${row.size})`);
    assert.equal(await overflowsSideways(page), false);
    noPageErrors(app);
  });
});

// 2026-12-02 ANT: the server could not answer (too few days of five-minute candles) and the chart's Odds lines
// said "odds…" forever. They say "no odds" and why.
for (const phone of [false, true]) {
  e2eTest(`${phone ? "phone" : "desktop"}: when the server cannot give odds the lines say so, not "odds…"`, async () => {
    const plan = { AAPL: { side: "CALL", both: false, contracts: 1, entrySpot: 0, createdAt: Date.now() - 60_000, show: "odds" } };
    const refused = { json: { ok: false, reason: "Only 8 full sessions of five-minute candles; at least 10 are needed." } };
    await withApp(chartAppOptions({ ...(phone ? { viewport: PHONE } : {}), storage: { "agx.chartProjectRoi.v1": JSON.stringify(plan) },
      fakeReads: { "GET /api/time-machine": refused } }), async (app) => {
      const { page } = app;
      const chart = await chartCard(page, "AAPL");
      await chart.locator(LINES).waitFor({ state: "attached", timeout: 120_000 });
      const lines = await waitTitles(page, chart, (all) => all.length === 3 && / · no odds$/.test(all[1].title));
      assert.deepEqual(lines.map((line) => line.key), ["entry", "target", "stop"]);
      assert.match(lines[0].title, / · no odds: Only 8 full sessions of five-minute candles; at least 10 are needed$/);
      assert.match(lines[1].title, / · no odds$/);
      assert.match(lines[2].title, / · no odds$/);
      assert.ok(lines.every((line) => !line.title.includes("odds…")), "never stuck on odds…");
      if (phone) assert.equal(await overflowsSideways(page), false);
      noPageErrors(app);
    });
  });
}

e2eTest("desktop: Odds on the toolbar, no floating Odds button", async () => {
  const plan = { AAPL: { side: "CALL", both: false, contracts: 1, entrySpot: 0, createdAt: Date.now() - 60_000 } };
  await withApp(options([], { storage: { "agx.chartProjectRoi.v1": JSON.stringify(plan) } }), async (app) => {
    const chart = await chartCard(app.page, "AAPL");
    await chart.locator("button.oi-finder-chart-roi-odds").waitFor({ state: "visible", timeout: 60_000 });
    assert.equal(await chart.locator(".chart-project-roi-odds-fab").count(), 0);
  });
});

// 2026-11-15 "Whenever I change the tickers it's disappearing": ROI on and
// ROI / Odds / Both follow the trader to the next ticker; ROI off does too.
e2eTest("phone: switching ticker keeps ROI and Odds on; turning ROI off follows too", async () => {
  const asked = [];
  const plan = { AAPL: { side: "CALL", both: false, contracts: 1, entrySpot: 0, createdAt: Date.now() - 60_000, show: "odds" } };
  await withApp(options(asked, { viewport: PHONE, storage: { "agx.chartProjectRoi.v1": JSON.stringify(plan) } }), async (app) => {
    const { page } = app;
    let chart = await chartCard(page, "AAPL");
    await waitTitles(page, chart, (all) => all.length === 3 && / · 41% odds$/.test(all[1].title));
    // The quick tickers the phone shows (the desktop rail is hidden there).
    const quick = (symbol) => page.locator("button:visible", { hasText: new RegExp(`^\\s*${symbol}\\b`) }).first();
    await quick("SPY").click();
    chart = await chartCard(page, "SPY");
    assert.equal(await chart.locator("button.oi-finder-chart-roi-odds").getAttribute("aria-pressed"), "true", "Odds stays on for SPY");
    await chart.locator(LINES).waitFor({ state: "attached", timeout: 120_000 });
    const lines = await waitTitles(page, chart, (all) => all.length === 3 && / · 41% odds$/.test(all[1].title));
    assert.deepEqual(lines.map((line) => line.key), ["entry", "target", "stop"], "SPY shows Odds, as AAPL did");
    assert.ok(asked.some((search) => search.includes("symbol=SPY")), "SPY's odds were asked for");
    // Odds off on SPY (nothing left on), then back to AAPL: off there too.
    await chart.locator("button.oi-finder-chart-roi-odds").click();
    await quick("AAPL").click();
    chart = await chartCard(page, "AAPL");
    for (let i = 0; i < 50 && (await chart.locator("button.oi-finder-chart-roi").getAttribute("aria-pressed")) !== "false"; i += 1) await page.waitForTimeout(100);
    assert.equal(await chart.locator("button.oi-finder-chart-roi").getAttribute("aria-pressed"), "false", "ROI off follows to AAPL");
    assert.equal(await chart.locator(LINES).count(), 0);
    noPageErrors(app);
  });
});
