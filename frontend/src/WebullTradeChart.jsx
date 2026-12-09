// The Bot page's simple trade chart pop-up (2026-12-08, his "Simple chart see the chart in image like this"): a Webull
// trade's ticker, one day 4:00-20:00 ET as on the scanner's ticker card, with the trade's own Entry, target and stops
// as dashed lines. "Full chart ›" opens Charts & OI on the trade, where Stop and Target are dragged.
// 2026-12-08 "Show that also where it hit ?": every buy and sell is a dot on the stock line at its time, with the
// price and why it sold; a trade that spans days gets a tab per day. A finished trade opens here too (no levels to
// move, so no Full chart); since the evening of 12-08 it draws that trade's Entry, Exit and stock stop lines.
// Reads only: the day's 5m closes (/api/momx-scanner/daybars) and the option chain the ticker card reads.
import { useEffect, useMemo, useState } from "react";
import { dayChartModel } from "./momxDayChart.js";
import { loadChain, useDayBars } from "./MomxTickerCard.jsx";
import { finishedTradeMarks, labelGap, labelParts, spreadLabels, tagSides, tradeChartMarks, tradeChartDays } from "./webullTradeChart.js";

const WIDTH = 360;
const HEIGHT = 180;
const LABEL_GAP = 13;

function useChain(symbol) {
  const [chain, setChain] = useState({ symbol: "", payload: null, done: false });
  useEffect(() => {
    if (!symbol) return undefined;
    let alive = true;
    setChain({ symbol, payload: null, done: false });
    loadChain(symbol).then((payload) => { if (alive) setChain({ symbol, payload: payload || null, done: true }); })
      .catch(() => { if (alive) setChain({ symbol, payload: null, done: true }); });
    return () => { alive = false; };
  }, [symbol]);
  return chain.symbol === symbol ? chain : { symbol, payload: null, done: false };
}

export default function WebullTradeChart({ leg, onClose, onFullChart }) {
  const link = leg?.chart || null;
  const ticker = link?.ticker || leg?.ticker || "";
  const fills = useMemo(() => (Array.isArray(leg?.fills) ? leg.fills : []), [leg]);
  const days = useMemo(() => tradeChartDays(fills, Boolean(link)), [fills, link]);
  const [pick, setPick] = useState("");
  const shown = days.find((d) => d.day === pick) || days[days.length - 1] || null;
  const day = useDayBars(ticker || null, shown && !shown.today ? shown.day : "");
  const chain = useChain(link ? ticker : "");
  const { marks, note } = useMemo(() => {
    if (link) return chain.done ? tradeChartMarks(link, chain.payload) : { marks: [], note: "" };
    // A finished trade (2026-12-08 "I dont see the entry, exit & stop loss"): its own Entry, Exit and stock stop,
    // placed where it bought and sold on the drawn day.
    if (!day) return { marks: [], note: "" };
    const placed = dayChartModel(day.bars, null, { width: WIDTH, height: HEIGHT, points: fills });
    return placed ? finishedTradeMarks(leg?.chartLevels, placed.points) : { marks: [], note: "" };
  }, [link, chain, day, fills, leg]);
  const model = useMemo(() => (day ? dayChartModel(day.bars, null, { width: WIDTH, height: HEIGHT, marks, points: fills }) : null), [day, marks, fills]);
  const labelYs = useMemo(() => (model ? spreadLabels(model.marks, HEIGHT, labelGap(model.marks, LABEL_GAP)) : []), [model]);
  const sides = useMemo(() => (model ? tagSides(model.points, HEIGHT) : []), [model]);

  useEffect(() => {
    const onKey = (event) => { if (event.key === "Escape") onClose?.(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  if (!leg || !ticker) return null;
  const pct = (v, of) => (v / of) * 100 + "%";
  return (
    <div className="wb-tc-backdrop" data-testid="wb-trade-chart-backdrop" onClick={(event) => { if (event.target === event.currentTarget) onClose?.(); }}>
      <section className="wb-tc" role="dialog" aria-modal="true" aria-label={"Chart of " + leg.title} data-testid="wb-trade-chart">
        <header className="wb-tc-head">
          <h4>{leg.title}</h4>
          <button type="button" className="wb-tc-x" aria-label="Close the chart" data-testid="wb-trade-chart-close" onClick={() => onClose?.()}>×</button>
        </header>
        <p className="wb-tc-sub">{[leg.paid ? `paid ${leg.paid}` : "", leg.held, leg.outcome].filter(Boolean).join(" · ")}</p>
        {days.length > 1 ? (
          <div className="wb-tc-days" role="group" aria-label="Day shown" data-testid="wb-trade-chart-days">
            {days.map((d) => (
              <button key={d.day} type="button" className={"wb-tc-day" + (d === shown ? " is-on" : "")} aria-pressed={d === shown}
                data-day={d.day} onClick={() => setPick(d.day)}>{d.label}</button>
            ))}
          </div>
        ) : null}
        {model ? (
          <figure className="momx-daychart wb-tc-chart" data-testid="wb-trade-chart-figure">
            <figcaption>{shown && !shown.today ? shortDay(shown.day) : "today"} 4:00–20:00 ET · {model.low.toFixed(2)} – {model.high.toFixed(2)}</figcaption>
            {/* one box for the line, its dots and its labels, so they share the same height (the ticker card's own
                svg size must not leak in: it drew 120px tall under labels placed for 180) */}
            <div className="wb-tc-plot">
            <svg viewBox={"0 0 " + WIDTH + " " + HEIGHT} preserveAspectRatio="none" role="img"
              aria-label={`${ticker} from ${model.low.toFixed(2)} to ${model.high.toFixed(2)}`}>
              {model.shade.map((s, i) => <rect key={i} x={s.x} y="0" width={s.w} height={HEIGHT} className="momx-daychart-ext" />)}
              {model.marks.map((m) => (
                <line key={m.key} x1="0" x2={WIDTH} y1={m.y} y2={m.y} className={"wb-tc-level is-" + m.tone} data-key={m.key} />
              ))}
              {model.segments.map((s, i) => (
                <line key={i} x1={s.x1} y1={s.y1} x2={s.x2} y2={s.y2} className={"momx-daychart-line" + (s.up ? " is-up" : " is-down")} />
              ))}
            </svg>
            {/* dots are HTML over the stretched SVG so they stay round */}
            <div className="wb-tc-dots" data-testid="wb-trade-chart-fills">
              {model.points.map((p, i) => (
                <span key={p.key} className={"wb-tc-dot is-" + p.tone} data-key={p.key} title={`${p.label} · ${p.time} · stock ${p.stock.toFixed(2)}`}
                  style={{ left: pct(p.x, WIDTH), top: pct(p.y, HEIGHT) }}>
                  <i className={sides[i] === "below" ? "is-below" : ""}>{p.short}</i>
                </span>
              ))}
            </div>
            <ul className="wb-tc-labels" data-testid="wb-trade-chart-labels">
              {model.marks.map((m, i) => (
                <li key={m.key} className={"is-" + m.tone} data-key={m.key} style={{ top: pct(labelYs[i], HEIGHT) }}>
                  {labelParts(m.label).name}
                  {labelParts(m.label).pct ? <span className="wb-tc-pct">{labelParts(m.label).pct}</span> : null}
                </li>
              ))}
            </ul>
            </div>
          </figure>
        ) : (
          <p className="bh-mute wb-tc-wait" data-testid="wb-trade-chart-wait">{day ? "That day's prices are not in." : "Loading the prices…"}</p>
        )}
        {note ? <p className="bh-mute wb-tc-note" data-testid="wb-trade-chart-note">{note}</p> : null}
        {fills.length ? (
          <ol className="wb-tc-fills" data-testid="wb-trade-chart-fill-list">
            {fills.map((f) => (
              <li key={f.key} className={"is-" + f.tone} data-key={f.key}>
                <span className="wb-tc-fill-when">{f.day === shown?.day ? f.time : `${shortDay(f.day)} ${f.time}`}</span> {f.label}
              </li>
            ))}
          </ol>
        ) : null}
        {leg.levels?.length ? (
          <p className="wb-levels wb-tc-levels" data-testid="wb-trade-chart-levels">
            {leg.levels.map((v) => <span key={v.text} className={v.cls}>{v.text}</span>)}
          </p>
        ) : null}
        {link ? (
          <div className="wb-tc-actions">
            <button type="button" className="wb-tc-full" data-testid="wb-trade-chart-full" onClick={() => onFullChart?.(link)}>Full chart › move Stop / Target</button>
          </div>
        ) : null}
      </section>
    </div>
  );
}

function shortDay(day) {
  const [y, m, d] = String(day).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
}
