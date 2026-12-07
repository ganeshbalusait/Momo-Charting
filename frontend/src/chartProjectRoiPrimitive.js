// Project ROI drawn on the chart the way the trader's reference card shows it
// (2026-11-11): from the candle where the plan was made, a green zone up to
// the target and a red zone down to the stop, a line at entry / target / stop,
// and a label box at the left end of each line:
//   [Target 695.16  +497%]   [Entry 690.54  695C $0.21]   [Stop 689.81  −50%]
// Bounded overlay: no extra series, timers or network; native coordinates
// keep it aligned through pan, zoom and pane resize.

import { labelAt } from "./chartEntryTrade.js";

// Label box size, shared with the tests.
export const PROJECT_ROI_LABEL = { height: 14, padX: 4 };

// Dragging the Stop (2026-12-06): a press on it moves the stop once it has moved past STOP_DRAG_MOVE_PX, or, for a
// finger, once it has been held STOP_DRAG_HOLD_MS. Less than that is a tap (nothing happens on the Stop).
export const STOP_DRAG_HOLD_MS = 200;
export const STOP_DRAG_MOVE_PX = 4;
export function stopDragArmed({ touch = false, dx = 0, dy = 0, heldMs = 0 } = {}) {
  if (Math.hypot(Number(dx) || 0, Number(dy) || 0) > STOP_DRAG_MOVE_PX) return true;
  return Boolean(touch) && Number(heldMs) >= STOP_DRAG_HOLD_MS;
}

// What a release saves (review 2026-12-06): the dragged stop, only when the press really moved up or down (past
// STOP_DRAG_MOVE_PX at its farthest) and the stop ended at least a cent from where it was at the press. A finger
// held then lifted, a sideways swipe, or a move back to the same cent returns null: nothing saved, nothing sent.
// maxDx (review 2026-12-07, targets only): the farthest it went sideways. A press that went more sideways than up or
// down was a pan that drifted, not a target move: nothing saved, a running trade's sell price untouched.
export function stopDragCommitPrice({ armed = false, maxDy = 0, maxDx = null, startPrice = null, price = null } = {}) {
  const at = Number(price);
  if (!armed || price == null || !Number.isFinite(at) || at <= 0) return null;
  if (!(Math.abs(Number(maxDy) || 0) > STOP_DRAG_MOVE_PX)) return null;
  if (maxDx != null && Math.abs(Number(maxDx) || 0) > Math.abs(Number(maxDy) || 0)) return null;
  const start = Number(startPrice);
  if (startPrice != null && Number.isFinite(start) && start > 0 && Math.round(Math.abs(at - start) * 100) < 1) return null;
  return at;
}

const STYLE = {
  // Three targets (t1 nearest, target = the slider target, t3 farthest).
  t1: { line: "#9dffc4", text: "#9dffc4", box: "rgba(6, 40, 20, 0.92)", dash: [3, 4] },
  target: { line: "#3dff8a", text: "#3dff8a", box: "rgba(6, 40, 20, 0.92)", dash: [6, 4] },
  t3: { line: "#00e676", text: "#00e676", box: "rgba(6, 40, 20, 0.92)", dash: [10, 4] },
  // Runner targets past T3 (T4-T6): teal, long dash.
  t4: { line: "#26c6da", text: "#7fe7f2", box: "rgba(4, 34, 40, 0.92)", dash: [14, 5] },
  t5: { line: "#00acc1", text: "#5fd8e6", box: "rgba(4, 34, 40, 0.92)", dash: [18, 6] },
  t6: { line: "#0097a7", text: "#4fc3d1", box: "rgba(4, 34, 40, 0.92)", dash: [22, 6] },
  entry: { line: "#e8f4ff", text: "#e8f4ff", box: "rgba(16, 26, 44, 0.92)", dash: [] },
  stop: { line: "#ff5a6a", text: "#ff8a95", box: "rgba(48, 10, 16, 0.92)", dash: [] },
};

// Both-sides plans prefix keys "c-" (call) and "p-" (put); the colors follow
// the base key.
const baseKey = (key) => String(key || "").replace(/^[cp]-/, "");
// C/P Levels targets (2026-12-03) are keyed "lvl-<strike>"; they take the
// colors of their slot (T1 / T2 / T3..., from the label) like any other target.
// Without this they fell back to the white Entry style (his IBM screenshot,
// "Why I see targets are white?").
const SLOT_STYLE = { 1: "t1", 2: "target", 3: "t3", 4: "t4", 5: "t5", 6: "t6" };
// His dragged target (key "mine", 2026-12-07) takes its slot's colors the same way.
export function projectRoiLineStyle(line) {
  const key = baseKey(line?.key);
  if (STYLE[key]) return STYLE[key];
  if (key.startsWith("lvl-") || key === "mine") {
    const slot = /^T(\d)\b/.exec(String(line?.title || ""));
    return STYLE[SLOT_STYLE[slot ? Number(slot[1]) : 0]] || STYLE.target;
  }
  return STYLE.entry;
}
const styleOf = (key, title) => projectRoiLineStyle({ key, title });

// The plan lines a press may drag (2026-12-07): the Stop and every target (T1..T6, a C/P Levels target, his own
// "mine"). Never Entry (a tap there trades it), never a both-sides "c-" / "p-" line (which side would it move?).
export function projectRoiDraggableKey(key) {
  const name = String(key || "");
  return name === "stop" || name === "mine" || name === "target" || /^t[1-6]$/.test(name) || name.startsWith("lvl-");
}

// Bar the plan starts on: the last bar at or before the plan time; the first
// bar when the plan is older than the loaded tape.
export function projectRoiStartTime(bars = [], planTimeSec = 0) {
  if (!Array.isArray(bars) || !bars.length) return null;
  const at = Number(planTimeSec) || 0;
  let found = null;
  for (const bar of bars) {
    const time = Number(bar?.time);
    if (!Number.isFinite(time)) continue;
    if (time <= at) found = time; else break;
  }
  return found ?? Number(bars[0]?.time);
}

// Label boxes stacked so none overlaps another: walk them top to bottom and
// push each one below the previous box when they would touch.
export function layoutProjectRoiLabels(items = [], { height = 18, gap = 2, top = 0, bottom = Infinity } = {}) {
  const placed = items
    .filter((item) => Number.isFinite(item?.y))
    .map((item) => ({ ...item, boxY: item.y - height / 2 }))
    .sort((left, right) => left.boxY - right.boxY);
  let floor = top;
  for (const item of placed) {
    item.boxY = Math.max(item.boxY, floor);
    floor = item.boxY + height + gap;
  }
  const overflow = placed.length ? placed.at(-1).boxY + height - bottom : 0;
  if (overflow > 0) placed.forEach((item) => { item.boxY -= overflow; });
  return placed;
}

export class ChartProjectRoiPrimitive {
  // onDrawn(keys): called with "target|entry|stop" (the label boxes actually
  // drawn inside the pane) whenever that set changes - read by tests.
  // onLabelClick(key): a click / tap on a label box (2026-11-30: tapping Entry trades it in the Ticker trader).
  // onColors("key=#color|..."): the color each drawn label box got, for tests (the chart is a canvas).
  // onStopBox("x,y,w,h"): where the Stop box is in the pane, for tests (2026-12-06 drag the Stop).
  // onTargetBoxes("t1=x,y,w,h|mine=x,y,w,h"): where each target box is, for tests (2026-12-07 drag a target).
  constructor({ onDrawn = null, onLabelClick = null, onEntryBox = null, onColors = null, onStopBox = null, onTargetBoxes = null } = {}) {
    this.onDrawn = onDrawn;
    this.onColors = onColors;
    this.onLabelClick = onLabelClick;
    // onEntryBox("x,y,w,h"): where the Entry box is in the pane, for tests (the chart is a canvas).
    this.onEntryBox = onEntryBox;
    this.entryBoxKey = null;
    this.onStopBox = onStopBox;
    this.stopBoxKey = null;
    this.onTargetBoxes = onTargetBoxes;
    this.targetBoxesKey = null;
    // The line he drags and its price while he drags it ({key, price, title}; the Stop or a target), null otherwise.
    this.drag = null;
    this.lastStartX = null;
    // The pane's width at the last draw: the Stop line ends there (the price scale is not the line).
    this.paneWidth = null;
    this.boxes = {};
    this.clickHandler = (param) => {
      const key = labelAt(this.boxes, param?.point);
      if (key) this.onLabelClick?.(key);
    };
    this.drawnKeys = null;
    this.model = null;
    this.chart = null;
    this.series = null;
    this.requestUpdate = null;
    this.renderer = { draw: (target) => this.draw(target) };
    this.views = [{ zOrder: () => "top", renderer: () => this.renderer }];
  }

  attached({ chart, series, requestUpdate }) {
    this.chart = chart;
    this.series = series;
    this.requestUpdate = requestUpdate;
    if (this.onLabelClick) chart?.subscribeClick?.(this.clickHandler);
    requestUpdate();
  }

  detached() {
    try { this.chart?.unsubscribeClick?.(this.clickHandler); } catch { /* chart already gone */ }
    this.boxes = {};
    this.drag = null;
    this.chart = null;
    this.series = null;
    this.requestUpdate = null;
  }

  // model: { lines: [{key, price, title}], planTimeSec }
  setModel(model) {
    this.model = model && Array.isArray(model.lines) && model.lines.length ? model : null;
    this.requestUpdate?.();
  }

  // While a plan line is dragged (the Stop 2026-12-06, a target 2026-12-07): that line, its label and box follow
  // `drag.price` / `drag.title` with no React render and no other line moving. null ends the drag (the plan's own
  // line is drawn again).
  setDragLine(drag) {
    const price = Number(drag?.price);
    const key = String(drag?.key || "");
    this.drag = drag && key && Number.isFinite(price) && price > 0 ? { key, price, title: String(drag.title || "") } : null;
    this.requestUpdate?.();
  }

  // The Stop's own drag (2026-12-06), kept for its callers.
  setDragStop(drag) {
    this.setDragLine(drag ? { ...drag, key: "stop" } : null);
  }

  dragging() {
    return Boolean(this.drag);
  }

  // The key of the line being dragged ("stop", "t1", "mine"...), null when none.
  dragKey() {
    return this.drag ? this.drag.key : null;
  }

  // Which plan line a press at `point` (pane media pixels) is on: its label box, or near its line right of where the
  // plan starts. "stop", a target's key, or null (2026-12-07; it was the Stop only). A finger gets more room than a
  // mouse (the boxes are only 14 px tall). Two lines close together: the label box under the press wins, then the
  // nearest line. A finger takes a target only on its label box (review 2026-12-07: six target bands plus the Stop's
  // covered half a phone pane, and every press there lost the pan and the long-tap crosshair); the Stop keeps its band. A press on the Entry box is always the Entry tap, even with a line dragged close under it (review
  // 2026-12-06), and the lines end at the pane's right edge, so a drag on the price scale stays the axis drag.
  hitLine(point, { touch = false } = {}) {
    if (!point || !this.series || !this.model) return null;
    const x = Number(point.x);
    const y = Number(point.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    if (labelAt(this.boxes, point) === "entry") return null;
    const lines = this.model.lines.filter((item) => projectRoiDraggableKey(item.key));
    if (!lines.length) return null;
    const width = Number(this.paneWidth);
    if (Number.isFinite(width) && width > 0 && x > width) return null;   // the price scale is not a plan line
    const slop = touch ? 10 : 2;
    let onBox = null;
    for (const line of lines) {
      const box = this.boxes[line.key];
      if (!box || x < box.x - slop || x > box.x + box.w + slop) continue;
      const off = y < box.y ? box.y - y : y > box.y + box.h ? y - (box.y + box.h) : 0;
      if (off <= slop && (!onBox || off < onBox.off)) onBox = { key: line.key, off };
    }
    if (onBox) return onBox.key;
    if (x < (this.lastStartX ?? 0)) return null;
    const near = touch ? 12 : 5;
    let onLine = null;
    for (const line of lines) {
      if (touch && line.key !== "stop") continue;          // a finger: a target's box only (above)
      const lineY = this.series.priceToCoordinate(this.drag?.key === line.key ? this.drag.price : line.price);
      if (lineY == null || !Number.isFinite(lineY)) continue;
      const off = Math.abs(y - lineY);
      if (off <= near && (!onLine || off < onLine.off)) onLine = { key: line.key, off };
    }
    return onLine ? onLine.key : null;
  }

  // Is a press on the Stop (2026-12-06)? Kept for its callers and tests.
  hitStop(point, options = {}) {
    return this.hitLine(point, options) === "stop";
  }

  // Lightweight Charts asks this under the mouse: the Stop and every target get an up/down cursor.
  hitTest(x, y) {
    const key = this.hitLine({ x, y });
    return key ? { cursorStyle: "ns-resize", externalId: `project-roi-${key}`, zOrder: "top" } : null;
  }

  updateAllViews() {}

  paneViews() {
    return this.views;
  }

  // App.jsx owns the price range (it keeps the plan's prices in view).
  autoscaleInfo() {
    return null;
  }

  startX(width) {
    const timeScale = this.chart?.timeScale?.();
    const bars = typeof this.series?.data === "function" ? this.series.data() : [];
    const start = projectRoiStartTime(bars, this.model?.planTimeSec);
    const x = start == null ? null : timeScale?.timeToCoordinate?.(start);
    // Older than the visible window: start at the left edge. Never so far
    // right that the zones vanish; the label boxes clamp separately.
    const left = x == null || !Number.isFinite(x) ? 0 : x;
    return Math.max(0, Math.min(left, width - 40));
  }

  draw(target) {
    if (!this.series || !this.model) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize: { width, height } }) => {
      const drag = this.drag;
      const byKey = Object.fromEntries(this.model.lines.map((line) => {
        const shown = drag && line.key === drag.key ? { ...line, price: drag.price, title: drag.title || line.title } : line;
        return [line.key, { ...shown, y: this.series.priceToCoordinate(shown.price) }];
      }));
      const entry = byKey.entry;
      if (!entry || entry.y == null) return;
      const x0 = this.startX(width);
      this.lastStartX = x0;
      this.paneWidth = width;
      const right = Math.max(x0, width);
      ctx.save();
      // No shaded zones (his call, 2026-11-11: "no need background color"):
      // only the lines and their label boxes are drawn.
      // Lines.
      for (const line of Object.values(byKey)) {
        if (line.y == null || line.y < -2 || line.y > height + 2) continue;
        const style = styleOf(line.key, line.title);
        ctx.strokeStyle = style.line;
        ctx.lineWidth = line.key === "entry" ? 1 : 1.5;
        ctx.setLineDash(style.dash);
        ctx.beginPath();
        ctx.moveTo(x0, Math.round(line.y) + 0.5);
        ctx.lineTo(right, Math.round(line.y) + 0.5);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      // Label boxes at the left end of each line, never overlapping.
      // Compact boxes (his ask, 2026-11-11: "reduce the font and space for
      // target and stop"): 14 px tall, 4 px side padding, 1 px apart.
      const boxHeight = PROJECT_ROI_LABEL.height;
      const padX = PROJECT_ROI_LABEL.padX;
      ctx.textBaseline = "middle";
      // The boxes carry the contract prices for the broker, so they are long;
      // on a narrow phone pane step the font down until the widest one fits,
      // then keep every box inside the pane.
      const titles = Object.values(byKey).map((line) => String(line.title || ""));
      let widest = 0;
      for (const size of [9, 8, 7]) {
        ctx.font = `bold ${size}px ui-monospace, Consolas, monospace`;
        widest = Math.max(0, ...titles.map((text) => Math.ceil(ctx.measureText(text).width) + padX * 2));
        if (widest <= width - 8) break;
      }
      const boxX = Math.max(2, Math.min(x0 + 4, width - widest - 4));
      const visible = Object.values(byKey).filter((line) => line.y != null && line.y > -boxHeight && line.y < height + boxHeight);
      const placed = layoutProjectRoiLabels(visible, { height: boxHeight, gap: 1, top: 2, bottom: height - 2 });
      const drawnKeys = placed.filter((item) => item.y >= 0 && item.y <= height).map((item) => item.key).join("|");
      if (drawnKeys !== this.drawnKeys) {
        this.drawnKeys = drawnKeys;
        this.onDrawn?.(drawnKeys);
      }
      const colors = placed.map((item) => `${item.key}=${styleOf(item.key, item.title).line}`).join("|");
      if (colors !== this.drawnColors) {
        this.drawnColors = colors;
        this.onColors?.(colors);
      }
      const boxes = {};
      for (const item of placed) {
        const style = styleOf(item.key, item.title);
        const text = String(item.title || "");
        const boxWidth = Math.ceil(ctx.measureText(text).width) + padX * 2;
        boxes[item.key] = { x: boxX, y: item.boxY, w: boxWidth, h: boxHeight };
        ctx.fillStyle = style.box;
        ctx.fillRect(boxX, item.boxY, boxWidth, boxHeight);
        ctx.strokeStyle = style.line;
        ctx.lineWidth = 1;
        ctx.strokeRect(boxX + 0.5, item.boxY + 0.5, boxWidth - 1, boxHeight - 1);
        ctx.fillStyle = style.text;
        ctx.fillText(text, boxX + padX, item.boxY + boxHeight / 2 + 0.5);
      }
      this.boxes = boxes;
      // A 5th number: the Entry LINE's own y. The boxes are stacked so they never overlap (a Stop dragged next to
      // Entry nudges the Entry box), so tests check the line, which moves only when the chart pans or re-fits.
      const entryLineY = byKey.entry?.y;
      const entryBox = boxes.entry ? [boxes.entry.x, boxes.entry.y, boxes.entry.w, boxes.entry.h, Number.isFinite(entryLineY) ? entryLineY : -1].map(Math.round).join(",") : "";
      if (entryBox !== this.entryBoxKey) {
        this.entryBoxKey = entryBox;
        this.onEntryBox?.(entryBox);
      }
      const stopBox = boxes.stop ? [boxes.stop.x, boxes.stop.y, boxes.stop.w, boxes.stop.h].map(Math.round).join(",") : "";
      if (stopBox !== this.stopBoxKey) {
        this.stopBoxKey = stopBox;
        this.onStopBox?.(stopBox);
      }
      const targetBoxes = Object.entries(boxes)
        .filter(([key]) => key !== "stop" && projectRoiDraggableKey(key))
        .map(([key, box]) => `${key}=${[box.x, box.y, box.w, box.h].map(Math.round).join(",")}`)
        .join("|");
      if (targetBoxes !== this.targetBoxesKey) {
        this.targetBoxesKey = targetBoxes;
        this.onTargetBoxes?.(targetBoxes);
      }
      ctx.restore();
    });
  }
}
