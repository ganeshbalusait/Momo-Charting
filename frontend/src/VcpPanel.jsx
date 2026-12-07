// VCP (Minervini trend template + volatility contraction) on the Long Term page.
//
// Ganesh 2026-12-06: "Vcp scanner move to long term next to peter", "Move it to
// long term and use our watchlist tickers", and off the MomX list picker: "Yes,
// move it". The scanner worker still computes the list on the Watchlist
// (momx/vcp.py) and serves it on GET /api/momx-scanner/lists as the derived
// "VCP Daily" / "VCP Weekly" entry; this page reads that same reply. Daily /
// Weekly is the list's own chart, saved on the server, switched with the same
// POST /api/momx-scanner/ema-timeframe {vcp, timeframe} the MomX "Chart:"
// dropdown used.
//
// Later the same day, pointing at the Rule #1 chips and cards: "do it like this
// in vcp". The table became the Rule #1 page's chip row (long-term-tiles) and
// cards (long-term-card), with the same tones.
import { useCallback, useEffect, useRef, useState } from "react";

import { timeframeRequest } from "./monthlyBreakout.js";
import {
  VCP_GROUP_INFO, VCP_GROUP_ORDER, VCP_LISTS_URL, VCP_TIMEFRAMES, VCP_TIMEFRAME_URL, vcpActiveGroup, vcpAsOfLabel, vcpCard,
  vcpChartTimeframe, vcpEmpty, vcpFilter, vcpFromLists, vcpGroups, vcpMarket, vcpNextChoice, vcpNote, vcpRows, vcpScopeLine,
} from "./vcp.js";

const POLL_MS = 60_000;

// Kept while the app stays open, so a return to the page paints at once (the
// Long Term page unmounts on every tab switch; LONG_TERM_SESSION does the same).
// loadFailed rides along so the stale warning is still up on a return.
export const VCP_SESSION = { payload: null, loadFailed: false };

export const VCP_STALE_TEXT = "Scanner not answering, showing the last list read";

function VcpCard({ row, timeframe, onTicker }) {
  const c = vcpCard(row, timeframe);
  const chart = timeframe === "Weekly" ? "Weekly" : "Daily";
  return (
    <button
      type="button"
      className={`long-term-card long-term-vcp-card is-${c.tone}`}
      data-testid={`long-term-vcp-card-${row.symbol}`}
      data-group={c.group}
      title={`${row.title}\n\nTap to open the ${chart} chart with the VCP plan`}
      onClick={() => onTicker && onTicker(row.symbol)}
    >
      <span className="long-term-card-top">
        <b>{row.symbol}</b>
        <span className="long-term-card-name">{row.name}</span>
        <span className="long-term-card-price">{c.price}</span>
      </span>
      <span className="long-term-card-mid">
        <span className={`long-term-pill is-${c.tone}`} data-testid="long-term-vcp-pill">{c.pill}</span>
        <em className="long-term-tag" title={`${chart} chart`}>{c.tf}</em>
      </span>
      {c.entry ? <span className="long-term-vcp-line is-entry" data-testid="long-term-vcp-entry">{c.entry}</span> : null}
      {c.targets ? <span className="long-term-vcp-line is-target" data-testid="long-term-vcp-targets">{c.targets}</span> : null}
      {c.exit ? <span className="long-term-vcp-line is-exit" data-testid="long-term-vcp-exit">{c.exit}</span> : null}
      {c.base ? <span className="long-term-vcp-line is-dim">{c.base}</span> : null}
      {c.volume ? <span className="long-term-vcp-line is-dim">{c.volume}</span> : null}
    </button>
  );
}

// The block itself: market filter, the chip row (one chip per stage, tap to
// filter, tap again for all), one card per setup, the rules note.
// choice = {group, timeframe} | null; onChoice(next) keeps it; onTicker(symbol)
// opens the chart.
export function VcpBlock({ meta, watchlistCount = null, choice = null, onChoice, onTicker }) {
  const timeframe = meta && meta.timeframe === "Weekly" ? "Weekly" : "Daily";
  const rows = vcpRows(meta);
  const grouped = vcpGroups(rows, watchlistCount);
  const active = vcpActiveGroup(choice, timeframe);
  const cards = vcpFilter(grouped, active);
  const market = vcpMarket(meta);
  let list;
  if (active === "none") {
    const n = grouped.counts.none;
    list = (
      <div className="long-term-empty" data-testid="long-term-vcp-none-note">
        {n} Watchlist ticker{n === 1 ? " has" : "s have"} no {timeframe.toLowerCase()} VCP setup right now.
      </div>
    );
  } else if (rows.length === 0) {
    list = <div className="long-term-empty" data-testid="long-term-vcp-empty">{vcpEmpty(meta)}</div>;
  } else if (cards.length === 0) {
    list = (
      <div className="long-term-empty" data-testid="long-term-vcp-empty">
        No {VCP_GROUP_INFO[active].label.toLowerCase()} setups on the {timeframe.toLowerCase()} chart right now.
      </div>
    );
  } else {
    list = (
      <div className="long-term-lynch-list long-term-vcp-cards" data-testid="long-term-vcp-cards">
        {cards.map((row) => (
          <div key={row.symbol} className="long-term-card-slot">
            <VcpCard row={row} timeframe={timeframe} onTicker={onTicker} />
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="momx-vcp long-term-vcp-block" data-testid="long-term-vcp-block">
      <div className="momx-vcp-head">
        <span className={`momx-vcp-market is-${market.tone}`} title={market.detail} data-testid="momx-vcp-market">
          {market.title}
        </span>
      </div>
      {market.detail ? <p className="momx-vcp-market-detail">{market.detail}</p> : null}
      <div className="long-term-tiles long-term-vcp-tiles" role="group" aria-label="Filter by VCP stage" data-testid="long-term-vcp-chips">
        {VCP_GROUP_ORDER.map((key) => {
          const info = VCP_GROUP_INFO[key];
          const count = grouped.counts[key] || 0;
          const on = active === key;
          const glow = (key === "breakout" || key === "near") && count > 0;
          return (
            <button
              key={key}
              type="button"
              className={`long-term-tile is-${info.tone}${on ? " is-active" : ""}${glow ? " is-glow" : ""}`}
              data-testid={`long-term-vcp-chip-${key}`}
              aria-pressed={on}
              title={info.title}
              onClick={() => onChoice && onChoice(vcpNextChoice(active, key, timeframe))}
            >
              <span>{info.label}</span>
              <b>{count}</b>
            </button>
          );
        })}
      </div>
      {list}
      <p className="momx-vcp-note">{vcpNote(meta)}</p>
    </div>
  );
}

// The Long Term VCP view: reads the lists reply, shows the Daily / Weekly
// switch, the scope line and the as-of time, then the block.
// onChart(symbol, "D" | "W") opens the chart on the list's own timeframe.
// group / onGroup: the chip choice, kept in the Long Term session by the page.
export default function VcpPanel({ onChart, group = null, onGroup = null }) {
  const [payload, setPayload] = useState(() => VCP_SESSION.payload);
  const [loadFailed, setLoadFailedState] = useState(() => !!VCP_SESSION.loadFailed);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [localChoice, setLocalChoice] = useState(null);
  const mounted = useRef(true);
  const controllerRef = useRef(null);
  const choice = onGroup ? group : localChoice;
  const setChoice = onGroup || setLocalChoice;

  const setLoadFailed = useCallback((value) => {
    VCP_SESSION.loadFailed = value;
    setLoadFailedState(value);
  }, []);

  const load = useCallback(async () => {
    if (controllerRef.current) controllerRef.current.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    try {
      const response = await fetch(VCP_LISTS_URL, { cache: "no-store", signal: controller.signal });
      if (!response.ok) throw new Error(`lists ${response.status}`);
      const body = await response.json();
      if (!mounted.current || controller.signal.aborted) return;
      // An empty reply means the scanner has not registered its lists yet:
      // keep what is on screen.
      if (body && Array.isArray(body.lists) && body.lists.length > 0) {
        VCP_SESSION.payload = body;
        setPayload(body);
      }
      setLoadFailed(false);
    } catch (caught) {
      if (!mounted.current || controller.signal.aborted || (caught && caught.name === "AbortError")) return;
      setLoadFailed(true);
    }
  }, [setLoadFailed]);

  useEffect(() => {
    mounted.current = true;
    load();
    const timer = window.setInterval(load, POLL_MS);
    return () => {
      mounted.current = false;
      window.clearInterval(timer);
      if (controllerRef.current) controllerRef.current.abort();
    };
  }, [load]);

  const view = vcpFromLists(payload);
  const meta = view.meta;

  const onTimeframe = async (timeframe) => {
    const request = timeframeRequest(meta, timeframe);
    if (!request || busy || timeframe === view.timeframe) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(VCP_TIMEFRAME_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify(request),
      });
      const reply = await response.json().catch(() => null);
      if (!response.ok || !reply || reply.ok === false) {
        throw new Error((reply && reply.error) || "Could not switch the chart. Nothing was changed.");
      }
      // A new chart shows every setup again.
      setChoice(null);
      await load();
    } catch (caught) {
      if (mounted.current) setError(caught && caught.message ? caught.message : "Could not switch the chart.");
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  const asOf = vcpAsOfLabel(view.asOf);
  return (
    <section className="long-term-vcp" data-testid="long-term-vcp-view">
      <div className="long-term-vcp-bar">
        <div className="long-term-switch long-term-vcp-tf" role="group" aria-label="VCP chart">
          {VCP_TIMEFRAMES.map((tf) => (
            <button
              key={tf}
              type="button"
              aria-pressed={view.timeframe === tf}
              data-testid={`long-term-vcp-tf-${tf}`}
              disabled={!meta || busy}
              title={`Find the VCP base on the ${tf.toLowerCase()} chart`}
              onClick={() => onTimeframe(tf)}
            >
              {tf}
            </button>
          ))}
        </div>
        <p className="long-term-vcp-scope" data-testid="long-term-vcp-scope">
          {vcpScopeLine(view.watchlistCount)}
          {asOf ? <span data-testid="long-term-vcp-asof"> · as of {asOf}</span> : null}
        </p>
      </div>
      {loadFailed && meta ? (
        <p className="long-term-warn long-term-vcp-stale" role="status" data-testid="long-term-vcp-stale">{VCP_STALE_TEXT}</p>
      ) : null}
      {error ? <p className="long-term-warn long-term-vcp-error" role="alert" data-testid="long-term-vcp-error">{error}</p> : null}
      {meta ? (
        <VcpBlock
          meta={meta}
          watchlistCount={view.watchlistCount}
          choice={choice}
          onChoice={setChoice}
          onTicker={(symbol) => onChart && onChart(symbol, vcpChartTimeframe(meta))}
        />
      ) : (
        <div className="long-term-empty" data-testid="long-term-vcp-waiting">
          {loadFailed
            ? "The scanner is not answering right now, so the VCP list cannot be read. It retries every minute."
            : payload
              ? "The scanner has not built the VCP list yet. It fills in after the next Watchlist refresh."
              : "Loading the VCP list…"}
        </div>
      )}
    </section>
  );
}
