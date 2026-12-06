import assert from "node:assert/strict";
import test from "node:test";

import { chartAggregationBucketTime } from "./chartAggregation.js";
import { chartTimeframeKey, timeframeRequest } from "./monthlyBreakout.js";
import {
  VCP_SNAPSHOT_URL, buildVcpOverlay, closeHourET, isVcpList, lastCloseDate, mergeOverlays, money, vcpCounts, vcpEmpty, vcpMarket,
  vcpNote, vcpRows, vcpSavedEntries, vcpSavedStatus,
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

// ---------------------------------------------------------------------------
// the saved scan (scripts/vcp_snapshot.py, 2026-12-06)
// ---------------------------------------------------------------------------

// The file as the script writes it: the worker's two list entries.
function snapshot(overrides = {}) {
  const entry = (tf, setups) => ({
    name: `VCP ${tf}`, count: Object.values(setups).filter((s) => s.trendOk).length, builtIn: true, derived: true,
    vcp: true, saved: true, timeframe: tf, timeframes: ["Daily", "Weekly"], vcpSetups: setups,
    market: { ok: false, symbols: { SPY: { close: 728.08, ema: 730.75, above: false, period: "2026-12" } } },
  });
  return {
    savedAt: "2026-12-06T13:09:45+00:00",
    periods: { Monthly: "2026-12", Weekly: "2026-11-30", Daily: "2026-12-04" },
    watchlistCount: 370,
    lists: [
      entry("Daily", { DAL: setup(), WRBY: setup({ trendOk: false, status: "testing" }) }),
      entry("Weekly", { RTX: setup({ trendOk: false, timeframe: "Weekly" }) }),
    ],
    ...overrides,
  };
}

// 2026-12 is EST (UTC-5).
const et = (iso) => Date.parse(`${iso}-05:00`);

test("the saved scan is a static file next to index.html", () => {
  assert.equal(VCP_SNAPSHOT_URL, "/vcp-snapshot.json");
});

test("the saved scan offers its Daily and Weekly entries while the scanner has no VCP list", () => {
  const lists = [{ name: "Mag7" }, { name: "Watchlist" }, { name: "Monthly Bull Breakout", breakout: "up" }];
  const entries = vcpSavedEntries(snapshot(), lists);
  assert.deepEqual(entries.map((e) => [e.name, e.timeframe, e.count]), [["VCP Daily", "Daily", 1], ["VCP Weekly", "Weekly", 0]]);
  for (const e of entries) {
    assert.equal(e.saved, true);
    assert.equal(isVcpList(e), true);
    assert.equal(e.savedAt, "2026-12-06T13:09:45+00:00");
    assert.equal(e.periods.Daily, "2026-12-04");
    assert.deepEqual(e.timeframes, ["Daily", "Weekly"]);
  }
  // The panel's own helpers read a saved entry exactly like a live one.
  assert.deepEqual(vcpRows(entries[0]).map((r) => [r.symbol, r.trendOk]), [["DAL", true], ["WRBY", false]]);
  assert.equal(vcpMarket(entries[0]).title, "Market filter: RED");
});

test("the saved scan is never offered once the scanner serves VCP itself", () => {
  const lists = [{ name: "Mag7" }, { name: "VCP Daily", vcp: true, timeframe: "Daily", vcpSetups: {} }];
  assert.deepEqual(vcpSavedEntries(snapshot(), lists), []);
});

test("a missing, broken or foreign file offers nothing", () => {
  assert.deepEqual(vcpSavedEntries(null, []), []);
  assert.deepEqual(vcpSavedEntries("<!doctype html>", []), []);
  assert.deepEqual(vcpSavedEntries({ lists: "nope" }, []), []);
  const junk = { lists: [null, { name: "VCP Monthly", vcp: true, timeframe: "Monthly", vcpSetups: {} },
    { name: "VCP Daily", vcp: true, timeframe: "Daily" }, { name: 7, vcp: true, timeframe: "Daily", vcpSetups: {} }] };
  assert.deepEqual(vcpSavedEntries(junk, []), []);
});

test("a saved scan with only one chart offers only that chart, once", () => {
  const doc = snapshot();
  doc.lists = [doc.lists[0], { ...doc.lists[0], count: 9 }];
  const entries = vcpSavedEntries(doc, []);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].count, 1);
  assert.deepEqual(entries[0].timeframes, ["Daily"]);
});

test("the last close is the last weekday 4 PM ET that has passed", () => {
  assert.equal(lastCloseDate(et("2026-12-05T12:00:00")), "2026-12-04"); // Saturday -> Friday
  assert.equal(lastCloseDate(et("2026-12-06T08:00:00")), "2026-12-04"); // Sunday -> Friday
  assert.equal(lastCloseDate(et("2026-12-07T01:00:00")), "2026-12-04"); // Monday before the open
  assert.equal(lastCloseDate(et("2026-12-07T15:59:00")), "2026-12-04"); // Monday, a minute before the close
  assert.equal(lastCloseDate(et("2026-12-07T16:00:00")), "2026-12-07"); // Monday at the close
  assert.equal(lastCloseDate(et("2026-12-08T09:30:00")), "2026-12-07"); // Tuesday morning
  assert.equal(lastCloseDate(et("2026-12-06T23:30:00")), "2026-12-04"); // Sunday night (UTC is Monday)
});

test("the saved scan says what it is and turns amber once older than the last close", () => {
  const entry = vcpSavedEntries(snapshot(), [])[0];
  const weekend = vcpSavedStatus(entry, et("2026-12-06T09:00:00"));
  assert.equal(weekend.stale, false);
  assert.equal(weekend.short, "saved scan · Fri close");
  assert.equal(weekend.title, "Saved scan — bars to Fri Dec 4 close, saved Sun Dec 6 8:09 AM ET");
  assert.match(weekend.detail, /has not loaded the VCP list yet/);
  assert.match(weekend.detail, /takes its place by itself once the scanner restarts/);
  // Monday during the session: Friday's close is still the last close.
  assert.equal(vcpSavedStatus(entry, et("2026-12-07T11:00:00")).stale, false);
  const old = vcpSavedStatus(entry, et("2026-12-07T16:30:00"));
  assert.equal(old.stale, true);
  assert.equal(old.short, "saved scan · Fri close (old)");
  assert.match(old.title, /^Saved scan, older than the last close — bars to Fri Dec 4 close/);
});

test("a saved scan without dates still reads cleanly", () => {
  const status = vcpSavedStatus({ periods: {}, savedAt: null }, et("2026-12-06T09:00:00"));
  assert.equal(status.stale, false);
  assert.equal(status.short, "saved scan · date unknown");
  assert.equal(status.title, "Saved scan — bar date unknown");
});

test("NYSE holidays are not closes: Christmas, New Year's Day and Good Friday are skipped", async () => {
  const { isUsEquityHolidayDate } = await import("./chartFutureTime.js");
  assert.equal(isUsEquityHolidayDate("2026-12-25"), true);
  assert.equal(isUsEquityHolidayDate("2026-11-26"), true); // Thanksgiving
  assert.equal(isUsEquityHolidayDate("2026-12-24"), false);
  assert.equal(isUsEquityHolidayDate("not a date"), false);
  assert.equal(lastCloseDate(et("2026-12-25T17:00:00")), "2026-12-24"); // Christmas (Friday) evening
  assert.equal(lastCloseDate(et("2026-12-28T10:00:00")), "2026-12-24"); // the Monday after, before the close
  assert.equal(lastCloseDate(Date.parse("2027-01-01T17:00:00-05:00")), "2026-12-31"); // New Year's Day
  assert.equal(lastCloseDate(Date.parse("2027-03-26T18:00:00-04:00")), "2027-03-25"); // Good Friday 2027 (EDT)
  // A scan from Christmas Eve's close is not "old" on Christmas Day.
  const entry = vcpSavedEntries(snapshot({ periods: { Daily: "2026-12-24" }, savedAt: "2026-12-24T22:00:00+00:00" }), [])[0];
  assert.equal(vcpSavedStatus(entry, et("2026-12-25T18:00:00")).stale, false);
  assert.equal(vcpSavedStatus(entry, et("2026-12-28T16:30:00")).stale, true);
});

test("a scan saved during the session says mid-session, and is old once that day closes", () => {
  // Monday 11:05 AM ET: the Monday bar is still being filled.
  const entry = vcpSavedEntries(snapshot({ periods: { Daily: "2026-12-07" }, savedAt: "2026-12-07T16:05:00+00:00" }), [])[0];
  const during = vcpSavedStatus(entry, et("2026-12-07T15:00:00"));
  assert.equal(during.partial, true);
  assert.equal(during.stale, false);
  assert.equal(during.short, "saved scan · Mon mid-session");
  assert.equal(during.title, "Saved scan — bars to Mon Dec 7 mid-session, saved Mon Dec 7 11:05 AM ET");
  const after = vcpSavedStatus(entry, et("2026-12-07T16:30:00"));
  assert.equal(after.stale, true);
  assert.equal(after.short, "saved scan · Mon mid-session (old)");
  // Saved at 4:10 PM ET: the free bars are ~15 minutes behind, still filling.
  const late = vcpSavedEntries(snapshot({ periods: { Daily: "2026-12-07" }, savedAt: "2026-12-07T21:10:00+00:00" }), [])[0];
  assert.equal(vcpSavedStatus(late, et("2026-12-07T21:00:00")).partial, true);
  // Saved at 4:20 PM ET: that is the close.
  const closed = vcpSavedEntries(snapshot({ periods: { Daily: "2026-12-07" }, savedAt: "2026-12-07T21:20:00+00:00" }), [])[0];
  const status = vcpSavedStatus(closed, et("2026-12-07T21:30:00"));
  assert.equal(status.partial, false);
  assert.equal(status.stale, false);
  assert.equal(status.short, "saved scan · Mon close");
  // The weekend scan of Friday's bars is a close, not mid-session.
  assert.equal(vcpSavedStatus(vcpSavedEntries(snapshot(), [])[0], et("2026-12-06T09:00:00")).partial, false);
});

test("a malformed bar date is treated as unknown, not compared as text", () => {
  const entry = vcpSavedEntries(snapshot({ periods: { Daily: "Dec 4" } }), [])[0];
  const status = vcpSavedStatus(entry, et("2026-12-09T17:00:00"));
  assert.equal(status.stale, false);
  assert.equal(status.short, "saved scan · date unknown");
});

test("half-days close at 1 PM: a scan saved that afternoon is the close, not mid-session", () => {
  assert.equal(closeHourET("2026-11-27"), 13); // the day after Thanksgiving
  assert.equal(closeHourET("2026-12-24"), 13); // Christmas Eve, a Thursday
  assert.equal(closeHourET("2027-07-02"), 16); // July 3 2027 is a Saturday: no half-day
  assert.equal(closeHourET("2026-07-03"), 16); // July 3 2026 is the observed July 4 holiday
  assert.equal(closeHourET("2026-12-04"), 16);
  assert.equal(closeHourET("junk"), 16);
  assert.equal(lastCloseDate(et("2026-11-27T13:30:00")), "2026-11-27");
  assert.equal(lastCloseDate(et("2026-11-27T12:30:00")), "2026-11-25"); // Thanksgiving skipped
  // Saved at 2 PM ET on the day after Thanksgiving: the final bar.
  const friday = vcpSavedEntries(snapshot({ periods: { Daily: "2026-11-27" }, savedAt: "2026-11-27T19:00:00+00:00" }), [])[0];
  for (const at of ["2026-11-27T15:00:00", "2026-11-27T17:00:00", "2026-11-28T10:00:00", "2026-11-30T09:00:00"]) {
    const status = vcpSavedStatus(friday, et(at));
    assert.equal(status.partial, false, at);
    assert.equal(status.stale, false, at);
    assert.equal(status.short, "saved scan · Fri close", at);
  }
  assert.equal(vcpSavedStatus(friday, et("2026-11-30T16:30:00")).stale, true);
  // Christmas Eve 2:30 PM ET: fresh through Christmas and the weekend.
  const eve = vcpSavedEntries(snapshot({ periods: { Daily: "2026-12-24" }, savedAt: "2026-12-24T19:30:00+00:00" }), [])[0];
  assert.equal(vcpSavedStatus(eve, et("2026-12-25T12:00:00")).stale, false);
  assert.equal(vcpSavedStatus(eve, et("2026-12-27T12:00:00")).short, "saved scan · Thu close");
  // Saved at 12:30 PM on a half-day: still being filled.
  const noon = vcpSavedEntries(snapshot({ periods: { Daily: "2026-11-27" }, savedAt: "2026-11-27T17:30:00+00:00" }), [])[0];
  assert.equal(vcpSavedStatus(noon, et("2026-11-27T12:45:00")).partial, true);
});
