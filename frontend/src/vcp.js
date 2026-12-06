// VCP list (momx/vcp.py) - the panel's table and the chart's plan.
//
// Ganesh 2026-12-05: "Can we build like this for VCP scanner?" then "Go" on
// the plan: a MomX list with each setup's status (forming -> near pivot ->
// testing -> breakout -> failed), the market filter, and on the chart the
// entry, stop, targets and exit. The server sends per list
//   {vcp: true, timeframe, timeframes, market, vcpSetups: {SYM: setup}}
// and on GET /api/momx-scanner/chart-pattern?symbol=X  {vcp: {Daily, Weekly}}.
import { chartPatternTimeframe, periodBucketTime } from "./chartPattern.js";
import { isUsEquityHolidayDate } from "./chartFutureTime.js";

export const VCP_STATUS = Object.freeze({
  "breakout-live": { label: "Breakout (live)", tone: "breakout" },
  breakout: { label: "Breakout", tone: "breakout" },
  testing: { label: "Testing pivot", tone: "testing" },
  near: { label: "Near pivot", tone: "near" },
  forming: { label: "Forming", tone: "forming" },
  failed: { label: "Failed", tone: "failed" },
});

export const VCP_COLORS = Object.freeze({
  pivot: "#22d3ee",
  stop: "#f87171",
  target: "#34d399",
  exit: "#fb923c",
  contraction: "#fbbf24",
  base: "#22d3ee",
});

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function isVcpList(meta) {
  return Boolean(meta && meta.vcp === true);
}

export function money(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return "";
  return number.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: number >= 1 ? 2 : 4 });
}

function shortDate(period) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(period || ""));
  return match ? `${MONTHS[Number(match[2]) - 1]} ${Number(match[3])}` : "";
}

function volume(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return "";
  if (number >= 1e9) return `${(number / 1e9).toFixed(1)}B`;
  if (number >= 1e6) return `${(number / 1e6).toFixed(1)}M`;
  if (number >= 1e3) return `${Math.round(number / 1e3)}K`;
  return String(Math.round(number));
}

// null / "" / undefined are "not known", never 0 (Number(null) is 0).
function num(value) {
  if (value === null || value === undefined || value === "") return Number.NaN;
  return Number(value);
}

function percent(value) {
  const number = num(value);
  if (!Number.isFinite(number)) return "";
  return `${number > 0 ? "+" : ""}${number.toFixed(1)}%`;
}

// One display row per setup, in the server's order (members, best first,
// then "shape only"). Every number is already rounded server-side.
export function vcpRows(meta) {
  const table = meta && meta.vcpSetups && typeof meta.vcpSetups === "object" ? meta.vcpSetups : {};
  const weekly = meta && meta.timeframe === "Weekly";
  return Object.entries(table).flatMap(([symbol, setup]) => {
    if (!setup || typeof setup !== "object" || !VCP_STATUS[setup.status]) return [];
    const status = VCP_STATUS[setup.status];
    const depths = (Array.isArray(setup.contractions) ? setup.contractions : [])
      .map((c) => Number(c && c.depthPct))
      .filter(Number.isFinite);
    const when = shortDate(setup.breakoutPeriod);
    const bars = Number(setup.baseBars);
    return [{
      symbol,
      status: setup.status,
      label: status.label + (when && setup.status !== "breakout-live" ? ` ${when}` : ""),
      tone: status.tone,
      trendOk: setup.trendOk === true,
      contractions: depths.map((d) => d.toFixed(1)).join(" → "),
      count: depths.length,
      base: Number.isFinite(bars) && bars > 0 ? `${bars}-${weekly ? "wk" : "day"} base` : "",
      pivot: money(setup.pivot),
      entry: money(setup.entry),
      close: money(setup.close),
      distance: percent(setup.distancePct),
      distanceValue: num(setup.distancePct),
      stop: money(setup.stop),
      stopPct: Number.isFinite(num(setup.stopPct)) ? `${num(setup.stopPct).toFixed(1)}%` : "",
      target2R: money(setup.target2R),
      target20: money(setup.target20),
      exit: setup.exitMa ? `close < ${setup.exitMaLabel || "50-day"} ${money(setup.exitMa)}` : "",
      dry: setup.volumeDry === true,
      volumeRatio: Number.isFinite(num(setup.volumeRatio)) ? `${num(setup.volumeRatio).toFixed(2)}×` : "",
      breakoutVolume: volume(setup.breakoutVolume),
      todayVolume: Number.isFinite(num(setup.todayVolumeRatio)) ? `${num(setup.todayVolumeRatio).toFixed(1)}×` : "",
      rs: Number.isFinite(num(setup.rs)) ? String(setup.rs) : "",
      extended: setup.extended === true,
      title: [
        `${symbol}: ${status.label}${setup.trendOk ? "" : " (shape only: trend template fails)"}`,
        depths.length ? `Contractions ${depths.map((d) => `${d.toFixed(1)}%`).join(", ")}` : "",
        setup.pivot ? `Buy only a close above ${money(setup.pivot)} on ${volume(setup.breakoutVolume) || "1.4× average"} volume` : "",
        setup.stop ? `Stop ${money(setup.stop)} · targets ${money(setup.target2R)} (2R) / ${money(setup.target20)} (+20%)` : "",
        setup.exitMa ? `Exit on the first close under the ${setup.exitMaLabel || "50-day"} (${money(setup.exitMa)})` : "",
      ].filter(Boolean).join("\n"),
    }];
  });
}

export function vcpCounts(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const members = list.filter((row) => row.trendOk);
  return {
    breakout: members.filter((row) => row.tone === "breakout").length,
    near: members.filter((row) => row.status === "near" || row.status === "testing").length,
    forming: members.filter((row) => row.status === "forming").length,
    shape: list.filter((row) => !row.trendOk).length,
  };
}

// The market filter badge: {tone: "green"|"red"|"unknown", title, detail}.
export function vcpMarket(meta) {
  const market = meta && meta.market && typeof meta.market === "object" ? meta.market : null;
  const symbols = market && market.symbols && typeof market.symbols === "object" ? market.symbols : {};
  const parts = Object.entries(symbols).map(([symbol, row]) => (
    `${symbol} ${money(row && row.close)} ${row && row.above ? ">" : "<"} 10-mo EMA ${money(row && row.ema)}`
  ));
  if (!market || !parts.length) {
    return { tone: "unknown", title: "Market filter: waiting for data", detail: "" };
  }
  return market.ok
    ? { tone: "green", title: "Market filter: GREEN", detail: `${parts.join(" · ")} — breakouts have the wind behind them.` }
    : { tone: "red", title: "Market filter: RED", detail: `${parts.join(" · ")} — breakouts fail more often. Half size, or wait.` };
}

export function vcpEmpty(meta) {
  const tf = meta && meta.timeframe === "Weekly" ? "weekly" : "daily";
  return `No ${tf} VCP setups on the Watchlist right now.`;
}

export function vcpNote(meta) {
  const weekly = meta && meta.timeframe === "Weekly";
  return weekly
    ? "Weekly VCP: above a rising 10 / 30 / 40-week average, 2–6 pullbacks each smaller than the last (last ≤ 15%), higher lows, volume drying up. Buy a weekly close above the pivot on ≥ 1.4× average volume. Exit on a close under the 10-week."
    : "Minervini trend template + VCP: above a rising 50 / 150 / 200-day, ≥ 30% off the 52-week low, ≤ 25% from the high; 2–6 pullbacks each smaller than the last (last ≤ 10%), higher lows, volume drying up. Buy a close above the pivot on ≥ 1.4× average volume; stop ≤ 8%; exit on a close under the 50-day. Not financial advice.";
}

// ---------------------------------------------------------------------------
// the saved scan (scripts/vcp_snapshot.py, 2026-12-06)
// ---------------------------------------------------------------------------
// Ganesh, away from the PC: "Vcp should see" / "I don't see it on app". The
// scanner worker on the PC was started before the VCP code and can only be
// restarted from an admin prompt there, so its lists have no VCP entry. The
// script runs the same refresh in its own process and writes the two entries,
// in the worker's own shape, to /vcp-snapshot.json. The panel offers them as a
// "saved scan" ONLY while the worker's lists have no VCP entry: once the
// worker serves VCP itself, the live list is the only one shown.

export const VCP_SNAPSHOT_URL = "/vcp-snapshot.json";

const TIMEFRAME_SET = new Set(["Daily", "Weekly"]);
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAY_MS = 86_400_000;

// The snapshot's Daily / Weekly entries, or [] while the scanner has VCP
// itself, or when the file is missing / not a snapshot (the preview server
// answers a missing file with index.html).
export function vcpSavedEntries(snapshot, lists) {
  if (Array.isArray(lists) && lists.some(isVcpList)) return [];
  const entries = snapshot && typeof snapshot === "object" && Array.isArray(snapshot.lists) ? snapshot.lists : [];
  const seen = new Set();
  return entries
    .filter((entry) => (
      entry && typeof entry === "object" && entry.vcp === true && typeof entry.name === "string"
      && TIMEFRAME_SET.has(entry.timeframe) && entry.vcpSetups && typeof entry.vcpSetups === "object"
      && !seen.has(entry.timeframe) && seen.add(entry.timeframe)
    ))
    .map((entry) => ({
      ...entry,
      saved: true,
      timeframes: ["Daily", "Weekly"].filter((tf) => entries.some((other) => other && other.vcp === true && other.timeframe === tf)),
      savedAt: typeof snapshot.savedAt === "string" ? snapshot.savedAt : null,
      periods: snapshot.periods && typeof snapshot.periods === "object" ? snapshot.periods : {},
    }));
}

function etParts(ms) {
  const parts = {};
  new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", hourCycle: "h23",
  }).formatToParts(new Date(ms)).forEach((part) => { parts[part.type] = Number(part.value); });
  return parts;
}

// NYSE half-days close at 1:00 PM ET: the day after Thanksgiving, and
// December 24 / July 3 when they are trading days.
export function closeHourET(ymd) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ""));
  if (!match) return 16;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  if (weekday === 0 || weekday === 6 || isUsEquityHolidayDate(ymd)) return 16;
  if ((month === 12 && day === 24) || (month === 7 && day === 3)) return 13;
  if (month === 11) {
    const firstThursday = 1 + ((4 - new Date(Date.UTC(year, 10, 1)).getUTCDay() + 7) % 7);
    if (day === firstThursday + 22) return 13; // Thanksgiving (4th Thursday) + 1
  }
  return 16;
}

// The day (YYYY-MM-DD) of the last session whose close (4:00 PM ET, 1:00 PM on
// a half-day) has passed: weekends and NYSE full-day holidays
// (chartFutureTime.js) are skipped.
export function lastCloseDate(nowMs) {
  const p = etParts(nowMs);
  let day = Date.UTC(p.year, p.month - 1, p.day);
  const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
  const closed = (ms) => [0, 6].includes(new Date(ms).getUTCDay()) || isUsEquityHolidayDate(iso(ms));
  if (closed(day) || p.hour < closeHourET(iso(day))) day -= DAY_MS;
  while (closed(day)) day -= DAY_MS;
  return iso(day);
}

// Alpaca's free bars run about 15 minutes behind: a daily bar read before
// 4:16 PM ET on its own day is still being filled.
const BAR_DELAY_MS = 16 * 60_000;

function dayLabel(period) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(period || ""));
  if (!match) return "";
  const weekday = WEEKDAYS[new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))).getUTCDay()];
  return `${weekday} ${shortDate(period)}`;
}

function savedLabel(iso) {
  const ms = Date.parse(String(iso || ""));
  if (!Number.isFinite(ms)) return "";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  }).format(new Date(ms)).replace(/,/g, "") + " ET";
}

// What the saved scan is and how old: {stale, partial, short, title, detail}.
// partial = saved while its last daily bar was still being filled (during the
// session): it says "mid-session", not "close", and is stale once that day
// closes. Otherwise stale = its last daily bar is older than the last close.
export function vcpSavedStatus(entry, nowMs = Date.now()) {
  const daily = entry && entry.periods && /^\d{4}-\d{2}-\d{2}$/.test(String(entry.periods.Daily || ""))
    ? String(entry.periods.Daily) : "";
  const bars = dayLabel(daily);
  const saved = savedLabel(entry && entry.savedAt);
  const savedMs = Date.parse(String((entry && entry.savedAt) || ""));
  const partial = Boolean(daily) && Number.isFinite(savedMs) && daily > lastCloseDate(savedMs - BAR_DELAY_MS);
  const last = lastCloseDate(nowMs);
  const stale = Boolean(daily) && (daily < last || (partial && daily <= last));
  const kind = partial ? "mid-session" : "close";
  const when = bars ? `bars to ${bars} ${kind}` : "bar date unknown";
  return {
    stale,
    partial,
    short: `saved scan · ${bars ? `${bars.split(" ")[0]} ${kind}` : "date unknown"}${stale ? " (old)" : ""}`,
    title: `${stale ? "Saved scan, older than the last close" : "Saved scan"} — ${when}${saved ? `, saved ${saved}` : ""}`,
    detail: "The scanner on the PC has not loaded the VCP list yet, so this is a scan saved with the same rules. "
      + "The live list takes its place by itself once the scanner restarts; the VCP plan on the chart comes with it.",
  };
}

// ---------------------------------------------------------------------------
// the chart
// ---------------------------------------------------------------------------

const EMPTY = Object.freeze({ timeframe: null, segments: [], labels: [], fills: [], markers: [] });

function onChart(times, period, chartMinutes) {
  const time = periodBucketTime(period, chartMinutes);
  return time != null && times.has(time) ? time : null;
}

// What the chart draws for a ticker's VCP on a Daily / Weekly chart: the base
// shaded, each contraction as a line with its depth, the pivot (entry), stop,
// targets and the exit average as price lines with axis tags, and the
// breakout candle ringed. Same shape as chartPattern.js's overlay so the
// chart's existing drawing code renders it.
export function buildVcpOverlay(payload, chartMinutes, chartBars, { symbol = "" } = {}) {
  const timeframe = chartPatternTimeframe(chartMinutes);
  if (!timeframe || timeframe === "Monthly" || !payload || payload.ok !== true) return { ...EMPTY };
  if (symbol && String(payload.symbol || "").toUpperCase() !== String(symbol).toUpperCase()) return { ...EMPTY };
  const setup = payload.vcp && payload.vcp[timeframe];
  if (!setup || typeof setup !== "object" || !VCP_STATUS[setup.status]) return { ...EMPTY, timeframe };
  const bars = Array.isArray(chartBars) ? chartBars : [];
  const times = new Set(bars.map((bar) => Number(bar.time)));
  const lastTime = bars.length ? Number(bars[bars.length - 1].time) : null;
  const baseTime = onChart(times, setup.baseStart, chartMinutes);
  if (baseTime == null || lastTime == null) return { ...EMPTY, timeframe };
  const letter = timeframe === "Weekly" ? "W" : "D";
  const segments = [];
  const markers = [];
  const labels = [];
  const fills = [];
  const contractions = Array.isArray(setup.contractions) ? setup.contractions : [];
  const highs = contractions.map((c) => Number(c.fromPrice)).filter(Number.isFinite);
  const lows = contractions.map((c) => Number(c.toPrice)).filter(Number.isFinite);
  if (highs.length && lows.length) {
    const top = Math.max(...highs);
    const bottom = Math.min(...lows);
    fills.push({
      points: [
        { time: baseTime, price: top },
        { time: lastTime, price: top },
        { time: lastTime, price: bottom },
        { time: baseTime, price: bottom },
      ],
      color: VCP_COLORS.base,
      opacity: 0.06,
      direction: "vcp",
    });
  }
  let lastContractionTime = baseTime;
  contractions.forEach((c, index) => {
    const from = onChart(times, c.from, chartMinutes);
    const to = onChart(times, c.to, chartMinutes);
    if (from == null || to == null || to <= from) return;
    lastContractionTime = from;
    segments.push({
      startTime: from,
      startPrice: Number(c.fromPrice),
      endTime: to,
      endPrice: Number(c.toPrice),
      color: VCP_COLORS.contraction,
      lineWidth: 1.5,
      dash: [],
      direction: "vcp",
      role: `contraction-${index + 1}`,
      caption: `-${Number(c.depthPct).toFixed(1)}%`,
      captionColor: VCP_COLORS.contraction,
      captionSide: "below",
    });
    markers.push({ time: from, price: Number(c.fromPrice), color: VCP_COLORS.contraction, kind: "touch", radius: 4 });
    markers.push({ time: to, price: Number(c.toPrice), color: VCP_COLORS.contraction, kind: "touch", radius: 4 });
  });
  const line = (price, color, role, startLabel, dash, startTime = lastContractionTime) => {
    const value = Number(price);
    if (!Number.isFinite(value) || value <= 0) return;
    segments.push({
      startTime, startPrice: value, endTime: null, endPrice: value,
      color, lineWidth: role === "pivot" ? 2 : 1.5, dash, direction: "vcp", role,
      startLabel, startLabelSide: role === "stop" ? "below" : "above",
    });
  };
  line(setup.pivot, VCP_COLORS.pivot, "pivot", `Entry > ${money(setup.entry)} (pivot)`, [6, 4], baseTime);
  line(setup.stop, VCP_COLORS.stop, "stop", `Stop ${money(setup.stop)}`, [4, 4]);
  line(setup.target2R, VCP_COLORS.target, "target-2r", `Target 2R ${money(setup.target2R)}`, [2, 4]);
  line(setup.target20, VCP_COLORS.target, "target-20", `Target +20% ${money(setup.target20)}`, [2, 4]);
  // The exit is a moving average, not a level: a short dash at today's value.
  const exitValue = Number(setup.exitMa);
  if (Number.isFinite(exitValue) && exitValue > 0) {
    const recent = bars.slice(-Math.min(10, bars.length));
    segments.push({
      startTime: Number(recent[0].time), startPrice: exitValue, endTime: null, endPrice: exitValue,
      color: VCP_COLORS.exit, lineWidth: 1.5, dash: [3, 3], direction: "vcp", role: "exit",
      startLabel: `Exit < ${setup.exitMaLabel || "50-day"}`, startLabelSide: "below",
    });
  }
  const breakoutTime = onChart(times, setup.breakoutPeriod, chartMinutes);
  if (breakoutTime != null) {
    markers.push({
      time: breakoutTime, price: Number(setup.pivot),
      color: setup.status === "failed" ? VCP_COLORS.stop : VCP_COLORS.target, kind: "breakout", radius: 10,
    });
  }
  const status = VCP_STATUS[setup.status].label;
  labels.push({ key: "vcp-pivot", price: Number(setup.pivot), color: VCP_COLORS.pivot, title: `${letter} VCP ${status} · entry ${money(setup.entry)}` });
  labels.push({ key: "vcp-stop", price: Number(setup.stop), color: VCP_COLORS.stop, title: `VCP stop ${money(setup.stop)}` });
  labels.push({ key: "vcp-target-2r", price: Number(setup.target2R), color: VCP_COLORS.target, title: `VCP 2R ${money(setup.target2R)}` });
  labels.push({ key: "vcp-target-20", price: Number(setup.target20), color: VCP_COLORS.target, title: `VCP +20% ${money(setup.target20)}` });
  if (Number.isFinite(exitValue) && exitValue > 0) {
    labels.push({ key: "vcp-exit", price: exitValue, color: VCP_COLORS.exit, title: `VCP exit < ${setup.exitMaLabel || "50-day"} ${money(exitValue)}` });
  }
  return { timeframe, segments, labels: labels.filter((l) => Number.isFinite(l.price) && l.price > 0), fills, markers };
}

// Two overlays (breakout pattern + VCP) as one, for the chart's one model.
export function mergeOverlays(...overlays) {
  const out = { timeframe: null, segments: [], labels: [], fills: [], markers: [] };
  overlays.forEach((overlay) => {
    if (!overlay) return;
    out.timeframe = out.timeframe || overlay.timeframe || null;
    out.segments.push(...(overlay.segments || []));
    out.labels.push(...(overlay.labels || []));
    out.fills.push(...(overlay.fills || []));
    out.markers.push(...(overlay.markers || []));
  });
  return out;
}
