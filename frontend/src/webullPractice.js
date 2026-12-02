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

/** Account value, Cash, Buying power, Today P&L, Open P&L: Webull's own numbers. */
export function accountTiles(account) {
  const a = account || {};
  return [
    { key: "value", label: "Account value", value: webullMoney(a.value), tone: "" },
    { key: "cash", label: "Cash", value: webullMoney(a.cash), tone: "" },
    { key: "buyingPower", label: "Buying power", value: webullMoney(a.buyingPower), tone: "" },
    { key: "dayPl", label: "Today P&L", value: webullSigned(a.dayPl), tone: tone(a.dayPl) },
    { key: "openPl", label: "Open P&L", value: webullSigned(a.openPl), tone: tone(a.openPl) },
  ];
}

/** What the account holds now; positions the app did not buy say "Placed in Webull". */
export function positionRows(account) {
  return (account?.positions || []).map((p, i) => {
    const cost = num(p.cost);
    return {
      key: `${p.symbol || "pos"}-${i}`, title: contractName(p.symbol),
      sub: `${num(p.qty) ?? 0} held${cost !== null ? ` · cost ${webullMoney(cost)}` : ""}`,
      pl: num(p.pl) === null ? "" : webullSigned(p.pl), tone: tone(p.pl), placedInWebull: p.ours === false,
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

function simText(sim) {
  if (!sim || typeof sim !== "object") return "Simulation: not bought";
  if (num(sim.pl) !== null) return `Simulation: ${webullSigned(sim.pl)}`;
  if (num(sim.entry) !== null) return `Simulation: ${num(sim.qty) ?? ""} bought at ${webullMoney(sim.entry)}`.replace(/: +b/, ": b");
  return "Simulation: not bought";
}

/** The app's own trades in Webull, one row per account, with the simulation's result under the P&L. */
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
    tone: tone(leg.pl),
    status: legStatus(leg),
    sim: simText(leg.sim),
    waiting: leg.waiting === true ? "Waiting for a fresh bid" : "",
    note: refusalNote(leg),
    error: ACTIVE.has(leg.status) && typeof leg.error === "string" && leg.error.trim() ? `Could not reach Webull just now (${leg.error.trim()}). The app tries again.` : "",
    entryId: leg.entryId || "",
    canStop: canStopLeg(leg),
    stopLabel: stopLabel(leg),
    stopping: ACTIVE.has(leg.status) && (leg.sellAll || leg.stopAsked) ? "Selling all" : "",
  }));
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

// 2026-12-02 (his "It choose margin account but why I see cash account details?"): both cards stay, but the account
// the switch sends chart trades to comes first, marked with this tag. Off marks none.
export const TARGET_TEXT = "Chart trades go here";

/** The cards in showing order: [{account, target}]. Targets first, otherwise Webull's order. */
export function tradeCards(accounts, mode) {
  const list = Array.isArray(accounts) ? accounts : [];
  const isTarget = (a) => mode === "both" ? a.key === "cash" || a.key === "margin" : a.key === mode;
  const cards = list.map((account) => ({ account, target: isTarget(account) }));
  return [...cards.filter((c) => c.target), ...cards.filter((c) => !c.target)];
}

// ---- Your Tickers and the journal (2026-12-02, his "See the ticker trade tab, same thing I want same page like that
// ... journal, ticker boxes, trade activities"): the Ticker trader's tiles and rows, from Webull's own trades. ----------
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** "Dec 1" from "2026-12-01" or an ISO stamp: the date as written, never moved by the browser's zone. */
function shortDay(stamp) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(stamp || ""));
  return m ? `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}` : "";
}
/** "9:45" from an ISO stamp written in ET (the engine writes ET). */
function clock(stamp) {
  const m = /T(\d{2}):(\d{2})/.exec(String(stamp || ""));
  if (!m) return "";
  const h = Number(m[1]) % 12 || 12;
  return `${h}:${m[2]}`;
}
const notBought = (t) => !(num(t?.filled) > 0);
const tradeKey = (t) => `${t?.entryId || ""}-${t?.account || ""}`;
/** Money made or lost so far: the leg's own P&L when known, else the open contracts at the last mark. */
function legMoney(leg) {
  const pl = num(leg?.pl);
  if (pl !== null) return pl;
  const paid = num(leg?.paid), mark = num(leg?.mark), held = num(leg?.held);
  return paid !== null && mark !== null && held ? Math.round((mark - paid) * held * 100 * 100) / 100 : null;
}

/** One finished Webull trade as a Ticker trader row. */
export function webullTradeRow(t) {
  const filled = num(t?.filled) || 0;
  const pl = num(t?.pl);
  const cost = (num(t?.paid) || 0) * filled * 100;
  const expiry = shortDay(t?.expiry);
  const reason = String(t?.closeReason || (t?.status === "closed" ? "Closed" : "Cancelled")).trim();
  const said = REFUSALS.has(reason) && String(t?.buyMessage || "").trim() ? `Webull said: ${String(t.buyMessage).trim()}` : "";
  const start = clock(t?.openedAt), end = clock(t?.endedAt);
  return {
    key: tradeKey(t),
    title: `${t?.ticker || ""} · ${sideWord(t?.side)}`,
    contract: [`${strikeText(t?.strike)} ${sideWord(t?.side)}`.trim(), expiry ? `exp ${expiry}` : "", t?.name || t?.account || ""].filter(Boolean).join(" · "),
    when: start ? `${shortDay(t?.openedAt || t?.day)}, ${start}${end ? ` → ${end}` : ""} ET` : shortDay(t?.endedOn || t?.day),
    money: notBought(t) ? "$0" : webullSigned(pl ?? 0),
    pct: !notBought(t) && pl !== null && cost > 0 ? `${pl > 0 ? "+" : pl < 0 ? "−" : ""}${Math.round(Math.abs(pl) / cost * 100)}%` : "",
    tone: notBought(t) ? "" : tone(pl),
    reason: [reason, said || (filled ? `${filled} contract${filled === 1 ? "" : "s"}` : "")].filter(Boolean).join(" · "),
    notBought: notBought(t),
  };
}

/** The four Your Tickers tiles: today, win rate, trades, best / worst ticker. today is "YYYY-MM-DD" in ET. */
export function webullDashboard(view, today) {
  const history = Array.isArray(view?.history) ? view.history : [];
  const done = new Set(history.map(tradeKey));
  const open = (Array.isArray(view?.legs) ? view.legs : []).filter((l) => ACTIVE.has(l?.status) && !done.has(tradeKey(l)) && num(l?.filled) > 0);
  let todayPl = 0, closed = 0, wins = 0, openMoney = 0;
  const perTicker = new Map();
  const add = (ticker, n) => perTicker.set(ticker, (perTicker.get(ticker) || 0) + n);
  for (const t of history) {
    if (notBought(t)) continue;
    const pl = num(t.pl) || 0;
    closed += 1;
    if (pl > 0) wins += 1;
    if (String(t.endedOn || "") === today) todayPl += pl;
    add(t.ticker || "", pl);
  }
  for (const l of open) {
    const n = legMoney(l) || 0;
    openMoney += n;
    todayPl += n;
    add(l.ticker || "", n);
  }
  const round = (n) => Math.round(n * 100) / 100;
  const ranked = [...perTicker.entries()].sort((a, b) => b[1] - a[1]);
  const best = ranked[0], worst = ranked[ranked.length - 1];
  return {
    today: { text: webullSigned(round(todayPl)), tone: tone(round(todayPl)), note: open.length ? `${webullSigned(round(openMoney))} in ${open.length} open` : "nothing open" },
    winRate: { text: closed ? `${Math.round((wins / closed) * 100)}%` : "–", tone: "", note: closed ? `${wins} of ${closed} won` : "no closed trades" },
    trades: { text: String(closed + open.length), tone: "", note: `${closed} closed · ${open.length} open` },
    best: best ? { text: `${best[0]} ${webullSigned(round(best[1]))}`, tone: tone(round(best[1])),
      note: worst && worst !== best ? `worst ${worst[0]} ${webullSigned(round(worst[1]))}` : "" } : { text: "–", tone: "", note: "" },
  };
}

/** The journal: finished trades by the day they ended, newest first, each day with its total. */
export function webullJournal(view) {
  const history = Array.isArray(view?.history) ? view.history : [];
  const byDay = new Map();
  for (const t of history) {
    const day = String(t?.endedOn || t?.day || "").slice(0, 10);
    if (!day) continue;
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(t);
  }
  return [...byDay.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1)).map(([day, list]) => {
    list.sort((a, b) => String(b.endedAt || "").localeCompare(String(a.endedAt || "")));
    const total = Math.round(list.reduce((sum, t) => sum + (notBought(t) ? 0 : num(t.pl) || 0), 0) * 100) / 100;
    const [y, m, d] = day.split("-").map(Number);
    const weekday = DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
    return { day, label: `${weekday}, ${shortDay(day)}`, total: webullSigned(total), tone: tone(total), rows: list.map(webullTradeRow) };
  });
}
