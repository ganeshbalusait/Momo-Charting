// Chart news and earnings icons (2026-11-28): which candle each icon sits under.
import assert from "node:assert/strict";
import test from "node:test";
import {
  businessDaysAfter, chartEventMarkers, easternDay, iconSpot, eventsSignature, eventsUrl, headlineGroups, headlineList, headlineStamp, logoUrl, markerLabel, moodLine,
  eventsOwner, followsLine, netTone, nextEarnings, nextLoadDelay, stillComing, toneCounts, toneLabel, uncrowded,
} from "./chartEvents.js";

test("an estimated E is named as estimated, and a leveraged ETF's icons name the stock", () => {
  const estimated = { kind: "earnings", upcoming: true, report: { date: "2027-02-18", upcoming: true, estimated: true } };
  assert.equal(markerLabel(estimated, "GAP"), "GAP earnings expected around Thu, Feb 18, 2027 (estimated date)");
  assert.equal(eventsOwner({ eventsFor: "AAPL" }, "AAPU"), "AAPL");
  assert.equal(eventsOwner(null, "AAPU"), "AAPU");
  assert.equal(eventsOwner({ eventsFor: "" }, "NVDA"), "NVDA");
  assert.equal(followsLine("AAPU", "AAPL", false), "AAPU follows AAPL: these are AAPL's headlines.");
  assert.equal(followsLine("TSLQ", "TSLA", true), "TSLQ moves opposite to TSLA: these are TSLA's headlines, so good news for TSLA is bad for TSLQ.");
  assert.equal(followsLine("NVDA", "NVDA", false), "");
});
import { earningsCard } from "./chartFinancials.js";

// A clock time in New York as epoch seconds (November: UTC-5; July: UTC-4).
const et = (text) => Math.floor(new Date(`${text}${text.slice(5, 7) === "07" ? "-04:00" : "-05:00"}`).getTime() / 1000);
const utcDay = (day) => Math.floor(Date.parse(`${day}T00:00:00Z`) / 1000);
const dailyBars = ["2026-11-16", "2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20", "2026-11-23", "2026-11-24", "2026-11-25", "2026-11-27"]
  .map((day) => ({ time: utcDay(day), open: 1 }));
// A headline that gets a bolt (the server marks the news that matters as important).
const news = (headline, at, source = "Benzinga") => ({ headline, url: `https://x/${headline}`, source, publishedAt: new Date(et(at) * 1000).toISOString(), important: true });
const plain = (headline, at) => ({ ...news(headline, at), important: false });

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

// 2026-11-29: the card was replaced by TradingView's "Earnings & Revenue" layout (chartFinancials.earningsCard,
// tested in full in chartFinancials.test.js). The same three reports as before, pinned to what the card says now.
test("the earnings card says what was reported against what was expected", () => {
  const card = earningsCard({
    date: "2026-11-17", timing: "After market close", upcoming: false,
    epsActual: 2.68, epsEstimate: 2.49, surprisePct: 7.6, revenueActual: 115844000000, revenueEstimate: 109280400000,
  });
  assert.deepEqual(card.rows, [{ label: "Date", value: "Tue 17 Nov '26", note: "After market close", icon: "" }]);
  assert.deepEqual(card.sections.map((section) => [section.title, ...section.rows.map((row) => `${row.label} ${row.value}`)]), [
    ["EARNINGS", "Reported 2.68", "Estimate 2.49", "Surprise 0.19 (7.63%)"],
    ["REVENUE", "Reported 115.84B", "Estimate 109.28B", "Surprise 6.56B (6.01%)"],
  ]);
  const ahead = earningsCard({ date: "2027-02-23", timing: "Time not confirmed", upcoming: true, epsEstimate: 2.9375 });
  assert.deepEqual(ahead.rows, [{ label: "Date", value: "Tue 23 Feb '27", note: "Time not confirmed", icon: "" }]);
  assert.deepEqual(ahead.sections, [{ key: "earnings", title: "EARNINGS", rows: [{ label: "Estimate", value: "2.94" }] }]);
  assert.deepEqual(earningsCard({ date: "2026-11-17", epsActual: 1, epsEstimate: 2, surprisePct: -50 }).sections[0].rows[2], { label: "Surprise", value: "-1.00 (-50.00%)", direction: "down" });
});

test("the request names the ticker safely", () => {
  assert.equal(eventsUrl("$SPX"), "/api/chart-events?symbol=%24SPX");
  assert.equal(eventsUrl(""), "");
});

// ---- icons at the time the news came out (2026-11-29) -------------------------------------------------------
test("on a 5-minute chart each headline's icon is on the candle of its own time, and knows which headlines it stands for", () => {
  const bars = [];
  for (let at = et("2026-11-27T09:30:00"); at < et("2026-11-27T16:00:00"); at += 300) bars.push({ time: at });
  const stories = [news("Morning story", "2026-11-27T10:02:00"), news("Lunch story", "2026-11-27T12:31:00"), news("Lunch story two", "2026-11-27T12:33:00"), news("Late story", "2026-11-27T15:48:00")];
  const markers = chartEventMarkers({ news: stories, bars, timeframe: "5m" });
  assert.deepEqual(markers.map((marker) => [marker.time, marker.count]), [
    [et("2026-11-27T10:00:00"), 1], [et("2026-11-27T12:30:00"), 2], [et("2026-11-27T15:45:00"), 1],
  ]);
  assert.deepEqual(markers[1].stamps, [stories[1].publishedAt, stories[2].publishedAt]);
});

test("the popup opens on the tapped candle's own headlines, then the rest of that day, then the other days", () => {
  const stories = [
    news("Other day", "2026-11-25T11:00:00"), news("Morning story", "2026-11-27T10:02:00"),
    news("Lunch story", "2026-11-27T12:31:00"), news("Late story", "2026-11-27T15:48:00"),
  ];
  const list = headlineList(stories, ["2026-11-27"], [stories[2].publishedAt]);
  assert.deepEqual(list.map((item) => item.headline), ["Lunch story", "Late story", "Morning story", "Other day"]);
  // With no candle named it is the day's list as before.
  assert.deepEqual(headlineList(stories, ["2026-11-27"]).map((item) => item.headline), ["Late story", "Lunch story", "Morning story", "Other day"]);
});

test("a failed load is tried again within seconds, backing off to a minute; a good one is refreshed every minute", () => {
  assert.equal(nextLoadDelay({ ok: false, failures: 1 }), 4000);
  assert.equal(nextLoadDelay({ ok: false, failures: 2 }), 8000);
  assert.equal(nextLoadDelay({ ok: false, failures: 3 }), 16000);
  assert.equal(nextLoadDelay({ ok: false, failures: 9 }), 60000);
  assert.equal(nextLoadDelay({ ok: true }), 60000);
  // The earnings read is still running on the server: ask again shortly, a few times.
  assert.equal(nextLoadDelay({ ok: true, pending: true, pendingTries: 0 }), 2500);
  // 2026-11-29 ("It takes time to show. Both earnings and news"): six tries (15 s) gave up on a slow
  // earnings read and waited a whole minute. Now a full minute of quick tries.
  assert.equal(nextLoadDelay({ ok: true, pending: true, pendingTries: 6 }), 2500);
  assert.equal(nextLoadDelay({ ok: true, pending: true, pendingTries: 23 }), 2500);
  assert.equal(nextLoadDelay({ ok: true, pending: true, pendingTries: 24 }), 60000);
});

test("the chart asks again within seconds while the news reader is still reading, as for earnings", () => {
  assert.equal(stillComing({ earningsPending: false, newsPending: true }), true);
  assert.equal(stillComing({ earningsPending: true }), true);
  assert.equal(stillComing({ earningsPending: false, newsPending: false }), false);
  assert.equal(stillComing(null), false);
});

test("a refresh that brings nothing new is recognised, so the icons are not rebuilt every minute", () => {
  const body = { news: [news("A", "2026-11-27T10:02:00")], earnings: [{ date: "2026-11-17", epsActual: 2.68 }], earningsPending: false };
  assert.equal(eventsSignature(body), eventsSignature(JSON.parse(JSON.stringify(body))));
  assert.notEqual(eventsSignature(body), eventsSignature({ ...body, news: [news("B", "2026-11-27T10:07:00"), ...body.news] }));
  assert.notEqual(eventsSignature(body), eventsSignature({ ...body, news: [{ ...body.news[0], tone: "negative" }] }));
});

test("only news that matters gets a bolt; the other headlines are still in the popup's list", () => {
  const bars = [];
  for (let at = et("2026-11-27T09:30:00"); at < et("2026-11-27T16:00:00"); at += 300) bars.push({ time: at });
  const stories = [plain("Opinion piece", "2026-11-27T10:02:00"), news("Company press release", "2026-11-27T12:31:00"), plain("Another opinion", "2026-11-27T12:33:00")];
  const markers = chartEventMarkers({ news: stories, bars, timeframe: "5m" });
  assert.deepEqual(markers.map((marker) => [marker.time, marker.count, marker.stamps]), [[et("2026-11-27T12:30:00"), 1, [stories[1].publishedAt]]]);
  assert.deepEqual(headlineList(stories, markers[0].days, markers[0].stamps).map((item) => item.headline), ["Company press release", "Another opinion", "Opinion piece"]);
  // A day of ordinary headlines only: no bolt, on any timeframe.
  assert.deepEqual(chartEventMarkers({ news: [stories[0], stories[2]], bars: [{ time: utcDay("2026-11-27") }], timeframe: "D" }), []);
});

// ---- one bolt with everything (2026-11-29, Ganesh: "TradingView have only one icon with everything") ---------
test("with one bolt for the news, it sits on the latest candle and stands for every headline", () => {
  const bars = dailyBars;
  const stories = [news("Old", "2026-11-17T10:00:00"), plain("Ordinary", "2026-11-25T11:00:00"), news("New", "2026-11-27T15:00:00")];
  const markers = chartEventMarkers({ news: stories, bars, timeframe: "D", newsIcons: "latest" });
  assert.equal(markers.length, 1);
  assert.deepEqual([markers[0].kind, markers[0].time, markers[0].count, markers[0].latest, markers[0].days, markers[0].stamps, markers[0].tone],
    ["news", utcDay("2026-11-27"), 3, true, [], [], "neutral"]);
  assert.equal(markerLabel(markers[0], "NVDA"), "Latest NVDA headlines (3)");
  // Tapping it lists everything, newest first.
  assert.deepEqual(headlineList(stories, markers[0].days, markers[0].stamps).map((item) => item.headline), ["New", "Ordinary", "Old"]);
  // The bolt is there with the candles, before the headlines have arrived (2026-11-29, "I don't see now": it
  // waited for the list, which takes seconds on a busy ticker while the chart is loading).
  const early = chartEventMarkers({ news: undefined, earnings: undefined, bars, timeframe: "D", newsIcons: "latest" });
  assert.deepEqual(early.map((marker) => [marker.kind, marker.time, marker.count]), [["news", utcDay("2026-11-27"), 0]]);
  assert.equal(markerLabel(early[0], "NVDA"), "Latest NVDA headlines");
  const earnings = [{ date: "2026-11-17", timingCode: "amc", upcoming: false }];
  assert.deepEqual(chartEventMarkers({ news: stories, earnings, bars, timeframe: "D", newsIcons: "latest" }).map((marker) => marker.kind), ["earnings", "news"]);
});

// ---- the bolt moves with its candle (2026-11-29: "News icon is not moving", about a bolt held at the edge) ----
test("an icon sits on its candle, kept whole near an edge, and is not drawn when its candle is out of view", () => {
  const room = { minX: 0, width: 300, icon: 20 };
  assert.deepEqual(iconSpot(120, room), { x: 120, pinned: "" });
  assert.deepEqual(iconSpot(296, room), { x: 290, pinned: "" });
  assert.deepEqual(iconSpot(640, room), { x: null, pinned: "" });
  assert.deepEqual(iconSpot(-80, room), { x: null, pinned: "" });
  assert.deepEqual(iconSpot(null, room), { x: null, pinned: "" });
});
