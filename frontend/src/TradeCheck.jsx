// Size & check (2026-11-30, his "Build it"): a sheet over the page with three views.
//   Size   - how many contracts fit his own limits (the smallest of three), cost, loss at the stop.
//   Check  - the list to read before a buy: OK / READ / STOP, from his limits and saved data.
//   Limits - his own numbers.
// Opened from the chart's Project ROI card (contract filled in) and from My Trading (typed).
// Arithmetic and saved files only: nothing here places, changes or blocks an order.
import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import "./tradeCheck.css";
import {
  LIMIT_FIELDS, TRADE_CHECK_LIMITS_URL, TRADE_CHECK_PLAN_URL, TRADE_CHECK_RESET_URL, TRADE_CHECK_VIEW_KEY,
  checkSummary, cleanSymbol, clockText, dayText, defaultStop, limitsBody, limitsDraft, limitsOf, money, parseAmount,
  planBody, price, readView, replyError, runChecks, sizeTrade, tradeCheckUrl,
} from "./tradeCheck.js";

const REFRESH_MS = 60_000;

function readStoredView() {
  try { return readView(window.localStorage.getItem(TRADE_CHECK_VIEW_KEY)); } catch { return "size"; }
}

async function postJson(url, body) {
  const res = await fetch(url, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  let json = null;
  try { json = await res.json(); } catch { json = null; }
  return { ok: res.ok, status: res.status, json };
}

const BADGE = { ok: "OK", read: "READ", stop: "STOP" };

function CheckRow({ check }) {
  return (
    <li className={`tc-check is-${check.status}`} data-testid={`tc-check-${check.key}`} data-status={check.status}>
      <span className="tc-badge">{BADGE[check.status]}</span>
      <span className="tc-check-body"><b>{check.title}</b><span>{check.text}</span></span>
    </li>
  );
}

function LimitsView({ limits, onSaved }) {
  const [draft, setDraft] = useState(() => limitsDraft(limits));
  const [state, setState] = useState({ busy: false, error: "", note: "" });
  useEffect(() => { setDraft(limitsDraft(limits)); }, [limits]);
  const groups = useMemo(() => {
    const out = [];
    for (const field of LIMIT_FIELDS) {
      const last = out[out.length - 1];
      if (last && last.name === field[3]) last.fields.push(field); else out.push({ name: field[3], fields: [field] });
    }
    return out;
  }, []);
  const send = async (url, body) => {
    setState({ busy: true, error: "", note: "" });
    try {
      const reply = await postJson(url, body);
      if (!reply.ok || !reply.json?.ok) { setState({ busy: false, error: replyError(reply.status, reply.json), note: "" }); return; }
      setState({ busy: false, error: "", note: url === TRADE_CHECK_RESET_URL ? "Back to the defaults." : "Saved." });
      onSaved(reply.json.limits);
    } catch {
      setState({ busy: false, error: replyError(0, null), note: "" });
    }
  };
  return (
    <form className="tc-limits" data-testid="tc-limits" onSubmit={(event) => { event.preventDefault(); send(TRADE_CHECK_LIMITS_URL, limitsBody(draft)); }}>
      <p className="tc-mute">Your own numbers. The size and the check use them; nothing else changes.</p>
      {groups.map((group) => (
        <fieldset className="tc-card" key={group.name}>
          <legend>{group.name}</legend>
          <div className="tc-fields">
            {group.fields.map(([key, label, kind]) => (
              <label key={key}>
                <span>{label}</span>
                <input
                  id={`tc-limit-${key}`}
                  data-testid={`tc-limit-${key}`}
                  inputMode={kind === "time" ? "text" : kind === "count" ? "numeric" : "decimal"}
                  value={draft[key] ?? ""}
                  onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
                />
              </label>
            ))}
          </div>
        </fieldset>
      ))}
      {state.error ? <p className="tc-error" role="alert" data-testid="tc-limits-error">{state.error}</p> : null}
      {state.note ? <p className="tc-mute" role="status" data-testid="tc-limits-note">{state.note}</p> : null}
      <div className="tc-two">
        <button type="button" className="tc-btn" disabled={state.busy} onClick={() => send(TRADE_CHECK_RESET_URL, {})} data-testid="tc-limits-reset">Back to defaults</button>
        <button type="submit" className="tc-btn is-main" disabled={state.busy} data-testid="tc-limits-save">Save</button>
      </div>
    </form>
  );
}

// contract (from the chart): {symbol, label, side, expiry, bid, ask, entry, stop, stopStock}; spot = the stock's last price.
export default function TradeCheck({ open = false, onClose, contract = null, spot = null }) {
  const fromChart = Boolean(contract?.symbol);
  const [view, setViewState] = useState(readStoredView);
  const [symbolDraft, setSymbolDraft] = useState("");
  const [symbol, setSymbol] = useState("");
  const [entryDraft, setEntryDraft] = useState("");
  const [stopDraft, setStopDraft] = useState("");
  const [doc, setDoc] = useState(null);
  const [load, setLoad] = useState({ busy: false, error: "" });
  const [saved, setSaved] = useState({ busy: false, note: "", error: "" });
  const [now, setNow] = useState(() => new Date());

  const setView = (next) => {
    setViewState(next);
    try { window.localStorage.setItem(TRADE_CHECK_VIEW_KEY, next); } catch { /* private window */ }
  };

  // A new contract from the chart refills the prices.
  useEffect(() => {
    if (!open) return;
    const s = cleanSymbol(contract?.symbol);
    setSymbol(s);
    setSymbolDraft(s);
    setEntryDraft(contract?.entry > 0 ? Number(contract.entry).toFixed(2) : "");
    setStopDraft(contract?.stop > 0 ? Number(contract.stop).toFixed(2) : "");
    setSaved({ busy: false, note: "", error: "" });
  }, [open, contract?.symbol, contract?.label, contract?.entry, contract?.stop]);

  const fetchDoc = useCallback(() => {
    setLoad((l) => ({ ...l, busy: true }));
    return fetch(tradeCheckUrl(symbol), { credentials: "include", cache: "no-store" })
      .then(async (res) => {
        let json = null;
        try { json = await res.json(); } catch { json = null; }
        if (!res.ok || !json?.ok) { setLoad({ busy: false, error: replyError(res.status, json) }); return; }
        setDoc(json);
        setLoad({ busy: false, error: "" });
      })
      .catch(() => setLoad({ busy: false, error: replyError(0, null) }));
  }, [symbol]);

  useEffect(() => {
    if (!open) return undefined;
    fetchDoc();
    const timer = window.setInterval(() => { setNow(new Date()); fetchDoc(); }, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [open, fetchDoc]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event) => { if (event.key === "Escape") onClose?.(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const limits = useMemo(() => limitsOf(doc), [doc]);
  const closedPnl = Number(doc?.today?.closedPnl) || 0;
  // A stop left blank follows his "option down N%" limit.
  const stopValue = stopDraft === "" ? defaultStop(entryDraft, limits) : parseAmount(stopDraft);
  const size = useMemo(() => sizeTrade({ entry: entryDraft, stop: stopValue, limits, closedPnl }), [entryDraft, stopValue, limits, closedPnl]);
  const checks = useMemo(() => runChecks({
    doc, limits, size, symbol, now,
    side: contract?.side || "CALL", bid: contract?.bid, ask: contract?.ask,
    spot: fromChart ? spot : null, stopStock: fromChart ? contract?.stopStock : null, expiry: contract?.expiry || "",
  }), [doc, limits, size, symbol, now, contract, spot, fromChart]);
  const summary = checkSummary(checks);

  if (!open) return null;

  const label = contract?.label || symbol || "Your trade";
  const savePlan = async () => {
    setSaved({ busy: true, note: "", error: "" });
    try {
      const reply = await postJson(TRADE_CHECK_PLAN_URL, planBody({ symbol, contract: label, size, entry: entryDraft, stop: stopValue, checks }));
      if (!reply.ok || !reply.json?.ok) { setSaved({ busy: false, note: "", error: replyError(reply.status, reply.json) }); return; }
      setSaved({ busy: false, note: `Saved to your journal at ${clockText(reply.json.plan?.at || new Date().toISOString())}.`, error: "" });
      fetchDoc();
    } catch {
      setSaved({ busy: false, note: "", error: replyError(0, null) });
    }
  };
  const limitHit = Boolean(doc?.today?.limitReached);
  const closedToday = Array.isArray(doc?.today?.closed) ? doc.today.closed : [];

  const sheet = (
    <div className="tc-backdrop" onPointerDown={(event) => { if (event.target === event.currentTarget) onClose?.(); }}>
      <section className="tc" role="dialog" aria-modal="true" aria-label="Size and check" data-testid="trade-check">
        <header className="tc-top">
          <button type="button" className="tc-icon" aria-label="Close Size and check" onClick={onClose} data-testid="tc-close">
            <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
          </button>
          <h2>{view === "limits" ? "My limits" : "Size & check"}</h2>
          <span className="tc-mute">{clockText(new Date(now).toISOString())} ET</span>
        </header>

        <div className="tc-seg" role="group" aria-label="View">
          <button type="button" aria-pressed={view === "size"} onClick={() => setView("size")} data-testid="tc-view-size">Size</button>
          <button type="button" aria-pressed={view === "check"} onClick={() => setView("check")} data-testid="tc-view-check">{summary.tab}</button>
          <button type="button" aria-pressed={view === "limits"} onClick={() => setView("limits")} data-testid="tc-view-limits">Limits</button>
        </div>

        {load.error ? <p className="tc-error" role="alert" data-testid="tc-error">{load.error}</p> : null}
        {!doc && !load.error ? <p className="tc-mute" role="status">Reading your limits and today's trades…</p> : null}

        {limitHit && view !== "limits" ? (
          <div className="tc-stopcard" data-testid="tc-limit-reached">
            <span className="tc-badge is-stop">STOP FOR TODAY</span>
            <b>Your daily loss limit is reached</b>
            <span>Lost today: <b>{money(closedPnl)}</b> of your {money(limits.dailyLossLimit)} limit, over {Number(doc?.today?.trades) || 0} trade{Number(doc?.today?.trades) === 1 ? "" : "s"}.</span>
            <span>The check starts fresh tomorrow at 9:30 AM ET.{doc?.alert?.sentToday ? ` Phone alert sent at ${clockText(doc.alert.sentAt)}.` : ""}</span>
            {closedToday.length ? <ul className="tc-today">
              {closedToday.map((t, i) => <li key={`${t.exitAt}-${i}`}><span>{t.contract || t.symbol} · {clockText(t.exitAt)}</span><b className={Number(t.pnl) < 0 ? "is-down" : "is-up"}>{money(t.pnl, { sign: true })}</b></li>)}
            </ul> : null}
          </div>
        ) : null}

        {view === "size" ? (
          <div className="tc-body" data-testid="tc-size">
            <div className="tc-card">
              <div className="tc-row">
                <b className="tc-contract" data-testid="tc-contract">{label}</b>
                {contract?.expiry ? <span className="tc-mute">{dayText(contract.expiry)}</span> : null}
              </div>
              {!fromChart ? (
                <label className="tc-field">
                  <span>Ticker</span>
                  <input data-testid="tc-symbol" value={symbolDraft} autoCapitalize="characters"
                    onChange={(event) => setSymbolDraft(event.target.value)}
                    onBlur={() => setSymbol(cleanSymbol(symbolDraft))}
                    onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />
                </label>
              ) : null}
              <div className="tc-two">
                <label className="tc-field">
                  <span>Buy price (option)</span>
                  <input data-testid="tc-entry" inputMode="decimal" value={entryDraft} onChange={(event) => setEntryDraft(event.target.value)} />
                </label>
                <label className="tc-field">
                  <span>Stop price (option)</span>
                  <input data-testid="tc-stop" inputMode="decimal" placeholder={stopValue != null ? stopValue.toFixed(2) : ""} value={stopDraft} onChange={(event) => setStopDraft(event.target.value)} />
                </label>
              </div>
              <p className="tc-mute">
                {fromChart ? "Filled in from the chart plan. " : ""}A blank stop is your limit: the option down {limits.stopPct}%{stopValue != null && stopDraft === "" ? ` (${price(stopValue)})` : ""}.
                {contract?.bid != null && contract?.ask != null ? ` Bid ${price(contract.bid)}, ask ${price(contract.ask)}.` : ""}
              </p>
            </div>

            <div className="tc-card tc-answer" data-testid="tc-answer">
              <span className="tc-mute">You can buy</span>
              <div className="tc-big"><b data-testid="tc-contracts">{size.contracts}</b><span>contract{size.contracts === 1 ? "" : "s"}</span></div>
              {size.ok ? (
                <div className="tc-two">
                  <div className="tc-well"><span>It costs</span><b data-testid="tc-cost">{money(size.cost)}</b></div>
                  <div className="tc-well"><span>Loss if stopped</span><b className="is-down" data-testid="tc-loss">{money(-size.lossAtStop)}</b></div>
                </div>
              ) : <p className="tc-error" data-testid="tc-size-reason">{size.reason}</p>}
              <p className="tc-mute">The smallest of your three limits decides. Fills can be worse than the ask, so the real loss can be bigger.</p>
            </div>

            {size.rows ? (
              <ul className="tc-card tc-limits-list" data-testid="tc-limit-rows">
                {size.rows.map((row) => (
                  <li key={row.key} data-testid={`tc-limit-row-${row.key}`} data-decides={row.decides ? "yes" : "no"}>
                    <span><b>{row.label}</b><span className="tc-mute">{row.how}</span></span>
                    <span className="tc-count">{row.count}{row.decides ? <em>DECIDES</em> : null}</span>
                  </li>
                ))}
              </ul>
            ) : null}

            <div className="tc-two">
              <button type="button" className="tc-btn" onClick={() => setView("limits")}>My limits</button>
              <button type="button" className="tc-btn is-main" onClick={() => setView("check")} data-testid="tc-run-check">Run the check</button>
            </div>
            <p className="tc-mute tc-center">Arithmetic only. Nothing here places an order.</p>
          </div>
        ) : null}

        {view === "check" ? (
          <div className="tc-body" data-testid="tc-check">
            <div className="tc-card">
              <span className="tc-mute">{label}{size.ok ? ` · ${size.contracts} contract${size.contracts === 1 ? "" : "s"} · ${money(size.cost)}` : ""}</span>
              <b className="tc-headline" data-testid="tc-headline">{summary.headline}</b>
              <div className="tc-pills">
                <span className="tc-badge is-ok">{summary.ok} OK</span>
                <span className="tc-badge is-read">{summary.read} READ</span>
                <span className="tc-badge is-stop">{summary.stop} STOP</span>
              </div>
            </div>
            <ul className="tc-card tc-checks" data-testid="tc-checks">
              {checks.map((check) => <CheckRow key={check.key} check={check} />)}
            </ul>
            {saved.error ? <p className="tc-error" role="alert" data-testid="tc-plan-error">{saved.error}</p> : null}
            {saved.note ? <p className="tc-mute" role="status" data-testid="tc-plan-note">{saved.note}</p> : null}
            <button type="button" className="tc-btn is-main" disabled={saved.busy || !size.ok} onClick={savePlan} data-testid="tc-save-plan">Save this plan to my journal</button>
            {Array.isArray(doc?.plans) && doc.plans.length ? <p className="tc-mute">Plans saved today: {doc.plans.length}.</p> : null}
            <p className="tc-mute tc-center">A reminder, not a gate: you decide. Nothing here places an order.</p>
          </div>
        ) : null}

        {view === "limits" ? <LimitsView limits={limits} onSaved={(next) => setDoc((d) => ({ ...(d || {}), limits: next }))} /> : null}
      </section>
    </div>
  );
  return typeof document === "undefined" ? sheet : createPortal(sheet, document.body);
}
