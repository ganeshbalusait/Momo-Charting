// The earnings card and the "earnings and financials" board (2026-11-29, Ganesh, from five TradingView
// screenshots: "One more feature, I want like this and futures earnings also").
//
//  - EarningsCard: what a tap on a chart's E icon opens. Laid out like TradingView's "Earnings & Revenue" card:
//    the AI's one-line reading of the earnings release ("Keep reading" opens its points), the date with a moon
//    or a sun, the period ending, then EARNINGS and REVENUE as Reported / Estimate / Surprise, and "See all".
//  - EarningsBoard: what "See all" opens. Annual | Quarterly, a pill for every period INCLUDING the ones still
//    to come (the analysts' estimates: his "futures earnings"), an EPS card and a Revenue card for the picked
//    period, then the Income statement and Balance sheet charts.
//
// Logic in chartFinancials.js. The numbers of the tapped report show at once from the chart's own earnings
// row; the rest is read from /api/chart-financials and /api/ai/earnings-summary when the card opens.

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronRight, Moon, Sparkles, Sun } from "lucide-react";
import {
  barChart, dateLabel, defaultPill, earningsCard, earningsSummaryUrl, financialsUrl, isPickKey, matchQuarter, moneyText, nextReportLine, periodCards, periodValues,
  pills, seriesName,
} from "./chartFinancials.js";
import { Popup } from "./chartEventsPopup.jsx";
import "./chartEvents.css";

// ---- reads -----------------------------------------------------------------------------------------------------
const PENDING_RETRY_MS = 2500;
const PENDING_TRIES = 16;
const KEEP_MS = 5 * 60 * 1000;
// A finished answer is kept for a few minutes, so the board opens at once after the card has read the same thing.
const kept = new Map();
const keptBody = (url) => {
  const hit = kept.get(url);
  return hit && Date.now() - hit.at < KEEP_MS ? hit.body : null;
};

// Reads a route that answers { pending: true } while the server is still working: asks again every 2.5 s, at
// most 16 times (the same patience as the headlines' AI summary). -> { status: "loading" | "done", body }.
function usePendingRead(url, failText) {
  const [state, setState] = useState(() => ({ url: "", status: "idle", body: null }));
  useEffect(() => {
    if (!url) return undefined;
    const ready = keptBody(url);
    if (ready) { setState({ url, status: "done", body: ready }); return undefined; }
    const controller = new AbortController();
    let timer = 0;
    let tries = 0;
    setState({ url, status: "loading", body: null });
    const load = () => {
      fetch(url, { signal: controller.signal })
        .then((response) => (response.ok ? response.json() : null))
        .then((body) => {
          if (controller.signal.aborted) return;
          if (body?.pending && tries < PENDING_TRIES) {
            tries += 1;
            timer = window.setTimeout(load, PENDING_RETRY_MS);
            return;
          }
          if (body?.pending) { setState({ url, status: "done", body: { available: false, reason: "This is taking longer than usual. Close this and open it again in a minute." } }); return; }
          if (body?.available) kept.set(url, { at: Date.now(), body });
          setState({ url, status: "done", body: body || { available: false, reason: failText } });
        })
        .catch(() => {
          if (!controller.signal.aborted) setState({ url, status: "done", body: { available: false, reason: failText } });
        });
    };
    load();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [url, failText]);
  if (!url) return { status: "done", body: null };
  return state.url === url ? state : { status: "loading", body: null };
}

const useFinancials = (ticker) => usePendingRead(financialsUrl(ticker), "The earnings and financials could not be read right now.");

// ---- focus ---------------------------------------------------------------------------------------------------------
// A keyboard or screen-reader user must land inside the card or the board when it opens, and back on the chart's
// E icon when it closes. `opener` is what had the focus when the card opened (the E icon that was pressed).
let opener = null;
const focusQuietly = (node) => { try { node?.focus?.({ preventScroll: true }); } catch { /* an element that cannot take focus */ } };
const backToOpener = () => { if (opener?.isConnected) focusQuietly(opener); };
// Moves focus to the close button when the card or the board opens, and back to the E icon when it goes away.
// The card also remembers the opener ("See all" swaps the card for the board, which then hands back to the same icon).
function useDialogFocus(closeButton, { remember = false } = {}) {
  useEffect(() => {
    if (remember) {
      const before = document.activeElement;
      opener = before && before !== document.body && !before.closest?.('[role="dialog"]') ? before : null;
    }
    focusQuietly(closeButton.current);
    return backToOpener;
  }, [closeButton, remember]);
}

// ---- the card ----------------------------------------------------------------------------------------------------
function Rows({ rows }) {
  return rows.map((row) => (
    <div key={row.label} className={row.direction ? `is-${row.direction}` : row.muted ? "is-muted" : undefined} data-row={row.label}>
      <dt>{row.label}</dt>
      <dd>
        {row.value}
        {row.note ? <small>
          {row.icon === "moon" ? <Moon size={12} aria-hidden="true" /> : row.icon === "sun" ? <Sun size={12} aria-hidden="true" /> : null}
          {row.note}
        </small> : null}
      </dd>
    </div>
  ));
}

// The AI's reading of the earnings release (past reports only).
function ReleaseSummary({ ticker, date }) {
  const summary = usePendingRead(earningsSummaryUrl(ticker, date), "The AI summary could not be read right now.");
  const [more, setMore] = useState(false);
  const body = summary.body;
  const bullets = Array.isArray(body?.bullets) ? body.bullets.filter(Boolean) : [];
  const headline = String(body?.headline || "") || bullets[0] || "";
  const link = /^https:\/\//.test(String(body?.filingUrl || "")) ? body.filingUrl : "";
  if (summary.status !== "loading" && !(body?.available && headline)) {
    // No box when there is nothing to say: one quiet line with the reason.
    return <p className="chart-earn-ai-off" data-testid="chart-earnings-ai" data-status="off">{body?.reason || "No AI summary for this earnings release."}</p>;
  }
  const loading = summary.status === "loading";
  return (
    <div className="chart-events-ai chart-earn-ai" data-testid="chart-earnings-ai" data-status={loading ? "loading" : "ready"}>
      <b className="chart-earn-ai-title"><Sparkles size={14} aria-hidden="true" /> Earnings release summary</b>
      {loading ? <p className="chart-events-ai-note">The AI is reading the earnings release…</p> : <>
        <p className="chart-earn-ai-headline">{headline}</p>
        {more ? <>
          {bullets.length ? <ul>{bullets.map((text) => <li key={text}>{text}</li>)}</ul> : null}
          {link ? <a className="chart-earn-ai-link" href={link} target="_blank" rel="noreferrer noopener">Read the full release{body.form ? ` (${body.form})` : ""}</a> : null}
          <small>AI summary of the company's own release. Not advice.</small>
        </> : null}
        {bullets.length || link ? <button type="button" className="chart-earn-ai-more" aria-expanded={more} onClick={() => setMore((open) => !open)}>
          {more ? "Show less" : "Keep reading"} <ChevronRight size={13} aria-hidden="true" />
        </button> : null}
      </>}
    </div>
  );
}

export function EarningsCard({ ticker, report, earnings, anchor, onClose, onSeeAll }) {
  const financials = useFinancials(ticker);
  const quarter = useMemo(() => matchQuarter(report, financials.body?.quarterly), [report, financials.body]);
  const card = earningsCard(report, quarter);
  const closeButton = useRef(null);
  useDialogFocus(closeButton, { remember: true });
  if (!card) return null;
  const next = card.upcoming ? "" : nextReportLine(earnings);
  return (
    <Popup label={`Earnings for ${ticker}`} testId="chart-events-earnings" anchor={anchor} onClose={onClose}>
      <i className="chart-events-grab" aria-hidden="true" />
      <header>
        <b><i className="chart-events-e" aria-hidden="true">E</i> {card.title}</b>
        <button type="button" ref={closeButton} className="chart-events-close" aria-label="Close earnings" onClick={onClose}>×</button>
      </header>
      <div className="chart-events-scroll chart-earn" data-upcoming={card.upcoming ? "yes" : "no"}>
        {card.upcoming ? null : <ReleaseSummary ticker={ticker} date={report.date} />}
        <dl className="chart-earn-rows" data-section="when"><Rows rows={card.rows} /></dl>
        {card.sections.map((section) => (
          <section key={section.key} data-section={section.key}>
            <h4>{section.title}</h4>
            <dl className="chart-earn-rows"><Rows rows={section.rows} /></dl>
          </section>
        ))}
        {card.sections.length ? null : <p className="chart-events-empty">{card.upcoming ? "No analyst estimates for this report yet." : "No figures on file for this report."}</p>}
        {next ? <p className="chart-events-next" data-testid="chart-earnings-next">{next}</p> : null}
        <button type="button" className="chart-earn-all" data-testid="chart-earnings-see-all" onClick={onSeeAll}>See all {ticker} earnings</button>
      </div>
    </Popup>
  );
}

// ---- the charts ----------------------------------------------------------------------------------------------------
const axisMoney = (value) => (value === 0 ? "0" : moneyText(value).replace(/\.0+(?=[A-Z]$)/, ""));

// Bars side by side per period, an optional line on its own scale, a legend, and the tapped period's figures in
// words under the picture (a phone has no hover; the latest period is shown until a bar is tapped). Every period
// is a button: Tab reaches it, its name reads out its figures, Enter or Space picks it.
function BarChart({ testId, label, rows, mode, bars, line = "" }) {
  const chart = useMemo(() => barChart(rows, { bars, line, mode, width: 340, height: line ? 204 : 184 }), [rows, bars, line, mode]);
  const [picked, setPicked] = useState(null);
  useEffect(() => { setPicked(null); }, [rows, mode]);
  if (!chart.groups.length) return <p className="chart-events-empty" data-testid={`${testId}-empty`}>No figures on file for this view.</p>;
  const shown = chart.groups[picked] ? picked : chart.groups.length - 1;
  const keys = line ? [...bars, line] : bars;
  return (
    <figure className="chart-fin-chart" data-testid={testId} data-mode={mode}>
      <svg viewBox={`0 0 ${chart.width} ${chart.height}`} role="group" aria-label={`${label}: ${keys.map(seriesName).join(", ")} by ${mode === "quarterly" ? "quarter" : "fiscal year"}`}>
        {chart.ticks.map((tick) => <g key={`t${tick.value}`}>
          <line className={tick.value === 0 ? "chart-fin-zero" : "chart-fin-grid"} x1={chart.plot.left} x2={chart.plot.right} y1={tick.y} y2={tick.y} />
          <text className="chart-fin-axis" x={chart.plot.right + 5} y={tick.y + 3}>{axisMoney(tick.value)}</text>
        </g>)}
        {chart.ticks.length > 1 ? null : chart.lineTicks.map((tick) => <line key={`g${tick.value}`} className="chart-fin-grid" x1={chart.plot.left} x2={chart.plot.right} y1={tick.y} y2={tick.y} />)}
        {chart.lineTicks.map((tick) => <text key={`l${tick.value}`} className="chart-fin-axis is-line" x={chart.plot.left - 5} y={tick.y + 3} textAnchor="end">{tick.value.toFixed(0)}%</text>)}
        {chart.groups.map((group, index) => <g key={group.key} className={`chart-fin-group${index === shown ? " is-picked" : ""}`} data-period={group.title}>
          <rect
            className="chart-fin-hit" x={group.x} y={chart.plot.top - 6} width={group.width} height={chart.height - chart.plot.top + 6}
            tabIndex={0} role="button" aria-pressed={index === shown} aria-label={periodValues(group.row, keys)} onClick={() => setPicked(index)}
            onKeyDown={(event) => { if (isPickKey(event)) { event.preventDefault(); setPicked(index); } }}
          >
            <title>{periodValues(group.row, keys)}</title>
          </rect>
          {group.bars.map((bar) => <rect key={bar.key} className={`chart-fin-bar is-${bar.key}`} data-series={bar.key} x={bar.x} y={bar.y} width={bar.width} height={Math.max(bar.height, 1)} rx="2" />)}
          <text className="chart-fin-axis is-period" x={group.cx} y={chart.height - 7} textAnchor="middle">{group.label}</text>
        </g>)}
        {chart.line.path ? <path className="chart-fin-line" d={chart.line.path} /> : null}
        {chart.line.points.map((point) => <circle key={point.x} className="chart-fin-dot" cx={point.x} cy={point.y} r="3" />)}
      </svg>
      <figcaption>
        <span className="chart-fin-legend">{keys.map((key) => <span key={key} className={`is-${key}`}><i aria-hidden="true" />{seriesName(key)}{key === "netMarginPct" ? " %" : ""}</span>)}</span>
        <span className="chart-fin-values" data-testid={`${testId}-values`}>{periodValues(chart.groups[shown].row, keys)}</span>
      </figcaption>
    </figure>
  );
}

const INCOME_BARS = ["revenue", "netIncome"];
const BALANCE_BARS = ["assets", "liabilities"];

// ---- the board ---------------------------------------------------------------------------------------------------
export function EarningsBoard({ ticker, onClose }) {
  const financials = useFinancials(ticker);
  const body = financials.body;
  const available = financials.status === "done" && body?.available === true;
  const lists = useMemo(() => ({
    annual: Array.isArray(body?.annual) ? body.annual : [],
    quarterly: Array.isArray(body?.quarterly) ? body.quarterly : [],
  }), [body]);
  const [chosenMode, setChosenMode] = useState("");
  // Annual first, as TradingView opens; a company with only quarters on file opens on those.
  const mode = chosenMode || (lists.annual.length || !lists.quarterly.length ? "annual" : "quarterly");
  const rows = lists[mode];
  const [chosen, setChosen] = useState({});
  const selected = rows[chosen[mode]] ? chosen[mode] : defaultPill(rows);
  const row = rows[selected] || null;
  const pillRow = useRef(null);
  const closeButton = useRef(null);
  useDialogFocus(closeButton);

  useEffect(() => {
    const onKey = (event) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Keep the picked pill in view: the row scrolls sideways and the latest periods are at its far end.
  useEffect(() => {
    const strip = pillRow.current;
    const pill = strip?.querySelector('[aria-pressed="true"]');
    if (strip && pill) strip.scrollLeft = Math.max(pill.offsetLeft - (strip.clientWidth - pill.offsetWidth) / 2, 0);
  }, [mode, selected, available, rows.length]);

  const expected = row?.estimate ? [dateLabel(row.reportDate), row.reportDate ? row.timing : ""].filter(Boolean).join(" · ") : "";
  const sources = Array.isArray(body?.sources) && body.sources.length ? body.sources.map((name) => (name === "SEC filings" ? "SEC" : name)).join(", ") : "SEC, Finnhub, FMP";

  return createPortal(
    <div className="chart-fin-backdrop" onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="chart-fin-board" role="dialog" aria-modal="true" aria-label={`${ticker} earnings and financials`} data-testid="chart-earnings-board" data-state={available ? "ready" : financials.status === "loading" ? "loading" : "empty"}>
        <i className="chart-events-grab" aria-hidden="true" />
        <header>
          <div>
            <b><i className="chart-events-e" aria-hidden="true">E</i> {ticker} earnings and financials</b>
            {available && (body.name || body.currency) ? <small>{[body.name, body.currency ? `Currency: ${body.currency}` : ""].filter(Boolean).join(" · ")}</small> : null}
          </div>
          <button type="button" ref={closeButton} className="chart-events-close" aria-label="Close earnings and financials" onClick={onClose}>×</button>
        </header>
        <div className="chart-fin-scroll" data-testid="chart-earnings-board-scroll">
          {financials.status === "loading" ? <p className="chart-events-empty" data-testid="chart-earnings-board-loading">Loading the earnings and financials…</p>
            : !available ? <p className="chart-events-empty" data-testid="chart-earnings-board-empty">{body?.reason || `No earnings or financials on file for ${ticker}.`}</p>
              : <>
                <div className="chart-fin-seg" role="group" aria-label="Annual or quarterly" data-testid="chart-earnings-period">
                  {[["annual", "Annual"], ["quarterly", "Quarterly"]].map(([key, name]) => (
                    <button key={key} type="button" aria-pressed={mode === key} data-mode={key} onClick={() => setChosenMode(key)}>{name}</button>
                  ))}
                </div>
                {rows.length ? <>
                  <div className="chart-fin-pills" ref={pillRow} role="group" aria-label={mode === "annual" ? "Fiscal year" : "Quarter"} data-testid="chart-earnings-pills">
                    {pills(rows, mode).map((pill, index) => (
                      <button
                        key={pill.key} type="button" className={pill.estimate ? "is-estimate" : undefined} aria-pressed={index === selected} title={pill.title}
                        aria-label={pill.title} data-estimate={pill.estimate ? "yes" : "no"} onClick={() => setChosen((prev) => ({ ...prev, [mode]: index }))}
                      >{pill.label}{pill.estimate ? <em>est.</em> : null}</button>
                    ))}
                  </div>
                  <p className="chart-fin-period" data-testid="chart-earnings-selected">
                    {row?.estimate
                      ? <>{row.label} · <b>Analyst estimate</b>{expected ? ` · Expected ${expected}` : ""}</>
                      : <>{row?.label}{row?.periodEnd ? ` · Period ended ${dateLabel(row.periodEnd)}` : ""}{row?.reportDate ? ` · Reported ${dateLabel(row.reportDate)}` : ""}</>}
                  </p>
                  <div className="chart-fin-cards">
                    {periodCards(row).map((card) => (
                      <section key={card.key} className="chart-fin-card" data-testid={`chart-earnings-${card.key}`}>
                        <h4>{card.title}</h4>
                        <dl><Rows rows={card.rows} /></dl>
                        {card.note ? <p>{card.note}</p> : null}
                      </section>
                    ))}
                  </div>
                </> : <p className="chart-events-empty">No {mode} figures on file for {ticker}.</p>}
                <div className="chart-fin-charts">
                  <section className="chart-fin-card is-chart">
                    <h4>Income statement</h4>
                    <BarChart testId="chart-earnings-income" label="Income statement" rows={rows} mode={mode} bars={INCOME_BARS} line="netMarginPct" />
                  </section>
                  <section className="chart-fin-card is-chart">
                    <h4>Balance sheet</h4>
                    <BarChart testId="chart-earnings-balance" label="Balance sheet" rows={rows} mode={mode} bars={BALANCE_BARS} />
                  </section>
                </div>
                <p className="chart-fin-foot">Results and filings: {sources}. Estimates are analyst averages. Not advice.</p>
              </>}
        </div>
      </section>
    </div>,
    document.fullscreenElement || document.body,
  );
}

export default EarningsBoard;
