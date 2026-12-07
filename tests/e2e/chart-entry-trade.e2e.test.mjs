// Tap Entry on the chart -> the Entry box -> Trade (2026-11-30; box with price and contracts 2026-12-01), end to
// end in the real app.
//
// Ganesh: "When I click the entry give me popup with mid price, no of cons". On the AAPL chart with ROI on, a tap
// on the Entry label box opens a box naming the chart's contract ("AAPL 230 Call Dec 5"), Price prefilled with the
// live mid, Contracts with today's default, and where it goes ("Ticker trader + Webull Margin"). Trade sends one
// limit-buy request (answered by the harness, nothing is traded); Cancel sends nothing; the box greys Trade out
// outside 9:30-3:50 ET and while that ticker and side is already running. A tap away from the label opens nothing.
import assert from "node:assert/strict";

import { PHONE, e2eTest, overflowsSideways, withApp } from "./harness.mjs";
import { chartAppOptions, chartCard, noPageErrors } from "./charts-studies-helpers.mjs";

const LINES = '[data-testid="chart-project-roi-lines"]';
const BOX = '[data-testid="chart-entry-trade"]';
const PRICE = '[data-testid="chart-entry-price"]';
const QTY = '[data-testid="chart-entry-qty"]';
const DEST = '[data-testid="chart-entry-dest"]';
const ENTRY = "/api/momx-scanner/ticker-trader/entry";
const SEND = `POST ${ENTRY}`;
const PLAN_KEY = "agx.chartProjectRoi.v1";
// Trades are taken 9:30-3:50 ET on a weekday; the spec runs after hours, so the page's clock is set to
// Wednesday 2026-12-02 10:00 ET (once the chart is drawn) for the Trade itself.
const WEDNESDAY_10AM_ET = new Date("2026-12-02T15:00:00Z");

const READY = { ok: true, bid: 1.05, ask: 1.15, mid: 1.1, quoteAt: "2026-12-02T10:00:00-05:00", live: true, defaultQty: 3,
  busy: false, busyText: "", windowOpen: true, mode: "margin", destination: "Ticker trader + Webull Margin" };

function options(state, extra = {}) {
  const plan = { AAPL: { side: "CALL", both: false, contracts: 1, entrySpot: 0, show: "roi", createdAt: Date.now() - 60_000 } };
  return chartAppOptions({
    ...extra,
    storage: { [PLAN_KEY]: JSON.stringify(plan) },
    fakeReads: { [`GET ${ENTRY}`]: () => (state.entry.status ? state.entry : { json: state.entry }) },
    fakeWrites: { [SEND]: () => ({ json: { ok: true, run: { id: "AAPL-CALL", ticker: "AAPL", side: "CALL", status: "waiting" },
      account: {}, webull: state.webull } }) },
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
    try { await chart.locator(BOX).waitFor({ state: "visible", timeout: 3_000 }); return chart.locator(BOX); } catch { /* moved: look again */ }
  }
  throw new Error("the Entry tap never opened the box");
}

// The box has read the entry route (the "Reading the live price..." line is gone).
async function readDone(box) {
  await box.locator("small", { hasText: "Reading the live price" }).waitFor({ state: "detached", timeout: 15_000 });
}

const sends = (app) => app.writes.filter((write) => `${write.method} ${write.path}` === SEND);

for (const [name, viewport] of [["desktop", undefined], ["phone", PHONE]]) {
  e2eTest(`${name}: tapping Entry opens the box with the live mid and contracts; Trade sends one limit buy`, async () => {
    const state = { entry: READY, webull: { mode: "margin", accounts: [{ account: "margin", orderId: "o1" }], error: "" } };
    await withApp(options(state, viewport ? { viewport } : {}), async (app) => {
      const { page } = app;
      const chart = await chartCard(page, "AAPL");
      const point = await entryPoint(page, chart);
      await page.clock.setFixedTime(WEDNESDAY_10AM_ET);
      // Away from the label: nothing.
      await page.mouse.click(point.pane.x + point.pane.width - 30, point.pane.y + point.pane.height - 30);
      await page.waitForTimeout(400);
      assert.equal(await chart.locator(BOX).count(), 0, "a tap away from Entry opens nothing");

      // On Entry: the contract, the live mid, today's default contracts and where it goes. Cancel sends nothing.
      let box = await tapEntry(page, chart);
      await readDone(box);
      const label = (await box.locator("b").first().innerText()).trim();
      assert.match(label, /^AAPL \d+(\.\d+)? Call [A-Z][a-z]{2} \d{1,2}$/, `the contract label: ${label}`);
      assert.equal(await box.locator(PRICE).inputValue(), "1.10");
      assert.equal(await box.locator(QTY).inputValue(), "3");
      assert.equal((await box.locator(DEST).innerText()).trim(), "Goes to: Ticker trader + Webull Margin");
      assert.equal(await box.locator(".chart-entry-trade-go").isDisabled(), false);
      const shown = await box.boundingBox();
      const area = await chart.locator(".oi-finder-candle-chart").first().boundingBox();
      const inside = shown.x >= area.x - 1 && shown.x + shown.width <= area.x + area.width + 1
        && shown.y >= area.y - 1 && shown.y + shown.height <= area.y + area.height + 1;
      assert.ok(inside, `the box stays inside the chart: box ${JSON.stringify(shown)} chart ${JSON.stringify(area)}`);
      if (viewport) {
        const field = await box.locator(PRICE).boundingBox();
        assert.ok(field.height >= 44, `the Price field is finger-sized on a phone (${field.height}px)`);
      }
      await box.locator(".chart-entry-trade-close").click();
      await box.waitFor({ state: "detached", timeout: 10_000 });
      assert.equal(sends(app).length, 0, "Cancel sends nothing");

      // Again: his own price and contracts, then Trade: one request with the chart's contract.
      box = await tapEntry(page, chart);
      await readDone(box);
      await box.locator(PRICE).fill("1.05");
      await box.locator(QTY).fill("1");
      await box.locator(".chart-entry-trade-go").click();
      await box.locator("p", { hasText: "sent." }).waitFor({ state: "visible", timeout: 10_000 });
      const sent = sends(app);
      assert.equal(sent.length, 1);
      const body = JSON.parse(sent[0].body || "{}");
      assert.equal(body.ticker, "AAPL");
      assert.equal(body.side, "CALL");
      assert.equal(body.price, 1.05);
      assert.equal(body.qty, 1);
      assert.match(body.contract, /^AAPL/);
      assert.match(body.expiry, /^\d{4}-\d{2}-\d{2}$/);
      assert.ok(body.strike > 0);
      assert.ok(body.stopStock === null || body.stopStock > 0);
      // 2026-12-06 OI stop: the request carries the stop line's own loss (-50%, or -51..-75% when the stop sits
      // 0.5 past a high-OI level), so the robot's option stop sells at the loss the chart shows.
      const stopLine = String(await chart.locator(LINES).getAttribute("data-lines")).split("|").find((item) => item.startsWith("stop:")) || "";
      const shownLoss = stopLine.match(/Stop [\d.]+ {2}−(\d+)%/);
      if (body.stopStock > 0) {
        assert.ok(shownLoss, `the stop line shows its loss: ${stopLine}`);
        assert.ok(body.stopLossPct >= 50 && body.stopLossPct <= 75, `loss ${body.stopLossPct}`);
        // The -50% stop sends 50. An OI stop's loss is worked out again against the price typed in the box (the
        // chart's own percent is against its entry), so it is 50-75 but need not equal the line's number.
        if (/0\.5 under [\d.]+ OI/.test(stopLine)) assert.ok(Number(shownLoss[1]) > 50, stopLine);
        else assert.equal(body.stopLossPct, 50, `request loss vs stop line: ${stopLine}`);
      } else {
        assert.equal(body.stopLossPct, null);
      }
      const text = await box.innerText();
      assert.ok(text.includes(`${label}: limit buy 1 at $1.05 sent. Ticker trader + Webull Margin.`), text);
      assert.equal(await box.locator("p.is-error").count(), 0, "Webull took it: no error line");
      await box.locator(".chart-entry-trade-close").click();
      await box.waitFor({ state: "detached", timeout: 10_000 });

      // Webull did not take it: the sent line names only the Ticker trader, Webull's error under it.
      state.webull = { mode: "margin", accounts: [], error: "Webull Margin did not answer; the Ticker trader has it." };
      box = await tapEntry(page, chart);
      await readDone(box);
      await box.locator(".chart-entry-trade-go").click();
      await box.locator("p", { hasText: "sent." }).waitFor({ state: "visible", timeout: 10_000 });
      const failedText = await box.innerText();
      assert.ok(failedText.includes(label + ": limit buy 3 at $1.10 sent. Ticker trader."), failedText);
      assert.ok(!failedText.includes("+ Webull Margin."), "no Webull account is claimed");
      assert.match(await box.locator("p.is-error").innerText(), /Webull Margin did not answer/);
      await box.locator(".chart-entry-trade-close").click();
      await box.waitFor({ state: "detached", timeout: 10_000 });

      // Outside the trade window (the server says so): Trade greyed out, with the reason.
      state.entry = { ...READY, windowOpen: false };
      box = await tapEntry(page, chart);
      await readDone(box);
      assert.equal(await box.locator(".chart-entry-trade-go").isDisabled(), true);
      assert.match(await box.locator("p.is-error").innerText(), /Trades are taken 9:30 to 3:50 PM ET\./);
      await box.locator(".chart-entry-trade-close").click();
      await box.waitFor({ state: "detached", timeout: 10_000 });

      // Already running for AAPL Call: Trade greyed out, with the server's words.
      state.entry = { ...READY, busy: true, busyText: "Already in the Ticker trader, stop it first" };
      box = await tapEntry(page, chart);
      await readDone(box);
      assert.equal(await box.locator(".chart-entry-trade-go").isDisabled(), true);
      assert.match(await box.locator("p.is-error").innerText(), /Already in the Ticker trader, stop it first/);
      await box.locator(".chart-entry-trade-close").click();
      await box.waitFor({ state: "detached", timeout: 10_000 });

      // No live quote: the chain's mid stays, with the quote's own time, and Trade is still allowed (the server checks again).
      state.entry = { ...READY, live: false, mid: null, bid: null, ask: null };
      box = await tapEntry(page, chart);
      await readDone(box);
      assert.match(await box.locator('[data-testid="chart-entry-asof"]').innerText(), /^Chain price as of 10:00$/, "READY.quoteAt is 10:00 ET");
      assert.ok(Number(await box.locator(PRICE).inputValue()) > 0, "the chain's mid is in Price");
      assert.equal(await box.locator(".chart-entry-trade-go").isDisabled(), false);
      await box.locator(".chart-entry-trade-close").click();
      await box.waitFor({ state: "detached", timeout: 10_000 });

      // The read failed: the chain's mid with no time claimed, and no Webull account claimed.
      state.entry = { status: 503, json: { error: "warming" } };
      box = await tapEntry(page, chart);
      await readDone(box);
      assert.equal((await box.locator('[data-testid="chart-entry-asof"]').innerText()).trim(), "Chain price (not live)");
      assert.equal((await box.locator(DEST).innerText()).trim(), "Goes to: Ticker trader + Webull (per the Bot page switch)");
      assert.ok(Number(await box.locator(PRICE).inputValue()) > 0, "the chain's mid is in Price");
      await box.locator(".chart-entry-trade-close").click();
      await box.waitFor({ state: "detached", timeout: 10_000 });

      assert.equal(sends(app).length, 2, "only the two Trades sent anything");
      assert.equal(await overflowsSideways(page), false);
      noPageErrors(app);
    });
  }, { timeout: 420_000 });
}
