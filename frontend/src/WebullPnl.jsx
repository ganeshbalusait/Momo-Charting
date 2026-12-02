// Webull P&L journal card (2026-12-02, his "I want journal like Webull"): the account (Cash / Margin), the
// range (1D 5D 1M 3M YTD All), the P&L overview with P&L % and P&L by asset class, the trend, the P&L
// calendar, the symbol scorecard and the finished trades by day. Built from Webull's own filled orders
// (the engine's `journal`), so his own Webull trades are in it too. Words and numbers: webullPnl.js.
import { useState } from "react";
import {
  PNL_DEFAULT_RANGE, PNL_RANGES, PNL_TABS, pnlAccountChoices, pnlJournalSummary, pnlAccountKey, pnlCalendar, pnlDefaultMonth, pnlOverview, pnlScorecard, pnlTradeDays, shiftMonth,
} from "./webullPnl.js";

const ACCOUNTS = [["cash", "Cash"], ["margin", "Margin"]];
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

function Calendar({ acct, today }) {
  const [month, setMonth] = useState(null);
  const shown = month || pnlDefaultMonth(acct, today);
  const cal = pnlCalendar(acct, shown, today);
  return (
    <div className="wb-pnl-cal" data-testid="wb-pnl-calendar">
      <div className="wb-pnl-cal-head">
        <button type="button" className="wb-pnl-arrow" data-testid="wb-cal-prev" aria-label="Month before" onClick={() => setMonth(shiftMonth(shown, -1))}>‹</button>
        <b data-testid="wb-cal-month">{cal.label}</b>
        <button type="button" className="wb-pnl-arrow" data-testid="wb-cal-next" aria-label="Month after" disabled={shown >= today.slice(0, 7)}
          onClick={() => setMonth(shiftMonth(shown, 1))}>›</button>
        <span className={"wb-pnl-cal-total " + cal.tone} data-testid="wb-cal-total">{cal.total}</span>
      </div>
      <div className="wb-pnl-grid" role="grid" aria-label={`P&L calendar, ${cal.label}`}>
        {cal.columns.map((d) => <span key={d} className={"wb-pnl-wd tt-dim" + (d === "Week" ? " is-week" : "")}>{d}</span>)}
        {cal.rows.map((row, r) => [
          ...row.days.map((c, i) => (
            <span key={c.key || `x${r}-${i}`} role="gridcell" data-day={c.key || undefined}
              className={"wb-pnl-cell" + (c.date ? "" : " is-blank") + (c.tone ? " " + c.tone + " has-pl" : "") + (c.isToday ? " is-today" : "")}>
              {c.date ? <i>{c.date}</i> : null}
              {c.money ? <b>{c.money.replace(/\.\d\d$/, "")}</b> : null}
            </span>
          )),
          <span key={`w${r}`} role="gridcell" data-week={row.key || undefined} data-testid="wb-cal-week"
            className={"wb-pnl-cell wb-pnl-week" + (row.week.tone ? " " + row.week.tone : "")}>
            <i>Wk</i>
            {row.week.money ? <b>{row.week.money.replace(/\.\d\d$/, "")}</b> : <b className="tt-dim">–</b>}
          </span>,
        ])}
      </div>
      <p className="tt-dim wb-pnl-cal-foot">{cal.won} green day{cal.won === 1 ? "" : "s"} · {cal.lost} red day{cal.lost === 1 ? "" : "s"}</p>
    </div>
  );
}

function Scorecard({ score }) {
  const tile = (key, label, value, cls = "") => (
    <div className="tt-tile" data-testid={`wb-score-${key}`}><span>{label}</span><b className={cls}>{value}</b></div>
  );
  return (
    <div className="wb-pnl-score" data-testid="wb-pnl-score">
      <h5>Symbol P&amp;L</h5>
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
            <div className="wb-score-row" key={r.ticker} data-testid="wb-score-row">
              <b>{r.ticker}</b>
              <span className="tt-dim">{r.trades} trade{r.trades === 1 ? "" : "s"}</span>
              <span className="wb-score-bar"><i className={r.tone === "is-down" ? "is-down-fill" : "is-up-fill"} style={{ width: `${Math.max(2, r.bar * 100)}%` }} /></span>
              <b className={r.tone}>{r.money}</b>
            </div>
          ))}
        </div>
      ) : <span className="tt-why">No closed trades in this range.</span>}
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
  const [range, setRange] = useState(PNL_DEFAULT_RANGE);
  const [tab, setTab] = useState(readTab);
  const pickTab = (next) => { setTab(next); try { localStorage.setItem(TAB_KEY, next); } catch { /* private window */ } };
  const journal = view?.journal;
  const choices = pnlAccountChoices(mode);
  const key = picked && choices.includes(picked) ? picked : pnlAccountKey(mode);
  const acct = journal?.accounts?.[key];
  const value = (Array.isArray(view?.accounts) ? view.accounts : []).find((a) => a.key === key)?.value;
  const overview = pnlOverview(acct, range, today, value);
  const score = pnlScorecard(acct, range, today);
  const tradeDays = pnlTradeDays(acct, range, today);
  const summary = pnlJournalSummary(acct, range, today);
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
          <Calendar key={key} acct={acct} today={today} />
          <Scorecard score={score} />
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
            {!tradeDays.length ? <span className="tt-why">No closed trades in this range.</span> : null}
            {tradeDays.map((day) => (
              <div className="wb-day" key={day.day} data-testid="wb-day">
                <h5 className="wb-day-head">{day.label} · <span className={day.tone}>{day.total}</span></h5>
                <div className="tt-grid">
                  {day.rows.map((r) => (
                    <div className="tt-row" key={r.key} data-testid="wb-trade">
                      <span className="tt-row-main">
                        <b>{r.title}</b>
                        <span className="tt-row-trade"><em>{r.contract}</em><em>{r.when}</em></span>
                        <small>{r.reason}</small>
                      </span>
                      <span className="tt-row-right">
                        <span className={"tt-row-money " + r.tone}>{r.money}{r.pct ? <small className="tt-row-pct">{r.pct}</small> : null}</span>
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
          )}
        </>
      )}
    </div>
  );
}
