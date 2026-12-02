// Webull P&L journal (2026-12-02, his "I want journal like Webull"): words and numbers for the Bot page's
// P&L card, from the engine's `journal` (momx/webull_pnl.py: Webull's own filled orders, first in first out,
// fees off, an unsold expired option a full loss on its expiry day). Days are ET "YYYY-MM-DD" strings and
// are never moved by the browser's zone.
import { webullSigned } from "./webullPractice.js";

export const PNL_RANGES = [["1D", "1D"], ["5D", "5D"], ["1M", "1M"], ["3M", "3M"], ["YTD", "YTD"], ["ALL", "All"]];
export const PNL_DEFAULT_RANGE = "5D";
// 2026-12-02 (his "Journal and pnl it will be different tab see the Webull"): two tabs, as in Webull's app.
export const PNL_TABS = [["pnl", "P&L"], ["journal", "Journal"]];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const CLASS_WORDS = { options: "Options", stocks: "Stocks" };

const num = (v) => (v === null || v === undefined || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const round2 = (n) => Math.round(n * 100) / 100;
const tone = (n) => (Math.round(n * 100) > 0 ? "is-up" : Math.round(n * 100) < 0 ? "is-down" : "");
const days = (acct) => (Array.isArray(acct?.days) ? acct.days : []);
const trades = (acct) => (Array.isArray(acct?.trades) ? acct.trades : []);

const toDate = (day) => { const [y, m, d] = String(day).split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const fromDate = (date) => date.toISOString().slice(0, 10);
const weekday = (day) => toDate(day).getUTCDay();
const addDays = (day, n) => { const d = toDate(day); d.setUTCDate(d.getUTCDate() + n); return fromDate(d); };
const shortDay = (day) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(day || "")); return m ? `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}` : ""; };
const clock = (stamp) => { const m = /T(\d{2}):(\d{2})/.exec(String(stamp || "")); return m ? `${Number(m[1]) % 12 || 12}:${m[2]}` : ""; };

function monthsBack(day, n) {
  const [y, m, d] = day.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1 - n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, last));
  return fromDate(first);
}

/** The first day of a range ("" = from the start). 5D = the last five weekdays up to today. */
export function rangeStart(range, today) {
  if (range === "1D") return today;
  if (range === "5D") {
    let day = today, count = 0;
    for (;;) {
      if (weekday(day) % 6 !== 0) count += 1;
      if (count === 5) return day;
      day = addDays(day, -1);
    }
  }
  if (range === "1M") return monthsBack(today, 1);
  if (range === "3M") return monthsBack(today, 3);
  if (range === "YTD") return `${today.slice(0, 4)}-01-01`;
  return "";
}

const inRange = (day, start, today) => day >= start && day <= today;

/** The overview: P&L, P&L % (on what the account had before the range), fees, by asset class, and the trend. */
export function pnlOverview(acct, range, today, accountValue) {
  const start = rangeStart(range, today);
  const list = days(acct).filter((d) => inRange(String(d?.day || ""), start, today));
  const pl = round2(list.reduce((s, d) => s + (num(d.pl) || 0), 0));
  const fees = round2(list.reduce((s, d) => s + (num(d.fees) || 0), 0));
  const classes = new Map();
  for (const d of list) for (const [k, v] of Object.entries(d.byClass || {})) classes.set(k, (classes.get(k) || 0) + (num(v) || 0));
  const value = num(accountValue);
  const before = value !== null ? value - pl : null;
  const pct = before && before > 0 ? (pl / before) * 100 : null;
  const pctText = pct === null ? "" : `${pct > 0.004 ? "+" : pct < -0.004 ? "−" : ""}${Math.abs(pct).toFixed(2)}%`;
  // the trend: every weekday from the range's first day (All: the first trading day) to today
  const byDay = new Map(list.map((d) => [d.day, num(d.pl) || 0]));
  const first = start || (list[0]?.day ?? today);
  const trend = [];
  let cum = 0;
  for (let day = first; day <= today; day = addDays(day, 1)) {
    if (weekday(day) % 6 === 0) continue;
    const dayPl = round2(byDay.get(day) || 0);
    cum = round2(cum + dayPl);
    trend.push({ day, label: shortDay(day), pl: dayPl, cum });
  }
  return {
    pl, money: webullSigned(pl), tone: tone(pl), pct: pctText, fees: webullSigned(fees).replace("+", ""),
    byClass: [...classes.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map(([key, v]) => ({ key, label: CLASS_WORDS[key] || key, money: webullSigned(round2(v)), tone: tone(v) })),
    title: `Last ${PNL_RANGES.find(([k]) => k === range)?.[1] || range} trend`, trend,
  };
}

/** "YYYY-MM" n months later (n may be negative). */
export function shiftMonth(month, n) {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return fromDate(d).slice(0, 7);
}

/** The calendar opens on the latest month with P&L (today's month when there is none). */
export function pnlDefaultMonth(acct, today) {
  const last = days(acct).map((d) => String(d?.day || "")).filter((d) => d && d <= today).sort().at(-1);
  return (last || today).slice(0, 7);
}

/** One month, Sunday first: weeks of 7 cells {key, date, pl, money, tone, isToday}; empty cells have key "". */
export function pnlCalendar(acct, month, today) {
  const byDay = new Map(days(acct).map((d) => [String(d?.day || ""), num(d.pl) || 0]));
  const [y, m] = month.split("-").map(Number);
  const count = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const blank = { key: "", date: null, pl: null, money: "", tone: "", isToday: false };
  const cells = Array.from({ length: weekday(`${month}-01`) }, () => ({ ...blank }));
  let total = 0, won = 0, lost = 0;
  for (let d = 1; d <= count; d += 1) {
    const key = `${month}-${String(d).padStart(2, "0")}`;
    const pl = byDay.has(key) ? round2(byDay.get(key)) : null;
    if (pl !== null) {
      total += pl;
      if (Math.round(pl * 100) > 0) won += 1;
      else if (Math.round(pl * 100) < 0) lost += 1;
    }
    cells.push({ key, date: d, pl, money: pl === null ? "" : webullSigned(pl), tone: pl === null ? "" : tone(pl), isToday: key === today });
  }
  while (cells.length % 7) cells.push({ ...blank });
  const weeks = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  total = round2(total);
  // 2026-12-02 ("I want weekly column also"): rows of Mon-Fri plus the week's total (weekend P&L still counts in it).
  // A row with no weekday of this month and no P&L (a month starting on Saturday) is left out.
  const rows = weeks.map((week) => {
    const has = week.filter((c) => c.pl !== null);
    const pl = has.length ? round2(has.reduce((sum, c) => sum + c.pl, 0)) : null;
    return { key: week.find((c) => c.key)?.key || "", days: week.slice(1, 6),
      week: { pl, money: pl === null ? "" : webullSigned(pl), tone: pl === null ? "" : tone(pl) } };
  }).filter((r) => r.days.some((d) => d.date) || r.week.pl !== null);
  return { month, label: `${MONTH_NAMES[m - 1]} ${y}`, weeks, rows, columns: ["Mo", "Tu", "We", "Th", "Fr", "Week"],
    total: webullSigned(total), tone: tone(total), won, lost, weekdays: WEEKDAYS };
}

/** Symbol scorecard over the range: symbols traded, win rate, winners / losers / break-even, P&L per symbol. */
export function pnlScorecard(acct, range, today) {
  const start = rangeStart(range, today);
  const per = new Map();
  for (const d of days(acct)) {
    if (!inRange(String(d?.day || ""), start, today)) continue;
    for (const [k, v] of Object.entries(d.byTicker || {})) per.set(k, (per.get(k) || 0) + (num(v) || 0));
  }
  const counts = new Map();
  for (const t of trades(acct)) if (inRange(String(t?.day || ""), start, today)) counts.set(t.ticker, (counts.get(t.ticker) || 0) + 1);
  const rows = [...per.entries()].map(([ticker, v]) => ({ ticker, pl: round2(v) })).sort((a, b) => b.pl - a.pl || (a.ticker < b.ticker ? -1 : 1));
  const top = Math.max(0, ...rows.map((r) => Math.abs(r.pl)));
  const winners = rows.filter((r) => Math.round(r.pl * 100) > 0).length;
  const losers = rows.filter((r) => Math.round(r.pl * 100) < 0).length;
  return {
    symbols: rows.length, winners, losers, even: rows.length - winners - losers,
    winRate: rows.length ? `${Math.round((winners / rows.length) * 100)}%` : "–",
    rows: rows.map((r) => ({ ...r, money: webullSigned(r.pl), tone: tone(r.pl), trades: counts.get(r.ticker) || 0, bar: top ? Math.abs(r.pl) / top : 0 })),
  };
}

const sideWord = (kind) => (kind === "PUT" ? "Put" : kind === "CALL" ? "Call" : "Shares");
const price = (n) => { const v = num(n); return v === null ? "–" : String(round2(v)); };

function tradeRow(t, i) {
  const stock = t.kind === "STOCK";
  const qty = num(t.qty) || 0;
  const expired = t.how === "Expired";
  const pl = num(t.pl) || 0;
  const pct = num(t.pct);
  const fees = num(t.fees) || 0;
  const start = clock(t.openedAt), end = clock(t.closedAt);
  return {
    key: `${t.contract}-${t.openedAt}-${i}`,
    title: `${t.ticker} · ${sideWord(t.kind)}`,
    contract: stock ? `${qty} share${qty === 1 ? "" : "s"}`
      : [`${price(t.strike)} ${sideWord(t.kind)}`, t.expiry ? `exp ${shortDay(t.expiry)}` : "", `${qty} contract${qty === 1 ? "" : "s"}`].filter(Boolean).join(" · "),
    when: expired ? `${shortDay(t.openedAt)}, ${start} ET · expired` : `${shortDay(t.openedAt)}, ${start}${end ? ` → ${end}` : ""} ET`,
    money: webullSigned(pl),
    pct: pct === null ? "" : `${pct > 0 ? "+" : pct < 0 ? "−" : ""}${Math.round(Math.abs(pct))}%`,
    tone: tone(pl),
    reason: [`Bought ${price(t.paid)}`, expired ? "expired worthless" : `sold ${price(t.sold)}`, fees ? `fees ${webullSigned(fees).replace("+", "")}` : ""]
      .filter(Boolean).join(" · "),
  };
}

/** Finished trades in the range by the day they ended, newest first, each day with its total. */
export function pnlTradeDays(acct, range, today) {
  const start = rangeStart(range, today);
  const byDay = new Map();
  for (const t of trades(acct)) {
    const day = String(t?.day || "");
    if (!day || !inRange(day, start, today)) continue;
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(t);
  }
  const plOf = new Map(days(acct).map((d) => [String(d?.day || ""), num(d.pl)]));
  return [...byDay.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1)).map(([day, list]) => {
    const total = plOf.get(day) ?? round2(list.reduce((s, t) => s + (num(t.pl) || 0), 0));
    return { day, label: `${WEEKDAYS[weekday(day)]}, ${shortDay(day)}`, total: webullSigned(total), tone: tone(total), rows: list.map(tradeRow) };
  });
}

/** The accounts the P&L card can show (2026-12-02, "In margin why I see cash account details?"): the chosen one
 *  only for Cash / Margin; either for Both / Off. */
export function pnlAccountChoices(mode) {
  return mode === "cash" || mode === "margin" ? [mode] : ["cash", "margin"];
}

/** Which account the journal opens on: the one chart trades go to (Margin for Both / Off). */
export function pnlAccountKey(mode) {
  return mode === "cash" ? "cash" : "margin";
}

/** The Journal tab's summary over the range: finished trades, won, lost, win rate by trade, best and worst trade. */
export function pnlJournalSummary(acct, range, today) {
  const start = rangeStart(range, today);
  const list = trades(acct).filter((t) => inRange(String(t?.day || ""), start, today));
  const won = list.filter((t) => Math.round((num(t.pl) || 0) * 100) > 0).length;
  const lost = list.filter((t) => Math.round((num(t.pl) || 0) * 100) < 0).length;
  const ranked = [...list].sort((a, b) => (num(b.pl) || 0) - (num(a.pl) || 0));
  const name = (t) => (t ? `${t.ticker} ${webullSigned(num(t.pl) || 0)}` : "–");
  return {
    trades: list.length, won, lost, winRate: list.length ? `${Math.round((won / list.length) * 100)}%` : "–",
    best: list.length ? name(ranked[0]) : "–", worst: list.length ? name(ranked.at(-1)) : "–",
  };
}
