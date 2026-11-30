import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_LIMITS, checkSummary, cleanSymbol, clockText, dayText, defaultStop, etNow, limitsBody, limitsDraft, limitsOf,
  money, parseAmount, planBody, readView, replyError, runChecks, sizeTrade, tradeCheckUrl,
} from "./tradeCheck.js";

// 10:12 AM ET on Monday 2026-11-30 (EST, UTC-5).
const NOW = new Date("2026-11-30T15:12:00Z");
const READ = "2026-11-30T10:05:00-05:00";

function doc(over = {}) {
  return {
    ok: true, limits: { ...DEFAULT_LIMITS },
    today: { day: "2026-11-30", closedPnl: -90, trades: 2, lastLoss: { at: "2026-11-30T10:06:00-05:00", symbol: "NVDA", pnl: -90 },
             limitReached: false, closed: [], fromSchwab: { lastReadAt: READ, state: "ok", canRefresh: false, nextManualAt: null } },
    holding: [], earnings: { date: "2027-01-29", daysAway: 60 },
    iv: { current: 28, low: 22, high: 40, rank: 33, days: 14, note: "IV vs the last 14 saved days (not a full year)" },
    market: { open: true, halfDay: false, closeAt: "16:00", note: "" }, plans: [], alert: { sentToday: false, sentAt: null },
    ...over,
  };
}

test("parseAmount reads typed money and percents and never turns blank into zero", () => {
  assert.equal(parseAmount("$5,000"), 5000);
  assert.equal(parseAmount("50%"), 50);
  assert.equal(parseAmount(" 1.20 "), 1.2);
  assert.equal(parseAmount(""), null);
  assert.equal(parseAmount(null), null);
  assert.equal(parseAmount("abc"), null);
  assert.equal(parseAmount(Number.NaN), null);
});

test("the size is the smallest of the three limits, and it says which one decided", () => {
  // The design's example: $2.40 buy, $1.20 stop, $90 lost today.
  const s = sizeTrade({ entry: 2.4, stop: 1.2, limits: DEFAULT_LIMITS, closedPnl: -90 });
  assert.equal(s.ok, true);
  assert.equal(s.riskPerContract, 120);
  assert.equal(s.costPerContract, 240);
  assert.deepEqual(s.rows.map((r) => [r.key, r.count, r.decides]), [["loss", 1, true], ["money", 2, false], ["room", 1, false]]);
  assert.equal(s.contracts, 1);
  assert.equal(s.cost, 240);
  assert.equal(s.lossAtStop, 120);
  assert.equal(s.room, 210);
  assert.equal(s.rows[2].how, "$300 limit − $90 lost = $210");
});

test("money per trade or room left today can decide too", () => {
  const cheapStop = sizeTrade({ entry: 0.8, stop: 0.7, limits: DEFAULT_LIMITS });        // risk $10, cost $80
  assert.equal(cheapStop.decides, "money");
  assert.equal(cheapStop.contracts, 6);                                                  // 500 / 80
  const late = sizeTrade({ entry: 0.8, stop: 0.4, limits: DEFAULT_LIMITS, closedPnl: -250 });  // risk $40, room $50
  assert.equal(late.decides, "room");
  assert.equal(late.contracts, 1);
});

test("a profit today adds no room: the daily limit is about losses", () => {
  const s = sizeTrade({ entry: 1, stop: 0.5, limits: DEFAULT_LIMITS, closedPnl: 400 });
  assert.equal(s.room, 300);
  assert.equal(s.rows[2].how, "$300 limit, no loss today");
});

test("no contract fits: the reason names the limit in words", () => {
  const big = sizeTrade({ entry: 6, stop: 3, limits: DEFAULT_LIMITS });                  // risk $300 > $150
  assert.equal(big.ok, false);
  assert.equal(big.contracts, 0);
  assert.equal(big.reason, "One contract risks $300, more than your $150 per trade.");
  const used = sizeTrade({ entry: 1, stop: 0.5, limits: DEFAULT_LIMITS, closedPnl: -300 });
  assert.equal(used.reason, "No room left today: your daily loss limit is used up.");
});

test("bad prices are refused in words, not sized as zero", () => {
  assert.equal(sizeTrade({ entry: null, stop: 1 }).reason, "No buy price yet.");
  assert.equal(sizeTrade({ entry: 2, stop: "" }).reason, "Type a stop price for the option.");
  assert.equal(sizeTrade({ entry: 2, stop: 2 }).reason, "The stop must be below the buy price.");
  assert.equal(sizeTrade({ entry: 2, stop: 3 }).reason, "The stop must be below the buy price.");
});

test("the default stop follows his stop percent", () => {
  assert.equal(defaultStop(2.4), 1.2);
  assert.equal(defaultStop(2.4, { stopPct: 40 }), 1.44);
  assert.equal(defaultStop(null), null);
});

test("the ET clock, times and dates read the way he reads them", () => {
  assert.deepEqual(etNow(NOW), { day: "2026-11-30", minutes: 612, weekday: "Mon" });
  assert.equal(clockText(612), "10:12 AM");
  assert.equal(clockText(13 * 60 + 48), "1:48 PM");
  assert.equal(clockText("2026-11-30T10:05:00-05:00"), "10:05 AM");
  assert.equal(dayText("2026-12-05"), "Dec 5");
  assert.equal(money(-90), "−$90");
  assert.equal(money(1234.5), "$1,235");
  assert.equal(money(12.5), "$12.50");
});

test("the design's example: seven fine, two to read, sorted read first", () => {
  const size = sizeTrade({ entry: 2.4, stop: 1.2, closedPnl: -90 });
  const checks = runChecks({ doc: doc(), size, symbol: "AAPL", side: "CALL", bid: 2.22, ask: 2.4, spot: 228.4, stopStock: 226.8, expiry: "2026-12-05", now: NOW });
  const byKey = Object.fromEntries(checks.map((c) => [c.key, c]));
  assert.equal(byKey.spread.status, "read");
  assert.match(byKey.spread.text, /8% of the price/);
  assert.match(byKey.spread.text, /about \$18/);
  assert.equal(byKey.pause.status, "read");
  assert.equal(byKey.pause.text, "Your last trade (NVDA) closed 6 minutes ago at −$90. Your pause after a loss is 15 minutes.");
  assert.equal(byKey.dayLoss.text, "−$90 of your $300 limit. With this trade stopped: −$210.");
  assert.equal(byKey.trades.text, "This would be 3 of your 3.");
  assert.equal(byKey.time.text, "10:12 AM, inside your 9:35 AM to 11:30 AM window.");
  assert.equal(byKey.stopSide.status, "ok");
  assert.equal(byKey.earnings.text, "Next AAPL earnings: Jan 29.");
  assert.equal(byKey.holding.status, "ok");
  assert.equal(byKey.iv.status, "ok");
  assert.equal(byKey.schwab.status, "ok");
  assert.deepEqual(checks.slice(0, 2).map((c) => c.status), ["read", "read"]);
  const sum = checkSummary(checks);
  assert.equal(sum.headline, `${sum.ok} fine, 2 to read`);
  assert.equal(sum.tab, "Check · 2 to read");
  assert.equal(sum.stop, 0);
});

test("the daily limit and the trade count say STOP", () => {
  const d = doc({ today: { ...doc().today, closedPnl: -310, trades: 3, limitReached: true } });
  const size = sizeTrade({ entry: 1, stop: 0.5, closedPnl: -310 });
  const checks = runChecks({ doc: d, size, symbol: "AAPL", now: NOW });
  const byKey = Object.fromEntries(checks.map((c) => [c.key, c]));
  assert.equal(byKey.dayLoss.status, "stop");
  assert.equal(byKey.dayLoss.text, "−$310, past your $300 limit.");
  assert.equal(byKey.trades.status, "stop");
  assert.equal(byKey.lossAtStop.status, "stop");
  assert.equal(checks[0].status, "stop");
  assert.match(checkSummary(checks).headline, /^3 stops/);
});

test("a trade that would pass the daily limit if stopped is flagged to read", () => {
  const d = doc({ today: { ...doc().today, closedPnl: -200 } });
  const size = sizeTrade({ entry: 1, stop: 0, closedPnl: -200 });                         // risk $100, room $100
  const c = runChecks({ doc: d, size, symbol: "AAPL", now: NOW }).find((x) => x.key === "dayLoss");
  assert.equal(c.status, "read");
  assert.match(c.text, /past the limit/);
});

test("holidays, weekends, before the open and outside the window", () => {
  const holiday = runChecks({ doc: doc({ market: { open: false, halfDay: false, closeAt: "16:00", note: "Christmas: market closed" } }), now: NOW });
  assert.equal(holiday.find((c) => c.key === "time").text, "Christmas: market closed");
  const saturday = runChecks({ doc: doc(), now: new Date("2026-11-28T15:12:00Z") });
  assert.equal(saturday.find((c) => c.key === "time").status, "stop");
  const early = runChecks({ doc: doc(), now: new Date("2026-11-30T14:10:00Z") });         // 9:10 AM
  assert.equal(early.find((c) => c.key === "time").status, "stop");
  const afternoon = runChecks({ doc: doc(), now: new Date("2026-11-30T18:48:00Z") });     // 1:48 PM
  const t = afternoon.find((c) => c.key === "time");
  assert.equal(t.status, "read");
  assert.equal(t.text, "1:48 PM. Your window is 9:35 AM to 11:30 AM.");
  const half = runChecks({ doc: doc({ market: { open: true, halfDay: true, closeAt: "13:00", note: "" } }), now: new Date("2026-11-30T18:10:00Z") }); // 1:10 PM
  assert.match(half.find((c) => c.key === "time").text, /half day, closes 1:00 PM/);
});

test("a stop the stock has already passed is a STOP, for calls and for puts", () => {
  const call = runChecks({ doc: doc(), symbol: "AAPL", side: "CALL", spot: 226, stopStock: 226.8, now: NOW }).find((c) => c.key === "stopSide");
  assert.equal(call.status, "stop");
  const put = runChecks({ doc: doc(), symbol: "AAPL", side: "PUT", spot: 230, stopStock: 229, now: NOW }).find((c) => c.key === "stopSide");
  assert.equal(put.status, "stop");
  const putOk = runChecks({ doc: doc(), symbol: "AAPL", side: "PUT", spot: 228, stopStock: 229, now: NOW }).find((c) => c.key === "stopSide");
  assert.equal(putOk.status, "ok");
});

test("earnings before expiry, holding it already, and a high IV rank are to read", () => {
  const d = doc({ earnings: { date: "2026-12-03", daysAway: 3 }, holding: [{ optionSymbol: "AAPL  261205C00230000", quantity: 2 }],
                  iv: { current: 38, low: 22, high: 40, rank: 89, days: 14, note: "" } });
  const checks = runChecks({ doc: d, symbol: "AAPL", expiry: "2026-12-05", now: NOW });
  const byKey = Object.fromEntries(checks.map((c) => [c.key, c]));
  assert.equal(byKey.earnings.status, "read");
  assert.equal(byKey.earnings.text, "AAPL reports on Dec 3, before this option expires Dec 5.");
  assert.equal(byKey.holding.status, "read");
  assert.match(byKey.holding.text, /2 AAPL option contracts/);
  assert.equal(byKey.iv.status, "read");
  assert.match(byKey.iv.text, /^IV rank 89: today's IV 38% against 22% to 40% over the last 14 saved days\./);
});

test("an IV with too few saved days shows its note and is not a warning", () => {
  const c = runChecks({ doc: doc({ iv: { current: 30, low: 30, high: 30, rank: null, days: 4, note: "Only 4 days saved; IV rank needs 10." } }), now: NOW })
    .find((x) => x.key === "iv");
  assert.equal(c.status, "ok");
  assert.equal(c.text, "Only 4 days saved; IV rank needs 10.");
});

test("Schwab not read today is said, and nothing pretends the day is clean", () => {
  const stale = doc({ today: { ...doc().today, fromSchwab: { lastReadAt: "2026-11-27T16:40:00-05:00", state: "ok" } } });
  const c = runChecks({ doc: stale, now: NOW }).find((x) => x.key === "schwab");
  assert.equal(c.status, "read");
  assert.equal(c.text, "Last Schwab read: Nov 27 4:40 PM. Trades today are not counted until a refresh in My Trading.");
  const never = runChecks({ doc: doc({ today: { ...doc().today, fromSchwab: { lastReadAt: null } } }), now: NOW }).find((x) => x.key === "schwab");
  assert.equal(never.status, "read");
});

test("no bid or ask is said in words", () => {
  const c = runChecks({ doc: doc(), now: NOW }).find((x) => x.key === "spread");
  assert.equal(c.status, "read");
  assert.equal(c.text, "No bid and ask right now.");
});

test("with no ticker the ticker checks are left out", () => {
  const keys = runChecks({ doc: doc({ earnings: null, iv: null }), now: NOW }).map((c) => c.key);
  assert.equal(keys.includes("earnings"), false);
  assert.equal(keys.includes("holding"), false);
  assert.equal(keys.includes("iv"), false);
});

test("limits from the server fall back to the defaults field by field", () => {
  const l = limitsOf({ limits: { money: 8000, windowStart: "9:3", dailyLossLimit: "bad" } });
  assert.equal(l.money, 8000);
  assert.equal(l.windowStart, "09:35");
  assert.equal(l.dailyLossLimit, 300);
  assert.deepEqual(limitsOf(null), { ...DEFAULT_LIMITS });
});

test("the Limits form round-trips its text into the request body", () => {
  const draft = limitsDraft(DEFAULT_LIMITS);
  assert.equal(draft.money, "$5,000");
  assert.equal(draft.stopPct, "50%");
  assert.equal(draft.windowEnd, "11:30");
  const body = limitsBody({ ...draft, money: "$6,500", maxTradesPerDay: "x" });
  assert.equal(body.limits.money, 6500);
  assert.equal(body.limits.maxTradesPerDay, "x");                                         // the server says why
  assert.equal(body.limits.windowStart, "09:35");
});

test("a saved plan carries the size and every check line", () => {
  const size = sizeTrade({ entry: 2.4, stop: 1.2 });
  const body = planBody({ symbol: "aapl", contract: "AAPL 230C 12/5", size, entry: "2.40", stop: "1.20",
                          checks: [{ key: "spread", status: "read", title: "Wide spread", text: "x".repeat(400) }] });
  assert.equal(body.symbol, "AAPL");
  assert.equal(body.qty, 1);
  assert.equal(body.entry, 2.4);
  assert.equal(body.lossAtStop, 120);
  assert.equal(body.checks[0].text.length, 300);
});

test("tickers, urls, views and errors", () => {
  assert.equal(cleanSymbol(" $aapl "), "AAPL");
  assert.equal(cleanSymbol("BRK.B"), "BRK.B");
  assert.equal(cleanSymbol("<x>"), "");
  assert.equal(tradeCheckUrl("aapl"), "/api/momx-scanner/trade-check?symbol=AAPL");
  assert.equal(tradeCheckUrl(""), "/api/momx-scanner/trade-check");
  assert.equal(readView("limits"), "limits");
  assert.equal(readView("odd"), "size");
  assert.equal(replyError(403, {}), "Only the app owner can use Size & check.");
  assert.equal(replyError(400, { error: "Daily loss limit must be at least $10." }), "Daily loss limit must be at least $10.");
  assert.equal(replyError(0, null), "The server did not answer (no reply).");
});
