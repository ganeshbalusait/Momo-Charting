// Chart "Project ROI" card + its Entry / Target / Stop lines (2026-11-11).
//
// Lives in its own component so dragging the target slider or typing a fill
// re-renders this card only, never the chart component (thousands of lines;
// a re-render there recomputes studies). The lines go straight onto the live
// candle series through createPriceLine, outside the chart's big render
// effect, and are redrawn after every series rebuild (`seriesVersion`).

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  buildProjectRoi,
  formatDollars,
  formatPercent,
  formatStrike,
  PROJECT_ROI_STORAGE_KEY,
  projectRoiOtherPlan,
  projectRoiPlanLines,
  projectRoiSwapSide,
  readProjectRoiPlans,
  writeProjectRoiPlans,
} from "./chartProjectRoi.js";
import { ChartProjectRoiPrimitive } from "./chartProjectRoiPrimitive.js";
import ChartTimeMachine, { CHART_SHOW_OPTIONS, chartShowOf, useTimeMachine } from "./ChartTimeMachine.jsx";
import { chartPlanLines } from "./chartTimeMachine.js";
import { roiAutoNote, roiAutoSide, roiNextView, roiViewOf } from "./chartRoiAutoSide.js";
import { oddsButtonTap, roiButtonTap, roiToolbarState } from "./chartRoiToolbar.js";
import {
  ENTRY_URL, MAX_QTY, chainMid, chainPriceNote, entryBlock, entryContractLabel, entryDestination, entryDoneText,
  entryTradeRequest,
} from "./chartEntryTrade.js";
import { failureText } from "./tickerTrader.js";
import { freshRoiPlan, readRoiCarry, roiCarryFrom, roiCarryFromPlans, roiPlanOnArrival, writeRoiCarry } from "./chartRoiCarry.js";
import TradeCheck from "./TradeCheck.jsx";
import { useCanTrade } from "./featureAccess.js";

// One copy of the saved plans for the whole page. Every chart panel showing
// the same ticker (multi-chart, big screen, the maximized chart) reads and
// writes this copy, so two panels can never overwrite each other's fill. A
// change in another browser tab arrives through the `storage` event.
let sharedPlans = readProjectRoiPlans();
const planListeners = new Set();
function getPlans() {
  return sharedPlans;
}
// The last ROI choices, carried to every ticker (chartRoiCarry.js, 2026-11-15:
// "Whenever I change the tickers it's disappearing").
let carry = readRoiCarry() || roiCarryFromPlans(sharedPlans);
// `ticker`: the plan the trader just changed; its choices become the ones
// carried. Left out for changes the app makes on its own.
function savePlans(next, ticker = "") {
  sharedPlans = next;
  writeProjectRoiPlans(next);
  if (ticker && next[ticker]) {
    carry = roiCarryFrom(next[ticker]);
    writeRoiCarry(carry);
  }
  planListeners.forEach((listener) => listener());
}
function subscribePlans(listener) {
  planListeners.add(listener);
  const onStorage = (event) => {
    if (event.key !== PROJECT_ROI_STORAGE_KEY) return;
    sharedPlans = readProjectRoiPlans();
    listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    planListeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

function shortExpiry(expiry) {
  const [, month, day] = String(expiry || "").split("-");
  return month && day ? `${Number(month)}/${Number(day)}` : String(expiry || "");
}

export default function ChartProjectRoiCard({
  symbol = "",
  rows: rowsProp = null,
  spot = 0,
  // Today's 9:30 open (0 before it, or on a day with no session): the Auto side's yardstick.
  sessionOpen = 0,
  defaultExpiry = "",
  expectedMove = 0,
  walls = [],
  seriesRef,
  seriesVersion = 0,
  // App.jsx's price-range fit reads this, so target and stop stay on screen.
  autoscaleRef = null,
  onPlanPricesChange,
  open = false,
  onClose,
}) {
  const rows = useMemo(() => (Array.isArray(rowsProp) ? rowsProp : []), [rowsProp]);
  const ticker = String(symbol || "").trim().toUpperCase();
  const plans = useSyncExternalStore(subscribePlans, getPlans);
  const [entryDraft, setEntryDraft] = useState(null);
  const [targetDraft, setTargetDraft] = useState(null);
  const savedPlan = plans[ticker] || null;
  // What the chart shows (2026-11-15): ROI boxes, only the odds lines, or
  // both; the odds are asked for only when they are shown.
  const show = chartShowOf(savedPlan);
  // The phone's Odds button opens this card itself (2026-11-15: "I don't see
  // in phone" - the phone toolbar has no way to open the card once ROI is on).
  const [selfOpen, setSelfOpen] = useState(false);
  // Size & check (2026-11-30): how many contracts fit his own limits, and the check list.
  const [checkOpen, setCheckOpen] = useState(false);
  // The Entry box (null = closed; state ask / busy / done / error; openedAt = when Entry was tapped).
  const [entryAsk, setEntryAsk] = useState(null);
  const canTrade = useCanTrade();
  const canTradeRef = useRef(canTrade);
  canTradeRef.current = canTrade;
  useEffect(() => { if (!canTrade) setEntryAsk(null); }, [canTrade]);
  // Its Price and Contracts as typed (strings), and whether he typed them (a late live read never overwrites).
  const [entryForm, setEntryForm] = useState({ price: "", qty: "1", priceTyped: false, qtyTyped: false });
  // The entry route's read: null while reading, {ok: false} when it failed, else its reply.
  const [entryInfo, setEntryInfo] = useState(null);
  const shown = open || selfOpen;
  const closeCard = () => { setSelfOpen(false); onClose?.(); };

  // Opening the card on a ticker with no plan starts one at the live price,
  // so the lines appear at once - the same as the card in his screenshot.
  useEffect(() => {
    if (!open || !ticker || savedPlan || !(Number(spot) > 0) || !rows.length) return;
    if (getPlans()[ticker]) return;
    savePlans({ ...getPlans(), [ticker]: { ...freshRoiPlan(carry, spot), hidden: false } }, ticker);
  }, [open, ticker, savedPlan, spot, rows.length]);

  useEffect(() => {
    setEntryDraft(null);
    setTargetDraft(null);
    setSelfOpen(false);
    // Another ticker: the Entry box was for the old one's contract.
    setEntryAsk(null);
  }, [ticker]);

  const updatePlan = (changes) => {
    const current = getPlans();
    const base = current[ticker] || freshRoiPlan(carry, spot);
    savePlans({ ...current, [ticker]: { ...base, ...changes } }, ticker);
  };
  // Call <-> Put switches the side being edited; the other side's strike,
  // fill and target are kept (projectRoiSwapSide).
  const editSide = (side) => {
    const current = getPlans();
    if (!current[ticker]) return;
    // Picking a side by hand takes the plan off Auto.
    savePlans({ ...current, [ticker]: { ...projectRoiSwapSide(current[ticker], side), auto: false } }, ticker);
  };
  const deletePlan = () => {
    const next = { ...getPlans() };
    delete next[ticker];
    savePlans(next);
    closeCard();
  };

  const expiryExpectedMoves = useMemo(
    () => (defaultExpiry && Number(expectedMove) > 0 ? { [String(defaultExpiry).slice(0, 10)]: Number(expectedMove) } : null),
    [defaultExpiry, expectedMove],
  );
  const result = useMemo(() => (savedPlan || open ? buildProjectRoi({
    rows, spot, walls, defaultExpiry, expiryExpectedMoves, plan: savedPlan || {},
  }) : null), [savedPlan, open, rows, spot, walls, defaultExpiry, expiryExpectedMoves]);
  const resultRef = useRef(result);
  resultRef.current = result;

  // Entry tapped (2026-12-01, "popup with mid price, no of cons"): start with the chain's mid and the plan's
  // contracts at once, then ask the entry route for the live mid, today's default contracts, whether the
  // trade can be taken and where it goes. What he has typed by then is kept.
  const entryOpenedAt = entryAsk?.openedAt || 0;
  useEffect(() => {
    if (!entryOpenedAt) return undefined;
    const plan = resultRef.current;
    const mid = chainMid(plan);
    const planQty = Math.min(MAX_QTY, Math.max(1, Math.round(Number(plan?.contracts) || 1)));
    setEntryForm({ price: mid ? mid.toFixed(2) : "", qty: String(planQty), priceTyped: false, qtyTyped: false });
    setEntryInfo(null);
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
        if (!res.ok || !out?.ok) { setEntryInfo({ ok: false }); return; }
        setEntryInfo(out);
        const liveMid = out.live === true && Number(out.mid) > 0 ? Number(out.mid) : 0;
        const qty = Math.round(Number(out.defaultQty));
        setEntryForm((form) => ({
          ...form,
          price: !form.priceTyped && liveMid ? liveMid.toFixed(2) : form.price,
          qty: !form.qtyTyped && qty >= 1 ? String(Math.min(MAX_QTY, qty)) : form.qty,
        }));
      } catch {
        if (!closed) setEntryInfo({ ok: false });
      } finally {
        clearTimeout(timer);
      }
    })();
    return () => { closed = true; clearTimeout(timer); controller.abort(); };
  }, [entryOpenedAt, ticker]);

  // With "Both" on, the opposite side is built from the plan's `other` choices.
  // One side by default; Both only when picked on the toolbar (his call,
  // 2026-11-11: "I don't default both ... next to ROI just add call, put,
  // both").
  const showBoth = savedPlan?.both === true;
  const otherResult = useMemo(() => (showBoth ? buildProjectRoi({
    rows, spot, walls, defaultExpiry, expiryExpectedMoves, plan: projectRoiOtherPlan(savedPlan),
  }) : null), [savedPlan, showBoth, rows, spot, walls, defaultExpiry, expiryExpectedMoves]);
  // ROI on/off (his ask, 2026-11-11: "give switch ROI on/off"): off hides
  // every line, box and zone and lets the price range forget the plan, but
  // keeps the plan itself, so On brings it back unchanged.
  const roiOn = savedPlan?.hidden !== true;
  const machine = useTimeMachine(ticker, result, Boolean(savedPlan) && roiOn && show !== "roi");
  const oddsPayload = machine.payload;
  const lines = useMemo(() => (savedPlan && result && roiOn
    ? chartPlanLines(show, projectRoiPlanLines(result, otherResult), result, oddsPayload)
    : []), [savedPlan, result, otherResult, roiOn, show, oddsPayload]);
  // Which lines exist decides create/remove; their price and label are
  // updated in place, so a live tick never removes and redraws them.
  const lineSet = lines.map((line) => line.key).join("|");
  const planTimeSec = savedPlan?.createdAt ? Math.floor(Number(savedPlan.createdAt) / 1000) : 0;
  const planTimeRef = useRef(planTimeSec);
  planTimeRef.current = planTimeSec;
  const drawnRef = useRef(new Map());
  const linesRef = useRef(lines);
  linesRef.current = lines;
  useEffect(() => {
    const series = seriesRef?.current?.candleSeries;
    if (!series || !lineSet) return undefined;
    const drawn = new Map();
    linesRef.current.forEach((line) => {
      drawn.set(line.key, series.createPriceLine({
        price: line.price,
        color: line.color,
        // The line and its label box are drawn by ChartProjectRoiPrimitive
        // (zones + boxes at the plan's start); this keeps only the colored
        // price tag on the right axis.
        lineVisible: false,
        axisLabelVisible: true,
        axisLabelColor: line.color,
        axisLabelTextColor: "#05070c",
        title: "",
      }));
    });
    drawnRef.current = drawn;
    return () => {
      drawn.forEach((priceLine) => {
        try { series.removePriceLine(priceLine); } catch { /* Series already torn down by a rebuild. */ }
      });
      drawnRef.current = new Map();
    };
  }, [seriesRef, seriesVersion, lineSet]);
  const linesKey = lines.map((line) => `${line.key}:${line.price}:${line.title}`).join("|");
  useEffect(() => {
    linesRef.current.forEach((line) => {
      try { drawnRef.current.get(line.key)?.applyOptions({ price: line.price }); } catch { /* Rebuild in progress. */ }
    });
    if (autoscaleRef) autoscaleRef.current = linesRef.current.map((line) => line.price);
    const pricesKey = linesRef.current.map((line) => line.price).join("|");
    if (pricesKey !== fittedPricesRef.current) {
      fittedPricesRef.current = pricesKey;
      onPlanPricesChangeRef.current?.();
    }
    primitiveRef.current?.setModel(linesRef.current.length ? { lines: linesRef.current, planTimeSec: planTimeSec } : null);
  }, [linesKey, planTimeSec, autoscaleRef]);

  // Zones, lines and label boxes like the reference card, on the candle pane.
  const primitiveRef = useRef(null);
  const markerRef = useRef(null);
  const fittedPricesRef = useRef("");
  const onPlanPricesChangeRef = useRef(onPlanPricesChange);
  onPlanPricesChangeRef.current = onPlanPricesChange;
  useEffect(() => {
    const series = seriesRef?.current?.candleSeries;
    if (!series || !lineSet) return undefined;
    const primitive = new ChartProjectRoiPrimitive({
      onDrawn: (keys) => { if (markerRef.current) markerRef.current.dataset.drawn = keys; },
      // Tapping the Entry label asks to trade this plan in the Ticker trader (2026-11-30).
      // 2026-12-01: it opens the Entry box (contract, Price, Contracts, where it goes); Trade sends it.
      // 2026-12-02: only for an account with Webull and Trade (the owner, or one he switches on in Settings).
      onLabelClick: (key) => { if (key === "entry" && canTradeRef.current) setEntryAsk({ state: "ask", text: "", openedAt: Date.now() }); },
      onEntryBox: (box) => { if (markerRef.current) markerRef.current.dataset.entryBox = box; },
    });
    primitive.setModel({ lines: linesRef.current, planTimeSec: planTimeRef.current });
    series.attachPrimitive(primitive);
    primitiveRef.current = primitive;
    return () => {
      try { series.detachPrimitive(primitive); } catch { /* Chart teardown already detached it. */ }
      if (primitiveRef.current === primitive) primitiveRef.current = null;
    };
  }, [seriesRef, seriesVersion, lineSet]);
  useEffect(() => () => { if (autoscaleRef) autoscaleRef.current = []; }, [autoscaleRef]);
  useEffect(() => {
    if (lineSet || !autoscaleRef) return;
    autoscaleRef.current = [];
    if (fittedPricesRef.current) {
      fittedPricesRef.current = "";
      onPlanPricesChangeRef.current?.();
    }
  }, [lineSet, autoscaleRef]);

  // Read by tests: the chart draws the lines on a canvas, so this hidden tag
  // lists what was drawn (key:price:label) for the panel.
  // data-drawn: label boxes the overlay drew inside the pane (target|entry|stop).
  const tagLines = lines.length ? <i hidden ref={markerRef} data-testid="chart-project-roi-lines" data-lines={linesKey} /> : null;
  // Entry tapped on the chart (2026-12-01): the box with the chart's contract, Price (live mid) and Contracts;
  // Trade sends a limit buy to the Ticker trader and the Webull practice account(s) the Bot page switch picks.
  const entryTradable = Boolean(ticker && savedPlan && savedPlan.hidden !== true && result?.contract?.symbol);
  const entryLabel = entryContractLabel(ticker, result);
  const entryRequest = entryTradeRequest(ticker, savedPlan, result, entryForm);
  // The read's busy / window answers count only when the read worked; the clock always counts.
  const readOk = entryInfo?.ok === true;
  const entryBlocked = entryAsk ? entryBlock(readOk ? entryInfo : null, Date.now()) : "";
  const sendingEntry = entryAsk?.state === "busy";
  const startEntryTrade = async () => {
    if (!entryRequest || entryBlocked || sendingEntry) return;
    const sent = entryRequest;
    const label = entryLabel;
    setEntryAsk((ask) => ({ ...ask, state: "busy", text: "" }));
    try {
      const res = await fetch(ENTRY_URL, { method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify(sent), signal: AbortSignal.timeout(30000) });
      let out = null;
      try { out = await res.json(); } catch { out = null; }
      if (!res.ok || !out?.ok) setEntryAsk((ask) => ask && { ...ask, state: "error", text: failureText(res.status, out) });
      else {
        const webull = out.webull || {};
        setEntryAsk((ask) => ask && { ...ask, state: "done",
          text: entryDoneText(label, sent.qty, sent.price, out.webull),
          webullError: typeof webull.error === "string" ? webull.error : "" });
      }
    } catch {
      setEntryAsk((ask) => ask && { ...ask, state: "error", text: failureText(0, null) });
    }
  };
  const typeEntry = (field) => (event) => {
    const value = event.target.value;
    setEntryForm((form) => ({ ...form, [field]: value, [field === "price" ? "priceTyped" : "qtyTyped"]: true }));
  };
  // Not live (the read failed or its quote is not fresh): the quote's own time, or "(not live)" with no time.
  const priceNote = entryInfo && (!readOk || entryInfo.live !== true) ? chainPriceNote(readOk ? entryInfo.quoteAt : null) : "";
  const entryBox = entryAsk && entryTradable ? <div className="chart-entry-trade" role="dialog" aria-label={`Trade ${entryLabel}`}
    data-testid="chart-entry-trade" onPointerDown={(event) => event.stopPropagation()}
    onKeyDown={(event) => { event.stopPropagation(); if (event.key === "Escape") setEntryAsk(null); }}>
    <b>{entryLabel}</b>
    {entryAsk.state === "done" ? <>
      <p>{entryAsk.text}</p>
      {entryAsk.webullError ? <p className="is-error">{entryAsk.webullError}</p> : null}
    </> : <>
      <div className="chart-entry-trade-fields">
        <label>Price
          <input type="number" inputMode="decimal" step="0.01" min="0.01" data-testid="chart-entry-price"
            value={entryForm.price} onChange={typeEntry("price")} disabled={sendingEntry} />
        </label>
        <label>Contracts
          <input type="number" inputMode="numeric" step="1" min="1" max={MAX_QTY} data-testid="chart-entry-qty"
            value={entryForm.qty} onChange={typeEntry("qty")} disabled={sendingEntry} />
        </label>
      </div>
      {entryInfo ? null : <small>Reading the live price...</small>}
      {priceNote ? <small data-testid="chart-entry-asof">{priceNote}</small> : null}
      <small data-testid="chart-entry-dest">Goes to: {readOk && typeof entryInfo.destination === "string" && entryInfo.destination
        ? entryInfo.destination : entryDestination(readOk ? entryInfo.mode : null)}</small>
      {entryBlocked ? <p className="is-error">{entryBlocked}</p>
        : !entryRequest ? <p className="is-error">Type a price above $0 and 1 to {MAX_QTY} contracts.</p> : null}
      {entryAsk.state === "error" ? <p className="is-error">{entryAsk.text}</p> : null}
    </>}
    <span>
      {entryAsk.state === "done" ? null
        : <button type="button" className="chart-entry-trade-go" disabled={sendingEntry || Boolean(entryBlocked) || !entryRequest}
          onClick={startEntryTrade}>{sendingEntry ? "Sending..." : "Trade"}</button>}
      <button type="button" className="chart-entry-trade-close" onClick={() => setEntryAsk(null)}>{entryAsk.state === "done" ? "OK" : "Cancel"}</button>
    </span>
  </div> : null;
  const marker = tagLines || entryBox ? <>{tagLines}{entryBox}</> : null;
  // The Odds button is in the toolbar next to ROI, on a phone too (2026-11-16;
  // it was a floating button at the bottom of the chart).
  if (!shown || !result) return marker;

  const contractName = result.contract ? `${ticker} ${formatStrike(result.strike)}${result.sideLetter} ${shortExpiry(result.expiry)}` : ticker;
  const gain = result.roiPercent != null && result.roiPercent >= 0;
  const step = result.expectedMove > 0 ? Math.max(0.01, Math.round(result.expectedMove / 50 * 100) / 100) : 0.01;

  // Targets, stop and broker prices for one side. With "Both" on, the card
  // shows the edited side first, then the other side's (2026-11-11).
  const sidePlan = (side, heading = "") => <div className="chart-project-roi-sideplan" key={side.side} data-side={side.side}>
    {heading ? <b className="chart-project-roi-side-heading">{heading}</b> : null}
          {/* One line per target, nearest first (his ask: "at least 3 target"). */}
          {side.roiPercent == null ? <p className="chart-project-roi-line is-loss">No price for this contract yet</p>
            : side.targets.map((level) => <p
              key={level.key}
              className={`chart-project-roi-line ${level.roiPercent != null && level.roiPercent >= 0 ? "is-gain" : "is-loss"}`}
              title={level.reason}
            >
              {level.label} {level.roiPercent == null ? "—" : formatPercent(level.roiPercent)} ({level.profit == null ? "—" : formatDollars(level.profit)}) if {ticker} tags {level.stock.toFixed(2)}
            </p>)}
          {side.stopStock ? <p className="chart-project-roi-line is-stop">
            −50% ({formatDollars(side.stopLoss)}) if {ticker} tags {side.stopStock.toFixed(2)}
          </p> : null}
          {/* The contract prices to type into the broker (his ask, 2026-11-11):
              buy at the entry, limit-sell at the projected target price, stop
              at half the entry. */}
          {side.contract ? <div className="chart-project-roi-orders" aria-label="Broker order prices">
            <b>Broker orders · {ticker} {formatStrike(side.strike)}{side.sideLetter} {shortExpiry(side.expiry)}</b>
            <span>Buy <em>${side.entry.toFixed(2)}</em></span>
            <span className="is-stop">Stop <em>${side.stopPremium.toFixed(2)}</em></span>
            {side.targets.map((level) => <span key={level.key} className="is-gain" title={`${level.reason} · ${ticker} ${level.stock.toFixed(2)}`}>
              Sell {level.label} <em>{level.value > 0 ? `$${level.value.toFixed(2)}` : "—"}</em>
            </span>)}
          </div> : null}
  </div>;

  return (
    <>{marker}<aside className="chart-project-roi" aria-label={`Project ROI for ${ticker}`} data-testid="chart-project-roi" onPointerDown={(event) => event.stopPropagation()} onKeyDown={(event) => { if (event.key === "Escape") closeCard(); }}>
      <header>
        <b>Project ROI</b>
        <button type="button" className="chart-project-roi-close" aria-label="Close Project ROI (lines stay on the chart)" title="Close (lines stay on the chart)" onClick={closeCard}>×</button>
      </header>
      {!result.ready ? <p className="chart-project-roi-empty">Waiting for {ticker}'s option chain…</p> : <>
        <div className="chart-project-roi-title">
          <b>{contractName}</b> entry ${result.entry.toFixed(2)}
          <small>{result.strikeReason}</small>
        </div>
        {savedPlan?.auto === true ? <p
          className="chart-project-roi-auto"
          role="status"
          data-testid="chart-project-roi-auto"
          data-side={result.side}
          data-open={Number(sessionOpen) > 0 ? Number(sessionOpen).toFixed(2) : ""}
          title="Auto picks Call above today's open and Put below it. In the Mag7 back-test that side reached its target a little more often (a small lean, not a sure thing)."
        >{roiAutoNote({ ticker, spot, open: sessionOpen, side: result.side })}</p> : null}
        {result.quoteMismatch ? <p className="chart-project-roi-warn" role="status">
          ⚠ Option prices were quoted with {ticker} near ${result.quoteSpot.toFixed(2)}; it is ${result.spot.toFixed(2)} now (overnight move or a bad print). They reprice at the open - treat these numbers as rough.
        </p> : null}
        <div className={`chart-project-roi-hero ${gain ? "is-gain" : "is-loss"}`}>
          <strong>{result.roiPercent == null ? "—" : formatPercent(result.roiPercent)}</strong>
          <span>{result.profit == null ? "" : formatDollars(result.profit)}</span>
        </div>
        <p className="chart-project-roi-if">if {ticker} is at {result.target.toFixed(2)}</p>
        {/* On the chart: ROI boxes, only the odds lines, or both (his ask,
            2026-11-15: "I want only odds or ROI in chart or both"). */}
        <div className="chart-project-roi-show" role="group" aria-label="Show on the chart">
          <small>On chart</small>
          {CHART_SHOW_OPTIONS.map(([value, label]) => <button
            key={value}
            type="button"
            className={show === value ? "is-active" : ""}
            aria-pressed={show === value}
            title={value === "roi" ? "ROI boxes only" : value === "odds" ? "Only Entry / Target / Stop with their odds" : "ROI boxes with the odds"}
            onClick={() => updatePlan({ show: value })}
          >{label}</button>)}
        </div>
        {show !== "roi" ? <ChartTimeMachine ticker={ticker} result={result} machine={machine} /> : null}
        <input
          className="chart-project-roi-slider"
          type="range"
          aria-label="Target stock price"
          min={result.targetMin}
          max={result.targetMax}
          step={step}
          value={Math.min(Math.max(result.target, result.targetMin), result.targetMax)}
          onChange={(event) => { setTargetDraft(null); updatePlan({ target: Number(event.target.value) }); }}
        />
        <div className="chart-project-roi-row">
          <span className="chart-project-roi-count">
            <button type="button" aria-label="One contract fewer" onClick={() => updatePlan({ contracts: Math.max(1, result.contracts - 1) })}>−</button>
            <b aria-label="Contracts">{result.contracts}</b>
            <button type="button" aria-label="One contract more" onClick={() => updatePlan({ contracts: result.contracts + 1 })}>+</button>
            <small>contract{result.contracts === 1 ? "" : "s"}</small>
          </span>
          <span className="chart-project-roi-side" role="group" aria-label="Calls or puts">
            {["CALL", "PUT"].map((side) => <button
              key={side}
              type="button"
              className={result.side === side && savedPlan?.auto !== true ? "is-active" : ""}
              aria-pressed={result.side === side && savedPlan?.auto !== true}
              title={showBoth ? `Edit the ${side === "CALL" ? "call" : "put"} side` : `Plan a ${side === "CALL" ? "call" : "put"}`}
              onClick={() => { setEntryDraft(null); setTargetDraft(null); editSide(side); }}
            >{side === "CALL" ? "Call" : "Put"}</button>)}
            <button
              type="button"
              className={savedPlan?.auto === true ? "is-active" : ""}
              aria-pressed={savedPlan?.auto === true}
              aria-label="Pick the side automatically"
              title="Auto: Call when the price is above today's open, Put when it is below"
              onClick={() => { setEntryDraft(null); setTargetDraft(null); updatePlan({ auto: true, both: false }); }}
            >Auto</button>
          </span>
        </div>
        {/* How many targets each side draws, 1-6 (his ask, 2026-11-11:
            "I use 1,2,3,4,5,6 give switch"); T4-T6 are runners past T3. */}
        <div className="chart-project-roi-count-targets" role="group" aria-label="Number of targets">
          <small>Targets</small>
          {[1, 2, 3, 4, 5, 6].map((count) => <button
            key={count}
            type="button"
            className={result.targetCount === count ? "is-active" : ""}
            aria-pressed={result.targetCount === count}
            aria-label={`Show ${count} target${count === 1 ? "" : "s"}`}
            onClick={() => updatePlan({ targetCount: count })}
          >{count}</button>)}
        </div>
        {result.expiries.length > 1 ? <div className="chart-project-roi-expiries" role="group" aria-label="Expiry">
          {result.expiries.map((item) => <button
            key={item.expiry}
            type="button"
            className={item.expiry === result.expiry ? "is-active" : ""}
            aria-pressed={item.expiry === result.expiry}
            onClick={() => { setEntryDraft(null); updatePlan({ expiry: item.expiry, strike: null, entry: null, other: { ...(savedPlan?.other || {}), strike: null, entry: null } }); }}
          >{shortExpiry(item.expiry)}</button>)}
        </div> : null}
        <small className="chart-project-roi-ladder-note">ATM + OTM inside ±{result.expectedMove > 0 ? result.expectedMove.toFixed(2) : "—"} · {shortExpiry(result.expiry)}</small>
        <div className="chart-project-roi-ladder" role="list" aria-label="Strike ladder">
          {result.ladder.map((item) => {
            const picked = item.strike === result.strike;
            return <button
              key={item.strike}
              type="button"
              role="listitem"
              className={`chart-project-roi-strike${picked ? " is-picked" : ""}`}
              aria-pressed={picked}
              onClick={() => { setEntryDraft(null); updatePlan({ strike: item.strike, entry: null }); }}
            >
              <b>{formatStrike(item.strike)}{result.sideLetter}</b>
              <span>{item.price > 0 ? item.price.toFixed(2).replace(/^0\./, ".") : "—"}</span>
              <span>{item.distance >= 0 ? "+" : "−"}{Math.abs(item.distance).toFixed(2)}</span>
              <em>{picked ? "picked" : item.isAtm ? "ATM" : ""}</em>
            </button>;
          })}
        </div>
        <div className="chart-project-roi-fields">
          <label>
            <span>Entry</span>
            <input
              aria-label="Entry option price"
              inputMode="decimal"
              value={entryDraft ?? result.entry.toFixed(2)}
              onChange={(event) => setEntryDraft(event.target.value)}
              onBlur={() => {
                const value = Number.parseFloat(entryDraft);
                // A typed fill pins the Entry line (and the stop) to the stock
                // price at the moment it was typed.
                if (entryDraft != null) {
                  updatePlan(value > 0
                    ? { entry: Math.round(value * 100) / 100, entrySpot: Math.round((Number(spot) || 0) * 100) / 100 }
                    : { entry: null });
                }
                setEntryDraft(null);
              }}
              onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }}
            />
            <button type="button" className="chart-project-roi-ask" onClick={() => { setEntryDraft(null); updatePlan({ entry: null }); }} title="Use the chain price (bid/ask middle, same as the Options chain)">↺ live</button>
            <small>{result.entryTyped ? "your fill" : "chain price"}</small>
          </label>
          <label>
            <span>Target</span>
            <input
              aria-label="Target stock price input"
              inputMode="decimal"
              value={targetDraft ?? result.target.toFixed(2)}
              onChange={(event) => setTargetDraft(event.target.value)}
              onBlur={() => {
                const value = Number.parseFloat(targetDraft);
                if (targetDraft != null) updatePlan({ target: value > 0 ? Math.round(value * 100) / 100 : null });
                setTargetDraft(null);
              }}
              onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }}
            />
            <small>{result.targetTyped ? "your exit" : "full expected move"}</small>
          </label>
          <label>
            <span>Stop</span>
            <input aria-label="Stop stock price" readOnly value={result.stopStock ? result.stopStock.toFixed(2) : "—"} />
            <small>auto −50%</small>
          </label>
        </div>
        {sidePlan(result)}
        {otherResult?.ready && otherResult.contract ? sidePlan(otherResult, `${otherResult.side === "CALL" ? "Call" : "Put"} side · ${ticker} ${formatStrike(otherResult.strike)}${otherResult.sideLetter} entry $${otherResult.entry.toFixed(2)}`) : null}
        <p className="chart-project-roi-note">Estimate from the contract's live price, delta and gamma - not a promise. Time decay is not included.</p>
      </>}
      {/* Close at the bottom too (2026-11-18 "I entered manually my entry unable to close"): typing the entry
          scrolls the card on a phone, taking the top × out of view. */}
      <footer className="chart-project-roi-foot">
        <button type="button" className="chart-project-roi-delete" onClick={deletePlan}>Delete</button>
        {result.ready && result.contract ? <button type="button" className="tc-open" data-testid="chart-roi-size-check" onClick={() => setCheckOpen(true)}>Size &amp; check</button> : null}
        <button type="button" className="chart-project-roi-done" aria-label="Close the ROI card (lines stay on the chart)" onClick={closeCard}>Close</button>
      </footer>
    </aside>
    <TradeCheck
      open={checkOpen}
      onClose={() => setCheckOpen(false)}
      spot={Number(spot) > 0 ? Number(spot) : null}
      contract={result.ready && result.contract ? {
        symbol: ticker, label: contractName, side: result.side, expiry: result.expiry,
        bid: Number(result.contract.bid) > 0 ? Number(result.contract.bid) : null,
        ask: Number(result.contract.ask) > 0 ? Number(result.contract.ask) : null,
        entry: result.entry, stop: result.stopPremium, stopStock: result.stopStock || null,
      } : null}
    /></>
  );
}

// Toolbar controls next to the chart's ROI button (his ask, 2026-11-11:
// "next to ROI just add call, put, both ... ROI select then ON else OFF").
//  - ROI: selected = the plan's lines are ON for this ticker; tap again = OFF
//    (the plan is kept, so ON brings it back unchanged).
//  - Call / Put / Both / Auto (shown while ROI is on): which side the chart draws.
//    Auto follows today's open (chartRoiAutoSide.js).
//    Tapping the side already picked opens or closes the card.
export function ChartProjectRoiToolbar({ symbol = "", spot = 0, sessionOpen = 0, cardOpen = false, onCardOpenChange }) {
  const ticker = String(symbol || "").trim().toUpperCase();
  const plans = useSyncExternalStore(subscribePlans, getPlans);
  const plan = plans[ticker] || null;
  const on = Boolean(plan) && plan.hidden !== true;
  const view = roiViewOf(plan);
  const save = (next) => savePlans({ ...getPlans(), [ticker]: next }, ticker);
  const fresh = () => ({ ...freshRoiPlan(carry, spot), hidden: false });
  // A ticker coming on screen takes the last ROI choices: ROI on/off and
  // ROI / Odds / Both, and a fresh plan when it has none and ROI is on.
  const spotReady = Number(spot) > 0;
  useEffect(() => {
    if (!ticker) return;
    const next = roiPlanOnArrival(getPlans()[ticker] || null, carry, spot);
    if (next) savePlans({ ...getPlans(), [ticker]: next });
    // Only on a ticker change (and once its price is known), not every tick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticker, spotReady]);

  // Auto (2026-11-26): the drawn side follows today's open. Above it = Call, below = Put; right at it the side
  // is kept. Before 9:30 or on a day with no session there is no open, so nothing changes.
  const planSide = plan ? sideOfPlan(plan) : "";
  const autoWanted = plan?.auto === true && on ? roiAutoSide({ spot, open: sessionOpen, current: planSide }) : null;
  useEffect(() => {
    if (!ticker || !autoWanted || autoWanted === planSide) return;
    const current = getPlans()[ticker];
    if (!current || current.auto !== true) return;
    savePlans({ ...getPlans(), [ticker]: { ...projectRoiSwapSide(current, autoWanted), both: false } });
  }, [ticker, autoWanted, planSide]);

  // ROI and Odds swap (2026-11-30, chartRoiToolbar.js): tapping the one that is off shows it alone, tapping
  // the lit one takes it away. ROI on opens the card; Odds never does.
  const lit = roiToolbarState(plan);
  const tapButton = (next) => {
    if (!ticker) return;
    save(next.plan);
    if (next.card === "open") onCardOpenChange?.(true);
    if (next.card === "close") onCardOpenChange?.(false);
  };
  const toggleRoi = () => tapButton(roiButtonTap(plan, fresh));
  const pick = (wanted) => {
    if (!plan) return;
    if (wanted === view) {
      onCardOpenChange?.(!cardOpen);
      return;
    }
    if (wanted === "AUTO") {
      const side = roiAutoSide({ spot, open: sessionOpen, current: planSide }) || planSide;
      save({ ...projectRoiSwapSide(plan, side), auto: true, both: false, hidden: false });
    } else if (wanted === "BOTH") save({ ...plan, both: true, auto: false, hidden: false });
    else save({ ...projectRoiSwapSide(plan, wanted), both: false, auto: false, hidden: false });
  };

  return (
    <span className={`oi-finder-chart-roi-group${on ? " is-on" : ""}`} role="group" aria-label={`Project ROI for ${ticker}`}>
      <button
        className={`oi-finder-chart-roi${lit.roi ? " is-active" : ""}`}
        type="button"
        onClick={(event) => { event.stopPropagation(); toggleRoi(); }}
        title={lit.roi ? `ROI on for ${ticker}: tap to turn the lines off (the plan is kept)` : `ROI off: tap to show Entry / Targets / Stop for a ${ticker} option`}
        aria-label={`Project ROI for ${ticker}`}
        aria-pressed={lit.roi}
      >ROI</button>
      {on ? [["CALL", "Call"], ["PUT", "Put"], ["BOTH", "Both"], ["AUTO", "Auto"]].map(([value, label]) => <button
        key={value}
        className={`oi-finder-chart-roi-side${view === value ? " is-active" : ""}`}
        type="button"
        onClick={(event) => { event.stopPropagation(); pick(value); }}
        title={value === "AUTO"
          ? (view === value ? `${roiAutoNote({ ticker, spot, open: sessionOpen, side: planSide })}. Tap to ${cardOpen ? "close" : "open"} the ROI card` : "Auto: Call when the price is above today's open, Put when it is below")
          : view === value ? `${label} is drawn: tap to ${cardOpen ? "close" : "open"} the ROI card` : `Draw the ${label.toLowerCase()} plan`}
        data-auto-side={value === "AUTO" && view === value ? planSide : undefined}
        aria-label={`ROI ${label.toLowerCase()} side`}
        aria-pressed={view === value}
      >{label}</button>) : null}
      {/* Time Machine odds (2026-11-15), right after ROI, on a phone too. Always shown since 2026-11-30:
          tapping it shows the odds lines alone (ROI goes off), tapping again hides them. No card. */}
      <button
        className={`oi-finder-chart-roi-odds${lit.odds ? " is-active" : ""}`}
        type="button"
        onClick={(event) => { event.stopPropagation(); tapButton(oddsButtonTap(plan, fresh)); }}
        title={lit.odds ? `Odds on for ${ticker}: tap to hide them` : `Odds: show only the odds of target vs stop on ${ticker}'s lines`}
        aria-label={`Odds from here for ${ticker}`}
        aria-pressed={lit.odds}
      >Odds</button>
      {/* Phone (CSS shows this and hides the three above): the toolbar row has
          room for one more 24 px button, not three - three pushed the row
          into a sideways scroll that slid it under the ticker box. One tap
          steps Call -> Put -> Both -> Auto. */}
      {on ? <button
        className="oi-finder-chart-roi-cycle"
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          pick(roiNextView(view));
        }}
        title={`ROI side: ${SIDE_NAMES[view] || "Call"} (tap for ${SIDE_NAMES[roiNextView(view)]})`}
        aria-label={`ROI side ${(SIDE_NAMES[view] || "Call").toLowerCase()}, tap to change`}
      >{(SIDE_NAMES[view] || "Call")[0]}</button> : null}
    </span>
  );
}

const SIDE_NAMES = { CALL: "Call", PUT: "Put", BOTH: "Both", AUTO: "Auto" };

function sideOfPlan(plan) {
  return String(plan?.side || "CALL").toUpperCase() === "PUT" ? "PUT" : "CALL";
}
