// VCP on the Long Term page (2026-12-06, "Vcp scanner move to long term next
// to peter" / "Move it to long term and use our watchlist tickers"; off the
// MomX list picker: "Yes, move it").
//
// Unit: the moved block (VcpPanel.jsx) rendered with React's server renderer
// (vite's own esbuild turns the JSX into one CommonJS file in the OS temp dir,
// as LearningCenter.ssr.cov.test.js does), and source checks that the MomX
// panel no longer renders VCP or the saved scan and the Long Term page puts
// the VCP button right after Peter.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL(".", import.meta.url));
const requireHere = createRequire(import.meta.url);
const esbuild = createRequire(requireHere.resolve("vite"))("esbuild");
const bundlePath = path.join(tmpdir(), `agx-vcp-ssr-${process.pid}.cjs`);
const source = (name) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8");

let mod;

before(async () => {
  const built = await esbuild.build({
    stdin: {
      contents: [
        'import { createElement } from "react";',
        'import { renderToStaticMarkup } from "react-dom/server";',
        'import VcpPanel, { VcpBlock, VCP_SESSION } from "./VcpPanel.jsx";',
        "export const block = (props) => renderToStaticMarkup(createElement(VcpBlock, props));",
        "export const panel = (props) => renderToStaticMarkup(createElement(VcpPanel, props));",
        "export { VCP_SESSION };",
      ].join("\n"),
      resolveDir: SRC,
      loader: "jsx",
      sourcefile: "vcp-ssr-entry.jsx",
    },
    bundle: true,
    platform: "node",
    format: "cjs",
    jsx: "automatic",
    write: false,
    logLevel: "silent",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  await writeFile(bundlePath, built.outputFiles[0].text);
  mod = createRequire(import.meta.url)(bundlePath);
});

after(async () => {
  await rm(bundlePath, { force: true });
});

function setup(overrides = {}) {
  return {
    status: "near", trendOk: true, rs: 91, pivot: 85.32, entry: 85.33, close: 83.1, distancePct: -2.6, extended: false,
    contractions: [
      { from: "2026-09-24", fromPrice: 85.32, to: "2026-10-09", toPrice: 74.1, depthPct: 13.2 },
      { from: "2026-10-27", fromPrice: 84.9, to: "2026-11-06", toPrice: 78.9, depthPct: 7.1 },
    ],
    baseStart: "2026-09-24", baseBars: 50, volumeRatio: 0.64, volumeDry: true, breakoutVolume: 8_960_000,
    todayVolumeRatio: null, breakoutPeriod: null, stop: 79.86, stopPct: 6.4, target2R: 96.26, target20: 102.38,
    exitMa: 80.95, exitMaLabel: "50-day", ...overrides,
  };
}

const meta = (vcpSetups, extra = {}) => ({
  name: "VCP Daily", vcp: true, timeframe: "Daily", timeframes: ["Daily", "Weekly"], vcpSetups,
  market: { ok: true, symbols: { SPY: { close: 681.2, ema: 640.4, above: true } } }, ...extra,
});

const count = (html, pattern) => (html.match(pattern) || []).length;

test("the block shows the market filter, the Rule #1 chip row with counts, and one card per setup, breakout first", () => {
  const html = mod.block({
    meta: meta({
      DAL: setup({ distancePct: -2.1 }),
      WRBY: setup({ trendOk: false, status: "forming" }),
      NVDA: setup({ status: "breakout", breakoutPeriod: "2026-12-03", close: 166.4, distancePct: 3.7 }),
      GONE: setup({ status: "failed", breakoutPeriod: "2026-11-20", distancePct: -4.5 }),
      SLOW: setup({ status: "forming", name: "Slow Co" }),
    }),
    watchlistCount: 370,
    onTicker: () => {},
  });
  assert.match(html, /data-testid="long-term-vcp-block"/);
  assert.match(html, /Market filter: GREEN/);
  // The chips are the Rule #1 tiles, in order, with the Rule #1 tones.
  const chips = [...html.matchAll(/class="long-term-tile is-(\w+)[^"]*"[^>]*data-testid="long-term-vcp-chip-(\w+)"[^>]*><span>([^<]+)<\/span><b>(\d+)<\/b>/g)]
    .map((m) => `${m[2]}:${m[1]}:${m[3]}:${m[4]}`);
  assert.deepEqual(chips, [
    "breakout:buy:BREAKOUT:1", "near:leaps:NEAR PIVOT:1", "forming:wait:FORMING:1",
    "shape:setup:SHAPE ONLY:1", "failed:avoid:FAILED:1", "none:muted:No setup:365",
  ]);
  assert.equal(count(html, /data-testid="long-term-vcp-chip-\w+" aria-pressed="true"/g), 0, "no chip on: every setup shows");
  // Cards: the Rule #1 card classes, sorted breakout, near, forming, shape only, failed.
  const order = [...html.matchAll(/data-testid="long-term-vcp-card-(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(order, ["NVDA", "DAL", "SLOW", "WRBY", "GONE"]);
  assert.match(html, /class="long-term-card long-term-vcp-card is-leaps"[^>]*data-testid="long-term-vcp-card-DAL"/);
  assert.match(html, /class="long-term-pill is-leaps"[^>]*>NEAR PIVOT 2\.1% away</);
  assert.match(html, /class="long-term-pill is-buy"[^>]*>BREAKOUT Dec 3 · \+3\.7% above pivot</);
  assert.match(html, /class="long-term-pill is-avoid"[^>]*>FAILED Nov 20 · 4\.5% below pivot</);
  assert.match(html, /class="long-term-tag"[^>]*>D</);
  assert.match(html, />Entry \$85\.33 · Stop \$79\.86 \(−6\.4%\)</);
  assert.match(html, />2R \$96\.26 · \+20% \$102\.38</);
  assert.match(html, />Exit close &lt; 50-day \$80\.95</);
  assert.match(html, /Pivot \$85\.32 · 2 pullbacks 13\.2 → 7\.1% · 50-day base/);
  assert.match(html, /Volume dry 0\.64× · breakout needs 9\.0M · RS 91/);
  assert.match(html, /class="long-term-card-name">Slow Co</);
  assert.match(html, /Open the Daily chart with the VCP plan|open the Daily chart with the VCP plan/);
  assert.match(html, /class="momx-vcp-note"[^>]*>Minervini trend template/);
  assert.equal(count(html, /<table/g), 0, "no table any more");
});

test("a testing card says it is already through the pivot, and by how much (the old table's 'Testing pivot' and +%)", () => {
  const html = mod.block({
    meta: meta({
      AAPL: setup({ status: "testing", distancePct: 0.8, close: 86.0 }),
      DAL: setup({ distancePct: -2.1 }),
      WRBY: setup({ status: "testing", trendOk: false, distancePct: 0.5 }),
    }),
    watchlistCount: 370,
    onTicker: () => {},
  });
  const pills = Object.fromEntries([...html.matchAll(/data-testid="long-term-vcp-card-(\w+)"[\s\S]*?data-testid="long-term-vcp-pill">([^<]+)</g)]
    .map((m) => [m[1], m[2]]));
  assert.deepEqual(pills, {
    AAPL: "NEAR PIVOT · testing +0.8%",
    DAL: "NEAR PIVOT 2.1% away",
    WRBY: "SHAPE ONLY · testing pivot +0.5%",
  });
});

test("a chosen chip shows only its cards; No setup shows a plain count note and no cards; a choice from the other chart is ignored", () => {
  const setups = { DAL: setup(), WRBY: setup({ trendOk: false, status: "forming" }), NVDA: setup({ status: "breakout" }) };
  const near = mod.block({ meta: meta(setups), watchlistCount: 370, choice: { group: "near", timeframe: "Daily" }, onTicker: () => {} });
  assert.deepEqual([...near.matchAll(/data-testid="long-term-vcp-card-(\w+)"/g)].map((m) => m[1]), ["DAL"]);
  assert.match(near, /class="long-term-tile is-leaps is-active[^"]*" data-testid="long-term-vcp-chip-near" aria-pressed="true"/);
  const none = mod.block({ meta: meta(setups), watchlistCount: 370, choice: { group: "none", timeframe: "Daily" }, onTicker: () => {} });
  assert.equal(count(none, /data-testid="long-term-vcp-card-/g), 0);
  assert.match(none, /data-testid="long-term-vcp-none-note"[^>]*>367 Watchlist tickers have no daily VCP setup right now\./);
  const failed = mod.block({ meta: meta(setups), watchlistCount: 370, choice: { group: "failed", timeframe: "Daily" }, onTicker: () => {} });
  assert.match(failed, /No failed setups on the daily chart right now\./);
  const other = mod.block({ meta: meta(setups), watchlistCount: 370, choice: { group: "near", timeframe: "Weekly" }, onTicker: () => {} });
  assert.equal(count(other, /data-testid="long-term-vcp-card-/g), 3, "chosen on Weekly, the Daily list shows all");
});

test("an empty list says so, in its own words for the chart", () => {
  const html = mod.block({ meta: meta({}, { timeframe: "Weekly" }), watchlistCount: 370, onTicker: () => {} });
  assert.match(html, /data-testid="long-term-vcp-empty"[^>]*>No weekly VCP setups on the Watchlist right now\./);
  assert.equal(count(html, /data-testid="long-term-vcp-card-/g), 0);
  assert.match(html, /data-testid="long-term-vcp-chip-none"[^>]*><span>No setup<\/span><b>370<\/b>/);
  assert.match(html, /Weekly VCP:/);
});

test("when the scanner stops answering with a list on screen, an amber line says the list is the last one read", () => {
  mod.VCP_SESSION.payload = { lists: [{ name: "Watchlist", count: 370 }, meta({ DAL: setup() })] };
  mod.VCP_SESSION.loadFailed = true;
  try {
    const html = mod.panel({ onChart: () => {} });
    assert.match(html, /class="long-term-warn long-term-vcp-stale"[^>]*data-testid="long-term-vcp-stale"[^>]*>Scanner not answering, showing the last list read</);
    assert.match(html, /data-testid="long-term-vcp-card-DAL"/, "the list stays");
    mod.VCP_SESSION.loadFailed = false;
    assert.equal(count(mod.panel({ onChart: () => {} }), /long-term-vcp-stale/g), 0, "no warning while it answers");
    mod.VCP_SESSION.payload = null;
    mod.VCP_SESSION.loadFailed = true;
    const empty = mod.panel({ onChart: () => {} });
    assert.equal(count(empty, /long-term-vcp-stale/g), 0, "nothing on screen: the waiting box says it instead");
    assert.match(empty, /The scanner is not answering right now/);
  } finally {
    mod.VCP_SESSION.payload = null;
    mod.VCP_SESSION.loadFailed = false;
  }
});

test("the Long Term view paints the last reply at once: Daily / Weekly switch, Watchlist size, as-of time", () => {
  mod.VCP_SESSION.payload = {
    lists: [
      { name: "Watchlist", count: 370 },
      meta({ DAL: setup() }, { timeframe: "Weekly", asOf: "2026-12-04T21:15:00+00:00" }),
    ],
  };
  try {
    const html = mod.panel({ onChart: () => {} });
    assert.match(html, /data-testid="long-term-vcp-view"/);
    assert.match(html, /aria-pressed="false"[^>]*data-testid="long-term-vcp-tf-Daily"/);
    assert.match(html, /aria-pressed="true"[^>]*data-testid="long-term-vcp-tf-Weekly"/);
    assert.match(html, /Scans your Watchlist \(370 tickers\)/);
    assert.match(html, /as of Fri Dec 4 4:15 PM ET/);
    assert.match(html, /data-testid="long-term-vcp-block"/);
    assert.match(html, /data-testid="long-term-vcp-chip-none"[^>]*><span>No setup<\/span><b>369<\/b>/);
  } finally {
    mod.VCP_SESSION.payload = null;
  }
});

test("before the first reply the Long Term view says it is loading, with the switch off", () => {
  const html = mod.panel({ onChart: () => {} });
  assert.match(html, /Loading the VCP list/);
  assert.match(html, /disabled=""[^>]*data-testid="long-term-vcp-tf-Daily"|data-testid="long-term-vcp-tf-Daily"[^>]*disabled=""/);
  assert.equal(count(html, /data-testid="long-term-vcp-block"/g), 0);
});

test("a scanner reply with no VCP entry says the list is not built yet", () => {
  mod.VCP_SESSION.payload = { lists: [{ name: "Watchlist", count: 370 }] };
  try {
    const html = mod.panel({ onChart: () => {} });
    assert.match(html, /has not built the VCP list yet/);
    assert.match(html, /Scans your Watchlist \(370 tickers\)/);
  } finally {
    mod.VCP_SESSION.payload = null;
  }
});

test("the MomX panel no longer renders the VCP block or the saved scan, and filters its lists", () => {
  const momx = source("MomxScannerPanel.jsx");
  for (const gone of ["momx-vcp", "vcpSaved", "VCP_SNAPSHOT_URL", "momx-picker-saved", "momx-listbtn-saved", "vcpRows"]) {
    assert.equal(momx.includes(gone), false, `${gone} is still in MomxScannerPanel.jsx`);
  }
  assert.match(momx, /pickerLists\(payload\.lists\.filter/);
  assert.match(momx, /chooseActiveList\(\{/);
  assert.match(momx, /storedListChoice\(stored\)/);
});

test("Long Term puts VCP right after Peter and shows the VCP view in place of the table", () => {
  const page = source("LongTermPanel.jsx");
  const peter = page.indexOf('data-testid="long-term-peter"');
  const vcp = page.indexOf('data-testid="long-term-vcp"');
  assert.ok(peter > 0 && vcp > peter, "the VCP button follows Peter");
  assert.match(page.slice(peter, vcp + 400), /Peter\s*<\/button>\s*<button[\s\S]*?>\s*VCP\s*<\/button>/);
  assert.match(page, /body = <VcpPanel onChart=\{onChart\} group=\{vcpGroup\} onGroup=\{setVcpGroup\} \/>/);
  assert.match(page, /peterScope: pickedScope, vcp, vcpGroup \}/, "the view and its chip kept in the session copy like Peter");
  // App opens a VCP ticker on the chart Long Term asks for (D or W).
  assert.match(source("App.jsx"), /onChart=\{\(symbol, timeframe = "D"\) => \{[^}]*openChartSignalChart\(symbol, timeframe, "long-term"\)/);
});
