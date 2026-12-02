// Webull P&L journal (2026-12-02, his "I want journal like Webull"): range, overview, trend, calendar,
// symbol scorecard and trades by day from the engine's `journal` (Webull's own filled orders).
import assert from "node:assert/strict";
import test from "node:test";
import {
  PNL_RANGES, PNL_TABS, pnlAccountChoices, pnlJournalSummary, pnlAccountKey, pnlCalendar, pnlDefaultMonth, pnlOverview, pnlScorecard, pnlTradeDays, rangeStart, shiftMonth,
} from "./webullPnl.js";

const day = (d, pl, byTicker, byClass = { options: pl }, fees = 0.3) => ({ day: d, pl, fees, byTicker, byClass });
const ACCT = {
  days: [
    day("2026-10-30", -100, { AAPL: -100 }),
    day("2026-11-25", -249.14, { NVDA: -249.14 }, { options: -249.14 }, 0.14),
    day("2026-11-27", 50, { SPY: 80, AAPL: -30 }, { options: 50 }),
    day("2026-11-30", 629.7, { GOOGL: 629.7 }),
    day("2026-12-01", 10, { TSLA: 10 }, { stocks: 10 }, 0),
  ],
  trades: [
    { contract: "TSLA", ticker: "TSLA", kind: "STOCK", strike: null, expiry: null, qty: 10, paid: 400, sold: 401, pl: 10, pct: 0.3,
      fees: 0, openedAt: "2026-12-01T10:00:00-05:00", closedAt: "2026-12-01T10:30:00-05:00", day: "2026-12-01", how: "Sold" },
    { contract: "GOOGL261130C00287500", ticker: "GOOGL", kind: "CALL", strike: 287.5, expiry: "2026-11-30", qty: 3, paid: 0.35, sold: 2.45,
      pl: 629.7, pct: 599.7, fees: 0.3, openedAt: "2026-11-30T09:43:55-05:00", closedAt: "2026-11-30T13:51:17-05:00", day: "2026-11-30", how: "Sold" },
    { contract: "SPY261127C00700000", ticker: "SPY", kind: "CALL", strike: 700, expiry: "2026-11-27", qty: 1, paid: 1, sold: 1.8, pl: 80, pct: 80,
      fees: 0, openedAt: "2026-11-27T09:31:00-05:00", closedAt: "2026-11-27T10:00:00-05:00", day: "2026-11-27", how: "Sold" },
    { contract: "AAPL261127P00250000", ticker: "AAPL", kind: "PUT", strike: 250, expiry: "2026-11-27", qty: 1, paid: 0.5, sold: 0.2, pl: -30, pct: -60,
      fees: 0, openedAt: "2026-11-27T09:40:00-05:00", closedAt: "2026-11-27T11:00:00-05:00", day: "2026-11-27", how: "Sold" },
    { contract: "NVDA261125P00136000", ticker: "NVDA", kind: "PUT", strike: 136, expiry: "2026-11-25", qty: 3, paid: 0.83, sold: 0, pl: -249.14, pct: -100.1,
      fees: 0.14, openedAt: "2026-11-25T09:31:59-05:00", closedAt: null, day: "2026-11-25", how: "Expired" },
  ],
  open: [], readThrough: "2026-12-02", since: "2026-10-30",
};
const TODAY = "2026-12-02";   // a Wednesday

test("ranges are Webull's: 1D 5D 1M 3M YTD All", () => {
  assert.deepEqual(PNL_RANGES.map(([k]) => k), ["1D", "5D", "1M", "3M", "YTD", "ALL"]);
  assert.equal(rangeStart("1D", TODAY), "2026-12-02");
  assert.equal(rangeStart("5D", TODAY), "2026-11-26");      // Wed back to the Thursday before: 5 weekdays
  assert.equal(rangeStart("5D", "2026-12-05"), "2026-11-30"); // a Saturday: Mon-Fri of that week
  assert.equal(rangeStart("1M", TODAY), "2026-11-02");
  assert.equal(rangeStart("3M", "2026-05-31"), "2026-02-28");  // no Feb 31: the month's last day
  assert.equal(rangeStart("YTD", TODAY), "2026-01-01");
  assert.equal(rangeStart("ALL", TODAY), "");
});

test("overview: P&L, P&L %, fees and P&L by asset class over the range", () => {
  const o = pnlOverview(ACCT, "5D", TODAY, 5000);
  assert.equal(o.pl, 689.7);
  assert.equal(o.money, "+$689.70");
  assert.equal(o.tone, "is-up");
  assert.equal(o.pct, "+16.00%");                  // 689.70 on the 4,310.30 the account had before the range
  assert.equal(o.fees, "$0.60");
  assert.deepEqual(o.byClass, [{ key: "options", label: "Options", money: "+$679.70", tone: "is-up" },
    { key: "stocks", label: "Stocks", money: "+$10.00", tone: "is-up" }]);
  assert.equal(o.title, "Last 5D trend");
  assert.equal(pnlOverview(ACCT, "1D", TODAY, 5000).money, "$0.00");
  assert.equal(pnlOverview(ACCT, "ALL", TODAY, 5000).money, "+$340.56");
  assert.equal(pnlOverview(ACCT, "5D", TODAY, null).pct, "");      // no account value: no percent, never a guess
});

test("trend: every weekday of the range with its P&L and the running total", () => {
  const t = pnlOverview(ACCT, "5D", TODAY, 5000).trend;
  assert.deepEqual(t.map((p) => [p.day, p.pl, p.cum]), [
    ["2026-11-26", 0, 0], ["2026-11-27", 50, 50], ["2026-11-30", 629.7, 679.7], ["2026-12-01", 10, 689.7], ["2026-12-02", 0, 689.7]]);
  const all = pnlOverview(ACCT, "ALL", TODAY, 5000).trend;
  assert.equal(all[0].day, "2026-10-30");          // All starts at the first trading day, not in the year 0
  assert.equal(all.at(-1).cum, 340.56);
});

test("calendar: a Sunday-first month grid with each day's P&L and the month's total", () => {
  const c = pnlCalendar(ACCT, "2026-11", TODAY);
  assert.equal(c.label, "November 2026");
  assert.equal(c.total, "+$430.56");
  assert.equal(c.weeks.length, 5);                  // Nov 1 2026 is a Sunday; Nov 29-30 make the 5th row
  assert.deepEqual(c.weeks[0][0], { key: "2026-11-01", date: 1, pl: null, money: "", tone: "", isToday: false });
  const nov30 = c.weeks[4][1];
  assert.deepEqual([nov30.key, nov30.money, nov30.tone], ["2026-11-30", "+$629.70", "is-up"]);
  assert.equal(c.weeks[4][2].key, "");             // Dec 1 is not in November's grid
  assert.equal(c.won, 2);
  assert.equal(c.lost, 1);
  const dec = pnlCalendar(ACCT, "2026-12", TODAY);
  assert.equal(dec.weeks[0][3].isToday, true);     // Wed Dec 2
});

test("calendar rows: Mon-Fri with the week's total in a last column (2026-12-02, \"I want weekly column also\")", () => {
  const c = pnlCalendar(ACCT, "2026-11", TODAY);
  assert.deepEqual(c.columns, ["Mo", "Tu", "We", "Th", "Fr", "Week"]);
  assert.equal(c.rows.length, 5);
  assert.deepEqual(c.rows.map((r) => r.days.map((d) => d.date)), [
    [2, 3, 4, 5, 6], [9, 10, 11, 12, 13], [16, 17, 18, 19, 20], [23, 24, 25, 26, 27], [30, null, null, null, null]]);
  assert.deepEqual(c.rows.map((r) => r.week.money), ["", "", "", "−$199.14", "+$629.70"]);
  assert.deepEqual(c.rows.map((r) => r.week.tone), ["", "", "", "is-down", "is-up"]);
  // a weekend day's P&L (never on options, but possible) still counts in its week and the month
  const weekend = pnlCalendar({ days: [{ day: "2026-11-07", pl: 5 }, { day: "2026-11-06", pl: -2 }] }, "2026-11", TODAY);
  assert.equal(weekend.rows[0].week.money, "+$3.00");
  // a month that starts on a Saturday: its lone weekend row is dropped, nothing else is lost
  const aug = pnlCalendar({ days: [] }, "2026-08", TODAY);
  assert.deepEqual(aug.rows[0].days.map((d) => d.date), [3, 4, 5, 6, 7]);
});

test("calendar month: opens on the latest month with P&L; arrows step a month", () => {
  assert.equal(pnlDefaultMonth(ACCT, TODAY), "2026-12");
  assert.equal(pnlDefaultMonth({ days: [day("2026-11-30", 1, { A: 1 })] }, TODAY), "2026-11");
  assert.equal(pnlDefaultMonth({ days: [] }, TODAY), "2026-12");
  assert.equal(shiftMonth("2026-01", -1), "2025-12");
  assert.equal(shiftMonth("2026-12", 1), "2027-01");
});

test("symbol scorecard: symbols traded, win rate, winners / losers / break-even, P&L per symbol", () => {
  const s = pnlScorecard(ACCT, "5D", TODAY);
  assert.equal(s.symbols, 4);
  assert.equal(s.winRate, "75%");
  assert.deepEqual([s.winners, s.losers, s.even], [3, 1, 0]);
  assert.deepEqual(s.rows.map((r) => [r.ticker, r.money, r.trades]), [["GOOGL", "+$629.70", 1], ["SPY", "+$80.00", 1],
    ["TSLA", "+$10.00", 1], ["AAPL", "−$30.00", 1]]);
  assert.equal(s.rows[0].bar, 1);
  assert.equal(s.rows[3].bar, 30 / 629.7);
  assert.equal(pnlScorecard(ACCT, "1D", TODAY).symbols, 0);
  assert.equal(pnlScorecard(ACCT, "1D", TODAY).winRate, "–");
});

test("trades by day: newest first, Webull's contract, times, money and how it ended", () => {
  const days = pnlTradeDays(ACCT, "5D", TODAY);
  assert.deepEqual(days.map((d) => [d.label, d.total]), [["Tue, Dec 1", "+$10.00"], ["Mon, Nov 30", "+$629.70"], ["Fri, Nov 27", "+$50.00"]]);
  const googl = days[1].rows[0];
  assert.equal(googl.title, "GOOGL · Call");
  assert.equal(googl.contract, "287.5 Call · exp Nov 30 · 3 contracts");
  assert.equal(googl.when, "Nov 30, 9:43 → 1:51 ET");
  assert.equal(googl.money, "+$629.70");
  assert.equal(googl.pct, "+600%");
  assert.equal(googl.reason, "Bought 0.35 · sold 2.45 · fees $0.30");
  const stock = days[0].rows[0];
  assert.equal(stock.title, "TSLA · Shares");
  assert.equal(stock.contract, "10 shares");
  const expired = pnlTradeDays(ACCT, "ALL", TODAY).find((d) => d.day === "2026-11-25").rows[0];
  assert.equal(expired.when, "Nov 25, 9:31 ET · expired");
  assert.equal(expired.reason, "Bought 0.83 · expired worthless · fees $0.14");
  assert.equal(expired.tone, "is-down");
});

test("Cash or Margin chosen: the P&L is that account only; Both and Off can pick either", () => {
  assert.deepEqual(pnlAccountChoices("cash"), ["cash"]);
  assert.deepEqual(pnlAccountChoices("margin"), ["margin"]);
  assert.deepEqual(pnlAccountChoices("both"), ["cash", "margin"]);
  assert.deepEqual(pnlAccountChoices("off"), ["cash", "margin"]);
});

test("the journal opens on the account chart trades go to", () => {
  assert.equal(pnlAccountKey("cash"), "cash");
  assert.equal(pnlAccountKey("margin"), "margin");
  assert.equal(pnlAccountKey("both"), "margin");
  assert.equal(pnlAccountKey("off"), "margin");
});

test("missing or empty journal reads as nothing, never a crash", () => {
  for (const acct of [undefined, null, {}, { days: null, trades: null }]) {
    assert.equal(pnlOverview(acct, "5D", TODAY, 5000).money, "$0.00");
    assert.equal(pnlScorecard(acct, "5D", TODAY).symbols, 0);
    assert.deepEqual(pnlTradeDays(acct, "5D", TODAY), []);
    assert.equal(pnlCalendar(acct, "2026-12", TODAY).total, "$0.00");
  }
});

test("P&L and Journal are separate tabs, like Webull's app (2026-12-02)", () => {
  assert.deepEqual(PNL_TABS, [["pnl", "P&L"], ["journal", "Journal"]]);
});

test("journal summary: trades, won, lost, win rate by trade, best and worst trade in the range", () => {
  const j = pnlJournalSummary(ACCT, "5D", TODAY);
  assert.deepEqual([j.trades, j.won, j.lost, j.winRate], [4, 3, 1, "75%"]);
  assert.equal(j.best, "GOOGL +$629.70");
  assert.equal(j.worst, "AAPL −$30.00");
  const all = pnlJournalSummary(ACCT, "ALL", TODAY);
  assert.deepEqual([all.trades, all.won, all.lost], [5, 3, 2]);
  assert.equal(all.worst, "NVDA −$249.14");
  const none = pnlJournalSummary(undefined, "5D", TODAY);
  assert.deepEqual([none.trades, none.winRate, none.best, none.worst], [0, "–", "–", "–"]);
});
