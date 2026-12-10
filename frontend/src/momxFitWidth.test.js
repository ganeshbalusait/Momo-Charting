// Fit the scanner board to the screen + the Fresh column's width (2026-12-10).
import assert from "node:assert/strict";
import test from "node:test";

import {
  FIT_MIN_ZOOM,
  FRESH_WIDTH_DEFAULT,
  FRESH_WIDTH_KEY,
  FRESH_WIDTH_MAX,
  FRESH_WIDTH_MIN,
  clampFreshWidth,
  draggedFreshWidth,
  fitZoom,
  readFreshWidth,
  writeFreshWidth,
} from "./momxFitWidth.js";

test("a board that already fits is drawn at full size, never enlarged", () => {
  assert.equal(fitZoom(1400, 1458, 1536), 1);
  assert.equal(fitZoom(1458, 1458, 1536), 1);
});

test("a wider board is drawn just small enough to fit, rounded down", () => {
  const zoom = fitZoom(1834, 1434, 1536);
  assert.equal(zoom, 0.781);
  assert.ok(1834 * zoom <= 1434);
});

test("never below the readable floor: past it the board scrolls sideways as before", () => {
  assert.equal(FIT_MIN_ZOOM, 0.75);
  assert.equal(fitZoom(2329, 1434, 1536), FIT_MIN_ZOOM); // the 0.615 he could not read
});

test("a phone keeps the full-size table and its sideways scroll", () => {
  assert.equal(fitZoom(2300, 360, 375), 1);
  assert.equal(fitZoom(2300, 700, 760), 1);
  assert.notEqual(fitZoom(2300, 740, 800), 1);
});

test("unknown or broken widths leave the board alone", () => {
  for (const [n, a] of [[0, 1000], [1000, 0], [NaN, 1000], [1000, undefined], [null, null]]) {
    assert.equal(fitZoom(n, a, 1536), 1);
  }
});

test("the Fresh width stays between its limits and starts at the default", () => {
  assert.equal(clampFreshWidth(undefined), FRESH_WIDTH_DEFAULT);
  assert.equal(clampFreshWidth("abc"), FRESH_WIDTH_DEFAULT);
  assert.equal(clampFreshWidth(10), FRESH_WIDTH_MIN);
  assert.equal(clampFreshWidth(5000), FRESH_WIDTH_MAX);
  assert.equal(clampFreshWidth("250.6"), 251);
});

test("a drag on a shrunk board moves the edge by the screen distance over the zoom", () => {
  assert.equal(draggedFreshWidth(180, 80, 0.826), 277);
  assert.equal(draggedFreshWidth(180, 80, 1), 260);
  assert.equal(draggedFreshWidth(180, -500, 1), FRESH_WIDTH_MIN);
  assert.equal(draggedFreshWidth(180, 40, 0), 220); // a missing zoom counts as 1
});

test("the width is saved and read back; a broken store falls back to the default", () => {
  const box = new Map();
  const store = { getItem: (k) => (box.has(k) ? box.get(k) : null), setItem: (k, v) => box.set(k, v) };
  assert.equal(readFreshWidth(store), FRESH_WIDTH_DEFAULT);
  writeFreshWidth(333, store);
  assert.equal(box.get(FRESH_WIDTH_KEY), "333");
  assert.equal(readFreshWidth(store), 333);
  box.set(FRESH_WIDTH_KEY, "99999");
  assert.equal(readFreshWidth(store), FRESH_WIDTH_MAX);
  const broken = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("full"); } };
  assert.equal(readFreshWidth(broken), FRESH_WIDTH_DEFAULT);
  assert.doesNotThrow(() => writeFreshWidth(200, broken));
});
