import assert from "node:assert/strict";
import test from "node:test";

import { chartAggregationBucketTime } from "./chartAggregation.js";
import { chartTimeframeKey, timeframeRequest } from "./monthlyBreakout.js";
import {
  buildVcpOverlay, isVcpList, mergeOverlays, money, vcpCounts, vcpEmpty, vcpMarket, vcpNote, vcpRows,
} from "./vcp.js";

const DAY = 1440;
const WEEK = 10080;

// A setup as momx/vcp.py's vcp_state sends it (rounded server-side).
function setup(overrides = {}) {
  return {
    status: "near",
    timeframe: "Daily",
    trendOk: true,
    rs: 88,
    pivot: 97.89,
    entry: 97.9,
    close: 96,
    distancePct: -1.9,
    extended: false,
    contractions: [
      { from: "2026-10-12", fromPrice: 100, to: "2026-10-22", toPrice: 86, depthPct: 14 },
      { from: "2026-11-03", fromPrice: 98, to: "2026-11-11", toPrice: 92, depthPct: 6.1 },
      { from: "2026-11-19", fromPrice: 97.5, to: "2026-11-26", toPrice: 93.6, depthPct: 4 },
    ],
    baseStart: "2026-10-12",
    baseBars: 39,
    volumeRatio: 0.62,
    volumeDry: true,
    breakoutVolume: 1_400_000,
    todayVolumeRatio: null,
    breakoutPeriod: null,
    stop: 90.06,
    stopPct: 8,
    target2R: 113.58,
    target20: 117.48,
    exitMa: 92.4,
    exitMaLabel: "50-day",
    ...overrides,
  };
}

function meta(setups, extra = {}) {
  return { name: "VCP Daily", vcp: true, timeframe: "Daily", timeframes: ["Daily", "Weekly"], vcpSetups: setups, ...extra };
}

// Daily bars from Sep 1 to Dec 4, timed like the chart's D candles.
function dailyBars() {
  const out = [];
  for (let t = Date.UTC(2026, 8, 1); t <= Date.UTC(2026, 11, 4); t += 86_400_000) {
    const day = new Date(t).getUTCDay();
    if (day !== 0 && day !== 6) out.push({ time: chartAggregationBucketTime(t / 1000 + 15 * 3600, DAY), open: 95, high: 96, low: 94, close: 95 });
  }
  return out;
}

test("only a list the server marks vcp is a VCP list", () => {
  assert.equal(isVcpList(meta({})), true);
  assert.equal(isVcpList({ name: "VCP Daily" }), false, "the name alone is not enough");
  assert.equal(isVcpList(null), false);
});

test("a row carries the plan the trader acts on: buy above, stop, targets, exit", () => {
  const [row] = vcpRows(meta({ NEAR: setup() }));
  assert.equal(row.symbol, "NEAR");
  assert.equal(row.label, "Near pivot");
  assert.equal(row.contractions, "14.0 → 6.1 → 4.0");
  assert.equal(row.count, 3);
  assert.equal(row.base, "39-day base");
  assert.equal(row.entry, "97.90");
  assert.equal(row.pivot, "97.89");
  assert.equal(row.stop, "90.06");
  assert.equal(row.stopPct, "8.0%");
  assert.equal(row.target2R, "113.58");
  assert.equal(row.target20, "117.48");
  assert.equal(row.exit, "close < 50-day 92.40");
  assert.equal(row.distance, "-1.9%");
  assert.equal(row.dry, true);
  assert.equal(row.breakoutVolume, "1.4M");
  assert.equal(row.todayVolume, "", "no reading today is blank, not 0.0×");
  assert.match(row.title, /Buy only a close above 97\.89 on 1\.4M volume/);
});

test("a breakout shows its date; a live breakout does not; unknown statuses are dropped", () => {
  const rows = vcpRows(meta({
    DONE: setup({ status: "breakout", breakoutPeriod: "2026-12-04", todayVolumeRatio: 2.1 }),
    LIVE: setup({ status: "breakout-live", breakoutPeriod: "2026-12-04" }),
    ODD: setup({ status: "sideways" }),
    BAD: null,
  }));
  assert.deepEqual(rows.map((row) => row.symbol), ["DONE", "LIVE"]);
  assert.equal(rows[0].label, "Breakout Dec 4");
  assert.equal(rows[0].todayVolume, "2.1×");
  assert.equal(rows[1].label, "Breakout (live)");
});

test("a missing RS or volume ratio is blank, never 0", () => {
  const [row] = vcpRows(meta({ X: setup({ rs: null, volumeRatio: null, stopPct: undefined, distancePct: "" }) }));
  assert.deepEqual([row.rs, row.volumeRatio, row.stopPct, row.distance], ["", "", "", ""]);
});

test("the weekly list says weeks", () => {
  const [row] = vcpRows(meta({ W: setup({ baseBars: 12 }) }, { timeframe: "Weekly" }));
  assert.equal(row.base, "12-wk base");
  assert.match(vcpNote({ timeframe: "Weekly" }), /10-week/);
  assert.match(vcpNote({ timeframe: "Daily" }), /50-day/);
  assert.equal(vcpEmpty({ timeframe: "Weekly" }), "No weekly VCP setups on the Watchlist right now.");
});

test("counts: members by stage; shape-only setups counted apart", () => {
  const rows = vcpRows(meta({
    A: setup({ status: "breakout" }),
    B: setup({ status: "near" }),
    C: setup({ status: "testing" }),
    D: setup({ status: "forming" }),
    E: setup({ status: "near", trendOk: false }),
  }));
  assert.deepEqual(vcpCounts(rows), { breakout: 1, near: 2, forming: 1, shape: 1 });
  assert.deepEqual(vcpCounts(null), { breakout: 0, near: 0, forming: 0, shape: 0 });
});

test("market filter badge: green, red, or waiting", () => {
  const green = vcpMarket({ market: { ok: true, symbols: { SPY: { close: 680, ema: 640, above: true } } } });
  assert.equal(green.tone, "green");
  assert.match(green.detail, /SPY 680\.00 > 10-mo EMA 640\.00/);
  const red = vcpMarket({ market: { ok: false, symbols: { QQQ: { close: 500, ema: 520, above: false } } } });
  assert.equal(red.tone, "red");
  assert.match(red.detail, /Half size/);
  assert.equal(vcpMarket({}).tone, "unknown");
});

test("money never shows a zero or a bad number", () => {
  assert.equal(money(0), "");
  assert.equal(money("x"), "");
  assert.equal(money(1234.5), "1,234.50");
  assert.equal(money(0.12345), "0.1235");
});

test("the VCP list opens its chart on D or W and switches with {vcp, timeframe}", () => {
  assert.equal(chartTimeframeKey(meta({})), "D");
  assert.equal(chartTimeframeKey(meta({}, { timeframe: "Weekly" })), "W");
  assert.deepEqual(timeframeRequest(meta({}), "Weekly"), { vcp: true, timeframe: "Weekly" });
});

test("the chart draws the base, each contraction with its depth, entry, stop, targets and exit", () => {
  const payload = { ok: true, symbol: "NEAR", vcp: { Daily: setup(), Weekly: null } };
  const overlay = buildVcpOverlay(payload, DAY, dailyBars(), { symbol: "near" });
  assert.equal(overlay.timeframe, "Daily");
  const roles = overlay.segments.map((segment) => segment.role);
  assert.deepEqual(roles, ["contraction-1", "contraction-2", "contraction-3", "pivot", "stop", "target-2r", "target-20", "exit"]);
  assert.deepEqual(overlay.segments.slice(0, 3).map((segment) => segment.caption), ["-14.0%", "-6.1%", "-4.0%"]);
  const pivot = overlay.segments.find((segment) => segment.role === "pivot");
  assert.equal(pivot.endTime, null, "the entry line runs to the price axis");
  assert.equal(pivot.startLabel, "Entry > 97.90 (pivot)");
  assert.equal(overlay.fills.length, 1, "the base is shaded");
  assert.equal(overlay.markers.filter((marker) => marker.kind === "touch").length, 6);
  const titles = overlay.labels.map((label) => label.title);
  assert.ok(titles.some((title) => /VCP Near pivot · entry 97\.90/.test(title)), titles.join(" | "));
  assert.ok(titles.includes("VCP stop 90.06"));
  assert.ok(titles.includes("VCP exit < 50-day 92.40"));
  assert.ok(overlay.labels.every((label) => label.key.startsWith("vcp-")));
});

test("a breakout candle is ringed; a failed one in red", () => {
  const broke = buildVcpOverlay({ ok: true, symbol: "X", vcp: { Daily: setup({ status: "breakout", breakoutPeriod: "2026-12-04" }) } }, DAY, dailyBars());
  const ring = broke.markers.find((marker) => marker.kind === "breakout");
  assert.ok(ring, "breakout ring drawn");
  assert.equal(ring.price, 97.89);
  const failed = buildVcpOverlay({ ok: true, symbol: "X", vcp: { Daily: setup({ status: "failed", breakoutPeriod: "2026-12-04" }) } }, DAY, dailyBars());
  assert.equal(failed.markers.find((marker) => marker.kind === "breakout").color, "#f87171");
});

test("nothing is drawn for another ticker, a Monthly or intraday chart, or no setup", () => {
  const payload = { ok: true, symbol: "NEAR", vcp: { Daily: setup(), Weekly: null } };
  assert.equal(buildVcpOverlay(payload, DAY, dailyBars(), { symbol: "AAPL" }).segments.length, 0, "stale read after a switch");
  assert.equal(buildVcpOverlay(payload, 5, dailyBars()).segments.length, 0, "5m chart");
  assert.equal(buildVcpOverlay(payload, 43200, dailyBars()).segments.length, 0, "Monthly chart");
  assert.equal(buildVcpOverlay(payload, WEEK, dailyBars()).segments.length, 0, "no weekly setup");
  assert.equal(buildVcpOverlay({ ok: false }, DAY, dailyBars()).segments.length, 0);
  assert.equal(buildVcpOverlay(payload, DAY, []).segments.length, 0, "no bars yet");
});

test("mergeOverlays joins the breakout pattern and the VCP plan", () => {
  const merged = mergeOverlays(
    { timeframe: "Daily", segments: [{ role: "resistance" }], labels: [{ key: "chart-pattern-a" }], fills: [], markers: [] },
    null,
    { timeframe: "Daily", segments: [{ role: "pivot" }], labels: [{ key: "vcp-pivot" }], fills: [{}], markers: [{}] },
  );
  assert.equal(merged.timeframe, "Daily");
  assert.deepEqual(merged.segments.map((segment) => segment.role), ["resistance", "pivot"]);
  assert.equal(merged.labels.length, 2);
  assert.equal(merged.fills.length, 1);
  assert.equal(merged.markers.length, 1);
});
