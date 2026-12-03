// Webull P&L journal (2026-12-02, his "I want journal like Webull"): range, overview, trend, calendar,
// symbol scorecard and trades by day from the engine's `journal` (Webull's own filled orders).
import assert from "node:assert/strict";
import test from "node:test";
import {
  PNL_RANGES, PNL_TABS, pnlAccountChoices, pnlJournalSummary, pnlAccountKey, pnlCalendar, pnlDefaultMonth, pnlOverview, pnlScorecard, pnlBreakdowns, pnlDayTrades, pnlWeekTrades, pnlPickPeriod, holdMinutes, pnlTradeDays, rangeStart, shiftMonth,
  pnlOutcomes, journalReadState,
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

test("calendar: the Ticker trader's month, Mon-Fri rows plus the week (2026-12-02, \"Like this\")", () => {
  const c = pnlCalendar(ACCT, "2026-11", TODAY);
  assert.equal(c.label, "November 2026");
  assert.equal(c.key, "2026-11");
  assert.deepEqual([c.prev, c.next], ["2026-10", "2026-12"]);
  // whole dollars, as on the Ticker trader calendar: -249.14 + 50 + 629.70
  assert.deepEqual([c.pnl, c.tone, c.days, c.trades], ["+$431", "is-up", 3, 4]);
  // Nov 1 2026 is a Sunday: the Oct 26-30 row has no November weekday and is left out
  assert.deepEqual(c.weeks.map((w) => w.cells.map((x) => x.num)), [
    [2, 3, 4, 5, 6], [9, 10, 11, 12, 13], [16, 17, 18, 19, 20], [23, 24, 25, 26, 27], [30, 1, 2, 3, 4]]);
  assert.deepEqual(c.weeks[4].cells.map((x) => x.inMonth), [true, false, false, false, false]);
  const nov25 = c.weeks[3].cells[2];
  assert.deepEqual([nov25.key, nov25.pnl, nov25.tone, nov25.trades], ["2026-11-25", "−$249", "is-down", 1]);
  const nov27 = c.weeks[3].cells[4];
  assert.deepEqual([nov27.pnl, nov27.trades, nov27.title], ["+$50", 2, "2026-11-27: +$50.00 on 2 trades"]);
  // the week column: its total and how many days had P&L; a week with none shows a dash
  assert.deepEqual(c.weeks.map((w) => [w.pnl, w.tone, w.days]),
    [["–", "", 0], ["–", "", 0], ["–", "", 0], ["−$199", "is-down", 2], ["+$630", "is-up", 1]]);
  // 2026-12-03 Ganesh: "It shows 8 week of trades why it shows 2?" - the week box counts trades, like the day boxes
  assert.deepEqual(c.weeks.map((w) => w.trades), [0, 0, 0, 3, 1]);
  assert.equal(c.trades, 4);
  // a day out of the month is blank even when it has P&L (Dec 1 belongs to December)
  assert.deepEqual([c.weeks[4].cells[1].pnl, c.weeks[4].cells[1].trades], ["", 0]);
  const dec = pnlCalendar(ACCT, "2026-12", TODAY);
  assert.equal(dec.weeks[0].cells[2].isToday, true);     // Wed Dec 2
  assert.equal(dec.weeks[0].cells[0].isToday, false);
  assert.deepEqual([dec.pnl, dec.days], ["+$10", 1]);
});

test("calendar: weekend P&L still counts in its week and the month; an empty month says $0", () => {
  const weekend = pnlCalendar({ days: [{ day: "2026-11-07", pl: 5 }, { day: "2026-11-06", pl: -2 }] }, "2026-11", TODAY);
  assert.deepEqual([weekend.weeks[0].pnl, weekend.weeks[0].days], ["+$3", 2]);
  assert.equal(weekend.pnl, "+$3");
  const empty = pnlCalendar({ days: [] }, "2026-08", TODAY);   // starts on a Saturday
  assert.deepEqual(empty.weeks[0].cells.map((x) => x.num), [3, 4, 5, 6, 7]);
  assert.deepEqual([empty.pnl, empty.tone, empty.days], ["$0", "", 0]);
});

test("breakdowns: the Ticker trader's four tables over the range (2026-12-02)", () => {
  const tables = pnlBreakdowns(ACCT, "ALL", TODAY);
  assert.deepEqual(tables.map((x) => x.title), ["Call vs Put", "Time of day bought (ET)", "Hold time", "By ticker"]);
  const rows = (key) => tables.find((x) => x.key === key).rows.map((r) => [r.label, r.trades, r.win, r.net, r.tone]);
  // whole dollars, as on the Ticker trader page
  assert.deepEqual(rows("side"), [["Calls", 2, "100%", "+$710", "is-up"], ["Puts", 2, "0%", "−$279", "is-down"], ["Shares", 1, "100%", "+$10", "is-up"]]);
  // bought 9:31, 9:31:59, 9:40, 9:43 (open) and 10:00 (TSLA shares: morning)
  assert.deepEqual(rows("time"), [["9:30-10:00", 4, "50%", "+$431", "is-up"], ["10:00-11:00", 1, "100%", "+$10", "is-up"],
    ["11:00-13:00", 0, "–", "–", ""], ["13:00-15:00", 0, "–", "–", ""], ["15:00-16:00", 0, "–", "–", ""]]);
  // SPY 29 min, TSLA 30 min, AAPL 80 min, GOOGL 4 h 7 min, NVDA expired: held to 4 PM on Nov 25 (6 h 28 min)
  assert.deepEqual(rows("hold"), [["Under 5 min", 0, "–", "–", ""], ["5-15 min", 0, "–", "–", ""], ["15-60 min", 2, "100%", "+$90", "is-up"],
    ["1-3 hours", 1, "0%", "−$30", "is-down"], ["Over 3 hours", 2, "50%", "+$381", "is-up"]]);
  assert.deepEqual(rows("ticker").map((r) => r[0]), ["AAPL", "GOOGL", "NVDA", "SPY", "TSLA"]);
  assert.deepEqual(rows("ticker")[1], ["GOOGL", 1, "100%", "+$630", "is-up"]);
  // no shares in the range: no Shares row; an empty range: dashes, and no tickers
  assert.deepEqual(pnlBreakdowns(ACCT, "1M", "2026-11-30")[0].rows.map((r) => r.label), ["Calls", "Puts"]);
  const empty = pnlBreakdowns({ trades: [] }, "ALL", TODAY);
  assert.deepEqual(empty[0].rows.map((r) => [r.label, r.trades, r.win, r.net]), [["Calls", 0, "–", "–"], ["Puts", 0, "–", "–"]]);
  assert.deepEqual(empty[3].rows, []);
});

test("hold time: sold trades by their two stamps; an expired option held to 4 PM ET on expiry day; no stamp, no bucket", () => {
  assert.equal(holdMinutes({ openedAt: "2026-11-30T09:43:55-05:00", closedAt: "2026-11-30T13:51:17-05:00" }), 247.36666666666667);
  assert.equal(holdMinutes({ openedAt: "2026-11-25T15:30:00-05:00", closedAt: null, how: "Expired", day: "2026-11-25" }), 30);
  assert.equal(holdMinutes({ openedAt: "2026-07-01T15:30:00-04:00", closedAt: null, how: "Expired", day: "2026-07-01" }), 30);
  assert.equal(holdMinutes({ openedAt: "", closedAt: "2026-11-30T13:51:17-05:00" }), null);
  assert.equal(holdMinutes({ openedAt: "2026-11-30T09:43:55-05:00", closedAt: null, how: "Sold" }), null);
  // the Ticker trader rounds to 0.1 minute before bucketing: 4 min 57 s counts as 5-15 min
  const edge = { trades: [{ ticker: "X", kind: "CALL", pl: 1, day: "2026-11-30", openedAt: "2026-11-30T09:43:00-05:00", closedAt: "2026-11-30T09:47:57-05:00" }] };
  assert.deepEqual(pnlBreakdowns(edge, "ALL", TODAY)[2].rows.map((r) => r.trades), [0, 1, 0, 0, 0]);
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
    assert.equal(pnlCalendar(acct, "2026-12", TODAY).pnl, "$0");
    assert.deepEqual(pnlBreakdowns(acct, "5D", TODAY).map((x) => x.rows.length), [2, 5, 5, 0]);
  }
});

test("a tapped calendar day lists that day's trades with the day's total (2026-12-02)", () => {
  const d = pnlDayTrades(ACCT, "2026-11-27");
  assert.deepEqual([d.label, d.total, d.tone, d.count], ["Fri, Nov 27", "+$50.00", "is-up", 2]);
  assert.deepEqual(d.rows.map((r) => [r.title, r.money]), [["SPY · Call", "+$80.00"], ["AAPL · Put", "−$30.00"]]);
  assert.equal(pnlDayTrades(ACCT, "2026-11-25").rows[0].reason, "Bought 0.83 · expired worthless · fees $0.14");
  assert.equal(pnlDayTrades(ACCT, "2026-11-26"), null);      // nothing closed
  assert.equal(pnlDayTrades(ACCT, ""), null);
  assert.equal(pnlDayTrades(undefined, "2026-11-27"), null);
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

// 2026-12-03 (his "why I see Google also when I choose it from calendar like Dec 2nd it will show or week show fix
// it"): a day or a week picked on the calendar is what Call vs Put, Time of day, Hold time, By ticker and Symbol P&L
// show; with nothing picked they follow the range as before.
test("a picked day or week is the period the tables and the scorecard show", () => {
  const day = pnlPickPeriod({ kind: "day", key: "2026-11-25" }, "2026-11");
  assert.deepEqual(day, { from: "2026-11-25", to: "2026-11-25", label: "Wed, Nov 25" });
  const tables = pnlBreakdowns(ACCT, "ALL", TODAY, day);
  assert.deepEqual(tables[0].rows.map((r) => [r.label, r.trades]), [["Calls", 0], ["Puts", 1]]);
  assert.deepEqual(tables[3].rows.map((r) => r.label), ["NVDA"], "no GOOGL on Nov 25");
  const score = pnlScorecard(ACCT, "ALL", TODAY, day);
  assert.deepEqual([score.symbols, score.winners, score.losers, score.rows.map((r) => r.ticker)], [1, 0, 1, ["NVDA"]]);

  // The week of Mon Nov 23 in November's calendar: Nov 25 and Nov 27, not GOOGL's Nov 30 (the next week).
  const week = pnlPickPeriod({ kind: "week", key: "2026-11-23" }, "2026-11");
  assert.deepEqual(week, { from: "2026-11-23", to: "2026-11-29", label: "Week of Nov 23" });
  assert.deepEqual(pnlBreakdowns(ACCT, "ALL", TODAY, week)[3].rows.map((r) => r.label), ["AAPL", "NVDA", "SPY"]);
  assert.deepEqual(pnlScorecard(ACCT, "ALL", TODAY, week).rows.map((r) => r.ticker), ["SPY", "AAPL", "NVDA"]);

  // A week that runs into the next month counts only the month shown, as its box on the calendar does.
  assert.deepEqual(pnlPickPeriod({ kind: "week", key: "2026-11-30" }, "2026-12"), { from: "2026-12-01", to: "2026-12-06", label: "Week of Dec 1" });
  assert.deepEqual(pnlPickPeriod({ kind: "week", key: "2026-11-30" }, "2026-11"), { from: "2026-11-30", to: "2026-11-30", label: "Week of Nov 30" });
  assert.deepEqual(pnlScorecard(ACCT, "ALL", TODAY, pnlPickPeriod({ kind: "week", key: "2026-11-30" }, "2026-12")).rows.map((r) => r.ticker), ["TSLA"]);

  // The picked period wins over the range (1D would show nothing here).
  assert.equal(pnlScorecard(ACCT, "1D", TODAY, day).symbols, 1);
  assert.equal(pnlPickPeriod(null, "2026-11"), null);
  assert.equal(pnlScorecard(ACCT, "1D", TODAY, null).symbols, 0, "nothing picked: the range as before");
});

test("a picked week lists its trades with the week's total", () => {
  const w = pnlWeekTrades(ACCT, "2026-11-23", "2026-11");
  assert.deepEqual([w.label, w.total, w.tone, w.count], ["Week of Nov 23", "−$199.14", "is-down", 3]);
  assert.deepEqual(w.rows.map((r) => r.title), ["SPY · Call", "AAPL · Put", "NVDA · Put"], "newest day first");
  assert.equal(pnlWeekTrades(ACCT, "2026-11-16", "2026-11"), null, "no trades that week");
});

// 2026-12-03 his "Journal, we know how much target hit or stop loss hit, BE or order cancelled. All the details needed".
const OUT = (key, label, detail) => ({ key, label, detail });
const HISTORY = [
  { entryId: "e5", account: "margin", ticker: "CSCO", side: "PUT", strike: 104, day: "2026-12-03", endedOn: "2026-12-03", status: "closed", pl: -63,
    outcome: OUT("stop", "Stop loss", "Option stop: the bid fell 50% from the $0.28 paid") },
  { entryId: "e4", account: "margin", ticker: "UAL", side: "CALL", strike: 111, day: "2026-12-03", endedOn: "2026-12-03", status: "cancelled", pl: null,
    outcome: OUT("cancelled", "Cancelled", "Not filled by 3:50 PM") },
  { entryId: "e3", account: "margin", ticker: "AMD", side: "CALL", strike: 492.5, day: "2026-12-02", endedOn: "2026-12-02", status: "closed", pl: 140,
    outcome: OUT("target", "Target hit", "+100% target $5.90 hit: sold 2; the other 1 trailed") },
  { entryId: "e2", account: "margin", ticker: "MSTR", side: "CALL", strike: 91, day: "2026-12-02", endedOn: "2026-12-02", status: "closed", pl: 1,
    outcome: OUT("be", "Break-even", "Closed within 1% of what was paid") },
  { entryId: "e1", account: "cash", ticker: "NVDA", side: "CALL", strike: 155, day: "2026-12-02", endedOn: "2026-12-02", status: "closed", pl: -99,
    outcome: OUT("stop", "Stop loss", "Stock stop 149.78 hit") },
];

test("how the app's Webull trades ended: target, stop loss, break-even, cancelled, counted for the account and range", () => {
  const out = pnlOutcomes(HISTORY, "margin", "5D", "2026-12-03");
  assert.deepEqual(out.counts.map((c) => [c.label, c.count]), [["Target hit", 1], ["Stop loss", 1], ["Break-even", 1], ["Cancelled", 1]]);
  assert.equal(out.total, 4);
  assert.deepEqual(out.rows.map((r) => [r.title, r.outcome, r.money]), [
    ["CSCO 104 Put", "Stop loss", "−$63.00"], ["UAL 111 Call", "Cancelled", ""], ["AMD 492.5 Call", "Target hit", "+$140.00"],
    ["MSTR 91 Call", "Break-even", "+$1.00"]]);
  assert.equal(out.rows[0].detail, "Option stop: the bid fell 50% from the $0.28 paid");
  assert.equal(out.rows[0].when, "Dec 3");
  // A picked calendar day narrows it; another account has its own; nothing in range still shows the four zeros.
  const day = pnlOutcomes(HISTORY, "margin", "5D", "2026-12-03", { from: "2026-12-02", to: "2026-12-02", label: "Tue, Dec 2" });
  assert.deepEqual(day.rows.map((r) => r.title), ["AMD 492.5 Call", "MSTR 91 Call"]);
  assert.deepEqual(pnlOutcomes(HISTORY, "cash", "5D", "2026-12-03").counts.map((c) => c.count), [0, 1, 0, 0]);
  const none = pnlOutcomes([], "margin", "5D", "2026-12-03");
  assert.deepEqual(none.counts.map((c) => c.count), [0, 0, 0, 0]) ;
  assert.equal(none.total, 0);
  // Other endings show only when they happened.
  const you = pnlOutcomes([{ ...HISTORY[0], outcome: OUT("you", "Stopped by you", "Stop pressed in the app") }], "margin", "1D", "2026-12-03");
  assert.deepEqual(you.counts.map((c) => c.label), ["Target hit", "Stop loss", "Break-even", "Cancelled", "Stopped by you"]);
});

test("a journal trade the app made says how it ended; his own Webull trade says so", () => {
  const acct = { days: [{ day: "2026-12-03", pl: -63 }], trades: [
    { contract: "CSCO261204P00104000", ticker: "CSCO", kind: "PUT", strike: 104, expiry: "2026-12-04", qty: 3, paid: 0.28, sold: 0.07, pl: -63, pct: -75,
      fees: 0, openedAt: "2026-12-03T09:54:07-05:00", closedAt: "2026-12-03T09:54:28-05:00", day: "2026-12-03", how: "Sold",
      outcome: OUT("stop", "Stop loss", "Option stop: the bid fell 50% from the $0.28 paid") },
    { contract: "GOOGL261130C00287500", ticker: "GOOGL", kind: "CALL", strike: 287.5, expiry: "2026-11-30", qty: 3, paid: 0.35, sold: 2.45, pl: 629.7, pct: 599.7,
      fees: 0.3, openedAt: "2026-12-03T09:43:55-05:00", closedAt: "2026-12-03T13:51:17-05:00", day: "2026-12-03", how: "Sold", outcome: null },
  ] };
  const [day] = pnlTradeDays(acct, "5D", "2026-12-03");
  assert.equal(day.rows[0].outcome, "Stop loss");
  assert.equal(day.rows[0].outcomeKey, "stop");
  assert.equal(day.rows[0].exit, "Option stop: the bid fell 50% from the $0.28 paid");
  assert.equal(day.rows[1].outcome, "Your own Webull trade");
  assert.equal(day.rows[1].outcomeKey, "manual");
});

// 2026-12-03 his "Use AI summaries in smart way": one AI read a day, on a tap, with what it covers said plainly.
test("the Journal's AI read: a tap when none is made today, then the read, and why when it cannot", () => {
  const none = { day: "2026-12-03", status: null, review: null, minTrades: 5, label: "AI read, can be wrong. Only you see this." };
  assert.deepEqual(journalReadState({ saved: none, key: "margin", range: "5D", count: 6 }), {
    show: true, button: "Get today's AI read (1 a day)", busy: false, heading: "AI READ", text: "", asOf: "", label: "",
    note: "Covers app trades only, this account and range.", look: "" });
  assert.equal(journalReadState({ saved: none, key: "margin", range: "5D", count: 0 }).show, false);
  const few = journalReadState({ saved: none, key: "margin", range: "5D", count: 3 });
  assert.equal(few.button, "");
  assert.equal(few.note, "The AI read needs 5 finished app trades in this range; this range has 3.");
  const busy = journalReadState({ saved: none, key: "margin", range: "5D", count: 6, busy: true });
  assert.deepEqual([busy.button, busy.busy], ["Writing today's AI read…", true]);
  const review = { text: "Of 6 finished trades, 2 reached the target.", label: "AI read, can be wrong. Only you see this.",
    asOf: "written 4:30 PM ET from 6 app trades, Margin 5D", trades: 6, account: "margin", range: "5D" };
  const done = journalReadState({ saved: { ...none, status: "done", review, account: "margin", range: "5D", trades: 6 },
    key: "margin", range: "5D", count: 8, answer: { look: "Look at: CALL, 3 of the 4 stops." } });
  assert.deepEqual(done, { show: true, button: "", busy: false, heading: "AI READ · Margin · 5D", text: review.text,
    asOf: review.asOf, label: review.label, note: "2 more trades finished since. Next AI read tomorrow.",
    look: "Look at: CALL, 3 of the 4 stops." });
  const other = journalReadState({ saved: { ...none, status: "done", review }, key: "cash", range: "ALL", count: 6 });
  assert.equal(other.note, "Today's AI read was for Margin · 5D.");
  const tried = journalReadState({ saved: { ...none, status: "tried" }, key: "margin", range: "5D", count: 6 });
  assert.deepEqual([tried.button, tried.note], ["", "The AI could not write a safe read today. Next try tomorrow."]);
  const skipped = journalReadState({ saved: none, key: "margin", range: "5D", count: 6,
    answer: { status: "skipped", why: "Today's AI allowance is used up.", look: null } });
  assert.deepEqual([skipped.button, skipped.note], ["Get today's AI read (1 a day)", "Today's AI allowance is used up."]);
  const failed = journalReadState({ saved: none, key: "margin", range: "5D", count: 6, answer: { error: "Could not reach the app." } });
  assert.equal(failed.note, "Could not reach the app.");
});

test("the AI read card after the review: writing, a later save outranks an old answer, server counts, owner only", () => {
  const base = { day: "2026-12-03", status: null, review: null, minTrades: 5, label: "AI read, can be wrong. Only you see this.",
    ranges: { margin: { "5D": { count: 6, look: "Look at: CALL, 3 of the 4 stops." }, "1D": { count: 2, look: null } } } };
  // another tab is writing it: no button, no "could not" message
  const writing = journalReadState({ saved: { ...base, status: "writing" }, key: "margin", range: "5D", count: 6 });
  assert.deepEqual([writing.button, writing.note, writing.busy], ["", "Writing today's AI read…", true]);
  // an answer of "tried" from while it was writing gives way to the "done" saved since
  const review = { text: "Of 6 finished trades, 2 reached the target.", label: base.label, asOf: "written 4:30 PM ET", trades: 6, account: "margin", range: "5D" };
  const done = journalReadState({ saved: { ...base, status: "done", review }, answer: { status: "tried", day: "2026-12-03" }, key: "margin", range: "5D", count: 6 });
  assert.equal(done.text, review.text);
  // the server's count and look line win over the page's capped history
  const fromServer = journalReadState({ saved: base, key: "margin", range: "1D", count: 40 });
  assert.equal(fromServer.note, "The AI read needs 5 finished app trades in this range; this range has 2.");
  assert.equal(journalReadState({ saved: base, key: "margin", range: "5D", count: 0 }).look, "Look at: CALL, 3 of the 4 stops.");
  // a "few" answer for 1D does not block 5D; yesterday's answer is not today's
  const few = { status: "few", why: "The AI read needs 5 finished app trades in this range; this range has 2.", day: "2026-12-03", account: "margin", range: "1D" };
  assert.equal(journalReadState({ saved: base, answer: few, key: "margin", range: "5D", count: 6 }).button, "Get today's AI read (1 a day)");
  const old = { status: "done", review, day: "2026-12-02", account: "margin", range: "5D" };
  assert.equal(journalReadState({ saved: base, answer: old, key: "margin", range: "5D", count: 6 }).button, "Get today's AI read (1 a day)");
  // not the owner: no button, only the plain look line
  const viewer = journalReadState({ saved: { ...base, canAsk: false }, key: "margin", range: "5D", count: 6 });
  assert.deepEqual([viewer.show, viewer.button, viewer.heading, viewer.look], [true, "", "LOOK AT", "Look at: CALL, 3 of the 4 stops."]);
  assert.equal(journalReadState({ saved: { ...base, canAsk: false }, key: "margin", range: "1D", count: 2 }).show, false);
});
