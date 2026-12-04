// The Entry box (2026-12-01): a contract, a Price (the live mid, editable) and Contracts; Trade sends a limit buy
// to the Ticker trader and the Webull practice account(s) the Bot page switch picks.
// Shared since 2026-12-04: the chart's Entry label opens it for the chart plan's contract, and a tap on any call
// or put in the option chain opens it for that contract (his ask: "from any strike like Webull option chain").
import { useEffect, useRef, useState } from "react";
import {
  ENTRY_URL, MAX_QTY, chainMid, chainPriceNote, entryBlock, entryContractLabel, entryDestination, entryDoneText,
  entryTradeRequest,
} from "./chartEntryTrade.js";
import { failureText } from "./tickerTrader.js";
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

  const tradable = Boolean(ticker && plan && plan.hidden !== true && contractSymbol);
  if (!openedAt || !tradable) return null;

  const label = entryContractLabel(ticker, result);
  const request = entryTradeRequest(ticker, plan, result, form);
  // The read's busy / window answers count only when the read worked; the clock always counts.
  const readOk = info?.ok === true;
  const blocked = entryBlock(readOk ? info : null, Date.now());
  const sending = ask.state === "busy";
  const startTrade = async () => {
    if (!request || blocked || sending) return;
    const sent = request;
    setAsk((current) => ({ ...current, state: "busy", text: "" }));
    try {
      const res = await fetch(ENTRY_URL, { method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify(sent), signal: AbortSignal.timeout(30000) });
      let out = null;
      try { out = await res.json(); } catch { out = null; }
      if (!res.ok || !out?.ok) setAsk({ state: "error", text: failureText(res.status, out), webullError: "" });
      else {
        const webull = out.webull || {};
        setAsk({ state: "done", text: entryDoneText(label, sent.qty, sent.price, out.webull),
          webullError: typeof webull.error === "string" ? webull.error : "" });
      }
    } catch {
      setAsk({ state: "error", text: failureText(0, null), webullError: "" });
    }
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
    onKeyDown={(event) => { event.stopPropagation(); if (event.key === "Escape") onClose?.(); }}>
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
      {blocked ? <p className="is-error">{blocked}</p>
        : !request ? <p className="is-error">Type a price above $0 and 1 to {MAX_QTY} contracts.</p> : null}
      {ask.state === "error" ? <p className="is-error">{ask.text}</p> : null}
    </>}
    <span>
      {ask.state === "done" ? null
        : <button type="button" className="chart-entry-trade-go" disabled={sending || Boolean(blocked) || !request}
          onClick={startTrade}>{sending ? "Sending..." : "Trade"}</button>}
      <button type="button" className="chart-entry-trade-close" onClick={() => onClose?.()}>{ask.state === "done" ? "OK" : "Cancel"}</button>
    </span>
  </div>;
}
