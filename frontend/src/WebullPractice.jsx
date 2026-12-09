// Bot page "Webull practice" section (2026-12-01): the switch for where chart trades go (Off / Cash /
// Margin / Both, default Margin), the red banner when something is unsold at 3:58 PM, both Webull practice
// accounts as Webull shows them, the app's trades there next to the simulation, and today's orders.
// Reads GET /api/momx-scanner/ticker-trader/webull every 3 s with an open trade, else 10 s, never while the
// tab is hidden. The only thing it sends is a switch tap (POST .../webull-mode), then it reads again.
// Words and numbers: webullPractice.js.
import { useCallback, useEffect, useRef, useState } from "react";
import WebullAccountDetail from "./WebullAccountDetail.jsx";
import {
  NO_KEYS_TEXT, WEBULL_DEFAULT_MODE, WEBULL_MODES, WEBULL_MODE_URL, WEBULL_STOP_URL, WEBULL_URL, accountSummary, asOfText, legRows,
  legChartPlan, modeFailText, orderRows, TARGET_TEXT, tradeCards, shownAccounts, stopFailText, positionTable, readFailText, unsoldBanner, webullPollMs,
} from "./webullPractice.js";
import WebullPnl from "./WebullPnl.jsx";
import { setChartPlanFor } from "./ChartProjectRoiCard.jsx";
import { openAppLink } from "./appLinks.js";
import WebullTradeChart from "./WebullTradeChart.jsx";
import "./tickerTrader.css";   // 2026-12-02: the same boxes as the Ticker trader page
import "./webullPractice.css";

// An open trade, or a finished one with a buy or sell to show (2026-12-08 "Show that also where it hit ?").
const hasTradeChart = (row) => Boolean(row && (row.chart || (row.ticker && row.fills?.length)));

// 2026-12-08 (his "When I click the open position take me to the chart"): the chart's trade card is set to this
// trade, then Charts & OI opens on its ticker at 5m. Drag Stop or Target there and the Webull trade follows.

export function openLegChart(link) {
  if (!link) return;
  setChartPlanFor(link.ticker, (current) => legChartPlan(current, link));
  openAppLink({ view: "Charts & OI", ticker: link.ticker, timeframe: "5m", label: `${link.ticker} chart` });
}

async function readJson(res) {
  try { return await res.json(); } catch { return null; }
}

function useWebull() {
  const [state, setState] = useState({ view: null, failed: "" });
  const alive = useRef(true);
  const viewRef = useRef(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(WEBULL_URL, { credentials: "include", cache: "no-store", signal: AbortSignal.timeout(15000) });
      const body = await readJson(res);
      if (!alive.current) return;
      if (!res.ok || !body || typeof body !== "object" || !Array.isArray(body.accounts)) throw new Error("no view");
      viewRef.current = body;
      setState({ view: body, failed: "" });
    } catch {
      if (alive.current) setState((s) => ({ view: s.view, failed: readFailText(new Date()) }));
    }
  }, []);

  useEffect(() => {
    // Each run of this effect owns its own chain: under StrictMode the first run is cleaned up and its
    // token stays cancelled, so only the current run reschedules.
    let cancelled = false;
    let timer = 0;
    let gen = 0;            // a newer tick (the tab came back mid-read) takes over the chain
    alive.current = true;
    const tick = async () => {
      const mine = ++gen;
      if (!document.hidden) await load();
      if (!cancelled && mine === gen) timer = window.setTimeout(tick, webullPollMs(viewRef.current));
    };
    // Back on the tab: read at once instead of waiting for the next tick.
    const onVisible = () => {
      if (cancelled || document.hidden) return;
      window.clearTimeout(timer);
      tick();
    };
    document.addEventListener("visibilitychange", onVisible);
    tick();
    return () => {
      cancelled = true;
      alive.current = false;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load]);

  return { ...state, reload: load, setView: (fn) => setState((s) => {
    const view = s.view ? fn(s.view) : s.view;
    viewRef.current = view;
    return { ...s, view };
  }) };
}

// 2026-12-02 (his "I want like this position in our app", Webull's Assets page): Net Account Value and Day's P&L,
// Open P&L / Market Value, the buying powers, then My Positions as Webull's table.
function AccountCard({ account, target, today, journal }) {
  const s = accountSummary(account);
  // 2026-12-08 (his "I want detail like Webull in our Webull bot"): Webull's Detail page, as a pop-up
  const [detail, setDetail] = useState(false);
  const positions = positionTable(account, today);
  const asOf = asOfText(account.asOf);
  // 2026-12-03 (his "My position why you in same box put it below box"): the account box, then My Positions in its
  // own box under it.
  return (<>
    <div className={"tt-card wb-card" + (target ? " is-target" : "")} data-testid={"wb-account-" + account.key}>
      <div className="tt-card-head wb-card-head">
        <h4>{String(account.name || "").toUpperCase()}{account.idTail ? <span className="wb-tail"> ···{account.idTail}</span> : null}</h4>
        {target ? <span className="bh-pill wb-target" data-testid="wb-target">{TARGET_TEXT}</span> : null}
        {asOf ? <span className="tt-dim" data-testid="wb-asof">{asOf}</span> : null}
        <button type="button" className="wb-detail-btn" data-testid="wb-detail-open-btn" onClick={() => setDetail(true)}>Detail ›</button>
      </div>
      {detail ? <WebullAccountDetail account={account} journal={journal} today={today} onClose={() => setDetail(false)} /> : null}
      <div className="wb-assets">
        <span className="wb-k">Net Account Value</span>
        <b className="wb-nav" data-testid="wb-nav">{s.value}</b>
        <span className="wb-daypl" data-testid="wb-day-pl">Day's P&amp;L <b className={s.dayTone}>{s.dayPl}{s.dayPct ? ` ${s.dayPct}` : ""}</b></span>
      </div>
      <div className="wb-stats">
        <div className="wb-stat is-wide" data-testid="wb-open-pl"><span className="wb-k">Open P&amp;L</span>
          <b className={s.openTone}>{s.openPl}{s.openPct ? ` ${s.openPct}` : ""}</b></div>
        <div className="wb-stat is-end" data-testid="wb-market-value"><span className="wb-k">Market Value</span><b>{s.marketValue}</b></div>
        {s.bp.map((t) => (
          <div className="wb-stat" key={t.key} data-tile={t.key}><span className="wb-k">{t.label}</span><b>{t.value}</b></div>
        ))}
      </div>
      {account.error ? <p className="wb-note">{account.error}</p> : null}
    </div>
    <div className="tt-card wb-card wb-pos-card" data-testid={"wb-positions-" + account.key}>
      <h5 className="wb-pos-head" data-testid="wb-pos-head">My Positions ({positions.length})</h5>
      {positions.length ? (
        <div className="wb-pos-scroll">
          <div className="wb-pos" role="table" aria-label={account.name + " positions"}>
            <div className="wb-pos-row is-head" role="row">
              <span role="columnheader">Symbol</span><span role="columnheader">Mkt Value/Qty</span><span role="columnheader">Open P&amp;L</span>
              <span role="columnheader">Last/Avg Price</span><span role="columnheader">Day's P&amp;L</span>
            </div>
            {positions.map((p) => (
              <div className="wb-pos-row" role="row" key={p.key} data-testid="wb-position">
                <span role="cell" className="wb-pos-sym">
                  <b>{p.title}{p.expiresToday ? <span className="wb-pos-exp" title="Expires today" aria-label="Expires today"> ◷</span> : null}</b>
                  <small>{p.sub}</small>
                  {p.placedInWebull ? <span className="bh-pill is-grey">Placed in Webull</span> : null}
                </span>
                <span role="cell"><b>{p.value}</b><small>{p.qty}</small></span>
                <span role="cell" className={p.openTone}><b>{p.openPl}</b><small>{p.openPct}</small></span>
                <span role="cell"><b>{p.last}</b><small>{p.avg}</small></span>
                <span role="cell" className={p.dayTone}><b>{p.dayPl}</b><small>{p.dayPct}</small></span>
              </div>
            ))}
          </div>
        </div>
      ) : <p className="tt-why">No positions.</p>}
    </div>
  </>);
}

/** "YYYY-MM-DD" on the ET clock. */
function etToday() {
  try { return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date()); } catch { return ""; }
}

export default function WebullPractice() {
  const { view, failed, reload, setView } = useWebull();
  const [saving, setSaving] = useState({ mode: "", error: "" });
  const [stopping, setStopping] = useState({ id: "", errorFor: "", error: "" });
  // 2026-12-08 his "Simple chart see the chart in image like this": a tap opens the simple trade chart here first;
  // its "Full chart ›" goes on to Charts & OI. Kept by entry + account so a re-read keeps the same trade open.
  const [chartKey, setChartKey] = useState("");

  const mode = saving.mode || view?.mode || WEBULL_DEFAULT_MODE;
  const banner = unsoldBanner(view);
  const legs = legRows(view);
  const accounts = Array.isArray(view?.accounts) ? view.accounts : [];
  const shown = shownAccounts(accounts, mode, view);   // 2026-12-02: Cash / Margin shows only that account
  const orders = accounts.filter((a) => shown.has(a.key))
    .flatMap((a) => orderRows(a).map((o) => ({ ...o, key: `${a.key}-${o.key}`, account: a.name })));
  const noKeys = view && view.keysSet === false;
  const otherError = view && view.keysSet !== false && typeof view.error === "string" && view.error ? view.error : "";

  const pick = async (next) => {
    if (!view || saving.mode || next === mode) return;
    setSaving({ mode: next, error: "" });
    try {
      const res = await fetch(WEBULL_MODE_URL, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: next }), signal: AbortSignal.timeout(15000) });
      const out = await readJson(res);
      if (!res.ok || !out?.ok) { setSaving({ mode: "", error: modeFailText(res.status, out) }); return; }
      setView((v) => ({ ...v, mode: out.mode || next }));
      setSaving({ mode: "", error: "" });
      reload();
    } catch {
      setSaving({ mode: "", error: modeFailText(0, null) });
    }
  };

  const stop = async (entryId) => {
    if (!entryId || stopping.id) return;
    setStopping({ id: entryId, errorFor: "", error: "" });
    try {
      const res = await fetch(WEBULL_STOP_URL, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entryId }), signal: AbortSignal.timeout(15000) });
      const out = await readJson(res);
      if (!res.ok || !out?.ok) { setStopping({ id: "", errorFor: entryId, error: stopFailText(res.status, out) }); return; }
      setStopping({ id: "", errorFor: "", error: "" });
      reload();
    } catch {
      setStopping({ id: "", errorFor: entryId, error: stopFailText(0, null) });
    }
  };

  return (
    <section className="wb tt" data-testid="webull-practice" aria-label="Webull practice">
      <div className="wb-head">
        <h3>Webull practice</h3>
        {failed ? <span className="wb-fail" data-testid="wb-read-error" role="status">{failed}</span> : null}
      </div>

      {banner ? (
        <div className="bh-state is-cannot" data-testid="wb-unsold" role="alert">
          <b>Sell in Webull now</b>
          <span>{banner}</span>
        </div>
      ) : null}

      <div className="bh-seg" role="group" aria-label="Where chart trades go">
        {WEBULL_MODES.map(([key, label]) => (
          <button type="button" key={key} data-testid={"wb-mode-" + key} aria-pressed={mode === key} disabled={!view || !!saving.mode}
            onClick={() => pick(key)}>{label}</button>
        ))}
      </div>
      <p className="bh-mute">Where the chart's Entry trades go. A change counts for new trades only.</p>
      {saving.error ? <p className="wb-note" data-testid="wb-mode-error" role="status">{saving.error}</p> : null}

      {!view ? (
        failed ? null : <p className="bh-mute">Reading Webull…</p>
      ) : noKeys ? (
        <div className="bh-card" data-testid="wb-nokeys"><p className="bh-soft">{NO_KEYS_TEXT}</p></div>
      ) : (
        <>
          {otherError ? <p className="wb-note" data-testid="wb-error">{otherError}</p> : null}
          <div className="wb-cards">
            {tradeCards(accounts, mode, view).map(({ account: a, target }) => <AccountCard key={a.key} account={a} target={target} today={etToday()} journal={view?.journal?.accounts?.[a.key] || null} />)}
          </div>
        </>
      )}

      {legs.length ? (
        <div className="tt-card" data-testid="wb-today">
          <div className="tt-card-head"><h4>TODAY'S TRADES</h4><span className="tt-dim">{legs.length}</span></div>
          <div className="bh-rows">
            {legs.map((l) => (
              <div className="bh-row wb-row" key={l.key} data-testid="wb-leg">
                <span className="bh-row-l">
                  {hasTradeChart(l) ? (
                    <button type="button" className="bh-row-t wb-leg-open" data-testid="wb-leg-chart"
                      aria-label={"Open the chart of " + l.title} onClick={() => setChartKey(l.key)}>
                      {l.title} <span className="wb-leg-open-hint">Chart ›</span>
                    </button>
                  ) : <span className="bh-row-t">{l.title}</span>}
                  <span className="bh-row-s bh-num">{[l.paid ? `paid ${l.paid}` : "", l.held, l.sold].filter(Boolean).join(" · ")}</span>
                  {l.levels.length ? (
                    <span className="wb-levels" data-testid="wb-leg-levels">
                      {l.levels.map((v) => <span key={v.text} className={v.cls}>{v.text}</span>)}
                    </span>
                  ) : null}
                  {l.outcome ? (
                    <span className="wb-outcome-line" data-testid="wb-leg-outcome">
                      <span className={"wb-outcome is-" + l.outcomeKey}>{l.outcome}</span>
                      {l.outcomeDetail ? <span className="bh-mute">{l.outcomeDetail}</span> : null}
                    </span>
                  ) : null}
                  {l.waiting ? <span className="bh-mute" data-testid="wb-leg-waiting">{l.waiting}</span> : null}
                  {l.stopping ? <span className="bh-mute" data-testid="wb-leg-stopping">{l.stopping}</span> : null}
                  {l.note ? <span className="bh-mute wb-leg-note" data-testid="wb-leg-note">{l.note}</span> : null}
                  {l.error ? <span className="wb-leg-error" data-testid="wb-leg-error">{l.error}</span> : null}
                  {stopping.error && stopping.errorFor === l.entryId ? <span className="wb-leg-error" data-testid="wb-stop-error" role="status">{stopping.error}</span> : null}
                  <span className={"bh-pill" + (l.status === "Open" || l.status === "Buying" || l.status === "Selling" ? "" : " is-grey")} data-testid="wb-leg-status">{l.status}</span>
                </span>
                <span className="bh-row-r">
                  {l.pl ? <b className={"bh-num " + l.tone}>{l.pl}</b> : null}
                  {l.plPct ? <span className={"bh-row-s bh-num " + l.tone} data-testid="wb-leg-pct">{l.plPct}</span> : null}
                  <span className={"bh-row-s bh-num wb-leg-sim " + l.simTone} data-testid="wb-leg-sim">{l.sim.includes(": ")
                    ? <>{l.sim.slice(0, l.sim.indexOf(": ") + 1)} <span className="wb-nowrap">{l.sim.slice(l.sim.indexOf(": ") + 2)}</span></>
                    : l.sim}</span>
                  {l.canStop ? (
                    <button type="button" className="wb-stop" data-testid="wb-leg-stop" disabled={!!stopping.id}
                      aria-label={"Stop " + l.title} onClick={() => stop(l.entryId)}>{stopping.id === l.entryId ? "Stopping…" : l.stopLabel}</button>
                  ) : null}
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {view && !noKeys ? <WebullPnl view={view} mode={mode} today={etToday()} /> : null}

      {orders.length ? (
        <div className="tt-card" data-testid="wb-orders">
          <div className="tt-card-head"><h4>TODAY'S ORDERS</h4><span className="tt-dim">{orders.length}</span></div>
          <div className="bh-rows">
            {orders.map((o) => (
              <div className="bh-row wb-row" key={o.key} data-testid="wb-order">
                <span className="bh-row-l">
                  <span className="bh-row-t">{o.title}</span>
                  <span className="bh-row-s bh-num">{[o.account, o.sub].filter(Boolean).join(" · ")}</span>
                  {o.placedInWebull ? <span className="bh-pill is-grey" data-testid="wb-placed">Placed in Webull</span> : null}
                </span>
                <span className="bh-row-r"><b className={"wb-status " + o.tone}>{o.status}</b></span>
              </div>
            ))}
          </div>
        </div>
      ) : null}
      {chartKey && legs.some((l) => l.key === chartKey && hasTradeChart(l)) ? (
        <WebullTradeChart leg={legs.find((l) => l.key === chartKey)} onClose={() => setChartKey("")}
          onFullChart={(link) => { setChartKey(""); openLegChart(link); }} />
      ) : null}
    </section>
  );
}
