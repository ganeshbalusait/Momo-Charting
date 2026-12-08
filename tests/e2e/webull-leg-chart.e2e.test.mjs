// Bot page -> an open Webull practice trade -> its chart (2026-12-08, his "Positive trade make color green and red
// for loss. When I click the open position take me to the chart ... with trade took entry/target/stop loss. I can
// move SL or target"). The Webull read is canned; the chart's own reads are left to the app. Nothing is written:
// the plan lives in this browser, and the harness stops every POST.

import assert from "node:assert/strict";

import { PHONE, e2eTest, overflowsSideways, withApp } from "./harness.mjs";
import { cardSelector } from "./charts-studies-helpers.mjs";

const WEBULL_READ = "GET /api/momx-scanner/ticker-trader/webull";
const DESK_READ = "GET /api/momx-scanner/bot-desk";
const SECTION = "[data-testid='bot-view'] [data-testid='bh-root'] [data-testid='webull-practice']";
const PLAN_KEY = "agx.chartProjectRoi.v1";
const tid = (name) => `[data-testid='${name}']`;

const leg = (extra) => ({
  entryId: "e-nvda", account: "margin", name: "Margin", ticker: "NVDA", side: "CALL", strike: 104, expiry: "2026-12-11",
  status: "open", paid: 1.08, filled: 1, held: 1, sold: 0, qty: 1, stopStock: 98.5, targetStock: 112, stopLossPct: 50, pl: null,
  levels: { target: 2.16, optionStop: 0.54, stopPct: 50, stopStock: 98.5, trailStop: null, targetHit: false, stopHit: null, targetStock: 112 },
  sim: { status: "open", qty: 1, entry: 1.08, pl: 25 }, ...extra,
});

function view() {
  return {
    mode: "margin", keysSet: true, asOf: "2026-12-08T09:51:52-05:00", error: null,
    accounts: [{ key: "margin", name: "Margin", idTail: "4410", value: 5062.66, cash: 3802.1, buyingPower: 7604.2, dayPl: 25, openPl: 25,
      positions: [], openOrders: [], todayOrders: [], error: null, asOf: "2026-12-08T09:51:52-05:00" }],
    legs: [
      leg(),
      leg({ entryId: "e-amzn", ticker: "AMZN", strike: 265, stopStock: 254.5, targetStock: null, sim: { status: "open", qty: 1, entry: 0.99, pl: -15 } }),
      leg({ entryId: "e-old", ticker: "TSLA", strike: 340, status: "closed", pl: -12, closeReason: "Stop", sim: { status: "closed", qty: 1, entry: 2, pl: -12 } }),
    ],
    unsold: [], journal: null,
  };
}

const fakes = {
  fakeReads: { [WEBULL_READ]: { json: view() }, [DESK_READ]: { json: { asOf: "2026-12-08T09:00:00-05:00", accounts: {} } } },
};

for (const [label, viewport] of [["desktop", undefined], ["phone", PHONE]]) {
  e2eTest(`${label}: the simulation result is green when up and red when down; tapping an open trade opens its chart with its entry, target and stop`, async () => {
    await withApp({ view: "Bot", ...(viewport ? { viewport } : {}), storage: { "bot.view": "home" }, ...fakes }, async (app) => {
      const { page } = app;
      const legs = page.locator(SECTION).locator(tid("wb-leg"));
      await legs.first().waitFor({ timeout: 60_000 });
      assert.equal(await legs.count(), 3);

      // Colours: +$25 green, −$15 red, read from the screen.
      const color = (i) => legs.nth(i).locator(tid("wb-leg-sim")).evaluate((el) => getComputedStyle(el).color);
      const rgb = (c) => c.match(/\d+/g).slice(0, 3).map(Number);
      const [up, down] = [rgb(await color(0)), rgb(await color(1))];
      assert.ok(up[1] > up[0] && up[1] > 120, `up is green: ${up}`);
      assert.ok(down[0] > down[1] && down[0] > 150, `down is red: ${down}`);
      assert.match(await legs.nth(0).locator(tid("wb-leg-sim")).getAttribute("class"), /is-up/);
      assert.match(await legs.nth(1).locator(tid("wb-leg-sim")).getAttribute("class"), /is-down/);

      // Open trades say "Chart ›"; the finished one does not.
      assert.equal(await legs.nth(0).locator(tid("wb-leg-chart")).count(), 1);
      assert.equal(await legs.nth(2).locator(tid("wb-leg-chart")).count(), 0);
      assert.match(await legs.nth(0).locator(tid("wb-leg-chart")).innerText(), /NVDA 104 Call · Margin\s+Chart ›/);
      if (viewport) {
        const box = await legs.nth(0).locator(tid("wb-leg-chart")).boundingBox();
        assert.ok(box && box.x >= 0 && box.x + box.width <= PHONE.width, JSON.stringify(box));
        assert.equal(await overflowsSideways(page), false);
      }

      await legs.nth(0).locator(tid("wb-leg-chart")).click();
      await page.locator(cardSelector("NVDA")).first().waitFor({ timeout: 90_000 });
      const plan = await page.evaluate((key) => JSON.parse(localStorage.getItem(key) || "{}").NVDA, PLAN_KEY);
      assert.equal(plan.side, "CALL");
      assert.equal(plan.auto, false);
      assert.equal(plan.hidden, false);
      assert.equal(plan.expiry, "2026-12-11");
      assert.equal(plan.strike, 104);
      assert.equal(plan.entry, 1.08);
      assert.equal(plan.contracts, 1);
      assert.equal(plan.stop, 98.5);
      assert.equal(plan.target, 112);
      assert.equal(plan.fromTrade, true);
      // ROI is on for NVDA on the chart's toolbar, Call picked (the lines to drag are the card's own).
      const roi = page.locator(cardSelector("NVDA")).first().locator("button.oi-finder-chart-roi");
      await roi.waitFor({ timeout: 30_000 });
      assert.equal(await roi.getAttribute("aria-pressed"), "true");
      // Opening the chart sends its usual background posts (news refresh, load timing). None may reach the trading
      // routes: no order, no stop, no move of a stop or target until he drags one.
      const trading = app.writes.filter((w) => /\/ticker-trader\//.test(w.path));
      assert.deepEqual(trading, [], "nothing sent to the trading routes");
      assert.deepEqual(app.pageErrors, []);
    });
  });
}
