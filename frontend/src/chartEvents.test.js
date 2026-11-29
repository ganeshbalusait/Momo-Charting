// Chart news and earnings icons (2026-11-28): which candle each icon sits under.
import assert from "node:assert/strict";
import test from "node:test";
import {
  businessDaysAfter, chartEventMarkers, easternDay, earningsCardLines, eventsUrl, headlineGroups, headlineList, headlineStamp, logoUrl, moodLine,
  netTone, nextEarnings, toneCounts, toneLabel, uncrowded,
} from "./chartEvents.js";

// A clock time in New York as epoch seconds (November: UTC-5; July: UTC-4).
const et = (text) => Math.floor(new Date(`${text}${text.slice(5, 7) === "07" ? "-04:00" : "-05:00"}`).getTime() / 1000);
const utcDay = (day) => Math.floor(Date.parse(`${day}T00:00:00Z`) / 1000);
const dailyBars = ["2026-11-16", "2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20", "2026-11-23", "2026-11-24", "2026-11-25", "2026-11-27"]
  .map((day) => ({ time: utcDay(day), open: 1 }));
const news = (headline, at, source = "Benzinga") => ({ headline, url: `https://x/${headline}`, source, publishedAt: new Date(et(at) * 1000).toISOString() });

test("the day of a headline is read in New York time", () => {
  assert.equal(easternDay("2026-11-28T02:30:00Z"), "2026-11-27", "9:30 PM ET on the 27th");
  assert.equal(easternDay("2026-07-10T03:59:00Z"), "2026-07-09");
  assert.equal(easternDay("not a date"), "");
});

test("on a daily chart a day's headlines share one icon under that day's candle", () => {
  const markers = chartEventMarkers({
    news: [news("A", "2026-11-24T08:00:00"), news("B", "2026-11-24T19:30:00"), news("C", "2026-11-20T10:00:00")],
    bars: dailyBars, timeframe: "D",
  });
  assert.deepEqual(markers.map((m) => [m.kind, m.time, m.count]), [
    ["news", utcDay("2026-11-20"), 1], ["news", utcDay("2026-11-24"), 2],
  ]);
  assert.deepEqual(markers[1].days, ["2026-11-24"]);
});

test("weekend and holiday headlines sit under the last candle before them", () => {
  const markers = chartEventMarkers({
    news: [news("Sat", "2026-11-28T11:00:00"), news("Thanksgiving", "2026-11-26T12:00:00"), news("Fri", "2026-11-27T10:00:00")],
    bars: dailyBars, timeframe: "D",
  });
  assert.deepEqual(markers.map((m) => [m.time, m.count]), [[utcDay("2026-11-25"), 1], [utcDay("2026-11-27"), 2]]);
  assert.deepEqual(markers[1].days, ["2026-11-27", "2026-11-28"]);
});

test("headlines older than the first candle get no icon", () => {
  const markers = chartEventMarkers({ news: [news("Old", "2026-11-02T10:00:00")], bars: dailyBars, timeframe: "D" });
  assert.deepEqual(markers, []);
});

test("a past earnings report sits under its day; the next one sits ahead of the last candle on a daily chart", () => {
  const earnings = [
    { date: "2026-08-26", timingCode: "amc", upcoming: false },
    { date: "2026-11-17", timingCode: "amc", upcoming: false, epsActual: 2.68 },
    { date: "2026-12-02", timingCode: "amc", upcoming: true },
  ];
  const markers = chartEventMarkers({ earnings, bars: dailyBars, timeframe: "D" });
  assert.deepEqual(markers.map((m) => [m.kind, m.time, m.barsAhead]), [
    ["earnings", utcDay("2026-11-17"), 0],
    // Nov 30, Dec 1, Dec 2: three trading days after Friday the 27th.
    ["earnings", utcDay("2026-11-27"), 3],
  ]);
  assert.equal(markers[1].upcoming, true);
  // Intraday charts have no room ahead worth mapping: only reports with a candle get an icon.
  const fiveMinute = [et("2026-11-27T09:30:00"), et("2026-11-27T09:35:00")].map((time) => ({ time }));
  assert.deepEqual(chartEventMarkers({ earnings, bars: fiveMinute, timeframe: "5m" }), []);
});

test("on a weekly chart the report sits under the week that holds it", () => {
  const weekly = ["2026-11-09", "2026-11-16", "2026-11-23"].map((day) => ({ time: utcDay(day) }));
  const markers = chartEventMarkers({ earnings: [{ date: "2026-11-17", upcoming: false }], bars: weekly, timeframe: "W" });
  assert.deepEqual(markers.map((m) => m.time), [utcDay("2026-11-16")]);
});

test("on an intraday chart a headline sits under the candle it came out in", () => {
  const bars = ["09:30", "09:35", "09:40", "09:45"].map((clock) => ({ time: et(`2026-11-27T${clock}:00`) }));
  const markers = chartEventMarkers({
    news: [news("During", "2026-11-27T09:37:10"), news("Same candle", "2026-11-27T09:39:00"), news("Before the first candle", "2026-11-27T07:00:00")],
    bars, timeframe: "5m",
  });
  assert.deepEqual(markers.map((m) => [m.time, m.count]), [[et("2026-11-27T09:35:00"), 2]]);
});

test("on an intraday chart an after-close report sits under that day's last candle, a before-open one under its first", () => {
  const bars = [
    et("2026-11-16T15:55:00"), et("2026-11-17T09:30:00"), et("2026-11-17T12:00:00"), et("2026-11-17T15:55:00"), et("2026-11-18T09:30:00"),
  ].map((time) => ({ time }));
  const at = (code) => chartEventMarkers({ earnings: [{ date: "2026-11-17", timingCode: code, upcoming: false }], bars, timeframe: "5m" })[0].time;
  assert.equal(at("amc"), et("2026-11-17T15:55:00"));
  assert.equal(at("bmo"), et("2026-11-17T09:30:00"));
  assert.equal(at("tbd"), et("2026-11-17T09:30:00"));
});

test("news and earnings under the same candle are two icons, earnings first", () => {
  const markers = chartEventMarkers({
    news: [news("Results", "2026-11-17T16:30:00")], earnings: [{ date: "2026-11-17", upcoming: false }], bars: dailyBars, timeframe: "D",
  });
  assert.deepEqual(markers.map((m) => [m.kind, m.slot]), [["earnings", 0], ["news", 1]]);
});

test("icons that would sit on top of each other give way: earnings stay, then the newest news", () => {
  const spots = [
    { kind: "news", slot: 0, x: 90 }, { kind: "news", slot: 0, x: 110 }, { kind: "news", slot: 0, x: 130 },
    { kind: "earnings", slot: 0, x: 120 }, { kind: "news", slot: 1, x: 120 }, { kind: "news", slot: 0, x: 200 },
    { kind: "news", slot: 0, x: null },
  ];
  // 130 and 110 are within 24 px of the earnings icon at 120; 90 is clear of it. The stacked one (slot 1) has its own row.
  assert.deepEqual(uncrowded(spots, 24), [true, false, false, true, true, true, false]);
  // Zoomed in (icons far apart) nothing is hidden.
  assert.deepEqual(uncrowded(spots.slice(0, 3).map((spot, index) => ({ ...spot, x: index * 40 })), 24), [true, true, true]);
});

// 2026-11-29 (Ganesh: "news is bullish or bearish ... I mean news is positive or negative").
test("a news icon knows whether its day's headlines lean positive or negative", () => {
  const tagged = (headline, at, tone) => ({ ...news(headline, at), tone });
  const markers = chartEventMarkers({
    news: [
      tagged("Good 1", "2026-11-24T08:00:00", "positive"), tagged("Good 2", "2026-11-24T09:00:00", "positive"), tagged("Bad", "2026-11-24T10:00:00", "negative"),
      tagged("Bad only", "2026-11-20T10:00:00", "negative"), tagged("Flat", "2026-11-20T11:00:00", "neutral"),
      tagged("One each a", "2026-11-19T10:00:00", "positive"), tagged("One each b", "2026-11-19T11:00:00", "negative"),
      news("Untagged", "2026-11-18T10:00:00"),
    ],
    bars: dailyBars, timeframe: "D",
  });
  assert.deepEqual(markers.map((m) => [m.days[0], m.positive, m.negative, m.tone]), [
    ["2026-11-18", 0, 0, "neutral"], ["2026-11-19", 1, 1, "neutral"], ["2026-11-20", 0, 1, "negative"], ["2026-11-24", 2, 1, "positive"],
  ]);
});

test("headlines are counted by tone and the popup says the mood in one line", () => {
  const items = [{ tone: "positive" }, { tone: "positive" }, { tone: "negative" }, { tone: "neutral" }, {}, { tone: "junk" }];
  assert.deepEqual(toneCounts(items), { positive: 2, negative: 1, neutral: 3 });
  assert.equal(netTone({ positive: 2, negative: 1 }), "positive");
  assert.equal(netTone({ positive: 1, negative: 1 }), "neutral");
  assert.equal(moodLine(items), "2 positive · 1 negative · 3 neutral");
  assert.equal(moodLine([{ tone: "neutral" }]), "1 neutral");
  assert.equal(moodLine([]), "");
  assert.equal(toneLabel("positive"), "Positive");
  assert.equal(toneLabel("negative"), "Negative");
  assert.equal(toneLabel("neutral"), "");
  assert.equal(toneLabel(undefined), "");
});

test("the popup's list is one run of headlines: the tapped day's first, then the rest", () => {
  const all = [news("Sat", "2026-11-28T11:00:00"), news("Fri", "2026-11-27T10:00:00"), news("Tue", "2026-11-24T08:00:00")];
  assert.deepEqual(headlineList(all, ["2026-11-24"]).map((item) => item.headline), ["Tue", "Sat", "Fri"]);
  assert.deepEqual(headlineList(all, []).map((item) => item.headline), ["Sat", "Fri", "Tue"]);
  assert.deepEqual(headlineList([], ["2026-11-24"]), []);
});

test("a ticker's logo address is safe, and odd symbols get none", () => {
  assert.equal(logoUrl("nvda"), "https://financialmodelingprep.com/image-stock/NVDA.png");
  assert.equal(logoUrl("BRK.B"), "https://financialmodelingprep.com/image-stock/BRK.B.png");
  assert.equal(logoUrl("$SPX"), "");
  assert.equal(logoUrl("a/b"), "");
  assert.equal(logoUrl(""), "");
});

test("a headline's line reads time, date, source, in New York time", () => {
  assert.equal(headlineStamp(news("A", "2026-11-28T23:15:00", "Stocktwits")), "23:15 · Nov 28 · Stocktwits");
  assert.equal(headlineStamp({ headline: "A", source: "Benzinga" }), "Benzinga");
});

test("no candles, no icons", () => {
  assert.deepEqual(chartEventMarkers({ news: [news("A", "2026-11-24T08:00:00")], bars: [], timeframe: "D" }), []);
  assert.deepEqual(chartEventMarkers(), []);
});

test("trading days ahead skip the weekend", () => {
  assert.equal(businessDaysAfter("2026-11-27", "2026-11-30"), 1);
  assert.equal(businessDaysAfter("2026-11-27", "2026-12-02"), 3);
  assert.equal(businessDaysAfter("2026-11-27", "2026-11-28"), 1, "a weekend date sits on the next trading day");
  assert.equal(businessDaysAfter("2026-11-27", "2026-11-27"), 0);
});

test("the popup lists the tapped day's headlines first, then the rest, newest first", () => {
  const all = [news("Sat", "2026-11-28T11:00:00"), news("Fri", "2026-11-27T10:00:00"), news("Tue", "2026-11-24T08:00:00")];
  const groups = headlineGroups(all, ["2026-11-24"]);
  assert.deepEqual(groups.map((g) => [g.title, g.items.map((item) => item.headline)]), [
    ["Tue, Nov 24", ["Tue"]], ["More headlines", ["Sat", "Fri"]],
  ]);
  assert.deepEqual(headlineGroups(all, []).map((g) => g.title), ["Latest headlines"]);
  assert.deepEqual(headlineGroups([], ["2026-11-24"]), []);
});

test("the next earnings report is the first one still to come", () => {
  const rows = [{ date: "2026-11-17", upcoming: false }, { date: "2027-02-23", upcoming: true, timing: "After market close" }];
  assert.equal(nextEarnings(rows).date, "2027-02-23");
  assert.equal(nextEarnings([{ date: "2026-11-17", upcoming: false }]), null);
});

test("the earnings card says what was reported against what was expected", () => {
  const lines = earningsCardLines({
    date: "2026-11-17", timing: "After market close", upcoming: false,
    epsActual: 2.68, epsEstimate: 2.49, surprisePct: 7.6, revenueActual: 115844000000, revenueEstimate: 109280400000,
  });
  assert.deepEqual(lines, [
    ["Date", "Tue, Nov 17, 2026"], ["Time", "After market close"],
    ["EPS", "2.68 vs 2.49 expected"], ["Surprise", "+7.6% (beat)"], ["Revenue", "$115.84B vs $109.28B expected"],
  ]);
  assert.deepEqual(earningsCardLines({ date: "2027-02-23", timing: "Time not confirmed", upcoming: true, epsEstimate: 2.9375 }), [
    ["Date", "Tue, Feb 23, 2027"], ["Time", "Time not confirmed"], ["EPS expected", "2.94"],
  ]);
  assert.equal(earningsCardLines({ date: "2026-11-17", epsActual: 1, epsEstimate: 2, surprisePct: -50 })[2][1], "-50.0% (miss)");
});

test("the request names the ticker safely", () => {
  assert.equal(eventsUrl("$SPX"), "/api/chart-events?symbol=%24SPX");
  assert.equal(eventsUrl(""), "");
});
