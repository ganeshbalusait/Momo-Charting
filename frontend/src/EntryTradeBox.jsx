// The Entry box (2026-12-01): a contract, a Price (the live mid, editable) and Contracts; Trade sends a limit buy
// to the Ticker trader and the Webull practice account(s) the Bot page switch picks.
// Shared since 2026-12-04: the chart's Entry label opens it for the chart plan's contract, and a tap on any call
// or put in the option chain opens it for that contract (his ask: "from any strike like Webull option chain").
// 2026-12-07 ("Same as Webull"): every Trade is its own order, added next to what already waits or is held on the
// ticker and side; nothing is ever cancelled or replaced from here. The box lists those orders, and after a send
// offers "Place another". Until the next PC restart the running worker still allows one order per ticker and side:
// with one running there, Trade stays off and says so (its read has no `independent`). Review 2026-12-07: unless the
// read said `independent`, Trade reads again just before it sends (entryNeedsCheck / entryCheckStep).
import { useEffect, useRef, useState } from "react";
import {
  CLOSE_UNKNOWN_TEXT, CLOSE_WAIT_TEXT, ENTRY_URL, MAX_QTY, chainMid, chainPriceNote, closeStep, closedReplyStep,
  entryBlock, entryClientKey, entryContractLabel, entryDestination, entryDoneText, entryGoLabel, entryOrderSuffix,
  entryRunningLines, entryTargetText, entryTradeRequest, entryTradeWaiting, isAlreadyReply, secondOrderRestartText,
  entryCheckStep, entryNeedsCheck,
} from "./chartEntryTrade.js";
import { failureText } from "./tickerTrader.js";
import "./chartTimeMachine.css";

// One read of the entry route: its reply, or {ok: false} when it failed or took over 15 s. null when aborted.
async function readEntryInfo(ticker, side, contract, signal) {
  const timeout = AbortSignal.timeout(15000);
  const both = new AbortController();
  const stop = () => both.abort();
  signal.addEventListener("abort", stop, { once: true });
  timeout.addEventListener("abort", stop, { once: true });
  try {
    const query = new URLSearchParams({ ticker, side, contract });
    const res = await fetch(`${ENTRY_URL}?${query}`, { credentials: "include", signal: both.signal });
    let out = null;
    try { out = await res.json(); } catch { out = null; }
    if (signal.aborted) return null;
    return res.ok && out?.ok ? out : { ok: false };
  } catch {
    return signal.aborted ? null : { ok: false };
  } finally {
    signal.removeEventListener("abort", stop);
    timeout.removeEventListener("abort", stop);
  }
}

/**
 * ticker, result (buildProjectRoi's shape: side, strike, expiry, contract {symbol, bid, ask}, contracts),
 * plan (the chart plan, or {side} for a chain contract), openedAt (when it was tapped; 0 = closed), onClose.
 * className places it (the chart card or the chain); the rest of the box is the same everywhere.
 */
export default function EntryTradeBox({ ticker, result, plan, openedAt = 0, onClose, className = "", testId = "chart-entry-trade" }) {
  // ask / busy / done / error, the done or error text, and Webull's own error. `again`: the order went to the worker
  // that takes many orders per side, so the box stays open for "Place another".
  const [ask, setAsk] = useState({ state: "ask", text: "", webullError: "", again: false });
  // Price and Contracts as typed (strings), and whether he typed them (a late live read never overwrites).
  const [form, setForm] = useState({ price: "", qty: "1", priceTyped: false, qtyTyped: false });
  // The entry route's read: null while reading, {ok: false} when it failed, else its reply.
  const [info, setInfo] = useState(null);
  // A fresh read after an order went (the list then shows it too).
  const [readAgain, setReadAgain] = useState(0);
  // The running Trade: its AbortController, so one runs at a time and a close stops it.
  const flowRef = useRef(null);
  // The Entry request while it is on its way. Cancel then waits for its answer; closingRef is that Trade's signal.
  const inFlightRef = useRef(null);
  const closingRef = useRef(null);
  // The client key of a tap that got no answer ({key, body}): a retry of that same request reuses it.
  const unansweredRef = useRef(null);
  const resultRef = useRef(result);
  resultRef.current = result;
  const contractSymbol = String(result?.contract?.symbol || "");

  // Opened: start with the chain's mid and the plan's contracts at once, then ask the entry route for the live
  // mid, today's default contracts, whether the trade can be taken, what already runs and where it goes. What he
  // has typed by then is kept.
  useEffect(() => {
    if (!openedAt) return undefined;
    const plan = resultRef.current;
    const mid = chainMid(plan);
    const planQty = Math.min(MAX_QTY, Math.max(1, Math.round(Number(plan?.contracts) || 1)));
    setAsk({ state: "ask", text: "", webullError: "", again: false });
    setForm({ price: mid ? mid.toFixed(2) : "", qty: String(planQty), priceTyped: false, qtyTyped: false });
    setInfo(null);
    setReadAgain(0);
    unansweredRef.current = null;
    const contract = String(plan?.contract?.symbol || "");
    if (!ticker || !contract) return undefined;
    const controller = new AbortController();
    (async () => {
      const out = await readEntryInfo(ticker, String(plan.side || "CALL"), contract, controller.signal);
      if (!out) return;
      setInfo(out);
      if (!out.ok) return;
      const liveMid = out.live === true && Number(out.mid) > 0 ? Number(out.mid) : 0;
      const qty = Math.round(Number(out.defaultQty));
      setForm((current) => ({
        ...current,
        price: !current.priceTyped && liveMid ? liveMid.toFixed(2) : current.price,
        qty: !current.qtyTyped && qty >= 1 ? String(Math.min(MAX_QTY, qty)) : current.qty,
      }));
    })();
    return () => controller.abort();
  }, [openedAt, ticker]);

  // After an order went: read again so the list of running orders shows it. The form is left as he has it, and the
  // last good read stays until this one answers.
  useEffect(() => {
    if (!readAgain || !openedAt) return undefined;
    const plan = resultRef.current;
    const contract = String(plan?.contract?.symbol || "");
    if (!ticker || !contract) return undefined;
    const controller = new AbortController();
    (async () => {
      const out = await readEntryInfo(ticker, String(plan.side || "CALL"), contract, controller.signal);
      if (out?.ok) setInfo(out);
    })();
    return () => controller.abort();
  }, [readAgain, openedAt, ticker]);

  // Closed, tapped open again or gone: a running Trade stops before its next request.
  useEffect(() => () => {
    flowRef.current?.abort(); flowRef.current = null; closingRef.current = null; inFlightRef.current = null;
  }, [openedAt]);

  const tradable = Boolean(ticker && plan && plan.hidden !== true && contractSymbol);
  if (!openedAt || !tradable) return null;

  const label = entryContractLabel(ticker, result);
  const request = entryTradeRequest(ticker, plan, result, form);
  // The read's answers count only when the read worked; the clock always counts.
  const readOk = info?.ok === true;
  const side = String(plan?.side || "CALL");
  const independent = readOk && info.independent === true;
  const blocked = entryBlock(readOk ? info : null, Date.now(), ticker, side);
  // What already runs on this ticker and side (new worker): one line each, and this one is added.
  const running = readOk ? entryRunningLines(info, ticker, side) : null;
  // His dragged target goes with the Entry (2026-12-07): "Sells all at your target 195.00."
  const targetText = request?.targetStock ? entryTargetText(result, info) : "";
  const sending = ask.state === "busy";
  // Still reading what is running on this ticker and side (2-4 s): Trade waits, or it would go out blind.
  const reading = entryTradeWaiting(info);
  const placed = ask.state === "done" && ask.again;

  // The Entry was taken: the sent line (with its order number), and Webull's own error under it.
  const shownDone = (sent, out, again) => {
    const webull = out?.webull || {};
    setAsk({ state: "done", text: entryDoneText(label, sent.qty, sent.price, out?.webull) + entryOrderSuffix(out?.run?.id, ticker, side),
      webullError: typeof webull.error === "string" ? webull.error : "", again });
    if (again) setReadAgain((n) => n + 1);
  };

  // Cancel was pressed while this Trade's Entry was on its way: say what the server did with it, or close when it
  // did nothing. After a second Cancel (or a new tap) closingRef no longer names this Trade and nothing is said.
  const afterClose = (signal, status, out, sent) => {
    if (closingRef.current !== signal) return;
    closingRef.current = null;
    const step = closedReplyStep(status, out);
    if (step === "close") { onClose?.(); return; }
    if (step === "done") { shownDone(sent, out, false); return; }
    setAsk({ state: "error", text: CLOSE_UNKNOWN_TEXT, webullError: "", again: false });
  };

  // One tap, one order: POST the Entry once with this tap's client key (a retry of a tap that got no answer reuses
  // its key, so the worker takes it once).
  const startTrade = async () => {
    if (!request || blocked || sending || reading || flowRef.current) return;
    const flow = new AbortController();
    flowRef.current = flow;
    let again = independent;
    setAsk((current) => ({ ...current, state: "busy", text: "" }));
    let status = 0;
    let out = null;
    try {
      // Review 2026-12-07: the worker is not known to take many orders (its read failed, is slow, or is the old
      // worker): read again right now and send only if nothing runs on the side, so the old worker never cancels or
      // replaces a waiting order. Cancel during this read closes at once (nothing was sent).
      if (entryNeedsCheck(info)) {
        const fresh = await readEntryInfo(ticker, side, contractSymbol, flow.signal);
        if (flow.signal.aborted || !fresh) return;
        if (fresh.ok) setInfo(fresh);
        const step = entryCheckStep(fresh, Date.now(), ticker, side);
        if (!step.go) { setAsk({ state: "error", text: step.text, webullError: "", again: false }); return; }
        again = fresh.independent === true;
      }
      const keyed = entryClientKey(unansweredRef.current, request);
      unansweredRef.current = keyed;
      const sent = { ...request, clientKey: keyed.key };
      inFlightRef.current = { kind: "entry" };
      try {
        const res = await fetch(ENTRY_URL, { method: "POST", credentials: "include",
          headers: { "Content-Type": "application/json" }, body: JSON.stringify(sent), signal: AbortSignal.timeout(30000) });
        status = res.status;
        try { out = await res.json(); } catch { out = null; }
      } catch { status = 0; } finally { inFlightRef.current = null; }
      // Answered (taken or refused): the next tap is a new order with a new key.
      if (status) unansweredRef.current = null;
      if (flow.signal.aborted) { afterClose(flow.signal, status, out, sent); return; }
      if (status >= 200 && status < 300 && out?.ok) { shownDone(sent, out, again); return; }
      // The running (old) worker refused a second order on the side (a race with its read): said as the restart line.
      const text = !again && isAlreadyReply(status, out) ? secondOrderRestartText(ticker, side) : failureText(status, out);
      setAsk({ state: "error", text, webullError: "", again: false });
    } finally {
      if (flowRef.current === flow) flowRef.current = null;
    }
  };
  // Cancel / Escape. While the Entry is on its way the server may still act on it, so the first press waits for that
  // answer (said in the box); a second press closes at once.
  const close = () => {
    const flow = flowRef.current;
    if (flow && closeStep(Boolean(inFlightRef.current), closingRef.current === flow.signal) === "wait") {
      closingRef.current = flow.signal;
      flow.abort();
      setAsk({ state: "busy", text: CLOSE_WAIT_TEXT, webullError: "", again: false });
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
  const sentLines = <>
    <p data-testid="chart-entry-sent">{ask.text}</p>
    {ask.webullError ? <p className="is-error">{ask.webullError}</p> : null}
  </>;
  return <div className={`chart-entry-trade${className ? ` ${className}` : ""}`} role="dialog" aria-label={`Trade ${label}`}
    data-testid={testId} data-contract={contractSymbol} onPointerDown={(event) => event.stopPropagation()}
    onClick={(event) => event.stopPropagation()}
    onKeyDown={(event) => { event.stopPropagation(); if (event.key === "Escape") close(); }}>
    <b>{label}</b>
    {ask.state === "done" && !ask.again ? sentLines : <>
      {placed ? sentLines : null}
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
      {/* Review 2026-12-07: one order per line (chart-entry-running), not one run of inline text */}
      {running ? <div className="chart-entry-running" data-testid="chart-entry-running">
        <p>{running.header}</p>
        {running.lines.map((line, i) => <small key={i} data-testid="chart-entry-running-line">{line}</small>)}
      </div> : null}
      {sending && ask.text ? <p className="is-info" data-testid="chart-entry-waiting">{ask.text}</p> : null}
      {blocked ? <p className="is-error">{blocked}</p>
        : !request ? <p className="is-error">Type a price above $0 and 1 to {MAX_QTY} contracts.</p> : null}
      {ask.state === "error" ? <p className="is-error" data-testid="chart-entry-problem">{ask.text}</p> : null}
    </>}
    <span>
      {ask.state === "done" && !ask.again ? null
        : <button type="button" className="chart-entry-trade-go" disabled={sending || reading || Boolean(blocked) || !request}
          onClick={startTrade}>{entryGoLabel({ sending, reading, placed })}</button>}
      <button type="button" className="chart-entry-trade-close" onClick={close}>{ask.state === "done" ? "OK" : "Cancel"}</button>
    </span>
  </div>;
}
