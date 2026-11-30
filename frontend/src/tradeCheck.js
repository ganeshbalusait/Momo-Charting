// Size & check (2026-11-30, his "Build it"): how many contracts fit HIS OWN limits, and a
// check list to read before a buy. Pure logic for TradeCheck.jsx (node --test imports it).
//
// Arithmetic only. Nothing here places, changes or blocks an order: the check is a reminder.
// Data: GET /api/momx-scanner/trade-check?symbol= (momx/trade_check.py), which reads saved
// files only - his Schwab fills are read once a day after the close plus at most one manual
// refresh an hour, so "today" is only as fresh as that read and the page says so.

export const TRADE_CHECK_URL = "/api/momx-scanner/trade-check";
export const TRADE_CHECK_LIMITS_URL = "/api/momx-scanner/trade-check/limits";
export const TRADE_CHECK_RESET_URL = "/api/momx-scanner/trade-check/limits/reset";
export const TRADE_CHECK_PLAN_URL = "/api/momx-scanner/trade-check/plan";
export const TRADE_CHECK_VIEW_KEY = "tradeCheck.view";
export const TRADE_CHECK_VIEWS = Object.freeze(["size", "check", "limits"]);

// The same defaults as momx/trade_check.py (the server's copy wins when it answers).
export const DEFAULT_LIMITS = Object.freeze({
  money: 5000,
  maxLossPerTrade: 150,
  maxMoneyPerTrade: 500,
  dailyLossLimit: 300,
  maxTradesPerDay: 3,
  windowStart: "09:35",
  windowEnd: "11:30",
  pauseAfterLossMinutes: 15,
  stopPct: 50,
  spreadWarnPct: 6,
  ivWarnRank: 70,
});

// The Limits form, in order: [key, label, kind, group].
export const LIMIT_FIELDS = Object.freeze([
  ["money", "Trading money", "money", "Money"],
  ["maxLossPerTrade", "Max loss per trade", "money", "Money"],
  ["maxMoneyPerTrade", "Max money per trade", "money", "Money"],
  ["dailyLossLimit", "Daily loss limit", "money", "Each day"],
  ["maxTradesPerDay", "Max trades a day", "count", "Each day"],
  ["windowStart", "Buy window from", "time", "Each day"],
  ["windowEnd", "Buy window to", "time", "Each day"],
  ["pauseAfterLossMinutes", "Pause after a loss (minutes)", "count", "Each day"],
  ["stopPct", "Stop: option down (%)", "percent", "Each option"],
  ["spreadWarnPct", "Spread warning above (%)", "percent", "Each option"],
  ["ivWarnRank", "IV rank warning at", "count", "Each option"],
]);

const SYMBOL = /^[A-Z][A-Z0-9.]{0,9}$/;

export function cleanSymbol(value) {
  const text = String(value ?? "").trim().toUpperCase().replace(/^\$/, "");
  return SYMBOL.test(text) ? text : "";
}

export function tradeCheckUrl(symbol) {
  const s = cleanSymbol(symbol);
  return s ? `${TRADE_CHECK_URL}?symbol=${encodeURIComponent(s)}` : TRADE_CHECK_URL;
}

export function readView(value) {
  return TRADE_CHECK_VIEWS.includes(value) ? value : "size";
}

// "$5,000", "50%", " 1.2 " -> a number; anything else -> null. Never Number(null) = 0.
export function parseAmount(value) {
  if (value == null) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const text = String(value).replace(/[$,%\s]/g, "");
  if (!text || !/^-?\d*\.?\d+$/.test(text)) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

const cents = (n) => Math.round(n * 100) / 100;
const floorCount = (n) => Math.max(0, Math.floor(n + 1e-9));

export function money(value, { sign = false } = {}) {
  const n = Number(value);
  if (value == null || !Number.isFinite(n)) return "—";
  const abs = Math.abs(n);
  const body = abs >= 100 || Number.isInteger(abs) ? Math.round(abs).toLocaleString("en-US") : abs.toFixed(2);
  if (n < 0) return `−$${body}`;
  return `${sign && n > 0 ? "+" : ""}$${body}`;
}

export function price(value) {
  const n = Number(value);
  return value == null || !Number.isFinite(n) ? "—" : `$${n.toFixed(2)}`;
}

// Limits from the server merged over the defaults; a missing or broken field keeps the default.
export function limitsOf(doc) {
  const raw = doc && typeof doc === "object" ? (doc.limits || {}) : {};
  const out = { ...DEFAULT_LIMITS };
  for (const [key, , kind] of LIMIT_FIELDS) {
    if (kind === "time") {
      if (/^\d{2}:\d{2}$/.test(String(raw[key] || ""))) out[key] = raw[key];
    } else {
      const n = parseAmount(raw[key]);
      if (n != null) out[key] = n;
    }
  }
  return out;
}

// The stop that matches his "Stop: option down N%" limit, for a buy price.
export function defaultStop(entry, limits = DEFAULT_LIMITS) {
  const e = parseAmount(entry);
  const pct = parseAmount(limits?.stopPct) ?? DEFAULT_LIMITS.stopPct;
  return e && e > 0 ? cents(e * (1 - pct / 100)) : null;
}

const LIMIT_NAMES = { loss: "Max loss per trade", money: "Max money per trade", room: "Room left today" };

// How many contracts: the SMALLEST of three counts, each from one of his limits.
//   loss : maxLossPerTrade / risk per contract ((entry - stop) x 100)
//   money: maxMoneyPerTrade / cost per contract (entry x 100)
//   room : (dailyLossLimit + today's closed loss) / risk per contract. A profit today adds
//          no room: the limit is about losses, and a win can be given back.
export function sizeTrade({ entry, stop, limits = DEFAULT_LIMITS, closedPnl = 0 } = {}) {
  const e = parseAmount(entry);
  const s = parseAmount(stop);
  if (e == null || e <= 0) return { ok: false, contracts: 0, reason: "No buy price yet." };
  if (s == null || s < 0) return { ok: false, contracts: 0, reason: "Type a stop price for the option." };
  if (s >= e) return { ok: false, contracts: 0, reason: "The stop must be below the buy price." };
  const risk = cents((e - s) * 100);
  const cost = cents(e * 100);
  const lost = Math.min(Number(closedPnl) || 0, 0);
  const room = Math.max(0, cents(Number(limits.dailyLossLimit) + lost));
  const counts = {
    loss: floorCount(Number(limits.maxLossPerTrade) / risk),
    money: floorCount(Number(limits.maxMoneyPerTrade) / cost),
    room: floorCount(room / risk),
  };
  const decides = ["loss", "money", "room"].reduce((best, key) => (counts[key] < counts[best] ? key : best), "loss");
  const contracts = counts[decides];
  const rows = [
    { key: "loss", label: LIMIT_NAMES.loss, count: counts.loss, how: `${money(limits.maxLossPerTrade)} ÷ ${money(risk)} risk` },
    { key: "money", label: LIMIT_NAMES.money, count: counts.money, how: `${money(limits.maxMoneyPerTrade)} ÷ ${money(cost)} cost` },
    { key: "room", label: LIMIT_NAMES.room, count: counts.room,
      how: lost < 0 ? `${money(limits.dailyLossLimit)} limit − ${money(-lost)} lost = ${money(room)}` : `${money(limits.dailyLossLimit)} limit, no loss today` },
  ].map((row) => ({ ...row, decides: row.key === decides }));
  let reason = "";
  if (!contracts) {
    reason = decides === "loss" ? `One contract risks ${money(risk)}, more than your ${money(limits.maxLossPerTrade)} per trade.`
      : decides === "money" ? `One contract costs ${money(cost)}, more than your ${money(limits.maxMoneyPerTrade)} per trade.`
        : room <= 0 ? "No room left today: your daily loss limit is used up."
          : `One contract risks ${money(risk)}, more than the ${money(room)} left today.`;
  }
  return {
    ok: contracts > 0, contracts, decides, rows, reason, room,
    riskPerContract: risk, costPerContract: cost,
    cost: cents(cost * contracts), lossAtStop: cents(risk * contracts),
  };
}

// ---------------------------------------------------------------- the ET clock
const ET_PARTS = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short",
});

export function etNow(date = new Date()) {
  const parts = Object.fromEntries(ET_PARTS.formatToParts(date).map((p) => [p.type, p.value]));
  const hour = Number(parts.hour) % 24;
  return { day: `${parts.year}-${parts.month}-${parts.day}`, minutes: hour * 60 + Number(parts.minute), weekday: parts.weekday };
}

const toMinutes = (hhmm) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || ""));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

export function clockText(minutesOrIso) {
  let minutes = minutesOrIso;
  if (typeof minutesOrIso === "string") {
    const at = new Date(minutesOrIso);
    if (Number.isNaN(at.getTime())) return "";
    minutes = etNow(at).minutes;
  }
  if (!Number.isFinite(minutes)) return "";
  const h = Math.floor(minutes / 60);
  const m = String(minutes % 60).padStart(2, "0");
  return `${h % 12 || 12}:${m} ${h < 12 ? "AM" : "PM"}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function dayText(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd || ""));
  return m ? `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}` : "";
}

// ---------------------------------------------------------------- the check list
const ORDER = { stop: 0, read: 1, ok: 2 };

// Each check: {key, status: "ok" | "read" | "stop", title, text}. STOP = one of his own limits
// says no; READ = worth a look; OK = fine. Sorted stop, read, ok (order kept inside each).
export function runChecks({
  doc = null, limits = DEFAULT_LIMITS, size = null, symbol = "", side = "CALL",
  bid = null, ask = null, spot = null, stopStock = null, expiry = "", now = new Date(),
} = {}) {
  const out = [];
  const add = (key, status, title, text) => out.push({ key, status, title, text });
  const today = doc?.today || {};
  const closed = Number(today.closedPnl) || 0;
  const ticker = cleanSymbol(symbol) || "this ticker";
  const clock = etNow(now);
  const read = today.fromSchwab || {};
  const readDay = read.lastReadAt ? etNow(new Date(read.lastReadAt)).day : "";

  // Schwab: his trades today are known only as of the last read.
  if (!read.lastReadAt) {
    add("schwab", "read", "Today's trades not read yet", "Schwab has not been read yet, so trades and losses today are not counted. Refresh in My Trading.");
  } else if (readDay !== clock.day) {
    add("schwab", "read", "Today's trades not read yet", `Last Schwab read: ${dayText(readDay)} ${clockText(read.lastReadAt)}. Trades today are not counted until a refresh in My Trading.`);
  } else {
    add("schwab", "ok", "Trades read from Schwab", `Read at ${clockText(read.lastReadAt)}. A trade after that is not counted yet.`);
  }

  // Loss today.
  const limit = Number(limits.dailyLossLimit);
  if (today.limitReached || closed <= -limit) {
    add("dayLoss", "stop", "Loss today", `${money(closed)}, past your ${money(limit)} limit.`);
  } else if (size?.ok && closed - size.lossAtStop <= -limit) {
    add("dayLoss", "read", "Loss today", `${money(closed)} of your ${money(limit)} limit. With this trade stopped: ${money(closed - size.lossAtStop)}, past the limit.`);
  } else {
    const after = size?.ok ? ` With this trade stopped: ${money(Math.min(closed, 0) - size.lossAtStop)}.` : "";
    add("dayLoss", "ok", "Loss today", closed < 0 ? `${money(closed)} of your ${money(limit)} limit.${after}` : `No loss today (limit ${money(limit)}).${after}`);
  }

  // Trades today.
  const taken = Number(today.trades) || 0;
  const most = Number(limits.maxTradesPerDay);
  if (taken >= most) add("trades", "stop", "Trades today", `${taken} of your ${most} already taken.`);
  else add("trades", "ok", "Trades today", `This would be ${taken + 1} of your ${most}.`);

  // Loss at the stop.
  if (!size) add("lossAtStop", "read", "Loss at the stop", "No size yet.");
  else if (!size.ok) add("lossAtStop", "stop", "Loss at the stop", size.reason);
  else add("lossAtStop", "ok", "Loss at the stop", `${money(size.lossAtStop)}, inside your ${money(limits.maxLossPerTrade)} per trade.`);

  // Time of day, holidays, half days.
  const market = doc?.market || {};
  const closeAt = toMinutes(market.closeAt) ?? 16 * 60;
  const from = toMinutes(limits.windowStart);
  const to = toMinutes(limits.windowEnd);
  const isWeekend = clock.weekday === "Sat" || clock.weekday === "Sun";
  if (market.open === false || isWeekend) {
    add("time", "stop", "Time of day", market.note || "The market is closed today.");
  } else if (clock.minutes < 9 * 60 + 30 || clock.minutes >= closeAt) {
    add("time", "stop", "Time of day", `${clockText(clock.minutes)}: the market is closed now${market.halfDay ? ` (half day, closes ${clockText(closeAt)})` : ""}.`);
  } else if (from != null && to != null && (clock.minutes < from || clock.minutes >= to)) {
    add("time", "read", "Outside your buy window", `${clockText(clock.minutes)}. Your window is ${clockText(from)} to ${clockText(to)}.`);
  } else {
    add("time", "ok", "Time of day", `${clockText(clock.minutes)}, inside your ${clockText(from)} to ${clockText(to)} window.${market.halfDay ? ` Half day: closes ${clockText(closeAt)}.` : ""}`);
  }

  // The spread.
  const b = parseAmount(bid);
  const a = parseAmount(ask);
  if (b == null || a == null || a <= 0 || b < 0 || b > a) {
    add("spread", "read", "Spread", "No bid and ask right now.");
  } else {
    // The spread as a share of the middle price (the usual way options quote it).
    const pct = (a - b) / ((a + b) / 2) * 100;
    const lose = cents((a - b) * 100 * Math.max(1, size?.contracts || 1));
    const text = `Bid ${price(b)}, ask ${price(a)}: ${Math.round(pct)}% of the price. Buying at the ask and selling at the bid right away loses about ${money(lose)}.`;
    add("spread", pct > Number(limits.spreadWarnPct) ? "read" : "ok", pct > Number(limits.spreadWarnPct) ? "Wide spread" : "Spread", text);
  }

  // Right after a loss.
  const last = today.lastLoss;
  const pause = Number(limits.pauseAfterLossMinutes) || 0;
  const lastAt = last?.at ? new Date(last.at) : null;
  const ago = lastAt && !Number.isNaN(lastAt.getTime()) ? Math.floor((now.getTime() - lastAt.getTime()) / 60000) : null;
  if (pause > 0 && ago != null && ago >= 0 && ago < pause) {
    add("pause", "read", "Right after a loss", `Your last trade (${last.symbol || "?"}) closed ${ago} minute${ago === 1 ? "" : "s"} ago at ${money(last.pnl)}. Your pause after a loss is ${pause} minutes.`);
  } else {
    add("pause", "ok", "Not right after a loss", last?.at ? `Last loss closed at ${clockText(last.at)}.` : "No losing trade today.");
  }

  // The stock against the stop.
  const sp = parseAmount(spot);
  const ss = parseAmount(stopStock);
  if (sp != null && ss != null && sp > 0 && ss > 0) {
    const put = String(side).toUpperCase().startsWith("P");
    const through = put ? sp >= ss : sp <= ss;
    if (through) add("stopSide", "stop", "Stock already at the stop", `${ticker} ${price(sp)} is already ${put ? "at or above" : "at or below"} the stop at ${price(ss)}.`);
    else add("stopSide", "ok", put ? "Stop above the price" : "Stop below the price", `${ticker} ${price(sp)} is ${put ? "below" : "above"} the stop at ${price(ss)}.`);
  }

  // Earnings before expiry.
  const earn = doc?.earnings;
  if (earn?.date) {
    if (expiry && earn.date <= String(expiry).slice(0, 10)) add("earnings", "read", "Earnings before expiry", `${ticker} reports on ${dayText(earn.date)}, before this option expires ${dayText(expiry)}.`);
    else add("earnings", "ok", "No earnings before expiry", `Next ${ticker} earnings: ${dayText(earn.date)}.`);
  } else if (cleanSymbol(symbol)) {
    add("earnings", "ok", "No earnings before expiry", `No earnings date on file for ${ticker}.`);
  }

  // Already holding it.
  const held = Array.isArray(doc?.holding) ? doc.holding : [];
  if (held.length) {
    const n = held.reduce((sum, h) => sum + (Number(h.quantity) || 0), 0);
    add("holding", "read", `Already holding ${ticker}`, `You hold ${n} ${ticker} option contract${n === 1 ? "" : "s"} at Schwab (as of the last read).`);
  } else if (cleanSymbol(symbol)) {
    add("holding", "ok", `Not already holding ${ticker}`, `No ${ticker} option in your Schwab account (as of the last read).`);
  }

  // Is the option expensive: IV rank over the saved days.
  const iv = doc?.iv;
  if (iv && iv.rank != null) {
    const high = Number(iv.rank) >= Number(limits.ivWarnRank);
    add("iv", high ? "read" : "ok", high ? "Option priced high" : "Option price level",
      `IV rank ${iv.rank}: today's IV ${Number(iv.current).toFixed(0)}% against ${Number(iv.low).toFixed(0)}% to ${Number(iv.high).toFixed(0)}% over the last ${iv.days} saved days.${high ? " You pay more for the same move." : ""}`);
  } else if (iv) {
    add("iv", "ok", "Option price level", iv.note || "Not enough saved days for an IV rank yet.");
  }

  return out.map((c, i) => ({ c, i })).sort((x, y) => ORDER[x.c.status] - ORDER[y.c.status] || x.i - y.i).map(({ c }) => c);
}

export function checkSummary(checks = []) {
  const count = { ok: 0, read: 0, stop: 0 };
  for (const c of checks) count[c.status] = (count[c.status] || 0) + 1;
  const headline = count.stop ? `${count.stop} stop${count.stop === 1 ? "" : "s"}${count.read ? `, ${count.read} to read` : ""}`
    : count.read ? `${count.ok} fine, ${count.read} to read` : `All ${count.ok} fine`;
  const tab = count.stop ? `Check · ${count.stop} stop${count.stop === 1 ? "" : "s"}` : count.read ? `Check · ${count.read} to read` : "Check";
  return { ...count, headline, tab };
}

// The Limits form: the typed text for each field, from limits.
export function limitsDraft(limits = DEFAULT_LIMITS) {
  const out = {};
  for (const [key, , kind] of LIMIT_FIELDS) {
    const v = limits[key];
    out[key] = kind === "money" ? `$${Number(v).toLocaleString("en-US")}` : kind === "percent" ? `${v}%` : String(v);
  }
  return out;
}

// The draft as the body of POST .../limits (the server validates and answers in words).
export function limitsBody(draft = {}) {
  const out = {};
  for (const [key, , kind] of LIMIT_FIELDS) {
    if (draft[key] == null) continue;
    out[key] = kind === "time" ? String(draft[key]).trim() : (parseAmount(draft[key]) ?? String(draft[key]));
  }
  return { limits: out };
}

// The plan saved to his journal (POST .../plan).
export function planBody({ symbol, contract, size, entry, stop, checks }) {
  return {
    symbol: cleanSymbol(symbol), contract: String(contract || ""), qty: size?.contracts || 0,
    entry: parseAmount(entry), stop: parseAmount(stop), lossAtStop: size?.lossAtStop ?? null,
    checks: (checks || []).map((c) => ({ key: c.key, status: c.status, text: `${c.title}: ${c.text}`.slice(0, 300) })),
  };
}

// A reply's error in words (the server sends {"error": sentence}).
export function replyError(status, body) {
  if (status === 403) return "Only the app owner can use Size & check.";
  const text = body && typeof body === "object" ? body.error : "";
  return text ? String(text) : `The server did not answer (${status || "no reply"}).`;
}
