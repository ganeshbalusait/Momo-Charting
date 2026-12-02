// Bot page "Webull practice" section (2026-12-01): words and numbers from webullPractice.js.
import test from "node:test";
import assert from "node:assert/strict";

import {
  WEBULL_STOP_URL, canStopLeg, stopFailText,
  WEBULL_MODES, WEBULL_MODE_URL, WEBULL_URL, accountTiles, asOfText, legRows, modeFailText, orderRows, positionRows,
  readFailText, unsoldBanner, webullMoney, webullPollMs, webullSigned,
} from "./webullPractice.js";

const order = (id, side, qty, limit, status, extra = {}) => ({
  id, symbol: "NVDA261205C00104000", side, qty, limit, status, filled: 0, price: null, at: "2026-12-01T10:05:12-05:00", ours: true, ...extra });

export const VIEW = {
  mode: "margin", keysSet: true, asOf: "2026-12-01T15:58:20-05:00", error: null,
  accounts: [
    { key: "cash", name: "Cash", idTail: "7781", value: 2010.58, cash: 2010.58, buyingPower: 2010.58, dayPl: -12, openPl: 0,
      positions: [], openOrders: [],
      todayOrders: [order("app-c-1", "BUY", 2, 1.2, "CANCELLED")], error: null, asOf: "2026-12-01T15:58:20-05:00" },
    { key: "margin", name: "Margin", idTail: "4410", value: 5062.66, cash: 3802.1, buyingPower: 7604.2, dayPl: 66, openPl: 24,
      positions: [
        { symbol: "NVDA261205C00104000", qty: 2, cost: 1.2, value: 264, pl: 24, ours: true },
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
    { entryId: "e1", account: "margin", name: "Margin", ticker: "NVDA", side: "CALL", strike: 104, contract: "NVDA  261205C00104000",
      status: "selling", paid: 1.18, filled: 3, held: 2, sold: 1, pl: 22, closeReason: null, sim: { status: "open", qty: 3, entry: 1.2, pl: 66 } },
    { entryId: "e2", account: "cash", name: "Cash", ticker: "NVDA", side: "CALL", strike: 104, contract: "NVDA  261205C00104000",
      status: "cancelled", paid: null, filled: 0, held: 0, sold: 0, pl: null, closeReason: "Cancelled in Webull", sim: null },
    { entryId: "e3", account: "margin", name: "Margin", ticker: "TSLA", side: "PUT", strike: 340.5, contract: "TSLA  261205P00340500",
      status: "closed", paid: 2, filled: 1, held: 0, sold: 0, pl: -12, closeReason: "Closed in Webull", sim: { status: "closed", qty: 1, entry: 2.05, pl: 220 } },
  ],
  unsold: [{ entryId: "e1", account: "margin", name: "Margin", ticker: "NVDA", contract: "NVDA  261205C00104000", held: 2,
    text: "NVDA 104 Call: 2 left in Margin. Check Webull." }],
};

test("routes and the four switch choices", () => {
  assert.equal(WEBULL_URL, "/api/momx-scanner/ticker-trader/webull");
  assert.equal(WEBULL_MODE_URL, "/api/momx-scanner/ticker-trader/webull-mode");
  assert.deepEqual(WEBULL_MODES, [["off", "Off"], ["cash", "Cash"], ["margin", "Margin"], ["both", "Both"]]);
});

test("money in cents with commas, signed P&L with a real minus", () => {
  assert.equal(webullMoney(5062.66), "$5,062.66");
  assert.equal(webullMoney(-3.5), "−$3.50");
  assert.equal(webullMoney(null), "–");
  assert.equal(webullSigned(66), "+$66.00");
  assert.equal(webullSigned(-12), "−$12.00");
  assert.equal(webullSigned(0), "$0.00");
  assert.equal(webullSigned(undefined), "–");
});

test("reads every 3 s while a Webull trade is open, else every 10 s", () => {
  assert.equal(webullPollMs(VIEW), 3000);
  assert.equal(webullPollMs({ ...VIEW, legs: VIEW.legs.filter((l) => l.status === "closed" || l.status === "cancelled") }), 10000);
  assert.equal(webullPollMs({ ...VIEW, legs: [{ ...VIEW.legs[0], status: "buying" }] }), 3000);
  assert.equal(webullPollMs(null), 10000);
});

test("account tiles mirror Webull's own numbers", () => {
  const tiles = accountTiles(VIEW.accounts[1]);
  assert.deepEqual(tiles.map((t) => t.label), ["Account value", "Cash", "Buying power", "Today P&L", "Open P&L"]);
  assert.deepEqual(tiles.map((t) => t.value), ["$5,062.66", "$3,802.10", "$7,604.20", "+$66.00", "+$24.00"]);
  assert.deepEqual(tiles.map((t) => t.tone), ["", "", "", "is-up", "is-up"]);
  assert.equal(accountTiles(VIEW.accounts[0])[3].tone, "is-down");
  assert.deepEqual(accountTiles({ key: "cash", name: "Cash" }).map((t) => t.value), ["–", "–", "–", "–", "–"]);
});

test("positions read as contracts, with Placed in Webull for his own", () => {
  const rows = positionRows(VIEW.accounts[1]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].title, "NVDA 104 Call");
  assert.equal(rows[0].sub, "2 held · cost $1.20");
  assert.equal(rows[0].pl, "+$24.00");
  assert.equal(rows[0].tone, "is-up");
  assert.equal(rows[0].placedInWebull, false);
  assert.equal(rows[1].title, "AAPL 230 Put");
  assert.equal(rows[1].placedInWebull, true);
  assert.deepEqual(positionRows({}), []);
});

test("today's orders: open ones once, newest first, his own marked Placed in Webull", () => {
  const rows = orderRows(VIEW.accounts[1]);
  assert.equal(rows.length, 3, "the open sell is in both lists but shows once");
  const sell = rows.find((r) => r.key === "app-m-2");
  assert.equal(sell.title, "Sell 2 NVDA 104 Call");
  assert.equal(sell.status, "Working");
  assert.ok(sell.sub.includes("limit $1.45"));
  const buy = rows.find((r) => r.key === "app-m-1");
  assert.equal(buy.status, "Filled");
  assert.ok(buy.sub.includes("3 at $1.18"));
  assert.ok(buy.sub.includes("10:05"));
  const his = rows.find((r) => r.key === "wb-9");
  assert.equal(his.placedInWebull, true);
  assert.equal(buy.placedInWebull, false);
  assert.equal(orderRows(VIEW.accounts[0])[0].status, "Cancelled");
  assert.equal(orderRows(VIEW.accounts[0])[0].tone, "is-down");
  assert.deepEqual(orderRows(null), []);
});

test("trades from the app: Webull's result with the simulation under it", () => {
  const rows = legRows(VIEW);
  assert.equal(rows.length, 3);
  const [open, cancelled, closed] = rows;
  assert.equal(open.title, "NVDA 104 Call · Margin");
  assert.equal(open.status, "Selling");
  assert.equal(open.paid, "$1.18");
  assert.equal(open.held, "2 held");
  assert.equal(open.sold, "1 sold");
  assert.equal(open.pl, "+$22.00");
  assert.equal(open.tone, "is-up");
  assert.equal(open.sim, "Simulation: +$66.00");
  assert.equal(cancelled.status, "Cancelled in Webull");
  assert.equal(cancelled.sim, "Simulation: not bought");
  assert.equal(cancelled.pl, "");
  assert.equal(closed.title, "TSLA 340.5 Put · Margin");
  assert.equal(closed.status, "Closed in Webull");
  assert.equal(closed.pl, "−$12.00");
  assert.equal(closed.tone, "is-down");
  assert.equal(closed.sim, "Simulation: +$220.00");
  assert.equal(legRows({ legs: [{ ...VIEW.legs[0], status: "open" }] })[0].status, "Open");
  assert.equal(legRows({ legs: [{ ...VIEW.legs[0], status: "closed", closeReason: "Exit rule" }] })[0].status, "Exit rule");
  assert.equal(legRows({ legs: [{ ...VIEW.legs[0], status: "closed", closeReason: null }] })[0].status, "Closed");
  assert.equal(legRows({ legs: [{ ...VIEW.legs[0], status: "cancelled", closeReason: null }] })[0].status, "Cancelled");
  assert.equal(legRows({ legs: [{ ...VIEW.legs[0], status: "buying" }] })[0].status, "Buying");
  assert.equal(legRows({ legs: [{ ...VIEW.legs[0], sim: { status: "open", qty: 3, entry: 1.2, pl: null } }] })[0].sim, "Simulation: 3 bought at $1.20");
  assert.deepEqual(legRows(null), []);
  assert.equal(legRows({ legs: [{ ...VIEW.legs[0], waiting: true }] })[0].waiting, "Waiting for a fresh bid");
  assert.equal(legRows(VIEW)[0].waiting, "");
});

test("the red banner names what is still unsold at 3:58", () => {
  const late = new Date("2026-12-01T20:58:00Z");      // 3:58 PM ET
  const early = new Date("2026-12-01T19:30:00Z");     // 2:30 PM ET
  assert.equal(unsoldBanner(VIEW, late), "Still not sold at 3:58 PM. NVDA 104 Call: 2 left in Margin. Check Webull.");
  assert.equal(unsoldBanner(VIEW, new Date("2026-12-01T21:10:00Z")).startsWith("Still not sold at 3:58 PM."), true);
  // Before 3:58 a leg is listed only when Webull keeps refusing the sell.
  assert.equal(unsoldBanner(VIEW, early), "Not sold yet: Webull keeps refusing the sell. NVDA 104 Call: 2 left in Margin. Check Webull.");
  assert.equal(unsoldBanner(VIEW, new Date("2026-12-01T20:57:00Z")).startsWith("Not sold yet"), true);
  assert.equal(unsoldBanner({ ...VIEW, unsold: [] }, late), "");
  assert.equal(unsoldBanner(null, late), "");
});

test("as-of time, a failed read and a refused switch in plain words", () => {
  assert.equal(asOfText("2026-12-01T15:58:20-05:00"), "as of 3:58:20 PM");
  assert.equal(asOfText(null), "");
  assert.equal(readFailText(new Date("2026-12-01T15:41:00Z")), "Can't read Webull right now (10:41).");
  assert.equal(modeFailText(403, null), "Only the owner can change where chart trades go.");
  assert.equal(modeFailText(400, { error: "mode must be off, cash, margin or both" }), "mode must be off, cash, margin or both");
  assert.equal(modeFailText(0, null), "The switch did not save. Try again.");
});

test("every finished leg says why it ended; a refusal carries Webull's own words", () => {
  const base = { ...VIEW.legs[1], status: "cancelled" };
  for (const why of ["Refused by Webull", "Ended by Webull", "No Webull account", "Not filled by 3:50 PM", "Not sent: day ended"]) {
    assert.equal(legRows({ legs: [{ ...base, closeReason: why }] })[0].status, why);
  }
  const refused = legRows({ legs: [{ ...base, closeReason: "Refused by Webull",
    buy: { status: "REFUSED", message: "Insufficient buying power" },
    events: [{ at: "x", text: "Webull refused the buy: Insufficient buying power" }] }] })[0];
  assert.equal(refused.note, "Webull said: Insufficient buying power");
  const fromEvent = legRows({ legs: [{ ...base, closeReason: "Refused by Webull", buy: { status: "CANCELLED" },
    events: [{ at: "x", text: "Sent to Webull" }, { at: "y", text: "Webull refused the buy: market closed" }] }] })[0];
  assert.equal(fromEvent.note, "Webull refused the buy: market closed");
  assert.equal(legRows({ legs: [{ ...base, closeReason: "No Webull account",
    buy: { status: "REFUSED", message: "No Webull Cash practice account on these keys." } }] })[0].note,
    "Webull said: No Webull Cash practice account on these keys.");
  assert.equal(legRows(VIEW)[0].note, "");
});

test("a send error shows in plain words under the row", () => {
  assert.equal(legRows({ legs: [{ ...VIEW.legs[0], error: "Place order: timed out" }] })[0].error,
    "Could not reach Webull just now (Place order: timed out). The app tries again.");
  assert.equal(legRows(VIEW)[0].error, "");
});

test("Stop shows only on a live leg that is not already being sold off", () => {
  assert.equal(WEBULL_STOP_URL, "/api/momx-scanner/ticker-trader/webull-stop");
  for (const status of ["buying", "open", "selling"]) assert.equal(canStopLeg({ status, stopAsked: false, sellAll: false }), true, status);
  for (const status of ["closed", "cancelled", "", undefined]) assert.equal(canStopLeg({ status }), false, String(status));
  assert.equal(canStopLeg({ status: "open", stopAsked: true }), false);
  assert.equal(canStopLeg({ status: "selling", sellAll: true }), false);
  assert.equal(canStopLeg(null), false);
  const rows = legRows(VIEW);
  assert.equal(rows[0].canStop, true);
  assert.equal(rows[0].entryId, "e1");
  assert.equal(rows[1].canStop, false);
  assert.equal(legRows({ legs: [{ ...VIEW.legs[0], sellAll: true }] })[0].stopping, "Selling all");
  assert.equal(rows[0].stopping, "");
  assert.equal(stopFailText(403, null), "Only the owner can stop a Webull trade.");
  assert.equal(stopFailText(200, { ok: false, error: "No such trade" }), "No such trade");
  assert.equal(stopFailText(0, null), "Stop did not reach the app. Try again.");
});

test("a send error shows only while the trade is live", () => {
  for (const status of ["closed", "cancelled"]) {
    assert.equal(legRows({ legs: [{ ...VIEW.legs[0], status, error: "Place order: timed out" }] })[0].error, "", status);
  }
});

test("Stop names every account the entry went to", () => {
  const both = { legs: [{ ...VIEW.legs[0] }, { ...VIEW.legs[0], account: "cash", name: "Cash", status: "buying" }] };
  assert.deepEqual(legRows(both).map((r) => r.stopLabel), ["Stop (Cash + Margin)", "Stop (Cash + Margin)"]);
  assert.equal(legRows(VIEW)[0].stopLabel, "Stop");
  const otherEnded = { legs: [{ ...VIEW.legs[0] }, { ...VIEW.legs[0], account: "cash", name: "Cash", status: "closed" }] };
  assert.equal(legRows(otherEnded)[0].stopLabel, "Stop");
});

// 2026-12-02 (his "It choose margin account but why I see cash account details?"): both cards stay (he asked for both
// accounts in sync), but the account the switch sends chart trades to comes first and says so.
test("the account chart trades go to comes first and is marked; Off marks none and keeps Webull's order", async () => {
  const { tradeCards, TARGET_TEXT } = await import("./webullPractice.js");
  const cash = { key: "cash", name: "Cash" };
  const margin = { key: "margin", name: "Margin" };
  const keys = (cards) => cards.map((c) => `${c.account.key}:${c.target ? "target" : "-"}`);
  assert.equal(TARGET_TEXT, "Chart trades go here");
  assert.deepEqual(keys(tradeCards([cash, margin], "margin")), ["margin:target", "cash:-"]);
  assert.deepEqual(keys(tradeCards([cash, margin], "cash")), ["cash:target", "margin:-"]);
  assert.deepEqual(keys(tradeCards([cash, margin], "both")), ["cash:target", "margin:target"]);
  assert.deepEqual(keys(tradeCards([cash, margin], "off")), ["cash:-", "margin:-"]);
  assert.deepEqual(keys(tradeCards([cash, margin], "nonsense")), ["cash:-", "margin:-"]);
  assert.deepEqual(keys(tradeCards([margin], "cash")), ["margin:-"]);
  assert.deepEqual(tradeCards(null, "margin"), []);
});

// 2026-12-02 (his "See the ticker trade tab, same thing I want same page like that ... journal, ticker boxes, trade
// activities"): the Webull page's Your Tickers tiles and journal, from the finished trades (history) and today's open ones.
const H = (over) => ({ entryId: "e1", account: "margin", name: "Margin", ticker: "TSLA", side: "PUT", strike: 405, expiry: "2026-12-02",
  day: "2026-12-01", openedAt: "2026-12-01T09:45:10-05:00", endedOn: "2026-12-01", endedAt: "2026-12-01T11:01:40-05:00",
  qty: 1, filled: 1, paid: 1.6, sold: 1, pl: -81, status: "closed", closeReason: "Sold at the trail", buyMessage: null, ...over });

test("a finished Webull trade reads like a Ticker trader row: ticker and side, contract and account, times, money and percent", async () => {
  const { webullTradeRow } = await import("./webullPractice.js");
  const r = webullTradeRow(H());
  assert.equal(r.title, "TSLA · Put");
  assert.equal(r.contract, "405 Put · exp Dec 2 · Margin");
  assert.equal(r.when, "Dec 1, 9:45 → 11:01 ET");
  assert.equal(r.money, "−$81.00");
  assert.equal(r.pct, "−51%");                                 // 81 of the 160 paid
  assert.equal(r.tone, "is-down");
  assert.equal(r.reason, "Sold at the trail · 1 contract");
  assert.equal(r.notBought, false);
  const refused = webullTradeRow(H({ filled: 0, paid: null, pl: null, status: "cancelled", closeReason: "Refused by Webull",
    buyMessage: "Insufficient buying power", endedAt: "2026-12-01T09:45:12-05:00" }));
  assert.equal(refused.notBought, true);
  assert.equal(refused.money, "$0");
  assert.equal(refused.pct, "");
  assert.equal(refused.reason, "Refused by Webull · Webull said: Insufficient buying power");
  const up = webullTradeRow(H({ ticker: "SPY", side: "CALL", strike: 740.5, filled: 2, paid: 0.5, pl: 30, closeReason: "Sold at +100%" }));
  assert.equal(up.contract, "740.5 Call · exp Dec 2 · Margin");
  assert.equal(up.pct, "+30%");
  assert.equal(up.reason, "Sold at +100% · 2 contracts");
});

test("Your Tickers tiles: today, win rate, trades and best ticker from Webull trades; not-filled buys are not trades", async () => {
  const { webullDashboard } = await import("./webullPractice.js");
  const view = {
    history: [
      H({ entryId: "a", ticker: "TSLA", pl: -81, endedOn: "2026-12-02", day: "2026-12-02" }),
      H({ entryId: "b", ticker: "SPY", pl: 5, endedOn: "2026-12-01" }),
      H({ entryId: "c", ticker: "AVGO", pl: -183, endedOn: "2026-11-28", day: "2026-11-28" }),
      H({ entryId: "d", ticker: "LLY", filled: 0, paid: null, pl: null, status: "cancelled", closeReason: "Not filled" }),
    ],
    legs: [{ entryId: "o1", account: "margin", ticker: "APP", side: "CALL", status: "open", filled: 2, held: 2, paid: 1.5, mark: 1.2, pl: null }],
  };
  const d = webullDashboard(view, "2026-12-02");
  assert.deepEqual(d.today, { text: "−$141.00", tone: "is-down", note: "−$60.00 in 1 open" });   // −81 closed today, −60 open
  assert.deepEqual(d.winRate, { text: "33%", tone: "", note: "1 of 3 won" });
  assert.deepEqual(d.trades, { text: "4", tone: "", note: "3 closed · 1 open" });
  assert.deepEqual(d.best, { text: "SPY +$5.00", tone: "is-up", note: "worst AVGO −$183.00" });
  const empty = webullDashboard({ history: [], legs: [] }, "2026-12-02");
  assert.deepEqual(empty.winRate, { text: "–", tone: "", note: "no closed trades" });
  assert.deepEqual(empty.best, { text: "–", tone: "", note: "" });
  assert.equal(empty.today.note, "nothing open");
});

test("the journal groups finished trades by day, newest first, each day with its total", async () => {
  const { webullJournal } = await import("./webullPractice.js");
  const days = webullJournal({ history: [
    H({ entryId: "a", pl: -112, endedOn: "2026-11-17", endedAt: "2026-11-17T09:50:00-05:00" }),
    H({ entryId: "b", pl: -100, endedOn: "2026-11-16", endedAt: "2026-11-16T13:50:00-05:00" }),
    H({ entryId: "c", pl: -7, endedOn: "2026-11-16", endedAt: "2026-11-16T10:00:00-05:00" }),
    H({ entryId: "d", filled: 0, paid: null, pl: null, status: "cancelled", closeReason: "Not filled", endedOn: "2026-11-16" }),
  ] });
  assert.deepEqual(days.map((d) => [d.label, d.total, d.tone, d.rows.length]), [
    ["Tue, Nov 17", "−$112.00", "is-down", 1], ["Mon, Nov 16", "−$107.00", "is-down", 3]]);
  assert.equal(webullJournal({}).length, 0);
});
