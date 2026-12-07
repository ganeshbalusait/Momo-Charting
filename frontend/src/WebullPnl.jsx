// Webull P&L journal card (2026-12-02, his "I want journal like Webull"): the account (Cash / Margin), the
// range (1D 5D 1M 3M YTD All), the P&L overview with P&L % and P&L by asset class, the trend, the P&L
// calendar, the symbol scorecard and the finished trades by day. Built from Webull's own filled orders
// (the engine's `journal`), so his own Webull trades are in it too. Words and numbers: webullPnl.js.
import { useCallback, useEffect, useRef, useState } from "react";
import {
  PNL_DEFAULT_RANGE, PNL_RANGES, PNL_TABS, pnlAccountChoices, pnlJournalSummary, pnlAccountKey, pnlCalendar, pnlDefaultMonth, pnlOverview, pnlScorecard, pnlBreakdowns, pnlDayTrades, pnlTradeDays, pnlWeekTrades, pnlPickPeriod, pnlOutcomes, journalReadState, WEBULL_JOURNAL_REVIEW_URL,
} from "./webullPnl.js";
import WebullTickerPage from "./WebullTickerPage.jsx";

const ACCOUNTS = [["cash", "Cash"], ["margin", "Margin"]];
// 2026-12-07 (his "When I click on this tickers it should show me when I took the trade"): a ticker row opens its page.
// The row keeps its own words (and a table row stays a row); the title says what a tap does.
const tapProps = (ticker, onOpen) => ({
  tabIndex: 0, title: `${ticker}: P&L and every trade`,
  onClick: () => onOpen(ticker),
  onKeyDown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(ticker); } },
});
const TAB_KEY = "wb.pnlTab";   // the tab he left open (this browser only)
const readTab = () => { try { return localStorage.getItem(TAB_KEY) === "journal" ? "journal" : "pnl"; } catch { return "pnl"; } };

function Trend({ overview }) {
  const pts = overview.trend;
  if (!pts.length) return null;
  const W = 300, H = 120, mid = H / 2;
  const top = Math.max(1, ...pts.map((p) => Math.abs(p.pl)), ...pts.map((p) => Math.abs(p.cum)));
  const y = (v) => mid - (v / top) * (mid - 6);
  const step = W / pts.length;
  const line = pts.map((p, i) => `${(i + 0.5) * step},${y(p.cum)}`).join(" ");
  return (
    <div className="wb-pnl-trend" data-testid="wb-pnl-trend">
      <h5>{overview.title}</h5>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`${overview.title}: ${overview.money}`}>
        <line x1="0" x2={W} y1={mid} y2={mid} className="wb-pnl-zero" vectorEffect="non-scaling-stroke" />
        {pts.map((p, i) => (p.pl ? (
          <rect key={p.day} x={i * step + step * 0.2} width={step * 0.6} y={Math.min(y(p.pl), mid)} height={Math.abs(y(p.pl) - mid)}
            className={p.pl > 0 ? "is-up-fill" : "is-down-fill"}><title>{`${p.label}: ${p.pl}`}</title></rect>
        ) : null))}
        {pts.length > 1 ? <polyline points={line} className="wb-pnl-line" vectorEffect="non-scaling-stroke" /> : null}
      </svg>
      <div className="wb-pnl-axis tt-dim"><span>{pts[0].label}</span><span>{pts.at(-1).label}</span></div>
    </div>
  );
}

/** Today's AI read (2026-12-03, his "Use AI summaries in smart way"): one a day, on a tap, numbers from the app. */
function JournalRead({ saved, acctKey, range, count, answer, setAnswer }) {
  const [busy, setBusy] = useState(false);
  const read = journalReadState({ saved, answer, busy, key: acctKey, range, count });
  if (!read.show) return null;
  const ask = async () => {
    setBusy(true);
    try {
      const res = await fetch(WEBULL_JOURNAL_REVIEW_URL, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ account: acctKey, range }), signal: AbortSignal.timeout(30000) });
      const out = await res.json().catch(() => null);
      const asked = { day: saved?.day, account: acctKey, range };
      setAnswer(res.ok && out?.ok ? { ...out, ...asked } : { ...asked, error: out?.error || "Could not get the AI read just now." });
    } catch {
      setAnswer({ day: saved?.day, account: acctKey, range, error: "Could not reach the app just now." });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="wb-ai-read" data-testid="wb-ai-read">
      <h5>{read.heading}</h5>
      {read.text ? <p className="wb-ai-text" data-testid="wb-ai-text">{read.text}</p> : null}
      {read.asOf ? <span className="tt-dim" data-testid="wb-ai-asof">{read.asOf}</span> : null}
      {read.label ? <span className="tt-dim wb-ai-label">{read.label}</span> : null}
      {read.note ? <span className="tt-why" data-testid="wb-ai-note" role="status">{read.note}</span> : null}
      {read.look ? <span className="wb-ai-look" data-testid="wb-ai-look">{read.look} <em className="tt-dim">(from the numbers)</em></span> : null}
      {read.button ? (
        <button type="button" className="desk-btn" data-testid="wb-ai-ask" disabled={read.busy} onClick={ask}>{read.button}</button>
      ) : null}
    </div>
  );
}

/** How the app's Webull trades ended (2026-12-03, his "Journal, we know how much target hit or stop loss hit, BE or
 *  order cancelled. All the details needed"): a count per ending, then each trade with the app's reason. */
function Outcomes({ out }) {
  return (
    <div className="wb-outcomes" data-testid="wb-outcomes">
      <h5>How app trades ended</h5>
      <div className="wb-pnl-score-tiles wb-journal-tiles">
        {out.counts.map((c) => (
          <div className={"tt-tile wb-outcome-tile is-" + c.key} key={c.key} data-testid={`wb-outcome-count-${c.key}`}>
            <span>{c.label.toUpperCase()}</span><b>{c.count}</b>
          </div>
        ))}
      </div>
      {out.rows.length ? (
        <div className="tt-grid">
          {out.rows.map((r) => (
            <div className="tt-row" key={r.key} data-testid="wb-outcome-row">
              <span className="tt-row-main">
                <b>{r.title}</b>
                <span className="tt-row-trade"><span className={"wb-outcome is-" + r.okey}>{r.outcome}</span><em>{r.when}</em></span>
                {r.detail ? <small>{r.detail}</small> : null}
              </span>
              <span className="tt-row-right"><span className={"tt-row-money " + r.tone}>{r.money}</span></span>
            </div>
          ))}
        </div>
      ) : <span className="tt-why">No app trades ended in this range.</span>}
    </div>
  );
}

/** A day's trades, as on the Journal tab. */
function TradeRows({ rows }) {
  return (
    <div className="tt-grid">
      {rows.map((r) => (
        <div className="tt-row" key={r.key} data-testid="wb-trade">
          <span className="tt-row-main">
            <b>{r.title}</b>
            <span className="tt-row-trade"><em>{r.contract}</em><em>{r.when}</em></span>
            <small>{r.reason}</small>
            {r.outcome ? (
              <small className="wb-outcome-line">
                <span className={"wb-outcome is-" + r.outcomeKey} data-testid="wb-trade-outcome">{r.outcome}</span>
                {r.exit ? <span className="tt-dim" data-testid="wb-trade-exit">{r.exit}</span> : null}
              </small>
            ) : null}
          </span>
          <span className="tt-row-right">
            <span className={"tt-row-money " + r.tone}>{r.money}{r.pct ? <small className="tt-row-pct">{r.pct}</small> : null}</span>
          </span>
        </div>
      ))}
    </div>
  );
}

// 2026-12-02 (his "Like this", the Ticker trader's calendar): the same boxes, words and buttons as that page.
// 2026-12-03 (his "why I see Google also when I choose it from calendar like Dec 2nd it will show or week show fix
// it"): the pick (a day, or a week box) lives in WebullPnl, so the tables and the scorecard below show that period.
function Calendar({ acct, today, pick, onPick }) {
  const thisMonth = today.slice(0, 7);
  const [month, setMonth] = useState(null);
  const shown = month || pnlDefaultMonth(acct, today);
  const cal = pnlCalendar(acct, shown, today);
  // 2026-12-02 ("When I click on any days I want to see the trades"): a tap on a traded day lists its trades
  // under the calendar; a second tap on it closes them. A week box does the same for its week.
  const mine = pick && pick.month === cal.key ? pick : null;
  const picked = !mine ? null : mine.kind === "week" ? pnlWeekTrades(acct, mine.key, cal.key) : pnlDayTrades(acct, mine.key);
  const panel = useRef(null);
  useEffect(() => { if (picked) panel.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" }); }, [mine?.kind, mine?.key]);
  const pickOne = (kind, key) => onPick(mine && mine.kind === kind && mine.key === key ? null : { kind, key, month: cal.key });
  const pick1 = (c) => { if (c.pnl) pickOne("day", c.key); };
  const goMonth = (m) => { setMonth(m); onPick(null); };
  const dayPicked = (key) => mine?.kind === "day" && mine.key === key;
  return (
    <div className="wb-pnl-cal" data-testid="wb-pnl-calendar">
      <div className="desk-card-head">
        <h4 data-testid="wb-cal-month">{cal.label}</h4>
        <span className="desk-cal-nav">
          <button type="button" className="desk-btn" data-testid="wb-cal-prev" aria-label="Previous month" onClick={() => goMonth(cal.prev)}>‹</button>
          <button type="button" className="desk-btn" data-testid="wb-cal-this" onClick={() => goMonth(thisMonth)} disabled={cal.key === thisMonth}>This month</button>
          <button type="button" className="desk-btn" data-testid="wb-cal-next" aria-label="Next month" onClick={() => goMonth(cal.next)} disabled={cal.key >= thisMonth}>›</button>
        </span>
        <span className="desk-cal-total" data-testid="wb-cal-total">Month: <b className={cal.tone}>{cal.pnl}</b> · {cal.days} {cal.days === 1 ? "day" : "days"} traded{cal.trades ? ` · ${cal.trades} ${cal.trades === 1 ? "trade" : "trades"}` : ""}</span>
      </div>
      <div className="desk-cal" role="table" aria-label={`Daily results for ${cal.label}`}>
        <div className="desk-cal-row is-head" role="row">
          {["Mon", "Tue", "Wed", "Thu", "Fri", "Week"].map((name) => <span key={name} role="columnheader">{name}</span>)}
        </div>
        {cal.weeks.map((week) => (
          <div key={week.key} className="desk-cal-row" role="row">
            {week.cells.map((c) => (
              <span key={c.key} role="cell" title={c.pnl ? `${c.title} · tap to see the trades` : c.title} data-day={c.inMonth ? c.key : undefined}
                tabIndex={c.pnl ? 0 : undefined} aria-pressed={c.pnl ? dayPicked(c.key) : undefined}
                onClick={() => pick1(c)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick1(c); } }}
                className={"desk-cal-cell" + (c.inMonth ? "" : " is-out") + (c.tone ? " " + c.tone : "") + (c.isToday ? " is-today" : "")
                  + (c.pnl ? " is-tap" : "") + (dayPicked(c.key) ? " is-picked" : "")}>
                {c.inMonth ? <span className="desk-cal-num">{c.num}</span> : null}
                {c.pnl ? <b className="desk-cal-pnl">{c.pnl}</b> : null}
                {c.trades ? <span className="desk-cal-trades">{c.trades} {c.trades === 1 ? "trade" : "trades"}</span> : null}
              </span>
            ))}
            <span role="cell" data-testid="wb-cal-week" title={week.days ? "Tap to see this week" : undefined}
              tabIndex={week.days ? 0 : undefined} aria-pressed={week.days ? mine?.kind === "week" && mine.key === week.key : undefined}
              onClick={() => { if (week.days) pickOne("week", week.key); }}
              onKeyDown={(e) => { if (week.days && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); pickOne("week", week.key); } }}
              className={"desk-cal-cell is-week" + (week.tone ? " " + week.tone : "") + (week.days ? " is-tap" : "")
                + (mine?.kind === "week" && mine.key === week.key ? " is-picked" : "")}>
              <b className="desk-cal-pnl">{week.pnl}</b>
              {week.days ? <span className="desk-cal-trades">{week.trades ? `${week.trades} ${week.trades === 1 ? "trade" : "trades"}` : `${week.days} ${week.days === 1 ? "day" : "days"}`}</span> : null}
            </span>
          </div>
        ))}
      </div>
      {picked ? (
        <div className="wb-day wb-cal-day" ref={panel} data-testid="wb-cal-day">
          <h5 className="wb-day-head">
            {picked.label} · <span className={picked.tone}>{picked.total}</span> · {picked.count} {picked.count === 1 ? "trade" : "trades"}
            <button type="button" className="desk-btn wb-cal-day-close" data-testid="wb-cal-day-close" aria-label={mine?.kind === "week" ? "Close the week's trades" : "Close the day's trades"} onClick={() => onPick(null)}>✕</button>
          </h5>
          <TradeRows rows={picked.rows} />
        </div>
      ) : null}
    </div>
  );
}

/** The Ticker trader's tables (Call vs Put, Time of day bought, Hold time, By ticker), over the chosen range. */
function Breakdowns({ tables, period, onClear, onOpen }) {
  return (
    <div className="tj-breakdowns wb-pnl-breakdowns" data-testid="wb-pnl-breakdowns">
      {period ? (
        <div className="wb-pnl-period" data-testid="wb-pnl-period" role="status">
          <span>Showing <b>{period.label}</b></span>
          <button type="button" className="desk-btn" data-testid="wb-pnl-period-clear" onClick={onClear}>Whole range</button>
        </div>
      ) : null}
      {tables.map((table) => (
        <div key={table.key} className="wb-pnl-side-table" data-testid={`wb-breakdown-${table.key}`}>
          <h5>{table.title.toUpperCase()}</h5>
          {table.rows.length ? (
            <div className="tj-table" role="table" aria-label={table.title}>
              <div className="tj-tr is-head" role="row"><span role="columnheader" /><span role="columnheader">Trades</span>
                <span role="columnheader">Win</span><span role="columnheader">Net</span></div>
              {table.rows.map((r) => (
                <div key={r.key} className={"tj-tr" + (r.trades ? "" : " is-empty") + (table.key === "ticker" && r.trades ? " is-tap" : "")} role="row"
                  data-testid={table.key === "ticker" ? "wb-breakdown-ticker-row" : undefined}
                  {...(table.key === "ticker" && r.trades ? tapProps(r.key, onOpen) : {})}>
                  <span role="cell">{r.label}</span><span role="cell">{r.trades}</span><span role="cell">{r.win}</span>
                  <b role="cell" className={r.tone}>{r.net}</b>
                </div>
              ))}
            </div>
          ) : <span className="tt-why">{period ? "No closed trades on this pick." : "No closed trades in this range."}</span>}
        </div>
      ))}
    </div>
  );
}

function Scorecard({ score, period, onOpen }) {
  const tile = (key, label, value, cls = "") => (
    <div className="tt-tile" data-testid={`wb-score-${key}`}><span>{label}</span><b className={cls}>{value}</b></div>
  );
  return (
    <div className="wb-pnl-score" data-testid="wb-pnl-score">
      <h5 data-testid="wb-score-head">Symbol P&amp;L{period ? ` · ${period.label}` : ""}</h5>
      <div className="wb-pnl-score-tiles">
        {tile("symbols", "SYMBOLS TRADED", String(score.symbols))}
        {tile("win", "WIN RATE", score.winRate)}
        {tile("winners", "WINNERS", String(score.winners), "is-up")}
        {tile("losers", "LOSERS", String(score.losers), "is-down")}
        {tile("even", "BREAK-EVEN", String(score.even))}
      </div>
      {score.rows.length ? (
        <div className="wb-pnl-score-rows">
          {score.rows.map((r) => (
            <div className="wb-score-row is-tap" key={r.ticker} data-testid="wb-score-row" role="button" {...tapProps(r.ticker, onOpen)}>
              <b>{r.ticker}</b>
              <span className="tt-dim">{r.trades} trade{r.trades === 1 ? "" : "s"}</span>
              <span className="wb-score-bar"><i className={r.tone === "is-down" ? "is-down-fill" : "is-up-fill"} style={{ width: `${Math.max(2, r.bar * 100)}%` }} /></span>
              <b className={r.tone}>{r.money}</b>
            </div>
          ))}
        </div>
      ) : <span className="tt-why">{period ? "No closed trades on this pick." : "No closed trades in this range."}</span>}
    </div>
  );
}

/** "AAPL −$2,504.53": the ticker, then the money kept on one line (never split after the minus sign). */
function TickerMoney({ text }) {
  const i = String(text).indexOf(" ");
  return i < 0 ? text : <>{text.slice(0, i)} <span className="wb-nowrap">{text.slice(i + 1)}</span></>;
}

export default function WebullPnl({ view, mode, today }) {
  const [picked, setPicked] = useState(null);
  const [range, setRangeOnly] = useState(PNL_DEFAULT_RANGE);
  // A day or week picked on the calendar (with the account and month it was picked in); a new range clears it.
  const [calPick, setCalPick] = useState(null);
  const setRange = (next) => { setRangeOnly(next); setCalPick(null); };
  const [tab, setTab] = useState(readTab);
  // the last AI read tap's reply, kept across account / range switches (one read a day for all of them)
  const [readAnswer, setReadAnswer] = useState(null);
  // the ticker page open over the app (null = closed)
  const [tickerPage, setTickerPage] = useState(null);
  const closeTicker = useCallback(() => setTickerPage(null), []);
  const pickTab = (next) => { setTab(next); try { localStorage.setItem(TAB_KEY, next); } catch { /* private window */ } };
  const journal = view?.journal;
  const choices = pnlAccountChoices(mode);
  const key = picked && choices.includes(picked) ? picked : pnlAccountKey(mode);
  const acct = journal?.accounts?.[key];
  const value = (Array.isArray(view?.accounts) ? view.accounts : []).find((a) => a.key === key)?.value;
  const overview = pnlOverview(acct, range, today, value);
  const pick = calPick && calPick.acct === key ? calPick : null;
  const period = pnlPickPeriod(pick, pick?.month);
  const score = pnlScorecard(acct, range, today, period);
  const tradeDays = pnlTradeDays(acct, range, today);
  const summary = pnlJournalSummary(acct, range, today);
  const outcomes = pnlOutcomes(view?.history, key, range, today);
  const readYet = !!acct?.readThrough;
  return (
    <div className="tt-card wb-pnl" data-testid="wb-pnl">
      <div className="tt-card-head"><h4 data-testid="wb-pnl-title">{choices.length > 1 ? "WEBULL" : key.toUpperCase()}</h4>{acct?.since ? <span className="tt-dim">since {acct.since}</span> : null}</div>
      <div className="wb-pnl-tabs" role="tablist" aria-label="P&L or Journal">
        {PNL_TABS.map(([k, label]) => (
          <button type="button" role="tab" key={k} data-testid={`wb-tab-${k}`} aria-selected={tab === k} onClick={() => pickTab(k)}>{label}</button>
        ))}
      </div>
      <div className="wb-pnl-switches">
        {choices.length > 1 ? (
          <div className="bh-seg" role="group" aria-label="P&L account">
            {ACCOUNTS.map(([k, label]) => (
              <button type="button" key={k} data-testid={`wb-pnl-acct-${k}`} aria-pressed={key === k} onClick={() => setPicked(k)}>{label}</button>
            ))}
          </div>
        ) : null}
        <div className="bh-seg wb-pnl-ranges" role="group" aria-label="P&L range">
          {PNL_RANGES.map(([k, label]) => (
            <button type="button" key={k} data-testid={`wb-pnl-range-${k}`} aria-pressed={range === k} onClick={() => setRange(k)}>{label}</button>
          ))}
        </div>
      </div>
      {journal?.error ? <p className="wb-note" data-testid="wb-pnl-error">{journal.error}</p> : null}
      {!readYet ? (
        <span className="tt-why" data-testid="wb-pnl-empty">Reading Webull's order history… the P&amp;L shows here in a minute or two.</span>
      ) : (
        <>
          {tab === "pnl" ? (<>
          <div className="wb-pnl-overview" data-testid="wb-pnl-overview">
            <div className="wb-pnl-main">
              <span className="tt-dim">P&amp;L</span>
              <b className={"wb-pnl-money " + overview.tone} data-testid="wb-pnl-money">{overview.money}</b>
              {overview.pct ? <span className={overview.tone} data-testid="wb-pnl-pct">{overview.pct}</span> : null}
            </div>
            <div className="wb-pnl-side">
              <span className="tt-dim">Realized P&amp;L <b className={overview.tone}>{overview.money}</b></span>
              <span className="tt-dim">Fees <b>{overview.fees}</b></span>
              {overview.byClass.map((c) => (
                <span className="tt-dim" key={c.key} data-testid="wb-pnl-class">{c.label} <b className={c.tone}>{c.money}</b></span>
              ))}
            </div>
          </div>
          <Trend overview={overview} />
          <Calendar key={key} acct={acct} today={today} pick={pick} onPick={(next) => setCalPick(next ? { ...next, acct: key } : null)} />
          <Breakdowns tables={pnlBreakdowns(acct, range, today, period)} period={period} onClear={() => setCalPick(null)} onOpen={setTickerPage} />
          <Scorecard score={score} period={period} onOpen={setTickerPage} />
          {tickerPage ? (
            <WebullTickerPage acct={acct} ticker={tickerPage} range={range} today={today} period={period}
              rangeLabel={PNL_RANGES.find(([k]) => k === range)?.[1] || range}
              positions={(Array.isArray(view?.accounts) ? view.accounts : []).find((a) => a.key === key)?.positions}
              history={(Array.isArray(view?.history) ? view.history : []).filter((h) => h?.account === key)}
              legs={(Array.isArray(view?.legs) ? view.legs : []).filter((l) => l?.account === key)}
              onClose={closeTicker} />
          ) : null}
          </>) : (
          <div className="wb-pnl-trades" role="tabpanel" data-testid="wb-pnl-trades">
            <div className="wb-pnl-score-tiles wb-journal-tiles">
              <div className="tt-tile" data-testid="wb-journal-trades"><span>TRADES</span><b>{summary.trades}</b></div>
              <div className="tt-tile" data-testid="wb-journal-won"><span>WON</span><b className="is-up">{summary.won}</b></div>
              <div className="tt-tile" data-testid="wb-journal-lost"><span>LOST</span><b className="is-down">{summary.lost}</b></div>
              <div className="tt-tile" data-testid="wb-journal-win"><span>WIN RATE</span><b>{summary.winRate}</b></div>
              <div className="tt-tile" data-testid="wb-journal-best"><span>BEST</span><b className="is-up"><TickerMoney text={summary.best} /></b></div>
              <div className="tt-tile" data-testid="wb-journal-worst"><span>WORST</span><b className="is-down"><TickerMoney text={summary.worst} /></b></div>
            </div>
            <JournalRead key={`${key}-${range}`} saved={view?.journalReview} acctKey={key} range={range}
              answer={readAnswer} setAnswer={setReadAnswer}
              count={outcomes.counts.filter((c) => c.key !== "cancelled").reduce((n, c) => n + c.count, 0)} />
            <Outcomes out={outcomes} />
            {!tradeDays.length ? <span className="tt-why">No closed trades in this range.</span> : null}
            {tradeDays.map((day) => (
              <div className="wb-day" key={day.day} data-testid="wb-day">
                <h5 className="wb-day-head">{day.label} · <span className={day.tone}>{day.total}</span></h5>
                <TradeRows rows={day.rows} />
              </div>
            ))}
          </div>
          )}
        </>
      )}
    </div>
  );
}
