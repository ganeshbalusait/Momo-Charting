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
