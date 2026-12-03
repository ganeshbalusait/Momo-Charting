// ROI side on Auto (2026-11-26, Ganesh: "I have to choose call or puts or both, can we do automatic based on
// trend or scanner?" -> "Build it now"). Above today's open = Call, below = Put.
//
// Why this rule: of ten trend rules tried on the Mag7 back-test, it was the only one that pointed the right way in
// every sample (target reached 12.4% vs 10.5% Jul-Sep, 17.9% vs 14.7% Sep-Nov, 24.6% vs 16.6% on real option
// prices Nov 10-25). A small lean, not a proven edge. VWAP, the 9/21 EMA cross and the last 30 minutes netted to
// nothing; following the daily trend was worse than going against it.

// Inside this distance of the open the side is kept, so a price sitting on the open does not flip the lines.
export const AUTO_SIDE_BAND = 0.0005;

const OPEN_MINUTES = 9 * 60 + 30;

const EASTERN = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

function easternParts(date) {
  const parts = Object.fromEntries(EASTERN.formatToParts(date).map((part) => [part.type, part.value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

function sideOf(side) {
  return String(side || "").toUpperCase() === "PUT" ? "PUT" : "CALL";
}

// Today's regular-session open, or 0 when there is none yet (before 9:30 AM ET, a weekend, a holiday). An intraday
// chart gives it as the open of the candle that starts at 9:30 (up to 9:59 for a chart whose first candle starts
// late); a daily chart gives it as today's daily candle.
export function roiSessionOpen({ dailyBars = [], chartBars = [], now = new Date() } = {}) {
  const today = easternParts(now);
  if (today.minutes < OPEN_MINUTES) return 0;
  // Today's 9:30 as a clock time, worked out once, so the walk below compares plain numbers (this runs on every
  // price tick of every chart).
  const openAt = Math.floor(now.getTime() / 60000) * 60 - (today.minutes - OPEN_MINUTES) * 60;
  const intraday = Array.isArray(chartBars) ? chartBars : [];
  let first = null;
  for (let index = intraday.length - 1; index >= 0; index -= 1) {
    const bar = intraday[index];
    const seconds = Number(bar?.time);
    if (!Number.isFinite(seconds)) continue;
    if (seconds < openAt) break;
    // The earliest candle in the 9:30-9:59 window is the open.
    if (seconds < openAt + 30 * 60 && Number(bar.open) > 0) first = bar;
  }
  if (first) return Number(first.open);
  const daily = Array.isArray(dailyBars) ? dailyBars : [];
  for (let index = daily.length - 1; index >= 0; index -= 1) {
    const bar = daily[index];
    const seconds = Number(bar?.time);
    // A daily candle's time is midnight UTC of its date, so its date is read in UTC.
    const day = bar?.date ? String(bar.date).slice(0, 10)
      : Number.isFinite(seconds) ? new Date(seconds * 1000 + 12 * 3600 * 1000).toISOString().slice(0, 10) : "";
    if (!day) continue;
    if (day < today.day) break;
    if (day === today.day && Number(bar.open) > 0) return Number(bar.open);
  }
  return 0;
}

// ET minus UTC, in minutes, for the UTC day a time falls in (read at 12:00 UTC, after any 2 AM clock change), kept so
// the walk below formats a date only once per day it visits.
const ET_OFFSETS = new Map();
function etOffsetMinutes(seconds) {
  const utcDay = Math.floor(seconds / 86400);
  let offset = ET_OFFSETS.get(utcDay);
  if (offset === undefined) {
    offset = easternParts(new Date((utcDay * 86400 + 43200) * 1000)).minutes - 720;
    ET_OFFSETS.set(utcDay, offset);
  }
  return offset;
}
const dayNumber = (text) => Math.floor(Date.parse(`${text}T00:00:00Z`) / 86400000);
const dayText = (number) => new Date(number * 86400000).toISOString().slice(0, 10);

// The newest session's 9:30 open in one intraday tape: its earliest candle starting 9:30-9:59 ET on the newest day
// (up to today) that has one. { day (days since 1970), open }, or day -1. The walk goes back from the newest candle and
// stops once it is past that session's open, or more than LOOKBACK_DAYS back.
const LOOKBACK_DAYS = 10;
function tapeSessionOpen(tape, todayNumber) {
  const list = Array.isArray(tape) ? tape : [];
  let found = -1;
  let open = 0;
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const bar = list[index];
    const seconds = Number(bar?.time);
    if (!Number.isFinite(seconds)) continue;
    const local = Math.floor(seconds / 60) + etOffsetMinutes(seconds);
    const day = Math.floor(local / 1440);
    const minutes = local - day * 1440;
    if (found >= 0 && (day < found || minutes < OPEN_MINUTES)) break;      // walked past the session's open
    if (day < todayNumber - LOOKBACK_DAYS) break;
    if (day > todayNumber) continue;
    if (minutes >= OPEN_MINUTES && minutes < OPEN_MINUTES + 30 && Number(bar.open) > 0) {
      found = day;
      open = Number(bar.open);                                              // walking back: the earliest wins
    }
  }
  return { day: found, open };
}

// The open Auto compares with (2026-12-03, his "I clicked auto and ROI ... it says puts on my app but the web version
// says calls"): today's 9:30 open once there is one; before 9:30, on a weekend or a holiday, the LAST session's 9:30
// open. Before, there was no open then and Auto kept whatever side each browser had saved, so two screens disagreed.
// { open, day: "YYYY-MM-DD" of that session, today: true when it is today's }; open 0 when there is none.
// Where the open comes from, the same on every timeframe (the review of the same day: a 1h / 2h / 4h / daily chart has
// no 9:30 candle, and its daily candle can open at an overnight print): the minute tape (liveBars) first, then the
// 5-minute tape (fineBars), then the chart's own candles; the newest session wins, and on the same session the earlier
// tape in that order. The daily candle only when it is newer than every tape's session. Today's daily candle before
// 9:30 is skipped (its open is a premarket price).
export function roiAutoOpen({ liveBars = [], fineBars = [], chartBars = [], dailyBars = [], now = new Date() } = {}) {
  const clock = easternParts(now);
  const todayNumber = dayNumber(clock.day);
  const afterOpen = clock.minutes >= OPEN_MINUTES;
  let best = { day: -1, open: 0 };
  for (const tape of [liveBars, fineBars, chartBars]) {
    const found = tapeSessionOpen(tape, todayNumber);
    if (found.day > best.day) best = found;
  }
  const daily = Array.isArray(dailyBars) ? dailyBars : [];
  for (let index = daily.length - 1; index >= 0; index -= 1) {
    const bar = daily[index];
    const seconds = Number(bar?.time);
    // A daily candle's time is midnight UTC of its date, so its date is read in UTC.
    const text = bar?.date ? String(bar.date).slice(0, 10)
      : Number.isFinite(seconds) ? new Date(seconds * 1000 + 12 * 3600 * 1000).toISOString().slice(0, 10) : "";
    if (!text) continue;
    const day = dayNumber(text);
    if (!Number.isFinite(day) || day > todayNumber || (day === todayNumber && !afterOpen)) continue;
    if (Number(bar.open) > 0) {
      if (day > best.day) best = { day, open: Number(bar.open) };
      break;
    }
  }
  if (best.day < 0) return { open: 0, day: "", today: false };
  return { open: best.open, day: dayText(best.day), today: best.day === todayNumber };
}

// Changes at midnight ET and at 9:30 ET: App.jsx re-reads the open when it changes, so a screen left open overnight
// or over a weekend relabels "today's open" as the last session's.
export function roiAutoPhase(now = new Date()) {
  const clock = easternParts(now);
  return `${clock.day}|${clock.minutes >= OPEN_MINUTES ? "open" : "pre"}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY_TEXT = /^\d{4}-\d{2}-\d{2}$/;
function openName(openDay) {
  return DAY_TEXT.test(String(openDay || "")) ? "the last session's open" : "today's open";
}
function openDate(openDay) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(openDay || ""));
  return match ? ` (${MONTHS[Number(match[2]) - 1]} ${Number(match[3])})` : "";
}

// The side Auto wants, or null when it cannot say (no open yet, no price).
export function roiAutoSide({ spot = 0, open = 0, current = "" } = {}) {
  const price = Number(spot);
  const start = Number(open);
  if (!(price > 0) || !(start > 0)) return null;
  const edge = Math.round(start * AUTO_SIDE_BAND * 1e6) / 1e6;
  if (price - start >= edge - 1e-9) return "CALL";
  if (start - price >= edge - 1e-9) return "PUT";
  return current ? sideOf(current) : null;
}

// openDay: the session the open is from when it is not today's ("YYYY-MM-DD"); empty for today's.
export function roiAutoNote({ ticker = "", spot = 0, open = 0, openDay = "", side = "CALL" } = {}) {
  const name = sideOf(side) === "PUT" ? "Put" : "Call";
  const price = Number(spot);
  const start = Number(open);
  if (!(start > 0) || !(price > 0)) return `Auto: waiting for today's open (9:30 AM ET) · ${name} kept`;
  const which = openName(openDay);
  const when = openDate(openDay);
  const wanted = roiAutoSide({ spot: price, open: start });
  if (!wanted) return `Auto: ${name} · ${ticker} ${price.toFixed(2)} is right at ${which} ${start.toFixed(2)}${when}, side kept`;
  return `Auto: ${name} · ${ticker} ${price.toFixed(2)} is ${wanted === "CALL" ? "above" : "below"} ${which} ${start.toFixed(2)}${when}`;
}

// Which toolbar button is lit for a plan. 2026-12-03 (his "From chart remove both"): Call, Put or Auto; a plan saved
// with Both on draws its own side.
export function roiViewOf(plan) {
  if (!plan) return "";
  if (plan.auto === true) return "AUTO";
  return sideOf(plan.side);
}

// The phone's one button steps Call -> Put -> Auto.
export function roiNextView(view) {
  return view === "CALL" ? "PUT" : view === "PUT" ? "AUTO" : "CALL";
}
