// Long Term page: the Buffett / Rule #1 value screen. All logic lives in
// longTerm.js; this file only fetches, holds state and draws.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BarChart3, RefreshCw, X } from "lucide-react";

import {
  MOS_OPTIONS,
  TILES,
  SIGNAL_LABEL,
  DEFAULT_SORT,
  readPrefs,
  writePrefs,
  tileCounts,
  guardRow,
  filterRows,
  sortRows,
  signalTone,
  formatMoney,
  formatPct,
  formatCap,
  formatGrowth,
  formatEps,
  formatPayback,
  buyZoneBar,
  columns,
  cardFields,
  drawerSections,
  reasonText,
  big5Dots,
  formatEtStamp,
  acceptsPayload,
  leapLine,
  leapSection,
  leapOrder,
  leapTransient,
  leapTransientNote,
  leapRetryDue,
  wantsLeap,
  isSetup,
  setupLines,
  SETUP_NOTE,
  LEAP_FETCH_CAP,
  DEEP_HEADING,
  DEEP_NONE,
} from "./longTerm";
import { glossaryEntry, glossaryMatch } from "./longTermGlossary";
import { SIMPLE_FOOT, SIMPLE_FOOT_ONE, simpleWhy } from "./longTermSimple.js";
import {
  lynchNoSheet,
  LYNCH_OWN_CHOICES,
  LYNCH_TILES_NOTE,
  LYNCH_VERDICT_LABEL,
  LYNCH_BACKTEST_NOTE, LYNCH_SCOPES, LYNCH_SCOPE_LABEL, LYNCH_TILES, defaultLynchScope, lynchCounts, lynchRows,
} from "./longTermLynch.js";
import AnalystCard from "./AnalystCard.jsx";
import TechnicalCard from "./TechnicalCard.jsx";
import { analystCard } from "./analystGauge.js";
import { technicalCard } from "./miniEventChart.js";
import { technicalData } from "./chatReport.js";
import VcpPanel from "./VcpPanel.jsx";
import { longTermViewState } from "./vcp.js";

const POLL_MS = 30000;
// A rows request that has not answered in this long is stuck, not slow (the
// server answers in ~2-12 s even during a filings pass; the gateway itself
// gives up on a GET at 90 s): give up on it and ask again. An iPhone app
// resumed from the background can leave a fetch that never settles, and the
// page then sat on "Loading Long Term…" for hours (Ganesh 11-07).
const LOAD_TIMEOUT_MS = 45000;
// Back on screen with a request out for longer than this: it was probably
// frozen with the app; ask again now instead of waiting out the timeout.
const RESUME_STALE_MS = 10000;
// No accepted payload for 3 poll intervals: the prices on screen are stale,
// so rows are shown downgraded (no BUY, no LEAPS) until the feed returns.
const FEED_STALE_MS = 3 * POLL_MS;
const CLOCK_MS = 15000;
const PHONE_QUERY = "(max-width: 760px)";
const DASH = "—";
const TILE_LABEL = { BUY: "BUY", LEAPS: "LEAPS", SETUP: "LEAP SETUP", WAIT: "WAIT", AVOID: "AVOID", NODATA: "No data" };
const TILE_TONE = { BUY: "buy", LEAPS: "leaps", SETUP: "setup", WAIT: "wait", AVOID: "avoid", NODATA: "muted" };
const TILE_TITLE = {
  BUY: "Price at or under the safety price, Rule #1 business",
  LEAPS: "Price under the LEAPS level: long-dated calls worth a look",
  SETUP: "Monthly 50 EMA touched this month in an uptrend, on a BUY or WAIT business",
  WAIT: "Good business, price still above the buy level",
  AVOID: "Not a Rule #1 business",
  NODATA: "No price, ETF, no filings, short history, stale or check data",
};
const GROWTH_KEYS = new Set(["salesGrowth", "epsGrowth", "fcfGrowth"]);
const isNum = (v) => typeof v === "number" && Number.isFinite(v);

function safeStorage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function useIsPhone() {
  const [phone, setPhone] = useState(() => {
    try {
      return window.matchMedia(PHONE_QUERY).matches;
    } catch {
      return false;
    }
  });
  useEffect(() => {
    let mq;
    try {
      mq = window.matchMedia(PHONE_QUERY);
    } catch {
      return undefined;
    }
    const onChange = () => setPhone(mq.matches);
    onChange();
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, []);
  return phone;
}

function Pill({ tone, children, title, testId }) {
  return <span className={`long-term-pill is-${tone}`} title={title} data-testid={testId}>{children}</span>;
}

// LEAP setup (2026-11-08): the Monthly 50 EMA touch in an uptrend on a BUY or WAIT row.
function SetupPill() {
  return <Pill tone="setup" testId="long-term-setup-pill" title="LEAP setup: Monthly 50 EMA touched this month in an uptrend">SETUP</Pill>;
}

function Big5({ big5, big5Na }) {
  const dots = big5Dots(big5, big5Na);
  const title = isNum(big5) ? `Big 5: ${big5} of 5 pass${big5Na ? `, ${big5Na} n/a` : ""}` : "Big 5: n/a";
  return (
    <span className="long-term-big5" title={title} aria-label={title}>
      {dots.map((d, i) => <i key={i} className={`is-${d}`} />)}
    </span>
  );
}

function BuyZone({ pct }) {
  const bar = buyZoneBar(pct);
  return (
    <span className="long-term-zone" title="How far the price is under (+) or over (−) the buy level">
      <span className="long-term-zone-track"><span className={`long-term-zone-fill is-${bar.tone}`} style={{ width: `${bar.width}%` }} /></span>
      <span className="long-term-zone-text">{isNum(pct) ? `${pct > 0 ? "+" : ""}${formatPct(pct)}` : DASH}</span>
    </span>
  );
}

// The contract line under the LEAPS pill (table cell and phone card). The
// Retry control is a span, not a button: the phone card is itself a button.
// `queued`: the page is about to read this row on its own (inside the cap or
// its drawer is open); otherwise a row with no entry offers a "Find contract"
// link instead of saying "finding…" for a read that will never come.
function LeapLine({ symbol, entry, onRetry, queued = true }) {
  const act = (e) => {
    e.stopPropagation();
    e.preventDefault();
    onRetry?.();
  };
  const link = (label, title) => (
    <span
      role="button"
      tabIndex={0}
      className="long-term-link"
      title={title}
      onClick={act}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") act(e);
      }}
    >
      {label}
    </span>
  );
  let text;
  if (!entry && !queued) {
    text = link("Find contract", `Only the first ${LEAP_FETCH_CAP} LEAPS rows are looked up on their own; click to look this one up`);
  } else if (!entry || entry.loading) text = "finding…";
  else if (entry.error) {
    text = (
      <>
        contract not available{" "}
        {link("Retry")}
      </>
    );
  } else if (entry.transient) {
    text = (
      <>
        {leapLine(entry.payload)}{" "}
        {link("Retry", leapTransientNote(entry.payload))}
      </>
    );
  } else text = leapLine(entry.payload);
  return <small className="long-term-leap" data-testid={`long-term-leap-${symbol}`}>{text}</small>;
}

function cellContent(key, row, leap = {}) {
  const local = row.currency && row.currency !== "USD";
  switch (key) {
    case "symbol":
      return (
        <span className="long-term-sym">
          <b>{row.symbol}</b>
          {row.young ? <em className="long-term-tag" title={`${row.years ?? "?"} fiscal years: capped at WAIT`}>young</em> : null}
        </span>
      );
    case "name":
      return <span className="long-term-name" title={row.name || ""}>{row.name || DASH}</span>;
    case "price":
    case "buyBelow":
    case "leapsBelow":
    case "sticker":
    case "buffett":
      return formatMoney(row[key]);
    case "signal":
      return <Pill tone={signalTone(row.signal)}>{SIGNAL_LABEL[row.signal] || row.signal || DASH}</Pill>;
    case "leaps":
      return wantsLeap(row) ? (
        <>
          <span className="long-term-pills">
            {row.leaps ? <Pill tone="leaps">LEAPS</Pill> : null}
            {isSetup(row) ? <SetupPill /> : null}
          </span>
          <LeapLine symbol={row.symbol} entry={leap.entry} onRetry={leap.onRetry} queued={leap.queued} />
        </>
      ) : <span className="long-term-dim">{DASH}</span>;
    case "buyZonePct":
      return <BuyZone pct={row.buyZonePct} />;
    case "payback":
      return formatPayback(row.payback);
    case "roic":
      return row.financial ? (
        <span title="Financial: ROE replaces ROIC">{formatPct(row.roe)} <em className="long-term-tag">FIN</em></span>
      ) : formatPct(row.roic);
    case "big5":
      return <Big5 big5={row.big5} big5Na={row.big5Na} />;
    case "quality":
      return row.quality ? <span className={row.quality === "HIGH" ? "long-term-good" : "long-term-dim"}>{row.quality}</span> : DASH;
    case "pe":
      return isNum(row.pe) ? row.pe.toFixed(1) : DASH;
    case "debtToEquity":
      return isNum(row.debtToEquity) ? row.debtToEquity.toFixed(2) : DASH;
    case "marketCap":
      return isNum(row.marketCap) ? `$${formatCap(row.marketCap)}` : DASH;
    case "filedEnd":
      return <span title={isNum(row.years) ? `${row.years} fiscal years` : ""}>{row.filedEnd || DASH}</span>;
    default:
      if (GROWTH_KEYS.has(key)) {
        return (
          <span>
            {formatGrowth(row[key])}
            {local && isNum(row[key]) ? <small className="long-term-dim"> (local ccy)</small> : null}
          </span>
        );
      }
      return row[key] ?? DASH;
  }
}

function markClass(line) {
  if (line.startsWith("✓")) return "is-ok";
  if (line.startsWith("✗")) return "is-no";
  if (line.startsWith("n/a")) return "is-na";
  if (line.startsWith("⚠")) return "is-warn";
  if (line === DEEP_HEADING || line === DEEP_NONE) return "is-sub"; // the deep-call heading in the LEAP section
  return "";
}

// The "i" next to a term (Ganesh 11-07: "what is MOS, ROIC, EPS"). A tap, not a
// hover, so it works on the phone; the explanation opens right under the term.
function InfoButton({ k, open, onToggle }) {
  const entry = glossaryEntry(k);
  if (!entry) return null;
  return (
    <button
      type="button"
      className={`long-term-info${open ? " is-open" : ""}`}
      data-testid={`long-term-info-${k}`}
      aria-label={`What is ${entry.term}?`}
      aria-expanded={open}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
    >
      i
    </button>
  );
}

function InfoText({ k }) {
  const entry = glossaryEntry(k);
  if (!entry) return null;
  return (
    <span className="long-term-info-text" data-testid={`long-term-info-text-${k}`} role="note">
      <b>{entry.term}.</b> {entry.text}
    </span>
  );
}

// A heading or control with its own "i" and the explanation under it.
function WithInfo({ k, children, className = "" }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`long-term-with-info ${className}`.trim()}>
      <div className="long-term-with-info-row">
        {children}
        <InfoButton k={k} open={open} onToggle={() => setOpen((v) => !v)} />
      </div>
      {open ? <InfoText k={k} /> : null}
    </div>
  );
}

// Tiles are buttons themselves (a button cannot hold another), so their "i"
// sits on a small label above the row and explains all six at once.
function TilesInfo() {
  return (
    <WithInfo k="tiles" className="is-tiles">
      <span className="long-term-info-label">What the tiles mean</span>
    </WithInfo>
  );
}

function LineList({ lines, marks = false, info = false }) {
  const [openIdx, setOpenIdx] = useState(-1);
  if (!lines.length) return <p className="long-term-dim">{DASH}</p>;
  return (
    <ul className="long-term-lines">
      {lines.map((line, i) => {
        const hit = info ? glossaryMatch(line) : null;
        const k = hit?.key;
        const text = String(line);
        return (
          <li key={i} className={marks ? markClass(line) : ""}>
            {/* the "i" right after the term ("ROIC now ⓘ 40% ≥ 15%"), not at the end of the line */}
            {k ? text.slice(0, hit.at) : text}
            {k ? <InfoButton k={k} open={openIdx === i} onToggle={() => setOpenIdx((v) => (v === i ? -1 : i))} /> : null}
            {k ? text.slice(hit.at) : null}
            {k && openIdx === i ? <InfoText k={k} /> : null}
          </li>
        );
      })}
    </ul>
  );
}

function YearsTable({ detail }) {
  const years = Array.isArray(detail?.years) ? detail.years : [];
  if (!years.length) return <p className="long-term-dim">{DASH}</p>;
  const big = (v) => (isNum(v) ? formatCap(v) : DASH);
  return (
    <div className="long-term-years-wrap">
      <table className="long-term-years">
        <thead>
          <tr><th>FY</th><th>Revenue</th><th>Net inc</th><th>EPS</th><th>Equity</th><th>FCF</th><th>ROIC</th></tr>
        </thead>
        <tbody>
          {years.map((y) => (
            <tr key={y.end}>
              <td>{String(y.end || "").slice(0, 4)}</td>
              <td>{big(y.revenue)}</td>
              <td>{big(y.netIncome)}</td>
              <td>{formatEps(y.eps, detail?.unit)}</td>
              <td>{big(y.equity)}</td>
              <td>{big(y.fcf)}</td>
              <td>{formatPct(y.roic)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// "LEAP to buy": only for a LEAPS-flagged row; independent of the filings
// detail so a slow EDGAR read never hides the contract (and the other way round).
function LeapSection({ entry, onRetry }) {
  let body;
  if (!entry || entry.loading) body = <p className="long-term-dim">finding…</p>;
  else if (entry.error) {
    body = (
      <p className="long-term-dim">
        contract not available{" "}
        <button type="button" className="long-term-link" onClick={onRetry}>Retry</button>
      </p>
    );
  } else if (entry.transient) {
    body = (
      <>
        <LineList lines={leapSection(entry.payload)} marks info />
        <p className="long-term-dim">
          {leapTransientNote(entry.payload)}{" "}
          <button type="button" className="long-term-link" onClick={onRetry}>Retry now</button>
        </p>
      </>
    );
  } else body = <LineList lines={leapSection(entry.payload)} marks info />;
  return (
    <section className="long-term-drawer-leap" data-testid="long-term-drawer-leap">
      <h4>LEAP to buy</h4>
      {body}
      <p className="long-term-note">
        ENTRY-style pick: the out-of-the-money call just under 0.20 delta with the most open interest, like the chain page&apos;s ENTRY.
        The deep call is the Rule #1 stock substitute. The page picks; the trade is yours.
      </p>
    </section>
  );
}

// "LEAP setup" (2026-11-08): the three checks in words, above "LEAP to buy",
// whenever the row (or its detail) carries a setup state, passing or not.
function SetupSection({ setup, signal, pass }) {
  const lines = setupLines(setup, signal);
  if (!lines.length) return null;
  return (
    <section className={`long-term-drawer-setup${pass ? " is-pass" : ""}`} data-testid="long-term-drawer-setup">
      <WithInfo k="setup">
        <h4>LEAP setup{pass ? <small> · yes</small> : <small> · not now</small>}</h4>
      </WithInfo>
      <LineList lines={lines} marks info />
      <p className="long-term-note">{SETUP_NOTE}</p>
    </section>
  );
}

// The long-term view on a ticker's detail (2026-11-11): the Analysts card and, when the server sends it with the
// same reply, the Technical analysis card on its Long-Term pill. One read per ticker while the app stays open
// (GET /api/long-term/analyst?symbol=), loaded when the ticker opens; no data hides the cards.
const ANALYST_SEEN = new Map();
// The read still on its way, per ticker: a drawer that re-mounts before it answers (closed and opened again, or
// React's development double-run of effects) waits on the same read instead of asking a second time.
const ANALYST_PENDING = new Map();
function readAnalyst(key) {
  if (!ANALYST_PENDING.has(key)) {
    ANALYST_PENDING.set(key, fetch(`/api/long-term/analyst?symbol=${encodeURIComponent(key)}`)
      .then((r) => (r.ok ? r.json() : false))
      .catch(() => false)
      .then((data) => {
        const got = data && typeof data === "object" ? data : false;
        ANALYST_SEEN.set(key, got);
        ANALYST_PENDING.delete(key);
        return got;
      }));
  }
  return ANALYST_PENDING.get(key);
}
function LongTermView({ symbol, price = null }) {
  const key = String(symbol || "").toUpperCase();
  const [reply, setReply] = useState(() => ANALYST_SEEN.get(key) ?? null);
  useEffect(() => {
    if (!key) return undefined;
    if (ANALYST_SEEN.has(key)) { setReply(ANALYST_SEEN.get(key)); return undefined; }
    let current = true;
    setReply(null);
    readAnalyst(key).then((got) => { if (current) setReply(got); });
    return () => { current = false; };
  }, [key]);
  // The route's `technical` may be the chat report's shape (views + miniChart) or the card's; technicalData reads both.
  const technical = useMemo(() => (reply ? technicalData(reply.technical) : null), [reply]);
  if (!reply || (!analystCard(reply) && !technicalCard(technical))) return null;
  return (
    <section className="long-term-view" data-testid="long-term-view">
      <h4>Long term view</h4>
      <div className="long-term-view-cards">
        {technicalCard(technical) ? <TechnicalCard data={technical} initialTerm="long" /> : null}
        {/* The route sends no price: the target bar is drawn against the price this page already shows. */}
        <AnalystCard data={reply} price={typeof price === "number" && price > 0 ? price : null} />
      </div>
    </section>
  );
}

// "In simple words" (2026-11-20, "justification why Warren or Peter chose that
// stocks ... a 10 kid can understand"): the first thing in the details, from
// the row alone, so it shows before the filings finish loading.
const SIMPLE_MARK = { yes: "✓", no: "✗", info: "•" };
function SimpleSide({ who, side, testId }) {
  if (!side) return null;
  return (
    <div className="long-term-simple-side" data-testid={testId}>
      <h5>{who}</h5>
      <p className="long-term-simple-head">{side.headline}</p>
      {side.lines.length ? (
        <ul>
          {side.lines.map((l, i) => (
            <li key={i} className={`is-${l.mark}`}>
              <span aria-hidden="true">{SIMPLE_MARK[l.mark]}</span>
              <span>{l.text}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {side.todo ? <p className="long-term-simple-todo">{side.todo}</p> : null}
      {side.sell ? <p className="long-term-simple-sell" data-testid={`${testId}-sell`}>{side.sell}</p> : null}
    </div>
  );
}

function SimpleWhy({ row, only = null }) {
  const why = useMemo(() => simpleWhy(row, only), [row, only]);
  if (!why || (!why.warren && !why.peter)) return null;
  return (
    <section className="long-term-simple" data-testid="long-term-simple" aria-label="In simple words">
      <h4>In simple words</h4>
      <div className={`long-term-simple-grid${only ? " is-one" : ""}`}>
        <SimpleSide who="Warren Buffett's checklist" side={why.warren} testId="long-term-simple-warren" />
        <SimpleSide who="Peter Lynch's checklist" side={why.peter} testId="long-term-simple-peter" />
      </div>
      <p className="long-term-note">{only ? SIMPLE_FOOT_ONE[only] : SIMPLE_FOOT}</p>
    </section>
  );
}

// peterOnly (2026-11-20, "Peter one don't mixed with Warren"): opened from a Peter card, the
// drawer leaves out everything that is Warren's rule - the Rule #1 reason, the LEAP setup and
// LEAP to buy (both hang off the Rule #1 verdict), the Rule #1 checklist and its valuation.
// Opened from the Rule #1 table it explains Warren's checklist only.
function Drawer({ row, entry, leap, onChart, onClose, onRetry, onRetryLeap, width, peterOnly = false }) {
  const detail = entry?.detail;
  const sections = useMemo(() => (detail ? drawerSections(detail) : null), [detail]);
  const setup = row.setup && typeof row.setup === "object" ? row.setup : detail?.setup && typeof detail.setup === "object" ? detail.setup : null;
  const byTitle = (t) => sections?.find((s) => s.title === t)?.lines || [];
  return (
    <div className="long-term-drawer" data-testid="long-term-drawer" style={width ? { width } : undefined}>
      <header>
        <b>Why {row.symbol}</b>
        <span className="long-term-dim long-term-drawer-name">{row.name}</span>
        {peterOnly ? <span className="long-term-drawer-reason" /> : <span className="long-term-drawer-reason">{reasonText(row)}</span>}
        <button type="button" className="long-term-btn is-accent" onClick={() => onChart(row.symbol)}>
          <BarChart3 size={13} /> Chart
        </button>
        <button type="button" className="long-term-icon-btn" onClick={onClose} aria-label="Close">
          <X size={14} />
        </button>
      </header>
      <SimpleWhy row={row} only={peterOnly ? "peter" : "warren"} />
      {setup && !peterOnly ? <SetupSection setup={setup} signal={row.signal} pass={isSetup(row)} /> : null}
      {wantsLeap(row) && !peterOnly ? <LeapSection entry={leap} onRetry={onRetryLeap} /> : null}
      <LongTermView symbol={row.symbol} price={row.price} />
      {!entry || entry.loading ? (
        <p className="long-term-dim">Loading the filings…</p>
      ) : entry.error ? (
        <p className="long-term-dim">
          Details are not available yet.{" "}
          <button type="button" className="long-term-link" onClick={onRetry}>Retry</button>
        </p>
      ) : (
        <div className="long-term-drawer-grid">
          {peterOnly ? null : (
            <>
              <section>
                <h4>Checklist</h4>
                <LineList lines={byTitle("Checklist")} marks info />
              </section>
              <section>
                <h4>Valuation</h4>
                <LineList lines={byTitle("Valuation")} info />
              </section>
            </>
          )}
          <section>
            <WithInfo k="years">
              <h4>Ten years{detail?.unit ? <small> · {detail.unit}</small> : null}</h4>
            </WithInfo>
            <YearsTable detail={detail} />
          </section>
          <section>
            <WithInfo k="crosschecks">
              <h4>Cross-checks</h4>
            </WithInfo>
            <LineList lines={byTitle("Cross-checks")} marks />
            <h4>Sources</h4>
            <LineList lines={byTitle("Sources")} />
          </section>
        </div>
      )}
    </div>
  );
}

function Card({ row, open, onToggle, leap, onRetryLeap, leapQueued }) {
  const f = cardFields(row);
  return (
    <button
      type="button"
      className={`long-term-card is-${f.tone}${open ? " is-open" : ""}`}
      data-testid={`long-term-card-${row.symbol}`}
      aria-expanded={open}
      onClick={onToggle}
    >
      <span className="long-term-card-top">
        <b>{f.symbol}</b>
        <span className="long-term-card-name">{f.name}</span>
        <span className="long-term-card-price">{f.price}</span>
      </span>
      <span className="long-term-card-mid">
        <Pill tone={f.tone}>{f.signalLabel}</Pill>
        {f.leaps ? <Pill tone="leaps">LEAPS</Pill> : null}
        {f.setup ? <SetupPill /> : null}
        <BuyZone pct={row.buyZonePct} />
      </span>
      {f.leaps || f.setup ? <LeapLine symbol={row.symbol} entry={leap} onRetry={onRetryLeap} queued={leapQueued} /> : null}
      <span className="long-term-card-bottom">
        <span>BUY ≤ <b>{f.buyBelow}</b></span>
        <span>{row.financial ? "ROE" : "ROIC"} <b>{row.financial ? formatPct(row.roe) : f.roic}</b></span>
        <Big5 big5={f.big5} big5Na={f.big5Na} />
      </span>
      <span className="long-term-card-reason">{reasonText(row)}</span>
    </button>
  );
}

// Peter view (2026-11-19): one quality company with Peter Lynch's five-star
// sheet. The sheet is always open: each line is one star, won or lost.
const LYNCH_TONE = { CHEAP: "buy", FAIR: "wait", PRICEY: "avoid", CYCLICAL: "setup" };
const LYNCH_BUY_WORD = { YES: "YES", WAIT: "NOT AT THIS PRICE", NO: "NO", CAREFUL: "ONLY WITH CARE", OFFLIST: "NOT ON THE LIST", CANNOT: "CANNOT TELL" };
// "Fair price" is his word; the dollars are the page's sum of it (review 11-20)
const PLAN_BUY_LABEL = "Peter's fair price (his rule, worked out by this page)";
// The card frame follows the ANSWER: green only for a YES (review 11-20: a NO wore the green frame)
const LYNCH_CARD_TONE = { YES: "buy", WAIT: "wait", NO: "avoid", CAREFUL: "setup", OFFLIST: "muted", CANNOT: "muted" };
const PLAN_EXIT_LABEL = "Peter's exit (when he would sell)";
// plain hover text (review 11-20: the titles still said PEG and P/E)
const LYNCH_TILE_TITLE = {
  CYCLICAL: "Good-years-and-bad-years businesses (chips, oil and gas, metals, cars, heavy machinery, airlines, homebuilders): never called CHEAP, because the price looks lowest next to the profit of a good year",
  CHEAP: "Score 1 or less: at or under Peter's fair price for the growth",
  FAIR: "Score 1 to 2: above his fair price, up to twice it",
  PRICEY: "Score above 2: more than twice his fair price, the level he called very negative",
};

function LynchCard({ row, sheet, reason, open, onToggle, onChart }) {
  // The whole card opens the details (Ganesh 11-19: "I don't see detail when I
  // click"): the same Why drawer as a Rule #1 row. A div, not a button, because
  // it holds the Details and Chart buttons.
  const tone = sheet ? LYNCH_TONE[sheet.verdict] : "muted";
  const cardTone = sheet ? LYNCH_CARD_TONE[sheet.buy.answer] || "muted" : "muted";
  return (
    <div
      className={`long-term-card long-term-lynch-card is-${cardTone}${open ? " is-open" : ""}`}
      data-testid={`long-term-lynch-${row.symbol}`}
      role="button"
      tabIndex={0}
      aria-expanded={open}
      onClick={onToggle}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onToggle();
        }
      }}
    >
      <span className="long-term-card-top">
        <b>{row.symbol}</b>
        <span className="long-term-card-name">{row.name || ""}</span>
        <span className="long-term-card-price">{formatMoney(row.price)}</span>
      </span>
      {sheet ? (
        <>
          {/* The one question the card answers (Ganesh 11-20: "if Peter was there did he buy it or not?"). */}
          <span className={`long-term-lynch-buy is-${sheet.buy.answer.toLowerCase()}`} data-testid={`long-term-lynch-buy-${row.symbol}`} data-answer={sheet.buy.answer}>
            <span className="long-term-lynch-buy-q">Would Peter buy it?</span>
            <b>{LYNCH_BUY_WORD[sheet.buy.answer]}</b>
            <span className="long-term-lynch-buy-why" data-testid={sheet.cyclical ? `long-term-lynch-cyclical-${row.symbol}` : undefined}>{sheet.buy.why}</span>
          </span>
          {/* His buy price and his exit, on every card (Ganesh 11-20: "I need Peter which prize he will buy and I don't see exit also"). */}
          <span className="long-term-lynch-plan" data-testid={`long-term-lynch-plan-${row.symbol}`}>
            <span className="long-term-lynch-plan-k">{PLAN_BUY_LABEL}</span>
            <span className="long-term-lynch-plan-v" data-testid={`long-term-lynch-buyprice-${row.symbol}`}>{sheet.plan.buyText}</span>
            <span className="long-term-lynch-plan-k">{PLAN_EXIT_LABEL}</span>
            <span className="long-term-lynch-plan-v" data-testid={`long-term-lynch-exit-${row.symbol}`}>
              {sheet.plan.exitText || (sheet.buy.answer === "OFFLIST" ? "None worked out: it is not on the quality list." : "None. He would not own it.")}
            </span>
          </span>
          <span className="long-term-card-mid">
            <Pill tone={tone} testId={`long-term-lynch-verdict-${row.symbol}`}>{LYNCH_VERDICT_LABEL[sheet.verdict]}</Pill>
            <Pill tone="muted">{sheet.cyclical ? sheet.kind : sheet.grower}</Pill>
            {sheet.lowQuality ? <Pill tone="avoid" testId={`long-term-lynch-lowq-${row.symbol}`} title="Earns under $20 a year on every $100 put in: not on the quality list">Not quality</Pill> : null}
            <span
              className="long-term-lynch-stars"
              role="img"
              aria-label={`${sheet.stars} of ${sheet.of} stars`}
              data-testid={`long-term-lynch-stars-${row.symbol}`}
              data-stars={`${sheet.stars}/${sheet.of}`}
            >
              <i>{"★".repeat(sheet.stars)}</i>{"★".repeat(sheet.of - sheet.stars)}
            </span>
          </span>
          <span className="long-term-card-bottom" data-testid={`long-term-lynch-pays-${row.symbol}`}>
            <span>You pay <b>${row.pe.toFixed(2)}</b> for every $1 it earns in a year.</span>
          </span>
          <ul className="long-term-lynch-sheet" data-testid={`long-term-lynch-sheet-${row.symbol}`}>
            {sheet.checks.map((c) => (
              <li key={c.key} className={c.passed === true ? "is-pass" : c.passed === false ? "is-fail" : "is-na"}>
                <span aria-hidden="true">{c.passed === true ? "★" : c.passed === false ? "✕" : "–"}</span>
                <span>{c.label}</span>
                <b>{c.text}</b>
              </li>
            ))}
          </ul>
          {sheet.inventoryWarning ? (
            <p className="long-term-lynch-warn is-inventory" data-testid={`long-term-lynch-inventory-${row.symbol}`}>
              {sheet.inventoryWarning}
            </p>
          ) : null}
        </>
      ) : (
        <>
        <span className="long-term-lynch-buy is-cannot" data-testid={`long-term-lynch-nosheet-${row.symbol}`} data-answer="CANNOT TELL">
          <span className="long-term-lynch-buy-q">Would Peter buy it?</span>
          <b>CANNOT TELL</b>
          <span className="long-term-lynch-buy-why">{lynchNoSheet(row)?.why || `${reason}.`}</span>
          {lynchNoSheet(row)?.pays ? <span className="long-term-lynch-buy-why">{lynchNoSheet(row).pays}</span> : null}
        </span>
        <span className="long-term-lynch-plan" data-testid={`long-term-lynch-plan-${row.symbol}`}>
          <span className="long-term-lynch-plan-k">{PLAN_BUY_LABEL}</span>
          <span className="long-term-lynch-plan-v" data-testid={`long-term-lynch-buyprice-${row.symbol}`}>Cannot be worked out: {reason}.</span>
          <span className="long-term-lynch-plan-k">{PLAN_EXIT_LABEL}</span>
          <span className="long-term-lynch-plan-v" data-testid={`long-term-lynch-exit-${row.symbol}`}>None.</span>
        </span>
        </>
      )}
      <span className="long-term-lynch-actions">
        <button
          type="button"
          className="long-term-btn is-accent"
          data-testid={`long-term-lynch-details-${row.symbol}`}
          aria-expanded={open}
          onClick={(e) => {
            e.stopPropagation();
            onToggle();
          }}
        >
          {open ? "Hide details" : "Details"}
        </button>
        <button
          type="button"
          className="long-term-btn long-term-lynch-chart"
          onClick={(e) => {
            e.stopPropagation();
            onChart(row.symbol);
          }}
        >
          <BarChart3 size={13} /> Chart
        </button>
      </span>
    </div>
  );
}

// What the page had on screen, kept while the app stays open (Ganesh 11-08: "results are
// disappearing if I go to a different tab and come back"). The app unmounts this page on
// every tab switch, so without this a return started from nothing and sat on "Loading
// Long Term…" until the server answered again. In memory only: reopening the app still
// starts with every row (the tile is not stored in localStorage, by his 11-07 request).
// Rows keep their MOS and accept time, so the stale-feed guard still downgrades rows
// that are too old; the rows request runs at once on return.
export const LONG_TERM_SESSION = {
  data: null, acceptedAt: 0, tile: null, query: "", openSym: null, details: {}, leaps: {},
  peter: false, peterTile: null, peterScope: null, vcp: false, vcpGroup: null,
};

// A chat link to one company: search for it, open its row, and clear the tile so
// it is not filtered away. Seeded here for a page about to open; a page already
// open is told directly.
const longTermLinkListeners = new Set();
export function openLongTermTicker(symbol) {
  const wanted = String(symbol || "").trim().toUpperCase();
  if (!wanted) return;
  Object.assign(LONG_TERM_SESSION, { query: wanted, openSym: wanted, tile: null, peter: false, vcp: false });
  longTermLinkListeners.forEach((listener) => listener(wanted));
}

export default function LongTermPanel({ isAdmin = false, onChart = () => {} }) {
  const S = LONG_TERM_SESSION;
  const [prefs, setPrefs] = useState(() => ({ ...readPrefs(safeStorage()), tile: S.tile }));
  const [data, setData] = useState(() => S.data); // { rows, meta, mos }
  const [failed, setFailed] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const [query, setQuery] = useState(() => S.query);
  const [openSym, setOpenSym] = useState(() => S.openSym);
  const [details, setDetails] = useState(() => S.details);
  // LEAP to buy, keyed by symbol: { epoch, loading } | { epoch, payload } | { epoch, error }
  // | { epoch, payload, transient: true, at, tries } (the chain feed did not answer, or
  // answered without deltas outside market hours; retried on its own).
  // An entry counts only for the MOS and filings refresh it was fetched under.
  const [leaps, setLeaps] = useState(() => S.leaps);
  const [refreshMsg, setRefreshMsg] = useState("");
  const [refreshBusy, setRefreshBusy] = useState(false);
  const [wrapWidth, setWrapWidth] = useState(0);
  const [acceptedAt, setAcceptedAt] = useState(() => S.acceptedAt); // Date.now() of the last accepted rows payload
  // Peter view (2026-11-19): Peter Lynch's star sheet for the quality companies,
  // in place of the Rule #1 table. Kept for this visit only, like a tile.
  const [peter, setPeter] = useState(() => !!S.peter);
  const [peterTile, setPeterTile] = useState(() => S.peterTile || null);
  // Peter's best (every star and CHEAP) | Quality (every quality company) | Mag7 (every Mag7
  // company) | Watchlist (its quality companies). Until he picks one (null), the view opens on
  // Peter's best when it has a company, else on Quality. Nothing here reads Warren's verdict
  // ("Peter one don't mixed with Warren", 11-20).
  const [pickedScope, setPeterScope] = useState(() => (LYNCH_SCOPES.includes(S.peterScope) ? S.peterScope : null));
  // VCP view (2026-12-06, "Vcp scanner move to long term next to peter"): the
  // scanner's VCP list on the Watchlist (VcpPanel.jsx) in place of the table.
  // Kept for this visit like Peter; its Daily / Weekly is saved on the server.
  const [vcp, setVcp] = useState(() => !!S.vcp);
  // The VCP chip he tapped ({group, timeframe} | null = every setup), kept for
  // the visit like the view itself; a Daily / Weekly switch clears it.
  const [vcpGroup, setVcpGroup] = useState(() => S.vcpGroup || null);
  const chooseView = useCallback((choice) => {
    const next = longTermViewState(choice);
    setPeter(next.peter);
    setVcp(next.vcp);
  }, []);
  // keep the session copy current (cheap: references, no copies)
  useEffect(() => {
    Object.assign(LONG_TERM_SESSION, { data, acceptedAt, tile: prefs.tile, query, openSym, details, leaps, peter, peterTile, peterScope: pickedScope, vcp, vcpGroup });
  }, [data, acceptedAt, prefs.tile, query, openSym, details, leaps, peter, peterTile, pickedScope, vcp, vcpGroup]);
  const [clock, setClock] = useState(() => Date.now());
  const wrapRef = useRef(null);
  const phone = useIsPhone();
  const mos = prefs.mos;

  const updatePrefs = useCallback((patch) => {
    setPrefs((current) => ({ ...current, ...patch }));
  }, []);

  useEffect(() => {
    const onLink = (wanted) => {
      setQuery(wanted);
      setOpenSym(wanted);
      chooseView("mos");
      updatePrefs({ tile: null });
    };
    longTermLinkListeners.add(onLink);
    return () => longTermLinkListeners.delete(onLink);
  }, [chooseView, updatePrefs]);

  // Save prefs after they change (not inside the state updater, which React
  // may run twice). The first render only read them, so it is skipped.
  const prefsLoaded = useRef(false);
  useEffect(() => {
    if (!prefsLoaded.current) {
      prefsLoaded.current = true;
      return;
    }
    const storage = safeStorage();
    if (storage) writePrefs(storage, prefs);
  }, [prefs]);

  // Rows: on open, on MOS change, every 30 s while the page is visible.
  // A poll is skipped while a request is still out (a slow backend still gets
  // to answer), but never for longer than LOAD_TIMEOUT_MS: a stuck request is
  // abandoned and asked again, and coming back on screen re-asks at once when
  // the request out is older than RESUME_STALE_MS. Unmount, a MOS change or
  // Retry abort it too. Rows are kept with the MOS they were computed for and
  // only shown under that MOS.
  useEffect(() => {
    let alive = true;
    let controller = null;
    let inFlight = false;
    let startedAt = 0;
    setFailed(false);
    const abandon = () => {
      controller?.abort();
      controller = null;
      inFlight = false;
    };
    const load = async () => {
      if (inFlight) {
        if (Date.now() - startedAt < LOAD_TIMEOUT_MS) return;
        abandon(); // stuck: never let one silent request block every poll
      }
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      const ctrl = new AbortController();
      controller = ctrl;
      inFlight = true;
      startedAt = Date.now();
      const giveUp = setTimeout(() => {
        if (controller !== ctrl) return;
        abandon();
        if (alive) load();
      }, LOAD_TIMEOUT_MS);
      try {
        const response = await fetch(`/api/long-term?mos=${mos}`, { signal: ctrl.signal });
        let payload = null;
        try {
          payload = await response.json();
        } catch {
          payload = null;
        }
        if (!alive || ctrl.signal.aborted) return;
        if (!response.ok || !acceptsPayload(payload, mos)) {
          setFailed(true);
          return;
        }
        setData({ rows: payload.rows, meta: payload.meta, mos });
        setAcceptedAt(Date.now());
        setClock(Date.now());
        setFailed(false);
      } catch {
        if (alive && !ctrl.signal.aborted) setFailed(true);
      } finally {
        clearTimeout(giveUp);
        // an abandoned request settling late must not clear the flag of the newer one
        if (controller === ctrl) inFlight = false;
      }
    };
    load();
    const timer = setInterval(load, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      if (inFlight && Date.now() - startedAt > RESUME_STALE_MS) abandon();
      load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      controller?.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [mos, reloadTick]);

  // A slow clock re-runs the price guard (quote age) and the stale-feed check.
  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), CLOCK_MS);
    return () => clearInterval(timer);
  }, []);

  // The drawer must fit the visible table width, not the scrolled table.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === "undefined") return undefined;
    const measure = () => setWrapWidth(Math.floor(el.clientWidth));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [phone, data]);

  const loadDetail = useCallback((symbol) => {
    const key = `${symbol}:${mos}`;
    setDetails((current) => ({ ...current, [key]: { loading: true } }));
    fetch(`/api/long-term/${encodeURIComponent(symbol)}?mos=${mos}`)
      .then(async (response) => {
        let payload = null;
        try {
          payload = await response.json();
        } catch {
          payload = null;
        }
        const ok = response.ok && payload && typeof payload === "object" && !payload.error;
        setDetails((current) => ({ ...current, [key]: ok ? { detail: payload } : { error: true } }));
      })
      .catch(() => setDetails((current) => ({ ...current, [key]: { error: true } })));
  }, [mos]);

  const toggleRow = useCallback((symbol) => {
    setOpenSym((current) => (current === symbol ? null : symbol));
  }, []);

  useEffect(() => {
    if (!openSym) return;
    // Fetch once per symbol and MOS; a failed fetch waits for the Retry link.
    if (!details[`${openSym}:${mos}`]) loadDetail(openSym);
  }, [openSym, mos, details, loadDetail]);

  // Rows for another MOS are never shown: after a switch the page shows the
  // loading state (or "not available" if the fetch fails) until a match lands.
  const current = data && data.mos === mos ? data : null;
  const refreshedAt = current?.meta?.refreshedAt ?? null;
  // A finished refresh changes the filings: drop the cached Why drawers. Only when the
  // refresh time really changed - a return to the page (same refresh) keeps them.
  const detailsAt = useRef(LONG_TERM_SESSION.detailsAt);
  useEffect(() => {
    if (refreshedAt === detailsAt.current) return;
    detailsAt.current = refreshedAt;
    LONG_TERM_SESSION.detailsAt = refreshedAt;
    setDetails({});
  }, [refreshedAt]);

  const feedStale = !!current && acceptedAt > 0 && clock - acceptedAt > FEED_STALE_MS;
  const guarded = useMemo(
    () => (current?.rows || []).map((r) => guardRow(r, { now: clock, force: feedStale })),
    [current, clock, feedStale],
  );
  const counts = useMemo(() => tileCounts(guarded), [guarded]);

  // LEAP to buy: one fetch per flagged symbol per MOS and filings refresh.
  // A late answer from an earlier epoch is dropped, never shown.
  const leapEpoch = `${mos}|${refreshedAt ?? ""}`;
  const leapEntry = useCallback((symbol) => {
    const e = leaps[symbol];
    return e && e.epoch === leapEpoch ? e : undefined;
  }, [leaps, leapEpoch]);
  const loadLeap = useCallback((symbol) => {
    const epoch = leapEpoch;
    const put = (entry) => setLeaps((cur) => {
      const was = cur[symbol];
      if (was && was.epoch !== epoch && entry.loading !== true) return cur; // the page moved on
      // Transient answers in a row (for the retry backoff); a real answer resets the count.
      const tries = was && was.epoch === epoch && isNum(was.tries) ? was.tries : 0;
      let next;
      if (entry.loading) next = { epoch, loading: true, tries };
      else if (entry.payload && leapTransient(entry.payload)) {
        next = { epoch, payload: entry.payload, transient: true, at: Date.now(), tries: tries + 1 };
      } else next = { epoch, ...entry };
      return { ...cur, [symbol]: next };
    });
    put({ loading: true });
    fetch(`/api/long-term/${encodeURIComponent(symbol)}/leap?mos=${mos}`)
      .then(async (response) => {
        let payload = null;
        try {
          payload = await response.json();
        } catch {
          payload = null;
        }
        const ok = response.ok && payload && typeof payload === "object" && !payload.error;
        put(ok ? { payload } : { error: true });
      })
      .catch(() => put({ error: true }));
  }, [mos, leapEpoch]);
  // The rows the page reads on its own: the flagged rows in default order, capped.
  // Rows that are not flagged never cause a chain read; flagged rows past the
  // cap offer a "Find contract" link and are read when their drawer opens.
  const leapAuto = useMemo(() => new Set(leapOrder(guarded)), [guarded]);
  // A row needs a read when it has no entry for this epoch, or its last answer
  // was transient ("chain unavailable" / "no chain" / no deltas after hours) and the backoff has passed.
  const leapDue = useCallback((symbol) => {
    const e = leapEntry(symbol);
    return !e || leapRetryDue(e, clock);
  }, [leapEntry, clock]);
  // After a rows payload is accepted, and on every clock tick for the retries.
  useEffect(() => {
    if (!current) return;
    const wanted = new Set(leapAuto);
    // A flagged row looked up by hand ("Find contract" or its drawer) whose
    // answer was transient is retried on its own too, as the Retry tooltip says.
    for (const r of guarded) {
      if (wantsLeap(r) && !wanted.has(r.symbol)) {
        const e = leapEntry(r.symbol);
        if (e && e.transient) wanted.add(r.symbol);
      }
    }
    for (const symbol of wanted) {
      if (leapDue(symbol)) loadLeap(symbol);
    }
  }, [current, guarded, leapAuto, leapEntry, leapDue, loadLeap]);
  // Opening the drawer of a flagged row past the cap fetches its contract too.
  useEffect(() => {
    if (!openSym) return;
    const row = guarded.find((r) => r.symbol === openSym);
    if (wantsLeap(row) && leapDue(openSym)) loadLeap(openSym);
  }, [openSym, guarded, leapDue, loadLeap]);
  const visible = useMemo(
    () => sortRows(filterRows(guarded, { tile: prefs.tile, query }), prefs.sort),
    [guarded, prefs.tile, prefs.sort, query],
  );
  const cols = useMemo(() => columns("desktop"), []);
  const peterLists = current?.meta?.lists && typeof current.meta.lists === "object" ? current.meta.lists : null;
  const autoScope = useMemo(() => (peter ? defaultLynchScope(guarded) : "Quality"), [peter, guarded]);
  const peterScope = pickedScope || autoScope;
  const peterAll = useMemo(
    () => (peter ? lynchRows(guarded, { scope: peterScope, lists: peterLists }) : []),
    [peter, guarded, peterScope, peterLists],
  );
  const peterCounts = useMemo(() => lynchCounts(peterAll), [peterAll]);
  const peterVisible = useMemo(
    () => (peter ? lynchRows(guarded, { tile: peterTile, query, scope: peterScope, lists: peterLists }) : []),
    [peter, guarded, peterTile, query, peterScope, peterLists],
  );
  const peterScopeCounts = useMemo(() => {
    const out = {};
    if (peter) for (const s of LYNCH_SCOPES) out[s] = lynchRows(guarded, { scope: s, lists: peterLists }).length;
    return out;
  }, [peter, guarded, peterLists]);

  const meta = current?.meta || {};
  const refreshing = meta.refreshing && typeof meta.refreshing === "object" ? meta.refreshing : null;
  const etfs = Array.isArray(meta.etfs) ? meta.etfs : [];
  const noFilings = Array.isArray(meta.noFilings) ? meta.noFilings : [];

  const onSort = (key) => {
    const cur = prefs.sort || DEFAULT_SORT;
    let next;
    if (cur.key !== key) next = { key, dir: key === "symbol" || key === "name" ? "asc" : "desc" };
    else if (cur.dir === (key === "symbol" || key === "name" ? "asc" : "desc")) next = { key, dir: cur.dir === "asc" ? "desc" : "asc" };
    else next = { ...DEFAULT_SORT }; // third click: back to the default order
    updatePrefs({ sort: next });
  };

  const onRefresh = async () => {
    setRefreshBusy(true);
    setRefreshMsg("");
    try {
      const response = await fetch("/api/long-term/refresh", { method: "POST" });
      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      if (response.status === 403) setRefreshMsg("Admins only");
      else if (payload?.started) setRefreshMsg("Refresh started");
      else if (payload?.deferredUntil) setRefreshMsg(`Refresh deferred to ${payload.deferredUntil}`);
      else if (payload?.running) setRefreshMsg("A refresh is already running");
      else if (payload?.error) setRefreshMsg(String(payload.error));
      else setRefreshMsg(response.ok ? "Done" : "Refresh is not available yet");
      setReloadTick((t) => t + 1);
    } catch {
      setRefreshMsg("Refresh is not available yet");
    } finally {
      setRefreshBusy(false);
    }
  };

  const sortKey = prefs.sort?.key || "default";
  const sortDir = prefs.sort?.dir || "desc";
  const hasRows = guarded.length > 0;

  let body;
  if (vcp) {
    body = <VcpPanel onChart={onChart} group={vcpGroup} onGroup={setVcpGroup} />;
  } else if (!current && !failed) {
    body = <div className="long-term-empty">Loading Long Term…</div>;
  } else if (!hasRows && refreshing) {
    body = (
      <div className="long-term-empty">
        <p>
          Pulling ten years of filings for {refreshing.total ?? meta.universe ?? "your"} companies, about 12 minutes. Rows fill in as they arrive.
        </p>
        <p className="long-term-progress">
          {refreshing.done ?? 0} / {refreshing.total ?? "?"}
          <span className="long-term-zone-track">
            <span
              className="long-term-zone-fill is-leaps"
              style={{ width: `${refreshing.total ? Math.min(100, Math.round(((refreshing.done || 0) / refreshing.total) * 100)) : 0}%` }}
            />
          </span>
        </p>
      </div>
    );
  } else if (!hasRows) {
    body = (
      <div className="long-term-empty">
        <p>Long Term data is not available yet</p>
        <button type="button" className="long-term-btn" onClick={() => setReloadTick((t) => t + 1)}>
          <RefreshCw size={13} /> Retry
        </button>
      </div>
    );
  } else if (peter) {
    body = peterVisible.length ? (
      <div className="long-term-lynch-list" data-testid="long-term-lynch-list">
        {peterVisible.map(({ row, sheet, reason }) => {
          const open = openSym === row.symbol;
          return (
            <div key={row.symbol} className={`long-term-card-slot${open ? " is-open" : ""}`}>
              <LynchCard row={row} sheet={sheet} reason={reason} open={open} onToggle={() => toggleRow(row.symbol)} onChart={onChart} />
              {open ? (
                <Drawer
                  row={row}
                  entry={details[`${row.symbol}:${mos}`]}
                  leap={leapEntry(row.symbol)}
                  onChart={onChart}
                  onClose={() => setOpenSym(null)}
                  onRetry={() => loadDetail(row.symbol)}
                  onRetryLeap={() => loadLeap(row.symbol)}
                  peterOnly
                />
              ) : null}
            </div>
          );
        })}
      </div>
    ) : (
      <div className="long-term-empty">
        {peterAll.length
          ? `No company matches${query ? ` “${query}”` : ""}.`
          : peterScope === "Best" ? "Peter would not buy any of them at today's prices. Tap Quality to see every quality company and his answer for each."
            : peterScope === "Quality" ? "No quality company can be scored right now."
            : peterLists ? `No ${peterScope} company to show.` : `The ${peterScope} list has not loaded yet.`}
      </div>
    );
  } else if (!visible.length) {
    body = <div className="long-term-empty">No tickers match{query ? ` “${query}”` : ""}.</div>;
  } else if (phone) {
    body = (
      <div className="long-term-cards">
        {visible.map((row) => (
          <div key={row.symbol} className="long-term-card-slot">
            <Card
              row={row}
              open={openSym === row.symbol}
              onToggle={() => toggleRow(row.symbol)}
              leap={leapEntry(row.symbol)}
              onRetryLeap={() => loadLeap(row.symbol)}
              leapQueued={leapAuto.has(row.symbol) || openSym === row.symbol}
            />
            {openSym === row.symbol ? (
              <Drawer
                row={row}
                entry={details[`${row.symbol}:${mos}`]}
                leap={leapEntry(row.symbol)}
                onChart={onChart}
                onClose={() => setOpenSym(null)}
                onRetry={() => loadDetail(row.symbol)}
                onRetryLeap={() => loadLeap(row.symbol)}
              />
            ) : null}
          </div>
        ))}
      </div>
    );
  } else {
    body = (
      <div className="long-term-table-wrap" ref={wrapRef}>
        <table className="long-term-table" data-testid="long-term-table">
          <thead>
            <tr>
              {cols.map((c) => {
                const active = sortKey === c.key;
                return (
                  <th
                    key={c.key}
                    className={`is-${c.align}${active ? " is-sorted" : ""}`}
                    aria-sort={active ? (sortDir === "asc" ? "ascending" : "descending") : "none"}
                  >
                    <button type="button" onClick={() => onSort(c.key)}>
                      {c.label}
                      {active ? <span className="long-term-sort-mark">{sortDir === "asc" ? "▲" : "▼"}</span> : null}
                    </button>
                  </th>
                );
              }).reduce((acc, th, i) => {
                acc.push(th);
                if (cols[i].key === "signal") acc.push(<th key="reason" className="is-left is-plain">Reason</th>);
                return acc;
              }, [])}
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => {
              const open = openSym === row.symbol;
              const tone = signalTone(row.signal);
              const cells = [];
              const leap = {
                entry: leapEntry(row.symbol),
                onRetry: () => loadLeap(row.symbol),
                queued: leapAuto.has(row.symbol) || open,
              };
              for (const c of cols) {
                cells.push(<td key={c.key} className={`is-${c.align} is-col-${c.key}`}>{cellContent(c.key, row, leap)}</td>);
                if (c.key === "signal") {
                  cells.push(
                    <td key="reason" className="is-left is-col-reason">
                      <span className={`long-term-reason is-${tone}`} title={reasonText(row)}>{reasonText(row)}</span>
                    </td>,
                  );
                }
              }
              return [
                <tr
                  key={row.symbol}
                  className={`long-term-row is-${tone}${open ? " is-open" : ""}`}
                  data-testid={`long-term-row-${row.symbol}`}
                  aria-expanded={open}
                  tabIndex={0}
                  onClick={() => toggleRow(row.symbol)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      toggleRow(row.symbol);
                    }
                  }}
                >
                  {cells}
                </tr>,
                open ? (
                  <tr key={`${row.symbol}-why`} className="long-term-drawer-row">
                    <td colSpan={cols.length + 1}>
                      <Drawer
                        row={row}
                        entry={details[`${row.symbol}:${mos}`]}
                        leap={leap.entry}
                        onChart={onChart}
                        onClose={() => setOpenSym(null)}
                        onRetry={() => loadDetail(row.symbol)}
                        onRetryLeap={leap.onRetry}
                        width={wrapWidth || undefined}
                      />
                    </td>
                  </tr>
                ) : null,
              ];
            })}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <div className="long-term-panel" data-testid="long-term-panel">
      <header className="long-term-head">
        <div className="long-term-title">
          <h2>Long Term</h2>
          <p className="long-term-sub">
            {vcp ? "VCP screen · Minervini trend template + volatility contraction" : <>{peter ? "Peter Lynch screen" : <>Rule #1 / Buffett screen · {meta.scored ?? DASH} scored of {meta.universe ?? DASH}</>} · filings refreshed {formatEtStamp(meta.refreshedAt)}</>}
            {!vcp && refreshing ? <span className="long-term-live"> · refreshing {refreshing.done ?? 0}/{refreshing.total ?? "?"}…</span> : null}
            {!vcp && meta.deferredUntil ? <span className="long-term-warn"> · Refresh deferred to {meta.deferredUntil}</span> : null}
            {!vcp && failed ? <span className="long-term-warn"> · update failed, retrying</span> : null}
            {!vcp && feedStale ? <span className="long-term-warn" data-testid="long-term-stale"> · prices stale, reconnecting…</span> : null}
          </p>
          {vcp ? (
            <p className="long-term-note" data-testid="long-term-vcp-note">
              Watchlist stocks in an uptrend whose pullbacks keep getting smaller. Buy only a close above the pivot. A checklist, not advice.
            </p>
          ) : peter ? (
            <p className="long-term-note" data-testid="long-term-lynch-note">
              Only quality companies: ones that earn $20 or more a year on every $100 put into the business. A checklist, not advice.
            </p>
          ) : (
            <p className="long-term-note">Rule #1 buys are rare; WAIT rows show the price to buy at</p>
          )}
        </div>
        <div className="long-term-controls">
          <WithInfo k="mos" className="is-mos">
          <div className="long-term-switch" role="group" aria-label="Margin of safety">
            {MOS_OPTIONS.map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={!peter && !vcp && mos === m}
                data-testid={`long-term-mos-${m}`}
                title={`${m}% margin of safety`}
                onClick={() => {
                  chooseView("mos");
                  if (mos !== m) {
                    setOpenSym(null);
                    updatePrefs({ mos: m });
                  }
                }}
              >
                {m}% MOS
              </button>
            ))}
            <button
              type="button"
              aria-pressed={peter}
              data-testid="long-term-peter"
              title="Peter Lynch's star sheet for the quality companies"
              onClick={() => {
                setOpenSym(null);
                chooseView("peter");
              }}
            >
              Peter
            </button>
            <button
              type="button"
              aria-pressed={vcp}
              data-testid="long-term-vcp"
              title="VCP: Watchlist stocks in a volatility contraction pattern (Minervini)"
              onClick={() => {
                setOpenSym(null);
                chooseView("vcp");
              }}
            >
              VCP
            </button>
          </div>
          </WithInfo>
          {vcp ? null : <input
            type="search"
            className="long-term-search"
            data-testid="long-term-search"
            placeholder="Ticker or name"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search tickers"
          />}
          {isAdmin && !vcp ? (
            <>
              <button
                type="button"
                className="long-term-btn"
                data-testid="long-term-refresh"
                disabled={refreshBusy}
                onClick={onRefresh}
                title="Re-read every company's filings (deferred during market hours)"
              >
                <RefreshCw size={13} className={refreshBusy ? "is-spinning" : ""} /> Refresh
              </button>
              {refreshMsg ? <span className="long-term-refresh-msg">{refreshMsg}</span> : null}
            </>
          ) : null}
        </div>
      </header>

      {peter ? (
        <>
          <p className="long-term-lynch-legend" data-testid="long-term-lynch-legend">
            <b>The star sheet:</b> five checks built on Peter&apos;s ideas, one star each (the limits are this page&apos;s own): ★ profit grew 10% to 50% a year · ★ sales grew 5% or more a year · ★ it has borrowed $80 or less for every $100 of its owners&apos; money · ★ the cash left over each year is growing · ★ the price is at or under his fair price for how fast the profit grows (score 1 or less). The score is what you pay for every $1 of yearly profit, divided by how fast the profit grows. Cyclical means good years and bad years take turns (chips, oil, metals, cars…): it is never called cheap and the price check is not used for it.
          </p>
          {/* Closed by default so the top of the page stays as short as before (Ganesh 11-19: "this looks good"). */}
          <details className="long-term-lynch-more" data-testid="long-term-lynch-backtest">
            <summary>Back-test: CHEAP did not beat the quality group · tap for details</summary>
            <p>{LYNCH_BACKTEST_NOTE}</p>
            <p>The price-for-growth score counts the yearly payout to owners (the dividend) as part of the growth. A card warns when unsold goods are piling up: it sells through its goods 10% or more slower than a year ago.</p>
            <p data-testid="long-term-lynch-own-choices">{LYNCH_OWN_CHOICES}</p>
          </details>
          <div className="long-term-switch long-term-lynch-scope" role="group" aria-label="Which companies">
            {LYNCH_SCOPES.map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={peterScope === s}
                data-testid={`long-term-lynch-scope-${s}`}
                className={s === "Best" ? "is-both" : undefined}
                title={s === "Best" ? "Every check passes and the price is at or under his fair price for the growth"
                  : s === "Quality" ? "Every quality company (earns $20 or more a year on every $100 put in)"
                  : s === "Mag7" ? "Every Mag7 company, quality or not" : "Every company on your Watchlist, quality or not"}
                onClick={() => {
                  setOpenSym(null);
                  setPeterScope(s);
                }}
              >
                {LYNCH_SCOPE_LABEL[s]} <b>{peterScopeCounts[s] ?? 0}</b>
              </button>
            ))}
          </div>
          {peterScope === "Best" ? (
            <p className="long-term-lynch-legend" data-testid="long-term-lynch-best-note">
              <b>Peter would buy:</b> every check passes, and the price is at or under his fair price for the growth. Tap a card to read why, and when he would sell. His checklist is not a promise the price goes up.
            </p>
          ) : null}
          <details className="long-term-lynch-more" data-testid="long-term-lynch-tiles-note">
            <summary>What CHEAP, ABOVE FAIR, PRICEY and CYCLICAL mean · tap</summary>
            <p>{LYNCH_TILES_NOTE}</p>
          </details>
          <div className="long-term-tiles" role="group" aria-label="Filter by price for growth">
            {LYNCH_TILES.map((t) => {
              const active = peterTile === t;
              return (
                <button
                  key={t}
                  type="button"
                  className={`long-term-tile is-${LYNCH_TONE[t]}${active ? " is-active" : ""}`}
                  data-testid={`long-term-lynch-tile-${t}`}
                  aria-pressed={active}
                  title={LYNCH_TILE_TITLE[t]}
                  onClick={() => setPeterTile(active ? null : t)}
                >
                  <span>{LYNCH_VERDICT_LABEL[t]}</span>
                  <b>{peterCounts[t]}</b>
                </button>
              );
            })}
          </div>
        </>
      ) : null}
      {peter || vcp ? null : <TilesInfo />}
      <div className="long-term-tiles" role="group" aria-label="Filter by signal" hidden={peter || vcp}>
        {TILES.map((t) => {
          const count = counts[t] || 0;
          const active = prefs.tile === t;
          const glow = (t === "BUY" || t === "LEAPS" || t === "SETUP") && count > 0;
          return (
            <button
              key={t}
              type="button"
              className={`long-term-tile is-${TILE_TONE[t]}${active ? " is-active" : ""}${glow ? " is-glow" : ""}`}
              data-testid={`long-term-tile-${t}`}
              aria-pressed={active}
              title={TILE_TITLE[t]}
              onClick={() => updatePrefs({ tile: active ? null : t })}
            >
              <span>{TILE_LABEL[t]}</span>
              <b>{count}</b>
            </button>
          );
        })}
      </div>

      {body}

      {vcp ? null : (
        <footer className="long-term-footer" data-testid="long-term-footer">
          <p><span>ETFs, no company filings:</span> {etfs.length ? etfs.join(", ") : DASH}</p>
          <p><span>No SEC filings:</span> {noFilings.length ? noFilings.join(", ") : DASH}</p>
        </footer>
      )}
    </div>
  );
}
