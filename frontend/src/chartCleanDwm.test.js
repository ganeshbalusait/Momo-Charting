import assert from "node:assert/strict";
import test from "node:test";

import { CLEAN_DWM_KEEP, CLEAN_DWM_VERSION, cleanDwmSettings, isDwmTimeframe, migrateCleanDwm } from "./chartCleanDwm.js";

const DEFAULTS = {
  indicatorSettingsVersion: "focused-chart-indicators-v18",
  oiLevels: true,
  ema9: true,
  ema21: true,
  ema50: true,
  sma200: true,
  vwap: true,
  clouds: true,
  autoFibSingleTf: true,
  fibSwing: true,
  chartPattern: true,
  vcpPattern: true,
  ichimoku: true,
  signals: true,
  mtfAdxCloudsLower: true,
  pivotPoints: false,
  tosCandleColors: true,
  candleCyanMagentaOnly: true,
};

test("only Daily, Weekly and Monthly charts are cleaned", () => {
  assert.deepEqual(["D", "W", "M"].map(isDwmTimeframe), [true, true, true]);
  assert.deepEqual(["5m", "1h", "4h", "", null].map(isDwmTimeframe), [false, false, false, false, false]);
});

test("the clean set keeps candles, EMA 9/21/50, Big swing Fib, Chart pattern and the VCP plan, and turns every other study off", () => {
  const clean = cleanDwmSettings(DEFAULTS);
  assert.equal(clean.cleanDwmVersion, CLEAN_DWM_VERSION);
  const on = Object.entries(clean).filter(([, value]) => value === true).map(([key]) => key).sort();
  assert.deepEqual(on, [...CLEAN_DWM_KEEP].sort());
  for (const key of ["oiLevels", "sma200", "vwap", "clouds", "autoFibSingleTf", "ichimoku", "signals", "mtfAdxCloudsLower", "pivotPoints"]) {
    assert.equal(clean[key], false, key);
  }
  assert.equal("indicatorSettingsVersion" in clean, false, "version strings are left alone");
});

test("a saved D/W/M profile is cleaned once; after he saves it, his choice wins", () => {
  const oldMonthly = { ...DEFAULTS, ichimoku: true };
  assert.equal(migrateCleanDwm(oldMonthly, "M", DEFAULTS).ichimoku, false);
  const savedSince = { ...oldMonthly, cleanDwmVersion: CLEAN_DWM_VERSION, ichimoku: true };
  assert.deepEqual(migrateCleanDwm(savedSince, "M", DEFAULTS), {});
  assert.deepEqual(migrateCleanDwm(oldMonthly, "5m", DEFAULTS), {}, "minute charts are never touched");
  assert.equal(migrateCleanDwm(null, "W", DEFAULTS).chartPattern, true, "no saved Weekly: clean");
});

test("a study added after his D/W/M save starts off there; what he saved is untouched", () => {
  const savedSince = { ...DEFAULTS, cleanDwmVersion: CLEAN_DWM_VERSION, ichimoku: true };
  const later = { ...DEFAULTS, expectedMoveLines: true };
  assert.deepEqual(migrateCleanDwm(savedSince, "D", later), { expectedMoveLines: false });
  assert.deepEqual(migrateCleanDwm({ ...savedSince, expectedMoveLines: true }, "D", later), {}, "he turned it on and saved");
  assert.deepEqual(migrateCleanDwm(savedSince, "5m", later), {});
});

test("the VCP plan (added 2026-12-05) is a pattern: a D/W/M save from before it gets it ON, not off", () => {
  const { vcpPattern, ...beforeVcp } = DEFAULTS;
  const savedBefore = { ...beforeVcp, cleanDwmVersion: CLEAN_DWM_VERSION };
  assert.equal(vcpPattern, true);
  assert.deepEqual(migrateCleanDwm(savedBefore, "D", DEFAULTS), { vcpPattern: true });
  assert.deepEqual(migrateCleanDwm({ ...savedBefore, vcpPattern: false }, "W", DEFAULTS), {}, "he turned it off and saved");
});
