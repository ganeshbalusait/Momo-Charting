// The Webull ticker page (2026-12-07, his "When I click on this tickers it should show me when I took the trade like
// journal. Date/time, when I took cons all the details pnl, target and stop loss. See Webull screenshot I want same").
// Tapping a ticker on the P&L tab opens this: Webull's "Last 5D Cumulative P&L" head (realized in the range + unrealized
// now), P&L by asset class, the position still held, and every finished trade of the range with when it was bought
// and sold, the contract, prices, P&L, how it ended and the target and stop the app traded it with.
// Stamps are ET ISO strings ("…T10:31:05-05:00") and are read as written, never moved by the browser's zone.
import { webullSigned } from "./webullPractice.js";
import { holdMinutes, rangeStart } from "./webullPnl.js";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const CLASSES = [["stocks", "Stocks"], ["options", "Options"]];

const num = (v) => (v === null || v === undefined || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const round2 = (n) => Math.round(n * 100) / 100;
const tone = (n) => (Math.round(n * 100) > 0 ? "is-up" : Math.round(n * 100) < 0 ? "is-down" : "");
const list = (v) => (Array.isArray(v) ? v : []);
const money = (n) => ({ money: webullSigned(round2(n)), tone: tone(n) });
const dollars = (n) => { const v = num(n); return v === null ? "–" : `$${v.toFixed(2)}`; };
const level = (n) => { const v = num(n); return v === null ? "" : v.toFixed(2); };
const strikeText = (n) => { const v = num(n); return v === null ? "" : String(round2(v)); };
const pctText = (p) => { const v = num(p); return v === null ? "" : `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.round(Math.abs(v))}%`; };
const sideWord = (kind) => (kind === "PUT" ? "Put" : kind === "CALL" ? "Call" : "Shares");

const dayParts = (s) => /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ""));
const weekdayOf = (y, m, d) => WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
/** "Thu, Dec 3" from "2026-12-03…". */
function dayText(s) {
  const m = dayParts(s);
  return m ? `${weekdayOf(+m[1], +m[2], +m[3])}, ${MONTHS[+m[2] - 1]} ${+m[3]}` : "";
}
/** "Thu, Dec 3, 10:31 AM ET" from an ET stamp. */
function stampText(s) {
  const t = /T(\d{2}):(\d{2})/.exec(String(s || ""));
  const d = dayText(s);
  if (!d) return "";
  if (!t) return d;
  const h = +t[1];
  return `${d}, ${h % 12 || 12}:${t[2]} ${h < 12 ? "AM" : "PM"} ET`;
}
const usDate = (day) => { const m = dayParts(day); return m ? `${m[2]}/${m[3]}/${m[1]}` : ""; };
const shortDay = (day) => { const m = dayParts(day); return m ? `${MONTHS[+m[2] - 1]} ${+m[3]}` : ""; };

function holdText(minutes) {
  if (minutes === null) return "";
  const m = Math.round(minutes);
  if (m < 60) return `Held ${m} min`;
  if (m < 24 * 60) return `Held ${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
  const d = Math.round(m / (24 * 60));
  return `Held ${d} day${d === 1 ? "" : "s"}`;
}

const OCC = /^([A-Z][A-Z.]{0,5})\s*(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/;
const squash = (s) => String(s || "").replace(/\s+/g, "").toUpperCase();

/** The ticker a Webull position (or journal contract) belongs to: the root of an option symbol, else the symbol. */
export function positionTicker(symbol) {
  const s = String(symbol || "").trim().toUpperCase();
  const m = OCC.exec(s);
  return m ? m[1] : s.split(/\s+/)[0] || "";
}

function contractOf(symbol) {
  const m = OCC.exec(String(symbol || "").trim().toUpperCase());
  if (!m) return { ticker: positionTicker(symbol), kind: "STOCK", strike: null, expiry: null };
  return { ticker: m[1], kind: m[5] === "C" ? "CALL" : "PUT", strike: Number(m[6]) / 1000, expiry: `20${m[2]}-${m[3]}-${m[4]}` };
}

function titleOf(t) {
  return t.kind === "STOCK" || !t.kind ? `${t.ticker} shares` : `${t.ticker} ${strikeText(t.strike)} ${sideWord(t.kind)}`;
}
function contractText(t) {
  const qty = num(t.qty) || 0;
  if (t.kind === "STOCK" || !t.kind) return `${qty} share${qty === 1 ? "" : "s"}`;
  return [t.expiry ? `exp ${shortDay(t.expiry)}` : "", `${qty} contract${qty === 1 ? "" : "s"}`].filter(Boolean).join(" · ");
}

/** "Option $2.40 (+100%) · your stock target 560.00 hit" — the targets the app sold at (or would); "hit" goes on the
 *  one that was reached (review 2026-12-07). */
function targetText(lv) {
  const parts = [];
  if (num(lv.target) !== null) parts.push(`Option ${dollars(lv.target)} (+100%)${lv.targetHit ? " hit" : ""}`);
  if (num(lv.targetStock) !== null) parts.push(`your stock target ${level(lv.targetStock)}${lv.targetStockHit ? " hit" : ""}`);
  return parts.join(" · ");
}
/** "Option $0.60 (−50%) · stock 380.50 · trail $1.30 · stock stop hit". */
function stopText(lv) {
  const parts = [];
  if (num(lv.optionStop) !== null) parts.push(`Option ${dollars(lv.optionStop)} (−${num(lv.stopPct) ?? 50}%)`);
  if (num(lv.stopStock) !== null) parts.push(`stock ${level(lv.stopStock)}`);
  if (num(lv.trailStop) !== null) parts.push(`trail ${dollars(lv.trailStop)}`);
  if (lv.stopHit) parts.push(`${lv.stopHit} stop hit`);
  return parts.join(" · ");
}

const NOT_SAVED = "Target and stop were not saved for this trade.";
const OWN = "Placed in Webull: no app target or stop.";

/** The plan a trade was made with: its own levels, else the app trade's (history, then today's legs). */
function planOf(t, byEntry) {
  if (t.outcome === null) return { target: "", stop: "", note: OWN };
  const lv = t.levels || (t.entryId ? byEntry.get(t.entryId) : null);
  if (!lv) return { target: "", stop: "", note: NOT_SAVED };
  return { target: targetText(lv), stop: stopText(lv), note: "" };
}

function outcomeOf(t) {
  if (t.outcome === null) return { outcome: "Your own Webull trade", outcomeKey: "manual", exit: "" };
  if (t.outcome && t.outcome.label) {
    return { outcome: String(t.outcome.label), outcomeKey: String(t.outcome.key || ""), exit: String(t.outcome.detail || "") };
  }
  return { outcome: "", outcomeKey: "", exit: "" };
}

/**
 * One ticker's page over the P&L card's range (or the calendar's pick).
 * opts: {range, today, period?, positions? (the account card's Webull positions), history?, legs?}.
 */
export function pnlTickerPage(acct, ticker, { range, today, period = null, positions = [], history = [], legs = [] } = {}) {
  const want = String(ticker || "").toUpperCase();
  const [from, to] = period ? [period.from, period.to] : [rangeStart(range, today), today];
  const inSpan = (day) => { const d = String(day || ""); return d >= from && d <= to; };
  const byEntry = new Map();
  for (const row of [...list(legs), ...list(history)]) {
    if (row && row.entryId && row.levels && !byEntry.has(row.entryId)) byEntry.set(row.entryId, row.levels);
  }

  // realized: the days' P&L for this ticker (Webull's own first-in-first-out), as on the Symbol P&L list. The engine
  // books each day's ticker by class (byTickerClass, 2026-12-07); an older engine's day without it counts by what the
  // ticker traded: shares when every trade and holding of it is shares, else options.
  const done = list(acct?.trades).filter((t) => String(t?.ticker || "").toUpperCase() === want && inSpan(t.day));
  const kinds = [...list(acct?.trades), ...list(acct?.open)].filter((t) => String(t?.ticker || "").toUpperCase() === want);
  const sharesOnly = kinds.length > 0 && kinds.every((t) => t.kind === "STOCK");
  const realizedBy = { stocks: 0, options: 0 };
  let realized = 0;
  for (const d of list(acct?.days)) {
    if (!inSpan(d?.day)) continue;
    const v = num(d?.byTicker?.[want]);
    if (v === null) continue;
    realized += v;
    const split = d?.byTickerClass?.[want];
    if (split && typeof split === "object") {
      realizedBy.stocks += num(split.stocks) || 0;
      realizedBy.options += num(split.options) || 0;
    } else {
      realizedBy[sharesOnly ? "stocks" : "options"] += v;
    }
  }

  // unrealized: Webull's open P&L of this ticker's positions now
  const mine = list(positions).filter((p) => positionTicker(p?.symbol) === want);
  const openRows = list(acct?.open).filter((o) => String(o?.ticker || "").toUpperCase() === want);
  // Each chart Entry is its own order (2026-12-07), so one contract can have several journal rows (one per Entry, or
  // his own buy beside an app Entry) while Webull nets them into one position: a card per row, each with its own buy
  // time, price, target and stop; the position's open P&L is counted once and shared by contracts held.
  const openBy = new Map();
  for (const o of openRows) {
    const k = squash(o.contract);
    if (!openBy.has(k)) openBy.set(k, []);
    openBy.get(k).push(o);
  }
  const unrealizedBy = { stocks: 0, options: 0 };
  let unrealized = null;
  const open = [];
  const card = (k, i, c, row, { paid, pl, last, plPct }) => ({
    key: `open-${k}-${row?.entryId || row?.openedAt || ""}-${i}`, title: titleOf(c), contract: contractText(c),
    bought: row?.openedAt ? `Bought ${stampText(row.openedAt)} at ${dollars(paid)}` : `Bought at ${dollars(paid)}`,
    now: num(last) !== null ? `Now ${dollars(last)}` : "",
    ...(pl === null ? { money: "–", tone: "" } : money(pl)), pct: pctText(plPct),
    ...(row ? planOf(row, byEntry) : { target: "", stop: "", note: NOT_SAVED }),
  });
  for (const p of mine) {
    const k = squash(p.symbol);
    const rows = openBy.get(k) || [];
    openBy.delete(k);
    const pl = num(p.pl);
    const base = { ...contractOf(p.symbol), ticker: want };
    if (pl !== null) {
      unrealized = (unrealized || 0) + pl;
      unrealizedBy[base.kind === "STOCK" ? "stocks" : "options"] += pl;
    }
    if (rows.length <= 1) {
      const row = rows[0];
      open.push(card(k, 0, { ...(row || base), qty: num(p.qty) ?? row?.qty }, row,
        { paid: num(row?.paid) ?? num(p.cost), pl, last: p.last, plPct: p.plPct }));
      continue;
    }
    const total = rows.reduce((s, r) => s + (num(r.qty) || 0), 0);
    rows.forEach((row, i) => {
      const share = total ? (num(row.qty) || 0) / total : 0;
      const paid = num(row.paid);
      const last = num(p.last);
      const mult = row.kind === "STOCK" ? 1 : 100;
      // each Entry's own open P&L at Webull's price now (else its share of the position's)
      const own = last !== null && paid !== null ? (last - paid) * (num(row.qty) || 0) * mult : pl === null ? null : pl * share;
      open.push(card(k, i, row, row, { paid, pl: own === null ? null : round2(own), last: p.last,
        plPct: last !== null && paid ? ((last - paid) / paid) * 100 : null }));
    });
  }
  // a position the journal holds that the account card has not listed (yet): shown without a live price
  for (const [k, rows] of openBy) {
    rows.forEach((row, i) => open.push(card(k, i, row, row, { paid: row.paid, pl: null, last: null, plPct: null })));
  }

  const trades = done.map((t, i) => [t, i])
    .sort((a, b) => {
      // an option that expired unsold ended at 4:00 PM ET on its day (review 2026-12-07)
      const keyOf = (t) => String(t.closedAt || (t.how === "Expired" && t.day ? `${t.day}T16:00:00` : t.day) || "");
      const ka = keyOf(a[0]), kb = keyOf(b[0]);
      return ka < kb ? 1 : ka > kb ? -1 : a[1] - b[1];
    })
    .map(([t, i]) => {
      const pl = num(t.pl) || 0;
      const expired = t.how === "Expired";
      const fees = num(t.fees) || 0;
      return {
        key: `${t.contract}-${t.openedAt}-${i}`, title: titleOf(t), contract: contractText(t),
        bought: `Bought ${stampText(t.openedAt)} at ${dollars(t.paid)}`,
        sold: expired ? `Expired worthless ${dayText(t.day)}` : `Sold ${stampText(t.closedAt) || dayText(t.day)} at ${dollars(t.sold)}`,
        hold: expired ? "" : holdText(holdMinutes(t)),
        ...money(pl), pct: pctText(t.pct), fees: fees ? `Fees ${dollars(fees)}` : "",
        ...outcomeOf(t), ...planOf(t, byEntry),
      };
    });

  const won = done.filter((t) => Math.round((num(t.pl) || 0) * 100) > 0).length;
  const lost = done.filter((t) => Math.round((num(t.pl) || 0) * 100) < 0).length;
  // today's open P&L belongs only to a span that reaches today (a picked past day or week is realized only)
  const withOpen = !period || String(period.to) >= String(today);
  const cum = realized + (withOpen ? unrealized || 0 : 0);
  return {
    ticker: want,
    rangeText: period ? period.label : `Range: ${from ? usDate(from) : "all"} - ${usDate(to)}`,
    cumulative: money(cum), realized: money(realized), unrealized: unrealized === null ? null : money(unrealized),
    byClass: CLASSES.map(([key, label]) => ({ key, label, ...money(realizedBy[key] + (withOpen ? unrealizedBy[key] : 0)) })),
    counts: { trades: done.length, won, lost, winRate: done.length ? `${Math.round((won / done.length) * 100)}%` : "–" },
    open, trades,
  };
}
