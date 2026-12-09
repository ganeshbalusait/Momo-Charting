// The Bot page's Webull account Detail (2026-12-08, his "I want detail like Webull in our Webull bot").
import assert from "node:assert/strict";
import test from "node:test";

import {
  accountAllocation, accountValueSeries, detailRangeStart, money, ringSegments, usDay, valueLinePath,
} from "./webullAccountDetail.js";

// his margin account on 2026-12-08 (Webull: Net Account Value $3,477.79, Day's P&L -382.70)
const ACCOUNT = {
  key: "margin", name: "Margin", value: 3477.79, cash: 2739.79, dayPl: -382.7, openPl: -335, marketValue: 738,
  positions: [
    { symbol: "AMZN261209C00265000", qty: 1, value: 48.5 },
    { symbol: "NFLX261211C00062000", qty: 6, value: 117 },
    { symbol: "WMT261211P00122000", qty: 2, value: 37 },
    { symbol: "SPY261211P00700000", qty: 4, value: 535.5 },
  ],
};
const JOURNAL = { since: "2026-10-23", days: [
  { day: "2026-12-02", pl: -201.28 }, { day: "2026-12-03", pl: -349.31 }, { day: "2026-12-04", pl: -200.89 },
  { day: "2026-12-07", pl: -404.35 }, { day: "2026-12-08", pl: -93.51 }] };

test("range starts: 5D is five weekdays back, the month ranges keep the day of the month", () => {
  assert.equal(detailRangeStart("5D", "2026-12-08"), "2026-12-02");
  assert.equal(detailRangeStart("1M", "2026-12-08"), "2026-11-08");
  assert.equal(detailRangeStart("6M", "2026-12-08"), "2026-06-08");
  assert.equal(detailRangeStart("YTD", "2026-12-08"), "2026-01-01");
  assert.equal(detailRangeStart("1Y", "2026-12-08"), "2025-12-08");
  assert.equal(detailRangeStart("1M", "2026-03-31"), "2026-02-28");
  assert.equal(detailRangeStart("ALL", "2026-12-08"), "");
});

test("the value line walks back from today: yesterday from Day's P&L exactly, earlier days from the journal", () => {
  const s = accountValueSeries(ACCOUNT, JOURNAL, "5D", "2026-12-08");
  assert.deepEqual(s.points.map((p) => [p.day, p.value, p.estimated]), [
    ["2026-12-02", 4815.04, true],
    ["2026-12-03", 4465.73, true],
    ["2026-12-04", 4264.84, true],
    ["2026-12-07", 3860.49, false],    // Webull's own Day's P&L: exact
    ["2026-12-08", 3477.79, false],
  ]);
  assert.equal(s.high, 4815.04);
  assert.equal(s.low, 3477.79);
  assert.equal(s.change, -1337.25);
  assert.equal(s.changePct, -27.77);
  assert.equal(s.estimated, true);
});

test("the line never starts before the journal, skips weekends, and needs today's value", () => {
  const s = accountValueSeries(ACCOUNT, { since: "2026-12-04", days: JOURNAL.days }, "1M", "2026-12-08");
  assert.deepEqual(s.points.map((p) => p.day), ["2026-12-04", "2026-12-07", "2026-12-08"]);
  const all = accountValueSeries(ACCOUNT, JOURNAL, "ALL", "2026-12-08");
  assert.equal(all.points[0].day, "2026-10-23");
  assert.ok(all.points.every((p) => ![0, 6].includes(new Date(`${p.day}T12:00:00Z`).getUTCDay())));
  // only today known: one exact point
  const one = accountValueSeries(ACCOUNT, { since: "2026-12-08", days: [] }, "5D", "2026-12-08");
  assert.deepEqual(one.points, [{ day: "2026-12-08", value: 3477.79, estimated: false }]);
  assert.equal(one.estimated, false);
  assert.deepEqual(accountValueSeries({ value: null }, JOURNAL, "5D", "2026-12-08").points, []);
  // no Day's P&L from Webull: yesterday steps back by today's journal P&L and is marked an estimate
  const noDay = accountValueSeries({ ...ACCOUNT, dayPl: null }, JOURNAL, "5D", "2026-12-08");
  assert.deepEqual(noDay.points.at(-2), { day: "2026-12-07", value: 3571.3, estimated: true });
});

test("Asset Allocation and Total Market Value, as Webull's rings", () => {
  const { allocation, market } = accountAllocation(ACCOUNT);
  assert.deepEqual(allocation.map((p) => [p.key, p.label, p.value]), [
    ["cash", "Cash", 2739.79], ["option", "Option", 738], ["stocks", "Stocks", 0], ["other", "Other Derivatives", 0]]);
  assert.ok(Math.abs(allocation[0].share - 2739.79 / 3477.79) < 1e-9);
  assert.deepEqual(market.map((p) => [p.key, p.value, p.share]), [["long", 738, 1], ["short", 0, 0]]);
  // shares and a short position
  const mixed = accountAllocation({ cash: 100, positions: [{ symbol: "AAPL", value: 300 }, { symbol: "TSLA", value: -100 }] });
  assert.deepEqual(mixed.allocation.map((p) => p.value), [100, 0, 200, 0]);
  assert.deepEqual(mixed.market.map((p) => p.value), [300, 100]);
  assert.deepEqual(accountAllocation(null).allocation.map((p) => p.value), [0, 0, 0, 0]);
});

test("ring segments and line points", () => {
  const segs = ringSegments([{ key: "a", color: "#1", share: 0.75 }, { key: "b", color: "#2", share: 0.25 }, { key: "c", color: "#3", share: 0 }], 100);
  assert.deepEqual(segs, [{ key: "a", color: "#1", dash: "75.00 25.00", offset: "0.00" }, { key: "b", color: "#2", dash: "25.00 75.00", offset: "-75.00" }]);
  assert.equal(valueLinePath([{ value: 2 }, { value: 1 }], 100, 50, 5), "0.0,5.0 100.0,45.0");
  assert.equal(valueLinePath([{ value: 3 }], 100, 50), "0,25.0 100,25.0");
  assert.equal(valueLinePath([], 100, 50), "");
  assert.equal(money(-1337.25), "-$1,337.25");
  assert.equal(money(null), "–");
  assert.equal(usDay("2026-12-04"), "12/04/2026");
});
