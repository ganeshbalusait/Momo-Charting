import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const appSource = readFileSync(new URL("./App.jsx", import.meta.url), "utf8");
const cssSource = readFileSync(new URL("./index.css", import.meta.url), "utf8");

// The vertTouchDrag assertion below passed for the entire time the phone chart
// could not be moved up or down: the OPTION was set, but nothing ever set
// `touch-action` on the chart, so it computed to `auto` and the BROWSER claimed
// every vertical drag as a scroll of the nearest scrollable ancestor
// (.scanner-results-view). Lightweight Charts never saw the moves. A JS-only
// guard is therefore not enough - the CSS half has to be asserted too.
test("the chart surface owns touch gestures instead of the browser", () => {
  const rule = /@media \(any-pointer: coarse\)[^{]*\{[\s\S]{0,400}?\.oi-finder-chart-canvas\s*\{[^}]*touch-action:\s*none/;
  assert.match(cssSource, rule);
  // It must NOT sit on .oi-finder-candle-chart: that wrapper also contains the
  // drawing rail, which needs normal tap handling.
  assert.doesNotMatch(cssSource, /\.oi-finder-candle-chart\s*\{[^}]*touch-action:\s*none/);
});

// TradingView mobile: long-press raises the crosshair, drag moves it, RELEASE
// dismisses it. The library default (OnNextTap) left the crosshair latched, so
// the OHLC readout froze on the inspected bar and later drags moved the
// crosshair instead of panning.
test("the mobile crosshair releases when the finger lifts", () => {
  assert.match(appSource, /trackingMode:\s*\{\s*exitMode:\s*TrackingModeExitMode\.OnTouchEnd\s*\}/);
  assert.match(appSource, /import \{[^}]*TrackingModeExitMode[^}]*\} from "lightweight-charts"/);
});

// Lightweight Charts 5.x derives the "treat a vertical finger drag as page
// scroll" behaviour of BOTH the candle pane and the right price axis from the
// single handleScroll.vertTouchDrag option (PaneWidget and PriceAxisWidget each
// build their MouseEventHandler with `() => !handleScroll.vertTouchDrag`).
// Turning it off to keep a swipe over the candles scrolling the page therefore
// also froze the price axis, so on a phone nothing could move the chart up or
// down. TradingView gives the chart the gesture; so do we.
test("a vertical finger drag drives the chart instead of scrolling the page", () => {
  assert.match(appSource, /horzTouchDrag: true,[\s\S]{0,900}?\n\s*vertTouchDrag: true,/);
  // The prop that turned it off is gone: neither passed, declared, nor read.
  assert.doesNotMatch(appSource, /vertTouchDrag: !allowPageScroll/);
  assert.doesNotMatch(appSource, /^\s+allowPageScroll(,| = false,)$/m);
});

// The custom body pan is mouse-only, so a touch drag is panned natively by the
// library and nothing claims the axes the way applyBodyDragTimePan does. Left
// unclaimed, the autoscale pass treats the pan as an idle view and snaps the
// candles back mid-gesture.
test("a touch pan claims manual ownership of the axes it moved", () => {
  assert.match(
    appSource,
    /if \(touchDragActive\) \{[\s\S]{0,400}?claimManualTimeNavigation\(\);[\s\S]{0,400}?manualPriceNavigationRef\.current = true;/,
  );
});

test("the touch-drag flag is armed on pointerdown and cleared when the drag ends", () => {
  assert.match(appSource, /touchDragActive = event\.pointerType === "touch";/);
  // chartPointerOnTimeScale joined this reset group when the bottom time axis
  // was exempted from the custom body pan (it previously armed BOTH the custom
  // logical pan and the library's own scaleTimeTo, two writers per mousemove).
  // Every pointer flag must still be cleared together when a drag ends.
  assert.match(appSource, /chartPointerActive = false;\s*\n\s*chartPointerOnPriceScale = false;\s*\n\s*chartPointerOnTimeScale = false;\s*\n\s*touchDragActive = false;/);
});

// Regression guard for the rest of the TradingView-parity gesture set: pinch to
// zoom, and a drag on either axis scales that axis.
test("pinch zoom and axis drag scaling stay enabled", () => {
  assert.match(appSource, /handleScale: \{[\s\S]{0,600}?axisPressedMouseMove: true,[\s\S]{0,600}?pinch: true,/);
});

test("a steady mobile long press opens the prefilled price-alert editor", () => {
  assert.match(appSource, /touchAlertTimer = window\.setTimeout\(\(\) => \{[\s\S]{0,700}?OI_PRICE_ALERT_DRAFT_EVENT[\s\S]{0,700}?CHART_TOUCH_ALERT_HOLD_MS/);
  assert.match(appSource, /touchAlertGestureShouldCancel\([\s\S]{0,300}?clearTouchAlertHold\(\)/);
  assert.match(appSource, /chartHost\.addEventListener\("pointerdown", beginTouchAlertHold, \{ capture: true \}\)/);
  assert.match(appSource, /chartHost\.removeEventListener\("pointerdown", beginTouchAlertHold, \{ capture: true \}\)/);
});

// 2026-12-06 drag the ROI Stop: the press is claimed on the chart wrapper BEFORE App's own handlers, so a stop drag
// never arms the mouse body pan (releaseAutomaticTimeFrame), never starts the 550 ms phone price alert
// (beginTouchAlertHold, on the inner chartHost) and never reaches Lightweight Charts (no touch pan, no crosshair).
test("a Stop drag is claimed before the chart's pan and the phone price-alert hold", () => {
  const at = (pattern) => {
    const index = appSource.search(pattern);
    assert.ok(index >= 0, `missing ${pattern}`);
    return index;
  };
  const claim = at(/interactionHost\?\.addEventListener\("pointerdown", claimStopDrag, \{ capture: true \}\)/);
  assert.ok(claim < at(/interactionHost\?\.addEventListener\("pointerdown", releaseAutomaticTimeFrame, \{ capture: true \}\)/));
  const mouse = at(/interactionHost\?\.addEventListener\("mousedown", blockDuringStopDrag, \{ capture: true \}\)/);
  assert.ok(mouse < at(/interactionHost\?\.addEventListener\("mousedown", releaseAutomaticTimeFrame, \{ capture: true \}\)/));
  at(/interactionHost\?\.addEventListener\("touchstart", blockDuringStopDrag, \{ capture: true, passive: false \}\)/);
  at(/interactionHost\?\.addEventListener\("touchmove", blockDuringStopDrag, \{ capture: true, passive: false \}\)/);
  // Same element, same phase as releaseAutomaticTimeFrame: only stopImmediatePropagation keeps it from running.
  assert.match(appSource, /const claimStopDrag = \(event\) => \{[\s\S]{0,1600}?chartLabelDragRef\.current[\s\S]{0,600}?\.hit\([\s\S]{0,400}?event\.stopImmediatePropagation\(\);/);
  assert.match(appSource, /const blockDuringStopDrag = \(event\) => \{[\s\S]{0,200}?event\.stopImmediatePropagation\(\);[\s\S]{0,120}?event\.preventDefault\(\);/);
  // Only presses on the chart itself, never on the ROI card or the Entry box drawn over it.
  assert.match(appSource, /const claimStopDrag = \(event\) => \{[\s\S]{0,900}?chartHost\.contains\(event\.target\)/);
  // The price under the finger comes from the candle pane's own box (the chart host has padding).
  assert.match(appSource, /chart\.panes\(\)\[0\]\?\.getHTMLElement\?\.\(\)[\s\S]{0,200}?getBoundingClientRect\(\)/);
  assert.match(appSource, /candleSeries\.coordinateToPrice\(/);
  for (const name of ["claimStopDrag", "blockDuringStopDrag"]) {
    assert.match(appSource, new RegExp(String.raw`interactionHost\?\.removeEventListener\("(pointerdown|mousedown)", ${name}`));
  }
  assert.match(appSource, /const chartLabelDragRef = useRef\(null\);/);
  assert.match(appSource, /<ChartProjectRoiCard[\s\S]{0,1200}?labelDragRef=\{chartLabelDragRef\}/);
});

// The card moves only the Stop line, its label and its axis tag while the finger moves: no plan save, no price-range
// re-fit (the scale would slide under the finger). One save on release.
test("a Stop drag never re-fits the price scale or saves the plan mid-drag", () => {
  const card = readFileSync(new URL("./ChartProjectRoiCard.jsx", import.meta.url), "utf8");
  const move = /move: \(price\) => \{([\s\S]*?)\n {6}\},\n/.exec(card);
  assert.ok(move, "the card's drag move()");
  assert.doesNotMatch(move[1], /onPlanPricesChange|updatePlan|savePlans|autoscaleRef/);
  assert.match(move[1], /setDragStop\(/);
  assert.match(move[1], /drawnRef\.current\.get\("stop"\)\?\.applyOptions\(\{ price/);
  const end = /end: \(price\) => \{([\s\S]*?)\n {6}\},\n/.exec(card);
  assert.ok(end, "the card's drag end()");
  assert.equal((end[1].match(/updatePlanRef\.current\(/g) || []).length, 1, "one plan save on release");
  assert.match(end[1], /updatePlanRef\.current\(\{ stop:/);
});

// 2026-12-06 (e2e "no pan mid-drag" failing 2 runs in 3 on a phone): the chart's price scale is still on the library's
// autoscale until the first fit that changes it by 2%, so a study stage arriving or a live tick printing a new low re-fit
// the scale WHILE the finger held the Stop (Entry line 32 px off in a forced repro). The press holds the scale: library
// autoscale off for the drag (put back on release when it was on) and the app's own candle fit waits until release.
test("a Stop drag holds the price scale still from the press to the release", () => {
  const claim = /const claimStopDrag = \(event\) => \{([\s\S]*?)\n {4}\};\n/.exec(appSource);
  assert.ok(claim, "claimStopDrag");
  assert.match(claim[1], /holdPriceScaleForStopDrag\(\)/, "the press holds the scale");
  const hold = /const holdPriceScaleForStopDrag = \(\) => \{([\s\S]*?)\n {4}\};\n/.exec(appSource);
  assert.ok(hold, "holdPriceScaleForStopDrag");
  assert.match(hold[1], /priceScaleHeldForStopDrag = true;/);
  assert.match(hold[1], /\.options\(\)\.autoScale/, "remembers whether library autoscale was on");
  assert.match(hold[1], /applyOptions\(\{ autoScale: false \}\)/, "library autoscale off for the drag");
  const end = /const endStopDrag = \(commit\) => \{([\s\S]*?)\n {4}\};\n/.exec(appSource);
  assert.ok(end, "endStopDrag");
  assert.match(end[1], /releasePriceScaleAfterStopDrag\(drag\)/, "the release lets the scale go");
  const release = /const releasePriceScaleAfterStopDrag = \(drag\) => \{([\s\S]*?)\n {4}\};\n/.exec(appSource);
  assert.ok(release, "releasePriceScaleAfterStopDrag");
  assert.match(release[1], /priceScaleHeldForStopDrag = false;/);
  assert.match(release[1], /if \(drag\.autoScaleWasOn\)[^\n]*applyOptions\(\{ autoScale: true \}\)/, "autoscale back on only when it was on");
  assert.match(release[1], /scheduleVisibleCandlePriceRange\(\)/, "a fit skipped during the drag runs after it");
  // The app's own fit (live ticks, study stages, layout) does not write the scale mid-drag.
  const fit = /const fitVisibleCandlesToPriceScale = \(\) => \{\n {6}candlePriceRangeFrame = 0;\n {6}if \(priceScaleHeldForStopDrag\) return;/.exec(appSource);
  assert.ok(fit, "fitVisibleCandlesToPriceScale bails while a Stop drag holds the scale");
  // Declared before the fit routine that reads it.
  assert.ok(appSource.indexOf("let priceScaleHeldForStopDrag = false;") > 0
    && appSource.indexOf("let priceScaleHeldForStopDrag = false;") < appSource.indexOf("const fitVisibleCandlesToPriceScale = () => {"));
});

// Review 2026-12-06: a release saves the stop only after a real vertical move that changed it by a cent. A finger held
// then lifted (it arms for the look), or a sideways swipe, ends with end(null): nothing saved, nothing sent.
test("a Stop drag release commits only through stopDragCommitPrice (vertical move + a cent changed)", () => {
  assert.match(appSource, /import \{[^}]*\bstopDragCommitPrice\b[^}]*\} from "\.\/chartProjectRoiPrimitive\.js";/);
  const end = /const endStopDrag = \(commit\) => \{([\s\S]*?)\n {4}\};\n/.exec(appSource);
  assert.ok(end, "endStopDrag");
  assert.match(end[1], /chartLabelDragRef\.current\?\.end\(commit \? stopDragCommitPrice\(\{[\s\S]*?armed: drag\.armed[\s\S]*?maxDy: drag\.maxDy[\s\S]*?startPrice: drag\.startPrice[\s\S]*?price: drag\.price[\s\S]*?\}\) : null\)/);
  const move = /const moveStopDrag = \(event\) => \{([\s\S]*?)\n {4}\};\n/.exec(appSource);
  assert.ok(move, "moveStopDrag");
  assert.match(move[1], /drag\.maxDy = Math\.max\(drag\.maxDy, Math\.abs\(/, "the farthest vertical move is kept");
  const claim = /const claimStopDrag = \(event\) => \{([\s\S]*?)\n {4}\};\n/.exec(appSource);
  assert.match(claim[1], /startPrice: [^\n]*drag\.stopPrice\?\.\(\)/, "the stop at the press");
  assert.match(claim[1], /maxDy: 0/);
});

// Review 2026-12-06: the option stop price goes to the running trade only for its own contract.
test("the card's move-stop passes its contract so a different running contract gets the stock stop only", () => {
  const card = readFileSync(new URL("./ChartProjectRoiCard.jsx", import.meta.url), "utf8");
  assert.match(card, /moveStopRequest\(run, priced, contract\)/);
  assert.match(card, /sendRunningStopRef\.current\(tickerRef\.current, side, priced, resultRef\.current\?\.contract\?\.symbol/);
  assert.match(card, /stopPrice: \(\) =>/);
});

// 2026-12-07 drag a target ("Target also I want move up and down like SL"): the same gesture as the Stop. The press
// remembers WHICH line it hit (the card's hit names it), and the move and release go to that line: the Stop's own
// move/end, or the card's moveTarget/endTarget with the key. The commit rule and the held price scale are shared.
test("a target drag uses the Stop's gesture and passes the pressed line's key on", () => {
  const claim = /const claimStopDrag = \(event\) => \{([\s\S]*?)\n {4}\};\n/.exec(appSource);
  assert.ok(claim, "claimStopDrag");
  assert.match(claim[1], /const key = [^\n]*\.hit\(pressedAt, touch\)/, "the press asks which line");
  assert.match(claim[1], /if \(!key\) return;/);
  assert.match(claim[1], /\n {8}key,\n/, "the drag keeps the key");
  assert.match(claim[1], /lineY\?\.\(key\)/, "a target keeps its distance from the finger too");
  assert.match(claim[1], /linePrice\?\.\(key\)/, "a target's price at the press");
  const apply = /const applyStopDragMove = \(\) => \{([\s\S]*?)\n {4}\};\n/.exec(appSource);
  assert.ok(apply, "applyStopDragMove");
  assert.match(apply[1], /drag\.key === "stop"[\s\S]*?\.move\(price\)[\s\S]*?\.moveTarget\?\.\(drag\.key, price\)/);
  const end = /const endStopDrag = \(commit\) => \{([\s\S]*?)\n {4}\};\n/.exec(appSource);
  assert.match(end[1], /\.endTarget\?\.\(drag\.key, commit \? stopDragCommitPrice\(\{[\s\S]*?armed: drag\.armed[\s\S]*?maxDy: drag\.maxDy[\s\S]*?startPrice: drag\.startPrice[\s\S]*?price: drag\.price[\s\S]*?\}\) : null\)/);
  assert.match(end[1], /releasePriceScaleAfterStopDrag\(drag\)/, "the release lets the scale go for a target too");
});

test("a target drag moves only that line mid-drag and saves his target once on release", () => {
  const card = readFileSync(new URL("./ChartProjectRoiCard.jsx", import.meta.url), "utf8");
  const move = /moveTarget: \(key, price\) => \{([\s\S]*?)\n {6}\},\n/.exec(card);
  assert.ok(move, "the card's moveTarget()");
  assert.doesNotMatch(move[1], /onPlanPricesChange|updatePlan|savePlans|autoscaleRef/);
  assert.match(move[1], /setDragLine\(\{ key, price: at/);
  assert.match(move[1], /drawnRef\.current\.get\(key\)\?\.applyOptions\(\{ price: at \}\)/);
  const end = /endTarget: \(key, price\) => \{([\s\S]*?)\n {6}\},\n/.exec(card);
  assert.ok(end, "the card's endTarget()");
  assert.equal((end[1].match(/updatePlanRef\.current\(/g) || []).length, 1, "one plan save on release");
  assert.match(end[1], /updatePlanRef\.current\(\{ target: at, targetKey: projectRoiDraggedTargetKey\(/);
  assert.match(end[1], /sendRunningTargetRef\.current\(tickerRef\.current, side, at\)/);
  // The card's own target controls clear the dragged key; its ↺ auto takes his target off a running trade too.
  // (review 2026-12-07: through setTypedTarget, whose projectRoiTypedTarget saves { target, targetKey: null })
  assert.match(card, /setTypedTarget\(Number\(event\.target\.value\)\)/);
  assert.match(card, /updatePlan\(\{ target: null, targetKey: null \}\);\n\s*sendRunningTarget\(ticker, result\.side, null\);/);
});

// Review 2026-12-07: a pan that started on a target and drifted a few pixels up or down never moves the target. The
// press tracks how far it went sideways (maxDx) and only a target's release passes it to the commit rule.
test("a target release passes the sideways distance to the commit rule; the Stop's does not", () => {
  const claim = /const claimStopDrag = \(event\) => \{([\s\S]*?)\n {4}\};\n/.exec(appSource);
  assert.match(claim[1], /\n {8}maxDx: 0,\n/, "the press starts at no sideways move");
  const move = /const moveStopDrag = \(event\) => \{([\s\S]*?)\n {4}\};\n/.exec(appSource);
  assert.match(move[1], /drag\.maxDx = Math\.max\(drag\.maxDx, Math\.abs\(Number\(event\.clientX\) - drag\.startX\) \|\| 0\);/);
  const finish = /const finishStopDrag = \(event\) => \{([\s\S]*?)\n {4}\};\n/.exec(appSource);
  assert.match(finish[1], /stopDrag\.maxDx = Math\.max\(stopDrag\.maxDx, Math\.abs\(Number\(event\.clientX\) - stopDrag\.startX\) \|\| 0\);/);
  const end = /const endStopDrag = \(commit\) => \{([\s\S]*?)\n {4}\};\n/.exec(appSource);
  assert.match(end[1], /\.endTarget\?\.\(drag\.key, commit \? stopDragCommitPrice\(\{[\s\S]*?maxDy: drag\.maxDy,\n\s*maxDx: drag\.maxDx,[\s\S]*?\}\) : null\)/);
  const stopEnd = /chartLabelDragRef\.current\?\.end\(commit \? stopDragCommitPrice\(\{([\s\S]*?)\}\) : null\)/.exec(end[1]);
  assert.ok(stopEnd, "the Stop's release");
  assert.doesNotMatch(stopEnd[1], /maxDx/, "the Stop's commit rule is as before");
});

// Review 2026-12-07: the card's slider and typed target go through projectRoiTypedTarget, which takes his dragged target
// off a running chart trade (sendRunningTarget null) when one was saved.
test("the card's slider and typed target take a dragged target off a running trade", () => {
  const card = readFileSync(new URL("./ChartProjectRoiCard.jsx", import.meta.url), "utf8");
  const typed = /const setTypedTarget = \(target\) => \{([\s\S]*?)\n {2}\};\n/.exec(card);
  assert.ok(typed, "setTypedTarget");
  assert.match(typed[1], /projectRoiTypedTarget\(getPlans\(\)\[ticker\], target\)/);
  assert.match(typed[1], /updatePlan\(changes\);\n\s*if \(clearRunning\) sendRunningTarget\(ticker, result\?\.side, null\);/);
  assert.match(card, /onChange=\{\(event\) => \{ setTargetDraft\(null\); setTypedTarget\(Number\(event\.target\.value\)\); \}\}/);
  assert.match(card, /if \(targetDraft != null\) setTypedTarget\(value > 0 \? Math\.round\(value \* 100\) \/ 100 : null\);/);
});
