// Tap Entry on the chart -> trade it in the Ticker trader (2026-11-30), end to end in the real app.
//
// Ganesh: "if clicked the entry from the chart take trade 'ticker trade'". On the AAPL chart with ROI on, a tap
// on the Entry label box asks "Trade AAPL Call in the Ticker trader?"; Trade sends the start request (answered
// by the harness, nothing is started), Cancel sends nothing. A tap on the chart away from the label asks nothing.
import assert from "node:assert/strict";

import { PHONE, e2eTest, overflowsSideways, withApp } from "./harness.mjs";
import { chartAppOptions, chartCard, noPageErrors } from "./charts-studies-helpers.mjs";

const LINES = '[data-testid="chart-project-roi-lines"]';
const BOX = '[data-testid="chart-entry-trade"]';
const START = "POST /api/momx-scanner/ticker-trader/start";
const PLAN_KEY = "agx.chartProjectRoi.v1";

function options(extra = {}) {
  const plan = { AAPL: { side: "CALL", both: false, contracts: 1, entrySpot: 0, show: "roi", createdAt: Date.now() - 60_000 } };
  return chartAppOptions({
    ...extra,
    storage: { [PLAN_KEY]: JSON.stringify(plan) },
    fakeWrites: { [START]: { json: { ok: true, run: { id: "AAPL-CALL", ticker: "AAPL", side: "CALL", status: "waiting" } } } },
  });
}

// Where on the page the Entry label box is (the chart draws it on a canvas; the hidden tag carries its box).
async function entryPoint(page, chart) {
  await page.waitForFunction((sel) => /\d+,\d+,\d+,\d+/.test(document.querySelector(sel)?.dataset.entryBox || ""),
    `section.oi-finder-chart-card[data-chart-symbol="AAPL"] ${LINES}`, { timeout: 120_000 });
  const [x, y, w, h] = (await chart.locator(LINES).getAttribute("data-entry-box")).split(",").map(Number);
  const pane = await chart.locator(".oi-finder-candle-chart canvas").first().boundingBox();
  return { x: pane.x + x + Math.min(10, w / 2), y: pane.y + y + h / 2, pane };
}

// Tap Entry where it is drawn right now: on a live chart the label moves as the price ticks, so look it up just
// before the tap and tap once more if it moved away under the finger.
async function tapEntry(page, chart) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const point = await entryPoint(page, chart);
    await page.mouse.click(point.x, point.y);
    try { await chart.locator(BOX).waitFor({ state: "visible", timeout: 3_000 }); return; } catch { /* moved: look again */ }
  }
  throw new Error("the Entry tap never asked to trade");
}

const starts = (app) => app.writes.filter((write) => `${write.method} ${write.path}` === START);

for (const [name, viewport] of [["desktop", undefined], ["phone", PHONE]]) {
  e2eTest(`${name}: tapping Entry on the chart asks, then Trade starts it in the Ticker trader`, async () => {
    await withApp(options(viewport ? { viewport } : {}), async (app) => {
      const { page } = app;
      const chart = await chartCard(page, "AAPL");
      const point = await entryPoint(page, chart);
      // Away from the label: nothing.
      await page.mouse.click(point.pane.x + point.pane.width - 30, point.pane.y + point.pane.height - 30);
      await page.waitForTimeout(400);
      assert.equal(await chart.locator(BOX).count(), 0, "a tap away from Entry asks nothing");
      // On Entry: the question, then Cancel sends nothing.
      await tapEntry(page, chart);
      const box = chart.locator(BOX);
      assert.match(await box.innerText(), /Trade AAPL Call in the Ticker trader\?[\s\S]*Simulated inside the app/);
      await box.locator(".chart-entry-trade-close").click();
      await box.waitFor({ state: "detached", timeout: 10_000 });
      assert.equal(starts(app).length, 0, "Cancel starts nothing");
      // Again, and Trade: one start request with the chart's ticker and side.
      await tapEntry(page, chart);
      await box.locator(".chart-entry-trade-go").click();
      await box.locator("p").waitFor({ state: "visible", timeout: 10_000 });
      assert.match(await box.innerText(), /AAPL Call is in the Ticker trader/);
      const sent = starts(app);
      assert.equal(sent.length, 1);
      assert.deepEqual(JSON.parse(sent[0].body || sent[0].postData || "{}"), { ticker: "AAPL", side: "CALL" });
      const shown = await box.boundingBox();
      assert.ok(shown.x >= 0 && shown.x + shown.width <= (viewport?.width || 99_999), "the box stays on screen");
      assert.equal(await overflowsSideways(page), false);
      noPageErrors(app);
    });
  }, { timeout: 420_000 });
}
