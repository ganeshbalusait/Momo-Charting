import test from "node:test";
import assert from "node:assert/strict";
import {
  TOP_GAP_MS, emptyTracker, etDayKey, formatHold, inCountWindow, readTopTracker, topRankStarSet,
  topRankCell, topRankSize, topRankSymbols, updateTopTracker, writeTopTracker,
} from "./momxTopRank.js";

const row = (symbol, degree) => ({ symbol, highLow: degree === null ? null : { degree, value: degree } });
// Tue 2026-12-08 10:00 ET = 15:00 UTC.
const T10 = Date.UTC(2026, 11, 8, 15, 0, 0);

test("Mag7 stars 2; Watchlist, Liquid Movers, Breakout and EMA Touch lists 5; other lists none", () => {
  assert.equal(topRankSize("Mag7"), 2);
  assert.equal(topRankSize("Watchlist"), 5);
  assert.equal(topRankSize("Liquid Movers"), 5);
  for (const tf of ["Monthly", "Weekly", "Daily"]) {
    assert.equal(topRankSize(tf + " Bull Breakout"), 5, tf);
    assert.equal(topRankSize(tf + " Bear Breakout"), 5, tf);
    assert.equal(topRankSize("21 EMA Touch " + tf), 5, tf);
    assert.equal(topRankSize("50 EMA Touch " + tf), 5, tf);
  }
  for (const other of ["Chips", "Semis", "Movers", "Daily news", "VCP Daily", "Swing", "Daily Bull Breakout copy",
    "my Daily Bull Breakout", "21 EMA Touch", "EMA Touch Daily", "Hourly Bull Breakout", "", null, undefined, 7, "toString"]) {
    assert.equal(topRankSize(other), 0, String(other));
  }
});

test("bull top N is highest H/L first, ties A to Z, no reading never starred", () => {
  const rows = [row("TSLA", 0.2), row("NVDA", 1), row("AVGO", 1), row("MSFT", null), row("AAPL", -0.5)];
  assert.deepEqual(topRankSymbols(rows, { n: 2 }), ["AVGO", "NVDA"]);
  assert.deepEqual(topRankSymbols(rows, { n: 9 }), ["AVGO", "NVDA", "TSLA", "AAPL"]);
});

test("bear top N is lowest H/L first", () => {
  const rows = [row("TSLA", -1), row("AAPL", -0.4), row("META", -1), row("NVDA", 0.8)];
  assert.deepEqual(topRankSymbols(rows, { bear: true, n: 2 }), ["META", "TSLA"]);
});

test("bad input gives no stars", () => {
  assert.deepEqual(topRankSymbols(null, { n: 2 }), []);
  assert.deepEqual(topRankSymbols([row("A", 1)], { n: 0 }), []);
  assert.deepEqual(topRankSymbols([null, { symbol: "" }, row("A", 1), row("A", 0.1)], { n: 5 }), ["A"]);
});

test("counts each entry into the top and the current hold", () => {
  const day = "2026-12-08";
  let s = emptyTracker(day);
  s = updateTopTracker(s, { key: "Mag7|bull", day, top: ["NVDA", "AVGO"], nowMs: T10 });
  s = updateTopTracker(s, { key: "Mag7|bull", day, top: ["NVDA", "AVGO"], nowMs: T10 + 30_000 });
  s = updateTopTracker(s, { key: "Mag7|bull", day, top: ["NVDA", "MSFT"], nowMs: T10 + 60_000 });
  s = updateTopTracker(s, { key: "Mag7|bull", day, top: ["AVGO", "MSFT"], nowMs: T10 + 90_000 });
  const syms = s.boards["Mag7|bull"].syms;
  assert.equal(syms.NVDA.entries, 1);
  assert.equal(syms.NVDA.inSince, null);
  assert.equal(syms.NVDA.heldMs, 90_000);
  assert.equal(syms.AVGO.entries, 2);
  assert.equal(syms.AVGO.inSince, T10 + 90_000);
  assert.equal(syms.MSFT.entries, 1);

  const avgo = topRankCell(s, "Mag7|bull", "AVGO", { n: 2, star: true, nowMs: T10 + 190_000 });
  assert.deepEqual([avgo.star, avgo.text], [true, "2× 1m40s"]);
  assert.match(avgo.title, /2 times today, holding 1m40s/);
  const nvda = topRankCell(s, "Mag7|bull", "NVDA", { n: 2, star: false, nowMs: T10 + 190_000 });
  assert.deepEqual([nvda.star, nvda.text], [false, "1×"]);
  const none = topRankCell(s, "Mag7|bull", "AAPL", { n: 2, star: false, nowMs: T10 });
  assert.equal(none.text, "");
});

test("a board closed for longer than the gap ends the hold at the last look", () => {
  const day = "2026-12-08";
  let s = updateTopTracker(emptyTracker(day), { key: "k", day, top: ["COIN"], nowMs: T10 });
  s = updateTopTracker(s, { key: "k", day, top: ["COIN"], nowMs: T10 + 60_000 });
  s = updateTopTracker(s, { key: "k", day, top: ["COIN"], nowMs: T10 + 60_000 + TOP_GAP_MS + 1 });
  const rec = s.boards.k.syms.COIN;
  assert.equal(rec.heldMs, 60_000, "only the minute it was seen counts");
  assert.equal(rec.entries, 2, "back in the top after the gap is a new entry");
  assert.equal(rec.inSince, T10 + 60_000 + TOP_GAP_MS + 1);
});

test("empty top (outside the session) closes holds; a new day starts over", () => {
  const day = "2026-12-08";
  let s = updateTopTracker(emptyTracker(day), { key: "k", day, top: ["SPY"], nowMs: T10 });
  s = updateTopTracker(s, { key: "k", day, top: [], nowMs: T10 + 5000 });
  assert.equal(s.boards.k.syms.SPY.inSince, null);
  assert.equal(s.boards.k.syms.SPY.heldMs, 5000);
  const next = updateTopTracker(s, { key: "k", day: "2026-12-09", top: ["QQQ"], nowMs: T10 + 86_400_000 });
  assert.equal(next.day, "2026-12-09");
  assert.equal(next.boards.k.syms.SPY, undefined);
  assert.equal(next.boards.k.syms.QQQ.entries, 1);
});

test("bull and bear boards count apart", () => {
  const day = "2026-12-08";
  let s = updateTopTracker(emptyTracker(day), { key: "Mag7|bull", day, top: ["NVDA"], nowMs: T10 });
  s = updateTopTracker(s, { key: "Mag7|bear", day, top: ["TSLA"], nowMs: T10 });
  assert.deepEqual(Object.keys(s.boards["Mag7|bull"].syms), ["NVDA"]);
  assert.deepEqual(Object.keys(s.boards["Mag7|bear"].syms), ["TSLA"]);
});

test("session and ET day boundaries", () => {
  assert.equal(etDayKey(T10), "2026-12-08");
  assert.equal(etDayKey(Date.UTC(2026, 11, 9, 4, 30)), "2026-12-08", "23:30 ET is still the 8th");
  assert.equal(inCountWindow(T10), true);
  assert.equal(inCountWindow(Date.UTC(2026, 11, 8, 13, 59)), false, "08:59 ET");
  assert.equal(inCountWindow(Date.UTC(2026, 11, 8, 14, 0)), true, "09:00 ET premarket counts");
  assert.equal(inCountWindow(Date.UTC(2026, 11, 8, 14, 29)), true, "09:29 ET");
  assert.equal(inCountWindow(Date.UTC(2026, 11, 8, 21, 0)), false, "16:00 ET");
  assert.equal(inCountWindow(Date.UTC(2026, 11, 12, 15, 0)), false, "Saturday");
});

test("the star shows 09:00-16:00 ET only", () => {
  const at = (h, m) => Date.UTC(2026, 11, 8, h + 5, m);
  assert.deepEqual([...topRankStarSet(["NVDA", "AVGO"], at(8, 59))], [], "08:59 premarket: no star");
  assert.deepEqual([...topRankStarSet(["NVDA", "AVGO"], at(9, 0))], ["NVDA", "AVGO"]);
  assert.deepEqual([...topRankStarSet(["NVDA"], at(15, 59))], ["NVDA"]);
  assert.deepEqual([...topRankStarSet(["NVDA"], at(16, 0))], [], "after the close: no star");
  assert.deepEqual([...topRankStarSet(["NVDA"], Date.UTC(2026, 11, 12, 15, 0))], [], "Saturday");
  assert.deepEqual([...topRankStarSet(null, at(10, 0))], []);
  assert.deepEqual([...topRankStarSet(["NVDA"], NaN)], []);
});

test("hold text", () => {
  assert.equal(formatHold(40_000), "40s");
  assert.equal(formatHold(100_000), "1m40s");
  assert.equal(formatHold(3_900_000), "1h05m");
  assert.equal(formatHold(-5), "0s");
});

test("saved tracker survives a reload the same day, not the next", () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  const day = "2026-12-08";
  const s = updateTopTracker(emptyTracker(day), { key: "k", day, top: ["NVDA"], nowMs: T10 });
  assert.equal(writeTopTracker(storage, s), true);
  assert.deepEqual(readTopTracker(storage, day), s);
  assert.deepEqual(readTopTracker(storage, "2026-12-09"), emptyTracker("2026-12-09"));
  store.set("momx.topRank.v1", "{broken");
  assert.deepEqual(readTopTracker(storage, day), emptyTracker(day));
  assert.equal(writeTopTracker({ setItem() { throw new Error("full"); } }, s), false);
});

test("Top N column sits right after Symbol, only when the list has a top", async () => {
  const { withTopRankColumn } = await import("./momxTopRank.js");
  const cols = [{ key: "industry" }, { key: "symbol" }, { key: "matchedSince" }, { key: "setup" }];
  const out = withTopRankColumn(cols, 2);
  assert.deepEqual(out.map((c) => c.key), ["industry", "symbol", "topRank", "matchedSince", "setup"]);
  assert.equal(out[2].label, "Top 2");
  assert.equal(out[2].sortable, false);
  assert.equal(withTopRankColumn(cols, 5)[2].label, "Top 5");
  assert.equal(withTopRankColumn(cols, 0), cols, "same array back, so the memo holds");
  assert.deepEqual(withTopRankColumn(out, 5).filter((c) => c.key === "topRank").length, 1, "never twice");
});
