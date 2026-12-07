// The Webull ticker page (2026-12-07, his "When I click on this tickers it should show me when I took the trade like
// journal ... See Webull screenshot I want same"): opened by a tap on a ticker in Symbol P&L or "By ticker".
// A full page over the app, like Webull's: back arrow and ticker, the range's cumulative P&L, P&L components (asset
// class, unrealized / realized), the position still held, then every trade of the range. Words: webullTickerPage.js.
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { pnlTickerPage } from "./webullTickerPage.js";
import "./webullTickerPage.css";

function Plan({ row }) {
  if (row.note) return <span className="wtp-note" data-testid="wtp-plan-note">{row.note}</span>;
  return (
    <dl className="wtp-plan">
      <div data-testid="wtp-target"><dt>Target</dt><dd>{row.target || "–"}</dd></div>
      <div data-testid="wtp-stop"><dt>Stop loss</dt><dd>{row.stop || "–"}</dd></div>
    </dl>
  );
}

function Money({ row }) {
  return (
    <span className={"wtp-money " + row.tone} data-testid="wtp-money">
      {row.money}{row.pct ? <small>{row.pct}</small> : null}
    </span>
  );
}

export default function WebullTickerPage({ acct, ticker, range, rangeLabel, today, period, positions, history, legs, onClose }) {
  const page = pnlTickerPage(acct, ticker, { range, today, period, positions, history, legs });
  const back = useRef(null);
  const box = useRef(null);
  useEffect(() => {
    // focus starts on Back, Tab stays inside the page, and closing gives focus back to the row he tapped
    const opener = document.activeElement;
    back.current?.focus();
    const onKey = (e) => {
      if (e.key === "Escape") { onClose(); return; }
      if (e.key !== "Tab" || !box.current) return;
      const items = [...box.current.querySelectorAll('button, [href], [tabindex]:not([tabindex="-1"])')];
      if (!items.length) { e.preventDefault(); return; }
      const first = items[0], last = items[items.length - 1];
      if (!box.current.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (opener && typeof opener.focus === "function" && document.contains(opener)) opener.focus();
    };
  }, [onClose]);
  const heading = period ? `${period.label} P&L` : `Last ${rangeLabel} Cumulative P&L`;
  return createPortal(
    <div className="wtp" ref={box} role="dialog" aria-modal="true" aria-label={`${page.ticker} P&L and trades`} data-testid="wtp">
      <div className="wtp-inner">
        <header className="wtp-head">
          <button type="button" ref={back} className="wtp-back" data-testid="wtp-back" aria-label="Back" onClick={onClose}>‹</button>
          <h3 data-testid="wtp-ticker">{page.ticker}</h3>
        </header>

        <section className="wtp-top">
          <span className="wtp-dim">{heading}</span>
          <b className={"wtp-big " + page.cumulative.tone} data-testid="wtp-cumulative">{page.cumulative.money}</b>
          <span className="wtp-range" data-testid="wtp-range">{page.rangeText}</span>
        </section>

        <section className="wtp-card">
          <h4>P&amp;L components</h4>
          <h5>Asset class</h5>
          {page.byClass.map((c) => (
            <div className="wtp-line" key={c.key} data-testid={`wtp-class-${c.key}`}><span>{c.label}</span><b className={c.tone}>{c.money}</b></div>
          ))}
          <h5>Type</h5>
          <div className="wtp-line" data-testid="wtp-unrealized"><span>Unrealized P&amp;L</span>
            <b className={page.unrealized?.tone || ""}>{page.unrealized ? page.unrealized.money : "$0.00"}</b></div>
          <div className="wtp-line" data-testid="wtp-realized"><span>Realized P&amp;L</span><b className={page.realized.tone}>{page.realized.money}</b></div>
        </section>

        {page.open.length ? (
          <section className="wtp-card">
            <h4>Holding now</h4>
            {page.open.map((r) => (
              <article className="wtp-trade is-open" key={r.key} data-testid="wtp-open">
                <div className="wtp-trade-head"><b>{r.title}</b><Money row={r} /></div>
                <span className="wtp-dim">{r.contract}</span>
                <span data-testid="wtp-bought">{r.bought}</span>
                {r.now ? <span className="wtp-dim">{r.now}</span> : null}
                <Plan row={r} />
              </article>
            ))}
          </section>
        ) : null}

        <section className="wtp-card">
          <h4>Trades</h4>
          <span className="wtp-dim" data-testid="wtp-counts">
            {page.counts.trades} {page.counts.trades === 1 ? "trade" : "trades"} · {page.counts.won} won · {page.counts.lost} lost · win rate {page.counts.winRate}
          </span>
          {page.trades.length ? page.trades.map((r) => (
            <article className="wtp-trade" key={r.key} data-testid="wtp-trade">
              <div className="wtp-trade-head"><b>{r.title}</b><Money row={r} /></div>
              <span className="wtp-dim">{r.contract}</span>
              <span data-testid="wtp-bought">{r.bought}</span>
              <span data-testid="wtp-sold">{r.sold}</span>
              {r.hold || r.fees ? <span className="wtp-dim">{[r.hold, r.fees].filter(Boolean).join(" · ")}</span> : null}
              {r.outcome ? (
                <span className="wtp-outcome-line">
                  <span className={"wb-outcome is-" + r.outcomeKey} data-testid="wtp-outcome">{r.outcome}</span>
                  {r.exit ? <span className="wtp-dim">{r.exit}</span> : null}
                </span>
              ) : null}
              <Plan row={r} />
            </article>
          )) : <span className="wtp-dim">No closed {page.ticker} trades in this range.</span>}
        </section>
      </div>
    </div>,
    document.body,
  );
}
