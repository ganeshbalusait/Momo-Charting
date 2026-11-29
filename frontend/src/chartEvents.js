// News and earnings icons under the chart's candles (2026-11-28, Ganesh, from a TradingView screenshot: "Can we
// do like this ... news, earnings and news popup with AI?" -> "Build it, don't need Dividend").
//
// This file is the logic: which candle each icon sits under, and what the two popups say. The server side is
// chart_events.py (GET /api/chart-events) and agents/headline_digest.py (GET /api/ai/headlines).

const EASTERN_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
const EASTERN_OFFSET = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", timeZoneName: "longOffset" });
const DAY_LABEL = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
const DAY_LABEL_YEAR = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year: "numeric" });

const DAILY_TIMEFRAMES = new Set(["D", "W", "M"]);
const DAY_SECONDS = 86400;

export function eventsUrl(symbol) {
  const ticker = String(symbol || "").trim().toUpperCase();
  return ticker ? `/api/chart-events?symbol=${encodeURIComponent(ticker)}` : "";
}

export function headlinesUrl(symbol) {
  const ticker = String(symbol || "").trim().toUpperCase();
  return ticker ? `/api/ai/headlines?symbol=${encodeURIComponent(ticker)}` : "";
}

// When to ask the server again (2026-11-29). A load that failed used to be given up on (a wrong answer) or
// left for five minutes (no answer), so one bad moment (the server restarting, a weak phone signal) left a
// chart with its on/off chip and no icons. Now a failure is retried in 4 s, 8 s, 16 s ... up to a minute, and a
// good load is refreshed every minute, so a new headline's icon shows up about a minute after the news does.
export const EVENTS_REFRESH_MS = 60000;
const EVENTS_PENDING_MS = 2500;
const EVENTS_PENDING_TRIES = 6;
export function nextLoadDelay({ ok = false, failures = 0, pending = false, pendingTries = 0 } = {}) {
  if (!ok) return Math.min(EVENTS_REFRESH_MS, 4000 * 2 ** Math.max(Math.min(Number(failures) || 1, 10) - 1, 0));
  return pending && pendingTries < EVENTS_PENDING_TRIES ? EVENTS_PENDING_MS : EVENTS_REFRESH_MS;
}

// What the icons are drawn from, as one string: a refresh that brings the same thing changes nothing on screen.
export function eventsSignature(body) {
  const news = (Array.isArray(body?.news) ? body.news : []).map((item) => `${item?.publishedAt}|${item?.tone || ""}|${item?.headline}`).join("\n");
  return `${news}\n#${JSON.stringify(body?.earnings || [])}#${body?.earningsPending ? 1 : 0}`;
}

// The New York calendar day of a moment, as YYYY-MM-DD ("" when it is not a date).
export function easternDay(value) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? EASTERN_DAY.format(date) : "";
}

const utcDaySeconds = (day) => Math.floor(Date.parse(`${day}T00:00:00Z`) / 1000);

// Midnight in New York at the start of a calendar day, as epoch seconds.
function easternMidnightSeconds(day) {
  const noonUtc = new Date(`${day}T12:00:00Z`);
  const offset = EASTERN_OFFSET.formatToParts(noonUtc).find((part) => part.type === "timeZoneName")?.value || "GMT-05:00";
  const match = /GMT([+-])(\d{2}):(\d{2})/.exec(offset);
  const minutes = match ? (match[1] === "-" ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3])) : -300;
  return utcDaySeconds(day) - minutes * 60;
}

// Trading days from one calendar day to a later one, weekends skipped (holidays are not known here, so the icon
// for a report weeks ahead can sit a candle off until the day arrives).
export function businessDaysAfter(fromDay, toDay) {
  const start = utcDaySeconds(fromDay);
  const end = utcDaySeconds(toDay);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return 0;
  let count = 0;
  for (let at = start + DAY_SECONDS; at < end; at += DAY_SECONDS) {
    const weekday = new Date(at * 1000).getUTCDay();
    if (weekday !== 0 && weekday !== 6) count += 1;
  }
  // The target day itself, or the next trading day when it falls on a weekend.
  return count + 1;
}

// Index of the last bar whose time is at or before `seconds` (-1 when every bar is later).
function lastBarAtOrBefore(times, seconds) {
  let low = 0;
  let high = times.length - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (times[middle] <= seconds) { found = middle; low = middle + 1; } else high = middle - 1;
  }
  return found;
}

// The icons to draw: [{ kind, time, barsAhead, slot, ... }], oldest first.
//  - kind "news": count, days (the New York days whose headlines it stands for), stamps (those headlines'
//    publishedAt, oldest first), positive / negative (how many of them are good or bad news) and tone (which
//    way they lean).
//  - kind "earnings": report (the earnings row), upcoming.
//  - time: the candle the icon sits under. barsAhead > 0 puts it that many candles to the right of `time`
//    (the next report on a daily chart, in the empty space ahead of the last candle).
//  - slot: 0 for the icon nearest the dates, 1 for one stacked above it under the same candle.
//
// newsIcons "latest" (2026-11-29, Ganesh: "TradingView have only one icon with everything"; what the chart
// uses): one bolt on the latest candle that stands for every headline (latest: true, count = all of them, no
// days or stamps, so the popup lists everything newest first). "timed" (the two tries before it, kept for the
// day he wants them back): a bolt on the candle of each important headline's time.
export function chartEventMarkers({ news = [], earnings = [], bars = [], timeframe = "D", newsIcons = "timed" } = {}) {
  const times = [];
  for (const bar of Array.isArray(bars) ? bars : []) {
    const seconds = Number(bar?.time);
    if (Number.isFinite(seconds)) times.push(seconds);
  }
  if (!times.length) return [];
  const daily = DAILY_TIMEFRAMES.has(String(timeframe));
  const firstTime = times[0];
  const lastTime = times[times.length - 1];
  const byKey = new Map();

  const headlines = (Array.isArray(news) ? news : []).filter((item) => item?.headline && Number.isFinite(Date.parse(item.publishedAt)));
  if (newsIcons === "latest" && headlines.length) {
    byKey.set("news:latest", { kind: "news", latest: true, time: lastTime, barsAhead: 0, count: headlines.length, days: [], stamps: [], positive: 0, negative: 0 });
  }
  for (const item of newsIcons === "latest" ? [] : headlines) {
    const published = Date.parse(item?.publishedAt);
    // Only the news that matters gets a bolt (2026-11-29, Ganesh: "Too many icons"): clearly positive or
    // negative, a company press release, an 8-K. The server decides (chart_events.is_important); the other
    // headlines are in the popup's list.
    if (!Number.isFinite(published) || !item?.headline || item.important !== true) continue;
    const day = easternDay(published);
    // Daily and longer candles carry their date at midnight UTC, so the headline's New York day is matched as a
    // UTC date (to the end of that day, in case a feed stamps its daily candles a few hours in).
    const instant = daily ? utcDaySeconds(day) + DAY_SECONDS - 1 : Math.floor(published / 1000);
    const index = lastBarAtOrBefore(times, instant);
    if (index < 0) continue;
    const time = times[index];
    const key = `news:${time}`;
    const marker = byKey.get(key) || { kind: "news", time, barsAhead: 0, count: 0, days: [], stamps: [], positive: 0, negative: 0 };
    marker.count += 1;
    marker.stamps.push(item.publishedAt);
    if (item.tone === "positive") marker.positive += 1;
    else if (item.tone === "negative") marker.negative += 1;
    if (!marker.days.includes(day)) marker.days.push(day);
    byKey.set(key, marker);
  }

  for (const report of Array.isArray(earnings) ? earnings : []) {
    const day = String(report?.date || "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    let time = null;
    let barsAhead = 0;
    if (daily) {
      const dayStart = utcDaySeconds(day);
      const lastDay = new Date(lastTime * 1000).toISOString().slice(0, 10);
      if (dayStart < utcDaySeconds(new Date(firstTime * 1000).toISOString().slice(0, 10))) continue;
      if (day > lastDay && report.upcoming) {
        // Still to come: only a daily chart has one candle per trading day to count ahead with.
        if (String(timeframe) !== "D") continue;
        time = lastTime;
        barsAhead = businessDaysAfter(lastDay, day);
      } else {
        const index = lastBarAtOrBefore(times, dayStart + DAY_SECONDS - 1);
        if (index < 0) continue;
        time = times[index];
      }
    } else {
      const dayStart = easternMidnightSeconds(day);
      const dayEnd = dayStart + DAY_SECONDS;
      if (String(report.timingCode) === "amc") {
        const index = lastBarAtOrBefore(times, dayEnd - 1);
        if (index < 0 || times[index] < dayStart) continue;
        time = times[index];
      } else {
        const index = lastBarAtOrBefore(times, dayStart - 1) + 1;
        if (index >= times.length || times[index] >= dayEnd) continue;
        time = times[index];
      }
    }
    const key = `earnings:${time}:${barsAhead}`;
    if (!byKey.has(key)) byKey.set(key, { kind: "earnings", time, barsAhead, report, upcoming: report.upcoming === true });
  }

  const markers = [...byKey.values()].sort((a, b) => (a.time - b.time) || (a.barsAhead - b.barsAhead) || (a.kind === "earnings" ? -1 : 1));
  const used = new Map();
  for (const marker of markers) {
    const place = `${marker.time}:${marker.barsAhead}`;
    marker.slot = used.get(place) || 0;
    used.set(place, marker.slot + 1);
    if (marker.days) marker.days.sort();
    if (marker.stamps) marker.stamps.sort((a, b) => Date.parse(a) - Date.parse(b));
    if (marker.kind === "news") marker.tone = netTone(marker);
  }
  return markers;
}

// Where an icon is drawn along the chart: { x, pinned }. `x` is the middle of its candle (null: not on the
// chart). An icon whose candle is in view sits on it, kept fully inside; one whose candle is out of view is not
// drawn (x null), unless `pin`: the one news bolt always stays on screen, at the edge its candle went past
// (2026-11-29: scrolled back on a phone it was gone, and only the look-alike on/off chip was left to tap).
export function iconSpot(x, { minX = 0, width = 0, icon = 20, pin = false } = {}) {
  const low = minX + icon / 2;
  const high = width - icon / 2;
  const known = x !== null && x !== undefined && Number.isFinite(Number(x));
  if (known && x >= minX && x <= width) return { x: Math.min(Math.max(x, low), high), pinned: "" };
  if (!pin) return { x: null, pinned: "" };
  return known && x < minX ? { x: low, pinned: "left" } : { x: high, pinned: "right" };
}

// Positive / negative (2026-11-29, Ganesh: "news is bullish or bearish ... I mean news is positive or negative").
// Each headline arrives with tone "positive" | "negative" | "neutral" from the server (chart_events.tone_of).
export function toneCounts(items = []) {
  const counts = { positive: 0, negative: 0, neutral: 0 };
  for (const item of Array.isArray(items) ? items : []) {
    counts[item?.tone === "positive" || item?.tone === "negative" ? item.tone : "neutral"] += 1;
  }
  return counts;
}

// Which way a set of headlines leans. A tie is neutral.
export function netTone(counts) {
  const positive = Number(counts?.positive || 0);
  const negative = Number(counts?.negative || 0);
  return positive > negative ? "positive" : negative > positive ? "negative" : "neutral";
}

export function toneLabel(tone) {
  return tone === "positive" ? "Positive" : tone === "negative" ? "Negative" : "";
}

// "2 positive · 1 negative · 3 neutral" ("" for no headlines).
export function moodLine(items = []) {
  const counts = toneCounts(items);
  return ["positive", "negative", "neutral"].filter((tone) => counts[tone] > 0).map((tone) => `${counts[tone]} ${tone}`).join(" · ");
}

// Which icons to draw when some would sit on top of each other (a 5-minute chart of a busy ticker has a headline
// on most candles): [{ kind, slot, x }] -> [true | false]. Earnings icons always show; news icons show newest
// first where there is `gap` px of room in their row. Nothing is lost: the popup lists the whole day.
export function uncrowded(spots = [], gap = 24) {
  const shown = spots.map(() => false);
  const rows = new Map();
  const take = (index) => {
    const spot = spots[index];
    const row = rows.get(spot.slot) || [];
    row.push(spot.x);
    rows.set(spot.slot, row);
    shown[index] = true;
  };
  const placed = (spot) => spot && spot.x !== null && spot.x !== undefined && Number.isFinite(Number(spot.x));
  spots.forEach((spot, index) => { if (placed(spot) && spot.kind === "earnings") take(index); });
  const news = spots.map((spot, index) => index).filter((index) => placed(spots[index]) && spots[index].kind !== "earnings");
  news.sort((a, b) => spots[b].x - spots[a].x);
  for (const index of news) {
    const row = rows.get(spots[index].slot) || [];
    if (row.every((x) => Math.abs(x - spots[index].x) >= gap)) take(index);
  }
  return shown;
}

const dayLabel = (day, withYear = false) => {
  const seconds = utcDaySeconds(day);
  return Number.isFinite(seconds) ? (withYear ? DAY_LABEL_YEAR : DAY_LABEL).format(new Date(seconds * 1000)) : String(day || "");
};

// The popup's headline list: the tapped icon's day(s) first, then everything else, newest first inside each.
export function headlineGroups(news = [], days = []) {
  const items = (Array.isArray(news) ? news : [])
    .filter((item) => item?.headline && Number.isFinite(Date.parse(item.publishedAt)))
    .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
  if (!items.length) return [];
  const wanted = new Set(Array.isArray(days) ? days : []);
  const picked = items.filter((item) => wanted.has(easternDay(item.publishedAt)));
  if (!picked.length) return [{ title: "Latest headlines", items }];
  const rest = items.filter((item) => !wanted.has(easternDay(item.publishedAt)));
  const sorted = [...wanted].sort();
  const title = sorted.length === 1 ? dayLabel(sorted[0]) : `${dayLabel(sorted[0])} to ${dayLabel(sorted[sorted.length - 1])}`;
  return rest.length ? [{ title, items: picked }, { title: "More headlines", items: rest }] : [{ title, items: picked }];
}

// The popup's list as TradingView shows it: one run of headlines with no section titles. The tapped icon's
// own headlines come first (`stamps`: on a 5-minute chart, the stories of that candle), then the rest of its
// day(s), then everything else, newest first inside each.
export function headlineList(news = [], days = [], stamps = []) {
  const list = headlineGroups(news, days).flatMap((group) => group.items);
  const tapped = new Set(Array.isArray(stamps) ? stamps : []);
  if (!tapped.size) return list;
  return [...list.filter((item) => tapped.has(item.publishedAt)), ...list.filter((item) => !tapped.has(item.publishedAt))];
}

// A company's logo for the small round picture beside a headline (TradingView shows the tickers a story is
// about). A public image address by ticker; "" for anything that is not a plain stock symbol.
export function logoUrl(symbol) {
  const ticker = String(symbol || "").trim().toUpperCase();
  return /^[A-Z][A-Z0-9.-]{0,9}$/.test(ticker) ? `https://financialmodelingprep.com/image-stock/${ticker}.png` : "";
}

// "23:15 · Nov 28 · Stocktwits", in New York time (the same line TradingView shows).
const HEADLINE_STAMP = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23", month: "short", day: "numeric" });
export function headlineStamp(item) {
  const published = Date.parse(item?.publishedAt);
  if (!Number.isFinite(published)) return String(item?.source || "");
  const parts = Object.fromEntries(HEADLINE_STAMP.formatToParts(new Date(published)).map((part) => [part.type, part.value]));
  return [`${parts.hour}:${parts.minute}`, `${parts.month} ${parts.day}`, item?.source].filter(Boolean).join(" · ");
}

export function nextEarnings(earnings = []) {
  return (Array.isArray(earnings) ? earnings : []).find((row) => row?.upcoming === true) || null;
}

const money = (value) => {
  const amount = Number(value);
  const size = Math.abs(amount);
  if (size >= 1e9) return `$${(amount / 1e9).toFixed(2)}B`;
  if (size >= 1e6) return `$${(amount / 1e6).toFixed(1)}M`;
  return `$${amount.toFixed(0)}`;
};
const has = (value) => value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));

// The earnings card, as [label, value] rows.
export function earningsCardLines(report) {
  if (!report) return [];
  const lines = [["Date", dayLabel(report.date, true)]];
  if (report.timing) lines.push(["Time", report.timing]);
  if (has(report.epsActual)) {
    lines.push(["EPS", has(report.epsEstimate) ? `${Number(report.epsActual).toFixed(2)} vs ${Number(report.epsEstimate).toFixed(2)} expected` : Number(report.epsActual).toFixed(2)]);
    if (has(report.surprisePct)) {
      const surprise = Number(report.surprisePct);
      lines.push(["Surprise", `${surprise >= 0 ? "+" : ""}${surprise.toFixed(1)}% (${surprise > 0 ? "beat" : surprise < 0 ? "miss" : "in line"})`]);
    }
  } else if (has(report.epsEstimate)) lines.push(["EPS expected", Number(report.epsEstimate).toFixed(2)]);
  if (has(report.revenueActual)) {
    lines.push(["Revenue", has(report.revenueEstimate) ? `${money(report.revenueActual)} vs ${money(report.revenueEstimate)} expected` : money(report.revenueActual)]);
  } else if (has(report.revenueEstimate)) lines.push(["Revenue expected", money(report.revenueEstimate)]);
  return lines;
}

// One line for an icon's tooltip and screen-reader label.
export function markerLabel(marker, ticker = "") {
  if (!marker) return "";
  if (marker.latest) return `Latest ${ticker} headlines (${marker.count})`;
  if (marker.kind === "earnings") {
    const when = dayLabel(marker.report?.date, true);
    return marker.upcoming ? `${ticker} earnings expected ${when}` : `${ticker} earnings ${when}`;
  }
  const days = marker.days || [];
  const when = days.length > 1 ? `${dayLabel(days[0])} to ${dayLabel(days[days.length - 1])}` : dayLabel(days[0]);
  return `${marker.count} ${ticker} headline${marker.count === 1 ? "" : "s"}, ${when}`;
}
