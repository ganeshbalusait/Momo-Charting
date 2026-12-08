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
  OI_STOP_OFFSET,
  PROJECT_ROI_STORAGE_KEY,
  PROJECT_ROI_YOUR_STOP,
  PROJECT_ROI_YOUR_TARGET,
  projectRoiClampStop,
  projectRoiClampTarget,
  projectRoiDraggedTargetKey,
  projectRoiPlanLines,
  projectRoiStopAt,
  projectRoiStopDragLimits,
  projectRoiStopPctText,
  projectRoiSwapSide,
  projectRoiTargetAt,
  projectRoiTargetDragLimits,
  projectRoiTargetTitle,
  projectRoiTypedTarget,
  readProjectRoiPlans,
  writeProjectRoiPlans,
} from "./chartProjectRoi.js";
import { ChartProjectRoiPrimitive } from "./chartProjectRoiPrimitive.js";
import ChartTimeMachine, { CHART_SHOW_OPTIONS, chartShowOf, useTimeMachine } from "./ChartTimeMachine.jsx";
import { chartPlanLines } from "./chartTimeMachine.js";
import { AUTO_RULE_TEXT, roiAutoNote, roiAutoSide, roiNextView, roiViewOf } from "./chartRoiAutoSide.js";
import { oddsButtonTap, roiButtonTap, roiToolbarState } from "./chartRoiToolbar.js";
import EntryTradeBox from "./EntryTradeBox.jsx";
import { freshRoiPlan, readRoiCarry, roiCarryFrom, roiCarryFromPlans, roiPlanOnArrival, writeRoiCarry } from "./chartRoiCarry.js";
import TradeCheck from "./TradeCheck.jsx";
import { useCanTrade } from "./featureAccess.js";
import {
  MOVE_STOP_URL, MOVE_TARGET_URL, TICKER_TRADER_URL, chartRunsFor, moveManyNote, moveStopRequest, moveTargetRequest, sideLabel,
} from "./tickerTrader.js";

// How long the one line under the plan ("Stop moved to 189.40 in the Ticker trader + Webull practice.") stays.
// The target drag's line ("Target moved to 195.00 ...", 2026-12-07) is the same line.
const STOP_NOTE_MS = 6000;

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

/** Set one ticker's saved plan from outside the chart (2026-12-08: the Bot page's open Webull trade opens the chart
 *  on its own contract, fill and levels). `make(current)` returns the new plan; every chart panel of that ticker
 *  redraws at once. Not a trader edit of the card, so the carried choices stay as they were. */
export function setChartPlanFor(ticker, make) {
  const name = String(ticker || "").trim().toUpperCase();
  if (!name || typeof make !== "function") return;
  const next = make(sharedPlans[name]);
  if (!next || typeof next !== "object") return;
  savePlans({ ...sharedPlans, [name]: next });
}

function shortExpiry(expiry) {
  const [, month, day] = String(expiry || "").split("-");
  return month && day ? `${Number(month)}/${Number(day)}` : String(expiry || "");
}

export default function ChartProjectRoiCard({
  symbol = "",
  rows: rowsProp = null,
  spot = 0,
  // The Auto side's yardstick: the 20 EMA on 5-minute candles (0 until there is one), and the price Auto compares
  // with it, both from the freshest panel of this ticker (App.jsx).
  autoLevel = 0,
  autoSpot = 0,
  defaultExpiry = "",
  expectedMove = 0,
  walls = [],
  // The C/P Levels side tables (the chain payload's callRows / putRows): the targets (2026-12-03).
  callLevels = [],
  putLevels = [],
  seriesRef,
  seriesVersion = 0,
  // App.jsx's price-range fit reads this, so target and stop stay on screen.
  autoscaleRef = null,
  onPlanPricesChange,
  // App.jsx's chart gestures drag the Stop through this (2026-12-06): {hit, move, end}; and a target (2026-12-07):
  // hit names the line, {lineY, linePrice, moveTarget, endTarget}.
  labelDragRef = null,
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
    // His own ROI on/off, Odds/ROI or Auto tap ends a Bot-page trade's hold on the plan (fromTrade, 2026-12-08).
    const own = ["auto", "hidden", "show"].some((key) => Object.prototype.hasOwnProperty.call(changes || {}, key));
    savePlans({ ...current, [ticker]: { ...base, ...changes, ...(own ? { fromTrade: false } : {}) } }, ticker);
  };
  const updatePlanRef = useRef(updatePlan);
  updatePlanRef.current = updatePlan;
  const tickerRef = useRef(ticker);
  tickerRef.current = ticker;
  // The one line under the plan after a stop drag moved (or could not move) a running trade's stop.
  const [stopNote, setStopNote] = useState(null);
  useEffect(() => {
    if (!stopNote) return undefined;
    const timer = window.setTimeout(() => setStopNote(null), STOP_NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [stopNote]);
  useEffect(() => { setStopNote(null); }, [ticker]);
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
  const levelRows = useMemo(() => [
    ...(Array.isArray(callLevels) ? callLevels.map((row) => ({ ...row, side: row?.side || "CALL" })) : []),
    ...(Array.isArray(putLevels) ? putLevels.map((row) => ({ ...row, side: row?.side || "PUT" })) : []),
  ], [callLevels, putLevels]);
  const result = useMemo(() => (savedPlan || open ? buildProjectRoi({
    rows, spot, walls, levelRows, defaultExpiry, expiryExpectedMoves, plan: savedPlan || {},
  }) : null), [savedPlan, open, rows, spot, walls, levelRows, defaultExpiry, expiryExpectedMoves]);


  // One side only (2026-12-03, his "From chart remove both"): Call, Put or Auto. A plan saved with Both on before
  // draws just its own side.
  // ROI on/off (his ask, 2026-11-11: "give switch ROI on/off"): off hides
  // every line, box and zone and lets the price range forget the plan, but
  // keeps the plan itself, so On brings it back unchanged.
  const roiOn = savedPlan?.hidden !== true;
  const machine = useTimeMachine(ticker, result, Boolean(savedPlan) && roiOn && show !== "roi");
  const oddsPayload = machine.payload;
  const lines = useMemo(() => (savedPlan && result && roiOn
    ? chartPlanLines(show, projectRoiPlanLines(result), result, oddsPayload)
    : []), [savedPlan, result, roiOn, show, oddsPayload]);
  // Which lines exist decides create/remove; their price and label are
  // updated in place, so a live tick never removes and redraws them.
  const lineSet = lines.map((line) => line.key).join("|");
  const planTimeSec = savedPlan?.createdAt ? Math.floor(Number(savedPlan.createdAt) / 1000) : 0;
  const planTimeRef = useRef(planTimeSec);
  planTimeRef.current = planTimeSec;
  const drawnRef = useRef(new Map());
  const linesRef = useRef(lines);
  linesRef.current = lines;
  const resultRef = useRef(result);
  resultRef.current = result;
  const showRef = useRef(show);
  showRef.current = show;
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
    const draggedKey = primitiveRef.current?.dragging?.() === true ? primitiveRef.current.dragKey?.() || "stop" : null;
    linesRef.current.forEach((line) => {
      // Mid-drag the dragged line's axis tag (the Stop, or a target since 2026-12-07) follows the finger, not the plan.
      if (draggedKey && line.key === draggedKey) return;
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
      onColors: (colors) => { if (markerRef.current) markerRef.current.dataset.colors = colors; },
      // Tapping the Entry label asks to trade this plan in the Ticker trader (2026-11-30).
      // 2026-12-01: it opens the Entry box (contract, Price, Contracts, where it goes); Trade sends it.
      // 2026-12-02: only for an account with Webull and Trade (the owner, or one he switches on in Settings).
      onLabelClick: (key) => { if (key === "entry" && canTradeRef.current) setEntryAsk({ state: "ask", text: "", openedAt: Date.now() }); },
      onEntryBox: (box) => { if (markerRef.current) markerRef.current.dataset.entryBox = box; },
      onStopBox: (box) => { if (markerRef.current) markerRef.current.dataset.stopBox = box; },
      // "t1=x,y,w,h|mine=..." for the target drag's tests (2026-12-07).
      onTargetBoxes: (boxes) => { if (markerRef.current) markerRef.current.dataset.targetBoxes = boxes; },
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

  // The running chart-Entry orders of this ticker and side (2026-12-07 independent entries: one per Entry), from one
  // GET of the Ticker trader list; null when the read failed.
  const readRunningOrders = async (name, side) => {
    try {
      const res = await fetch(TICKER_TRADER_URL, { credentials: "include", cache: "no-store", signal: AbortSignal.timeout(15000) });
      if (!res.ok) return null;
      return chartRunsFor(await res.json(), name, side);
    } catch {
      return null;
    }
  };
  // The move requests of one drag, one per order, one after another (the worker takes them in turn anyway); each
  // reply {status, body}, status 0 = no answer.
  const postMoves = async (url, bodies) => {
    const replies = [];
    for (const body of bodies) {
      let status = 0;
      let reply = null;
      try {
        const res = await fetch(url, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
        status = res.status;
        reply = await res.json().catch(() => null);
      } catch { /* No answer: said below. */ }
      replies.push({ status, body: reply });
    }
    return replies;
  };

  // A stop drag moved the plan's stop: the running chart-Entry trades of this ticker and side follow it (2026-12-06;
  // 2026-12-07 every one of them, each with its own entryId, said in one line). Only for an account that trades; one
  // GET of the Ticker trader list, then one POST move-stop per order found.
  // `contract`: the card's option at the release. Its option stop price goes only to an order holding that same
  // contract (review 2026-12-06); one on another strike or expiry gets the stock stop only.
  const sendRunningStop = async (name, side, priced, contract) => {
    if (!canTradeRef.current || !priced) return;
    const runs = await readRunningOrders(name, side);
    const bodies = (runs || []).map((run) => moveStopRequest(run, priced, contract)).filter(Boolean);
    if (!bodies.length) return;
    const note = moveManyNote("stop", await postMoves(MOVE_STOP_URL, bodies), bodies[0].stopStock, `${name} ${sideLabel(side)}`);
    if (note && tickerRef.current === name) setStopNote(note);
  };
  const sendRunningStopRef = useRef(sendRunningStop);
  sendRunningStopRef.current = sendRunningStop;

  // A target drag (or "↺ auto", targetStock null) moved his target: the running chart-Entry trades of this ticker and
  // side sell everything there (2026-12-07, "Also sell at my target"; every order of the side, each its own request).
  // Same as the stop: one GET of the Ticker trader list, then one POST move-target per order, and the replies in the
  // one line under the plan.
  const sendRunningTarget = async (name, side, targetStock) => {
    if (!canTradeRef.current) return;
    const runs = await readRunningOrders(name, side);
    const bodies = (runs || []).map((run) => moveTargetRequest(run, targetStock)).filter(Boolean);
    if (!bodies.length) return;
    const note = moveManyNote("target", await postMoves(MOVE_TARGET_URL, bodies), bodies[0].targetStock, `${name} ${sideLabel(side)}`);
    if (note && tickerRef.current === name) setStopNote(note);
  };
  // The slider or a typed target replaces his dragged target (review 2026-12-07): off a running chart trade too, so it
  // never sells all at a price the card stopped showing. Read from the saved plan, so a slider's many steps send once.
  const setTypedTarget = (target) => {
    const { changes, clearRunning } = projectRoiTypedTarget(getPlans()[ticker], target);
    updatePlan(changes);
    if (clearRunning) sendRunningTarget(ticker, result?.side, null);
  };
  const sendRunningTargetRef = useRef(sendRunningTarget);
  sendRunningTargetRef.current = sendRunningTarget;

  // Drag the Stop (2026-12-06, "HOLD the SL to move above or below"). App.jsx claims the press and turns the finger
  // into prices; this moves only the Stop line, its label and its axis tag while it moves (no React render, no plan
  // save, no price-range re-fit), and saves the stop once on release.
  useEffect(() => {
    if (!labelDragRef) return undefined;
    const marker = (price) => { if (markerRef.current) markerRef.current.dataset.stopDrag = price == null ? "" : price.toFixed(2); };
    const targetMarker = (key, price) => {
      if (!markerRef.current) return;
      markerRef.current.dataset.targetDrag = price == null ? "" : price.toFixed(2);
      markerRef.current.dataset.targetDragKey = price == null ? "" : key;
    };
    // The live label of a dragged target: as its box will read once saved ("T1 203.50  +40%  205C $1.10  your
    // target"; the Odds view's own Target line there).
    const targetDragTitle = (key, priced) => {
      const result = resultRef.current;
      if (showRef.current === "odds") {
        const merged = { ...result, target: priced.stock, projectedValue: priced.value, roiPercent: priced.roiPercent, targetMine: true };
        return chartPlanLines("odds", [], merged, null).find((line) => line.key === "target")?.title || "";
      }
      const slot = /^T\d+/.exec(String(linesRef.current.find((line) => line.key === key)?.title || ""))?.[0] || "T";
      return projectRoiTargetTitle(result, { ...priced, key: "mine", label: slot });
    };
    const api = {
      // Which plan line the press is on (2026-12-07): "stop", a target's key, or null. Each only while it can move.
      hit: (point, touch) => {
        const result = resultRef.current;
        const key = result ? primitiveRef.current?.hitLine(point, { touch }) : null;
        if (!key || !linesRef.current.some((line) => line.key === key)) return null;
        if (key === "stop") return projectRoiStopDragLimits(result) ? key : null;
        return projectRoiTargetDragLimits(result) ? key : null;
      },
      // Where that line is now (pane y), and its price at the press (the commit rule's start), for any dragged line.
      lineY: (key) => {
        const line = linesRef.current.find((item) => item.key === key);
        const y = line ? seriesRef?.current?.candleSeries?.priceToCoordinate(line.price) : null;
        return Number.isFinite(y) ? y : null;
      },
      linePrice: (key) => {
        const price = Number(linesRef.current.find((item) => item.key === key)?.price);
        return Number.isFinite(price) && price > 0 ? price : null;
      },
      // A target follows the finger like the Stop: only its line, label and axis tag; no plan save, no re-fit.
      moveTarget: (key, price) => {
        const at = projectRoiClampTarget(resultRef.current, price);
        const priced = at == null ? null : projectRoiTargetAt(resultRef.current, at);
        if (!priced) return null;
        primitiveRef.current?.setDragLine({ key, price: at, title: targetDragTitle(key, priced) });
        try { drawnRef.current.get(key)?.applyOptions({ price: at }); } catch { /* Rebuild in progress. */ }
        targetMarker(key, at);
        return at;
      },
      // Released: saved once as his target for this side (dragging "your target" again keeps the key it replaced), and
      // sent to a running chart trade. A tap (price null) puts the axis tag back.
      endTarget: (key, price) => {
        primitiveRef.current?.setDragLine(null);
        targetMarker(key, null);
        const at = price == null ? null : projectRoiClampTarget(resultRef.current, price);
        const side = resultRef.current?.side;
        if (at == null || !projectRoiTargetAt(resultRef.current, at)) {
          const line = linesRef.current.find((item) => item.key === key);
          try { if (line) drawnRef.current.get(key)?.applyOptions({ price: line.price }); } catch { /* Rebuild in progress. */ }
          return;
        }
        const saved = getPlans()[tickerRef.current] || {};
        updatePlanRef.current({ target: at, targetKey: projectRoiDraggedTargetKey(saved, key, { oddsView: showRef.current === "odds" }) });
        sendRunningTargetRef.current(tickerRef.current, side, at);
      },
      // Where the Stop line is now (pane y), so the line keeps its distance from the finger (the box can sit off it).
      stopY: () => {
        const line = linesRef.current.find((item) => item.key === "stop");
        const y = line ? seriesRef?.current?.candleSeries?.priceToCoordinate(line.price) : null;
        return Number.isFinite(y) ? y : null;
      },
      // The plan's stop at the press, so App saves a release only when it changed the stop by a cent.
      stopPrice: () => {
        const price = Number(linesRef.current.find((item) => item.key === "stop")?.price);
        return Number.isFinite(price) && price > 0 ? price : null;
      },
      move: (price) => {
        const at = projectRoiClampStop(resultRef.current, price);
        const priced = at == null ? null : projectRoiStopAt(resultRef.current, at);
        if (!priced) return null;
        const merged = { ...resultRef.current, ...priced };
        const title = chartPlanLines(showRef.current, projectRoiPlanLines(merged), merged, null).find((line) => line.key === "stop")?.title || "";
        primitiveRef.current?.setDragStop({ price: at, title });
        try { drawnRef.current.get("stop")?.applyOptions({ price: at }); } catch { /* Rebuild in progress. */ }
        marker(at);
        return at;
      },
      end: (price) => {
        primitiveRef.current?.setDragStop(null);
        marker(null);
        const at = price == null ? null : projectRoiClampStop(resultRef.current, price);
        const priced = at == null ? null : projectRoiStopAt(resultRef.current, at);
        const side = resultRef.current?.side;
        if (!priced) {
          // A tap, or no stop any more: the axis tag goes back to the plan's stop.
          const line = linesRef.current.find((item) => item.key === "stop");
          try { if (line) drawnRef.current.get("stop")?.applyOptions({ price: line.price }); } catch { /* Rebuild in progress. */ }
          return;
        }
        // A Bot-page trade's option stop follows his dragged stop at the robot (move-stop's stopValue); its old line
        // would be wrong, so it goes (2026-12-08). The Bot page shows the new one.
        const tradeExit = getPlans()[tickerRef.current]?.tradeExit;
        updatePlanRef.current({ stop: at, ...(tradeExit ? { tradeExit: { ...tradeExit, optionStop: null } } : {}) });
        sendRunningStopRef.current(tickerRef.current, side, priced, resultRef.current?.contract?.symbol || "");
      },
    };
    labelDragRef.current = api;
    return () => { if (labelDragRef.current === api) labelDragRef.current = null; };
  }, [labelDragRef]);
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
  // data-target-boxes / data-target-drag / data-target-drag-key: the target boxes and a target mid-drag (2026-12-07).
  const tagLines = lines.length ? <i hidden ref={markerRef} data-testid="chart-project-roi-lines" data-lines={linesKey} /> : null;
  // After a stop drag: where the running trade's stop went, or why not, for a few seconds (2026-12-06).
  const stopLine = stopNote ? <p role="status" data-testid="chart-stop-note" data-ok={stopNote.ok ? "1" : "0"} style={{
    position: "absolute", left: 8, bottom: 30, zIndex: 6, margin: 0, maxWidth: "calc(100% - 96px)", padding: "3px 8px",
    borderRadius: 6, font: "600 11px/1.35 system-ui, sans-serif", pointerEvents: "none",
    background: "rgba(10, 14, 22, 0.92)", color: stopNote.ok ? "#9dffc4" : "#ff8a95", border: `1px solid ${stopNote.ok ? "#2f7a4f" : "#7a2f39"}`,
  }}>{stopNote.text}</p> : null;
  // Entry tapped on the chart (2026-12-01): the shared Entry box (EntryTradeBox.jsx) with the chart's contract.
  const entryBox = <EntryTradeBox ticker={ticker} result={result} plan={savedPlan}
    openedAt={entryAsk?.openedAt || 0} onClose={() => setEntryAsk(null)} />;
  const marker = tagLines || entryBox || stopLine ? <>{tagLines}{stopLine}{entryBox}</> : null;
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
            {projectRoiStopPctText(side)} ({formatDollars(side.stopLoss)}) if {ticker} tags {side.stopStock.toFixed(2)}
            {side.stopManual ? <small> ({PROJECT_ROI_YOUR_STOP})</small> : side.stopWall ? <small> ({OI_STOP_OFFSET} {side.side === "PUT" ? "over" : "under"} the {side.stopWall.price.toFixed(2)} OI level)</small> : null}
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
          data-ema={Number(autoLevel) > 0 ? Number(autoLevel).toFixed(2) : ""}
          title={`${AUTO_RULE_TEXT}. Your pick (2026-12-03); not back-tested yet.`}
        >{roiAutoNote({ ticker, spot: Number(autoSpot) > 0 ? autoSpot : spot, level: autoLevel, side: result.side })}</p> : null}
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
          onChange={(event) => { setTargetDraft(null); setTypedTarget(Number(event.target.value)); }}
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
              title={`Plan a ${side === "CALL" ? "call" : "put"}`}
              onClick={() => { setEntryDraft(null); setTargetDraft(null); editSide(side); }}
            >{side === "CALL" ? "Call" : "Put"}</button>)}
            <button
              type="button"
              className={savedPlan?.auto === true ? "is-active" : ""}
              aria-pressed={savedPlan?.auto === true}
              aria-label="Pick the side automatically"
              title={AUTO_RULE_TEXT}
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
                // A typed target is the card's own target again (2026-12-07: not a dragged line any more).
                if (targetDraft != null) setTypedTarget(value > 0 ? Math.round(value * 100) / 100 : null);
                setTargetDraft(null);
              }}
              onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }}
              title="Or drag a target line on the chart"
            />
            {/* His dragged target (2026-12-07): back to the automatic targets, and off a running chart trade too. */}
            {result.targetMine || result.targetInvalid ? <button type="button" className="chart-project-roi-ask" data-testid="chart-roi-target-auto"
              onClick={() => {
                setTargetDraft(null);
                updatePlan({ target: null, targetKey: null });
                sendRunningTarget(ticker, result.side, null);
              }}
              title={`Back to the automatic targets (${result.autoTarget > 0 ? result.autoTarget.toFixed(2) : "—"})`}>↺ auto</button> : null}
            <small>{result.targetMine ? PROJECT_ROI_YOUR_TARGET : result.targetTyped ? "your exit" : "full expected move"}{result.targetInvalid
              ? ` · ${PROJECT_ROI_YOUR_TARGET} is past the Entry line or the price, or too far` : ""}</small>
          </label>
          <label>
            <span>Stop</span>
            <input aria-label="Stop stock price" readOnly value={result.stopStock ? result.stopStock.toFixed(2) : "—"}
              title="Drag the Stop line on the chart to move it" />
            {result.stopManual || result.stopInvalid ? <button type="button" className="chart-project-roi-ask" data-testid="chart-roi-stop-auto"
              onClick={() => updatePlan({ stop: null })}
              title={`Back to the automatic stop (${result.autoStopStock ? result.autoStopStock.toFixed(2) : "—"})`}>↺ auto</button> : null}
            <small>{result.stopManual
              ? `${PROJECT_ROI_YOUR_STOP} · ${projectRoiStopPctText(result)}`
              : `auto ${projectRoiStopPctText(result)}${result.stopWall ? ` · ${OI_STOP_OFFSET} ${result.side === "PUT" ? "over" : "under"} ${result.stopWall.price.toFixed(2)} OI` : ""}${result.stopInvalid ? " · your stop is past the Entry line" : ""}`}</small>
          </label>
        </div>
        {sidePlan(result)}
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
//  - Call / Put / Auto (shown while ROI is on): which side the chart draws (Both removed 2026-12-03).
//    Auto follows the 20 EMA on 5-minute candles (chartRoiAutoSide.js).
//    Tapping the side already picked opens or closes the card.
export function ChartProjectRoiToolbar({ symbol = "", spot = 0, autoLevel = 0, autoSpot = 0, cardOpen = false, onCardOpenChange }) {
  const ticker = String(symbol || "").trim().toUpperCase();
  const plans = useSyncExternalStore(subscribePlans, getPlans);
  const plan = plans[ticker] || null;
  const on = Boolean(plan) && plan.hidden !== true;
  const view = roiViewOf(plan);
  // A toolbar tap is his own choice: it ends a Bot-page trade's hold on the plan (fromTrade, 2026-12-08).
  const save = (next) => savePlans({ ...getPlans(), [ticker]: next && typeof next === "object" ? { ...next, fromTrade: false } : next }, ticker);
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

  // Auto: the drawn side follows the 20 EMA on 5-minute candles (2026-12-03, his "20 ema"; App.jsx roiAutoEma). Above
  // it = Call, below = Put; right at it the side is kept. The same line on every screen and timeframe.
  const planSide = plan ? sideOfPlan(plan) : "";
  const autoPrice = Number(autoSpot) > 0 ? autoSpot : spot;
  const autoWanted = plan?.auto === true && on ? roiAutoSide({ spot: autoPrice, level: autoLevel, current: planSide }) : null;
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
      const side = roiAutoSide({ spot: autoPrice, level: autoLevel, current: planSide }) || planSide;
      save({ ...projectRoiSwapSide(plan, side), auto: true, both: false, hidden: false });
    } else save({ ...projectRoiSwapSide(plan, wanted), both: false, auto: false, hidden: false });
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
      {on ? [["CALL", "Call"], ["PUT", "Put"], ["AUTO", "Auto"]].map(([value, label]) => <button
        key={value}
        className={`oi-finder-chart-roi-side${view === value ? " is-active" : ""}`}
        type="button"
        onClick={(event) => { event.stopPropagation(); pick(value); }}
        title={value === "AUTO"
          ? (view === value ? `${roiAutoNote({ ticker, spot: autoPrice, level: autoLevel, side: planSide })}. Tap to ${cardOpen ? "close" : "open"} the ROI card` : AUTO_RULE_TEXT)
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
          steps Call -> Put -> Auto (Both removed 2026-12-03). */}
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

const SIDE_NAMES = { CALL: "Call", PUT: "Put", AUTO: "Auto" };

function sideOfPlan(plan) {
  return String(plan?.side || "CALL").toUpperCase() === "PUT" ? "PUT" : "CALL";
}
