// Bot page "Webull practice" section (2026-12-01, his "In our app use the switch in bot I can choose",
// "Default margin"): where chart trades go (Off / Cash / Margin / Both), both Webull practice accounts
// as Webull itself shows them, the app's trades there next to the simulation, today's orders, and the
// red banner when something is still unsold at 3:58 PM. Data: GET /api/momx-scanner/ticker-trader/webull
// (momx/webull_paper.py view()). Every word and number comes from here so it is tested without a browser.

export const WEBULL_URL = "/api/momx-scanner/ticker-trader/webull";
export const WEBULL_MODE_URL = "/api/momx-scanner/ticker-trader/webull-mode";
export const WEBULL_STOP_URL = "/api/momx-scanner/ticker-trader/webull-stop";
export const WEBULL_MODES = [["off", "Off"], ["cash", "Cash"], ["margin", "Margin"], ["both", "Both"]];
export const WEBULL_DEFAULT_MODE = "margin";
export const NO_KEYS_TEXT = "Webull practice keys are not set.";

const ACTIVE = new Set(["buying", "open", "selling"]);
const num = (value) => (value === null || value === undefined || value === "" ? null : Number.isFinite(Number(value)) ? Number(value) : null);
const cents = (n) => Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const tone = (value) => { const n = num(value); return n === null ? "" : Math.round(n * 100) > 0 ? "is-up" : Math.round(n * 100) < 0 ? "is-down" : ""; };

/** "$5,062.66" / "−$3.50" */
export function webullMoney(value) {
  const n = num(value);
  if (n === null) return "–";
  return (Math.round(n * 100) < 0 ? "−$" : "$") + cents(n);
}

/** "+$66.00" / "−$12.00" / "$0.00" */
export function webullSigned(value) {
  const n = num(value);
  if (n === null) return "–";
  const c = Math.round(n * 100);
  return (c > 0 ? "+$" : c < 0 ? "−$" : "$") + cents(n);
}

/** Every 3 s while one of the app's Webull trades is open, else every 10 s (the engine's own pace). */
export function webullPollMs(view) {
  return (view?.legs || []).some((leg) => ACTIVE.has(leg?.status)) ? 3000 : 10000;
}

const strikeText = (strike) => { const n = num(strike); return n === null ? "" : String(n); };
const sideWord = (side) => (String(side || "").toUpperCase().startsWith("P") ? "Put" : "Call");

/** "NVDA261205C00104000" (Webull's OCC symbol) -> "NVDA 104 Call"; anything else as it is. */
export function contractName(symbol) {
  const m = /^([A-Z.]+)\s*(\d{6})([CP])(\d{8})$/.exec(String(symbol || "").toUpperCase());
  if (!m) return String(symbol || "");
  return `${m[1]} ${strikeText(Number(m[4]) / 1000)} ${m[3] === "P" ? "Put" : "Call"}`;
}

/** The server's ET stamp read by its own clock digits: "as of 3:58:20 PM". */
export function asOfText(stamp) {
  const m = /T(\d{2}):(\d{2}):(\d{2})/.exec(String(stamp || ""));
  if (!m) return "";
  const h = Number(m[1]);
  return `as of ${h % 12 || 12}:${m[2]}:${m[3]} ${h < 12 ? "AM" : "PM"}`;
}

const etClock = (date, seconds = false) => {
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit",
      ...(seconds ? { second: "2-digit" } : {}), hour12: true }).formatToParts(date);
    const get = (type) => parts.find((p) => p.type === type)?.value || "";
    return { hm: `${get("hour")}:${get("minute")}`, period: get("dayPeriod") };
  } catch {
    return { hm: "", period: "" };
  }
};

/** When an order was placed: an ET stamp's own digits, or epoch seconds / milliseconds in ET. */
function orderTime(at) {
  if (at === null || at === undefined || at === "") return "";
  const n = num(at);
  if (n !== null) {
    const c = etClock(new Date(n > 1e12 ? n : n * 1000));
    return c.hm ? `${c.hm} ${c.period}` : "";
  }
  const m = /T(\d{2}):(\d{2})/.exec(String(at));
  if (!m) return "";
  const h = Number(m[1]);
  return `${h % 12 || 12}:${m[2]} ${h < 12 ? "AM" : "PM"}`;
}
const orderSortKey = (at) => { const n = num(at); if (n !== null) return n > 1e12 ? n : n * 1000; const t = Date.parse(String(at || "")); return Number.isFinite(t) ? t : 0; };

/** "Can't read Webull right now (10:41)." with the ET clock of the failed read. */
export function readFailText(date = new Date()) {
  const { hm } = etClock(date);
  return hm ? `Can't read Webull right now (${hm}).` : "Can't read Webull right now.";
}

/** Why a switch tap did not save. */
export function modeFailText(status, body) {
  if (status === 403) return "Only the owner can change where chart trades go.";
  if (body && typeof body.error === "string" && body.error) return body.error;
  return "The switch did not save. Try again.";
}

// ---- The account box, laid out like Webull's Assets page (2026-12-02, his "I want like this position in our app").
// Numbers are Webull's own; percents are worked out the way Webull shows them (P&L over what it stood on before it).
const plain = (value) => { const n = num(value); return n === null ? "–" : (Math.round(n * 100) < 0 ? "−" : "") + cents(n); };
const signed = (value) => { const n = num(value); if (n === null) return "–"; const c = Math.round(n * 100); return (c > 0 ? "+" : c < 0 ? "−" : "") + cents(n); };
const pctOf = (pct) => { const n = num(pct); if (n === null) return ""; const c = Math.round(n * 100); return (c > 0 ? "+" : c < 0 ? "−" : "") + Math.abs(n).toFixed(2) + "%"; };
const pctOver = (pl, total) => { const p = num(pl), t = num(total); if (p === null || t === null || t - p <= 0) return ""; return pctOf((p / (t - p)) * 100); };
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Net Account Value, Day's P&L, Open P&L, Market Value, Cash Balance, Intraday / Overnight / Options BP. */
export function accountSummary(account) {
  const a = account || {};
  const bp = [
    { key: "cash", label: "Cash Balance", value: plain(a.cash) },
    a.intradayBp !== null && a.intradayBp !== undefined ? { key: "intraday", label: "Intraday BP", value: plain(a.intradayBp) } : null,
    a.overnightBp !== null && a.overnightBp !== undefined ? { key: "overnight", label: "Overnight BP", value: plain(a.overnightBp) } : null,
    { key: "options", label: "Options BP", value: plain(a.buyingPower) },
  ].filter(Boolean);
  return {
    value: num(a.value) === null ? "–" : `$${cents(a.value)}`,
    dayPl: signed(a.dayPl), dayPct: pctOver(a.dayPl, a.value), dayTone: tone(a.dayPl),
    openPl: signed(a.openPl), openPct: pctOver(a.openPl, a.marketValue), openTone: tone(a.openPl),
    marketValue: plain(a.marketValue), bp,
  };
}

/** A weekly expiry is any day but the month's third Friday. */
const isWeekly = (y, m, d) => { const day = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); return !(day === 5 && d >= 15 && d <= 21); };

/** My Positions, as Webull's table: "NVDA $155" over "02 Dec 26 (W) Call 100"; Mkt Value / Qty; Open P&L and %;
 *  Last / Avg price; Day's P&L and %. A position his own Webull trade opened says Placed in Webull. */
export function positionTable(account, today = "") {
  return (account?.positions || []).map((p, i) => {
    const m = /^([A-Z.]+)\s*(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/.exec(String(p.symbol || "").toUpperCase());
    const value = num(p.value), pl = num(p.pl), day = num(p.dayPl), last = num(p.last), cost = num(p.cost);
    let title = String(p.symbol || ""), sub = "Shares", expiresToday = false;
    if (m) {
      const [, ticker, yy, mm, dd, cp, strike] = m;
      const expiry = `20${yy}-${mm}-${dd}`;
      expiresToday = expiry === today;
      title = `${ticker} $${strikeText(Number(strike) / 1000)}`;
      sub = `${dd} ${MON[Number(mm) - 1]} ${yy}${isWeekly(2000 + Number(yy), Number(mm), Number(dd)) ? " (W)" : ""} ${cp === "P" ? "Put" : "Call"} 100`;
    }
    const lastText = last === null ? "–" : last < 1 && Math.round(last * 1000) % 10 ? last.toFixed(3) : last.toFixed(2);
    return {
      key: `${p.symbol || "pos"}-${i}`, title, sub, expiresToday,
      value: plain(value), qty: String(num(p.qty) ?? 0),
      openPl: signed(pl), openPct: num(p.plPct) !== null ? pctOf(p.plPct) : pctOver(pl, value), openTone: tone(pl),
      last: lastText, avg: cost === null ? "–" : `$${cents(cost)}`,
      dayPl: day === null ? "–" : signed(day), dayPct: day === null ? "" : pctOver(day, value), dayTone: tone(day),
      placedInWebull: p.ours === false,
    };
  });
}

const STATUS_WORDS = [
  [/^FILLED$/, "Filled", "is-up"], [/PART/, "Part filled", ""], [/CANCEL+ED$/, "Cancelled", "is-down"],
  [/REJECT|FAIL|REFUSE/, "Refused", "is-down"], [/EXPIRED/, "Expired", "is-down"],
  [/SUBMIT|PENDING|NEW|WORKING|SENDING|OPEN|ACCEPT/, "Working", ""],
];
function orderStatus(status) {
  const s = String(status || "").toUpperCase();
  for (const [re, word, t] of STATUS_WORDS) if (re.test(s)) return { word, tone: t };
  return { word: s ? s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, " ") : "–", tone: "" };
}

/** Today's orders (open ones are in both lists: shown once), newest first. */
export function orderRows(account) {
  const seen = new Map();
  for (const group of ["openOrders", "todayOrders"]) {
    for (const o of account?.[group] || []) {
      const key = o?.id ? String(o.id) : `${group}-${seen.size}`;
      if (!seen.has(key)) seen.set(key, o);
    }
  }
  return [...seen.entries()]
    .sort((a, b) => orderSortKey(b[1].at) - orderSortKey(a[1].at))
    .map(([key, o]) => {
      const st = orderStatus(o.status);
      const side = String(o.side || "").toUpperCase() === "SELL" ? "Sell" : "Buy";
      const filled = num(o.filled) || 0;
      const what = filled > 0 && num(o.price) !== null ? `${filled} at ${webullMoney(o.price)}` : num(o.limit) !== null ? `limit ${webullMoney(o.limit)}` : "";
      const when = orderTime(o.at);
      return {
        key, title: `${side} ${num(o.qty) ?? ""} ${contractName(o.symbol)}`.replace(/\s+/g, " ").trim(),
        sub: [what, when].filter(Boolean).join(" · "), status: st.word, tone: st.tone, placedInWebull: o.ours === false,
      };
    });
}

/** A finished leg says why it ended (the engine's closeReason); a live one says what it is doing. */
function legStatus(leg) {
  const s = String(leg?.status || "");
  const why = String(leg?.closeReason || "").trim();
  if (s === "closed" || s === "cancelled") return why || (s === "closed" ? "Closed" : "Cancelled");
  return s === "buying" ? "Buying" : s === "selling" ? "Selling" : "Open";
}

const REFUSALS = new Set(["Refused by Webull", "No Webull account"]);

/** Webull's own words for a refused buy: the buy order's message, else the newest refusal in the leg's events. */
function refusalNote(leg) {
  if (!REFUSALS.has(String(leg?.closeReason || ""))) return "";
  const msg = String(leg?.buy?.message || "").trim();
  if (msg) return `Webull said: ${msg}`;
  const events = Array.isArray(leg?.events) ? leg.events : [];
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const text = String(events[i]?.text || "").trim();
    if (/refus|no webull/i.test(text)) return text;
  }
  return "";
}

/** Stop is offered on a leg that is buying, open or selling, unless a stop or a sell-off is already under way. */
export function canStopLeg(leg) {
  return !!leg && ACTIVE.has(leg.status) && !leg.stopAsked && !leg.sellAll;
}

/** Why a Stop tap did not go through. */
export function stopFailText(status, body) {
  if (status === 403) return "Only the owner can stop a Webull trade.";
  if (body && typeof body.error === "string" && body.error) return body.error;
  return "Stop did not reach the app. Try again.";
}

/** A trade's P&L as a percent of what it cost (price x contracts x 100), one decimal: "+30.4%", "" when unknown.
 * (2026-12-03 his "Add percentage also" on Today's trades.) */
export function tradePct(pl, price, qty) {
  const p = num(pl), cost = (num(price) ?? 0) * (num(qty) ?? 0) * 100;
  if (p === null || !(cost > 0)) return "";
  const pct = (p / cost) * 100, tenths = Math.round(pct * 10);
  return (tenths > 0 ? "+" : tenths < 0 ? "−" : "") + Math.abs(pct).toFixed(1) + "%";
}

function simText(sim) {
  if (!sim || typeof sim !== "object") return "Simulation: not bought";
  if (num(sim.pl) !== null) {
    const pct = tradePct(sim.pl, sim.entry, sim.qty);
    return `Simulation: ${webullSigned(sim.pl)}${pct ? ` · ${pct}` : ""}`;   // the amount and its % stay on one line
  }
  if (num(sim.entry) !== null) return `Simulation: ${num(sim.qty) ?? ""} bought at ${webullMoney(sim.entry)}`.replace(/: +b/, ": b");
  return "Simulation: not bought";
}

/** The app's own trades in Webull, one row per account, with the simulation's result under the P&L. */
// 2026-12-08 (his "I dont see the entry, exit & stop loss"): the numbers behind levelItems, for the chart.
function chartLevelsOf(leg) {
  const lv = leg && leg.levels && typeof leg.levels === "object" ? leg.levels : {};
  const pick = (...vals) => { for (const v of vals) { const n = num(v); if (n !== null && n > 0) return n; } return null; };
  return {
    stopStock: pick(lv.stopStock, leg?.stopStock), targetStock: pick(lv.targetStock, leg?.targetStock),
    target: pick(lv.target), optionStop: pick(lv.optionStop), trailStop: pick(lv.trailStop),
    side: String(leg?.side || "").toUpperCase().startsWith("P") ? "PUT" : "CALL",
    strike: num(leg?.strike) > 0 ? num(leg.strike) : null, expiry: isoDay(leg?.expiry) || null,
  };
}

// 2026-12-03 (his "Just show here 1. Targets and stop loss"): the levels the exit rule works to, the one hit marked.
// 2026-12-08 (his "Add the percentage also for target/SL"): each option level carries its percent from the price paid.
function levelItems(levels, paid) {
  if (!levels || typeof levels !== "object") return [];
  const money = (v) => `$${Number(v).toFixed(2)}`;
  const base = num(paid) > 0 ? num(paid) : null;
  const pct = (v, fallback = "") => {
    if (!base) return fallback;
    const p = ((Number(v) - base) / base) * 100;
    const shown = Math.abs(p).toFixed(0);
    return Number(shown) === 0 ? " (0%)" : ` (${p > 0 ? "+" : "−"}${shown}%)`;
  };
  const out = [];
  if (num(levels.targetStock) !== null) {
    // review 2026-12-07: his own dragged target, first; marked hit when it sold the leg
    const level = Number(levels.targetStock).toFixed(2);
    out.push(levels.targetStockHit ? { text: `Your target ${level} hit`, cls: "is-hit" } : { text: `Your target ${level}`, cls: "" });
  }
  if (num(levels.target) !== null) {
    out.push(levels.targetHit ? { text: `Target ${money(levels.target)}${pct(levels.target)} hit`, cls: "is-hit" } : { text: `Target ${money(levels.target)}${pct(levels.target, " (+100%)")}`, cls: "" });
  }
  if (num(levels.trailStop) !== null) out.push({ text: `Trailing stop ${money(levels.trailStop)}${pct(levels.trailStop)}`, cls: "" });
  if (num(levels.optionStop) !== null) {
    out.push(levels.stopHit === "option" ? { text: `Option stop ${money(levels.optionStop)}${pct(levels.optionStop)} hit`, cls: "is-stop-hit" }
      : { text: `Option stop ${money(levels.optionStop)}${pct(levels.optionStop, ` (−${Number(levels.stopPct) > 0 ? Number(levels.stopPct) : 50}%)`)}`, cls: "" });
  }
  if (num(levels.stopStock) !== null) {
    const level = Number(levels.stopStock).toFixed(2);
    out.push(levels.stopHit === "stock" ? { text: `Stock stop ${level} hit`, cls: "is-stop-hit" } : { text: `Stock stop ${level}`, cls: "" });
  }
  return out;
}

export function legRows(view) {
  const legs = view?.legs || [];
  // Stop stops the whole entry: name every account it is still live in when that is more than one
  const stopLabel = (leg) => {
    const names = new Set(legs.filter((l) => l && l.entryId && l.entryId === leg.entryId && ACTIVE.has(l.status))
      .map((l) => l.account));
    return names.has("cash") && names.has("margin") ? "Stop (Cash + Margin)" : "Stop";
  };
  return legs.map((leg, i) => ({
    key: `${leg.entryId || "leg"}-${leg.account || i}`,
    title: `${leg.ticker || ""} ${strikeText(leg.strike)} ${sideWord(leg.side)} · ${leg.name || leg.account || ""}`.replace(/\s+/g, " ").trim(),
    paid: num(leg.paid) === null ? "" : webullMoney(leg.paid),
    held: `${num(leg.held) ?? 0} held`,
    sold: `${num(leg.sold) ?? 0} sold`,
    pl: num(leg.pl) === null ? "" : webullSigned(leg.pl),
    plPct: tradePct(leg.pl, leg.paid, leg.filled),
    tone: tone(leg.pl),
    status: legStatus(leg),
    sim: simText(leg.sim),
    simTone: tone(leg.sim?.pl),   // 2026-12-08 his "Positive trade make color green and red for loss"
    chart: legChartLink(leg),
    // the simple chart's buy / sell points; a finished trade with fills opens that chart too (no Full chart)
    fills: legFills(leg),
    ticker: /^[A-Z][A-Z0-9.\-]{0,11}$/.test(String(leg.ticker || "").trim().toUpperCase()) ? String(leg.ticker).trim().toUpperCase() : "",
    open: ACTIVE.has(leg.status),
    waiting: leg.waiting === true ? "Waiting for a fresh bid" : "",
    note: refusalNote(leg),
    error: ACTIVE.has(leg.status) && typeof leg.error === "string" && leg.error.trim() ? `Could not reach Webull just now (${leg.error.trim()}). The app tries again.` : "",
    entryId: leg.entryId || "",
    canStop: canStopLeg(leg),
    stopLabel: stopLabel(leg),
    stopping: ACTIVE.has(leg.status) && (leg.sellAll || leg.stopAsked) ? "Selling all" : "",
    levels: levelItems(leg.levels, leg.paid),
    // raw numbers for the simple chart's lines on a finished trade (webullTradeChart.finishedTradeMarks)
    chartLevels: chartLevelsOf(leg),
    outcome: String(leg.outcome?.label || ""),
    outcomeKey: String(leg.outcome?.key || ""),
    outcomeDetail: String(leg.outcome?.detail || ""),
  }));
}

// 2026-12-08 (his "Show that also where it hit ?" on the simple trade chart): where the trade was bought and sold,
// to the second, with the price and why it sold (the exit rule's own event just before the fill). Webull-side closes
// ("Closed in Webull") count too. Each fill is placed on that day's stock line by the chart.
const EXIT_WHY = [
  [/^Your target/i, "Your target"], [/^Up 100%/i, "Up 100%"], [/^Trailing stop/i, "Trailing stop"],
  [/^Stock stop/i, "Stock stop"], [/^Option stop/i, "Option stop"], [/^Stop pressed/i, "You pressed Stop"],
  [/expiry day/i, "Expiry day 3:50 PM"],
];
const toSec = (value) => {
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : null;
  const ms = Date.parse(String(value || ""));
  return Number.isFinite(ms) ? ms / 1000 : null;
};
/** "YYYY-MM-DD" on the ET calendar for epoch seconds. */
export function etDayOf(sec) {
  return new Date(sec * 1000).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
}
function etClockOf(sec) {
  return new Date(sec * 1000).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
}
function sellWhy(events, at) {
  // The exit rule writes why it sells a moment before the sell is sent, then "Sold" when it fills: the last reason
  // at or before the fill, not crossing an earlier fill.
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i];
    const evAt = toSec(ev?.at);
    if (evAt === null || evAt > at + 2) continue;
    const text = String(ev?.text || "");
    const hit = EXIT_WHY.find(([re]) => re.test(text));
    if (hit) return hit[1];
    if (/^(Bought|Sold) /.test(text) && evAt < at - 1) return "";
  }
  return "";
}

/** [{key, kind: "buy"|"sell", at (epoch s), day (ET), time, qty, price, why, tone, label, short}], oldest first. */
export function legFills(leg) {
  if (!leg || typeof leg !== "object") return [];
  const events = Array.isArray(leg.events) ? leg.events : [];
  const paid = num(leg.paid) ?? num(leg.buy?.price);
  const money = (v) => `$${Number(v).toFixed(2)}`;
  const out = [];
  const add = (kind, at, qty, price, why, index) => {
    if (at === null || !(qty > 0)) return;
    const priced = num(price) > 0 ? num(price) : null;
    const word = kind === "buy" ? "Bought" : "Sold";
    const tone = kind === "buy" ? "buy" : priced !== null && paid > 0 ? (priced >= paid ? "up" : "down") : "down";
    // 2026-12-08 his "Sold I don't see the percentage": a sell says how far it sold from the price paid.
    let pct = "";
    if (kind === "sell" && priced !== null && paid > 0) {
      const p = ((priced - paid) / paid) * 100;
      const shown = Math.abs(p).toFixed(0);
      pct = Number(shown) === 0 ? " (0%)" : ` (${p > 0 ? "+" : "−"}${shown}%)`;
    }
    out.push({
      key: `${kind}-${index}`, kind, at, day: etDayOf(at), time: etClockOf(at), qty, price: priced, why, tone,
      label: `${word} ${qty}${priced !== null ? ` at ${money(priced)}${pct}` : ""}${why ? ` · ${why}` : ""}`,
      short: `${kind === "buy" ? "B" : "S"} ${qty}${priced !== null ? ` @${priced.toFixed(2)}` : ""}`,
    });
  };
  const buy = leg.buy && typeof leg.buy === "object" ? leg.buy : null;
  if (buy) add("buy", toSec(buy.filledAt), num(buy.filled), buy.price ?? leg.paid, "", 0);
  (Array.isArray(leg.sells) ? leg.sells : []).forEach((sell, i) => {
    const at = toSec(sell?.filledAt);
    if (at !== null) add("sell", at, num(sell.filled), sell.price, sellWhy(events, at), i);
  });
  (Array.isArray(leg.outsideCloses) ? leg.outsideCloses : []).forEach((close, i) => {
    add("sell", toSec(close?.at), num(close?.n), close?.price, "Closed in Webull", `w${i}`);
  });
  return out.sort((a, b) => a.at - b.at);
}

// 2026-12-08 (his "When I click the open position take me to the chart ... with trade took entry/target/stop loss.
// I can move SL or target"): an open leg opens Charts & OI on its ticker with the chart's trade card set to that very
// contract, his fill, his contracts, his stock stop and his target. Dragging Stop or Target there already moves the
// running Webull trade (move-stop / move-target by entryId), so this only has to get him there.
const isoDay = (value) => {
  const digits = String(value || "").replace(/\D/g, "");
  return /^\d{8}$/.test(digits) ? `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}` : "";
};

/** {ticker, side, expiry, strike, entry, contracts, stop, target} for a live leg; null when it is finished or a
 *  detail is missing (nothing to show on the chart). */
export function legChartLink(leg) {
  if (!leg || !ACTIVE.has(leg.status)) return null;
  const ticker = String(leg.ticker || "").trim().toUpperCase();
  const expiry = isoDay(leg.expiry);
  const strike = num(leg.strike);
  if (!/^[A-Z][A-Z0-9.\-]{0,11}$/.test(ticker) || !expiry || !(strike > 0)) return null;
  const paid = num(leg.paid), held = num(leg.held), qty = num(leg.qty), stop = num(leg.stopStock), target = num(leg.targetStock);
  return {
    ticker, side: String(leg.side || "").toUpperCase().startsWith("P") ? "PUT" : "CALL", expiry, strike,
    entry: paid > 0 ? paid : null,
    contracts: held > 0 ? held : qty > 0 ? qty : 1,
    stop: stop > 0 ? stop : null,
    target: target > 0 ? target : null,
    // The exit rule's own levels, as option prices (the Bot page's "Target $0.82 (+100%)" and "Option stop $0.10").
    ruleTarget: num(leg.levels?.target) > 0 ? num(leg.levels.target) : null,
    optionStop: num(leg.levels?.optionStop) > 0 ? num(leg.levels.optionStop) : null,
    // Up 100% the rule trails (the journal's "Trailing stop $0.60"): drawn too (2026-12-08 "I want journal target/SL").
    trailStop: num(leg.levels?.trailStop) > 0 ? num(leg.levels.trailStop) : null,
  };
}

/** The chart trade card's saved plan for that leg, merged into `plan` (the ticker's saved plan or undefined).
 *  The same contract already on the card keeps its own fill point (entrySpot) and drawing choices; another
 *  contract (or none) is replaced. Side is fixed (Auto off) so the card never flips to the other side. */
export function legChartPlan(plan, link) {
  if (!link) return plan;
  const same = plan && typeof plan === "object" && String(plan.expiry || "").slice(0, 10) === link.expiry
    && Number(plan.strike) === link.strike && String(plan.side || "CALL").toUpperCase() === link.side;
  const base = same ? { ...plan } : {};
  const out = { ...base, side: link.side, auto: false, both: false, expiry: link.expiry, strike: link.strike,
    contracts: link.contracts, hidden: false, fromTrade: true };
  if (link.entry) out.entry = link.entry;
  // The chart draws the trade's own exits (chartProjectRoi.js tradeExit), not its levels (2026-12-08).
  if (link.ruleTarget || link.optionStop || link.trailStop) {
    out.tradeExit = { target: link.ruleTarget || null, optionStop: link.optionStop || null, trailStop: link.trailStop || null };
  }
  else delete out.tradeExit;
  if (link.stop) out.stop = link.stop; else delete out.stop;
  if (link.target) { out.target = link.target; out.targetKey = "target"; }
  return out;
}

/** Minutes since midnight on the ET clock. */
function etMinutes(date) {
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
    const get = (type) => Number(parts.find((p) => p.type === type)?.value);
    return get("hour") * 60 + get("minute");
  } catch {
    return null;
  }
}
const ALERT_MINUTES = 15 * 60 + 58;

/** The red banner's words, "" when nothing is left unsold. From 3:58 PM ET it is the end-of-day warning; before
 *  that a leg is listed only when Webull keeps refusing the sell. */
export function unsoldBanner(view, now = new Date()) {
  const rows = (view?.unsold || []).map((u) => String(u?.text || "").trim()).filter(Boolean);
  if (!rows.length) return "";
  const m = etMinutes(now);
  const lead = m === null || m >= ALERT_MINUTES ? "Still not sold at 3:58 PM." : "Not sold yet: Webull keeps refusing the sell.";
  return `${lead} ${rows.join(" ")}`;
}

// 2026-12-02 (his "It choose margin account but why I see cash account details?", asked twice): Cash or Margin shows
// only that account (its box, its orders, its P&L); Both and Off show both. The chosen account is marked with this tag.
export const TARGET_TEXT = "Chart trades go here";

/** The account keys to show: the chosen one (Cash / Margin), plus any account with a live chart trade or something
 *  unsold, so a live trade is never hidden. Both, Off, or a chosen account that is not on the keys: all of them. */
export function shownAccounts(accounts, mode, view) {
  const list = Array.isArray(accounts) ? accounts : [];
  const all = new Set(list.map((a) => a?.key));
  if ((mode !== "cash" && mode !== "margin") || !all.has(mode)) return all;
  const shown = new Set([mode]);
  for (const leg of Array.isArray(view?.legs) ? view.legs : []) if (ACTIVE.has(leg?.status) && all.has(leg.account)) shown.add(leg.account);
  for (const row of Array.isArray(view?.unsold) ? view.unsold : []) if (all.has(row?.account)) shown.add(row.account);
  return shown;
}

/** The cards in showing order: [{account, target}], only the shown accounts. Targets first, otherwise Webull's order. */
export function tradeCards(accounts, mode, view) {
  const list = Array.isArray(accounts) ? accounts : [];
  const shown = shownAccounts(list, mode, view);
  const isTarget = (a) => mode === "both" ? a.key === "cash" || a.key === "margin" : a.key === mode;
  const cards = list.filter((a) => shown.has(a?.key)).map((account) => ({ account, target: isTarget(account) }));
  return [...cards.filter((c) => c.target), ...cards.filter((c) => !c.target)];
}
