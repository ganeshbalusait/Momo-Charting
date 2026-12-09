// The Webull account Detail pop-up (2026-12-08, his "I want detail like Webull in our Webull bot"): opened by
// "Detail ›" on a Bot-page account card. Net Account Value, Open P&L and Day's P&L, the account value line with its
// range buttons, and the Asset Allocation / Total Market Value rings, as on Webull's own detail screen.

import { useEffect, useMemo, useState } from "react";
import {
  DETAIL_DEFAULT_RANGE, DETAIL_RANGES, accountAllocation, accountValueSeries, money, ringSegments, usDay, valueLinePath,
} from "./webullAccountDetail.js";
import { accountSummary } from "./webullPractice.js";

const W = 320;
const H = 140;
const R = 44;
const CIRC = 2 * Math.PI * R;

export default function WebullAccountDetail({ account, journal, today, onClose }) {
  const [range, setRange] = useState(DETAIL_DEFAULT_RANGE);
  const [ring, setRing] = useState("allocation");
  const s = accountSummary(account);
  const series = useMemo(() => accountValueSeries(account, journal, range, today), [account, journal, range, today]);
  const { allocation, market } = useMemo(() => accountAllocation(account), [account]);
  const parts = ring === "allocation" ? allocation : market;
  const line = valueLinePath(series.points, W, H);
  const tone = series.change > 0 ? "is-up" : series.change < 0 ? "is-down" : "";
  const mid = series.points.length > 2 ? series.points[Math.floor(series.points.length / 2)] : null;

  useEffect(() => {
    const onKey = (event) => { if (event.key === "Escape") onClose?.(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="wb-tc-backdrop" data-testid="wb-detail-backdrop" onClick={(event) => { if (event.target === event.currentTarget) onClose?.(); }}>
      <section className="wb-tc wb-ad" role="dialog" aria-modal="true" aria-label={account.name + " account detail"} data-testid="wb-detail">
        <header className="wb-tc-head">
          <h4>{account.name}{account.idTail ? <span className="wb-tail"> ···{account.idTail}</span> : null}</h4>
          <button type="button" className="wb-tc-x" aria-label="Close the detail" data-testid="wb-detail-close" onClick={() => onClose?.()}>×</button>
        </header>
        <span className="wb-k">Net Account Value</span>
        <b className="wb-ad-nav" data-testid="wb-detail-nav">{s.value}</b>
        <div className="wb-ad-pl">
          <div data-testid="wb-detail-open"><span className="wb-k">Open P&amp;L</span><b className={s.openTone}>{s.openPl}</b><b className={s.openTone}>{s.openPct}</b></div>
          <div data-testid="wb-detail-day"><span className="wb-k">Day's P&amp;L</span><b className={s.dayTone}>{s.dayPl}</b><b className={s.dayTone}>{s.dayPct}</b></div>
        </div>

        {series.points.length ? (
          <figure className="wb-ad-chart" data-testid="wb-detail-chart">
            <div className="wb-ad-plot">
              <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
                <polygon className={"wb-ad-fill " + tone} points={`0,${H} ${line} ${W},${H}`} />
                <polyline className={"wb-ad-line " + tone} points={line} />
              </svg>
              <span className="wb-ad-hi" data-testid="wb-detail-high">{money(series.high).replace("$", "")}</span>
              <span className="wb-ad-lo" data-testid="wb-detail-low">{money(series.low).replace("$", "")}</span>
            </div>
            <figcaption className="wb-ad-days">
              <span>{usDay(series.points[0].day)}</span>
              {mid ? <span>{usDay(mid.day)}</span> : null}
              <span>{usDay(series.points[series.points.length - 1].day)}</span>
            </figcaption>
            <p className={"wb-ad-change " + tone} data-testid="wb-detail-change">
              {series.change > 0 ? "+" : ""}{money(series.change)}{series.changePct !== null ? ` (${series.changePct > 0 ? "+" : ""}${series.changePct.toFixed(2)}%)` : ""} over this range
            </p>
          </figure>
        ) : <p className="bh-mute" data-testid="wb-detail-nochart">No account value yet.</p>}
        <div className="wb-ad-ranges" role="group" aria-label="Chart range" data-testid="wb-detail-ranges">
          {DETAIL_RANGES.map(([key, text]) => (
            <button type="button" key={key} className={"wb-ad-range" + (key === range ? " is-on" : "")} aria-pressed={key === range}
              data-range={key} onClick={() => setRange(key)}>{text}</button>
          ))}
        </div>
        {series.estimated ? (
          <p className="bh-mute wb-ad-note" data-testid="wb-detail-note">
            ≈ Webull does not send its value history, so the line is worked back from today: yesterday's close from today's Day's P&amp;L, earlier days from each day's P&amp;L in your Webull journal. Overnight price moves of held positions and money paid in or out are not in it.
          </p>
        ) : null}

        <div className="wb-ad-tabs" role="group" aria-label="Breakdown" data-testid="wb-detail-tabs">
          <button type="button" className={"wb-ad-tab" + (ring === "allocation" ? " is-on" : "")} aria-pressed={ring === "allocation"}
            data-ring="allocation" onClick={() => setRing("allocation")}>Asset Allocation</button>
          <button type="button" className={"wb-ad-tab" + (ring === "market" ? " is-on" : "")} aria-pressed={ring === "market"}
            data-ring="market" onClick={() => setRing("market")}>Total Market Value</button>
        </div>
        <div className="wb-ad-ring" data-testid="wb-detail-ring">
          <svg viewBox="0 0 120 120" aria-hidden="true">
            <circle cx="60" cy="60" r={R} className="wb-ad-ring-bg" />
            {ringSegments(parts, CIRC).map((seg) => (
              <circle key={seg.key} cx="60" cy="60" r={R} className="wb-ad-seg" data-key={seg.key}
                style={{ stroke: seg.color, strokeDasharray: seg.dash, strokeDashoffset: seg.offset }} transform="rotate(-90 60 60)" />
            ))}
          </svg>
          <ul className="wb-ad-legend" data-testid="wb-detail-legend">
            {parts.map((p) => (
              <li key={p.key} data-key={p.key}><i style={{ background: p.color }} /><span>{p.label}</span><b>{money(p.value)}</b></li>
            ))}
          </ul>
        </div>
      </section>
    </div>
  );
}
