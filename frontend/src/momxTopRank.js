// Top-of-board star + count (his ask 2026-12-08: "mag7 top2 and watchlist top5";
// later the same day Liquid Movers, the Bull/Bear Breakout and EMA Touch lists, top 5).
//
// The board's own default order is H/L: bull highest first, bear lowest first,
// ties A->Z (momxCells sortRows). The top N rows of THAT order, over the whole
// list (not the trader's current column sort or filters), get a gold star next
// to the name, and the "Top N" column says how many times today the ticker came
// into the top N and how long it has held there this time.
//
// The star and the count both run 09:00-16:00 ET only.
//
// LABEL ONLY. Nothing is hidden, blocked or re-sorted. Not a tested buy signal.
//
// Counted in this browser while the board is open, 09:00-16:00 ET: from half an
// hour before the open (his ask 2026-12-08: "start at 9 ... when market open
// 9:30 if I see same ticker I can trade"), through the close. A gap longer than TOP_GAP_MS (app closed, laptop asleep)
// ends every hold at the last time the board was seen, so a closed app never
// reads as a 3-hour hold.

import { etParts, isTradingDay } from "./marketSession.js";
import { highLowSortValue } from "./momxCells.js";

export const TOP_RANK_LISTS = Object.freeze({ Mag7: 2, Watchlist: 5, "Liquid Movers": 5 });
// His ask 2026-12-08: "Liquid movers, Bull/bear breakout, EMA touches scanner -
// build same as mag7/watchlist star and top5". The Breakout and EMA Touch lists
// carry their chart in the NAME ("Daily Bull Breakout", "21 EMA Touch Weekly"),
// so they match by pattern; every timeframe gets the Top 5.
export const TOP_RANK_PATTERNS = Object.freeze([
  [/^(Monthly|Weekly|Daily) (Bull|Bear) Breakout$/, 5],
  [/^\d+ EMA Touch (Monthly|Weekly|Daily)$/, 5],
]);
export const TOP_GAP_MS = 3 * 60 * 1000;
export const TOP_RANK_STORAGE_KEY = "momx.topRank.v1";

/** How many rows get the star on this list, or 0 when the list has none. */
export function topRankSize(list) {
  if (typeof list !== "string" || !list) return 0;
  if (Object.prototype.hasOwnProperty.call(TOP_RANK_LISTS, list)) return TOP_RANK_LISTS[list];
  const hit = TOP_RANK_PATTERNS.find(([pattern]) => pattern.test(list));
  return hit ? hit[1] : 0;
}

/** Symbols in the board's default H/L order (bear: lowest first). Rows with no
 * H/L reading go last and never get the star. */
export function topRankSymbols(rows, { bear = false, n = 0 } = {}) {
  if (!Array.isArray(rows) || !(n > 0)) return [];
  const seen = new Set();
  const scored = [];
  for (const row of rows) {
    const symbol = row && typeof row.symbol === "string" ? row.symbol : "";
    if (!symbol || seen.has(symbol)) continue;
    seen.add(symbol);
    const value = highLowSortValue(row.highLow);
    if (value === null) continue;
    scored.push({ symbol, value });
  }
  scored.sort((a, b) => (a.value === b.value
    ? (a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0)
    : (bear ? a.value - b.value : b.value - a.value)));
  return scored.slice(0, n).map((entry) => entry.symbol);
}

/**
 * The live board's columns with the "Top N" column right after Symbol, or the
 * same array back when the list has no top (n 0). The column is not in the
 * Columns manager's saved layout, so applyLayout keeps it next to Symbol.
 */
export function withTopRankColumn(columns, n) {
  if (!Array.isArray(columns) || !(n > 0)) return columns;
  const at = columns.findIndex((column) => column && column.key === "symbol");
  const column = { key: "topRank", label: "Top " + n, kind: "topRank", sortable: false };
  const out = columns.filter((c) => !(c && c.key === "topRank"));
  out.splice(at < 0 ? 0 : at + 1, 0, column);
  return out;
}

/** "2026-12-08" in ET. */
export function etDayKey(ms) {
  const p = etParts(ms);
  return p.year + "-" + String(p.month).padStart(2, "0") + "-" + String(p.day).padStart(2, "0");
}

/** Counting window, weekdays 09:00-16:00 ET (premarket 9:00-9:30 included). */
export const TOP_COUNT_START_MIN = 9 * 60;
export function inCountWindow(ms) {
  const p = etParts(ms);
  const minute = p.hour * 60 + p.minute;
  return isTradingDay(p.weekday) && minute >= TOP_COUNT_START_MIN && minute < 16 * 60;
}

/** The starred symbols: the current top N, but only inside the counting window
 * (his ask 2026-12-08 "Even star also": no star before 9:00 or after 16:00 ET). */
export function topRankStarSet(top, nowMs) {
  return new Set(Array.isArray(top) && Number.isFinite(nowMs) && inCountWindow(nowMs) ? top : []);
}

export function emptyTracker(day) {
  return { day: day || "", boards: {} };
}

/**
 * One look at a board. Pure: returns a new tracker.
 * `top` is the current top-N symbol list; pass [] outside the session to close
 * every hold.
 */
export function updateTopTracker(state, { key, day, top, nowMs }) {
  const base = state && typeof state === "object" && state.day === day && state.boards
    ? state : emptyTracker(day);
  const old = base.boards[key] || { lastMs: null, syms: {} };
  const gap = Number.isFinite(old.lastMs) && nowMs - old.lastMs > TOP_GAP_MS;
  const inTop = new Set(Array.isArray(top) ? top : []);
  const syms = {};
  for (const [symbol, rec] of Object.entries(old.syms || {})) {
    const next = { entries: rec.entries || 0, heldMs: rec.heldMs || 0, inSince: rec.inSince ?? null };
    if (next.inSince !== null && (gap || !inTop.has(symbol))) {
      const end = gap ? old.lastMs : nowMs;
      next.heldMs += Math.max(0, end - next.inSince);
      next.inSince = null;
    }
    syms[symbol] = next;
  }
  for (const symbol of inTop) {
    const rec = syms[symbol] || { entries: 0, heldMs: 0, inSince: null };
    if (rec.inSince === null) {
      rec.entries += 1;
      rec.inSince = nowMs;
    }
    syms[symbol] = rec;
  }
  return { day, boards: { ...base.boards, [key]: { lastMs: nowMs, syms } } };
}

/** "40s", "1m40s", "1h05m". */
export function formatHold(ms) {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  if (total < 60) return total + "s";
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return minutes + "m" + String(total % 60).padStart(2, "0") + "s";
  return Math.floor(minutes / 60) + "h" + String(minutes % 60).padStart(2, "0") + "m";
}

/**
 * What the row shows. `star` is the CURRENT position (any time of day); the
 * count and hold come from the tracker (session only).
 * Returns { star, text, title } - text "" when the ticker never made it today.
 */
export function topRankCell(state, key, symbol, { n, star, nowMs }) {
  const rec = state && state.boards && state.boards[key] && state.boards[key].syms
    ? state.boards[key].syms[symbol] : null;
  const entries = rec ? rec.entries : 0;
  const holding = Boolean(rec && rec.inSince !== null);
  const hold = holding ? nowMs - rec.inSince : 0;
  const text = entries === 0 ? "" : entries + "×" + (holding ? " " + formatHold(hold) : "");
  const title = "Top " + n + " by H/L: "
    + (star ? "in the top " + n + " now. " : "")
    + (entries === 0 ? "not in the top " + n + " yet today (counted 09:00-16:00 ET)."
      : "came into the top " + n + " " + entries + (entries === 1 ? " time" : " times") + " today"
        + (holding ? ", holding " + formatHold(hold) + " now." : ", out now."))
    + " Counted while this board is open. A label only, not a tested buy signal.";
  return { star: Boolean(star), text, title };
}

export function readTopTracker(storage, day) {
  try {
    const raw = storage && storage.getItem(TOP_RANK_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && parsed.day === day && parsed.boards && typeof parsed.boards === "object"
      ? parsed : emptyTracker(day);
  } catch {
    return emptyTracker(day);
  }
}

export function writeTopTracker(storage, state) {
  try {
    if (storage) storage.setItem(TOP_RANK_STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}
