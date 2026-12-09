// The Bot page's Webull account Detail (2026-12-08, his "I want detail like Webull in our Webull bot", with
// Webull's Individual Margin detail screens): Net Account Value, Open P&L and Day's P&L, the account value line over
// 5D / 1M / 3M / 6M / YTD / 1Y / All, and the Asset Allocation (cash, option, stocks, other derivatives) and Total
// Market Value (long, short) rings. Pure, so it is tested without a browser.
//
// Webull's API gives no account-value history, so the line is walked back from today's value: yesterday's close is
// today's value less today's Day's P&L (exact, Webull's own number); each day before steps back by that day's P&L
// from the Webull journal (filled orders, first in first out). Price moves of positions held overnight and money
// paid in or out are not in the journal, so those earlier points are estimates and say so.

export const DETAIL_RANGES = [["5D", "5D"], ["1M", "1M"], ["3M", "3M"], ["6M", "6M"], ["YTD", "YTD"], ["1Y", "1Y"], ["ALL", "All"]];
export const DETAIL_DEFAULT_RANGE = "5D";

const num = (v) => (v === null || v === undefined || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const round2 = (n) => Math.round(n * 100) / 100;
const toDate = (day) => { const [y, m, d] = String(day).split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const fromDate = (date) => date.toISOString().slice(0, 10);
const addDays = (day, n) => { const d = toDate(day); d.setUTCDate(d.getUTCDate() + n); return fromDate(d); };
const isWeekday = (day) => toDate(day).getUTCDay() % 6 !== 0;
const validDay = (day) => /^\d{4}-\d{2}-\d{2}$/.test(String(day || ""));

function monthsBack(day, n) {
  const [y, m, d] = day.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1 - n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, last));
  return fromDate(first);
}

/** The first day a range shows; "" = from the journal's start. 5D = the last five weekdays up to today. */
export function detailRangeStart(range, today) {
  if (!validDay(today)) return "";
  if (range === "5D") {
    let day = today, count = 0;
    for (let i = 0; i < 14; i += 1) {
      if (isWeekday(day)) count += 1;
      if (count === 5) return day;
      day = addDays(day, -1);
    }
    return day;
  }
  if (range === "1M") return monthsBack(today, 1);
  if (range === "3M") return monthsBack(today, 3);
  if (range === "6M") return monthsBack(today, 6);
  if (range === "YTD") return `${today.slice(0, 4)}-01-01`;
  if (range === "1Y") return monthsBack(today, 12);
  return "";
}

/**
 * The account value at each weekday's close from the range's start to today: [{day, value, estimated}], plus
 * first/last/high/low and the change over the range. `journal` is that account's Webull journal ({days, since}).
 * The line never starts before the journal does (nothing is known before it). Empty without today's value.
 */
export function accountValueSeries(account, journal, range, today) {
  const value = num(account?.value);
  if (value === null || !validDay(today)) return { points: [], first: null, last: null, high: null, low: null, change: null, changePct: null, estimated: false };
  const pl = new Map((Array.isArray(journal?.days) ? journal.days : []).map((d) => [String(d?.day || ""), num(d?.pl) || 0]));
  const since = validDay(journal?.since) ? String(journal.since).slice(0, 10)
    : [...pl.keys()].filter(validDay).sort()[0] || today;
  let start = detailRangeStart(range, today);
  if (!start || start < since) start = since;
  // walk back weekday by weekday from today
  const points = [{ day: today, value: round2(value), estimated: false }];
  const dayPl = num(account?.dayPl);
  let close = value, later = today, first = true;
  for (let day = addDays(today, -1), guard = 0; day >= start && guard < 800; day = addDays(day, -1), guard += 1) {
    if (!isWeekday(day)) continue;
    // the close before `later` = the close of `later` less what `later` made
    close -= first ? (dayPl ?? (pl.get(later) || 0)) : (pl.get(later) || 0);
    points.unshift({ day, value: round2(close), estimated: !(first && dayPl !== null) });
    first = false;
    later = day;
  }
  const values = points.map((p) => p.value);
  const firstValue = values[0], lastValue = values[values.length - 1];
  const change = round2(lastValue - firstValue);
  return {
    points, first: firstValue, last: lastValue, high: Math.max(...values), low: Math.min(...values),
    change, changePct: firstValue > 0 ? round2((change / firstValue) * 100) : null,
    estimated: points.some((p) => p.estimated),
  };
}

/** The value line as SVG points in a width x height box (a single day draws flat across). */
export function valueLinePath(points, width, height, pad = 6) {
  const list = Array.isArray(points) ? points : [];
  if (!list.length) return "";
  const values = list.map((p) => p.value);
  const hi = Math.max(...values), lo = Math.min(...values);
  const span = hi - lo || 1;
  const y = (v) => (hi === lo ? height / 2 : pad + (1 - (v - lo) / span) * (height - pad * 2));
  if (list.length === 1) return `0,${y(values[0]).toFixed(1)} ${width},${y(values[0]).toFixed(1)}`;
  return list.map((p, i) => `${((i / (list.length - 1)) * width).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
}

const OCC = /^([A-Z.]+)\s*\d{6}[CP]\d{8}$/;

/**
 * Webull's Asset Allocation: Cash, Option, Stocks, Other Derivatives (dollars and share of the whole), and Total
 * Market Value: Long and Short. Options are told by their OCC symbol; a negative value is a short position.
 */
export function accountAllocation(account) {
  const positions = Array.isArray(account?.positions) ? account.positions : [];
  let option = 0, stocks = 0, long = 0, short = 0;
  for (const p of positions) {
    const v = num(p?.value);
    if (v === null) continue;
    if (OCC.test(String(p?.symbol || "").toUpperCase())) option += v; else stocks += v;
    if (v >= 0) long += v; else short += -v;
  }
  const cash = num(account?.cash) ?? 0;
  const parts = [
    { key: "cash", label: "Cash", value: round2(cash), color: "#4fd1a5" },
    { key: "option", label: "Option", value: round2(option), color: "#3b82f6" },
    { key: "stocks", label: "Stocks", value: round2(stocks), color: "#f5a524" },
    { key: "other", label: "Other Derivatives", value: 0, color: "#f97316" },
  ];
  const sides = [
    { key: "long", label: "Long", value: round2(long), color: "#4fd1a5" },
    { key: "short", label: "Short", value: round2(short), color: "#ff4d6d" },
  ];
  return { allocation: withShares(parts), market: withShares(sides) };
}

function withShares(parts) {
  const total = parts.reduce((s, p) => s + Math.max(0, p.value), 0);
  return parts.map((p) => ({ ...p, share: total > 0 ? Math.max(0, p.value) / total : 0 }));
}

/** Ring segments for the shares: [{key, color, dash, offset}] on a circle of circumference `circ` (SVG stroke-dash). */
export function ringSegments(parts, circ) {
  let at = 0;
  return (Array.isArray(parts) ? parts : []).filter((p) => p.share > 0).map((p) => {
    const len = p.share * circ;
    const seg = { key: p.key, color: p.color, dash: `${len.toFixed(2)} ${(circ - len).toFixed(2)}`, offset: (-at).toFixed(2) };
    at += len;
    return seg;
  });
}

export const money = (v) => {
  const n = num(v);
  if (n === null) return "–";
  return `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

/** "12/04/2026" as Webull writes its chart dates. */
export const usDay = (day) => (validDay(day) ? `${day.slice(5, 7)}/${day.slice(8, 10)}/${day.slice(0, 4)}` : "");
