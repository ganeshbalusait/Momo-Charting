// The Webull ticker page (2026-12-07, his "When I click on this tickers it should show me when I took the trade like
// journal. Date/time, when I took cons all the details pnl, target and stop loss. See Webull screenshot I want same").
// Bot home -> Webull practice -> P&L tab: a tap on a ticker in Symbol P&L or "By ticker" opens a full page with the
// range's cumulative / realized / unrealized P&L, the position still held and every trade with its times, prices,
// P&L, how it ended and its target and stop. The Webull read is canned; nothing is written.

import assert from "node:assert/strict";

import { PHONE, e2eTest, withApp } from "./harness.mjs";

const WEBULL_READ = "GET /api/momx-scanner/ticker-trader/webull";
const DESK_READ = "GET /api/momx-scanner/bot-desk";
const HOME = { "bot.view": "home", "bot.homeSeen": "1", "wb.pnlTab": "pnl" };
const tid = (name) => `[data-testid='${name}']`;
const text = async (locator) => (await locator.innerText()).replace(/\s+/g, " ").trim();

const LEVELS = { target: 4.6, optionStop: 1.15, stopPct: 50, stopStock: 105.07, trailStop: null, targetHit: false, stopHit: null };
const trade = (o) => ({ kind: "CALL", fees: 0.11, how: "Sold", day: o.closedAt.slice(0, 10), ...o });

function view() {
  return {
    mode: "margin", keysSet: true, asOf: "2026-12-07T15:00:00-05:00", error: null,
    accounts: [
      { key: "cash", name: "Cash", idTail: "7781", value: 2000, cash: 2000, buyingPower: 2000, dayPl: 0, openPl: 0,
        positions: [], openOrders: [], todayOrders: [], error: null, asOf: "2026-12-07T15:00:00-05:00" },
      { key: "margin", name: "Margin", idTail: "NO5B", value: 3850, cash: 3000, buyingPower: 6000, dayPl: 10, openPl: 105,
        positions: [{ symbol: "ANT261218C00140000", qty: 1, cost: 1.5, value: 255, pl: 105, plPct: 70, last: 2.55, dayPl: 30, ours: true }],
        openOrders: [], todayOrders: [], error: null, asOf: "2026-12-07T15:00:00-05:00" },
    ],
    legs: [], unsold: [], history: [],
    journal: {
      error: null, asOf: "2026-12-07T14:00:00-05:00",
      accounts: {
        cash: { days: [], trades: [], open: [], unmatched: 0, readThrough: "2026-12-07", since: null },
        margin: {
          days: [
            { day: "2026-12-03", pl: 69.89, fees: 0.11, byTicker: { ANT: 69.89 }, byClass: { options: 69.89 } },
            { day: "2026-12-04", pl: -30.11, fees: 0.11, byTicker: { ABNB: -30.11 }, byClass: { options: -30.11 } },
          ],
          trades: [
            trade({ contract: "ANT261204C00120000", ticker: "ANT", strike: 120, expiry: "2026-12-04", qty: 1, paid: 2.3, sold: 3, pl: 69.89,
              pct: 30.4, openedAt: "2026-12-02T10:09:33-05:00", closedAt: "2026-12-03T09:30:06-05:00", entryId: "ANT-CALL-1",
              outcome: { key: "target", label: "Target hit", detail: "your target 118.00 hit" },
              levels: { ...LEVELS, targetStock: 118, targetStockHit: true } }),
            trade({ contract: "ABNB261205C00130000", ticker: "ABNB", strike: 130, expiry: "2026-12-05", qty: 1, paid: 0.42, sold: 0.12, pl: -30.11,
              pct: -71.7, openedAt: "2026-12-04T12:39:00-05:00", closedAt: "2026-12-04T12:53:00-05:00", entryId: null, outcome: null, levels: null }),
          ],
          open: [{ contract: "ANT261218C00140000", ticker: "ANT", kind: "CALL", strike: 140, expiry: "2026-12-18", qty: 1, paid: 1.5,
            openedAt: "2026-12-07T09:41:00-05:00", entryId: "ANT-CALL-2", outcome: { key: "open", label: "Still open", detail: "" },
            levels: { target: 3, optionStop: 0.75, stopPct: 50, stopStock: 112, trailStop: null, targetHit: false, stopHit: null } }],
          unmatched: 0, readThrough: "2026-12-07", since: "2026-12-02",
        },
      },
    },
  };
}

const fakes = { fakeReads: { [WEBULL_READ]: () => ({ json: view() }), [DESK_READ]: { json: { asOf: "2026-12-07T23:00:00-05:00", accounts: {} } } } };

for (const [label, viewport] of [["desktop", undefined], ["phone", PHONE]]) {
  e2eTest(`${label}: tapping a ticker opens its page with each trade's time, contract, P&L, target and stop`, async () => {
    await withApp({ view: "Bot", ...(viewport ? { viewport } : {}), storage: HOME, ...fakes }, async (app) => {
      const { page } = app;
      const pnl = page.locator(tid("wb-pnl"));
      await pnl.locator(tid("wb-pnl-range-ALL")).waitFor({ timeout: 60_000 });
      await pnl.locator(tid("wb-pnl-range-ALL")).click();
      // the rows read as before (the arrow is drawn), and ANT is first
      assert.deepEqual(await pnl.locator(`${tid("wb-score-row")} b:first-child`).allInnerTexts(), ["ANT", "ABNB"]);
      await pnl.locator(tid("wb-score-row")).filter({ hasText: "ANT" }).click();

      const tp = page.locator(tid("wtp"));
      await tp.waitFor({ timeout: 10_000 });
      assert.equal(await text(tp.locator(tid("wtp-ticker"))), "ANT");
      assert.equal(await text(tp.locator(tid("wtp-cumulative"))), "+$174.89");
      assert.equal(await text(tp.locator(tid("wtp-realized"))), "Realized P&L +$69.89");
      assert.equal(await text(tp.locator(tid("wtp-unrealized"))), "Unrealized P&L +$105.00");
      // the range ends today (ET), as the app reads it
      const etToday = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "2-digit", day: "2-digit", year: "numeric" }).format(new Date());
      assert.equal(await text(tp.locator(tid("wtp-range"))), `Range: all - ${etToday}`);

      const held = tp.locator(tid("wtp-open"));
      assert.equal(await held.count(), 1);
      assert.match(await text(held), /ANT 140 Call .*Bought Mon, Dec 7, 9:41 AM ET at \$1\.50.*Now \$2\.55/);
      assert.equal(await text(held.locator(tid("wtp-target"))), "Target Option $3.00 (+100%)");
      assert.equal(await text(held.locator(tid("wtp-stop"))), "Stop loss Option $0.75 (−50%) · stock 112.00");

      const done = tp.locator(tid("wtp-trade"));
      assert.equal(await done.count(), 1, "only ANT's trades");
      assert.equal(await text(done.locator(tid("wtp-bought"))), "Bought Wed, Dec 2, 10:09 AM ET at $2.30");
      assert.equal(await text(done.locator(tid("wtp-sold"))), "Sold Thu, Dec 3, 9:30 AM ET at $3.00");
      assert.equal(await text(done.locator(tid("wtp-money"))), "+$69.89 +30%");
      assert.equal(await text(done.locator(tid("wtp-outcome"))), "Target hit");
      assert.equal(await text(done.locator(tid("wtp-target"))), "Target Option $4.60 (+100%) · your stock target 118.00 hit");
      assert.equal(await text(done.locator(tid("wtp-stop"))), "Stop loss Option $1.15 (−50%) · stock 105.07");

      if (viewport) {
        const fits = await tp.evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
        assert.ok(fits, "nothing cut off sideways on the phone");
        const back = await tp.locator(tid("wtp-back")).boundingBox();
        assert.ok(back && back.y >= 0 && back.x >= 0, "the back arrow is on screen");
      }
      // Tab stays inside the page (Back is its only button)
      await page.keyboard.press("Tab");
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-testid")), "wtp-back");
      await tp.locator(tid("wtp-back")).click();
      await tp.waitFor({ state: "detached" });

      // "By ticker": his own Webull trade says it has no app target or stop; Escape closes
      await pnl.locator(tid("wb-breakdown-ticker-row")).filter({ hasText: "ABNB" }).click();
      await tp.waitFor();
      assert.equal(await text(tp.locator(tid("wtp-outcome"))), "Your own Webull trade");
      assert.equal(await text(tp.locator(tid("wtp-plan-note"))), "Placed in Webull: no app target or stop.");
      assert.equal(await text(tp.locator(tid("wtp-unrealized"))), "Unrealized P&L $0.00");
      await page.keyboard.press("Escape");
      await tp.waitFor({ state: "detached" });

      assert.equal(app.writes.length, 0, "reading only");
      assert.deepEqual(app.pageErrors, []);
    });
  });
}
