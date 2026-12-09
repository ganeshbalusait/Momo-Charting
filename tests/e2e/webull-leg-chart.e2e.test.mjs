// Bot page -> an open Webull practice trade -> its chart (2026-12-08, his "Positive trade make color green and red
// for loss. When I click the open position take me to the chart ... with trade took entry/target/stop loss. I can
// move SL or target"). Tapping the trade opens the simple pop-up chart first (his "Simple chart see the chart in image
// like this"): today's line with the trade's Entry, target and stops; "Full chart ›" opens Charts & OI to drag them.
// The Webull read, NVDA's day bars and NVDA's option chain are canned; the full chart's other reads are left to the
// app. Nothing is written: the plan lives in this browser, and the harness stops every POST.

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
      // 2026-12-08 "Show that also where it hit ?": a finished trade with its buy and its stop-out
      // strike near the canned ~$100 day line, so the option model can price its target and option stop
      leg({ entryId: "e-meta", ticker: "META", strike: 102, status: "closed", paid: 0.5, pl: -30, held: 0, sold: 1,
        levels: { target: 1.0, optionStop: 0.25, stopPct: 50, stopStock: 98.5, trailStop: null, targetHit: false, stopHit: "option", targetStock: 112 },
        buy: { filled: 1, price: 0.5, filledAt: "2026-12-08T09:40:10-05:00" },
        sells: [{ filled: 1, price: 0.2, filledAt: "2026-12-08T10:21:05-05:00", status: "FILLED" }],
        events: [{ at: "2026-12-08T09:40:10-05:00", text: "Bought 1 at $0.50." },
          { at: "2026-12-08T10:21:00-05:00", text: "Option stop: the bid $0.20 is down 60% from the $0.50 paid (the stop is 50%), selling 1 at $0.20." },
          { at: "2026-12-08T10:21:05-05:00", text: "Sold 1 at $0.20." }],
        sim: { status: "closed", qty: 1, entry: 0.5, pl: -30 } }),
    ],
    unsold: [], journal: null,
  };
}

// NVDA at 101.40 today, and a Dec 11 chain around it (the trade is the 104 call, paid 1.08).
const SPOT = 101.4;
const EXPIRY = "2026-12-11";
const optionRow = (side, strike) => {
  const intrinsic = side === "CALL" ? Math.max(SPOT - strike, 0) : Math.max(strike - SPOT, 0);
  const mark = Math.round((intrinsic + Math.max(0.1, 2.2 - Math.abs(SPOT - strike) * 0.3)) * 100) / 100;
  return { side, strike, expiry: EXPIRY, days_to_expiration: 3, mark, bid: Math.round((mark - 0.05) * 100) / 100,
    ask: Math.round((mark + 0.05) * 100) / 100, delta: side === "CALL" ? 0.4 : -0.4, gamma: 0.05, open_interest: 900, expected_move: 3 };
};
const CHAIN = {
  symbol: "NVDA", underlyingPrice: SPOT, stale: false, scannedAt: new Date().toISOString(),
  currentAtm: { expiry: EXPIRY, expectedMove: 3 }, expiryExpectedMoves: { [EXPIRY]: 3 },
  selectedExpiryChainRows: [96, 98, 100, 102, 104, 106, 108].flatMap((k) => [optionRow("CALL", k), optionRow("PUT", k)]),
};
// 5m closes 9:30-11:00 ET on Dec 8 (14:30 UTC on).
const DAY_BARS = { symbol: "NVDA", bars: Array.from({ length: 19 }, (_, i) => [Date.UTC(2026, 11, 8, 14, 30) / 1000 + i * 300, 100.2 + (i % 5) * 0.3]) };

const fakes = {
  fakeReads: {
    [WEBULL_READ]: { json: view() }, [DESK_READ]: { json: { asOf: "2026-12-08T09:00:00-05:00", accounts: {} } },
    "GET /api/momx-scanner/daybars": (read) => ({ json: /symbol=(NVDA|META)/.test(read.search) ? DAY_BARS : { bars: [] } }),
    "GET /api/oi-finder": { json: CHAIN },
  },
};

for (const [label, viewport] of [["desktop", undefined], ["phone", PHONE]]) {
  e2eTest(`${label}: the simulation result is green when up and red when down; tapping an open trade opens a simple chart with its entry, target and stops, and Full chart opens it to drag`, async () => {
    await withApp({ view: "Bot", ...(viewport ? { viewport } : {}), storage: { "bot.view": "home" }, ...fakes }, async (app) => {
      const { page } = app;
      const legs = page.locator(SECTION).locator(tid("wb-leg"));
      await legs.first().waitFor({ timeout: 60_000 });
      assert.equal(await legs.count(), 4);

      // Colours: +$25 green, −$15 red, read from the screen.
      const color = (i) => legs.nth(i).locator(tid("wb-leg-sim")).evaluate((el) => getComputedStyle(el).color);
      const rgb = (c) => c.match(/\d+/g).slice(0, 3).map(Number);
      const [up, down] = [rgb(await color(0)), rgb(await color(1))];
      assert.ok(up[1] > up[0] && up[1] > 120, `up is green: ${up}`);
      assert.ok(down[0] > down[1] && down[0] > 150, `down is red: ${down}`);
      assert.match(await legs.nth(0).locator(tid("wb-leg-sim")).getAttribute("class"), /is-up/);
      assert.match(await legs.nth(1).locator(tid("wb-leg-sim")).getAttribute("class"), /is-down/);

      // Open trades say "Chart ›"; a finished one does only when it has a buy or sell to show.
      assert.equal(await legs.nth(0).locator(tid("wb-leg-chart")).count(), 1);
      assert.equal(await legs.nth(2).locator(tid("wb-leg-chart")).count(), 0);
      assert.match(await legs.nth(0).locator(tid("wb-leg-chart")).innerText(), /NVDA 104 Call · Margin\s+Chart ›/);
      if (viewport) {
        const box = await legs.nth(0).locator(tid("wb-leg-chart")).boundingBox();
        assert.ok(box && box.x >= 0 && box.x + box.width <= PHONE.width, JSON.stringify(box));
        assert.equal(await overflowsSideways(page), false);
      }

      // The tap opens the simple chart: today's line and the trade's own levels, named as the Journal names them.
      await legs.nth(0).locator(tid("wb-leg-chart")).click();
      const pop = page.locator(tid("wb-trade-chart"));
      await pop.locator(tid("wb-trade-chart-figure")).waitFor({ timeout: 30_000 });
      assert.match(await pop.locator("h4").innerText(), /NVDA 104 Call · Margin/);
      assert.match(await pop.locator("figcaption").innerText(), /today 4:00.20:00 ET/);
      const labels = await pop.locator(`${tid("wb-trade-chart-labels")} li`).evaluateAll((els) => els.map((el) => [el.dataset.key, el.innerText.replace(/\s+/g, " ").trim()]));
      const byKey = Object.fromEntries(labels);
      assert.equal(byKey.entry, "Entry $1.08");
      // 2026-12-08 "Add the percentage also for target/SL": option levels from the $1.08 paid, stock levels from the entry.
      assert.equal(byKey["rule-target"], "Target $2.16 (+100%)");
      assert.match(byKey.mine, /^Your target 112\.00 \(\+\d+\.\d%\)$/);
      assert.match(byKey.stop, /^Stop 98\.50 \(−\d+\.\d%\)$/);
      assert.equal(byKey["option-stop"], "Opt stop $0.54 (−50%)");
      const lineKeys = await pop.locator("svg line.wb-tc-level").evaluateAll((els) => els.map((el) => el.dataset.key));
      assert.deepEqual([...lineKeys].sort(), labels.map(([key]) => key).sort(), "a dashed line for every label");
      assert.equal(await pop.locator(tid("wb-trade-chart-note")).count(), 0, "the option prices loaded");
      assert.ok(await pop.locator("svg line.momx-daychart-line").count() > 5, "today's price line is drawn");
      if (viewport) {
        const box = await pop.boundingBox();
        assert.ok(box && box.x >= 0 && box.x + box.width <= PHONE.width, JSON.stringify(box));
        assert.equal(await overflowsSideways(page), false);
      }
      // × closes it; Escape too.
      await pop.locator(tid("wb-trade-chart-close")).click();
      assert.equal(await page.locator(tid("wb-trade-chart")).count(), 0);
      await legs.nth(0).locator(tid("wb-leg-chart")).click();
      await pop.waitFor({ timeout: 10_000 });
      await page.keyboard.press("Escape");
      assert.equal(await page.locator(tid("wb-trade-chart")).count(), 0);
      assert.equal(await page.evaluate((key) => JSON.parse(localStorage.getItem(key) || "{}").NVDA || null, PLAN_KEY), null,
        "the simple chart changes no chart plan");

      // A finished trade: where it bought and where the stop sold it, on the line; nothing to move, so no Full chart.
      assert.equal(await legs.nth(3).locator(tid("wb-leg-chart")).count(), 1);
      await legs.nth(3).locator(tid("wb-leg-chart")).click();
      await pop.locator(`${tid("wb-trade-chart-fills")} .wb-tc-dot`).nth(1).waitFor({ timeout: 30_000 });
      const dots = await pop.locator(`${tid("wb-trade-chart-fills")} .wb-tc-dot`).evaluateAll((els) => els.map((el) => [el.dataset.key, el.className, el.innerText]));
      assert.deepEqual(dots, [["buy-0", "wb-tc-dot is-buy", "B 1 @0.50"], ["sell-0", "wb-tc-dot is-down", "S 1 @0.20"]]);
      const fillList = await pop.locator(`${tid("wb-trade-chart-fill-list")} li`).allInnerTexts();
      assert.deepEqual(fillList.map((t) => t.replace(/\s+/g, " ").trim()), ["9:40 AM Bought 1 at $0.50", "10:21 AM Sold 1 at $0.20 (−60%) · Option stop"]);
      assert.equal(await pop.locator(tid("wb-trade-chart-full")).count(), 0);
      // 2026-12-08 evening "I dont see the entry, exit & stop loss": its own Entry, Exit and stock stop lines, labelled.
      await pop.locator("svg line.wb-tc-level").nth(2).waitFor({ state: "attached", timeout: 10_000 });  // a flat line has no height
      assert.deepEqual(await pop.locator("svg line.wb-tc-level").evaluateAll((els) => els.map((el) => [el.dataset.key, el.getAttribute("class")])),
        [["entry", "wb-tc-level is-entry"], ["exit-0", "wb-tc-level is-exit-down"], ["stop", "wb-tc-level is-stop"], ["mine", "wb-tc-level is-target"],
          // 2026-12-08 "In chart I don't see the target lines": the option target and option stop, placed from the fills
          ["rule-target", "wb-tc-level is-target"], ["option-stop", "wb-tc-level is-stop"]]);
      const done = (await pop.locator(`${tid("wb-trade-chart-labels")} li`).allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
      assert.deepEqual(done.slice(0, 2), ["Entry $0.50", "Exit $0.20 (−60%)"]);
      assert.match(done[2], /^Stock stop 98\.50 \([+−]\d+\.\d%\)$/);
      assert.match(done[3], /^Your target 112\.00 \([+−]\d+\.\d%\)$/);
      assert.equal(done[4], "≈ Target $1.00 (+100%)");
      assert.equal(done[5], "≈ Opt stop $0.25 (−50%)");
      // a call: its target sits above the entry
      const ys = Object.fromEntries(await pop.locator("svg line.wb-tc-level").evaluateAll((els) => els.map((el) => [el.dataset.key, Number(el.getAttribute("y1"))])));
      assert.ok(ys["rule-target"] < ys.entry, JSON.stringify(ys));
      assert.equal(done.length, 6);
      assert.match(await pop.locator(tid("wb-trade-chart-note")).innerText(), /estimates/);
      if (viewport) assert.equal(await overflowsSideways(page), false);
      await page.keyboard.press("Escape");

      // "Full chart ›" opens Charts & OI on the trade, where Stop and Target are dragged.
      await legs.nth(0).locator(tid("wb-leg-chart")).click();
      await pop.locator(tid("wb-trade-chart-full")).click();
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
      assert.deepEqual(plan.tradeExit, { target: 2.16, optionStop: 0.54, trailStop: null }, "the exit rule's +100% and option stop, as on the Bot page");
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
