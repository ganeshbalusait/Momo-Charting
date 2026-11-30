// Earnings card and the earnings and financials board (2026-11-29): the logic in chartFinancials.js.
import assert from "node:assert/strict";
import test from "node:test";
import {
  barChart, dateLabel, defaultPill, earningsCard, earningsSummaryUrl, epsText, expectedLine, financialsUrl, isPickKey, matchQuarter, moneyText, nextReport, nextReportLine,
  periodCards, periodLabel, periodValues, pills, shortLabel, surprise,
} from "./chartFinancials.js";

const Q3 = {
  label: "Q3 FY2027", fiscalYear: 2027, fiscalQuarter: 3, periodEnd: "2026-10-25", estimate: false, reportDate: "2026-11-17", timingCode: "amc",
  timing: "After market close", revenue: 115844000000, netIncome: 65300000000, netMarginPct: 56.4, eps: 2.68, epsBasis: "adjusted", epsEstimate: 2.49,
  revenueEstimate: 109280400000, epsSurprisePct: 7.63, revenueSurprisePct: 6.01, assets: 250000000000, liabilities: 60000000000, analysts: null,
};
const Q2 = { ...Q3, label: "Q2 FY2027", fiscalQuarter: 2, periodEnd: "2026-07-26", reportDate: "2026-08-26", revenue: 96500000000, netIncome: 52000000000, netMarginPct: 53.9, eps: 2.2, epsEstimate: 2.1 };
const Q4_AHEAD = {
  label: "Q4 FY2027", fiscalYear: 2027, fiscalQuarter: 4, periodEnd: "2027-01-31", estimate: true, reportDate: "2027-02-23", timingCode: "amc", timing: "After market close",
  revenue: null, netIncome: null, netMarginPct: null, eps: null, epsBasis: "", epsEstimate: 2.94, revenueEstimate: 126000000000, epsSurprisePct: null,
  revenueSurprisePct: null, assets: null, liabilities: null, analysts: 41,
};
const REPORT = {
  date: "2026-11-17", timingCode: "amc", timing: "After market close", epsEstimate: 2.49, epsActual: 2.68, revenueEstimate: 109280400000, revenueActual: 115844000000,
  surprisePct: 7.6, upcoming: false, fiscalQuarter: 3, fiscalYear: 2027, revenueSurprisePct: 6.0,
};
const AHEAD = { date: "2027-02-23", timingCode: "amc", timing: "After market close", epsEstimate: 2.94, epsActual: null, revenueEstimate: null, revenueActual: null, surprisePct: null, upcoming: true, fiscalQuarter: null, fiscalYear: null, revenueSurprisePct: null };
const year = (fiscalYear, extra = {}) => ({
  label: `FY${fiscalYear}`, fiscalYear, periodEnd: `${fiscalYear}-01-25`, estimate: false, revenue: fiscalYear * 1e8, netIncome: fiscalYear * 4e7, netMarginPct: 40,
  eps: 4.9, epsBasis: "adjusted", epsEstimate: 4.69, revenueEstimate: null, epsSurprisePct: null, revenueSurprisePct: null, assets: 2e11, liabilities: 5e10, analysts: null, ...extra,
});
const AHEAD_YEAR = year(2028, { estimate: true, revenue: null, netIncome: null, netMarginPct: null, eps: null, epsBasis: "", epsEstimate: 11.2, revenueEstimate: 590000000000, assets: null, liabilities: null, analysts: 35 });

test("the two requests name the ticker and the report date safely", () => {
  assert.equal(financialsUrl(" nvda "), "/api/chart-financials?symbol=NVDA");
  assert.equal(financialsUrl("$SPX"), "/api/chart-financials?symbol=%24SPX");
  assert.equal(financialsUrl(""), "");
  assert.equal(earningsSummaryUrl("nvda", "2026-11-17"), "/api/ai/earnings-summary?symbol=NVDA&date=2026-11-17");
  assert.equal(earningsSummaryUrl("NVDA", ""), "");
  assert.equal(earningsSummaryUrl("NVDA", "17 Nov"), "", "only a calendar day is sent");
  assert.equal(earningsSummaryUrl("", "2026-11-17"), "");
});

test("money reads the way TradingView writes it, and a missing figure is blank", () => {
  assert.equal(moneyText(115844000000), "115.84B");
  assert.equal(moneyText(1260000000), "1.26B");
  assert.equal(moneyText(404600000), "404.6M");
  assert.equal(moneyText(2500000000000), "2.50T");
  assert.equal(moneyText(12300), "12.3K");
  assert.equal(moneyText(-1260000000), "-1.26B");
  assert.equal(moneyText(0), "0");
  for (const missing of [null, undefined, "", "abc", NaN]) assert.equal(moneyText(missing), "");
  assert.equal(epsText(2.675), "2.67");
  assert.equal(epsText(2.68), "2.68");
  assert.equal(epsText(-0.5), "-0.50");
  assert.equal(epsText(null), "");
});

test("the surprise is the gap and its percent of the estimate, green up and red down", () => {
  assert.deepEqual(surprise(2.68, 2.49), { text: "0.19 (7.63%)", pct: 7.63, direction: "up" });
  assert.deepEqual(surprise(2.38, 2.5), { text: "-0.12 (-4.80%)", pct: -4.8, direction: "down" });
  assert.deepEqual(surprise(115844000000, 109280400000, "money"), { text: "6.56B (6.01%)", pct: 6.01, direction: "up" });
  assert.equal(surprise(109000000000, 109404600000, "money").text, "-404.6M (-0.37%)");
  // A loss that was smaller than expected is a beat: the percent is against the size of the estimate.
  assert.deepEqual(surprise(-0.1, -0.2), { text: "0.10 (50.00%)", pct: 50, direction: "up" });
  assert.equal(surprise(2.5, 2.5).direction, "flat");
  assert.equal(surprise(2.68, null), null);
  assert.equal(surprise(null, 2.49), null);
  assert.equal(surprise(2.68, 0), null, "no percent of a zero estimate");
  assert.equal(surprise("", ""), null);
});

test("dates read as Tue 17 Nov '26 and a period as Oct '26", () => {
  assert.equal(dateLabel("2026-11-17"), "Tue 17 Nov '26");
  assert.equal(dateLabel("2027-02-23"), "Tue 23 Feb '27");
  assert.equal(dateLabel(""), "");
  assert.equal(dateLabel("soon"), "");
  assert.equal(periodLabel("2026-10-25"), "Oct '26");
  assert.equal(periodLabel(null), "");
});

test("an earnings row finds its quarter by report date, else by fiscal year and quarter", () => {
  const quarterly = [Q2, Q3, Q4_AHEAD];
  assert.equal(matchQuarter(REPORT, quarterly), Q3);
  assert.equal(matchQuarter({ ...REPORT, date: "2026-11-18" }, quarterly), Q3, "the providers disagree on the day by one: the fiscal quarter decides");
  assert.equal(matchQuarter(AHEAD, quarterly), Q4_AHEAD);
  assert.equal(matchQuarter({ date: "2025-01-01", fiscalQuarter: null, fiscalYear: null }, quarterly), null);
  assert.equal(matchQuarter(REPORT, null), null);
  assert.equal(matchQuarter(null, quarterly), null);
});

test("the card of a past report has TradingView's rows", () => {
  const card = earningsCard(REPORT, Q3);
  assert.equal(card.upcoming, false);
  assert.equal(card.title, "Earnings & Revenue");
  assert.deepEqual(card.rows, [
    { label: "Date", value: "Tue 17 Nov '26", note: "After market close", icon: "moon" },
    { label: "Period ending", value: "Oct '26 · Q3 FY2027" },
  ]);
  assert.deepEqual(card.sections, [
    { key: "earnings", title: "EARNINGS", rows: [{ label: "Reported", value: "2.68" }, { label: "Estimate", value: "2.49" }, { label: "Surprise", value: "0.19 (7.63%)", direction: "up" }] },
    { key: "revenue", title: "REVENUE", rows: [{ label: "Reported", value: "115.84B" }, { label: "Estimate", value: "109.28B" }, { label: "Surprise", value: "6.56B (6.01%)", direction: "up" }] },
  ]);
});

test("the card shows at once from the earnings row alone, and fills gaps from the quarter when it arrives", () => {
  const alone = earningsCard(REPORT, null);
  assert.deepEqual(alone.rows.map((row) => row.label), ["Date", "Period"]);
  assert.equal(alone.rows[1].value, "Q3 FY2027");
  assert.equal(earningsCard({ ...REPORT, fiscalQuarter: null, fiscalYear: null }, null).rows.length, 1, "no period row until it is known");
  // The earnings row has no revenue: the quarter's SEC figure fills in.
  const filled = earningsCard({ ...REPORT, revenueActual: null, revenueEstimate: null }, Q3);
  assert.deepEqual(filled.sections[1].rows.map((row) => row.value), ["115.84B", "109.28B", "6.56B (6.01%)"]);
  // Only a GAAP figure for EPS: it is labelled, and never compared with the analysts' adjusted estimate.
  const gaap = earningsCard({ ...REPORT, epsActual: null, epsEstimate: null }, { ...Q3, eps: 2.61, epsBasis: "gaap", epsEstimate: 2.49 });
  assert.deepEqual(gaap.sections[0].rows, [{ label: "Reported (GAAP)", value: "2.61" }, { label: "Estimate", value: "2.49" }]);
  // A miss is red.
  assert.deepEqual(earningsCard({ ...REPORT, epsActual: 2.38, epsEstimate: 2.5 }, null).sections[0].rows[2], { label: "Surprise", value: "-0.12 (-4.80%)", direction: "down" });
  // Nothing known: no empty sections.
  assert.deepEqual(earningsCard({ date: "2026-11-17", timingCode: "bmo", timing: "Before market open", upcoming: false }, null).sections, []);
  assert.equal(earningsCard({ date: "2026-11-17", timingCode: "bmo", timing: "Before market open" }, null).rows[0].icon, "sun");
  assert.equal(earningsCard({ date: "2026-11-17", timingCode: "tbd", timing: "Time not confirmed" }, null).rows[0].icon, "");
  assert.equal(earningsCard(null, null), null);
});

test("the card of a report still to come shows only the estimates", () => {
  const card = earningsCard(AHEAD, Q4_AHEAD);
  assert.equal(card.upcoming, true);
  assert.equal(card.title, "Earnings expected");
  assert.deepEqual(card.rows, [
    { label: "Date", value: "Tue 23 Feb '27", note: "After market close", icon: "moon" },
    { label: "Period ending", value: "Jan '27 · Q4 FY2027" },
  ]);
  assert.deepEqual(card.sections, [
    { key: "earnings", title: "EARNINGS", rows: [{ label: "Estimate", value: "2.94" }] },
    { key: "revenue", title: "REVENUE", rows: [{ label: "Estimate", value: "126.00B" }] },
  ]);
  // Even if a provider leaks a figure early, an upcoming report shows no "Reported" row.
  assert.deepEqual(earningsCard({ ...AHEAD, epsActual: 3 }, null).sections, [{ key: "earnings", title: "EARNINGS", rows: [{ label: "Estimate", value: "2.94" }] }]);
});

test("the next report is the nearest one still to come", () => {
  const rows = [REPORT, { ...AHEAD, date: "2027-05-25" }, AHEAD];
  assert.equal(nextReport(rows), AHEAD);
  assert.equal(nextReport([REPORT]), null);
  assert.equal(nextReport(null), null);
  assert.equal(nextReportLine(rows), "Next earnings: Tue 23 Feb '27 · After market close");
  assert.equal(nextReportLine([{ date: "2027-02-23", upcoming: true, timingCode: "tbd", timing: "" }]), "Next earnings: Tue 23 Feb '27");
  assert.equal(nextReportLine([REPORT]), "");
});

test("the pills: fiscal years, short quarter names, and the ones still to come marked as estimates", () => {
  const annual = [year(2025), year(2026), year(2027), AHEAD_YEAR];
  assert.deepEqual(pills(annual, "annual").map((pill) => [pill.label, pill.title, pill.estimate]), [
    ["FY2025", "FY2025", false], ["FY2026", "FY2026", false], ["FY2027", "FY2027", false], ["FY2028", "FY2028 (estimate)", true],
  ]);
  assert.deepEqual(pills([Q2, Q3, Q4_AHEAD], "quarterly").map((pill) => [pill.label, pill.title, pill.estimate]), [
    ["Q2 '27", "Q2 FY2027", false], ["Q3 '27", "Q3 FY2027", false], ["Q4 '27", "Q4 FY2027 (estimate)", true],
  ]);
  assert.equal(shortLabel({ label: "Q1 FY2026", fiscalYear: 2026, fiscalQuarter: 1 }), "Q1 '26");
  assert.equal(shortLabel({ label: "Sep 2026" }), "Sep 2026", "a row with no fiscal quarter keeps its own label");
  assert.equal(new Set(pills([Q2, Q3, Q4_AHEAD], "quarterly").map((pill) => pill.key)).size, 3);
  assert.deepEqual(pills(null, "annual"), []);
});

test("the pill picked first is the latest period that has reported", () => {
  assert.equal(defaultPill([year(2025), year(2026), year(2027), AHEAD_YEAR]), 2);
  assert.equal(defaultPill([Q2, Q3, Q4_AHEAD]), 1);
  assert.equal(defaultPill([Q4_AHEAD]), 0, "only estimates: the first of them");
  assert.equal(defaultPill([]), -1);
  assert.equal(defaultPill(null), -1);
});

test("the EPS and Revenue cards of a reported period", () => {
  const cards = periodCards({ ...year(2026), eps: 4.77, epsEstimate: 4.69, revenue: 215938000000, revenueEstimate: 213660000000 });
  assert.deepEqual(cards, [
    { key: "eps", title: "EPS", rows: [{ label: "Reported", value: "4.77" }, { label: "Estimate", value: "4.69" }, { label: "Surprise", value: "0.08 (1.71%)", direction: "up" }], note: "" },
    { key: "revenue", title: "Revenue", rows: [{ label: "Reported", value: "215.94B" }, { label: "Estimate", value: "213.66B" }, { label: "Surprise", value: "2.28B (1.07%)", direction: "up" }], note: "" },
  ]);
});

test("a GAAP figure is named and is not compared with the analysts' estimate", () => {
  const [eps, revenue] = periodCards({ ...year(2026), eps: 4.9, epsBasis: "gaap", epsEstimate: 4.69, revenueEstimate: null });
  assert.equal(eps.title, "EPS (GAAP)");
  // Ruling 2026-11-29: "Surprise" only when there is one (no "Not comparable" row), and a missing estimate is a dash.
  assert.deepEqual(eps.rows, [{ label: "Reported", value: "4.90" }, { label: "Estimate", value: "4.69" }]);
  assert.match(eps.note, /GAAP/);
  assert.deepEqual(revenue.rows, [{ label: "Reported", value: "202.60B" }, { label: "Estimate", value: "\u2013", muted: true }]);
});

// What the server sends since the review: yearly rows are "gaap" with no epsSurprisePct, and one quarterly list
// can hold older "gaap" quarters beside recent "adjusted" ones. Shaped like the real NVDA / LITE rows.
test("each period names its own EPS basis, and Surprise is there only when there is one", () => {
  const quarterly = [
    { ...Q2, label: "Q1 FY2026", fiscalYear: 2026, fiscalQuarter: 1, eps: 0.76, epsBasis: "gaap", epsEstimate: null, revenueEstimate: null, epsSurprisePct: null, revenueSurprisePct: null },
    { ...Q2, label: "Q4 FY2026", fiscalYear: 2026, fiscalQuarter: 4, eps: 1.62, epsBasis: "adjusted", epsEstimate: 1.54, revenue: 68127000000, revenueEstimate: 66126000000 },
    Q3,
  ];
  const cards = quarterly.map((row) => periodCards(row));
  assert.deepEqual(cards.map(([eps]) => eps.title), ["EPS (GAAP)", "EPS", "EPS"]);
  assert.deepEqual(cards[0][0].rows, [{ label: "Reported", value: "0.76" }, { label: "Estimate", value: "\u2013", muted: true }]);
  assert.deepEqual(cards[0][1].rows, [{ label: "Reported", value: "96.50B" }, { label: "Estimate", value: "\u2013", muted: true }]);
  assert.deepEqual(cards[1][0].rows.map((row) => row.label), ["Reported", "Estimate", "Surprise"]);
  assert.equal(cards[1][0].note, "");
  // A yearly row as the server now sends it: no epsSurprisePct key at all.
  const { epsSurprisePct: _dropped, ...filedYear } = year(2026, { eps: 4.9, epsBasis: "gaap", epsEstimate: 4.69, revenue: 215938000000, revenueEstimate: 213656000000 });
  const [yearEps, yearRevenue] = periodCards(filedYear);
  assert.equal(yearEps.title, "EPS (GAAP)");
  assert.deepEqual(yearEps.rows.map((row) => row.label), ["Reported", "Estimate"]);
  assert.deepEqual(yearRevenue.rows.map((row) => row.label), ["Reported", "Estimate", "Surprise"], "revenue is still compared");
  // Nothing a trader reads is ever "undefined", "null", "NaN", an em dash or an empty row.
  for (const row of [...quarterly, filedYear, { label: "FY2020", fiscalYear: 2020, estimate: false }, Q4_AHEAD, AHEAD_YEAR]) {
    for (const card of periodCards(row)) {
      assert.doesNotMatch(card.title + card.note, /undefined|null|NaN/);
      for (const line of card.rows) {
        assert.ok(line.label && line.value, JSON.stringify(line));
        assert.doesNotMatch(`${line.label}${line.value}`, /undefined|null|NaN|\u2014/);
      }
    }
  }
  // The card on the chart: a GAAP figure taken from the quarter is named, with no Surprise row.
  const gaapCard = earningsCard({ ...REPORT, epsActual: null }, { ...Q3, eps: 2.61, epsBasis: "gaap" });
  assert.deepEqual(gaapCard.sections[0].rows, [{ label: "Reported (GAAP)", value: "2.61" }, { label: "Estimate", value: "2.49" }]);
});

// Review finding (numbers, COST Q4 FY2026, report 2026-09-24): the earnings row says revenue 93.873B against an
// estimate of 94.967B (a miss); the SEC-derived quarter says 95.723B (a beat). Ruling: one rule everywhere, the
// earnings row's own figure first (the estimate is for that figure), the quarter's only when the row has none.
test("the card takes revenue and EPS from the earnings row first, the quarter only fills a gap", () => {
  const report = { date: "2026-09-24", timingCode: "amc", timing: "After market close", epsEstimate: 5.8, epsActual: 5.87, revenueEstimate: 94967000000, revenueActual: 93873000000, upcoming: false, fiscalQuarter: 4, fiscalYear: 2026 };
  const quarter = { label: "Q4 FY2026", fiscalYear: 2026, fiscalQuarter: 4, periodEnd: "2026-08-30", estimate: false, reportDate: "2026-09-24", revenue: 95723000000, eps: 5.82, epsBasis: "gaap", epsEstimate: 5.8, revenueEstimate: 94967000000 };
  const card = earningsCard(report, quarter);
  assert.deepEqual(card.sections[1].rows, [{ label: "Reported", value: "93.87B" }, { label: "Estimate", value: "94.97B" }, { label: "Surprise", value: "-1.09B (-1.15%)", direction: "down" }]);
  assert.deepEqual(card.sections[0].rows, [{ label: "Reported", value: "5.87" }, { label: "Estimate", value: "5.80" }, { label: "Surprise", value: "0.07 (1.21%)", direction: "up" }]);
  // The earnings row has neither: the quarter's figures show, EPS named as GAAP.
  const filled = earningsCard({ ...report, revenueActual: null, epsActual: null }, quarter);
  assert.equal(filled.sections[1].rows[0].value, "95.72B");
  assert.deepEqual(filled.sections[0].rows[0], { label: "Reported (GAAP)", value: "5.82" });
});

// Review finding (screen): matchQuarter({date:'2025-10-14', fiscalYear:2026, fiscalQuarter:3}, ...) returned the
// quarter that ended 2026-09-30, eleven months AFTER the report. The server's own join allows 0 to 130 days.
test("the fiscal-label match is refused when the dates cannot belong together", () => {
  const far = { label: "Q3 FY2026", fiscalYear: 2026, fiscalQuarter: 3, periodEnd: "2026-09-30", estimate: false, reportDate: "2026-10-13" };
  assert.equal(matchQuarter({ date: "2025-10-14", fiscalYear: 2026, fiscalQuarter: 3 }, [far]), null, "a report eleven months before the quarter ended");
  assert.equal(matchQuarter({ date: "2026-10-14", fiscalYear: 2026, fiscalQuarter: 3 }, [far]), far, "one day apart, 14 days after the quarter ended");
  assert.equal(matchQuarter({ date: "2026-09-30", fiscalYear: 2026, fiscalQuarter: 3 }, [far]), far, "0 days is allowed");
  assert.equal(matchQuarter({ date: "2027-02-07", fiscalYear: 2026, fiscalQuarter: 3 }, [far]), far, "130 days is allowed");
  assert.equal(matchQuarter({ date: "2027-02-08", fiscalYear: 2026, fiscalQuarter: 3 }, [far]), null, "131 days is not");
  assert.equal(matchQuarter({ date: "2026-09-29", fiscalYear: 2026, fiscalQuarter: 3 }, [far]), null, "a report cannot come before the quarter ends");
  assert.equal(matchQuarter({ date: "2026-10-14", fiscalYear: 2026, fiscalQuarter: 3 }, [{ ...far, periodEnd: null }]), null, "no period end: it cannot be checked");
  // A period still to come: its expected report date decides (two providers dating the same report days apart).
  const ahead = { date: "2027-02-25", upcoming: true, fiscalYear: 2027, fiscalQuarter: 4 };
  assert.equal(matchQuarter(ahead, [Q4_AHEAD]), Q4_AHEAD, "two days from the row's expected date");
  assert.equal(matchQuarter({ ...ahead, date: "2027-03-20" }, [Q4_AHEAD]), Q4_AHEAD, "25 days is allowed");
  assert.equal(matchQuarter({ ...ahead, date: "2027-03-21" }, [Q4_AHEAD]), null, "26 days is not");
  assert.equal(matchQuarter({ ...ahead, date: "2026-02-25" }, [Q4_AHEAD]), null, "a year away");
  const undated = { ...Q4_AHEAD, reportDate: null };
  assert.equal(matchQuarter({ ...ahead, date: "2026-02-25" }, [undated]), undated, "an estimate row with no date yet is taken on its label");
});

// Review finding (screen): moneyText(999_999_999) -> "1000.0M", moneyText(999_960) -> "1000.0K",
// moneyText(-999_999_999_999) -> "-1000.00B".
test("money picks its unit after rounding", () => {
  assert.equal(moneyText(999_999_999), "1.00B");
  assert.equal(moneyText(999_960), "1.0M");
  assert.equal(moneyText(-999_999_999_999), "-1.00T");
  assert.equal(moneyText(999_949_999), "999.9M");
  assert.equal(moneyText(999.96), "1.0K");
  assert.equal(moneyText(999.4), "999");
  assert.equal(moneyText(999_994_999_999), "999.99B");
  assert.equal(moneyText(-999_960), "-1.0M");
});

test("Enter and Space pick a period from the keyboard, nothing else does", () => {
  for (const key of ["Enter", " ", "Spacebar"]) assert.equal(isPickKey({ key }), true, key);
  for (const key of ["Tab", "Escape", "a", "ArrowRight", ""]) assert.equal(isPickKey({ key }), false, key);
  assert.equal(isPickKey(null), false);
});

test("a period still to come shows its estimate, when it is expected, and that it has not reported", () => {
  const [eps, revenue] = periodCards(Q4_AHEAD);
  assert.deepEqual(eps.rows, [{ label: "Reported", value: "Not reported yet", muted: true }, { label: "Estimate", value: "2.94" }, { label: "Expected report", value: "Tue 23 Feb '27" }]);
  assert.equal(eps.note, "Average of 41 analysts");
  assert.deepEqual(revenue.rows, [{ label: "Reported", value: "Not reported yet", muted: true }, { label: "Estimate", value: "126.00B" }, { label: "Expected report", value: "Tue 23 Feb '27" }]);
  const [yearEps] = periodCards(AHEAD_YEAR);
  assert.deepEqual(yearEps.rows, [{ label: "Reported", value: "Not reported yet", muted: true }, { label: "Estimate", value: "11.20" }], "a fiscal year has no report date");
  assert.equal(periodCards({ ...AHEAD_YEAR, epsEstimate: null, analysts: null })[0].rows[1].value, "No estimate yet");
  assert.deepEqual(periodCards(null), []);
});

const finiteEverywhere = (chart) => {
  const numbers = [chart.zeroY, ...chart.ticks.map((tick) => tick.y), ...chart.lineTicks.map((tick) => tick.y)];
  for (const group of chart.groups) {
    numbers.push(group.x, group.cx, group.width);
    for (const bar of group.bars) numbers.push(bar.x, bar.y, bar.width, bar.height);
  }
  for (const point of chart.line.points) numbers.push(point.x, point.y);
  assert.ok(numbers.every(Number.isFinite), `a chart number is not finite: ${JSON.stringify(numbers)}`);
  assert.doesNotMatch(chart.line.path, /NaN|undefined|Infinity/);
};

test("the income chart: bars scaled to the largest figure, the margin line on its own scale, estimates left out", () => {
  const rows = [
    year(2024, { revenue: 60e9, netIncome: 30e9, netMarginPct: 50 }), year(2025, { revenue: 130e9, netIncome: 73e9, netMarginPct: 56 }),
    year(2026, { revenue: 216e9, netIncome: 120e9, netMarginPct: 55.6 }), AHEAD_YEAR,
  ];
  const chart = barChart(rows, { bars: ["revenue", "netIncome"], line: "netMarginPct", mode: "annual", width: 340, height: 200 });
  finiteEverywhere(chart);
  assert.deepEqual(chart.groups.map((group) => group.label), ["2024", "2025", "2026"], "the estimate year is not drawn");
  assert.deepEqual(chart.groups.map((group) => group.bars.length), [2, 2, 2]);
  const tallest = chart.groups[2].bars[0];
  assert.equal(tallest.key, "revenue");
  // TradingView's scale: round steps (216B sits under a 240B line), not the largest figure itself.
  const plotHeight = chart.plot.bottom - chart.plot.top;
  assert.ok(Math.abs(tallest.height - plotHeight * (216 / 240)) < 0.02, "the largest bar is drawn against the round top of the scale");
  assert.ok(Math.abs(tallest.y + tallest.height - chart.zeroY) < 0.01, "bars stand on the zero line");
  assert.ok(Math.abs(chart.zeroY - chart.plot.bottom) < 0.01, "with no losses the zero line is the floor");
  const half = chart.groups[2].bars[1];
  assert.ok(Math.abs(half.height / tallest.height - 120 / 216) < 0.001, "bars are in proportion");
  // Everything stays inside the picture.
  for (const group of chart.groups) for (const bar of group.bars) assert.ok(bar.x >= chart.plot.left - 0.01 && bar.x + bar.width <= chart.plot.right + 0.01);
  // The line: one point per year, highest margin highest on the page, inside the plot.
  assert.equal(chart.line.points.length, 3);
  assert.ok(chart.line.points[1].y < chart.line.points[0].y);
  for (const point of chart.line.points) assert.ok(point.y >= chart.plot.top - 0.01 && point.y <= chart.plot.bottom + 0.01);
  assert.match(chart.line.path, /^M[\d. ]+( L[\d. ]+){2}$/);
  assert.deepEqual(chart.ticks.map((tick) => tick.value), [240e9, 180e9, 120e9, 60e9, 0], "TradingView's 240 / 180 / 120 / 60 / 0");
  assert.ok(Math.abs(chart.ticks[0].y - chart.plot.top) < 0.01 && Math.abs(chart.ticks[4].y - chart.plot.bottom) < 0.01);
  // The margin's own scale has a whole-number label on every scale line, as TradingView's left axis does.
  assert.deepEqual(chart.lineTicks.map((tick) => tick.value), [57, 55, 53, 51, 49]);
  assert.deepEqual(chart.lineTicks.map((tick) => tick.y), chart.ticks.map((tick) => tick.y));
});

test("the scale lines are round numbers, evenly spaced, whatever the size of the figures", () => {
  const tops = [[215.938e9, 240e9, 60e9], [206.803e9, 240e9, 60e9], [3.014e9, 3.2e9, 0.8e9], [1.263e9, 1.6e9, 0.4e9], [404.6e6, 600e6, 150e6], [100e9, 100e9, 25e9], [57.006e9, 60e9, 15e9]];
  for (const [largest, top, step] of tops) {
    const chart = barChart([year(2026, { assets: largest, liabilities: largest / 4 })], { bars: ["assets", "liabilities"] });
    finiteEverywhere(chart);
    assert.deepEqual(chart.ticks.map((tick) => Math.round(tick.value)), [top, top - step, top - 2 * step, top - 3 * step, 0].map(Math.round), `scale for ${largest}`);
    const gaps = chart.ticks.slice(1).map((tick, index) => tick.y - chart.ticks[index].y);
    assert.ok(gaps.every((gap) => Math.abs(gap - gaps[0]) < 0.02 && gap >= 11), `evenly spaced and not touching: ${gaps}`);
  }
  // A flat margin still gets a scale of whole numbers around it.
  const flat = barChart([year(2025, { netMarginPct: 40 }), year(2026, { netMarginPct: 40 })], { bars: ["revenue"], line: "netMarginPct" });
  assert.deepEqual(flat.lineTicks.map((tick) => tick.value), [42, 41, 40, 39, 38]);
  // Only a margin and no money figures: the margin keeps five scale lines of its own.
  const lineOnly = barChart([year(2025, { revenue: null, netIncome: null, netMarginPct: 10 }), year(2026, { revenue: null, netIncome: null, netMarginPct: 30 })], { bars: ["revenue", "netIncome"], line: "netMarginPct" });
  finiteEverywhere(lineOnly);
  assert.deepEqual(lineOnly.lineTicks.map((tick) => tick.value), [30, 25, 20, 15, 10]);
});

test("a loss is drawn below the zero line", () => {
  const rows = [year(2025, { revenue: 100e9, netIncome: -50e9, netMarginPct: -50 }), year(2026, { revenue: 80e9, netIncome: 20e9, netMarginPct: 25 })];
  const chart = barChart(rows, { bars: ["revenue", "netIncome"], line: "netMarginPct", mode: "annual" });
  finiteEverywhere(chart);
  const loss = chart.groups[0].bars[1];
  assert.equal(loss.negative, true);
  assert.ok(Math.abs(loss.y - chart.zeroY) < 0.01, "a loss hangs from the zero line");
  assert.ok(loss.height > 0 && loss.y + loss.height <= chart.plot.bottom + 0.01);
  assert.ok(chart.zeroY < chart.plot.bottom, "the zero line lifts to make room");
  assert.equal(chart.groups[0].bars[0].negative, false);
  assert.deepEqual(chart.ticks.map((tick) => tick.value), [120e9, 80e9, 40e9, 0, -40e9, -80e9], "the round scale carries on below zero far enough to hold the loss");
  assert.deepEqual(chart.lineTicks.map((tick) => tick.value), [25, 10, -5, -20, -35, -50]);
  // A small loss beside large revenue: its bar is drawn, and the scale gets one round line below zero (the
  // lines are evenly spaced, so its number never sits on top of the "0").
  const small = barChart([year(2025, { revenue: 100e9, netIncome: -2e9 })], { bars: ["revenue", "netIncome"], mode: "annual" });
  assert.deepEqual(small.ticks.map((tick) => tick.value), [120e9, 90e9, 60e9, 30e9, 0, -30e9]);
  assert.equal(small.groups[0].bars[1].negative, true);
  for (let index = 1; index < chart.ticks.length; index += 1) assert.ok(chart.ticks[index].y - chart.ticks[index - 1].y >= 11, "scale labels do not touch");
});

test("missing figures are skipped, never drawn as zero or NaN", () => {
  const rows = [
    year(2024, { revenue: null, netIncome: null, netMarginPct: null }),            // nothing: no group at all
    year(2025, { revenue: 100e9, netIncome: null, netMarginPct: undefined }),      // one bar, no line point
    year(2026, { revenue: "x", netIncome: 20e9, netMarginPct: 20 }),
  ];
  const chart = barChart(rows, { bars: ["revenue", "netIncome"], line: "netMarginPct", mode: "annual" });
  finiteEverywhere(chart);
  assert.deepEqual(chart.groups.map((group) => [group.label, group.bars.map((bar) => bar.key)]), [["2025", ["revenue"]], ["2026", ["netIncome"]]]);
  assert.equal(chart.line.points.length, 1);
  assert.equal(chart.line.path, "", "one point is a dot, not a line");
  // Nothing at all, or only zeros: an empty but well-formed chart.
  for (const empty of [[], null, [AHEAD_YEAR], [year(2025, { revenue: 0, netIncome: 0, netMarginPct: 0 })]]) finiteEverywhere(barChart(empty, { bars: ["revenue", "netIncome"], line: "netMarginPct" }));
  assert.equal(barChart([], { bars: ["assets", "liabilities"] }).groups.length, 0);
  assert.equal(barChart([year(2025, { netMarginPct: 40 }), year(2026, { netMarginPct: 40 })], { bars: ["revenue"], line: "netMarginPct" }).line.points.every((point) => Number.isFinite(point.y)), true, "a flat margin still has a place");
});

test("the balance sheet chart follows the quarterly switch and has no line", () => {
  const chart = barChart([Q2, Q3, Q4_AHEAD], { bars: ["assets", "liabilities"], mode: "quarterly", width: 340, height: 180 });
  finiteEverywhere(chart);
  assert.deepEqual(chart.groups.map((group) => [group.label, group.title]), [["Q2 '27", "Q2 FY2027"], ["Q3 '27", "Q3 FY2027"]]);
  assert.equal(chart.line.points.length, 0);
  assert.deepEqual(chart.lineTicks, []);
  assert.equal(chart.groups[0].bars.length + chart.groups[1].bars.length, 4);
});

test("the figures of a tapped bar, in words", () => {
  assert.equal(periodValues(Q3, ["revenue", "netIncome", "netMarginPct"]), "Q3 FY2027: Revenue 115.84B · Net income 65.30B · Net margin 56.4%");
  assert.equal(periodValues(Q3, ["assets", "liabilities"]), "Q3 FY2027: Assets 250.00B · Liabilities 60.00B");
  assert.equal(periodValues({ ...Q3, netIncome: null, netMarginPct: null }, ["revenue", "netIncome", "netMarginPct"]), "Q3 FY2027: Revenue 115.84B");
  assert.equal(periodValues(null, ["revenue"]), "");
});

test("on the board, a quarter whose report date is the app's guess says so (2026-11-29 review)", () => {
  const quarter = { label: "Q4 FY2026", estimate: true, estimatedDate: true, reportDate: "2027-02-18", timing: "Time not confirmed", epsEstimate: null, revenueEstimate: null };
  const [eps] = periodCards(quarter);
  assert.deepEqual(eps.rows.find((row) => row.label === "Expected report"), { label: "Expected report", value: `${dateLabel("2027-02-18")} · estimated date` });
  assert.equal(expectedLine(quarter), `${dateLabel("2027-02-18")} · estimated date`);
  assert.equal(expectedLine({ ...quarter, estimatedDate: false, timing: "After market close" }), `${dateLabel("2027-02-18")} · After market close`);
});

test("an estimated next report says it is estimated (2026-11-29: Ganesh chose 'Yes, marked estimated')", () => {
  const report = { date: "2027-02-18", timingCode: "tbd", timing: "Time not confirmed", upcoming: true, estimated: true };
  const card = earningsCard(report);
  assert.equal(card.title, "Earnings expected");
  assert.equal(card.rows[0].note, "Estimated date, not announced yet");
  assert.equal(nextReportLine([report]), `Next earnings: ${dateLabel("2027-02-18")} · estimated date`);
});
