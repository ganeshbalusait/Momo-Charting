import test from "node:test";
import assert from "node:assert/strict";
import { ChartProjectRoiPrimitive, PROJECT_ROI_LABEL as BOX, layoutProjectRoiLabels, projectRoiLineStyle, projectRoiStartTime } from "./chartProjectRoiPrimitive.js";

const BARS = [{ time: 100 }, { time: 400 }, { time: 700 }, { time: 1000 }];

test("the plan starts on the last bar at or before it was made", () => {
  assert.equal(projectRoiStartTime(BARS, 750), 700);
  assert.equal(projectRoiStartTime(BARS, 400), 400);
  assert.equal(projectRoiStartTime(BARS, 50), 100, "older than the tape: first bar");
  assert.equal(projectRoiStartTime(BARS, 5000), 1000);
  assert.equal(projectRoiStartTime([], 500), null);
});

test("label boxes never overlap and stay inside the pane", () => {
  const placed = layoutProjectRoiLabels([
    { key: "entry", y: 100 }, { key: "stop", y: 108 }, { key: "target", y: 20 },
  ], { height: 18, gap: 2, top: 2, bottom: 300 });
  assert.deepEqual(placed.map((item) => item.key), ["target", "entry", "stop"]);
  for (let index = 1; index < placed.length; index += 1) {
    assert.ok(placed[index].boxY >= placed[index - 1].boxY + 20, "boxes overlap");
  }
  const low = layoutProjectRoiLabels([{ key: "a", y: 295 }, { key: "b", y: 296 }], { height: 18, gap: 2, bottom: 300 });
  assert.ok(low.at(-1).boxY + 18 <= 300, "the last box runs off the bottom");
  assert.deepEqual(layoutProjectRoiLabels([{ key: "x", y: null }]), []);
});

function fakeTarget(width = 600, height = 300) {
  const calls = { rects: [], boxes: [], texts: [], lines: 0 };
  const ctx = {
    save() {}, restore() {}, beginPath() {}, moveTo() {}, stroke() { calls.lines += 1; },
    lineTo() {}, setLineDash() {},
    measureText: (text) => ({ width: String(text).length * 7 }),
    fillRect: (x, y, w, h) => calls.rects.push({ x, y, w, h, fill: ctx.fillStyle }),
    strokeRect: (x, y, w, h) => calls.boxes.push({ x, y, w, h }),
    fillText: (text, x, y) => calls.texts.push({ text, x, y, fill: ctx.fillStyle }),
  };
  return { calls, target: { useMediaCoordinateSpace: (fn) => fn({ context: ctx, mediaSize: { width, height } }) } };
}

function attached(primitive, { startX = 200 } = {}) {
  const prices = { 100: 150, 110: 50, 95: 200 };
  primitive.attached({
    chart: { timeScale: () => ({ timeToCoordinate: (time) => (time === 700 ? startX : null) }) },
    series: { priceToCoordinate: (price) => prices[price] ?? null, data: () => BARS },
    requestUpdate() {},
  });
}

const LINES = [
  { key: "entry", price: 100, title: "Entry 100.00  105C $1.20" },
  { key: "target", price: 110, title: "Target 110.00  +250%" },
  { key: "stop", price: 95, title: "Stop 95.00  −50%" },
];

test("draws three lines and three label boxes from the plan's bar, no background zone", () => {
  const primitive = new ChartProjectRoiPrimitive();
  attached(primitive);
  primitive.setModel({ lines: LINES, planTimeSec: 750 });
  const { calls, target } = fakeTarget();
  primitive.views[0].renderer().draw(target);
  // No shaded zones (his call, 2026-11-11): the only fills are the 3 label boxes.
  assert.equal(calls.rects.length, 3);
  assert.ok(calls.rects.every((rect) => rect.h === BOX.height), "a background zone was drawn");
  assert.equal(calls.lines, 3);
  assert.deepEqual(calls.texts.map((item) => item.text), ["Target 110.00  +250%", "Entry 100.00  105C $1.20", "Stop 95.00  −50%"]);
  assert.ok(calls.texts.every((item) => item.x === 200 + 4 + BOX.padX), "labels sit at the left end of the lines");
  assert.equal(calls.texts[0].fill, "#3dff8a");
});

test("a plan older than the window starts at the left edge; labels never run off the right", () => {
  const primitive = new ChartProjectRoiPrimitive();
  attached(primitive, { startX: 590 });
  primitive.setModel({ lines: LINES, planTimeSec: 750 });
  const { calls, target } = fakeTarget();
  primitive.views[0].renderer().draw(target);
  // fake measureText: 7 px a character, +12 padding; text sits 6 px inside its box.
  const widest = Math.max(...LINES.map((line) => line.title.length * 7 + BOX.padX * 2));
  assert.ok(calls.texts.every((item) => item.x - BOX.padX + widest <= 600 - 4), "a box runs off the right edge");

  const older = new ChartProjectRoiPrimitive();
  older.attached({
    chart: { timeScale: () => ({ timeToCoordinate: () => null }) },
    series: { priceToCoordinate: (price) => ({ 100: 150, 110: 50, 95: 200 })[price], data: () => BARS },
    requestUpdate() {},
  });
  older.setModel({ lines: LINES, planTimeSec: 750 });
  const drawn = fakeTarget();
  older.views[0].renderer().draw(drawn.target);
  assert.ok(drawn.calls.texts.every((item) => item.x === 4 + BOX.padX));
});

test("no plan or no series draws nothing; autoscale stays with App.jsx", () => {
  const primitive = new ChartProjectRoiPrimitive();
  const { calls, target } = fakeTarget();
  primitive.views[0].renderer().draw(target);
  attached(primitive);
  primitive.setModel({ lines: [], planTimeSec: 0 });
  primitive.views[0].renderer().draw(target);
  assert.equal(calls.rects.length + calls.texts.length, 0);
  assert.equal(primitive.autoscaleInfo(), null);
  primitive.detached();
  assert.equal(primitive.series, null);
});

test("reports which label boxes it drew inside the pane, only when that changes", () => {
  const seen = [];
  const primitive = new ChartProjectRoiPrimitive({ onDrawn: (keys) => seen.push(keys) });
  attached(primitive);
  primitive.setModel({ lines: LINES, planTimeSec: 750 });
  primitive.views[0].renderer().draw(fakeTarget().target);
  primitive.views[0].renderer().draw(fakeTarget().target);
  assert.deepEqual(seen, ["target|entry|stop"]);
  // A pane too short for the stop (y 200): only target and entry.
  primitive.views[0].renderer().draw(fakeTarget(600, 180).target);
  assert.deepEqual(seen, ["target|entry|stop", "target|entry"]);
});

test("on a narrow phone pane the long broker-price boxes shrink their font and stay inside", () => {
  const long = [
    { key: "entry", price: 100, title: "Entry 217.30  222.5C $1.31" },
    { key: "target", price: 110, title: "Target 222.80  +158%  222.5C $3.38" },
    { key: "stop", price: 95, title: "Stop 214.84  −50%  222.5C $0.66" },
  ];
  const primitive = new ChartProjectRoiPrimitive();
  attached(primitive, { startX: 200 });
  primitive.setModel({ lines: long, planTimeSec: 750 });
  const fonts = [];
  const { calls, target } = fakeTarget(220, 300);
  const ctx = {};
  const realDraw = target.useMediaCoordinateSpace;
  target.useMediaCoordinateSpace = (fn) => realDraw((scope) => {
    // Width per character follows the font size, like a real canvas.
    let size = 11;
    Object.defineProperty(scope.context, "font", { set(value) { size = Number(/(\d+)px/.exec(value)[1]); fonts.push(size); }, get() { return `${size}px`; } });
    scope.context.measureText = (text) => ({ width: String(text).length * size * 0.62 });
    fn(scope);
  });
  primitive.views[0].renderer().draw(target);
  assert.ok(fonts.at(-1) < 11, "the font did not step down on a narrow pane");
  const boxes = calls.rects.filter((rect) => rect.h === BOX.height);
  assert.equal(boxes.length, 3);
  assert.ok(boxes.every((box) => box.x >= 0 && box.x + box.w <= 220), "a box runs off the pane");
  assert.ok(calls.texts.some((item) => item.text.endsWith("222.5C $3.38")));
  void ctx;
});

test("three targets: three green boxes, no background zone", () => {
  const prices = { 100: 150, 104: 110, 110: 50, 116: 20, 95: 200 };
  const primitive = new ChartProjectRoiPrimitive();
  primitive.attached({
    chart: { timeScale: () => ({ timeToCoordinate: (time) => (time === 700 ? 200 : null) }) },
    series: { priceToCoordinate: (price) => prices[price] ?? null, data: () => BARS },
    requestUpdate() {},
  });
  primitive.setModel({ planTimeSec: 750, lines: [
    { key: "entry", price: 100, title: "Entry 100.00  105C $1.20" },
    { key: "t1", price: 104, title: "T1 104.00  +80%  105C $2.16" },
    { key: "target", price: 110, title: "T2 110.00  +250%  105C $4.20" },
    { key: "t3", price: 116, title: "T3 116.00  +500%  105C $7.20" },
    { key: "stop", price: 95, title: "Stop 95.00  −50%  105C $0.60" },
  ] });
  const { calls, target } = fakeTarget();
  primitive.views[0].renderer().draw(target);
  assert.equal(calls.rects.filter((rect) => rect.h !== BOX.height).length, 0, "a background zone was drawn");
  assert.deepEqual(calls.texts.map((item) => item.text.split(" ")[0]), ["T3", "T2", "T1", "Entry", "Stop"]);
});

test("both sides: seven boxes, no background zone, prefixed keys keep their colors", () => {
  const prices = { 100: 150, 110: 50, 116: 20, 90: 250, 84: 280, 96: 180, 104: 120 };
  const primitive = new ChartProjectRoiPrimitive();
  primitive.attached({
    chart: { timeScale: () => ({ timeToCoordinate: (time) => (time === 700 ? 200 : null) }) },
    series: { priceToCoordinate: (price) => prices[price] ?? null, data: () => BARS },
    requestUpdate() {},
  });
  primitive.setModel({ planTimeSec: 750, lines: [
    { key: "entry", price: 100, title: "Entry 100.00  105C $1.20 · 95P $1.10" },
    { key: "c-target", price: 110, title: "T2 110.00  +250%  105C $4.20" },
    { key: "c-t3", price: 116, title: "T3 116.00  +500%  105C $7.20" },
    { key: "c-stop", price: 96, title: "Stop 96.00  −50%  105C $0.60" },
    { key: "p-target", price: 90, title: "T2 90.00  +240%  95P $3.70" },
    { key: "p-t3", price: 84, title: "T3 84.00  +480%  95P $6.40" },
    { key: "p-stop", price: 104, title: "Stop 104.00  −50%  95P $0.55" },
  ] });
  const { calls, target } = fakeTarget();
  primitive.views[0].renderer().draw(target);
  // No shaded zones ("no need background color"): only the 7 label boxes fill.
  assert.equal(calls.rects.filter((rect) => rect.h !== BOX.height).length, 0, "a background zone was drawn");
  assert.equal(calls.texts.length, 7);
  const stopText = calls.texts.find((item) => item.text.startsWith("Stop 104"));
  assert.equal(stopText.fill, "#ff8a95", "a prefixed stop keeps the stop color");
});

// 2026-12-03 his IBM phone screenshot, "Why I see targets are white?": the C/P Levels targets are keyed
// "lvl-<strike>", which had no style and fell back to the white Entry style.
test("a C/P Levels target is drawn in the target colors of its slot, never Entry white", () => {
  const style = (key, title) => projectRoiLineStyle({ key, title });
  assert.deepEqual(style("lvl-270", "T1 270.00  +61%"), style("t1", "T1 270.00"));
  assert.deepEqual(style("lvl-267.5", "T2 267.50  +165%"), style("target", "T2 267.50"));
  assert.deepEqual(style("lvl-265", "T3 265.00  +303%"), style("t3", "T3 265.00"));
  assert.deepEqual(style("lvl-262.5", "T4 262.50"), style("t4", "T4 262.50"));
  assert.deepEqual(style("p-lvl-265", "T3 265.00"), style("t3", "T3 265.00"));
  for (const key of ["lvl-270", "lvl-267.5", "lvl-265", "lvl-262.5"]) {
    assert.notEqual(style(key, "T1 x").line, style("entry", "Entry").line, key);
  }
  assert.notEqual(style("lvl-270", "no label").line, style("entry", "Entry").line, "an unlabelled level is still a target");
  assert.equal(style("entry", "Entry 272.01").line, "#e8f4ff");
  assert.equal(style("stop", "Stop").line, "#ff5a6a");
});

test("reports the color of every label box it drew, so a test can see C/P Levels targets are not white", () => {
  const reports = [];
  const primitive = new ChartProjectRoiPrimitive({ onColors: (colors) => reports.push(colors) });
  const series = { priceToCoordinate: (price) => 300 - price, coordinateToPrice: (y) => 300 - y };
  const chart = { timeScale: () => ({ timeToCoordinate: () => 10 }), subscribeClick() {}, unsubscribeClick() {} };
  primitive.attached({ series, chart, requestUpdate() {} });
  primitive.setModel({ planTimeSec: 1, lines: [
    { key: "entry", price: 200, title: "Entry 200.00" },
    { key: "lvl-210", price: 210, title: "T1 210.00  +61%" },
    { key: "stop", price: 190, title: "Stop 190.00" },
  ] });
  const ctx = new Proxy({ measureText: (text) => ({ width: String(text).length * 6 }) }, { get: (t, k) => (k in t ? t[k] : () => {}), set: () => true });
  primitive.paneViews()[0].renderer().draw({ useMediaCoordinateSpace: (fn) => fn({ context: ctx, mediaSize: { width: 400, height: 300 } }) });
  assert.equal(reports.at(-1).split("|").sort().join("|"), "entry=#e8f4ff|lvl-210=#9dffc4|stop=#ff5a6a");
});

// 2026-12-06 drag the Stop: a press on the Stop box or its line is a stop drag; while dragging the Stop line, label
// and box follow the finger from a price override, without React and without moving any other line.
function linear(primitive, { startX = 200 } = {}) {
  primitive.attached({
    chart: { timeScale: () => ({ timeToCoordinate: (time) => (time === 700 ? startX : null) }) },
    series: { priceToCoordinate: (price) => 150 - (Number(price) - 100) * 10, data: () => BARS },
    requestUpdate() {},
  });
}

test("a press on the Stop box or near the Stop line is a stop drag; elsewhere it is not", () => {
  const boxes = [];
  const primitive = new ChartProjectRoiPrimitive({ onStopBox: (box) => boxes.push(box) });
  linear(primitive);
  primitive.setModel({ lines: LINES, planTimeSec: 750 });
  primitive.views[0].renderer().draw(fakeTarget().target);
  const box = primitive.boxes.stop;
  assert.ok(box, "the Stop box was drawn");
  assert.equal(boxes.at(-1), [box.x, box.y, box.w, box.h].map(Math.round).join(","), "the Stop box is reported for tests");
  assert.equal(primitive.hitStop({ x: box.x + 3, y: box.y + box.h / 2 }), true, "on the box");
  assert.equal(primitive.hitStop({ x: 400, y: 203 }), true, "on the line (y 200), mouse slop 5");
  assert.equal(primitive.hitStop({ x: 400, y: 207 }), false, "too far for a mouse");
  assert.equal(primitive.hitStop({ x: 400, y: 210 }, { touch: true }), true, "a finger gets 12 px");
  assert.equal(primitive.hitStop({ x: 100, y: 200 }), false, "left of where the plan starts is not the line");
  assert.equal(primitive.hitStop({ x: 400, y: 150 }), false, "the Entry line is not the stop");
  assert.equal(primitive.hitStop(null), false);
  primitive.detached();
  assert.equal(primitive.hitStop({ x: 400, y: 200 }), false, "detached: nothing to drag");
});

test("no Stop line, no stop drag", () => {
  const primitive = new ChartProjectRoiPrimitive();
  linear(primitive);
  primitive.setModel({ lines: LINES.filter((line) => line.key !== "stop"), planTimeSec: 750 });
  primitive.views[0].renderer().draw(fakeTarget().target);
  assert.equal(primitive.hitStop({ x: 400, y: 200 }), false);
});

test("while dragging, the Stop line and label follow the drag price; clearing it goes back to the plan", () => {
  let updates = 0;
  const primitive = new ChartProjectRoiPrimitive();
  primitive.attached({
    chart: { timeScale: () => ({ timeToCoordinate: (time) => (time === 700 ? 200 : null) }) },
    series: { priceToCoordinate: (price) => 150 - (Number(price) - 100) * 10, data: () => BARS },
    requestUpdate() { updates += 1; },
  });
  primitive.setModel({ lines: LINES, planTimeSec: 750 });
  const before = updates;
  primitive.setDragStop({ price: 97, title: "Stop 97.00  −31%  105C $0.82  your stop" });
  assert.equal(updates, before + 1, "a drag move repaints at once");
  const { calls, target } = fakeTarget();
  primitive.views[0].renderer().draw(target);
  assert.deepEqual(calls.texts.map((item) => item.text), ["Target 110.00  +250%", "Entry 100.00  105C $1.20", "Stop 97.00  −31%  105C $0.82  your stop"]);
  assert.equal(primitive.boxes.stop.y, 180 - BOX.height / 2, "the box sits on the dragged line (y 180)");
  assert.equal(primitive.hitStop({ x: 400, y: 180 }), true, "the dragged line is the stop line");
  assert.equal(primitive.dragging(), true);
  primitive.setDragStop(null);
  assert.equal(primitive.dragging(), false);
  const back = fakeTarget();
  primitive.views[0].renderer().draw(back.target);
  assert.equal(back.calls.texts.at(-1).text, "Stop 95.00  −50%");
});

test("the Stop shows an up/down cursor under the mouse (Lightweight Charts hit test)", () => {
  const primitive = new ChartProjectRoiPrimitive();
  linear(primitive);
  primitive.setModel({ lines: LINES, planTimeSec: 750 });
  primitive.views[0].renderer().draw(fakeTarget().target);
  assert.deepEqual(primitive.hitTest(400, 201), { cursorStyle: "ns-resize", externalId: "project-roi-stop", zOrder: "top" });
  assert.equal(primitive.hitTest(400, 150), null);
});

test("a press arms a stop drag once it moves past 4 px, or a finger holds 200 ms", async () => {
  const { stopDragArmed, STOP_DRAG_HOLD_MS, STOP_DRAG_MOVE_PX } = await import("./chartProjectRoiPrimitive.js");
  assert.equal(STOP_DRAG_HOLD_MS, 200);
  assert.equal(STOP_DRAG_MOVE_PX, 4);
  assert.equal(stopDragArmed({ touch: false, dx: 0, dy: 3, heldMs: 900 }), false, "a mouse never arms by holding");
  assert.equal(stopDragArmed({ touch: false, dx: 0, dy: 5, heldMs: 10 }), true);
  assert.equal(stopDragArmed({ touch: false, dx: 5, dy: 0, heldMs: 10 }), true);
  assert.equal(stopDragArmed({ touch: true, dx: 1, dy: 2, heldMs: 150 }), false);
  assert.equal(stopDragArmed({ touch: true, dx: 1, dy: 2, heldMs: 200 }), true, "a finger held 200 ms");
  assert.equal(stopDragArmed({ touch: true, dx: 0, dy: -6, heldMs: 20 }), true);
});

// Review 2026-12-06: with the Stop dragged close to Entry, a tap on the Entry box is still the Entry tap (it opens the
// Entry box); the Stop line under it does not steal the press.
test("the Entry box wins over a Stop line that runs under it", () => {
  const primitive = new ChartProjectRoiPrimitive();
  linear(primitive);
  // Stop 99.90 is y 151, inside the Entry box (Entry line y 150).
  primitive.setModel({ lines: [LINES[0], LINES[1], { key: "stop", price: 99.9, title: "Stop 99.90  −5%" }], planTimeSec: 750 });
  primitive.views[0].renderer().draw(fakeTarget().target);
  const entry = primitive.boxes.entry;
  assert.ok(entry, "the Entry box was drawn");
  const onEntry = { x: entry.x + 3, y: 151 };
  assert.ok(onEntry.y >= entry.y && onEntry.y <= entry.y + entry.h, "the press is inside the Entry box");
  assert.equal(primitive.hitStop(onEntry), false, "a press on the Entry box is the Entry tap, not a stop drag");
  assert.equal(primitive.hitStop(onEntry, { touch: true }), false, "a finger on the Entry box too");
  assert.equal(primitive.hitStop({ x: 450, y: 151 }), true, "the Stop line away from the boxes is still the stop");
});

// Review 2026-12-06: the price scale is not part of the Stop line; a drag on the axis at the stop's level is the
// axis drag (price-scale zoom), not a stop drag.
test("the Stop line ends at the pane's right edge (the price scale is not the line)", () => {
  const primitive = new ChartProjectRoiPrimitive();
  linear(primitive);
  primitive.setModel({ lines: LINES, planTimeSec: 750 });
  primitive.views[0].renderer().draw(fakeTarget(600, 300).target);
  assert.equal(primitive.hitStop({ x: 595, y: 200 }), true, "inside the pane");
  assert.equal(primitive.hitStop({ x: 601, y: 200 }), false, "past the pane: the price scale");
  assert.equal(primitive.hitStop({ x: 640, y: 200 }, { touch: true }), false, "a finger on the price scale too");
  assert.equal(primitive.hitTest(620, 200), null, "no up/down cursor on the price scale");
});

// Re-review 2026-12-06: the Stop box can end 4 px from the pane edge; a finger's 10 px slop around it must still not
// reach onto the price scale.
test("a finger on the price scale beside the Stop label is not a stop drag", () => {
  const primitive = new ChartProjectRoiPrimitive();
  linear(primitive);
  primitive.setModel({ lines: LINES, planTimeSec: 750 });
  primitive.views[0].renderer().draw(fakeTarget(600, 300).target);
  primitive.boxes.stop = { x: 446, y: 193, w: 150, h: 14 };        // the box right up to the edge
  assert.equal(primitive.hitStop({ x: 598, y: 200 }, { touch: true }), true, "on the box, inside the pane");
  assert.equal(primitive.hitStop({ x: 604, y: 200 }, { touch: true }), false, "the slop past the edge is the price scale");
});

// Review 2026-12-06: a release commits the stop only after a real vertical move that changed the price by a cent.
// A finger held then lifted, a sideways swipe, or a move back to the same cent saves nothing and sends nothing.
test("a stop drag commits only after a vertical move that changed the stop by at least a cent", async () => {
  const { stopDragCommitPrice } = await import("./chartProjectRoiPrimitive.js");
  assert.equal(stopDragCommitPrice({ armed: true, maxDy: 30, startPrice: 95, price: 96.5 }), 96.5);
  assert.equal(stopDragCommitPrice({ armed: true, maxDy: 0, startPrice: 95, price: 95 }), null, "held, then lifted");
  assert.equal(stopDragCommitPrice({ armed: true, maxDy: 2, startPrice: 95, price: 95.2 }), null, "a sideways swipe (no vertical move)");
  assert.equal(stopDragCommitPrice({ armed: true, maxDy: 40, startPrice: 95, price: 95.004 }), null, "back to the same cent");
  assert.equal(stopDragCommitPrice({ armed: true, maxDy: 5, startPrice: 95, price: 95.01 }), 95.01, "one cent is a move");
  assert.equal(stopDragCommitPrice({ armed: false, maxDy: 30, startPrice: 95, price: 96 }), null, "never armed");
  assert.equal(stopDragCommitPrice({ armed: true, maxDy: 30, startPrice: 95, price: null }), null, "no price shown");
  assert.equal(stopDragCommitPrice({ armed: true, maxDy: 30, startPrice: null, price: 96 }), 96, "no start price: the move decides");
  assert.equal(stopDragCommitPrice({ armed: true, maxDy: -30, startPrice: 95, price: 94 }), 94, "upward moves count by size");
});

// 2026-12-07 drag a target ("Target also I want move up and down like SL"): hitLine names the plan line under a press
// (the Stop, or a target: T1..T6, a C/P Levels target, his own "mine"); never Entry, never a both-sides "c-"/"p-" line.
const TARGET_LINES = [
  { key: "entry", price: 100, title: "Entry 100.00  105C $1.20" },
  { key: "t1", price: 104, title: "T1 104.00  +40%" },
  { key: "target", price: 110, title: "T2 110.00  +250%" },
  { key: "lvl-112", price: 112, title: "T3 112.00  +300%" },
  { key: "stop", price: 95, title: "Stop 95.00  −50%" },
];

test("hitLine: a press on a target box or near its line names that target; the Stop is still the Stop", () => {
  const reports = [];
  const primitive = new ChartProjectRoiPrimitive({ onTargetBoxes: (boxes) => reports.push(boxes) });
  linear(primitive);
  primitive.setModel({ lines: TARGET_LINES, planTimeSec: 750 });
  primitive.views[0].renderer().draw(fakeTarget().target);
  const t1 = primitive.boxes.t1;
  assert.ok(t1, "the T1 box was drawn");
  assert.equal(primitive.hitLine({ x: t1.x + 3, y: t1.y + t1.h / 2 }), "t1", "on the T1 box");
  assert.equal(primitive.hitLine({ x: 400, y: 112 }), "t1", "near the T1 line (y 110)");
  assert.equal(primitive.hitLine({ x: 400, y: 52 }), "target", "near the T2 line (y 50)");
  assert.equal(primitive.hitLine({ x: 400, y: 31 }), "lvl-112", "a C/P Levels target (y 30)");
  assert.equal(primitive.hitLine({ x: 400, y: 202 }), "stop", "the Stop line");
  assert.equal(primitive.hitStop({ x: 400, y: 202 }), true);
  assert.equal(primitive.hitStop({ x: 400, y: 112 }), false, "a target is not the Stop");
  assert.equal(primitive.hitLine({ x: 400, y: 150 }), null, "Entry is never dragged");
  const entry = primitive.boxes.entry;
  assert.equal(primitive.hitLine({ x: entry.x + 3, y: entry.y + entry.h / 2 }, { touch: true }), null, "the Entry box is the Entry tap");
  assert.equal(primitive.hitLine({ x: 400, y: 80 }), null, "between lines");
  assert.equal(primitive.hitLine({ x: 100, y: 110 }), null, "left of where the plan starts");
  assert.equal(primitive.hitLine({ x: 620, y: 110 }, { touch: true }), null, "the price scale");
  // Every target box is reported for tests ("key=x,y,w,h|...").
  const last = reports.at(-1);
  for (const key of ["t1", "target", "lvl-112"]) {
    const box = primitive.boxes[key];
    assert.ok(last.split("|").includes(`${key}=${[box.x, box.y, box.w, box.h].map(Math.round).join(",")}`), `${key} in ${last}`);
  }
  assert.doesNotMatch(last, /entry=|stop=/);
  // An up/down cursor on a target too.
  assert.deepEqual(primitive.hitTest(400, 111), { cursorStyle: "ns-resize", externalId: "project-roi-t1", zOrder: "top" });
});

test("hitLine: two lines close together, the label box under the press wins, then the nearest line", () => {
  const primitive = new ChartProjectRoiPrimitive();
  linear(primitive);
  // T1 104.00 (y 110) and T2 104.30 (y 107): their boxes are stacked apart.
  primitive.setModel({ lines: [TARGET_LINES[0], { key: "t1", price: 104, title: "T1 104.00" }, { key: "target", price: 104.3, title: "T2 104.30" }], planTimeSec: 750 });
  primitive.views[0].renderer().draw(fakeTarget().target);
  const t1 = primitive.boxes.t1;
  const t2 = primitive.boxes.target;
  assert.equal(primitive.hitLine({ x: t1.x + 3, y: t1.y + t1.h / 2 }, { touch: true }), "t1");
  assert.equal(primitive.hitLine({ x: t2.x + 3, y: t2.y + t2.h / 2 }, { touch: true }), "target");
  assert.equal(primitive.hitLine({ x: 450, y: 109.5 }), "t1", "off the boxes: the nearest line");
  assert.equal(primitive.hitLine({ x: 450, y: 107.2 }), "target");
});

test("hitLine: both-sides lines (c- / p-) are never dragged", () => {
  const primitive = new ChartProjectRoiPrimitive();
  linear(primitive);
  primitive.setModel({ lines: [TARGET_LINES[0], { key: "c-t1", price: 104, title: "T1 104.00" }, { key: "p-stop", price: 95, title: "Stop 95.00" }], planTimeSec: 750 });
  primitive.views[0].renderer().draw(fakeTarget().target);
  assert.equal(primitive.hitLine({ x: 400, y: 110 }), null);
  assert.equal(primitive.hitLine({ x: 400, y: 200 }), null);
  assert.equal(primitive.hitTest(400, 110), null);
});

test("while a target is dragged, only that line and label follow the drag price", () => {
  const primitive = new ChartProjectRoiPrimitive();
  linear(primitive);
  primitive.setModel({ lines: TARGET_LINES, planTimeSec: 750 });
  primitive.setDragLine({ key: "t1", price: 106, title: "T1 106.00  +90%  105C $2.28  your target" });
  assert.equal(primitive.dragging(), true);
  assert.equal(primitive.dragKey(), "t1");
  const { calls, target } = fakeTarget();
  primitive.views[0].renderer().draw(target);
  assert.ok(calls.texts.some((item) => item.text === "T1 106.00  +90%  105C $2.28  your target"));
  assert.equal(primitive.boxes.t1.y, 90 - BOX.height / 2, "the T1 box sits on the dragged line (y 90)");
  assert.ok(calls.texts.some((item) => item.text === "Stop 95.00  −50%"), "the Stop is where it was");
  assert.equal(primitive.hitLine({ x: 400, y: 90 }), "t1", "the dragged line is still T1");
  primitive.setDragLine(null);
  assert.equal(primitive.dragging(), false);
  assert.equal(primitive.dragKey(), null);
  // The old Stop call still works and is the Stop's drag.
  primitive.setDragStop({ price: 97, title: "Stop 97.00" });
  assert.equal(primitive.dragKey(), "stop");
  primitive.setDragStop(null);
  assert.equal(primitive.dragging(), false);
});

test("his own target (key mine) takes the colors of its slot", () => {
  assert.equal(projectRoiLineStyle({ key: "mine", title: "T1 203.50  +40%  your target" }).line, "#9dffc4");
  assert.equal(projectRoiLineStyle({ key: "mine", title: "T3 212.00  your target" }).line, "#00e676");
});

// Review 2026-12-07: up to six targets plus the Stop, each with a 24 px finger band, covered about half a phone candle
// pane, and every press there was claimed (no pan, no long-tap crosshair). A finger now takes a target only on its label
// box; the Stop keeps its band (as before targets moved). A mouse keeps the 5 px line band (its up/down cursor shows it).
test("hitLine: a finger takes a target only on its label box; the Stop keeps its line band", () => {
  const primitive = new ChartProjectRoiPrimitive();
  linear(primitive);
  primitive.setModel({ lines: TARGET_LINES, planTimeSec: 750 });
  primitive.views[0].renderer().draw(fakeTarget().target);
  const t1 = primitive.boxes.t1;
  assert.equal(primitive.hitLine({ x: 400, y: 118 }, { touch: true }), null, "a finger 8 px from the T1 line pans the chart");
  assert.equal(primitive.hitLine({ x: 400, y: 110 }, { touch: true }), null, "on the T1 line, off its box: still the chart");
  assert.equal(primitive.hitLine({ x: t1.x + 3, y: t1.y + t1.h / 2 }, { touch: true }), "t1", "on the T1 box");
  assert.equal(primitive.hitLine({ x: t1.x + 3, y: t1.y - 8 }, { touch: true }), "t1", "a finger's slop around the box");
  assert.equal(primitive.hitLine({ x: 400, y: 208 }, { touch: true }), "stop", "the Stop line band, as before");
  assert.equal(primitive.hitLine({ x: 400, y: 112 }), "t1", "a mouse near the T1 line");
});

// Review 2026-12-07: a mostly sideways swipe that started on a target (a pan that drifted a few pixels) never saves
// a target and never moves a running trade's sell price. maxDx is passed for targets only; the Stop is unchanged.
test("a target drag commits only when the move was more up/down than sideways", async () => {
  const { stopDragCommitPrice } = await import("./chartProjectRoiPrimitive.js");
  assert.equal(stopDragCommitPrice({ armed: true, maxDy: 7, maxDx: 120, startPrice: 104, price: 104.3 }), null, "a swipe left that drifted 7 px");
  assert.equal(stopDragCommitPrice({ armed: true, maxDy: 30, maxDx: 12, startPrice: 104, price: 105 }), 105, "up with a little sideways");
  assert.equal(stopDragCommitPrice({ armed: true, maxDy: 30, maxDx: 30, startPrice: 104, price: 105 }), 105, "as much up as sideways");
  assert.equal(stopDragCommitPrice({ armed: true, maxDy: 7, startPrice: 95, price: 96 }), 96, "no maxDx (the Stop): as before");
});
