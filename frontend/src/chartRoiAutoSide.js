// ROI side on Auto (2026-11-26, Ganesh: "I have to choose call or puts or both, can we do automatic based on
// trend or scanner?" -> "Build it now").
//
// 2026-12-03, his call ("Auto, if it ema 9 or 20 ema above or below" -> "20 ema"): the price above the 20 EMA = Call,
// below = Put. The 20 EMA is on 5-minute candles for every screen and timeframe, so a phone on 1h and the web on 5m
// still draw the same side (the bug fixed earlier that day). It is built from the minute tape plus the server's
// 5-minute tape, extended hours included (as the chart draws its candles), so it has a value at any hour.
// Not back-tested: the earlier rule (above / below today's open) had the only small lean of ten rules tried; the 9/21
// EMA cross netted to nothing; price against the 20 EMA alone was not tested.
import { aggregateChartBars } from "./chartAggregation.js";

// Inside this distance of the 20 EMA the side is kept, so a price sitting on the line does not flip the lines.
export const AUTO_SIDE_BAND = 0.0005;
export const AUTO_EMA_PERIOD = 20;
export const AUTO_EMA_MINUTES = 5;
// The EMA starts from the first close of the last this-many candles; 400 is far past where the start still matters.
const EMA_CANDLES = 400;

function sideOf(side) {
  return String(side || "").toUpperCase() === "PUT" ? "PUT" : "CALL";
}

// The 20 EMA of 5-minute closes, the newest (forming) candle included, or 0 with fewer than 20 candles. The server's
// 5-minute tape gives the history; the live minute tape's own 5-minute candles win their buckets.
export function roiAutoEma({ liveBars = [], fineBars = [] } = {}) {
  const merged = new Map();
  for (const tape of [fineBars, liveBars]) {
    if (!Array.isArray(tape) || !tape.length) continue;
    for (const bar of aggregateChartBars(tape, AUTO_EMA_MINUTES)) {
      const time = Number(bar?.time);
      const close = Number(bar?.close);
      if (Number.isFinite(time) && close > 0) merged.set(time, close);
    }
  }
  if (merged.size < AUTO_EMA_PERIOD) return 0;
  const closes = [...merged.entries()].sort((left, right) => left[0] - right[0]).slice(-EMA_CANDLES).map((row) => row[1]);
  const multiplier = 2 / (AUTO_EMA_PERIOD + 1);
  let ema = closes[0];
  for (let index = 1; index < closes.length; index += 1) ema = closes[index] * multiplier + ema * (1 - multiplier);
  return Math.round(ema * 1e4) / 1e4;
}

// One panel's reading: its newest candle's time and close (the price) and the 20 EMA.
export function roiAutoReading({ liveBars = [], fineBars = [] } = {}) {
  let newest = null;
  for (const tape of [fineBars, liveBars]) {
    const bar = Array.isArray(tape) ? tape.at(-1) : null;
    if (Number(bar?.close) > 0 && Number(bar?.time) > 0 && (!newest || Number(bar.time) >= Number(newest.time))) newest = bar;
  }
  if (!newest) return { at: 0, spot: 0, level: 0 };
  return { at: Number(newest.time), spot: Number(newest.close), level: roiAutoEma({ liveBars, fineBars }) };
}

// Every panel of a ticker on this screen uses the freshest reading (2026-12-03: a 1h panel whose minute tape had
// fallen behind read 348.46 and its own 20 EMA while the 5m panel read 350.95, so the two could draw different sides).
// A panel publishes its own reading and gets back the freshest one; an older reading never replaces a newer one.
const READINGS = new Map();
const READING_LISTENERS = new Set();
export function publishRoiAutoReading(symbol, reading) {
  const key = String(symbol || "").trim().toUpperCase();
  const current = READINGS.get(key) || null;
  if (!key || !(Number(reading?.at) > 0) || !(Number(reading?.spot) > 0)) return current;
  if (current && (current.at > reading.at
    || (current.at === reading.at && current.spot === reading.spot && current.level === reading.level))) return current;
  const next = { at: Number(reading.at), spot: Number(reading.spot), level: Number(reading.level) || 0 };
  READINGS.set(key, next);
  READING_LISTENERS.forEach((listener) => listener());
  return next;
}
export function getRoiAutoReading(symbol) {
  return READINGS.get(String(symbol || "").trim().toUpperCase()) || null;
}
export function subscribeRoiAutoReadings(listener) {
  READING_LISTENERS.add(listener);
  return () => READING_LISTENERS.delete(listener);
}

// The side Auto wants, or null when it cannot say (no EMA yet, no price). level: the 20 EMA.
export function roiAutoSide({ spot = 0, level = 0, current = "" } = {}) {
  const price = Number(spot);
  const line = Number(level);
  if (!(price > 0) || !(line > 0)) return null;
  const edge = Math.round(line * AUTO_SIDE_BAND * 1e6) / 1e6;
  if (price - line >= edge - 1e-9) return "CALL";
  if (line - price >= edge - 1e-9) return "PUT";
  return current ? sideOf(current) : null;
}

const EMA_NAME = `the ${AUTO_EMA_PERIOD} EMA (${AUTO_EMA_MINUTES}m)`;
export const AUTO_RULE_TEXT = `Auto: Call when the price is above ${EMA_NAME}, Put when it is below`;

export function roiAutoNote({ ticker = "", spot = 0, level = 0, side = "CALL" } = {}) {
  const name = sideOf(side) === "PUT" ? "Put" : "Call";
  const price = Number(spot);
  const line = Number(level);
  if (!(line > 0) || !(price > 0)) return `Auto: waiting for ${EMA_NAME} · ${name} kept`;
  const wanted = roiAutoSide({ spot: price, level: line });
  if (!wanted) return `Auto: ${name} · ${ticker} ${price.toFixed(2)} is right at ${EMA_NAME} ${line.toFixed(2)}, side kept`;
  return `Auto: ${name} · ${ticker} ${price.toFixed(2)} is ${wanted === "CALL" ? "above" : "below"} ${EMA_NAME} ${line.toFixed(2)}`;
}

// Which toolbar button is lit for a plan. 2026-12-03 (his "From chart remove both"): Call, Put or Auto; a plan saved
// with Both on draws its own side.
export function roiViewOf(plan) {
  if (!plan) return "";
  if (plan.auto === true) return "AUTO";
  return sideOf(plan.side);
}

// The phone's one button steps Call -> Put -> Auto.
export function roiNextView(view) {
  return view === "CALL" ? "PUT" : view === "PUT" ? "AUTO" : "CALL";
}
