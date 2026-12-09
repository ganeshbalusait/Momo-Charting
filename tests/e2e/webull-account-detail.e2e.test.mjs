// Bot page -> a Webull account card -> "Detail ›" (2026-12-08, his "I want detail like Webull in our Webull bot",
// with Webull's Individual Margin detail screens): Net Account Value, Open / Day's P&L, the account value line with
// 5D..All, and the Asset Allocation / Total Market Value rings. The Webull read is canned; nothing is written.

import assert from "node:assert/strict";

import { PHONE, e2eTest, overflowsSideways, withApp } from "./harness.mjs";

const WEBULL_READ = "GET /api/momx-scanner/ticker-trader/webull";
const DESK_READ = "GET /api/momx-scanner/bot-desk";
const SECTION = "[data-testid='bot-view'] [data-testid='bh-root'] [data-testid='webull-practice']";
const tid = (name) => `[data-testid='${name}']`;

function view() {
  return {
    mode: "margin", keysSet: true, asOf: "2026-12-08T22:00:00-05:00", error: null,
    accounts: [{
      key: "margin", name: "Margin", idTail: "NO5B", value: 3477.79, cash: 2739.79, buyingPower: 2739.79, dayPl: -382.7, openPl: -335,
      marketValue: 738, intradayBp: 10959.16, overnightBp: 5479.58, error: null, asOf: "2026-12-08T22:00:00-05:00",
      positions: [
        { symbol: "NFLX261211C00062000", qty: 6, value: 117, cost: 0.41, last: 0.2, pl: -129, plPct: -52.44, dayPl: -126.28 },
        { symbol: "SPY261211P00700000", qty: 4, value: 621, cost: 2.4, last: 1.55, pl: -340, plPct: -35.4, dayPl: -200 },
      ],
      openOrders: [], todayOrders: [],
    }],
    legs: [], unsold: [],
    journal: { asOf: "2026-12-08T22:00:00-05:00", error: null, accounts: {
      margin: { since: "2026-11-02", days: [{ day: "2026-12-03", pl: -349.31 }, { day: "2026-12-04", pl: -200.89 }, { day: "2026-12-07", pl: -404.35 }],
        trades: [], open: [], unmatched: [] },
      cash: { since: "2026-11-02", days: [], trades: [], open: [], unmatched: [] } } },
  };
}

const fakes = { fakeReads: { [WEBULL_READ]: { json: view() }, [DESK_READ]: { json: { asOf: "2026-12-08T09:00:00-05:00", accounts: {} } } } };
const todayUs = () => {
  const [y, m, d] = new Date().toLocaleDateString("sv-SE", { timeZone: "America/New_York" }).split("-");
  return `${m}/${d}/${y}`;
};

for (const [label, viewport] of [["desktop", undefined], ["phone", PHONE]]) {
  e2eTest(`${label}: Detail on a Webull account opens Webull's detail: value, P&L, value line with ranges, allocation and market value rings`, async () => {
    await withApp({ view: "Bot", ...(viewport ? { viewport } : {}), storage: { "bot.view": "home" }, ...fakes }, async (app) => {
      const { page } = app;
      const card = page.locator(SECTION).locator(tid("wb-account-margin"));
      await card.waitFor({ timeout: 60_000 });
      const btn = card.locator(tid("wb-detail-open-btn"));
      assert.equal((await btn.innerText()).trim(), "Detail ›");
      await btn.click();
      const d = page.locator(tid("wb-detail"));
      await d.waitFor({ timeout: 10_000 });

      assert.equal(await d.locator(tid("wb-detail-nav")).innerText(), "$3,477.79");
      assert.match((await d.locator(tid("wb-detail-open")).innerText()).replace(/\s+/g, " "), /Open P&L −335\.00/);
      assert.match((await d.locator(tid("wb-detail-day")).innerText()).replace(/\s+/g, " "), /Day's P&L −382\.70/);

      // the value line ends at today's value; high/low are labelled; dates as Webull writes them
      await d.locator(tid("wb-detail-chart")).waitFor();
      assert.equal(await d.locator(tid("wb-detail-low")).innerText(), "3,477.79");
      const days = await d.locator(".wb-ad-days span").allInnerTexts();
      assert.equal(days.at(-1), todayUs());
      assert.ok(await d.locator("polyline.wb-ad-line").getAttribute("points"));
      assert.match(await d.locator(tid("wb-detail-note")).innerText(), /worked back from today/);

      // ranges: 5D on first, All goes back to the journal's start (Nov 2)
      const ranges = d.locator(`${tid("wb-detail-ranges")} button`);
      assert.deepEqual(await ranges.allInnerTexts(), ["5D", "1M", "3M", "6M", "YTD", "1Y", "All"]);
      assert.equal(await d.locator("[data-range='5D']").getAttribute("aria-pressed"), "true");
      await d.locator("[data-range='ALL']").click();
      assert.equal(await d.locator("[data-range='ALL']").getAttribute("aria-pressed"), "true");
      assert.equal((await d.locator(".wb-ad-days span").allInnerTexts())[0], "11/02/2026");

      // Asset Allocation, then Total Market Value
      const legend = async () => (await d.locator(`${tid("wb-detail-legend")} li`).allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
      assert.deepEqual(await legend(), ["Cash $2,739.79", "Option $738.00", "Stocks $0.00", "Other Derivatives $0.00"]);
      assert.deepEqual(await d.locator(".wb-ad-seg").evaluateAll((els) => els.map((el) => el.dataset.key)), ["cash", "option"]);
      await d.locator("[data-ring='market']").click();
      assert.deepEqual(await legend(), ["Long $738.00", "Short $0.00"]);
      assert.deepEqual(await d.locator(".wb-ad-seg").evaluateAll((els) => els.map((el) => el.dataset.key)), ["long"]);

      if (viewport) {
        const box = await d.boundingBox();
        assert.ok(box && box.x >= 0 && box.x + box.width <= PHONE.width, JSON.stringify(box));
        assert.equal(await overflowsSideways(page), false);
        // the pop-up sits above the phone's bottom menu bar
        await d.evaluate((el) => el.scrollTo(0, el.scrollHeight));
        const covered = await page.evaluate(() => {
          const el = document.elementFromPoint(window.innerWidth / 2, window.innerHeight - 30);
          return !el || !el.closest(".wb-tc-backdrop");
        });
        assert.equal(covered, false, "nothing covers the bottom of the pop-up");
      }
      // × closes it; Escape too
      await d.locator(tid("wb-detail-close")).click();
      assert.equal(await page.locator(tid("wb-detail")).count(), 0);
      await btn.click();
      await d.waitFor({ timeout: 10_000 });
      await page.keyboard.press("Escape");
      assert.equal(await page.locator(tid("wb-detail")).count(), 0);
      assert.deepEqual(app.writes, []);
      assert.deepEqual(app.pageErrors, []);
    });
  });
}
