// The Bot page's simple trade chart (2026-12-08, his "Simple chart see the chart in image like this", after "When I
// click the open position ... pop up chart with trade took entry/target/stop loss"): today's 5m line, as on the
// scanner's ticker card, with the open Webull trade's own levels on it - the same Entry, target and stops its Journal
// lists. Option prices become stock prices with the chart's own model (chartProjectRoi.js), so this chart and the full
// chart draw the same lines. Pure, so it is tested without a browser.

import { buildProjectRoi, projectRoiChartLines } from "./chartProjectRoi.js";
import { legChartPlan } from "./webullPractice.js";

const money = (value) => `$${Number(value).toFixed(2)}`;
const level = (value) => Number(value).toFixed(2);

/** " (+28%)" - how far `value` is from `base`, as a percent (2026-12-08, his "Add the percentage also for
 *  target/SL in charts"). Option prices to whole percents, stock prices to one decimal. "" without a base. */
export function pctTag(value, base, digits = 0) {
  const v = Number(value), b = Number(base);
  if (!(v > 0) || !(b > 0)) return "";
  const pct = ((v - b) / b) * 100;
  const shown = Math.abs(pct).toFixed(digits);
  if (Number(shown) === 0) return " (0%)";
  return ` (${pct > 0 ? "+" : "−"}${shown}%)`;
}

// tone -> colour class on the chart: entry white, targets green, stops red, the trailing stop amber.
const TONE = { entry: "entry", target: "target", mine: "target", "rule-target": "target", stop: "stop", "option-stop": "stop", "trail-stop": "trail" };

function chainRows(chain) {
  if (!chain || typeof chain !== "object") return [];
  if (Array.isArray(chain.selectedExpiryChainRows) && chain.selectedExpiryChainRows.length) return chain.selectedExpiryChainRows;
  return [...(Array.isArray(chain.callRows) ? chain.callRows : []), ...(Array.isArray(chain.putRows) ? chain.putRows : [])];
}

/** The chart plan's result for this trade, or null without a usable chain. */
export function tradeChartResult(link, chain, current = undefined) {
  const rows = chainRows(chain);
  const spot = Number(chain?.underlyingPrice) || 0;
  if (!link || !rows.length || !(spot > 0)) return null;
  const atm = chain.currentAtm || {};
  const result = buildProjectRoi({
    rows, spot, defaultExpiry: String(atm.expiry || "").slice(0, 10) || undefined,
    expiryExpectedMoves: chain.expiryExpectedMoves || null, plan: legChartPlan(current, link),
  });
  return result && result.ready && result.contract ? result : null;
}

/**
 * The lines to draw: [{key, price, label, tone}], and a note when part of the trade could not be drawn.
 * With the chain: every line the full chart draws for this trade, labelled as the Journal names them. Without it:
 * the stock prices the trade already has (its stock stop, his own target), and the note says why the rest is missing.
 */
export function tradeChartMarks(link, chain, current = undefined) {
  if (!link) return { marks: [], note: "" };
  const result = tradeChartResult(link, chain, current);
  if (!result) {
    const marks = [];
    if (link.target) marks.push({ key: "mine", price: link.target, label: `Your target ${level(link.target)}`, tone: "target" });
    if (link.stop) marks.push({ key: "stop", price: link.stop, label: `Stop ${level(link.stop)}`, tone: "stop" });
    return { marks, note: "The option prices did not load, so only the stock-price levels are drawn." };
  }
  const exit = result.fromTrade ? (legChartPlan(current, link).tradeExit || {}) : {};
  const marks = projectRoiChartLines(result).map((line) => {
    const key = line.key;
    let label;
    const paid = result.entry, spot = result.entrySpot;
    if (key === "entry") label = `Entry ${money(result.entry)}`;
    else if ((key === "target" || key === "rule-target") && exit.target) label = `Target ${money(exit.target)}${pctTag(exit.target, paid)}`;
    else if (key === "mine") label = `Your target ${level(line.price)}${pctTag(line.price, spot, 1)}`;
    else if (key === "stop") label = `Stop ${level(line.price)}${pctTag(line.price, spot, 1)}`;
    else if (key === "option-stop") label = `Opt stop ${money(result.tradeOptionStop)}${pctTag(result.tradeOptionStop, paid)}`;
    else if (key === "trail-stop") label = `Trail ${money(result.tradeTrailStop)}${pctTag(result.tradeTrailStop, paid)}`;
    else label = `${String(line.title || "").split(/\s+/)[0]} ${level(line.price)}`;
    return { key, price: line.price, label, tone: TONE[key] || "target" };
  });
  return { marks, note: "" };
}

/**
 * A FINISHED trade's lines (2026-12-08, his "I dont see the entry, exit & stop loss" on a closed SPY put): the open
 * trade's lines come from today's option chain, which says nothing about a trade that is over, so these come from
 * what the trade itself recorded. `points` are the chart's placed fills ({kind, price, why, tone, stock}); `levels`
 * the leg's own levels (stock prices only are drawn: stopStock, targetStock).
 *   Entry  - the stock price where it bought ("Entry $0.46"), white
 *   Exit   - the stock price at each sell ("Exit $0.59"), green when sold above the buy, red below
 *   Stop   - his stock stop ("Stock stop 724.50"), red; "Your target 204.00" green
 * The option-price levels (Target $0.92, option stop, trailing stop) cannot be put on the stock line once the trade
 * is over; the note says so and the row under the chart lists them.
 */
export function finishedTradeMarks(levels, points) {
  const list = Array.isArray(points) ? points : [];
  const marks = [];
  const buy = list.find((p) => p && p.kind === "buy" && Number.isFinite(Number(p.stock)));
  if (buy) marks.push({ key: "entry", price: Number(buy.stock), label: buy.price ? `Entry ${money(buy.price)}` : "Entry", tone: "entry" });
  const sells = list.filter((p) => p && p.kind === "sell" && Number.isFinite(Number(p.stock)));
  sells.forEach((p, i) => {
    const up = p.tone === "up";
    const label = p.price ? `Exit ${money(p.price)}${pctTag(p.price, buy?.price)}` : "Exit";
    marks.push({ key: `exit-${i}`, price: Number(p.stock), label, tone: up ? "exit-up" : "exit-down" });
  });
  const lv = levels && typeof levels === "object" ? levels : {};
  const stop = Number(lv.stopStock);
  if (lv.stopStock !== null && lv.stopStock !== undefined && stop > 0) marks.push({ key: "stop", price: stop, label: `Stock stop ${level(stop)}${pctTag(stop, buy?.stock, 1)}`, tone: "stop" });
  const mine = Number(lv.targetStock);
  if (lv.targetStock !== null && lv.targetStock !== undefined && mine > 0) marks.push({ key: "mine", price: mine, label: `Your target ${level(mine)}${pctTag(mine, buy?.stock, 1)}`, tone: "target" });
  const optionOnly = ["target", "optionStop", "trailStop"].some((k) => Number(lv[k]) > 0);
  const note = optionOnly ? "Target, trailing stop and option stop are option prices, listed below; once a trade is over they cannot be placed on the stock line." : "";
  return { marks, note };
}

/** A label split into its name and its percent ("Stock stop 724.50", "(+0.6%)"), so the percent can sit on its own
 *  small line under the name and a phone's narrow label column does not cut it off. pct is "" without one. */
export function labelParts(label) {
  const text = String(label ?? "");
  const cut = text.lastIndexOf(" (");
  if (cut > 0 && /\([+\u2212-]?\d+(\.\d+)?%\)$/.test(text.slice(cut + 1))) return { name: text.slice(0, cut), pct: text.slice(cut + 1) };
  return { name: text, pct: "" };
}

/** The gap between label centres: a two-line label (name + percent) needs more room than a one-line one. */
export function labelGap(marks, oneLine = 13, twoLine = 24) {
  return (Array.isArray(marks) ? marks : []).some((m) => labelParts(m?.label).pct) ? twoLine : oneLine;
}

/** Label heights for the marks (y in the chart's own units), pushed apart by at least `gap` so two near levels
 *  (the stock stop and the option stop) stay readable. Kept inside 0..height. Same order as given. */
export function spreadLabels(marks, height, gap) {
  const list = (Array.isArray(marks) ? marks : []).map((mark, index) => ({ index, y: Number(mark?.y) || 0 }));
  const sorted = [...list].sort((a, b) => a.y - b.y);
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i].y - sorted[i - 1].y < gap) sorted[i].y = sorted[i - 1].y + gap;
  }
  const overflow = sorted.length ? sorted[sorted.length - 1].y - height : 0;
  if (overflow > 0) {
    sorted[sorted.length - 1].y = height;
    for (let i = sorted.length - 2; i >= 0; i -= 1) sorted[i].y = Math.min(sorted[i].y, sorted[i + 1].y - gap);
  }
  const out = new Array(list.length);
  for (const item of sorted) out[item.index] = Math.max(0, Math.min(height, item.y));
  return out;
}

/** The days the trade chart can show (2026-12-08 "Show that also where it hit ?"): each day with a buy or sell, and
 *  today while the trade is open, oldest first. The last one is shown first. Label: "Today", or "Dec 7 · bought". */
export function tradeChartDays(fills, open, nowMs = Date.now()) {
  const today = new Date(nowMs).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const what = new Map();
  for (const fill of Array.isArray(fills) ? fills : []) {
    if (!fill || !/^\d{4}-\d{2}-\d{2}$/.test(String(fill.day))) continue;
    const set = what.get(fill.day) || new Set();
    set.add(fill.kind === "buy" ? "bought" : "sold");
    what.set(fill.day, set);
  }
  if (open && !what.has(today)) what.set(today, new Set());
  return [...what.keys()].sort().map((day) => {
    const [y, m, d] = day.split("-").map(Number);
    const name = day === today ? "Today"
      : new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
    const done = [...what.get(day)].sort().join(" + ");
    return { day, today: day === today, label: done ? `${name} · ${done}` : name };
  });
}

/** Above or below the dot for each buy / sell tag: above unless the dot is near the top. Two dots close across
 *  (within `near`, a quick in-and-out): the higher one's tag above, the lower one's below, so neither covers the other. */
export function tagSides(points, height, near = 60) {
  const list = Array.isArray(points) ? points : [];
  const out = list.map((p) => (Number(p?.y) < height * 0.25 ? "below" : "above"));
  for (let i = 1; i < list.length; i += 1) {
    const [prev, p] = [list[i - 1], list[i]];
    if (Math.abs(Number(p.x) - Number(prev.x)) >= near) continue;
    const higher = Number(p.y) < Number(prev.y);
    out[i] = higher ? "above" : "below";
    out[i - 1] = higher ? "below" : "above";
  }
  return out;
}
