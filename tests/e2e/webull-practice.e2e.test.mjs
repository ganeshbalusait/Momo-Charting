// Bot home -> "Webull practice" section (2026-12-01, frontend/src/WebullPractice.jsx): the switch for where
// chart trades go (Off / Cash / Margin / Both, Margin by default), both Webull practice accounts as Webull
// shows them, the app's trades with the simulation under them, today's orders with "Placed in Webull", and the
// red banner when something is unsold at 3:58 PM. The Webull read is canned and the switch's POST is answered
// here, so nothing reaches Webull or the live servers' state.

import assert from "node:assert/strict";

import { PHONE, e2eTest, overflowsSideways, withApp } from "./harness.mjs";

const WEBULL_READ = "GET /api/momx-scanner/ticker-trader/webull";
const MODE_WRITE = "POST /api/momx-scanner/ticker-trader/webull-mode";
const DESK_READ = "GET /api/momx-scanner/bot-desk";
const HOME = { "bot.view": "home" };
const SECTION = "[data-testid='bot-view'] [data-testid='bh-root'] [data-testid='webull-practice']";
const tid = (name) => `[data-testid='${name}']`;
const SHOTS = process.env.WEBULL_SHOTS || "";

const order = (id, side, qty, limit, status, extra = {}) => ({
  id, symbol: "NVDA261205C00104000", side, qty, limit, status, filled: 0, price: null, at: "2026-12-01T10:05:12-05:00", ours: true, ...extra });

function view(mode) {
  return {
    mode, keysSet: true, asOf: "2026-12-01T15:58:20-05:00", error: null,
    accounts: [
      { key: "cash", name: "Cash", idTail: "7781", value: 2010.58, cash: 2010.58, buyingPower: 2010.58, dayPl: -12, openPl: 0,
        positions: [], openOrders: [], todayOrders: [order("app-c-1", "BUY", 2, 1.2, "CANCELLED")], error: null, asOf: "2026-12-01T15:58:20-05:00" },
      { key: "margin", name: "Margin", idTail: "4410", value: 5062.66, cash: 3802.1, buyingPower: 7604.2, dayPl: 66, openPl: 24,
        marketValue: 304, intradayBp: 15208.4, overnightBp: 7604.2,
        positions: [
          { symbol: "NVDA261205C00104000", qty: 2, cost: 1.2, value: 264, pl: 24, plPct: 10, last: 1.32, dayPl: 20, ours: true },
          { symbol: "AAPL261205P00230000", qty: 1, cost: 0.5, value: 40, pl: -10, ours: false, label: "Placed in Webull" },
        ],
        openOrders: [order("app-m-2", "SELL", 2, 1.45, "SUBMITTED")],
        todayOrders: [
          order("app-m-1", "BUY", 3, 1.2, "FILLED", { filled: 3, price: 1.18 }),
          order("app-m-2", "SELL", 2, 1.45, "SUBMITTED"),
          order("wb-9", "BUY", 1, 0.5, "FILLED", { symbol: "AAPL261205P00230000", filled: 1, price: 0.5, ours: false, label: "Placed in Webull" }),
        ], error: null, asOf: "2026-12-01T15:58:20-05:00" },
    ],
    legs: [
      { entryId: "e1", account: "margin", name: "Margin", ticker: "NVDA", side: "CALL", strike: 104, status: "selling", paid: 1.18, filled: 3,
        held: 2, sold: 1, pl: 22, closeReason: null, sim: { status: "open", qty: 3, entry: 1.2, pl: 66 } },
      { entryId: "e3", account: "margin", name: "Margin", ticker: "TSLA", side: "PUT", strike: 340.5, status: "closed", paid: 2, filled: 1,
        held: 0, sold: 0, pl: -12, closeReason: "Closed in Webull", sim: { status: "closed", qty: 1, entry: 2.05, pl: 220 } },
    ],
    unsold: [{ entryId: "e1", account: "margin", name: "Margin", ticker: "NVDA", held: 2, text: "NVDA 104 Call: 2 left in Margin. Check Webull." }],
    // The P&L journal (2026-12-02, "I want journal like Webull"): from Webull's own filled orders.
    journal: {
      error: null, asOf: "2026-12-02T08:30:00-05:00",
      accounts: {
        cash: { days: [], trades: [], open: [], unmatched: 0, readThrough: "2026-12-02", since: null },
        margin: {
          days: [
            { day: "2026-11-27", pl: 50, fees: 0, byTicker: { AAPL: -30, SPY: 80 }, byClass: { options: 50 } },
            { day: "2026-11-30", pl: 629.7, fees: 0.3, byTicker: { GOOGL: 629.7 }, byClass: { options: 629.7 } },
            { day: "2026-12-01", pl: -12, fees: 0, byTicker: { TSLA: -12 }, byClass: { options: -12 } },
          ],
          trades: [
            pnlTrade("TSLA261205P00340500", "TSLA", "PUT", 340.5, "2026-12-05", 1, 2, 1.88, -12, -6, 0, "2026-12-01T09:45:10-05:00", "2026-12-01T11:01:40-05:00"),
            pnlTrade("GOOGL261130C00287500", "GOOGL", "CALL", 287.5, "2026-11-30", 3, 0.35, 2.45, 629.7, 599.7, 0.3, "2026-11-30T09:43:55-05:00", "2026-11-30T13:51:17-05:00"),
            pnlTrade("SPY261127C00700000", "SPY", "CALL", 700, "2026-11-27", 1, 1, 1.8, 80, 80, 0, "2026-11-27T09:31:00-05:00", "2026-11-27T10:00:00-05:00"),
            pnlTrade("AAPL261127P00250000", "AAPL", "PUT", 250, "2026-11-27", 1, 0.5, 0.2, -30, -60, 0, "2026-11-27T09:40:00-05:00", "2026-11-27T11:00:00-05:00"),
          ],
          open: [], unmatched: 0, readThrough: "2026-12-02", since: "2026-11-27",
        },
      },
    },
  };
}

function pnlTrade(contract, ticker, kind, strike, expiry, qty, paid, sold, pl, pct, fees, openedAt, closedAt) {
  return { contract, ticker, kind, strike, expiry, qty, paid, sold, pl, pct, fees, openedAt, closedAt, day: closedAt.slice(0, 10), how: "Sold" };
}

function fakes() {
  let mode = "margin";
  return {
    fakeReads: {
      [WEBULL_READ]: () => ({ json: view(mode) }),
      [DESK_READ]: { json: { asOf: "2026-12-01T23:00:00-05:00", accounts: {} } },
    },
    fakeWrites: {
      [MODE_WRITE]: (write) => {
        const asked = JSON.parse(write.body || "{}").mode;
        mode = asked;
        return { json: { ok: true, mode: asked } };
      },
    },
  };
}

const text = async (locator) => (await locator.innerText()).replace(/\s+/g, " ").trim();

for (const [label, viewport] of [["desktop", undefined], ["phone", PHONE]]) {
  e2eTest(`${label}: Webull practice shows only the chosen account (plus one with a live trade), the trades, the orders and the 3:58 banner; the switch saves Cash`, async () => {
    await withApp({ view: "Bot", ...(viewport ? { viewport } : {}), storage: HOME, ...fakes() }, async (app) => {
      const { page } = app;
      const section = page.locator(SECTION);
      await section.locator(tid("wb-account-margin")).waitFor({ timeout: 60_000 });

      // Margin chosen: only the Margin box, with Webull's own account value (his "In margin why I see cash account
      // details?", 2026-12-02); Cash has no live trade, so its box and orders are not shown.
      assert.ok((await text(section.locator(tid("wb-account-margin")))).includes("$5,062.66"));
      assert.equal(await section.locator(tid("wb-account-cash")).count(), 0);
      assert.ok((await text(section.locator(tid("wb-account-margin")))).includes("as of 3:58:20 PM"));
      // laid out like Webull's Assets page (his "I want like this position in our app", 2026-12-02)
      const margin = section.locator(tid("wb-account-margin"));
      assert.equal(await text(margin.locator(tid("wb-nav"))), "$5,062.66");
      assert.equal(await text(margin.locator(tid("wb-day-pl"))), "Day's P&L +66.00 +1.32%");
      assert.equal(await text(margin.locator(tid("wb-open-pl"))), "Open P&L +24.00 +8.57%");
      assert.equal(await text(margin.locator(tid("wb-market-value"))), "Market Value 304.00");
      assert.deepEqual(await margin.locator(".wb-stat[data-tile]").allInnerTexts().then((l) => l.map((t) => t.replace(/\s+/g, " ").trim())),
        ["Cash Balance 3,802.10", "Intraday BP 15,208.40", "Overnight BP 7,604.20", "Options BP 7,604.20"]);
      // 2026-12-03 (his "My position why you in same box put it below box"): My Positions has its own box, after the
      // account box (under it on a phone).
      assert.equal(await margin.locator(tid("wb-pos-head")).count(), 0, "no positions inside the account box");
      const posBox = section.locator(tid("wb-positions-margin"));
      assert.equal(await text(posBox.locator(tid("wb-pos-head"))), "My Positions (2)");
      const [acctBox, posRect] = [await margin.boundingBox(), await posBox.boundingBox()];
      if (viewport) assert.ok(posRect.y >= acctBox.y + acctBox.height - 1, "on a phone the positions box is below the account box");
      else assert.ok(posRect.y >= acctBox.y + acctBox.height - 1 || posRect.x >= acctBox.x + acctBox.width - 1, "the positions box comes after the account box");
      assert.deepEqual(await posBox.locator(".wb-pos-row.is-head span").allInnerTexts(),
        ["Symbol", "Mkt Value/Qty", "Open P&L", "Last/Avg Price", "Day's P&L"]);
      const pos = posBox.locator(tid("wb-position"));
      assert.equal(await text(pos.nth(0)), "NVDA $104 05 Dec 26 (W) Call 100 264.00 2 +24.00 +10.00% 1.32 $1.20 +20.00 +8.20%");
      assert.ok((await text(pos.nth(1))).startsWith("AAPL $230 05 Dec 26 (W) Put 100 Placed in Webull 40.00 1 −10.00"));
      // on a phone the table scrolls inside its box (as in Webull) with the symbol column held in place; the page never does
      if (viewport) {
        const scroller = posBox.locator(".wb-pos-scroll");
        assert.ok(await scroller.evaluate((el) => el.scrollWidth > el.clientWidth), "the positions table scrolls sideways on a phone");
        const before = await pos.nth(0).locator(".wb-pos-sym").boundingBox();
        await scroller.evaluate((el) => { el.scrollLeft = el.scrollWidth; });
        const after = await pos.nth(0).locator(".wb-pos-sym").boundingBox();
        assert.equal(Math.round(after.x), Math.round(before.x), "the symbol column stays put");
        assert.ok(await pos.nth(0).locator("span[role='cell']").last().isVisible());
        await scroller.evaluate((el) => { el.scrollLeft = 0; });
        assert.equal(await overflowsSideways(page), false);
      }

      // The red banner, above the switch.
      const banner = section.locator(tid("wb-unsold"));
      assert.ok((await text(banner)).includes("NVDA 104 Call: 2 left in Margin. Check Webull."));
      const bannerBox = await banner.boundingBox();
      const switchBox = await section.locator("[role='group'][aria-label='Where chart trades go']").boundingBox();
      assert.ok(bannerBox.y < switchBox.y, "the banner sits above the switch");

      // Trades from the app: Webull's result with the simulation under it.
      const legs = section.locator(tid("wb-leg"));
      assert.equal(await legs.count(), 2);
      const closedRow = await text(legs.nth(1));
      assert.ok(closedRow.includes("Closed in Webull"), closedRow);
      assert.ok(closedRow.includes("Simulation: +$220.00"), closedRow);
      assert.ok((await text(legs.nth(0))).includes("Simulation: +$66.00"));
      // 2026-12-03 "Add percentage also": Webull's P&L and the simulation's, each as a % of what was paid.
      assert.equal(await text(legs.nth(0).locator(tid("wb-leg-pct"))), "+6.2%");
      assert.equal(await text(legs.nth(1).locator(tid("wb-leg-pct"))), "−6.0%");
      assert.equal(await text(legs.nth(0).locator(tid("wb-leg-sim"))), "Simulation: +$66.00 · +18.3%");
      assert.equal(await text(legs.nth(1).locator(tid("wb-leg-sim"))), "Simulation: +$220.00 · +107.3%");
      for (const i of [0, 1]) {
        const box = await legs.nth(i).locator(tid("wb-leg-sim")).boundingBox();
        const row = await legs.nth(i).boundingBox();
        assert.ok(box && row && box.x >= row.x - 1 && box.x + box.width <= row.x + row.width + 1, "the simulation line fits in its row");
      }

      // Today's orders, Margin's only: his own Webull order carries the pill; the open sell shows once.
      assert.equal(await section.locator(tid("wb-order")).count(), 3);
      assert.equal(await section.locator(`${tid("wb-order")} ${tid("wb-placed")}`).count(), 1);
      assert.ok((await text(section.locator(tid("wb-placed")))).includes("Placed in Webull"));

      if (SHOTS) {
        await page.screenshot({ path: `${SHOTS}/webull-${label}.png` });
        await legs.nth(0).scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${SHOTS}/webull-${label}-trades.png` });
      }

      // The P&L journal, like Webull's P&L page (his "I want journal like Webull", 2026-12-02): Margin chosen, so
      // it is Margin's P&L only, with no Cash / Margin buttons.
      const pnl = section.locator(tid("wb-pnl"));
      assert.equal(await text(pnl.locator(tid("wb-pnl-title"))), "MARGIN");
      // P&L and Journal are separate tabs, as in Webull's app (his "Journal and pnl it will be different tab", 2026-12-02)
      assert.equal(await pnl.locator(tid("wb-tab-pnl")).getAttribute("aria-selected"), "true");
      assert.equal(await pnl.locator(tid("wb-pnl-trades")).count(), 0, "no trades list on the P&L tab");
      assert.equal(await pnl.locator(tid("wb-pnl-acct-cash")).count(), 0);
      await pnl.locator(tid("wb-pnl-range-ALL")).click();
      assert.equal(await text(pnl.locator(tid("wb-pnl-money"))), "+$667.70");
      assert.equal(await text(pnl.locator(tid("wb-pnl-pct"))), "+15.19%");          // on the $4,394.96 before the range
      assert.ok((await text(pnl.locator(tid("wb-pnl-overview")))).includes("Fees $0.30"));
      assert.equal(await pnl.locator(`${tid("wb-pnl-trend")} svg rect`).count(), 3);
      // the calendar opens on December, the month before is November with GOOGL's day green
      assert.equal(await text(pnl.locator(tid("wb-cal-month"))), "December 2026");
      await pnl.locator(tid("wb-cal-prev")).click();
      assert.equal(await text(pnl.locator(tid("wb-cal-month"))), "November 2026");
      // the Ticker trader's calendar (his "Like this", 2026-12-02): month total and days traded, each day's P&L and
      // trade count, Mon-Fri then the week's total and trades (12-03: "It shows 8 week of trades why it shows 2?")
      assert.equal(await text(pnl.locator(tid("wb-cal-total"))), "Month: +$680 · 2 days traded · 3 trades");
      const nov30 = pnl.locator(".desk-cal-cell[data-day='2026-11-30']");
      assert.equal(await text(nov30), "30 +$630 1 trade");
      assert.match(await nov30.getAttribute("class"), /is-up/);
      assert.equal(await text(pnl.locator(".desk-cal-cell[data-day='2026-11-27']")), "27 +$50 2 trades");
      // a tap on a day lists its trades under the calendar (his "When I click on any days I want to see the trades");
      // a tap on another day switches, a tap on the same day or ✕ closes; an empty day does nothing
      await pnl.locator(".desk-cal-cell[data-day='2026-11-27']").click();
      const dayBox = pnl.locator(tid("wb-cal-day"));
      assert.equal(await text(dayBox.locator(".wb-day-head")), "Fri, Nov 27 · +$50.00 · 2 trades ✕");
      assert.deepEqual((await dayBox.locator(`${tid("wb-trade")} b`).allInnerTexts()), ["SPY · Call", "AAPL · Put"]);
      await pnl.locator(".desk-cal-cell[data-day='2026-11-30']").click();
      assert.deepEqual((await dayBox.locator(`${tid("wb-trade")} b`).allInnerTexts()), ["GOOGL · Call"]);
      assert.equal(await pnl.locator(".desk-cal-cell[data-day='2026-11-30']").getAttribute("aria-pressed"), "true");
      await pnl.locator(".desk-cal-cell[data-day='2026-11-30']").click();
      assert.equal(await dayBox.count(), 0);
      await pnl.locator(".desk-cal-cell[data-day='2026-11-26']").click();
      assert.equal(await dayBox.count(), 0);
      await pnl.locator(".desk-cal-cell[data-day='2026-11-27']").click();
      await pnl.locator(tid("wb-cal-day-close")).click();
      assert.equal(await dayBox.count(), 0);
      assert.deepEqual(await pnl.locator(".desk-cal-row.is-head span").allInnerTexts(), ["Mon", "Tue", "Wed", "Thu", "Fri", "Week"]);
      assert.deepEqual((await pnl.locator(tid("wb-cal-week")).allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim()),
        ["–", "–", "–", "+$50 2 trades", "+$630 1 trade"]);
      // "This month" brings December back; it is greyed out on this month, and so is the arrow to the month after
      assert.equal(await pnl.locator(tid("wb-cal-next")).isEnabled(), true);
      await pnl.locator(tid("wb-cal-this")).click();
      assert.equal(await text(pnl.locator(tid("wb-cal-month"))), "December 2026");
      assert.equal(await pnl.locator(tid("wb-cal-this")).isDisabled(), true);
      assert.equal(await pnl.locator(tid("wb-cal-next")).isDisabled(), true);
      assert.equal(await text(pnl.locator(tid("wb-cal-total"))), "Month: −$12 · 1 day traded · 1 trade");
      // under the calendar, the Ticker trader's tables over the chosen range (All) (his "I want CALL VS PUT, TIME OF
      // DAY BOUGHT (ET), HOLD TIME, BY TICKER", 2026-12-02)
      const rows = async (key) => (await pnl.locator(`${tid(`wb-breakdown-${key}`)} .tj-tr:not(.is-head)`).allInnerTexts())
        .map((t) => t.replace(/\s+/g, " ").trim());
      assert.deepEqual(await pnl.locator(`${tid("wb-pnl-breakdowns")} h5`).allInnerTexts(),
        ["CALL VS PUT", "TIME OF DAY BOUGHT (ET)", "HOLD TIME", "BY TICKER"]);
      assert.deepEqual(await rows("side"), ["Calls 2 100% +$710", "Puts 2 0% −$42"]);
      assert.deepEqual(await rows("time"), ["9:30-10:00 4 50% +$668", "10:00-11:00 0 – –", "11:00-13:00 0 – –", "13:00-15:00 0 – –", "15:00-16:00 0 – –"]);
      assert.deepEqual(await rows("hold"), ["Under 5 min 0 – –", "5-15 min 0 – –", "15-60 min 1 100% +$80", "1-3 hours 2 0% −$42", "Over 3 hours 1 100% +$630"]);
      assert.deepEqual(await rows("ticker"), ["AAPL 1 0% −$30", "GOOGL 1 100% +$630", "SPY 1 100% +$80", "TSLA 1 0% −$12"]);
      // the symbol scorecard
      assert.equal(await text(pnl.locator(tid("wb-score-symbols"))), "SYMBOLS TRADED 4");
      assert.equal(await text(pnl.locator(tid("wb-score-win"))), "WIN RATE 50%");
      assert.deepEqual((await pnl.locator(`${tid("wb-score-row")} b:first-child`).allInnerTexts()), ["GOOGL", "SPY", "TSLA", "AAPL"]);
      assert.equal(await pnl.locator(tid("wb-pnl-period")).count(), 0, "nothing picked: the whole range");
      // 2026-12-03 (his "why I see Google also when I choose it from calendar like Dec 2nd it will show or week show
      // fix it"): a picked day or week is what the tables and the scorecard show; "Whole range" goes back.
      await pnl.locator(tid("wb-cal-prev")).click();
      await pnl.locator(".desk-cal-cell[data-day='2026-11-27']").click();
      assert.equal(await text(pnl.locator(tid("wb-pnl-period"))), "Showing Fri, Nov 27 Whole range");
      assert.deepEqual(await rows("side"), ["Calls 1 100% +$80", "Puts 1 0% −$30"]);
      assert.deepEqual(await rows("ticker"), ["AAPL 1 0% −$30", "SPY 1 100% +$80"], "no GOOGL on Nov 27");
      assert.equal(await text(pnl.locator(tid("wb-score-head"))), "Symbol P&L · Fri, Nov 27");
      assert.deepEqual((await pnl.locator(`${tid("wb-score-row")} b:first-child`).allInnerTexts()), ["SPY", "AAPL"]);
      // a week box: that week's trades under the calendar, and the tables follow
      const weeks = pnl.locator(tid("wb-cal-week"));
      await weeks.nth(4).click();
      assert.equal(await text(pnl.locator(`${tid("wb-cal-day")} .wb-day-head`)), "Week of Nov 30 · +$629.70 · 1 trade ✕");
      assert.equal(await weeks.nth(4).getAttribute("aria-pressed"), "true");
      assert.deepEqual(await rows("ticker"), ["GOOGL 1 100% +$630"]);
      assert.equal(await text(pnl.locator(tid("wb-pnl-period"))), "Showing Week of Nov 30 Whole range");
      await weeks.nth(0).click();   // an empty week does nothing
      assert.deepEqual(await rows("ticker"), ["GOOGL 1 100% +$630"]);
      await pnl.locator(tid("wb-pnl-period-clear")).click();
      assert.equal(await pnl.locator(tid("wb-pnl-period")).count(), 0);
      assert.equal(await pnl.locator(tid("wb-cal-day")).count(), 0);
      assert.deepEqual(await rows("ticker"), ["AAPL 1 0% −$30", "GOOGL 1 100% +$630", "SPY 1 100% +$80", "TSLA 1 0% −$12"]);
      assert.equal(await text(pnl.locator(tid("wb-score-head"))), "Symbol P&L");
      // the Journal tab: the range's summary, then the trades by day, newest first; the P&L parts are not on it
      await pnl.locator(tid("wb-tab-journal")).click();
      assert.equal(await pnl.locator(tid("wb-pnl-overview")).count(), 0);
      assert.equal(await pnl.locator(tid("wb-pnl-calendar")).count(), 0);
      assert.equal(await text(pnl.locator(tid("wb-journal-trades"))), "TRADES 4");
      assert.equal(await text(pnl.locator(tid("wb-journal-win"))), "WIN RATE 50%");
      assert.equal(await text(pnl.locator(tid("wb-journal-best"))), "BEST GOOGL +$629.70");
      assert.deepEqual((await pnl.locator(`${tid("wb-day")} .wb-day-head`).allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim()),
        ["Tue, Dec 1 · −$12.00", "Mon, Nov 30 · +$629.70", "Fri, Nov 27 · +$50.00"]);
      const googl = await text(pnl.locator(tid("wb-trade")).nth(1));
      for (const bit of ["GOOGL · Call", "287.5 Call · exp Nov 30 · 3 contracts", "Nov 30, 9:43 → 1:51 ET", "Bought 0.35 · sold 2.45 · fees $0.30", "+$629.70", "+600%"]) {
        assert.ok(googl.includes(bit), `${bit} in ${googl}`);
      }
      await pnl.locator(tid("wb-tab-pnl")).click();
      // Margin is the default; a tap on Cash sends {mode: "cash"} and Cash stays pressed after the re-read.
      assert.equal(await section.locator(tid("wb-mode-margin")).getAttribute("aria-pressed"), "true");
      // The chosen account is marked (his "It choose margin ... why I see cash", 2026-12-02).
      const order = () => section.locator(".wb-cards > .wb-card:not(.wb-pos-card)").evaluateAll((els) => els.map((el) => el.dataset.testid));
      assert.deepEqual(await order(), ["wb-account-margin"]);
      assert.equal(await section.locator(tid("wb-target")).count(), 1);
      assert.equal((await text(section.locator(`${tid("wb-account-margin")} ${tid("wb-target")}`))), "Chart trades go here");
      await section.locator(tid("wb-mode-cash")).click();
      await page.waitForFunction((sel) => document.querySelector(sel)?.getAttribute("aria-pressed") === "true",
        `${SECTION} ${tid("wb-mode-cash")}`, { timeout: 15_000 });
      const sent = app.writes.filter((w) => w.path === "/api/momx-scanner/ticker-trader/webull-mode");
      assert.equal(sent.length, 1);
      assert.deepEqual(JSON.parse(sent[0].body), { mode: "cash" });
      await page.waitForTimeout(600);
      assert.equal(await section.locator(tid("wb-mode-cash")).getAttribute("aria-pressed"), "true");
      assert.equal(await section.locator(tid("wb-mode-margin")).getAttribute("aria-pressed"), "false");
      // Cash is chosen and first; Margin still shows, after it, because its NVDA trade is still live (never hidden).
      assert.deepEqual(await order(), ["wb-account-cash", "wb-account-margin"]);
      assert.equal(await section.locator(`${tid("wb-account-cash")} ${tid("wb-target")}`).count(), 1);
      assert.equal(await section.locator(tid("wb-target")).count(), 1);
      assert.equal(await section.locator(tid("wb-order")).count(), 4);
      // ... and the P&L card is Cash's now (nothing closed there yet)
      assert.equal(await text(pnl.locator(tid("wb-pnl-title"))), "CASH");
      assert.equal(await text(pnl.locator(tid("wb-pnl-money"))), "$0.00");
      assert.equal(app.writes.length, 1, "the switch tap is the only write");


      assert.equal(await overflowsSideways(page), false);
      assert.deepEqual(app.pageErrors, []);
    });
  });
}

// 2026-12-02: Ganesh's phone was on Bot -> Paper 5 -> Trades and the Webull section was not there; then his
// "Remove paper trade 3 and 5". The Bot page is the panel row, the title and Webull practice, even when an old
// saved choice says Trades, and the Paper 3 / Paper 5 numbers are not even read.
for (const [label, viewport] of [["desktop", undefined], ["phone", PHONE]]) {
  e2eTest(`${label}: the Bot page is Webull practice only, no Paper 3 / Paper 5, even with Trades remembered`, async () => {
    await withApp({ view: "Bot", ...(viewport ? { viewport } : {}), storage: { ...HOME, "bot.homeSection": "trades", "bot.deskAccount": "paper5" },
      ...fakes() }, async (app) => {
      const { page } = app;
      const root = page.locator("[data-testid='bot-view'] [data-testid='bh-root']");
      const section = page.locator(SECTION);
      await section.locator(tid("wb-account-margin")).waitFor({ timeout: 60_000 });
      assert.ok((await text(section.locator(tid("wb-account-margin")))).includes("$5,062.66"));
      assert.equal(await section.locator(tid("wb-account-cash")).count(), 0, "Margin chosen: no Cash box");
      const words = await text(root);
      for (const gone of ["Paper 3", "Paper 5", "Rules bot", "AI bot", "Learned", "Scorecard"]) {
        assert.ok(!words.includes(gone), `the Bot page still says ${gone}`);
      }
      // The old Paper books' Journal is gone; the only Journal left is the Webull P&L card's tab (2026-12-02).
      const outside = await root.evaluate((el, sel) => { const c = el.cloneNode(true); c.querySelector(sel)?.remove(); return c.textContent; }, "[data-testid='webull-practice']");
      assert.ok(!outside.includes("Journal"), "a Journal outside the Webull section");
      assert.equal(await root.locator(".bh-sections, [aria-label='Which bot']").count(), 0);
      assert.deepEqual(await root.locator("[data-testid='bh-panels'] button").allInnerTexts(), ["Bot", "Paper", "Ticker", "Research", "Ask"]);
      assert.equal(app.reads.filter((r) => r.path === "/api/momx-scanner/bot-desk").length, 0, "Paper 3 / 5 numbers are not read");
      assert.equal(await overflowsSideways(page), false);
      assert.deepEqual(app.writes, []);
      assert.deepEqual(app.pageErrors, []);
    });
  });
}

e2eTest("a failed Webull read says so in plain words and keeps the switch shut", async () => {
  await withApp({ view: "Bot", storage: HOME, fakeReads: {
    [WEBULL_READ]: { status: 503, json: { error: "worker not running" } },
    [DESK_READ]: { json: { asOf: "2026-12-01T23:00:00-05:00", accounts: {} } },
  } }, async (app) => {
    const section = app.page.locator(SECTION);
    await section.locator(tid("wb-read-error")).waitFor({ timeout: 60_000 });
    assert.match(await text(section.locator(tid("wb-read-error"))), /^Can't read Webull right now \(\d{1,2}:\d{2}\)\.$/);
    assert.equal(await section.locator(tid("wb-mode-margin")).isDisabled(), true);
    assert.equal(await section.locator(".bh-state.is-cannot").count(), 0, "no red wall");
    assert.deepEqual(app.writes, []);
    assert.deepEqual(app.pageErrors, []);
  });
});

e2eTest("without Webull keys the cards say the keys are not set", async () => {
  await withApp({ view: "Bot", storage: HOME, fakeReads: {
    [WEBULL_READ]: { json: { ...view("margin"), keysSet: false, error: "Webull keys are not set", legs: [], unsold: [] } },
    [DESK_READ]: { json: { asOf: "2026-12-01T23:00:00-05:00", accounts: {} } },
  } }, async (app) => {
    const section = app.page.locator(SECTION);
    await section.locator(tid("wb-nokeys")).waitFor({ timeout: 60_000 });
    assert.equal(await text(section.locator(tid("wb-nokeys"))), "Webull practice keys are not set.");
    assert.equal(await section.locator(tid("wb-account-margin")).count(), 0);
    assert.deepEqual(app.pageErrors, []);
  });
});

const STOP_WRITE = "POST /api/momx-scanner/ticker-trader/webull-stop";

for (const [label, viewport] of [["desktop", undefined], ["phone", PHONE]]) {
  e2eTest(`${label}: Stop on a live Webull trade sends its entry id; finished trades say why they ended`, async () => {
    let stopped = false;
    const refused = { entryId: "e4", account: "cash", name: "Cash", ticker: "AMD", side: "CALL", strike: 150, status: "cancelled", paid: null,
      filled: 0, held: 0, sold: 0, pl: null, closeReason: "Refused by Webull", buy: { status: "REFUSED", message: "Insufficient buying power" },
      events: [], sim: null };
    const read = () => {
      const v = view("margin");
      v.legs = [...v.legs, refused];
      if (stopped) v.legs[0] = { ...v.legs[0], stopAsked: true, sellAll: true };
      return { json: v };
    };
    await withApp({ view: "Bot", ...(viewport ? { viewport } : {}), storage: HOME,
      fakeReads: { [WEBULL_READ]: read, [DESK_READ]: { json: { asOf: "2026-12-01T23:00:00-05:00", accounts: {} } } },
      fakeWrites: { [STOP_WRITE]: () => { stopped = true; return { json: { ok: true } }; } } }, async (app) => {
      const { page } = app;
      const section = page.locator(SECTION);
      await section.locator(tid("wb-leg")).first().waitFor({ timeout: 60_000 });
      const legs = section.locator(tid("wb-leg"));
      assert.equal(await legs.count(), 3);
      // Only the live NVDA leg offers Stop.
      assert.equal(await section.locator(tid("wb-leg-stop")).count(), 1);
      assert.equal(await legs.nth(0).locator(tid("wb-leg-stop")).count(), 1);
      const refusedRow = await text(legs.nth(2));
      assert.ok(refusedRow.includes("Refused by Webull"), refusedRow);
      assert.ok(refusedRow.includes("Webull said: Insufficient buying power"), refusedRow);

      await legs.nth(0).locator(tid("wb-leg-stop")).click();
      await page.waitForFunction((sel) => !document.querySelector(sel), `${SECTION} ${tid("wb-leg-stop")}`, { timeout: 15_000 });
      const sent = app.writes.filter((w) => w.path === "/api/momx-scanner/ticker-trader/webull-stop");
      assert.equal(sent.length, 1);
      assert.deepEqual(JSON.parse(sent[0].body), { entryId: "e1" });
      assert.ok((await text(legs.nth(0))).includes("Selling all"));
      assert.equal(app.writes.length, 1);
      assert.equal(await overflowsSideways(page), false);
      assert.deepEqual(app.pageErrors, []);
    });
  });
}

e2eTest("a refused Stop says why in plain words and keeps the button", async () => {
  await withApp({ view: "Bot", storage: HOME,
    fakeReads: { [WEBULL_READ]: { json: view("margin") }, [DESK_READ]: { json: { asOf: "2026-12-01T23:00:00-05:00", accounts: {} } } },
    fakeWrites: { [STOP_WRITE]: { json: { ok: false, error: "That trade is already finished." } } } }, async (app) => {
    const section = app.page.locator(SECTION);
    await section.locator(tid("wb-leg-stop")).waitFor({ timeout: 60_000 });
    await section.locator(tid("wb-leg-stop")).click();
    await section.locator(tid("wb-stop-error")).waitFor({ timeout: 15_000 });
    assert.equal(await text(section.locator(tid("wb-stop-error"))), "That trade is already finished.");
    assert.equal(await section.locator(tid("wb-leg-stop")).isDisabled(), false);
    assert.deepEqual(app.pageErrors, []);
  });
});

// 2026-12-03 his "Just show here 1. Targets and stop loss and add in journal also target hitted or stop loss hitted
// 2. Journal, we know how much target hit or stop loss hit, BE or order cancelled. All the details needed".
function viewWithOutcomes() {
  const v = view("margin");
  v.legs[0].levels = { target: 2.36, optionStop: 0.59, stopStock: 100, trailStop: null, targetHit: false, stopHit: null };
  v.legs[0].outcome = null;
  v.legs[1].levels = { target: 4, optionStop: 1, stopStock: 350, trailStop: null, targetHit: false, stopHit: "stock" };
  v.legs[1].outcome = { key: "stop", label: "Stop loss", detail: "Stock stop 350.00 reached" };
  const h = (entryId, ticker, side, strike, endedOn, pl, outcome) => ({ entryId, account: "margin", name: "Margin", ticker, side, strike,
    day: endedOn, endedOn, status: outcome.key === "cancelled" ? "cancelled" : "closed", pl, outcome });
  v.history = [
    h("e3", "TSLA", "PUT", 340.5, "2026-12-01", -12, { key: "stop", label: "Stop loss", detail: "Stock stop 350.00 reached" }),
    h("e4", "UAL", "CALL", 111, "2026-12-01", null, { key: "cancelled", label: "Cancelled", detail: "Not filled by 3:50 PM" }),
    h("e2", "GOOGL", "CALL", 287.5, "2026-11-30", 629.7, { key: "target", label: "Target hit", detail: "+100% target $0.70 hit; the rest sold on the trailing stop" }),
    h("e5", "SPY", "CALL", 700, "2026-11-27", 1, { key: "be", label: "Break-even", detail: "Closed within 1% of the $100.00 paid" }),
    { ...h("e6", "AAPL", "PUT", 250, "2026-11-27", -30, { key: "stop", label: "Stop loss", detail: "x" }), account: "cash" },
  ];
  const trades = v.journal.accounts.margin.trades;
  trades[0].outcome = { key: "stop", label: "Stop loss", detail: "Stock stop 350.00 reached" };
  trades[1].outcome = { key: "target", label: "Target hit", detail: "+100% target $0.70 hit; the rest sold on the trailing stop" };
  trades[2].outcome = null;                                  // his own trade in Webull's app
  return v;
}

for (const [label, viewport] of [["desktop", undefined], ["phone", PHONE]]) {
  e2eTest(`${label}: each Webull trade shows its target and stops; the Journal counts target hit, stop loss, break-even and cancelled`, async () => {
    await withApp({ view: "Bot", storage: HOME, viewport,
      fakeReads: { [WEBULL_READ]: { json: viewWithOutcomes() }, [DESK_READ]: { json: { asOf: "2026-12-01T23:00:00-05:00", accounts: {} } } },
    }, async (app) => {
      const { page } = app;
      const section = page.locator(SECTION);
      await section.locator(tid("wb-leg")).first().waitFor({ timeout: 60_000 });
      const legs = section.locator(tid("wb-leg"));
      assert.equal(await text(legs.nth(0).locator(tid("wb-leg-levels"))), "Target $2.36 (+100%) Option stop $0.59 (−50%) Stock stop 100.00");
      assert.equal(await legs.nth(0).locator(tid("wb-leg-outcome")).count(), 0);
      assert.equal(await text(legs.nth(1).locator(tid("wb-leg-levels"))), "Target $4.00 (+100%) Option stop $1.00 (−50%) Stock stop 350.00 hit");
      assert.equal(await text(legs.nth(1).locator(tid("wb-leg-outcome"))), "Stop loss Stock stop 350.00 reached");
      const pnl = section.locator(tid("wb-pnl"));
      await pnl.locator(tid("wb-tab-journal")).click();
      await pnl.locator(tid("wb-pnl-range-ALL")).click();
      const outcomes = pnl.locator(tid("wb-outcomes"));
      for (const [key, want] of [["target", "TARGET HIT 1"], ["stop", "STOP LOSS 1"], ["be", "BREAK-EVEN 1"], ["cancelled", "CANCELLED 1"]]) {
        assert.equal(await text(outcomes.locator(tid(`wb-outcome-count-${key}`))), want);
      }
      const rows = (await outcomes.locator(tid("wb-outcome-row")).allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
      assert.equal(rows.length, 4);                           // Cash's AAPL is not in Margin's journal
      assert.ok(rows[0].startsWith("TSLA 340.5 Put Stop loss Dec 1 Stock stop 350.00 reached"), rows[0]);
      assert.ok(rows[1].startsWith("UAL 111 Call Cancelled Dec 1 Not filled by 3:50 PM"), rows[1]);
      const trades = pnl.locator(tid("wb-trade"));
      assert.equal(await text(trades.nth(0).locator(tid("wb-trade-outcome"))), "Stop loss");
      assert.equal(await text(trades.nth(1).locator(tid("wb-trade-outcome"))), "Target hit");
      assert.equal(await text(trades.nth(1).locator(tid("wb-trade-exit"))), "+100% target $0.70 hit; the rest sold on the trailing stop");
      assert.equal(await text(trades.nth(2).locator(tid("wb-trade-outcome"))), "Your own Webull trade");
      assert.equal(await trades.nth(3).locator(tid("wb-trade-outcome")).count(), 0);   // not known
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/outcomes-${label}.png`, fullPage: true });
      assert.equal(await overflowsSideways(page), false);
      assert.deepEqual(app.pageErrors, []);
    });
  });
}

// 2026-12-03 his "Use AI summaries in smart way": one AI read a day on the Journal, on a tap; the POST is answered here.
const READ_WRITE = "POST /api/momx-scanner/ticker-trader/webull-journal-review";
const AI_TEXT = "Of 6 finished trades, 2 of 6 (33%) reached the target with net +$240.00 and 4 of 6 (67%) hit the stop with net -$180.00.";

for (const [label, viewport] of [["desktop", undefined], ["phone", PHONE]]) {
  e2eTest(`${label}: the Journal's AI read is asked on a tap, once, and says what it covers`, async () => {
    const v = viewWithOutcomes();
    const more = (id, pl) => ({ ...v.history[0], entryId: id, pl, outcome: { key: "stop", label: "Stop loss", detail: "Option stop" } });
    v.history.push(more("e7", -20), more("e8", -25), more("e9", -30));
    v.journalReview = { day: "2026-12-03", status: null, review: null, minTrades: 5, label: "AI read, can be wrong. Only you see this." };
    await withApp({ view: "Bot", storage: HOME, viewport,
      fakeReads: { [WEBULL_READ]: { json: v }, [DESK_READ]: { json: { asOf: "2026-12-01T23:00:00-05:00", accounts: {} } } },
      fakeWrites: { [READ_WRITE]: { json: { ok: true, status: "done", cached: false, why: null, look: "Look at: CALL, 3 of the 4 stops.",
        review: { text: AI_TEXT, label: "AI read, can be wrong. Only you see this.", asOf: "written 4:30 PM ET from 6 app trades, Margin All",
          trades: 6, account: "margin", range: "ALL" } } } },
    }, async (app) => {
      const { page } = app;
      const section = page.locator(SECTION);
      const pnl = section.locator(tid("wb-pnl"));
      await pnl.waitFor({ timeout: 60_000 });
      await pnl.locator(tid("wb-tab-journal")).click();
      await pnl.locator(tid("wb-pnl-range-ALL")).click();
      const card = pnl.locator(tid("wb-ai-read"));
      assert.equal(await text(card.locator(tid("wb-ai-note"))), "Covers app trades only, this account and range.");
      assert.equal(app.writes.length, 0, "no AI call until he taps");
      await card.locator(tid("wb-ai-ask")).click();
      await card.locator(tid("wb-ai-text")).waitFor({ timeout: 15_000 });
      assert.equal(await text(card.locator(tid("wb-ai-text"))), AI_TEXT);
      assert.equal(await text(card.locator("h5")), "AI READ · Margin · All");
      assert.equal(await text(card.locator(tid("wb-ai-look"))), "Look at: CALL, 3 of the 4 stops. (from the numbers)");
      assert.equal(await card.locator(tid("wb-ai-ask")).count(), 0, "one a day: no second button");
      const sent = app.writes.filter((w) => w.path === "/api/momx-scanner/ticker-trader/webull-journal-review");
      assert.equal(sent.length, 1);
      assert.deepEqual(JSON.parse(sent[0].body), { account: "margin", range: "ALL" });
      await pnl.locator(tid("wb-pnl-range-1D")).click();   // another range: today's read is named, no second tap
      const other = pnl.locator(tid("wb-ai-read"));
      assert.equal(await text(other.locator(tid("wb-ai-note"))), "Today's AI read was for Margin · All.");
      assert.equal(await other.locator(tid("wb-ai-ask")).count(), 0);
      assert.equal(app.writes.filter((w) => w.path === "/api/momx-scanner/ticker-trader/webull-journal-review").length, 1);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/ai-read-${label}.png`, fullPage: true });
      assert.equal(await overflowsSideways(page), false);
      assert.deepEqual(app.pageErrors, []);
    });
  });
}
