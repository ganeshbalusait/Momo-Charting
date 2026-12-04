// 2026-12-03 Ganesh: "scanner history, when I search and if I go another tab like chart if I
// come back my search history is gone again I have to search fix it", then "Until I clear the
// search history it should stay".
import test from "node:test";
import assert from "node:assert/strict";

import { heldHistoryPayload, holdHistoryPayload, readHistoryMemory, resetHistoryMemoryForTests, writeHistoryMemory } from "./momxHistoryMemory.js";

const KEY = "momx-history-memory.v2";
const NOW = Date.UTC(2026, 11, 4, 5, 0); // Fri 4 Dec 2026, 00:00 ET

function fakeLocal() {
  const held = new Map();
  globalThis.window = {
    localStorage: {
      getItem: (k) => (held.has(k) ? held.get(k) : null),
      setItem: (k, v) => held.set(k, String(v)),
      removeItem: (k) => held.delete(k),
    },
  };
  return held;
}

// Closing the app: memory is gone, the browser's saved copy stays.
function reopenApp(held) {
  const copy = new Map(held);
  resetHistoryMemoryForTests();
  for (const [k, v] of copy) held.set(k, v);
}

const BLANK = { date: null, offset: 0, search: "", newsOnly: false, findState: null, findResult: null };

test.beforeEach(() => {
  delete globalThis.window;
  resetHistoryMemoryForTests();
});

test("a list never searched starts on its newest day, page one, no search, no FIND result", () => {
  assert.deepEqual(readHistoryMemory("Watchlist", NOW), BLANK);
  assert.deepEqual(readHistoryMemory("", NOW), BLANK);
});

test("the day, search, page, NEWS switch and FIND result come back for the same list", () => {
  const find = { results: [{ symbol: "NVDA" }] };
  writeHistoryMemory("Watchlist", { date: "2026-12-03", offset: 400, search: "achr", findState: { mode: "x" }, findResult: find }, NOW);
  writeHistoryMemory("Watchlist", { newsOnly: true }, NOW);
  const back = readHistoryMemory("Watchlist", NOW);
  assert.deepEqual([back.date, back.offset, back.search, back.newsOnly], ["2026-12-03", 400, "achr", true]);
  assert.equal(back.findResult, find);
  assert.deepEqual(back.findState, { mode: "x" });
});

test("each list keeps its own place", () => {
  writeHistoryMemory("Watchlist", { search: "COST" }, NOW);
  writeHistoryMemory("Liquid Movers", { date: "2026-12-02" }, NOW);
  assert.equal(readHistoryMemory("Watchlist", NOW).search, "COST");
  assert.equal(readHistoryMemory("Watchlist", NOW).date, null);
  assert.equal(readHistoryMemory("Liquid Movers", NOW).search, "");
  assert.equal(readHistoryMemory("Liquid Movers", NOW).date, "2026-12-02");
});

test("everything, FIND result included, is still there after closing and reopening the app", () => {
  const held = fakeLocal();
  const find = { results: [{ symbol: "IBKR" }] };
  writeHistoryMemory("Watchlist", { date: "2026-12-03", offset: 1080, search: "IBKR", newsOnly: true, findState: { a: 1 }, findResult: find }, NOW);
  reopenApp(held);
  assert.deepEqual(readHistoryMemory("Watchlist", NOW),
    { date: "2026-12-03", offset: 1080, search: "IBKR", newsOnly: true, findState: { a: 1 }, findResult: find });
});

test("it stays until he clears it: Clear empties the search, and a fully cleared list leaves nothing saved", () => {
  const held = fakeLocal();
  writeHistoryMemory("Watchlist", { search: "IBKR", findResult: { results: [] } }, NOW);
  writeHistoryMemory("Watchlist", { search: "" }, NOW);            // Clear in the search box
  reopenApp(held);
  assert.equal(readHistoryMemory("Watchlist", NOW).search, "");
  assert.deepEqual(readHistoryMemory("Watchlist", NOW).findResult, { results: [] }, "FIND stays until its own close button");
  writeHistoryMemory("Watchlist", { findResult: null }, NOW);       // FIND's close button
  assert.deepEqual(JSON.parse(held.get(KEY)), {}, "nothing left to bring back");
});

test("a saved day the 30-day archive no longer holds falls back to the newest day, page one", () => {
  const held = fakeLocal();
  held.set(KEY, JSON.stringify({ Watchlist: { date: "2026-10-20", offset: 800, search: "COST" } }));
  const back = readHistoryMemory("Watchlist", NOW);
  assert.deepEqual([back.date, back.offset, back.search], [null, 0, "COST"]);
  held.set(KEY, JSON.stringify({ Watchlist: { date: "2026-11-05", offset: 800 } }));
  assert.deepEqual([readHistoryMemory("Watchlist", NOW).date, readHistoryMemory("Watchlist", NOW).offset], ["2026-11-05", 800]);
});

test("bad saved values fall back to the blank start", () => {
  const held = fakeLocal();
  held.set(KEY, JSON.stringify({ Watchlist: { date: "yesterday", offset: -5, search: 7, newsOnly: "yes" } }));
  assert.deepEqual(readHistoryMemory("Watchlist", NOW), BLANK);
  held.set(KEY, "{not json");
  assert.equal(readHistoryMemory("Watchlist", NOW).date, null);
});

test("a FIND result too big for the browser still saves the day and search", () => {
  const held = new Map();
  globalThis.window = {
    localStorage: {
      getItem: (k) => (held.has(k) ? held.get(k) : null),
      setItem: (k, v) => { if (String(v).length > 200) throw new Error("QuotaExceeded"); held.set(k, String(v)); },
      removeItem: (k) => held.delete(k),
    },
  };
  writeHistoryMemory("Watchlist", { search: "NVDA", findResult: { results: "x".repeat(500) } }, NOW);
  reopenApp(held);
  const back = readHistoryMemory("Watchlist", NOW);
  assert.deepEqual([back.search, back.findResult], ["NVDA", null]);
});

test("a browser that refuses storage still remembers in memory", () => {
  globalThis.window = { get localStorage() { throw new Error("blocked"); } };
  writeHistoryMemory("Watchlist", { search: "ENPH" }, NOW);
  assert.equal(readHistoryMemory("Watchlist", NOW).search, "ENPH");
});

// 2026-12-04, again "my search history is gone": the search box came back but its rows were
// fetched from nothing (37 s for a 30-day ticker search). The rows of a request are held.
test("the rows a search showed are held for that same request and nothing else", () => {
  const nvda = { list: "Mag7", symbol: "NVDA", rows: [{ symbol: "NVDA" }] };
  holdHistoryPayload("Mag7|sym:NVDA", nvda);
  assert.equal(heldHistoryPayload("Mag7|sym:NVDA"), nvda);
  assert.equal(heldHistoryPayload("Mag7|sym:AAPL"), null, "another ticker is not shown these rows");
  assert.equal(heldHistoryPayload("Watchlist|sym:NVDA"), null, "another list is not shown these rows");
  assert.equal(heldHistoryPayload(""), null);
  holdHistoryPayload("Mag7|sym:NVDA", null);
  assert.equal(heldHistoryPayload("Mag7|sym:NVDA"), nvda, "an empty answer never replaces real rows");
});

test("a newer answer replaces the held rows, and only the last eight requests are kept", () => {
  holdHistoryPayload("Mag7|sym:NVDA", { rows: [1] });
  holdHistoryPayload("Mag7|sym:NVDA", { rows: [1, 2] });
  assert.deepEqual(heldHistoryPayload("Mag7|sym:NVDA").rows, [1, 2]);
  for (let i = 0; i < 8; i += 1) holdHistoryPayload(`Mag7|day:${i}`, { rows: [i] });
  assert.equal(heldHistoryPayload("Mag7|sym:NVDA"), null, "the oldest request goes first");
  assert.deepEqual(heldHistoryPayload("Mag7|day:7").rows, [7]);
  assert.deepEqual(heldHistoryPayload("Mag7|day:0").rows, [0]);
});

test("held rows stay in memory only, never in the browser's saved copy", () => {
  const held = fakeLocal();
  holdHistoryPayload("Mag7|sym:NVDA", { rows: ["x".repeat(1000)] });
  assert.equal(held.size, 0);
});