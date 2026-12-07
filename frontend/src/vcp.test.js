import assert from "node:assert/strict";
import test from "node:test";

import { chartAggregationBucketTime } from "./chartAggregation.js";
import { chartTimeframeKey, timeframeRequest } from "./monthlyBreakout.js";
import {
  VCP_LISTS_URL, VCP_TIMEFRAMES, VCP_TIMEFRAME_URL, buildVcpOverlay, chooseActiveList, isVcpList, isVcpListName,
  longTermViewState, mergeOverlays, money, pickerLists, storedListChoice, vcpAsOfLabel, vcpChartTimeframe,
  vcpEmpty, vcpFromLists, vcpMarket, vcpNote, vcpRows, vcpScopeLine,
  VCP_GROUP_INFO, VCP_GROUP_ORDER, vcpActiveGroup, vcpCard, vcpFilter, vcpGroupOf, vcpGroups, vcpNextChoice,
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

// ---------------------------------------------------------------------------
// the list moved to Long Term (2026-12-06, "Move it to long term and use our
// watchlist tickers"; off the MomX picker: "Yes, move it")
// ---------------------------------------------------------------------------

const LISTS = [
  { name: "Mag7", count: 10 },
  { name: "Watchlist", count: 370 },
  { name: "Monthly Bull Breakout", breakout: "up", count: 4 },
  meta({ DAL: setup() }, { count: 1, asOf: "2026-12-04T21:15:00+00:00", builtAt: "2026-12-04T21:20:00+00:00" }),
];

test("the MomX picker never offers the VCP list, by flag or by name", () => {
  assert.deepEqual(pickerLists(LISTS).map((item) => item.name), ["Mag7", "Watchlist", "Monthly Bull Breakout"]);
  assert.deepEqual(pickerLists([{ name: "vcp weekly" }, { name: "VCP Daily" }, { name: "Watchlist" }]).map((i) => i.name), ["Watchlist"]);
  assert.deepEqual(pickerLists(null), []);
  assert.deepEqual(pickerLists([null, { name: "Mag7" }]).map((i) => i.name), ["Mag7"]);
});

test("VCP list names are recognised in any case; other lists are not", () => {
  for (const name of ["VCP Daily", "VCP Weekly", "vcp daily", " VCP  Weekly "]) assert.equal(isVcpListName(name), true, name);
  for (const name of ["VCP", "VCP Monthly", "My VCP Daily", "Watchlist", "", null, undefined]) assert.equal(isVcpListName(name), false, String(name));
});

test("a saved MomX choice on a VCP list opens the Watchlist", () => {
  assert.equal(storedListChoice("VCP Daily"), "Watchlist");
  assert.equal(storedListChoice("VCP Weekly"), "Watchlist");
  assert.equal(storedListChoice("Mag7"), "Mag7");
  assert.equal(storedListChoice(null), null);
});

test("the MomX board's list: on screen, saved, server active; any VCP choice falls back to the Watchlist", () => {
  const items = pickerLists(LISTS);
  assert.equal(chooseActiveList({ current: "Mag7", stored: "Watchlist", items }), "Mag7");
  assert.equal(chooseActiveList({ current: null, stored: "Monthly Bull Breakout", active: "Mag7", items }), "Monthly Bull Breakout");
  assert.equal(chooseActiveList({ current: "VCP Daily", stored: "Mag7", items }), "Watchlist");
  assert.equal(chooseActiveList({ stored: "VCP Weekly", active: "Mag7", items }), "Watchlist");
  assert.equal(chooseActiveList({ active: "VCP Daily", items }), "Watchlist", "the server's active VCP list too");
  assert.equal(chooseActiveList({ stored: "Gone", active: "Mag7", items }), "Mag7");
  assert.equal(chooseActiveList({ stored: "Gone", items }), "Mag7", "else the first list");
  // No Watchlist on the server: the first list, never a VCP list.
  assert.equal(chooseActiveList({ stored: "VCP Daily", items: [{ name: "Mag7" }] }), "Mag7");
  assert.equal(chooseActiveList({ items: [] }), null);
});

test("Long Term reads the VCP entry, its chart, the Watchlist size and the as-of time from the lists reply", () => {
  const view = vcpFromLists({ lists: LISTS });
  assert.equal(view.meta.name, "VCP Daily");
  assert.equal(view.timeframe, "Daily");
  assert.equal(view.watchlistCount, 370);
  assert.equal(view.asOf, "2026-12-04T21:15:00+00:00", "the newest bar time, not the build time");
  const noBars = vcpFromLists({ lists: [{ ...LISTS[3], asOf: null }] });
  assert.equal(noBars.asOf, "2026-12-04T21:20:00+00:00", "build time when there is no bar time");
  assert.equal(noBars.watchlistCount, null);
  const none = vcpFromLists({ lists: LISTS.slice(0, 3) });
  assert.deepEqual(none, { meta: null, timeframe: null, watchlistCount: 370, asOf: null });
  assert.deepEqual(vcpFromLists(null), { meta: null, timeframe: null, watchlistCount: null, asOf: null });
  assert.equal(vcpFromLists({ lists: [meta({}, { timeframe: "Weekly" })] }).timeframe, "Weekly");
});

test("a VCP ticker opens the list's own chart; the switch posts {vcp, timeframe}", () => {
  assert.equal(vcpChartTimeframe(meta({})), "D");
  assert.equal(vcpChartTimeframe(meta({}, { timeframe: "Weekly" })), "W");
  assert.equal(vcpChartTimeframe(null), "D");
  assert.deepEqual(VCP_TIMEFRAMES, ["Daily", "Weekly"]);
  assert.equal(VCP_LISTS_URL, "/api/momx-scanner/lists");
  assert.equal(VCP_TIMEFRAME_URL, "/api/momx-scanner/ema-timeframe");
  assert.deepEqual(timeframeRequest(meta({}, { timeframe: "Weekly" }), "Daily"), { vcp: true, timeframe: "Daily" });
});

test("the scope line names the Watchlist and its size", () => {
  assert.equal(vcpScopeLine(370), "Scans your Watchlist (370 tickers)");
  assert.equal(vcpScopeLine(null), "Scans your Watchlist");
  assert.equal(vcpScopeLine(0), "Scans your Watchlist");
});

test("the as-of time reads in ET with the day", () => {
  assert.equal(vcpAsOfLabel("2026-12-04T21:15:00+00:00"), "Fri Dec 4 4:15 PM ET");
  assert.equal(vcpAsOfLabel(""), "");
  assert.equal(vcpAsOfLabel("junk"), "");
  assert.equal(vcpAsOfLabel(null), "");
});

test("Long Term shows one view at a time: MOS table, Peter or VCP", () => {
  assert.deepEqual(longTermViewState("vcp"), { peter: false, vcp: true });
  assert.deepEqual(longTermViewState("peter"), { peter: true, vcp: false });
  assert.deepEqual(longTermViewState("mos"), { peter: false, vcp: false });
});

// ---- chips and cards ("do it like this in vcp", 2026-12-06) -----------------

function stageRows() {
  return vcpRows(meta({
    FORM: setup({ status: "forming", distancePct: -8.2 }),
    LIVE: setup({ status: "breakout-live", distancePct: 1.2, breakoutPeriod: "2026-12-04" }),
    SHAPE: setup({ status: "near", trendOk: false, distancePct: -3 }),
    DONE: setup({ status: "breakout", distancePct: 3.7, breakoutPeriod: "2026-12-03" }),
    FAILS: setup({ status: "failed", trendOk: false, distancePct: -4.5, breakoutPeriod: "2026-11-20" }),
    NEAR: setup({ status: "near", distancePct: -2.1 }),
    TEST: setup({ status: "testing", distancePct: 0.4 }), // testing = closed above the pivot (momx/vcp.py)
  }));
}

test("chips: the order and the Rule #1 tones (green, blue, amber, purple, red, grey)", () => {
  assert.deepEqual([...VCP_GROUP_ORDER], ["breakout", "near", "forming", "shape", "failed", "none"]);
  assert.deepEqual(VCP_GROUP_ORDER.map((key) => VCP_GROUP_INFO[key].label), ["BREAKOUT", "NEAR PIVOT", "FORMING", "SHAPE ONLY", "FAILED", "No setup"]);
  assert.deepEqual(VCP_GROUP_ORDER.map((key) => VCP_GROUP_INFO[key].tone), ["buy", "leaps", "wait", "setup", "avoid", "muted"]);
});

test("a row's chip: FAILED beats everything, then a failing trend template makes it SHAPE ONLY", () => {
  const byName = Object.fromEntries(stageRows().map((row) => [row.symbol, vcpGroupOf(row)]));
  assert.deepEqual(byName, { FORM: "forming", LIVE: "breakout", SHAPE: "shape", DONE: "breakout", FAILS: "failed", NEAR: "near", TEST: "near" });
  assert.equal(vcpGroupOf({ status: "failed", trendOk: true }), "failed");
  assert.equal(vcpGroupOf({ status: "breakout", trendOk: false }), "shape");
  assert.equal(vcpGroupOf(null), null);
});

test("counts per chip, and No setup = Watchlist size minus the setups, never below 0", () => {
  const rows = stageRows();
  assert.deepEqual(vcpGroups(rows, 370).counts, { breakout: 2, near: 2, forming: 1, shape: 1, failed: 1, none: 363 });
  assert.equal(vcpGroups(rows, 5).counts.none, 0, "a Watchlist smaller than the list is 0, not negative");
  assert.equal(vcpGroups(rows, null).counts.none, 0, "unknown Watchlist size is 0");
  assert.equal(vcpGroups(rows, 370).setups, 7);
  assert.deepEqual(vcpGroups(null, 10).counts, { breakout: 0, near: 0, forming: 0, shape: 0, failed: 0, none: 10 });
});

test("every setup sorted breakout, near pivot, forming, shape only, failed; server order kept inside a chip", () => {
  const grouped = vcpGroups(stageRows(), 370);
  assert.deepEqual(grouped.sorted.map((row) => row.symbol), ["LIVE", "DONE", "NEAR", "TEST", "FORM", "SHAPE", "FAILS"]);
  assert.deepEqual(vcpFilter(grouped, null).map((row) => row.symbol), grouped.sorted.map((row) => row.symbol));
  assert.deepEqual(vcpFilter(grouped, "near").map((row) => row.symbol), ["NEAR", "TEST"]);
  assert.deepEqual(vcpFilter(grouped, "shape").map((row) => row.symbol), ["SHAPE"]);
  assert.deepEqual(vcpFilter(grouped, "none"), [], "No setup has no cards");
  assert.deepEqual(vcpFilter(grouped, "bogus").length, 7, "an unknown chip shows all");
  assert.deepEqual(vcpFilter(null, "near"), []);
});

test("tapping a chip filters, the same chip again shows all, and a Daily / Weekly switch resets it", () => {
  const choice = vcpNextChoice(null, "near", "Daily");
  assert.deepEqual(choice, { group: "near", timeframe: "Daily" });
  assert.equal(vcpActiveGroup(choice, "Daily"), "near");
  assert.equal(vcpNextChoice("near", "near", "Daily"), null, "tap again: all");
  assert.deepEqual(vcpNextChoice("near", "failed", "Daily"), { group: "failed", timeframe: "Daily" });
  assert.equal(vcpActiveGroup(choice, "Weekly"), null, "chosen on Daily, the Weekly list shows all");
  assert.equal(vcpActiveGroup(null, "Daily"), null);
  assert.equal(vcpActiveGroup({ group: "nope", timeframe: "Daily" }, "Daily"), null);
});

test("a card says what the old table said: pill, entry/stop, targets, exit, pullbacks, volume, RS", () => {
  const rows = Object.fromEntries(stageRows().map((row) => [row.symbol, row]));
  const near = vcpCard(rows.NEAR, "Daily");
  assert.equal(near.tone, "leaps");
  assert.equal(near.pill, "NEAR PIVOT 2.1% away");
  assert.equal(near.tf, "D");
  assert.equal(near.price, "$96.00");
  assert.equal(near.entry, "Entry $97.90 · Stop $90.06 (−8.0%)");
  assert.equal(near.targets, "2R $113.58 · +20% $117.48");
  assert.equal(near.exit, "Exit close < 50-day $92.40");
  assert.equal(near.base, "Pivot $97.89 · 3 pullbacks 14.0 → 6.1 → 4.0% · 39-day base");
  assert.equal(near.volume, "Volume dry 0.62× · breakout needs 1.4M · RS 88");
  assert.equal(vcpCard(rows.DONE, "Daily").pill, "BREAKOUT Dec 3 · +3.7% above pivot");
  assert.equal(vcpCard(rows.LIVE, "Daily").pill, "BREAKOUT (LIVE) · +1.2% above pivot");
  assert.equal(vcpCard(rows.FORM, "Daily").pill, "FORMING 8.2% away");
  assert.equal(vcpCard(rows.SHAPE, "Daily").pill, "SHAPE ONLY · near pivot 3.0% away");
  assert.equal(vcpCard(rows.SHAPE, "Daily").tone, "setup");
  assert.equal(vcpCard(rows.FAILS, "Daily").pill, "FAILED Nov 20 · 4.5% below pivot");
  assert.equal(vcpCard(rows.FAILS, "Daily").tone, "avoid");
  assert.equal(vcpCard(rows.NEAR, "Weekly").tf, "W");
});

test("a card keeps the table's distance to the pivot: testing and breakout rows say how far ABOVE it they closed", () => {
  const rows = Object.fromEntries(stageRows().map((row) => [row.symbol, row]));
  // A trend-passing testing row is not dressed up as one still below the pivot.
  assert.equal(vcpCard(rows.TEST, "Daily").pill, "NEAR PIVOT · testing +0.4%");
  assert.notEqual(vcpCard(rows.TEST, "Daily").pill, vcpCard(rows.NEAR, "Daily").pill.replace(/ 2\.1% away$/, ""));
  const [shapeTest, aapl, extended, flat, blank] = vcpRows(meta({
    WRBY: setup({ status: "testing", trendOk: false, distancePct: 0.6 }),
    AAPL: setup({ status: "testing", distancePct: 0.8 }),
    NVDA: setup({ status: "breakout", distancePct: 6.2, extended: true, breakoutPeriod: "2026-12-03" }),
    ZERO: setup({ status: "breakout-live", distancePct: 0 }),
    NODIST: setup({ status: "breakout", distancePct: null, breakoutPeriod: "2026-12-03" }),
  }));
  assert.equal(vcpCard(shapeTest, "Daily").pill, "SHAPE ONLY · testing pivot +0.6%");
  assert.equal(vcpCard(aapl, "Daily").pill, "NEAR PIVOT · testing +0.8%");
  assert.equal(vcpCard(extended, "Daily").pill, "BREAKOUT Dec 3 · +6.2% above pivot · extended");
  assert.equal(vcpCard(flat, "Daily").pill, "BREAKOUT (LIVE) · +0.0% above pivot");
  assert.equal(vcpCard(blank, "Daily").pill, "BREAKOUT Dec 3", "no distance from the server: nothing made up");
  assert.doesNotMatch(JSON.stringify([shapeTest, aapl, extended, flat, blank].map((row) => vcpCard(row, "Daily"))), /NaN|undefined/);
});

test("a card leaves out what the data does not have, never shows $0 or NaN", () => {
  const [row] = vcpRows(meta({ X: setup({ rs: null, volumeRatio: null, breakoutVolume: null, stopPct: null, exitMa: null, target20: null }) }));
  const card = vcpCard(row, "Weekly");
  assert.equal(card.entry, "Entry $97.90 · Stop $90.06");
  assert.equal(card.targets, "2R $113.58");
  assert.equal(card.exit, "");
  assert.equal(card.volume, "");
  assert.doesNotMatch(JSON.stringify(card), /NaN|\$0\b|undefined/);
  const [named] = vcpRows(meta({ Y: setup({ name: " Delta Air Lines ", exitMaLabel: "10-week" }) }, { timeframe: "Weekly" }));
  assert.equal(named.name, "Delta Air Lines");
  assert.equal(vcpCard(named, "Weekly").exit, "Exit close < 10-week $92.40");
});
