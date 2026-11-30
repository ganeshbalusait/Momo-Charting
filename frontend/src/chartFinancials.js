// The earnings card and the "earnings and financials" board (2026-11-29, Ganesh, from five TradingView
// screenshots: "One more feature, I want like this and futures earnings also").
//
// This file is the logic, with no React in it: how the numbers are written, what the card and the board say,
// which period is picked first, and where the bars of the two charts go. The screens are EarningsBoard.jsx. The
// server side is GET /api/chart-financials (results from SEC filings, estimates from the earnings providers)
// and GET /api/ai/earnings-summary (the AI's reading of the earnings release).

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY = /^(\d{4})-(\d{2})-(\d{2})/;

const tickerOf = (symbol) => String(symbol || "").trim().toUpperCase();

export function financialsUrl(symbol) {
  const ticker = tickerOf(symbol);
  return ticker ? `/api/chart-financials?symbol=${encodeURIComponent(ticker)}` : "";
}

// `date` is the report date of a PAST earnings row. Anything that is not a calendar day asks for nothing.
export function earningsSummaryUrl(symbol, date) {
  const ticker = tickerOf(symbol);
  const day = String(date || "").slice(0, 10);
  return ticker && /^\d{4}-\d{2}-\d{2}$/.test(day) ? `/api/ai/earnings-summary?symbol=${encodeURIComponent(ticker)}&date=${day}` : "";
}

// A figure, or null when there is none (null, "", text). Never NaN, and a missing figure is never 0.
export function figure(value) {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return null;
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : null;
}

// "115.84B", "1.26B", "404.6M", as TradingView writes revenue ("" for a missing figure). The unit is picked
// AFTER rounding: 999,999,999 reads "1.00B", never "1000.0M".
const MONEY_UNITS = [[1, "", 0], [1e3, "K", 1], [1e6, "M", 1], [1e9, "B", 2], [1e12, "T", 2]];
export function moneyText(value) {
  const amount = figure(value);
  if (amount === null) return "";
  const size = Math.abs(amount);
  let unit = 0;
  while (unit < MONEY_UNITS.length - 1 && size >= MONEY_UNITS[unit + 1][0]) unit += 1;
  let text = (amount / MONEY_UNITS[unit][0]).toFixed(MONEY_UNITS[unit][2]);
  if (unit < MONEY_UNITS.length - 1 && Math.abs(Number(text)) >= 1000) {
    unit += 1;
    text = (amount / MONEY_UNITS[unit][0]).toFixed(MONEY_UNITS[unit][2]);
  }
  return `${text}${MONEY_UNITS[unit][1]}`;
}

export function epsText(value) {
  const amount = figure(value);
  return amount === null ? "" : amount.toFixed(2);
}

// Reported against the estimate: { text: "0.19 (7.63%)", pct, direction: "up" | "down" | "flat" }. The percent
// is of the SIZE of the estimate, so a smaller loss than expected is a beat. null when either figure is
// missing or the estimate is 0. kind "money" writes the gap as "6.56B".
export function surprise(reported, estimate, kind = "eps") {
  const actual = figure(reported);
  const expected = figure(estimate);
  if (actual === null || expected === null || expected === 0) return null;
  const gap = actual - expected;
  const pct = Math.round((gap / Math.abs(expected)) * 10000) / 100;
  const gapText = kind === "money" ? moneyText(gap) : gap.toFixed(2).replace(/^-0\.00$/, "0.00");
  return { text: `${gapText} (${pct.toFixed(2)}%)`, pct, direction: gap > 0 ? "up" : gap < 0 ? "down" : "flat" };
}

function dayParts(day) {
  const match = DAY.exec(String(day || ""));
  if (!match) return null;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return Number.isFinite(date.getTime()) ? date : null;
}

// "Tue 17 Nov '26" ("" when it is not a calendar day).
export function dateLabel(day) {
  const date = dayParts(day);
  return date ? `${WEEKDAYS[date.getUTCDay()]} ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} '${String(date.getUTCFullYear()).slice(2)}` : "";
}

// "Oct '26": the month a fiscal period ended.
export function periodLabel(day) {
  const date = dayParts(day);
  return date ? `${MONTHS[date.getUTCMonth()]} '${String(date.getUTCFullYear()).slice(2)}` : "";
}

const TIMING_TEXT = { amc: "After market close", bmo: "Before market open", dmh: "During market hours" };
const timingOf = (...rows) => {
  for (const row of rows) {
    const code = String(row?.timingCode || "");
    const text = String(row?.timing || "") || TIMING_TEXT[code] || "";
    if (text || code) return { text, icon: code === "amc" ? "moon" : code === "bmo" ? "sun" : "" };
  }
  return { text: "", icon: "" };
};

const daysBetween = (from, to) => {
  const start = dayParts(from);
  const end = dayParts(to);
  return start && end ? Math.round((end.getTime() - start.getTime()) / 86400000) : null;
};
// The same checks the server's own join makes: results come out 0 to 130 days after the quarter ends, and two
// providers never date one upcoming report more than a few weeks apart.
const REPORT_LAG_DAYS = 130;
const UPCOMING_DATE_SLACK_DAYS = 25;
function datesAgree(report, row) {
  if (row?.estimate === true) {
    if (!dayParts(row.reportDate)) return true;
    const apart = daysBetween(row.reportDate, report.date);
    return apart !== null && Math.abs(apart) <= UPCOMING_DATE_SLACK_DAYS;
  }
  const lag = daysBetween(row?.periodEnd, report.date);
  return lag !== null && lag >= 0 && lag <= REPORT_LAG_DAYS;
}

// The quarterly row an earnings row belongs to: the same report date, else the same fiscal year and quarter
// (two providers can disagree on the day by one) when the dates can belong together: a provider that numbers
// fiscal years differently must not join a report to a quarter a year away. null when there is none.
export function matchQuarter(report, quarterly) {
  const rows = Array.isArray(quarterly) ? quarterly : [];
  if (!report || !rows.length) return null;
  const day = String(report.date || "").slice(0, 10);
  const byDate = day ? rows.find((row) => String(row?.reportDate || "").slice(0, 10) === day) : null;
  if (byDate) return byDate;
  const fiscalYear = figure(report.fiscalYear);
  const fiscalQuarter = figure(report.fiscalQuarter);
  if (fiscalYear === null || fiscalQuarter === null) return null;
  return rows.find((row) => figure(row?.fiscalYear) === fiscalYear && figure(row?.fiscalQuarter) === fiscalQuarter && datesAgree(report, row)) || null;
}

const fiscalLabel = (row) => {
  const fiscalYear = figure(row?.fiscalYear);
  const fiscalQuarter = figure(row?.fiscalQuarter);
  return fiscalYear !== null && fiscalQuarter !== null ? `Q${fiscalQuarter} FY${fiscalYear}` : "";
};

const first = (...values) => {
  for (const value of values) if (figure(value) !== null) return figure(value);
  return null;
};

// One section of the card (EARNINGS or REVENUE): Reported, Estimate, Surprise; for a report still to come only
// the Estimate. A row with no figure is left out.
function cardSection({ key, title, reported, estimate, write, kind, upcoming, gaap }) {
  const rows = [];
  if (!upcoming && reported !== null) rows.push({ label: gaap ? "Reported (GAAP)" : "Reported", value: write(reported) });
  if (estimate !== null) rows.push({ label: "Estimate", value: write(estimate) });
  // A GAAP figure is not what the analysts estimate (theirs is adjusted), so it gets no surprise.
  const gap = upcoming || gaap ? null : surprise(reported, estimate, kind);
  if (gap) rows.push({ label: "Surprise", value: gap.text, direction: gap.direction });
  return rows.length ? { key, title, rows } : null;
}

// The card for one earnings row and (once it has loaded) its quarterly row:
// { upcoming, title, rows: [{ label, value, note?, icon? }], sections: [{ key, title, rows: [{ label, value, direction? }] }] }.
// The earnings row alone is enough to show the numbers at once; the quarter adds the period ending and fills
// figures the earnings providers did not have. ONE rule for both figures, the same as the server's board rows:
// the earnings row's own reported figure first (the estimate beside it is an estimate of THAT figure), the
// quarter's filed figure only when the earnings row has none.
export function earningsCard(report, quarter = null) {
  if (!report) return null;
  const upcoming = report.upcoming === true;
  const timing = timingOf(report, quarter);
  // A date the company has not announced is the app's estimate, a quarter after the last report (2026-11-29).
  const rows = [report.estimated === true
    ? { label: "Date", value: dateLabel(report.date) || String(report.date || ""), note: "Estimated date, not announced yet", icon: "" }
    : { label: "Date", value: dateLabel(report.date) || String(report.date || ""), note: timing.text, icon: timing.icon }];
  const fiscal = String(quarter?.label || "") || fiscalLabel(report);
  const ending = periodLabel(quarter?.periodEnd);
  if (ending) rows.push({ label: "Period ending", value: [ending, fiscal].filter(Boolean).join(" · ") });
  else if (fiscal) rows.push({ label: "Period", value: fiscal });

  const ownEps = figure(report.epsActual);
  const eps = ownEps !== null ? ownEps : figure(quarter?.eps);
  const gaap = ownEps === null && eps !== null && quarter?.epsBasis === "gaap";
  const sections = [
    cardSection({ key: "earnings", title: "EARNINGS", reported: eps, estimate: first(report.epsEstimate, quarter?.epsEstimate), write: epsText, kind: "eps", upcoming, gaap }),
    cardSection({ key: "revenue", title: "REVENUE", reported: first(report.revenueActual, quarter?.revenue), estimate: first(report.revenueEstimate, quarter?.revenueEstimate), write: moneyText, kind: "money", upcoming, gaap: false }),
  ].filter(Boolean);
  return { upcoming, title: upcoming ? "Earnings expected" : "Earnings & Revenue", rows, sections };
}

// The nearest report still to come (null when none is scheduled).
export function nextReport(earnings) {
  const ahead = (Array.isArray(earnings) ? earnings : []).filter((row) => row?.upcoming === true && dayParts(row.date));
  ahead.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  return ahead[0] || null;
}

// "Next earnings: Tue 23 Feb '27 · After market close" ("" when none is scheduled).
export function nextReportLine(earnings) {
  const report = nextReport(earnings);
  if (report?.estimated === true) return `Next earnings: ${dateLabel(report.date)} · estimated date`;
  return report ? `Next earnings: ${[dateLabel(report.date), timingOf(report).text].filter(Boolean).join(" · ")}` : "";
}

// "Q3 '27" for a quarter, the row's own label for anything else.
export function shortLabel(row) {
  const fiscalYear = figure(row?.fiscalYear);
  const fiscalQuarter = figure(row?.fiscalQuarter);
  return fiscalYear !== null && fiscalQuarter !== null ? `Q${fiscalQuarter} '${String(fiscalYear).slice(-2)}` : String(row?.label || "");
}

// The row of period pills: [{ key, label, title, estimate }], in the rows' order (oldest first). A period still
// to come is an estimate and says so in its title.
export function pills(rows, mode = "annual") {
  return (Array.isArray(rows) ? rows : []).map((row, index) => {
    const full = String(row?.label || "") || (mode === "quarterly" ? fiscalLabel(row) : `FY${row?.fiscalYear ?? ""}`);
    const estimate = row?.estimate === true;
    return { key: `${mode}|${full}|${index}`, label: mode === "quarterly" ? shortLabel(row) || full : full, title: estimate ? `${full} (estimate)` : full, estimate };
  });
}

// Which pill is picked first: the latest period that has reported (-1 for no rows).
export function defaultPill(rows) {
  const list = Array.isArray(rows) ? rows : [];
  for (let index = list.length - 1; index >= 0; index -= 1) if (list[index]?.estimate !== true) return index;
  return list.length ? 0 : -1;
}

const analystsNote = (count) => {
  const analysts = figure(count);
  return analysts !== null && analysts > 0 ? `Average of ${analysts} analyst${analysts === 1 ? "" : "s"}` : "";
};

// What a reported period shows when the analysts had no estimate for it: a dash (an en dash, as a figure).
const NO_FIGURE = "\u2013";

// The EPS card and the Revenue card of one period: [{ key, title, rows: [{ label, value, direction?, muted? }], note }].
// The title follows the picked period's own basis ("EPS (GAAP)" for a filed figure: the yearly rows, and the
// older quarters of a list whose recent quarters are adjusted). "Surprise" is a row only when there is one.
// "Thu 18 Feb '27 · After market close" for a quarter still to come; "· estimated date" in place of the time
// when the date is the app's guess, not the company's (2026-11-29 review).
export function expectedLine(row) {
  if (!row?.reportDate) return "";
  const when = row.estimatedDate === true ? "estimated date" : row.timing;
  return [dateLabel(row.reportDate), when].filter(Boolean).join(" · ");
}

export function periodCards(row) {
  if (!row) return [];
  const future = row.estimate === true;
  const gaap = !future && row.epsBasis === "gaap";
  const expected = future ? (row.estimatedDate === true ? expectedLine(row) : dateLabel(row.reportDate)) : "";
  const build = ({ key, title, reported, estimate, write, kind, noSurprise, note }) => {
    const rows = [];
    if (future) {
      rows.push({ label: "Reported", value: "Not reported yet", muted: true });
      rows.push(estimate !== null ? { label: "Estimate", value: write(estimate) } : { label: "Estimate", value: "No estimate yet", muted: true });
      if (expected) rows.push({ label: "Expected report", value: expected });
      return { key, title, rows, note: analystsNote(row.analysts) };
    }
    rows.push(reported !== null ? { label: "Reported", value: write(reported) } : { label: "Reported", value: "Not on file", muted: true });
    rows.push(estimate !== null ? { label: "Estimate", value: write(estimate) } : { label: "Estimate", value: NO_FIGURE, muted: true });
    const gap = noSurprise ? null : surprise(reported, estimate, kind);
    if (gap) rows.push({ label: "Surprise", value: gap.text, direction: gap.direction });
    return { key, title, rows, note };
  };
  return [
    build({
      key: "eps", title: gaap ? "EPS (GAAP)" : "EPS", reported: figure(row.eps), estimate: figure(row.epsEstimate), write: epsText, kind: "eps", noSurprise: gaap,
      note: gaap && figure(row.eps) !== null ? "GAAP earnings from the SEC filing. Analysts estimate adjusted earnings, so the two are not compared." : "",
    }),
    build({ key: "revenue", title: "Revenue", reported: figure(row.revenue), estimate: figure(row.revenueEstimate), write: moneyText, kind: "money", noSurprise: false, note: "" }),
  ];
}

const SERIES_NAMES = { revenue: "Revenue", netIncome: "Net income", netMarginPct: "Net margin", assets: "Assets", liabilities: "Liabilities" };
export const seriesName = (key) => SERIES_NAMES[key] || String(key);

// "Q3 FY2027: Revenue 115.84B · Net income 65.30B · Net margin 56.4%": what a tapped bar stands for.
export function periodValues(row, keys = []) {
  if (!row) return "";
  const parts = [];
  for (const key of keys) {
    const amount = figure(row[key]);
    if (amount === null) continue;
    parts.push(`${seriesName(key)} ${key === "netMarginPct" ? `${amount.toFixed(1)}%` : moneyText(amount)}`);
  }
  const name = String(row.label || "");
  return parts.length ? `${name}: ${parts.join(" · ")}` : name;
}

// Enter or Space on a chart period picks it, as a tap does.
export const isPickKey = (event) => ["Enter", " ", "Spacebar"].includes(event?.key);

const round = (value) => Math.round(value * 100) / 100;

// The smallest "round" step that is at least `raw`: 1, 1.5, 2, 2.5, 3, 4, 5, 6 or 8 times a power of ten. These
// give TradingView's scales (215.94B -> lines at 60B, 120B, 180B, 240B).
const ROUND_STEPS = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
function roundStep(raw) {
  if (!(raw > 0) || !Number.isFinite(raw)) return 1;
  const power = 10 ** Math.floor(Math.log10(raw));
  for (const step of ROUND_STEPS) if (step * power >= raw * (1 - 1e-9)) return step * power;
  return 10 * power;
}
const SCALE_GAPS = 4;

// Where everything in a bar chart goes, in the picture's own units (an SVG viewBox of width x height).
//  - bars: the row fields drawn as bars, side by side per period. They share one scale of round numbers (four
//    even steps from zero to just above the largest figure, as TradingView draws it); a negative figure hangs
//    below the zero line, which lifts off the floor by as many of the same steps as the loss needs.
//  - line: a row field drawn as a line on its OWN scale (net margin %), or none. Its scale puts a whole
//    number on every one of the money scale's lines.
//  - Periods still to come (estimate rows) are left out, and so is a period with no figure at all. A missing
//    figure is skipped, never drawn as zero.
// Returns { width, height, plot: { left, right, top, bottom }, zeroY, groups: [{ key, label, title, row, x, cx,
// width, bars: [{ key, x, y, width, height, value, negative }] }], line: { path, points: [{ x, y, value }] },
// ticks: [{ y, value }] (money, top first), lineTicks: [{ y, value }] (top first) }. Every number is finite.
export function barChart(rows, { bars = [], line = "", mode = "annual", width = 340, height = 200 } = {}) {
  const plot = { left: line ? 36 : 8, right: width - 54, top: 12, bottom: height - 24 };
  const plotWidth = Math.max(plot.right - plot.left, 1);
  const plotHeight = Math.max(plot.bottom - plot.top, 1);
  const periods = (Array.isArray(rows) ? rows : []).filter((row) => row && row.estimate !== true
    && [...bars, line].some((key) => key && figure(row[key]) !== null));

  const amounts = periods.flatMap((row) => bars.map((key) => figure(row[key])).filter((amount) => amount !== null));
  const largest = Math.max(0, ...amounts);
  const lowest = Math.min(0, ...amounts);
  const flatScale = largest === 0 && lowest === 0;
  const step = roundStep((largest - lowest) / SCALE_GAPS);
  const stepsUp = flatScale ? 0 : lowest < 0 ? Math.ceil(largest / step - 1e-9) : SCALE_GAPS;
  const stepsDown = lowest < 0 ? Math.ceil(-lowest / step - 1e-9) : 0;
  const top = stepsUp * step;
  const floor = -stepsDown * step;
  const span = top - floor || 1;
  const yOf = (amount) => plot.top + ((top - amount) / span) * plotHeight;
  const zeroY = top === 0 && floor === 0 ? plot.bottom : yOf(0);

  const slot = plotWidth / Math.max(periods.length, 1);
  const gap = 2;
  const barWidth = Math.max(Math.min(22, (slot * 0.78 - gap * Math.max(bars.length - 1, 0)) / Math.max(bars.length, 1)), 1);
  const cluster = barWidth * bars.length + gap * Math.max(bars.length - 1, 0);

  const groups = periods.map((row, index) => {
    const x = plot.left + slot * index;
    const cx = x + slot / 2;
    const drawn = [];
    bars.forEach((key, place) => {
      const amount = figure(row[key]);
      if (amount === null) return;
      const y = yOf(amount);
      drawn.push({
        key, x: round(cx - cluster / 2 + place * (barWidth + gap)), y: round(amount >= 0 ? y : zeroY), width: round(barWidth),
        height: round(Math.abs(y - zeroY)), value: amount, negative: amount < 0,
      });
    });
    const full = String(row.label || "");
    return {
      key: `${full}|${index}`, label: mode === "quarterly" ? shortLabel(row) : String(row.fiscalYear ?? full), title: full, row,
      x: round(x), cx: round(cx), width: round(slot), bars: drawn,
    };
  });

  // The money scale's lines, top first: every round step from the top down to the lowest one.
  const ticks = [];
  if (flatScale) ticks.push({ y: round(zeroY), value: 0 });
  else for (let place = stepsUp; place >= -stepsDown; place -= 1) ticks.push({ y: round(yOf(place * step)), value: place * step });
  // Where the scale lines are: the money scale's, or five even ones when there is no money figure at all.
  const lines = ticks.length > 1 ? ticks.map((tick) => tick.y) : Array.from({ length: SCALE_GAPS + 1 }, (_, place) => round(plot.top + (plotHeight * place) / SCALE_GAPS));

  // The line's own scale: whole numbers, widened a little until every scale line gets one.
  const linePoints = [];
  const lineTicks = [];
  if (line) {
    const values = periods.map((row) => figure(row[line]));
    const known = values.filter((value) => value !== null);
    if (known.length) {
      const gaps = lines.length - 1;
      let high = Math.ceil(Math.max(...known));
      let low = Math.floor(Math.min(...known));
      if (high === low) { low -= Math.floor(gaps / 2); high = low + gaps; }
      for (let turn = 0; (high - low) % gaps !== 0; turn += 1) { if (turn % 2 === 0) high += 1; else low -= 1; }
      const lineY = (value) => plot.top + ((high - value) / (high - low)) * plotHeight;
      values.forEach((value, index) => { if (value !== null) linePoints.push({ x: groups[index].cx, y: round(lineY(value)), value }); });
      lines.forEach((y, place) => lineTicks.push({ y, value: high - ((high - low) / gaps) * place }));
    }
  }
  const path = linePoints.length > 1 ? linePoints.map((point, index) => `${index ? "L" : "M"}${point.x} ${point.y}`).join(" ") : "";

  return { width, height, plot, zeroY: round(zeroY), groups, line: { path, points: linePoints }, ticks, lineTicks };
}
