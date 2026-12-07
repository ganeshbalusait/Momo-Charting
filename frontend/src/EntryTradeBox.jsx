// The Entry box (2026-12-01): a contract, a Price (the live mid, editable) and Contracts; Trade sends a limit buy
// to the Ticker trader and the Webull practice account(s) the Bot page switch picks.
// Shared since 2026-12-04: the chart's Entry label opens it for the chart plan's contract, and a tap on any call
// or put in the option chain opens it for that contract (his ask: "from any strike like Webull option chain").
import { useEffect, useRef, useState } from "react";
import {
  CLOSE_UNKNOWN_TEXT, CLOSE_WAIT_TEXT, ENTRY_URL, MAX_QTY, REPLACE_LIMIT_MS, REPLACE_POLL_MS, REPLACE_RETRY_MS,
  REPLACE_TIMEOUT_TEXT, cancellingText, cancellingWaitText, chainMid, chainPriceNote, closeStep, closedReplyStep,
  entryBlock, entryContractLabel, entryDestination, entryDoneText, entryPending, entryRunOf, entryTargetText, entryTradeRequest,
  addRestartText, entryTradeWaiting, isCancellingReply, isOldBusyReply, pendingLineText, readRunsDoc, replaceFilledText, replaceStep, runStopping, stopTakenAfterCloseText,
} from "./chartEntryTrade.js";
import { TICKER_TRADER_URL, failureText } from "./tickerTrader.js";

// Waits `ms`; false when the box was closed (Cancel, a new tap, unmount) in the meantime.
const pause = (ms, signal) => new Promise((resolve) => {
  if (signal.aborted) { resolve(false); return; }
  const done = () => { clearTimeout(timer); resolve(false); };
  const timer = setTimeout(() => { signal.removeEventListener("abort", done); resolve(true); }, ms);
  signal.addEventListener("abort", done, { once: true });
});

// The Ticker trader list (the same read the chart's stop drag makes); null when it failed or took over 10 s.
const readRuns = (signal) => readRunsDoc(TICKER_TRADER_URL, signal);
// The running worker's busy refusal when the fresh list shows a held trade (or no run): said as before.
const BUSY_REFUSED_TEXT = "Already in the Ticker trader, stop it first.";
import "./chartTimeMachine.css";

/**
 * ticker, result (buildProjectRoi's shape: side, strike, expiry, contract {symbol, bid, ask}, contracts),
 * plan (the chart plan, or {side} for a chain contract), openedAt (when it was tapped; 0 = closed), onClose.
 * className places it (the chart card or the chain); the rest of the box is the same everywhere.
 */
export default function EntryTradeBox({ ticker, result, plan, openedAt = 0, onClose, className = "", testId = "chart-entry-trade" }) {
  // ask / busy / done / error, the done or error text, and Webull's own error.
  const [ask, setAsk] = useState({ state: "ask", text: "", webullError: "" });
  // Price and Contracts as typed (strings), and whether he typed them (a late live read never overwrites).
  const [form, setForm] = useState({ price: "", qty: "1", priceTyped: false, qtyTyped: false });
  // The entry route's read: null while reading, {ok: false} when it failed, else its reply.
  const [info, setInfo] = useState(null);
  // The Ticker trader list, read only when the entry read says busy (the old worker's answer for a pending run).
  const [runsDoc, setRunsDoc] = useState(null);
  // The running Trade (cancel the pending buy, wait, send): its AbortController, so one runs at a time and a
  // close stops it before its next request.
  const flowRef = useRef(null);
  // The running Trade's request that can place or cancel an order, while it is on its way ({kind}). Cancel then
  // waits for its answer; closingRef is that Trade's signal while it waits.
  const inFlightRef = useRef(null);
  const closingRef = useRef(null);
  const resultRef = useRef(result);
  resultRef.current = result;
  const contractSymbol = String(result?.contract?.symbol || "");

  // Opened: start with the chain's mid and the plan's contracts at once, then ask the entry route for the live
  // mid, today's default contracts, whether the trade can be taken and where it goes. What he has typed by then
  // is kept.
  useEffect(() => {
    if (!openedAt) return undefined;
    const plan = resultRef.current;
    const mid = chainMid(plan);
    const planQty = Math.min(MAX_QTY, Math.max(1, Math.round(Number(plan?.contracts) || 1)));
    setAsk({ state: "ask", text: "", webullError: "" });
    setForm({ price: mid ? mid.toFixed(2) : "", qty: String(planQty), priceTyped: false, qtyTyped: false });
    setInfo(null);
    setRunsDoc(null);
    const contract = String(plan?.contract?.symbol || "");
    if (!ticker || !contract) return undefined;
    // closed: the box closed or was tapped open again; a slow read (15 s) counts as failed.
    let closed = false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    const query = new URLSearchParams({ ticker, side: String(plan.side || "CALL"), contract });
    (async () => {
      try {
        const res = await fetch(`${ENTRY_URL}?${query}`, { credentials: "include", signal: controller.signal });
        let out = null;
        try { out = await res.json(); } catch { out = null; }
        if (closed) return;
        if (!res.ok || !out?.ok) { setInfo({ ok: false }); return; }
        // Busy: the old worker says so for a run that only waits for its buy too. The list tells the two apart.
        const doc = out.busy ? await readRuns(controller.signal) : null;
        if (closed) return;
        setRunsDoc(doc);
        setInfo(out);
        const liveMid = out.live === true && Number(out.mid) > 0 ? Number(out.mid) : 0;
        const qty = Math.round(Number(out.defaultQty));
        setForm((current) => ({
          ...current,
          price: !current.priceTyped && liveMid ? liveMid.toFixed(2) : current.price,
          qty: !current.qtyTyped && qty >= 1 ? String(Math.min(MAX_QTY, qty)) : current.qty,
        }));
      } catch {
        if (!closed) setInfo({ ok: false });
      } finally {
        clearTimeout(timer);
      }
    })();
    return () => { closed = true; clearTimeout(timer); controller.abort(); };
  }, [openedAt, ticker]);

  // Closed, tapped open again or gone: a running Trade stops before its next request.
  useEffect(() => () => {
    flowRef.current?.abort(); flowRef.current = null; closingRef.current = null; inFlightRef.current = null;
  }, [openedAt]);

  const tradable = Boolean(ticker && plan && plan.hidden !== true && contractSymbol);
  if (!openedAt || !tradable) return null;

  const label = entryContractLabel(ticker, result);
  const request = entryTradeRequest(ticker, plan, result, form);
  // The read's busy / window answers count only when the read worked; the clock always counts.
  const readOk = info?.ok === true;
  // A pending buy on this ticker and side (nothing bought): Trade replaces it, said as a plain info line. With the
  // old worker the read says busy for it; the Ticker trader list shows it only waits, so Trade stays enabled.
  const side = String(plan?.side || "CALL");
  const pending = readOk ? entryPending(info, runsDoc, ticker, side) : null;
  // 2026-12-07 ("Don't cancel it. Keep adding"): the running worker's waiting entry is kept, never cancelled from here;
  // Trade is off with the restart line until the worker that adds contracts to it is loaded.
  const blocked = pending?.legacy ? addRestartText(pending.limit) : entryBlock(readOk ? info : null, Date.now());
  const pendingText = pending ? pendingLineText(pending) : "";
  // His dragged target goes with the Entry (2026-12-07): "Sells all at your target 195.00."
  const targetText = request?.targetStock ? entryTargetText(result, info) : "";
  const sending = ask.state === "busy";
  // Still reading what is running on this ticker and side (2-4 s): Trade waits, or it would go out blind.
  const reading = entryTradeWaiting(info);
  const held = ask.state === "held";

  // Cancel was pressed while this Trade's request was on its way: say what the server did with it, or close when it
  // did nothing. After a second Cancel (or a new tap) closingRef no longer names this Trade and nothing is said.
  const afterClose = (signal, kind, status, out, sent, limit) => {
    if (closingRef.current !== signal) return;
    closingRef.current = null;
    const step = closedReplyStep(kind, status, out);
    if (step === "close") { onClose?.(); return; }
    if (step === "done") {
      const webull = out?.webull || {};
      setAsk({ state: "done", text: entryDoneText(label, sent.qty, sent.price, out?.webull),
        webullError: typeof webull.error === "string" ? webull.error : "" });
      return;
    }
    setAsk({ state: "error", text: step === "stopped" ? stopTakenAfterCloseText(limit) : CLOSE_UNKNOWN_TEXT, webullError: "" });
  };

  // POST the Entry. The new worker answers 409 "Cancelling your pending ..." while Webull cancels the old buy: the
  // same Entry goes again every 2 s (one at a time) until it is taken, refused another way, or 45 s pass.
  // oldBusy: the running worker's "Already in the Ticker trader" is handed back ("old-busy") instead of shown, so
  // startTrade can check whether that run only waits for its buy (2026-12-07 ABNB).
  const sendEntry = async (sent, signal, say, oldBusy = false) => {
    for (let waited = 0; ; waited += REPLACE_RETRY_MS) {
      let status = 0;
      let out = null;
      inFlightRef.current = { kind: "entry" };
      try {
        const res = await fetch(ENTRY_URL, { method: "POST", credentials: "include",
          headers: { "Content-Type": "application/json" }, body: JSON.stringify(sent), signal: AbortSignal.timeout(30000) });
        status = res.status;
        try { out = await res.json(); } catch { out = null; }
      } catch { status = 0; } finally { inFlightRef.current = null; }
      if (signal.aborted) { afterClose(signal, "entry", status, out, sent, null); return; }
      if (status >= 200 && status < 300 && out?.ok) {
        const webull = out.webull || {};
        setAsk({ state: "done", text: entryDoneText(label, sent.qty, sent.price, out.webull),
          webullError: typeof webull.error === "string" ? webull.error : "" });
        return;
      }
      if (oldBusy && isOldBusyReply(status, out)) return "old-busy";
      if (!isCancellingReply(status, out)) {
        setAsk({ state: "error", text: failureText(status, out), webullError: "" });
        return;
      }
      if (waited + REPLACE_RETRY_MS > REPLACE_LIMIT_MS) {
        setAsk({ state: "error", text: REPLACE_TIMEOUT_TEXT, webullError: "" });
        return;
      }
      say(cancellingWaitText(out.error));
      if (!(await pause(REPLACE_RETRY_MS, signal))) return;
    }
  };

  // The old worker: stop the waiting run (the Ticker trader Stop button's own request), wait until it settles,
  // and say whether the Entry may go. true = send it; false = said why not (or closed).
  const cancelPendingRun = async (runId, limit, signal, say) => {
    say(cancellingText(limit));
    const doc = await readRuns(signal);
    if (signal.aborted) return false;
    if (!doc) { setAsk({ state: "error", text: failureText(0, null), webullError: "" }); return false; }
    let step = replaceStep(doc, runId, 0);
    if (step === "send") return true;
    // Filled already: a Stop on its way for the run (an earlier Trade, or the Ticker trader page) sells what filled;
    // only without one does he hold it.
    if (step === "filled") {
      setAsk({ state: "held", text: replaceFilledText(limit, runStopping(doc, runId)), webullError: "" });
      return false;
    }
    // Still waiting: Stop it, only when the fresh list shows it waits with nothing bought (a Stop on a held trade
    // would sell it) and no Stop is on the way already.
    const run = entryRunOf(doc, ticker, side);
    if (run && !run.stopping) {
      let status = 0;
      let out = null;
      inFlightRef.current = { kind: "stop" };
      try {
        const res = await fetch(`${TICKER_TRADER_URL}/stop`, { method: "POST", credentials: "include",
          headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: runId }), signal: AbortSignal.timeout(30000) });
        status = res.status;
        try { out = await res.json(); } catch { out = null; }
      } catch { status = 0; } finally { inFlightRef.current = null; }
      if (signal.aborted) { afterClose(signal, "stop", status, out, null, limit); return false; }
      if (!(status >= 200 && status < 300) || out?.ok === false) {
        setAsk({ state: "error", text: failureText(status, out), webullError: "" });
        return false;
      }
    }
    for (let waited = 0; step === "wait";) {
      if (!(await pause(REPLACE_POLL_MS, signal))) return false;
      waited += REPLACE_POLL_MS;
      step = replaceStep(await readRuns(signal), runId, waited);
      if (signal.aborted) return false;
    }
    if (step === "send") return true;
    setAsk({ state: step === "filled" ? "held" : "error",
      text: step === "filled" ? replaceFilledText(limit, true) : REPLACE_TIMEOUT_TEXT, webullError: "" });
    return false;
  };

  const startTrade = async () => {
    if (!request || blocked || sending || held || reading || flowRef.current) return;
    const flow = new AbortController();
    flowRef.current = flow;
    const sent = request;
    const legacy = pending?.legacy ? pending : null;
    const say = (text) => { if (!flow.signal.aborted) setAsk({ state: "busy", text, webullError: "" }); };
    setAsk((current) => ({ ...current, state: "busy", text: "" }));
    try {
      if (legacy) return;              // kept, never cancelled (2026-12-07); blocked above, this is a backstop
      if (await sendEntry(sent, flow.signal, say, true) !== "old-busy") return;
      // The running worker refused a run this box did not know was only waiting (the read failed or was slow): a
      // fresh list decides. A run still waiting for its buy is replaced; anything else (held, gone) keeps the refusal.
      const doc = await readRuns(flow.signal);
      if (flow.signal.aborted) return;
      const found = entryPending({ ok: true, busy: true }, doc, ticker, side);
      // A waiting run is kept (2026-12-07 "Don't cancel it"): said, nothing cancelled; a held run keeps the refusal.
      setAsk({ state: "error", text: found ? addRestartText(found.limit) : BUSY_REFUSED_TEXT, webullError: "" });
    } finally {
      if (flowRef.current === flow) flowRef.current = null;
    }
  };
  // Cancel / Escape. While an Entry or Stop request is on its way the server may still act on it, so the first press
  // stops everything after it and waits for that answer (said in the box); a second press closes at once.
  const close = () => {
    const flow = flowRef.current;
    if (flow && closeStep(Boolean(inFlightRef.current), closingRef.current === flow.signal) === "wait") {
      closingRef.current = flow.signal;
      flow.abort();
      setAsk({ state: "busy", text: CLOSE_WAIT_TEXT, webullError: "" });
      return;
    }
    closingRef.current = null;
    flowRef.current?.abort(); flowRef.current = null; onClose?.();
  };
  const type = (field) => (event) => {
    const value = event.target.value;
    setForm((current) => ({ ...current, [field]: value, [field === "price" ? "priceTyped" : "qtyTyped"]: true }));
  };
  // Not live (the read failed or its quote is not fresh): the quote's own time, or "(not live)" with no time.
  const priceNote = info && (!readOk || info.live !== true) ? chainPriceNote(readOk ? info.quoteAt : null) : "";
  return <div className={`chart-entry-trade${className ? ` ${className}` : ""}`} role="dialog" aria-label={`Trade ${label}`}
    data-testid={testId} data-contract={contractSymbol} onPointerDown={(event) => event.stopPropagation()}
    onClick={(event) => event.stopPropagation()}
    onKeyDown={(event) => { event.stopPropagation(); if (event.key === "Escape") close(); }}>
    <b>{label}</b>
    {ask.state === "done" ? <>
      <p>{ask.text}</p>
      {ask.webullError ? <p className="is-error">{ask.webullError}</p> : null}
    </> : <>
      <div className="chart-entry-trade-fields">
        <label>Price
          <input type="number" inputMode="decimal" step="0.01" min="0.01" data-testid="chart-entry-price"
            value={form.price} onChange={type("price")} disabled={sending} />
        </label>
        <label>Contracts
          <input type="number" inputMode="numeric" step="1" min="1" max={MAX_QTY} data-testid="chart-entry-qty"
            value={form.qty} onChange={type("qty")} disabled={sending} />
        </label>
      </div>
      {info ? null : <small>Reading the live price...</small>}
      {priceNote ? <small data-testid="chart-entry-asof">{priceNote}</small> : null}
      <small data-testid="chart-entry-dest">Goes to: {readOk && typeof info.destination === "string" && info.destination
        ? info.destination : entryDestination(readOk ? info.mode : null)}</small>
      {targetText ? <small data-testid="chart-entry-target">{targetText}</small> : null}
      {!blocked && !held && pendingText ? <p className="is-info" data-testid="chart-entry-pending">{pendingText}</p> : null}
      {sending && ask.text ? <p className="is-info" data-testid="chart-entry-replacing">{ask.text}</p> : null}
      {blocked ? <p className="is-error">{blocked}</p>
        : !request ? <p className="is-error">Type a price above $0 and 1 to {MAX_QTY} contracts.</p> : null}
      {ask.state === "error" || held ? <p className="is-error" data-testid="chart-entry-problem">{ask.text}</p> : null}
    </>}
    <span>
      {ask.state === "done" ? null
        : <button type="button" className="chart-entry-trade-go" disabled={sending || held || reading || Boolean(blocked) || !request}
          onClick={startTrade}>{sending ? (pending || ask.text ? "Replacing…" : "Sending...") : reading ? "Checking…" : "Trade"}</button>}
      <button type="button" className="chart-entry-trade-close" onClick={close}>{ask.state === "done" ? "OK" : "Cancel"}</button>
    </span>
  </div>;
}
