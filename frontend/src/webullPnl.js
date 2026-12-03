// Webull P&L journal (2026-12-02, his "I want journal like Webull"): words and numbers for the Bot page's
// P&L card, from the engine's `journal` (momx/webull_pnl.py: Webull's own filled orders, first in first out,
// fees off, an unsold expired option a full loss on its expiry day). Days are ET "YYYY-MM-DD" strings and
// are never moved by the browser's zone.
import { webullSigned } from "./webullPractice.js";
import { deskMoney, deskShortMoney } from "./botDesk.js";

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

// 2026-12-03 (his "why I see Google also when I choose it from calendar like Dec 2nd ... or week show fix it"): a day
// or week picked on the calendar is the period the tables and the scorecard show. A week counts only the days of the
// month on screen, as its box on the calendar does. null when nothing is picked.
export function pnlPickPeriod(pick, month) {
  const key = String(pick?.key || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return null;
  if (pick.kind === "day") return { from: key, to: key, label: `${WEEKDAYS[weekday(key)]}, ${shortDay(key)}` };
  if (pick.kind !== "week") return null;
  const [y, m] = String(month || key.slice(0, 7)).split("-").map(Number);
  const first = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-01`;
  const last = fromDate(new Date(Date.UTC(y, m, 0)));
  const sunday = addDays(key, 6);
  const from = key < first ? first : key;
  const to = sunday > last ? last : sunday;
  return { from, to, label: `Week of ${shortDay(from)}` };
}
// The days a table covers: the picked period, else the range up to today.
const span = (range, today, period) => (period ? [period.from, period.to] : [rangeStart(range, today), today]);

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

/** One month as the Ticker trader's journal calendar (botDesk.deskCalendar; 2026-12-02, his "Like this"):
 *  Monday-to-Friday rows, each day with its P&L in whole dollars and its trade count, the week's total and
 *  trade count (days when no trade list) in a last column, the month's total and days. A row with no weekday of the month is left out; a
 *  weekend day's P&L (never on options, but possible) still counts in its week and the month. */
export function pnlCalendar(acct, month, today) {
  const [y, m] = month.split("-").map(Number);
  const byDay = new Map(days(acct).map((d) => [String(d?.day || ""), num(d.pl) || 0]));
  const count = new Map();
  for (const t of trades(acct)) { const d = String(t?.day || ""); if (d) count.set(d, (count.get(d) || 0) + 1); }
  const first = `${month}-01`;
  const last = fromDate(new Date(Date.UTC(y, m, 0)));
  const inMonth = (day) => day.slice(0, 7) === month;
  const has = (day) => inMonth(day) && byDay.has(day);
  const weeks = [];
  let total = 0, tradedDays = 0, tradeCount = 0;
  for (let monday = addDays(first, -((weekday(first) + 6) % 7)); monday <= last; monday = addDays(monday, 7)) {
    const cells = [];
    let pl = 0, n = 0, wk = 0;
    for (let i = 0; i < 7; i += 1) {
      const key = addDays(monday, i);
      const hit = has(key);
      if (hit) { pl += byDay.get(key); n += 1; wk += count.get(key) || 0; }
      if (i > 4) continue;
      const dayPl = hit ? round2(byDay.get(key)) : null;
      const k = hit ? count.get(key) || 0 : 0;
      cells.push({ key, num: Number(key.slice(8)), inMonth: inMonth(key), isToday: inMonth(key) && key === today, trades: k,
        pnl: hit ? deskShortMoney(dayPl) : "", tone: hit ? tone(dayPl) : "",
        title: hit ? `${key}: ${webullSigned(dayPl)}${k ? ` on ${k} ${k === 1 ? "trade" : "trades"}` : ""}` : key });
    }
    if (!cells.some((c) => c.inMonth)) continue;
    pl = round2(pl);
    total += pl; tradedDays += n; tradeCount += wk;
    weeks.push({ key: monday, cells, pnl: n ? deskShortMoney(pl) : "–", tone: n ? tone(pl) : "", days: n, trades: wk });
  }
  total = round2(total);
  return { key: month, month, label: `${MONTH_NAMES[m - 1]} ${y}`, prev: shiftMonth(month, -1), next: shiftMonth(month, 1), weeks,
    pnl: tradedDays ? deskMoney(total) : "$0", tone: tradedDays ? tone(total) : "", days: tradedDays, trades: tradeCount };
}

// The Ticker trader journal's tables (momx/ticker_journal.py SIDES, TIME_BUCKETS, HOLD_BUCKETS; 2026-12-02, his
// "I want CALL VS PUT, TIME OF DAY BOUGHT (ET), HOLD TIME, BY TICKER"). Same buckets, words and whole-dollar net.
const SIDES = [["CALL", "Calls"], ["PUT", "Puts"], ["STOCK", "Shares"]];
const TIME_BUCKETS = [["open", "9:30-10:00", 570, 600], ["morning", "10:00-11:00", 600, 660], ["midday", "11:00-13:00", 660, 780],
  ["afternoon", "13:00-15:00", 780, 900], ["late", "15:00-16:00", 900, 1440]];
const HOLD_BUCKETS = [["under5", "Under 5 min", 0, 5], ["to15", "5-15 min", 5, 15], ["to60", "15-60 min", 15, 60],
  ["to180", "1-3 hours", 60, 180], ["over180", "Over 3 hours", 180, Infinity]];

/** Minutes after midnight ET of a stamp ("…T09:43:55-05:00" is already ET). */
const etMinute = (stamp) => { const m = /T(\d{2}):(\d{2})/.exec(String(stamp || "")); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };

/** Minutes held. An option that expired unsold was held to 4:00 PM ET on its expiry day. */
export function holdMinutes(t) {
  const opened = Date.parse(String(t?.openedAt || ""));
  if (!Number.isFinite(opened)) return null;
  let closed = Date.parse(String(t?.closedAt || ""));
  if (!Number.isFinite(closed) && t?.how === "Expired" && t?.day) {
    const zone = /([+-]\d{2}:\d{2}|Z)$/.exec(String(t.openedAt))?.[1] || "-05:00";
    closed = Date.parse(`${t.day}T16:00:00${zone}`);
  }
  if (!Number.isFinite(closed) || closed < opened) return null;
  return (closed - opened) / 60000;
}

const bucketOf = (value, buckets) => {
  if (value === null) return null;
  return (buckets.find(([, , lo, hi]) => value >= lo && value < hi) || [])[0] ?? null;
};

function group(list, keyOf, order) {
  return order.map(([key, label]) => {
    const mine = list.filter((t) => keyOf(t) === key);
    const pl = round2(mine.reduce((s, t) => s + (num(t.pl) || 0), 0));
    const won = mine.filter((t) => Math.round((num(t.pl) || 0) * 100) > 0).length;
    return { key, label, trades: mine.length, win: mine.length ? `${Math.round((won / mine.length) * 100)}%` : "–",
      net: mine.length ? signedWhole(pl) : "–", tone: mine.length ? tone(pl) : "" };
  });
}

const signedWhole = (n) => { const w = Math.round(n); return (w > 0 ? "+$" : w < 0 ? "−$" : "$") + Math.abs(w).toLocaleString("en-US"); };

/** The Ticker trader's breakdown tables over the range: Call vs Put (Shares too when any), Time of day bought (ET),
 *  Hold time, By ticker. Each row: trades, win rate, net. Empty buckets stay as rows of dashes, as on that page. */
export function pnlBreakdowns(acct, range, today, period = null) {
  const [start, end] = span(range, today, period);
  const list = trades(acct).filter((t) => inRange(String(t?.day || ""), start, end));
  const side = group(list, (t) => t.kind, SIDES).filter((r) => r.key !== "STOCK" || r.trades);
  const time = group(list, (t) => { const m = etMinute(t.openedAt); return m === null ? null : bucketOf(m, TIME_BUCKETS) || "open"; }, TIME_BUCKETS);
  // rounded to 0.1 minute first, as ticker_journal.trade_card does (4 min 57 s is "5-15 min" there too)
  const hold = group(list, (t) => { const h = holdMinutes(t); return bucketOf(h === null ? null : Math.round(h * 10) / 10, HOLD_BUCKETS); }, HOLD_BUCKETS);
  const tickers = [...new Set(list.map((t) => String(t.ticker || "")).filter(Boolean))].sort();
  const ticker = group(list, (t) => String(t.ticker || ""), tickers.map((k) => [k, k]));
  return [
    { key: "side", title: "Call vs Put", rows: side },
    { key: "time", title: "Time of day bought (ET)", rows: time },
    { key: "hold", title: "Hold time", rows: hold },
    { key: "ticker", title: "By ticker", rows: ticker },
  ];
}

/** Symbol scorecard over the range: symbols traded, win rate, winners / losers / break-even, P&L per symbol. */
export function pnlScorecard(acct, range, today, period = null) {
  const [start, end] = span(range, today, period);
  const per = new Map();
  for (const d of days(acct)) {
    if (!inRange(String(d?.day || ""), start, end)) continue;
    for (const [k, v] of Object.entries(d.byTicker || {})) per.set(k, (per.get(k) || 0) + (num(v) || 0));
  }
  const counts = new Map();
  for (const t of trades(acct)) if (inRange(String(t?.day || ""), start, end)) counts.set(t.ticker, (counts.get(t.ticker) || 0) + 1);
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
    // 2026-12-03 (his "Journal, we know how much target hit or stop loss hit, BE or order cancelled"): how an app trade
    // ended; null = no app trade made these orders (his own Webull trade); missing = not known.
    ...(t.outcome === null ? { outcome: "Your own Webull trade", outcomeKey: "manual", exit: "" }
      : t.outcome && t.outcome.label ? { outcome: String(t.outcome.label), outcomeKey: String(t.outcome.key || ""), exit: String(t.outcome.detail || "") }
        : { outcome: "", outcomeKey: "", exit: "" }),
  };
}

// How the app's Webull trades can end, in the order the Journal counts them. The first four always show.
export const OUTCOME_ORDER = [["target", "Target hit"], ["stop", "Stop loss"], ["be", "Break-even"], ["cancelled", "Cancelled"],
  ["you", "Stopped by you"], ["webull", "Closed in Webull"], ["expiryDay", "Expiry-day sale"], ["expired", "Expired"]];
const ALWAYS_SHOWN = 4;
const endDay = (h) => String(h?.endedOn || h?.day || "");

/** How the app's Webull trades for one account ended over the range (or the picked calendar period): a count for
 *  each ending (Target hit, Stop loss, Break-even, Cancelled always; the rest when they happened) and one row per
 *  trade, newest first, with the reason the app gave. History rows come from the engine's view (`history`). */
export function pnlOutcomes(history, key, range, today, period = null) {
  const [start, end] = span(range, today, period);
  const list = (Array.isArray(history) ? history : [])
    .filter((h) => h && h.account === key && h.outcome && h.outcome.key && inRange(endDay(h), start, end));
  const tally = new Map();
  for (const h of list) tally.set(h.outcome.key, (tally.get(h.outcome.key) || 0) + 1);
  const known = new Set(OUTCOME_ORDER.map(([k]) => k));
  const counts = OUTCOME_ORDER.filter(([k], i) => i < ALWAYS_SHOWN || tally.get(k))
    .map(([k, label]) => ({ key: k, label, count: tally.get(k) || 0 }));
  for (const [k, n] of tally) {
    if (!known.has(k)) counts.push({ key: k, label: String(list.find((h) => h.outcome.key === k).outcome.label || k), count: n });
  }
  const rows = list.map((h, i) => [h, i])
    .sort((a, b) => (endDay(a[0]) < endDay(b[0]) ? 1 : endDay(a[0]) > endDay(b[0]) ? -1 : a[1] - b[1]))
    .map(([h]) => {
      const pl = num(h.pl);
      const filled = h.outcome.key !== "cancelled" && pl !== null;
      return {
        key: `${h.entryId}-${h.account}`,
        title: `${h.ticker} ${price(h.strike)} ${sideWord(h.side)}`,
        outcome: String(h.outcome.label || ""), okey: String(h.outcome.key), detail: String(h.outcome.detail || ""),
        money: filled ? webullSigned(pl) : "", tone: filled ? tone(pl) : "",
        when: shortDay(endDay(h)),
      };
    });
  return { total: list.length, counts, rows };
}

// 2026-12-03 (his "Use AI summaries in smart way"): today's AI read of the Journal. One AI call a day for any account
// or range (momx/webull_review.py), asked only on a tap; every number in it was worked out by the app.
export const WEBULL_JOURNAL_REVIEW_URL = "/api/momx-scanner/ticker-trader/webull-journal-review";
const ACCOUNT_WORDS = { cash: "Cash", margin: "Margin" };
const RANGE_WORDS = Object.fromEntries(PNL_RANGES);
const READ_BUTTON = "Get today's AI read (1 a day)";

/** What the AI read card shows. saved = the view's journalReview (no AI call); answer = the last tap's reply;
 *  count = finished app trades (not cancelled) in this account and range. */
export function journalReadState(args) {
  const out = readState(args);
  // only the owner can ask (the read spends the owner's AI share); others see the plain "Look at" line only
  if (args.saved?.canAsk === false) return out.look ? { ...out, button: "", busy: false, heading: "LOOK AT", text: "", asOf: "", label: "", note: "" } : { ...out, show: false };
  return out;
}

function readState({ saved, answer = null, busy = false, key, range, count }) {
  const min = num(saved?.minTrades) || 5;
  const server = saved?.ranges?.[key]?.[range];
  // the server's own count of the app trades the read would cover (review 2026-12-03: the page's history is capped)
  count = num(server?.count) ?? count;
  // an answer from another day is not today's; a "few" answer belongs to the account and range it was asked for
  if (answer && saved?.day && answer.day && answer.day !== saved.day) answer = null;
  if (answer?.status === "few" && (answer.account !== key || answer.range !== range)) answer = null;
  // what the server has saved since outranks an older answer ("tried" while it was still writing, review 2026-12-03)
  const status = saved?.status === "done" || saved?.status === "writing" ? saved.status : answer?.status || saved?.status || null;
  const review = (status === "done" && (saved?.review || answer?.review)) || null;
  const look = String(answer?.look || server?.look || "");
  const base = { show: true, button: "", busy: false, heading: "AI READ", text: "", asOf: "", label: "", note: "", look };
  if (busy || status === "writing") return { ...base, button: busy ? "Writing today's AI read…" : "", busy: true, note: busy ? "Covers app trades only, this account and range." : "Writing today's AI read…" };
  if (status === "done" && review) {
    const acct = review.account || saved?.account, rng = review.range || saved?.range;
    const same = acct === key && rng === range;
    const more = same ? count - (num(review.trades) || 0) : 0;
    return { ...base, heading: `AI READ · ${ACCOUNT_WORDS[acct] || acct} · ${RANGE_WORDS[rng] || rng}`, text: String(review.text || ""),
      asOf: String(review.asOf || ""), label: String(review.label || saved?.label || ""),
      note: !same ? `Today's AI read was for ${ACCOUNT_WORDS[acct] || acct} · ${RANGE_WORDS[rng] || rng}.`
        : more > 0 ? `${more} more trade${more === 1 ? "" : "s"} finished since. Next AI read tomorrow.` : "" };
  }
  if (status === "tried") return { ...base, note: "The AI could not write a safe read today. Next try tomorrow." };
  if (answer?.error) return { ...base, button: READ_BUTTON, note: String(answer.error) };
  if (!count) return { ...base, show: false };
  if (status === "few" || count < min) {
    return { ...base, note: String(answer?.why || `The AI read needs ${min} finished app trades in this range; this range has ${count}.`) };
  }
  if (status === "skipped") return { ...base, button: READ_BUTTON, note: String(answer?.why || "") };
  return { ...base, button: READ_BUTTON, note: "Covers app trades only, this account and range." };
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

/** One calendar day's finished trades (2026-12-02, his "When I click on any days I want to see the trades"):
 *  the same rows as the Journal tab, with the day's total; null when nothing closed that day. */
export function pnlDayTrades(acct, day) {
  const list = trades(acct).filter((t) => String(t?.day || "") === day);
  if (!day || !list.length) return null;
  const total = days(acct).find((d) => String(d?.day || "") === day)?.pl ?? round2(list.reduce((s, t) => s + (num(t.pl) || 0), 0));
  return { day, label: `${WEEKDAYS[weekday(day)]}, ${shortDay(day)}`, total: webullSigned(num(total) || 0), tone: tone(num(total) || 0),
    count: list.length, rows: list.map(tradeRow) };
}

/** A picked calendar week's finished trades, newest day first, with the week's total (the month on screen only);
 *  null when nothing closed that week. */
export function pnlWeekTrades(acct, monday, month) {
  const period = pnlPickPeriod({ kind: "week", key: monday }, month);
  if (!period) return null;
  const list = trades(acct).map((t, i) => [t, i]).filter(([t]) => inRange(String(t?.day || ""), period.from, period.to))
    .sort((a, b) => (String(a[0].day) < String(b[0].day) ? 1 : String(a[0].day) > String(b[0].day) ? -1 : a[1] - b[1])).map(([t]) => t);
  if (!list.length) return null;
  const dayTotals = days(acct).filter((d) => inRange(String(d?.day || ""), period.from, period.to));
  const total = round2(dayTotals.length ? dayTotals.reduce((s, d) => s + (num(d.pl) || 0), 0) : list.reduce((s, t) => s + (num(t.pl) || 0), 0));
  return { day: monday, label: period.label, total: webullSigned(total), tone: tone(total), count: list.length, rows: list.map(tradeRow) };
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
