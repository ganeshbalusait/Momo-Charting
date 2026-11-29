// News and earnings icons under the chart's candles, with their two popups (2026-11-28, Ganesh, from a
// TradingView screenshot: "Can we do like this ... news, earnings and news popup with AI?").
//
//  - A green E under the candle of an earnings report, and ONE purple bolt for the news, on the latest candle
//    (2026-11-29, Ganesh: "TradingView have only one icon with everything"; a bolt per headline was "so many
//    news"). They sit in the strip just above the dates and move with the chart.
//  - Tap the bolt: "Headlines for NVDA", three AI bullets on the stored headlines, then the headlines. Every
//    bullet and headline is tagged Positive or Negative where the news reader could tell, and the bolt itself is
//    green or red when its day's headlines lean one way.
//  - Tap the E: the earnings card.
//  - One button turns the icons on and off, for every chart, remembered on this device: in the chart toolbar on
//    a desktop; on a phone, where the toolbar row has no room left, a small bolt chip at the left of the icons.
//
// Logic in chartEvents.js. Its own component: a fetch or a re-render here never touches the chart component,
// and panning moves the icons by writing their position straight to the page, not through React.

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Zap } from "lucide-react";
import {
  chartEventMarkers, earningsCardLines, eventsSignature, eventsUrl, headlineList, iconSpot, headlineStamp, headlinesUrl, logoUrl, markerLabel, moodLine,
  nextLoadDelay, toneLabel, uncrowded,
} from "./chartEvents.js";
import "./chartEvents.css";

// ---- on / off, shared by every chart on the page -----------------------------------------------------------
const STORAGE_KEY = "oiFinderChartEvents";
const listeners = new Set();
const readEnabled = () => {
  try { return window.localStorage.getItem(STORAGE_KEY) !== "off"; } catch { return true; }
};
let enabledNow = typeof window === "undefined" ? true : readEnabled();
function setEnabled(value) {
  enabledNow = value === true;
  try { window.localStorage.setItem(STORAGE_KEY, enabledNow ? "on" : "off"); } catch { /* private window: this page only */ }
  listeners.forEach((listener) => listener());
}
const subscribe = (listener) => { listeners.add(listener); return () => listeners.delete(listener); };
export function useChartEventsEnabled() {
  return useSyncExternalStore(subscribe, () => enabledNow, () => true);
}

export function ChartEventsToggle() {
  const enabled = useChartEventsEnabled();
  return (
    <button
      type="button"
      className={`oi-finder-chart-alert oi-finder-chart-events-toggle${enabled ? " is-active" : ""}`}
      aria-pressed={enabled}
      aria-label="News and earnings icons on the chart"
      title={enabled ? "News and earnings icons are on: tap to hide them" : "Show news and earnings icons under the candles"}
      onClick={(event) => { event.stopPropagation(); setEnabled(!enabled); }}
    >
      <Zap size={14} />
    </button>
  );
}

// ---- data ----------------------------------------------------------------------------------------------------
const PENDING_RETRY_MS = 2500;

// Asks again every minute, so a new headline's icon appears about a minute after the news (2026-11-29). A load
// that fails is retried within seconds (chartEvents.nextLoadDelay): before, one wrong answer was never asked
// again and the chart kept its on/off chip with no icons.
function useChartEvents(ticker, enabled) {
  const [state, setState] = useState({ ticker: "", payload: null, signature: "" });
  useEffect(() => {
    const url = enabled ? eventsUrl(ticker) : "";
    if (!url) return undefined;
    const controller = new AbortController();
    let timer = 0;
    let failures = 0;
    let pendingTries = 0;
    const again = (outcome) => {
      if (controller.signal.aborted) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(load, nextLoadDelay(outcome));
    };
    function load() {
      fetch(url, { signal: controller.signal })
        .then((response) => (response.ok ? response.json() : null))
        .then((body) => {
          if (controller.signal.aborted) return;
          if (!body || !Array.isArray(body.news)) { failures += 1; again({ ok: false, failures }); return; }
          failures = 0;
          const signature = eventsSignature(body);
          // The same answer as last time keeps the same object, so nothing is redrawn.
          setState((prev) => (prev.ticker === ticker && prev.signature === signature ? prev : { ticker, payload: body, signature }));
          // The earnings read runs in the background on the server: ask again shortly while it does.
          again({ ok: true, pending: body.earningsPending === true, pendingTries });
          if (body.earningsPending) pendingTries += 1;
        })
        .catch(() => { failures += 1; again({ ok: false, failures }); });
    }
    load();
    // Back on the app after it sat in the background (a phone pauses its timers): ask now.
    const wake = () => {
      if (document.visibilityState !== "visible" || controller.signal.aborted) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(load, 300);
    };
    document.addEventListener("visibilitychange", wake);
    return () => { controller.abort(); window.clearTimeout(timer); document.removeEventListener("visibilitychange", wake); };
  }, [ticker, enabled]);
  return state.ticker === ticker ? state.payload : null;
}

function useHeadlineBullets(ticker, open) {
  const [state, setState] = useState({ ticker: "", status: "idle", body: null });
  useEffect(() => {
    const url = open ? headlinesUrl(ticker) : "";
    if (!url) return undefined;
    const controller = new AbortController();
    let timer = 0;
    let tries = 0;
    setState((prev) => (prev.ticker === ticker && prev.body?.available ? prev : { ticker, status: "loading", body: null }));
    const load = () => {
      fetch(url, { signal: controller.signal })
        .then((response) => (response.ok ? response.json() : null))
        .then((body) => {
          if (controller.signal.aborted) return;
          if (body?.pending && tries < 16) {
            tries += 1;
            timer = window.setTimeout(load, PENDING_RETRY_MS);
            return;
          }
          setState({ ticker, status: "done", body: body || { available: false, reason: "The AI summary could not be read." } });
        })
        .catch(() => {
          if (!controller.signal.aborted) setState({ ticker, status: "done", body: { available: false, reason: "The AI summary could not be reached." } });
        });
    };
    load();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [ticker, open]);
  return state.ticker === ticker ? state : { ticker, status: "loading", body: null };
}

// ---- popups ----------------------------------------------------------------------------------------------------
function Popup({ label, testId, anchor, onClose, children }) {
  useEffect(() => {
    const onKey = (event) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  // Desktop: a card just above the icon that was tapped. Phone: the stylesheet turns it into a bottom sheet.
  const style = anchor ? { "--chart-events-left": `${anchor.left}px`, "--chart-events-bottom": `${anchor.bottom}px` } : undefined;
  return createPortal(
    <div className="chart-events-backdrop" onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="chart-events-popup" role="dialog" aria-modal="true" aria-label={label} data-testid={testId} style={style}>
        {children}
      </section>
    </div>,
    document.fullscreenElement || document.body,
  );
}

function ToneTag({ tone }) {
  const label = toneLabel(tone);
  return label ? <em className={`chart-events-tone is-${tone}`} data-tone={tone}>{tone === "positive" ? "▲" : "▼"} {label}</em> : null;
}

// A ticker's round logo; a ticker with no picture shows its first letters instead.
function Logo({ symbol }) {
  const [failed, setFailed] = useState(false);
  const url = logoUrl(symbol);
  if (!symbol) return null;
  return url && !failed
    ? <img className="chart-events-logo" src={url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
    : <i className="chart-events-logo is-letters" aria-hidden="true">{String(symbol).slice(0, 2)}</i>;
}

// Laid out like TradingView's "Headlines for NVDA" sheet: a grab bar, the title in the middle, the AI points in a
// tinted box, then one run of headlines, each with its tickers' logos and time · date · source over the bold
// headline. Added to it: each point and headline says whether it is positive or negative news for the stock.
function NewsPopup({ ticker, payload, days, stamps, anchor, onClose }) {
  const bullets = useHeadlineBullets(ticker, true);
  const list = useMemo(() => headlineList(payload?.news, days, stamps), [payload, days, stamps]);
  // Only the headlines that lean one way are counted: a 45-day list is mostly neutral.
  const mood = moodLine(list).replace(/(^| · )\d+ neutral$/, "");
  const tones = bullets.body?.bulletTones || [];
  const ready = bullets.body?.available && bullets.body.bullets?.length;
  return (
    <Popup label={`Headlines for ${ticker}`} testId="chart-events-news" anchor={anchor} onClose={onClose}>
      <i className="chart-events-grab" aria-hidden="true" />
      <header className="is-centered">
        <b><i className="chart-events-bolt" aria-hidden="true"><Zap size={13} /></i> Headlines for {ticker}</b>
        <button type="button" className="chart-events-close" aria-label="Close headlines" onClick={onClose}>×</button>
      </header>
      <div className="chart-events-scroll">
        <div className="chart-events-ai" data-testid="chart-events-ai" data-status={bullets.status === "loading" ? "loading" : ready ? "ready" : "off"}>
          {bullets.status === "loading" ? <p className="chart-events-ai-note">The AI is reading the headlines…</p>
            : ready ? <ul>{bullets.body.bullets.map((text, index) => <li key={text} className={`is-${tones[index] || "neutral"}`} data-tone={tones[index] || "neutral"}>
              {text} <ToneTag tone={tones[index]} />
            </li>)}</ul> : <p className="chart-events-ai-note">{bullets.body?.reason || "No AI summary right now."}</p>}
        </div>
        {list.length ? <>
          <p className="chart-events-mood" data-testid="chart-events-mood">{[ready ? "AI summary, not advice" : "", mood].filter(Boolean).join(" · ")}</p>
          <ul className="chart-events-list">{list.map((item) => <li key={`${item.publishedAt}|${item.headline}`} data-tone={item.tone || "neutral"}>
            <small>
              <span className="chart-events-logos">{(item.tickers?.length ? item.tickers : [ticker]).slice(0, 2).map((name) => <Logo key={name} symbol={name} />)}</span>
              <span className="chart-events-stamp">{headlineStamp(item)}</span>
              <ToneTag tone={item.tone} />
            </small>
            {item.url ? <a href={item.url} target="_blank" rel="noreferrer noopener">{item.headline}</a> : <span>{item.headline}</span>}
          </li>)}</ul>
        </> : <p className="chart-events-empty" data-testid="chart-events-empty">{payload ? `No stored headlines for ${ticker} in the last ${payload.newsLookbackDays || 45} days.` : "Loading the headlines…"}</p>}
        {/* Phone only: the way to switch the chart's icons off (a desktop has the toolbar button). */}
        <button type="button" className="chart-events-hide" data-testid="chart-events-hide" onClick={() => { onClose(); setEnabled(false); }}>
          Hide the news and earnings icons on the chart
        </button>
      </div>
    </Popup>
  );
}

function EarningsPopup({ ticker, report, anchor, onClose }) {
  const lines = earningsCardLines(report);
  return (
    <Popup label={`Earnings for ${ticker}`} testId="chart-events-earnings" anchor={anchor} onClose={onClose}>
      <header>
        <b><i className="chart-events-e" aria-hidden="true">E</i> {ticker} earnings{report?.upcoming ? " (expected)" : ""}</b>
        <button type="button" className="chart-events-close" aria-label="Close earnings" onClick={onClose}>×</button>
      </header>
      <dl className="chart-events-earnings">
        {lines.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
      </dl>
    </Popup>
  );
}

// ---- the icons ---------------------------------------------------------------------------------------------------
const ICON = 20;
const SLOT_GAP = 22;

export default function ChartEventMarkers({ symbol = "", chartApiRef, chartVersion = 0, bars = [], timeframe = "D" }) {
  const ticker = String(symbol || "").trim().toUpperCase();
  const enabled = useChartEventsEnabled();
  const payload = useChartEvents(ticker, enabled);
  const [open, setOpen] = useState(null);
  const rootRef = useRef(null);

  // The candles change on every tick; the icons only move when a candle is added or the history changes.
  const barsRef = useRef(bars);
  barsRef.current = bars;
  const barsKey = `${bars.length}|${bars[0]?.time || 0}|${bars[bars.length - 1]?.time || 0}`;
  const markers = useMemo(
    // The news bolt does not wait for the headlines: it is drawn with the candles, and the sheet it opens
    // fills in when they arrive.
    () => (enabled ? chartEventMarkers({ news: payload?.news, earnings: payload?.earnings, bars: barsRef.current, timeframe, newsIcons: "latest" }) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [enabled, payload, barsKey, timeframe],
  );

  useEffect(() => { setOpen(null); }, [ticker]);
  useEffect(() => { if (!enabled) setOpen(null); }, [enabled]);

  useEffect(() => {
    const root = rootRef.current;
    const chart = chartApiRef?.current;
    if (!root || !chart) return undefined;
    let frame = 0;
    const place = () => {
      frame = 0;
      const chip = root.querySelector(".chart-events-phone-toggle");
      const nodes = root.querySelectorAll(".chart-events-icon");
      let timeScale;
      let pane;
      let size;
      try {
        timeScale = chart.timeScale();
        pane = chart.panes?.()[0]?.getHTMLElement?.();
        size = chart.paneSize?.(0);
      } catch { return; }
      const rootBox = root.getBoundingClientRect();
      const paneBox = pane?.getBoundingClientRect?.();
      const width = Number(size?.width || 0);
      const height = Number(size?.height || 0);
      if (!paneBox || !(width > 0) || !(height > 0)) {
        for (const node of nodes) node.style.display = "none";
        if (chip) chip.style.visibility = "hidden";
        return;
      }
      const left = paneBox.left - rootBox.left;
      const floor = paneBox.top - rootBox.top + height;
      // The phone's on/off chip sits at the left end of the icon row; icons keep clear of it.
      let minX = 0;
      if (chip) {
        const transform = `translate(${Math.round(left + 4)}px, ${Math.round(floor - ICON - 5)}px)`;
        if (chip.style.transform !== transform) chip.style.transform = transform;
        chip.style.visibility = "";
        if (chip.offsetWidth > 0) minX = chip.offsetWidth + 10;
      }
      const spacing = Number(timeScale.options?.().barSpacing || 0);
      const spots = markers.map((marker) => {
        let x = timeScale.timeToCoordinate(marker.time);
        if (x != null && marker.barsAhead) x += marker.barsAhead * spacing;
        // A candle whose middle is inside the pane keeps its icon; the icon itself is kept fully inside. The
        // news bolt moves with the latest candle and leaves the screen with it, as TradingView's does
        // (2026-11-29, Ganesh: "News icon is not moving", about the bolt held at the edge of the chart).
        return { kind: marker.kind, slot: marker.slot, ...iconSpot(x, { minX, width, icon: ICON }) };
      });
      // The news bolt is never hidden: where an earnings icon is in its place it sits one row up.
      const bolt = spots.findIndex((spot, index) => markers[index].latest === true && spot.x !== null);
      if (bolt >= 0 && spots.some((spot, index) => index !== bolt && spot.x !== null && spot.slot === spots[bolt].slot && Math.abs(spot.x - spots[bolt].x) < ICON + 4)) {
        spots[bolt].slot += 1;
      }
      const shown = uncrowded(spots, ICON + 4);
      for (let index = 0; index < nodes.length; index += 1) {
        const node = nodes[index];
        const spot = spots[index];
        const display = spot && shown[index] ? "" : "none";
        if (node.style.display !== display) node.style.display = display;
        if (display) continue;
        if (node.dataset.pinned !== spot.pinned) node.dataset.pinned = spot.pinned;
        const transform = `translate(${Math.round(left + spot.x - ICON / 2)}px, ${Math.round(floor - ICON - 3 - spot.slot * SLOT_GAP)}px)`;
        if (node.style.transform !== transform) node.style.transform = transform;
      }
    };
    const schedule = () => { if (!frame) frame = window.requestAnimationFrame(place); };
    place();
    let timeScale;
    try { timeScale = chart.timeScale(); timeScale.subscribeVisibleLogicalRangeChange(schedule); } catch { timeScale = null; }
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    observer?.observe(root);
    const pane = (() => { try { return chart.panes?.()[0]?.getHTMLElement?.(); } catch { return null; } })();
    if (pane) observer?.observe(pane);
    // A slow safety pass: the chart can redraw its candles (a series rebuild, a fresh history load) without the
    // visible range changing, which fires none of the above.
    const safety = window.setInterval(schedule, 1500);
    return () => {
      window.clearInterval(safety);
      if (frame) window.cancelAnimationFrame(frame);
      observer?.disconnect();
      try { timeScale?.unsubscribeVisibleLogicalRangeChange(schedule); } catch { /* the chart is already gone */ }
    };
  }, [chartApiRef, chartVersion, markers]);

  if (!ticker) return null;

  const openFrom = (event, next) => {
    event.stopPropagation();
    const box = event.currentTarget.getBoundingClientRect();
    setOpen({
      ...next,
      anchor: {
        left: Math.max(8, Math.min(box.left - 16, window.innerWidth - 388)),
        bottom: Math.max(8, window.innerHeight - box.top + 8),
      },
    });
  };

  return (
    <>
      <div
        className="chart-events-strip"
        ref={rootRef}
        data-testid={enabled ? "chart-events" : "chart-events-off"}
        data-ticker={ticker}
        data-count={markers.length}
        data-loaded={payload ? "yes" : "no"}
      >
        {/* Phone only (the stylesheet hides it on a desktop, where the toolbar has the button), and only while
            the icons are OFF, to turn them back on. While they are on it looked like the news bolt, and a tap on
            it switched the icons off instead of opening the headlines (2026-11-29): the off switch is in the
            headlines sheet now. */}
        {enabled ? null : <button
          type="button"
          className={`chart-events-phone-toggle${enabled ? " is-active" : ""}`}
          style={{ visibility: "hidden" }}
          aria-pressed={enabled}
          aria-label="News and earnings icons on the chart"
          title={enabled ? "News and earnings icons are on: tap to hide them" : "Show news and earnings icons under the candles"}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => { event.stopPropagation(); setEnabled(!enabled); }}
        ><Zap size={12} aria-hidden="true" /></button>}
        {markers.map((marker) => (marker.kind === "earnings" ? <button
          key={`e|${marker.time}|${marker.barsAhead}`}
          type="button"
          className={`chart-events-icon is-earnings${marker.upcoming ? " is-upcoming" : ""}`}
          data-kind="earnings"
          data-date={marker.report?.date}
          style={{ display: "none" }}
          title={markerLabel(marker, ticker)}
          aria-label={markerLabel(marker, ticker)}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => openFrom(event, { type: "earnings", report: marker.report })}
        >E</button> : <button
          key={marker.latest ? "n|latest" : `n|${marker.time}`}
          type="button"
          className={`chart-events-icon is-news is-${marker.tone || "neutral"}`}
          data-kind="news"
          data-tone={marker.tone || "neutral"}
          data-days={marker.days.join(",")}
          data-stamps={marker.stamps.join(",")}
          style={{ display: "none" }}
          title={markerLabel(marker, ticker)}
          aria-label={markerLabel(marker, ticker)}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => openFrom(event, { type: "news", days: marker.days, stamps: marker.stamps })}
        ><Zap size={12} aria-hidden="true" /></button>))}
      </div>
      {enabled && open?.type === "news" ? <NewsPopup ticker={ticker} payload={payload} days={open.days} stamps={open.stamps} anchor={open.anchor} onClose={() => setOpen(null)} /> : null}
      {enabled && open?.type === "earnings" ? <EarningsPopup ticker={ticker} report={open.report} anchor={open.anchor} onClose={() => setOpen(null)} /> : null}
    </>
  );
}
