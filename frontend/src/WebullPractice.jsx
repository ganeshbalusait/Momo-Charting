// Bot page "Webull practice" section (2026-12-01): the switch for where chart trades go (Off / Cash /
// Margin / Both, default Margin), the red banner when something is unsold at 3:58 PM, both Webull practice
// accounts as Webull shows them, the app's trades there next to the simulation, and today's orders.
// Reads GET /api/momx-scanner/ticker-trader/webull every 3 s with an open trade, else 10 s, never while the
// tab is hidden. The only thing it sends is a switch tap (POST .../webull-mode), then it reads again.
// Words and numbers: webullPractice.js.
import { useCallback, useEffect, useRef, useState } from "react";
import {
  NO_KEYS_TEXT, WEBULL_DEFAULT_MODE, WEBULL_MODES, WEBULL_MODE_URL, WEBULL_STOP_URL, WEBULL_URL, accountTiles, asOfText, legRows,
  modeFailText, orderRows, TARGET_TEXT, tradeCards, webullDashboard, webullJournal, stopFailText, positionRows, readFailText, unsoldBanner, webullPollMs,
} from "./webullPractice.js";
import "./tickerTrader.css";   // 2026-12-02: the same boxes as the Ticker trader page
import "./webullPractice.css";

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

function AccountCard({ account, target }) {
  const tiles = accountTiles(account);
  const positions = positionRows(account);
  const asOf = asOfText(account.asOf);
  return (
    <div className={"tt-card wb-card" + (target ? " is-target" : "")} data-testid={"wb-account-" + account.key}>
      <div className="tt-card-head wb-card-head">
        <h4>{String(account.name || "").toUpperCase()}{account.idTail ? <span className="wb-tail"> ···{account.idTail}</span> : null}</h4>
        {target ? <span className="bh-pill wb-target" data-testid="wb-target">{TARGET_TEXT}</span> : null}
        {asOf ? <span className="tt-dim" data-testid="wb-asof">{asOf}</span> : null}
      </div>
      <div className="wb-tiles">
        {tiles.map((t) => (
          <div className={"tt-tile wb-tile" + (t.key === "value" ? " is-main" : "")} key={t.key} data-tile={t.key}>
            <span>{t.label.toUpperCase()}</span>
            <b className={t.tone}>{t.value}</b>
          </div>
        ))}
      </div>
      {account.error ? <p className="wb-note">{account.error}</p> : null}
      {positions.length ? (
        <div className="wb-list" aria-label={account.name + " positions"}>
          {positions.map((p) => (
            <div className="wb-line" key={p.key} data-testid="wb-position">
              <span className="wb-line-l">
                <b>{p.title}</b>
                <span className="bh-mute bh-num">{p.sub}</span>
                {p.placedInWebull ? <span className="bh-pill is-grey">Placed in Webull</span> : null}
              </span>
              {p.pl ? <b className={"bh-num " + p.tone}>{p.pl}</b> : null}
            </div>
          ))}
        </div>
      ) : <p className="tt-why">No positions.</p>}
    </div>
  );
}

/** Your Tickers (2026-12-02, his "See the ticker trade tab, same thing I want same page like that"): the Ticker
 *  trader's four tiles, then the journal: every finished Webull trade by day, newest first. */
function YourTickers({ view }) {
  const today = /^\d{4}-\d{2}-\d{2}/.test(String(view?.asOf || "")) ? String(view.asOf).slice(0, 10) : etToday();
  const d = webullDashboard(view, today);
  const days = webullJournal(view);
  const tile = (key, label, item) => (
    <div className="tt-tile" data-testid={`wb-dash-${key}`}>
      <span>{label}</span><b className={item.tone || ""}>{item.text}</b>{item.note ? <small className="tt-dim">{item.note}</small> : null}
    </div>
  );
  return (
    <div className="tt-card" data-testid="wb-tickers">
      <div className="tt-card-head"><h4>YOUR TICKERS</h4><span className="tt-dim">{d.trades.text === "0" ? "" : `${d.trades.text} trades`}</span></div>
      <div className="tt-dash">
        {tile("today", "TODAY", d.today)}
        {tile("win", "WIN RATE", d.winRate)}
        {tile("trades", "TRADES", d.trades)}
        {tile("best", "BEST TICKER", d.best)}
      </div>
      {!days.length ? <span className="tt-why" data-testid="wb-journal-empty">No finished Webull trades yet. They show here, by day, after a chart Entry trade ends.</span> : null}
      {days.map((day) => (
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
  );
}

/** "YYYY-MM-DD" on the ET clock. */
function etToday() {
  try { return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date()); } catch { return ""; }
}

export default function WebullPractice() {
  const { view, failed, reload, setView } = useWebull();
  const [saving, setSaving] = useState({ mode: "", error: "" });
  const [stopping, setStopping] = useState({ id: "", errorFor: "", error: "" });

  const mode = saving.mode || view?.mode || WEBULL_DEFAULT_MODE;
  const banner = unsoldBanner(view);
  const legs = legRows(view);
  const accounts = Array.isArray(view?.accounts) ? view.accounts : [];
  const orders = accounts.flatMap((a) => orderRows(a).map((o) => ({ ...o, key: `${a.key}-${o.key}`, account: a.name })));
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
            {tradeCards(accounts, mode).map(({ account: a, target }) => <AccountCard key={a.key} account={a} target={target} />)}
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
                  <span className="bh-row-t">{l.title}</span>
                  <span className="bh-row-s bh-num">{[l.paid ? `paid ${l.paid}` : "", l.held, l.sold].filter(Boolean).join(" · ")}</span>
                  {l.waiting ? <span className="bh-mute" data-testid="wb-leg-waiting">{l.waiting}</span> : null}
                  {l.stopping ? <span className="bh-mute" data-testid="wb-leg-stopping">{l.stopping}</span> : null}
                  {l.note ? <span className="bh-mute wb-leg-note" data-testid="wb-leg-note">{l.note}</span> : null}
                  {l.error ? <span className="wb-leg-error" data-testid="wb-leg-error">{l.error}</span> : null}
                  {stopping.error && stopping.errorFor === l.entryId ? <span className="wb-leg-error" data-testid="wb-stop-error" role="status">{stopping.error}</span> : null}
                  <span className={"bh-pill" + (l.status === "Open" || l.status === "Buying" || l.status === "Selling" ? "" : " is-grey")} data-testid="wb-leg-status">{l.status}</span>
                </span>
                <span className="bh-row-r">
                  {l.pl ? <b className={"bh-num " + l.tone}>{l.pl}</b> : null}
                  <span className="bh-row-s bh-num" data-testid="wb-leg-sim">{l.sim}</span>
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

      {view && !noKeys ? <YourTickers view={view} /> : null}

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
    </section>
  );
}
