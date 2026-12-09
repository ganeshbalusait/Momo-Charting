// Bot page "Webull practice" section (2026-12-01): words and numbers from webullPractice.js.
import test from "node:test";
import assert from "node:assert/strict";

import {
  WEBULL_STOP_URL, canStopLeg, stopFailText,
  WEBULL_MODES, WEBULL_MODE_URL, WEBULL_URL, accountSummary, asOfText, legRows, modeFailText, orderRows, positionTable,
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

test("account box mirrors Webull's Assets page (2026-12-02, \"I want like this position in our app\")", () => {
  // his Webull screenshot: $5,076.02, Day's P&L +13.36 +0.26%, Open P&L +13.50 +13.24%, Market Value 115.50
  const s = accountSummary({ value: 5076.02, cash: 4960.52, buyingPower: 4960.52, dayPl: 13.36, openPl: 13.5, marketValue: 115.5,
    intradayBp: 19842.08, overnightBp: 9921.04 });
  assert.deepEqual([s.value, s.dayPl, s.dayPct, s.dayTone], ["$5,076.02", "+13.36", "+0.26%", "is-up"]);
  assert.deepEqual([s.openPl, s.openPct, s.openTone, s.marketValue], ["+13.50", "+13.24%", "is-up", "115.50"]);
  assert.deepEqual(s.bp.map((t) => [t.label, t.value]),
    [["Cash Balance", "4,960.52"], ["Intraday BP", "19,842.08"], ["Overnight BP", "9,921.04"], ["Options BP", "4,960.52"]]);
  // a Cash account has no intraday / overnight buying power; a loss reads with a minus; nothing read yet reads as dashes
  const cash = accountSummary({ value: 2010.58, cash: 2010.58, buyingPower: 2010.58, dayPl: -12, openPl: 0, marketValue: 0 });
  assert.deepEqual(cash.bp.map((t) => t.label), ["Cash Balance", "Options BP"]);
  assert.deepEqual([cash.dayPl, cash.dayPct, cash.dayTone, cash.openPl, cash.openPct], ["−12.00", "−0.59%", "is-down", "0.00", ""]);
  const none = accountSummary({});
  assert.deepEqual([none.value, none.dayPl, none.dayPct, none.marketValue], ["–", "–", "", "–"]);
});

test("My Positions: Webull's table columns, Placed in Webull for his own", () => {
  // his screenshot: NVDA $155 / 02 Dec 26 (W) Call 100 · 112.50 / 3 · +10.50 +10.29% · 0.38 / $0.34 · +10.36 +10.14%
  const [nvda] = positionTable({ positions: [{ symbol: "NVDA261202C00155000", qty: 3, cost: 0.34, value: 112.5, pl: 10.5, plPct: 10.29,
    last: 0.375, dayPl: 10.36, ours: true }] }, "2026-12-02");
  assert.deepEqual([nvda.title, nvda.sub, nvda.expiresToday], ["NVDA $155", "02 Dec 26 (W) Call 100", true]);
  assert.deepEqual([nvda.value, nvda.qty, nvda.openPl, nvda.openPct, nvda.openTone], ["112.50", "3", "+10.50", "+10.29%", "is-up"]);
  assert.deepEqual([nvda.last, nvda.avg, nvda.dayPl, nvda.dayPct, nvda.dayTone], ["0.375", "$0.34", "+10.36", "+10.14%", "is-up"]);
  assert.equal(nvda.placedInWebull, false);
  const rows = positionTable(VIEW.accounts[1], "2026-12-01");
  assert.deepEqual(rows.map((r) => [r.title, r.sub, r.expiresToday]),
    [["NVDA $104", "05 Dec 26 (W) Call 100", false], ["AAPL $230", "05 Dec 26 (W) Put 100", false]]);
  // no Webull % sent: worked out from P&L and market value; no day's P&L: a dash
  assert.deepEqual([rows[0].openPct, rows[0].dayPl, rows[0].dayPct, rows[0].last], ["+10.00%", "–", "", "–"]);
  assert.equal(rows[1].placedInWebull, true);
  // the third Friday is a monthly expiry (no W); shares are shares
  assert.equal(positionTable({ positions: [{ symbol: "SPY261218P00600000", qty: 1 }] })[0].sub, "18 Dec 26 Put 100");
  assert.deepEqual(positionTable({ positions: [{ symbol: "TSLA", qty: 10, cost: 400 }] }).map((r) => [r.title, r.sub, r.avg]), [["TSLA", "Shares", "$400.00"]]);
  assert.deepEqual(positionTable({}), []);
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
  assert.equal(open.sim, "Simulation: +$66.00 · +18.3%");
  assert.equal(cancelled.status, "Cancelled in Webull");
  assert.equal(cancelled.sim, "Simulation: not bought");
  assert.equal(cancelled.pl, "");
  assert.equal(closed.title, "TSLA 340.5 Put · Margin");
  assert.equal(closed.status, "Closed in Webull");
  assert.equal(closed.pl, "−$12.00");
  assert.equal(closed.tone, "is-down");
  assert.equal(closed.sim, "Simulation: +$220.00 · +107.3%");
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

// 2026-12-02 (his "It choose margin account but why I see cash account details?", asked twice): Cash or Margin
// shows only that account; Both and Off show both. An account with a live chart trade still shows, so it can be
// watched and stopped. If the chosen account is not on the keys at all, nothing is hidden.
test("only the chosen account shows; Both and Off show both; a live trade keeps its account on screen", async () => {
  const { tradeCards, shownAccounts, TARGET_TEXT } = await import("./webullPractice.js");
  const cash = { key: "cash", name: "Cash" };
  const margin = { key: "margin", name: "Margin" };
  const keys = (cards) => cards.map((c) => `${c.account.key}:${c.target ? "target" : "-"}`);
  assert.equal(TARGET_TEXT, "Chart trades go here");
  assert.deepEqual(keys(tradeCards([cash, margin], "margin")), ["margin:target"]);
  assert.deepEqual(keys(tradeCards([cash, margin], "cash")), ["cash:target"]);
  assert.deepEqual(keys(tradeCards([cash, margin], "both")), ["cash:target", "margin:target"]);
  assert.deepEqual(keys(tradeCards([cash, margin], "off")), ["cash:-", "margin:-"]);
  assert.deepEqual(keys(tradeCards([cash, margin], "nonsense")), ["cash:-", "margin:-"]);
  assert.deepEqual(keys(tradeCards([margin], "cash")), ["margin:-"]);
  assert.deepEqual(tradeCards(null, "margin"), []);
  // a Cash trade still open after the switch moved to Margin: Cash stays, after Margin
  const live = { legs: [{ account: "cash", status: "open" }, { account: "margin", status: "closed" }] };
  assert.deepEqual(keys(tradeCards([cash, margin], "margin", live)), ["margin:target", "cash:-"]);
  assert.deepEqual(keys(tradeCards([cash, margin], "margin", { legs: [{ account: "cash", status: "closed" }] })), ["margin:target"]);
  assert.deepEqual(keys(tradeCards([cash, margin], "margin", { unsold: [{ account: "cash", held: 1 }] })), ["margin:target", "cash:-"]);
  assert.deepEqual([...shownAccounts([cash, margin], "margin", live)].sort(), ["cash", "margin"]);
  assert.deepEqual([...shownAccounts([cash, margin], "margin", {})], ["margin"]);
});

test("each trade row shows its P&L as a percent of what was paid, for Webull and for the simulation (2026-12-03 'Add percentage also')", () => {
  const [open, cancelled, closed] = legRows(VIEW);
  assert.equal(open.plPct, "+6.2%");                       // +$22 on 3 x $1.18 = $354
  assert.equal(open.sim, "Simulation: +$66.00 · +18.3%");  // +$66 on 3 x $1.20 = $360
  assert.equal(cancelled.plPct, "");
  assert.equal(cancelled.sim, "Simulation: not bought");
  assert.equal(closed.plPct, "−6.0%");
  assert.equal(closed.sim, "Simulation: +$220.00 · +107.3%");
  // His screenshot: NVDA paid $0.34 x 3, −$99 in Webull, −$51 in the simulation; ANT paid $2.30 x 1, +$70.
  const nvda = { ...VIEW.legs[2], paid: 0.34, filled: 3, pl: -99, sim: { status: "closed", qty: 3, entry: 0.34, pl: -51 } };
  const ant = { ...VIEW.legs[2], paid: 2.3, filled: 1, pl: 70, sim: { status: "closed", qty: 1, entry: 2.25, pl: -125 } };
  const [n, a] = legRows({ legs: [nvda, ant] });
  assert.equal(n.plPct, "−97.1%");
  assert.equal(n.sim, "Simulation: −$51.00 · −50.0%");
  assert.equal(a.plPct, "+30.4%");
  assert.equal(a.sim, "Simulation: −$125.00 · −55.6%");
  // Nothing to divide by: no percent, never "NaN%" or "Infinity%".
  const none = legRows({ legs: [{ ...VIEW.legs[2], paid: null, filled: 0, pl: 5, sim: { status: "closed", qty: 0, entry: 2, pl: 5 } }] })[0];
  assert.equal(none.plPct, "");
  assert.equal(none.sim, "Simulation: +$5.00");
});

// 2026-12-03 his "Just show here 1. Targets and stop loss and add in journal also target hitted or stop loss hitted".
test("a Webull trade row shows its target and stops, and marks the one that was hit", () => {
  const live = { ...VIEW.legs[0], status: "open", paid: 1.0,
    levels: { target: 2.0, optionStop: 0.5, stopStock: 100, trailStop: null, targetHit: false, stopHit: null }, outcome: null };
  assert.deepEqual(legRows({ legs: [live] })[0].levels, [
    { text: "Target $2.00 (+100%)", cls: "" }, { text: "Option stop $0.50 (−50%)", cls: "" }, { text: "Stock stop 100.00", cls: "" }]);
  const ran = { ...live, levels: { ...live.levels, targetHit: true, trailStop: 1.0 } };
  assert.deepEqual(legRows({ legs: [ran] })[0].levels, [
    { text: "Target $2.00 (+100%) hit", cls: "is-hit" }, { text: "Trailing stop $1.00 (0%)", cls: "" }, { text: "Option stop $0.50 (−50%)", cls: "" },
    { text: "Stock stop 100.00", cls: "" }]);
  const stopped = { ...live, status: "closed", levels: { ...live.levels, stopHit: "stock" },
    outcome: { key: "stop", label: "Stop loss", detail: "Stock stop 100.00 reached" } };
  const row = legRows({ legs: [stopped] })[0];
  assert.deepEqual(row.levels.at(-1), { text: "Stock stop 100.00 hit", cls: "is-stop-hit" });
  assert.deepEqual([row.outcome, row.outcomeKey, row.outcomeDetail], ["Stop loss", "stop", "Stock stop 100.00 reached"]);
  assert.deepEqual(legRows({ legs: [{ ...VIEW.legs[0], levels: null }] })[0].levels, []);   // nothing bought yet
});

// 2026-12-06 OI stop: a leg whose option stop follows the chart's 60% stop says (-60%); no stopPct (a server not
// restarted since) is the 50% stop it really uses.
test("a Webull trade row's option stop names its own loss", () => {
  const live = { ...VIEW.legs[0], status: "open", paid: 1.0,
    levels: { target: 2.0, optionStop: 0.4, stopPct: 60, stopStock: 99.5, trailStop: null, targetHit: false, stopHit: null }, outcome: null };
  assert.deepEqual(legRows({ legs: [live] })[0].levels[1], { text: "Option stop $0.40 (\u221260%)", cls: "" });
  const old = { ...live, levels: { ...live.levels, optionStop: 0.5, stopPct: undefined } };
  assert.deepEqual(legRows({ legs: [old] })[0].levels[1], { text: "Option stop $0.50 (\u221250%)", cls: "" });
});

// Review 2026-12-07 (drag a target): a leg sold at HIS target shows "Your target 106.00 hit" beside the +100% target it
// never reached, so the row's levels agree with its "Target hit: your target 106.00 hit" outcome.
test("a Webull trade row shows his own target and marks it hit when it sold the leg", () => {
  const live = { ...VIEW.legs[0], status: "open", paid: 1.0,
    levels: { target: 2.0, optionStop: 0.5, stopStock: 100, trailStop: null, targetHit: false, stopHit: null,
      targetStock: 106, targetStockHit: false }, outcome: null };
  assert.deepEqual(legRows({ legs: [live] })[0].levels.slice(0, 2), [
    { text: "Your target 106.00", cls: "" }, { text: "Target $2.00 (+100%)", cls: "" }]);
  const sold = { ...live, status: "closed", levels: { ...live.levels, targetStockHit: true },
    outcome: { key: "target", label: "Target hit", detail: "your target 106.00 hit" } };
  assert.deepEqual(legRows({ legs: [sold] })[0].levels[0], { text: "Your target 106.00 hit", cls: "is-hit" });
});
