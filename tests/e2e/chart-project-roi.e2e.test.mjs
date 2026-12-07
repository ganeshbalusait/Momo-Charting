// Chart Project ROI card (2026-11-11), end to end in the real app.
//
// The ROI button on the chart opens a card filled from the chart's live chain:
// contract, entry (live ask), projected ROI at the full expected move, strike
// ladder, and Entry / Target / Stop lines on the chart. The lines are canvas
// drawn, so the card's hidden tag [data-testid=chart-project-roi-lines] lists
// what was drawn. The plan lives in this browser only
// (agx.chartProjectRoi.v1); nothing is sent to the server.
//
// Uses the real AAPL chart and chain (read only), so assertions check shape,
// not exact prices.
import assert from "node:assert/strict";

import { PHONE, e2eTest, overflowsSideways, withApp } from "./harness.mjs";
import { chartAppOptions, chartCard, noPageErrors, readStorage } from "./charts-studies-helpers.mjs";
import { card, waitForTape, withCharts } from "./charts-core.helpers.mjs";

const PLAN_KEY = "agx.chartProjectRoi.v1";
const ROI = '[data-testid="chart-project-roi"]';
const LINES = '[data-testid="chart-project-roi-lines"]';

// The toolbar: ROI turns the plan on/off; Call / Put / Auto (shown while
// on) pick the side, and tapping the picked side opens or closes the card. Both was removed 2026-12-03.
const side = (chart, name) => chart.locator(`button.oi-finder-chart-roi-side[aria-label="ROI ${name} side"]`);

async function openCard(chart) {
  const roiButton = chart.locator("button.oi-finder-chart-roi");
  if (await chart.locator(ROI).isVisible()) return chart.locator(ROI);
  if ((await roiButton.getAttribute("aria-pressed")) === "true") {
    await chart.locator('button.oi-finder-chart-roi-side[aria-pressed="true"]').click();
  } else {
    await roiButton.click();
  }
  const roi = chart.locator(ROI);
  await roi.waitFor({ state: "visible", timeout: 30_000 });
  // The card fills once the chart's option chain arrives; on a loaded evening
  // (2026-11-11) that took over 60 s after the candles, so allow 2 minutes.
  await roi.locator(".chart-project-roi-title").waitFor({ state: "visible", timeout: 120_000 });
  return roi;
}

async function drawnLines(chart) {
  const tag = chart.locator(LINES);
  if (!(await tag.count())) return [];
  return String(await tag.getAttribute("data-lines")).split("|").map((item) => {
    const [key, price, title] = item.split(":");
    return { key, price: Number(price), title };
  });
}

// The overlay reports which label boxes it drew inside the pane. Every line
// of the plan (entry, each target, stop) must be on screen - the chart keeps
// the plan in view.
async function waitAllLabelsDrawn(page, chart) {
  const handle = await chart.locator(LINES).elementHandle();
  await page.waitForFunction(
    (node) => {
      const planned = String(node?.dataset.lines || "").split("|").map((item) => item.split(":")[0]).sort().join("|");
      const drawn = String(node?.dataset.drawn || "").split("|").sort().join("|");
      return Boolean(planned) && planned === drawn;
    },
    handle,
    { timeout: 20_000 },
  );
}

async function plans(page) {
  return JSON.parse((await readStorage(page, PLAN_KEY)) || "{}");
}

e2eTest("the chart ROI card fills from the live chain and draws Entry / Target / Stop", async () => {
  await withApp(chartAppOptions(), async (app) => {
    const { page } = app;
    const chart = await chartCard(page, "AAPL");
    const roi = await openCard(chart);
    // One side (the call) by default; the toolbar shows Call / Put / Auto (Both removed 2026-12-03).
    await chart.locator(LINES).waitFor({ state: "attached", timeout: 60_000 });
    const single = (await drawnLines(chart)).map((line) => line.key);
    assert.ok(single.every((key) => !key.startsWith("c-") && !key.startsWith("p-")), "one side by default");
    // targets: the C/P Levels strikes ("lvl-<strike>", 2026-12-03), the old levels filling in when there are fewer
    assert.ok(single.filter((key) => key === "t1" || key === "target" || key === "t3" || key.startsWith("lvl-")).length >= 3, "call targets drawn");
    assert.equal(await side(chart, "call").getAttribute("aria-pressed"), "true");
    assert.equal(await side(chart, "both").count(), 0, "no Both button");

    assert.match(await roi.locator(".chart-project-roi-title b").innerText(), /^AAPL \d+(\.\d+)?[CP] \d+\/\d+$/);
    assert.match(await roi.locator(".chart-project-roi-title small").innerText(), /chain ENTRY|strike from|first OTM strike/);
    assert.match(await roi.locator(".chart-project-roi-hero strong").innerText(), /^[+−]\d+%$/);
    const ladder = roi.locator(".chart-project-roi-strike");
    assert.ok((await ladder.count()) >= 2, "the strike ladder lists the ATM and OTM strikes");
    assert.equal(await roi.locator(".chart-project-roi-strike.is-picked").count(), 1);
    assert.equal(await roi.locator(".chart-project-roi-fields small").first().innerText(), "chain price");

    // One side drawn: an Entry naming the call, T1-T3 above it and a stop, every target box carrying the
    // contract's price for the broker.
    const lines = await drawnLines(chart);
    assert.equal(lines[0].key, "entry");
    assert.match(lines[0].title, /^Entry \d+\.\d\d {2}\d+(\.\d+)?C \$\d+\.\d\d( {2}⚠ quotes old)?$/);
    assert.doesNotMatch(lines[0].title, / · \d+(\.\d+)?P /, "no put on the Entry line");
    const targets = lines.filter((line) => /^T\d /.test(line.title));
    assert.ok(targets.length >= 3, `only ${targets.length} targets drawn`);
    targets.forEach((line, index) => {
      assert.match(line.title, new RegExp(`^T${index + 1} \\d+\\.\\d\\d {2}[+−]\\d+% {2}\\d+(\\.\\d+)?C \\$\\d+\\.\\d\\d$`));
    });
    assert.ok(targets.every((line) => line.price > lines[0].price), "call targets sit above the entry");
    const stops = lines.filter((line) => line.key.endsWith("stop"));
    assert.equal(stops.length, 1, "one stop");
    stops.forEach((line) => assert.match(line.title, /^Stop \d+\.\d\d {2}−(50% {2}\d+(\.\d+)?C \$\d+\.\d\d|(5[1-9]|6\d|7[0-5])% {2}\d+(\.\d+)?C \$\d+\.\d\d {2}0\.5 (under|over) \d+\.\d\d OI)$/));
    assert.ok(stops[0].price < lines[0].price, "the call stop sits below the entry (also with quotes from the close)");
    // The card: broker prices for the one side.
    const orders = roi.locator(".chart-project-roi-orders");
    assert.equal(await orders.count(), 1);
    assert.match(await orders.innerText(), /Buy\s*\$\d+\.\d\d[\s\S]*Stop\s*\$\d+\.\d\d[\s\S]*Sell T1\s*\$\d+\.\d\d[\s\S]*Sell T2\s*\$\d+\.\d\d[\s\S]*Sell T3\s*\$\d+\.\d\d/);
    await waitAllLabelsDrawn(page, chart);

    // A ladder tap picks that strike.
    const other = ladder.filter({ hasNot: page.locator(".is-picked") }).filter({ hasNotText: "ATM" }).first();
    const otherStrike = (await other.locator("b").innerText()).trim();
    await other.click();
    assert.match(await roi.locator(".chart-project-roi-title b").innerText(), new RegExp(`^AAPL ${otherStrike.replace(".", "\\.")} `));

    // A typed fill sticks, moves the Entry label, and "↺ ask" puts the ask back.
    const linesTag = `section.oi-finder-chart-card[data-chart-symbol="AAPL"] ${LINES}`;
    const entry = roi.locator('input[aria-label="Entry option price"]');
    await entry.fill("1.23");
    await entry.press("Enter");
    await roi.locator(".chart-project-roi-fields small", { hasText: "your fill" }).waitFor();
    assert.equal((await plans(page)).AAPL.entry, 1.23);
    await page.waitForFunction((sel) => /C \$1\.23( · |$| {2}⚠)/.test(document.querySelector(sel)?.dataset.lines?.split("|")[0] || ""), linesTag);
    await roi.locator(".chart-project-roi-ask").click();
    await roi.locator(".chart-project-roi-fields small", { hasText: "chain price" }).waitFor();

    // Put switches the plan to the put side; the call keeps its picked strike for when Call is picked again.
    await roi.locator(".chart-project-roi-side button", { hasText: "Put" }).click();
    assert.match(await roi.locator(".chart-project-roi-title b").innerText(), /P \d+\/\d+$/);
    const saved = (await plans(page)).AAPL;
    assert.equal(saved.side, "PUT");
    assert.equal(String(saved.other.strike), otherStrike.replace(/C$/, ""));

    // Put on the toolbar: only the put side is drawn, with the single-side keys.
    // The plan is already on Put (tapping the lit side would close the card), so Call first, then Put.
    await side(chart, "call").click();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem("agx.chartProjectRoi.v1") || "{}").AAPL?.side === "CALL", null, { timeout: 10_000 });
    await side(chart, "put").click();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem("agx.chartProjectRoi.v1") || "{}").AAPL?.side === "PUT", null, { timeout: 10_000 });
    await page.waitForFunction((sel) => {
      const lines = String(document.querySelector(sel)?.dataset.lines || "").split("|");
      const keys = lines.map((item) => item.split(":")[0]);
      return keys.length > 1 && !keys.some((key) => key.startsWith("c-") || key.startsWith("p-")) && /P \$/.test(lines[0] || "");
    }, linesTag);
    await roi.locator(".chart-project-roi-orders").first().waitFor({ state: "visible", timeout: 30_000 });
    const putLines = await drawnLines(chart);
    const onlyPut = putLines.filter((line) => /^T\d /.test(line.title));
    assert.ok(onlyPut.length >= 3 && onlyPut.every((line) => line.price < putLines[0].price && / \d+(\.\d+)?P \$/.test(line.title)), "put targets sit below the entry price");
    assert.equal(await roi.locator(".chart-project-roi-orders").count(), 1);

    // Close keeps the lines; a reload keeps the plan; Delete clears both.
    await roi.locator(".chart-project-roi-close").click();
    await roi.waitFor({ state: "detached" });
    assert.ok((await drawnLines(chart)).length >= 2, "closing the card keeps the lines");
    await page.reload();
    const reloaded = await chartCard(page, "AAPL");
    await reloaded.locator(LINES).waitFor({ state: "attached", timeout: 60_000 });
    const again = await openCard(reloaded);
    await again.locator(".chart-project-roi-delete").click();
    await reloaded.locator(LINES).waitFor({ state: "detached" });
    assert.equal((await plans(page)).AAPL, undefined);

    assert.equal(app.writes.filter((write) => /roi/i.test(write.path)).length, 0, "the plan never goes to the server");
    noPageErrors(app);
  });
}, { timeout: 420_000 });

e2eTest("on a phone the ROI card fits the screen and scrolls inside itself", async () => {
  await withApp(chartAppOptions({ viewport: PHONE }), async (app) => {
    const { page } = app;
    const chart = await chartCard(page, "AAPL");
    const roi = await openCard(chart);
    const box = await roi.boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= PHONE.width, "the card stays inside the screen");
    assert.equal(await overflowsSideways(page), false);
    await waitAllLabelsDrawn(page, chart);
    const scrollable = await roi.evaluate((node) => node.scrollHeight > node.clientHeight);
    if (scrollable) {
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, 600);
      await page.waitForFunction((sel) => document.querySelector(sel).scrollTop > 50, ROI, { timeout: 10_000 });
    }
    await roi.locator(".chart-project-roi-delete").scrollIntoViewIfNeeded();
    await roi.locator(".chart-project-roi-delete").click();
    noPageErrors(app);
  });
});

e2eTest("on a phone, after typing an entry and scrolling, the × is still on screen and closes the card", async () => {
  // 2026-11-18 "I entered manually my entry unable to close": the × scrolled away with the card.
  await withApp(chartAppOptions({ viewport: PHONE }), async (app) => {
    const { page } = app;
    const chart = await chartCard(page, "AAPL");
    const roi = await openCard(chart);
    const entry = roi.locator('input[aria-label="Entry option price"]');
    await entry.fill("0.51");
    await entry.press("Enter");
    await roi.evaluate((node) => { node.scrollTop = node.scrollHeight; });
    const card = await roi.boundingBox();
    const close = await roi.locator(".chart-project-roi-close").boundingBox();
    assert.ok(close && close.y >= card.y - 1 && close.y + close.height <= card.y + card.height, "the × stays inside the visible card");
    assert.ok(close.width >= 30 && close.height >= 30, "the × is big enough for a finger");
    await roi.locator(".chart-project-roi-close").click();
    await roi.waitFor({ state: "detached" });
    assert.ok((await drawnLines(chart)).length >= 2, "closing keeps the lines");
    // On a phone the Call/Put/Auto buttons are hidden: ROI off then on brings the card back (plan kept).
    const roiButton = chart.locator("button.oi-finder-chart-roi");
    await roiButton.click();
    await roiButton.click();
    const again = chart.locator(ROI);
    await again.waitFor({ state: "visible", timeout: 30_000 });
    await again.locator(".chart-project-roi-done").scrollIntoViewIfNeeded();
    await again.locator(".chart-project-roi-done").click();
    await again.waitFor({ state: "detached" });
    noPageErrors(app);
  });
});

e2eTest("two AAPL charts share one plan: a fill typed in one moves the other's Entry line", async () => {
  await withCharts({ workspace: { layoutId: "two-columns", symbols: ["AAPL"], timeframes: ["5m", "15m"] } }, async (app) => {
    const { page } = app;
    await waitForTape(page, { index: 0, symbol: "AAPL" });
    await waitForTape(page, { index: 1, symbol: "AAPL" });
    const first = card(page, 0);
    const second = card(page, 1);
    const roi = await openCard(first);
    const entry = roi.locator('input[aria-label="Entry option price"]');
    await entry.fill("2.34");
    await entry.press("Enter");
    await second.locator(LINES).waitFor({ state: "attached", timeout: 30_000 });
    await page.waitForFunction(
      (sel) => /C \$2\.34( · |$| {2}⚠)/.test(document.querySelectorAll(sel)[1]?.querySelector('[data-testid="chart-project-roi-lines"]')?.dataset.lines?.split("|")[0] || ""),
      "section.oi-finder-chart-card[data-tape-length]",
      { timeout: 10_000 },
    );
    noPageErrors(app);
  });
});

// 2026-12-03 (his "From chart remove both"): Call, Put and Auto only. A plan saved with Both on before draws its own
// side alone, and the toolbar has no Both button.
e2eTest("a plan saved with Both on draws one side, and the toolbar has no Both button", async () => {
  const old = { AAPL: { side: "PUT", both: true, contracts: 1, targetCount: 3, show: "roi", createdAt: Date.now() - 60 * 60_000 } };
  await withApp(chartAppOptions({ storage: { [PLAN_KEY]: JSON.stringify(old) } }), async (app) => {
    const { page } = app;
    const chart = await chartCard(page, "AAPL");
    await chart.locator(LINES).waitFor({ state: "attached", timeout: 60_000 });
    const tag = `section.oi-finder-chart-card[data-chart-symbol="AAPL"] ${LINES}`;
    // A target line is keyed "target" or, since the C/P Levels targets (2026-12-03), "lvl-<strike>".
    await page.waitForFunction((sel) => /(?:^|\|)(?:target|lvl-[^:]+):/.test(String(document.querySelector(sel)?.dataset.lines || "")), tag, { timeout: 60_000 });
    const lines = await drawnLines(chart);
    assert.ok(lines.every((line) => !line.key.startsWith("c-") && !line.key.startsWith("p-")), `one side only: ${JSON.stringify(lines.map((l) => l.key))}`);
    assert.match(lines[0].title, /^Entry \d+\.\d\d {2}\d+(\.\d+)?P \$/, "the put it was saved with");
    assert.doesNotMatch(lines[0].title, / · /, "no second contract on the Entry line");
    assert.equal(await side(chart, "both").count(), 0, "no Both button");
    assert.deepEqual(await chart.locator("button.oi-finder-chart-roi-side").allInnerTexts(), ["Call", "Put", "Auto"]);
    assert.equal(await side(chart, "put").getAttribute("aria-pressed"), "true", "Put is lit");
    noPageErrors(app);
  });
});

// 2026-12-03 Ganesh (IBM put chart): "270 is the next target in puts" ... "Use this reference [C/P Levels] for calls
// and puts for targets". On the live AAPL chain: every C/P Levels call strike past the stock, from a quarter of the
// expected move to 4 moves out, is a target line, nearest first, and the first target is the nearest of them.
// phone too (2026-12-03, IBM at 7:31 "It's not fixed issue"): the phone's fast first paint dropped the C/P Levels
// lists, so its chart fell back to the half / full move targets.
for (const [name, viewport] of [["desktop", undefined], ["phone", PHONE]]) {
e2eTest(`${name}: the chart's targets are the C/P Levels strikes past the stock`, async () => {
  await withApp(chartAppOptions(viewport ? { viewport } : {}), async (app) => {
    const { page } = app;
    const chart = await chartCard(page, "AAPL");
    await openCard(chart);
    await chart.locator(LINES).waitFor({ state: "attached", timeout: 60_000 });
    const chain = await page.evaluate(async () => (await fetch("/api/oi-finder-chain?symbol=AAPL", { credentials: "include" })).json());
    const lines = await drawnLines(chart);
    const entry = lines.find((line) => line.key === "entry");
    const move = Number(chain?.currentAtm?.expectedMove || 0);
    const spot = entry.price;
    const strikes = (chain?.callRows || []).map((row) => Number(row.strike))
      .filter((k) => k - spot >= move * 0.25 - 0.02 && k - spot <= move * 4 + 0.02).sort((a, b) => a - b);
    const targets = lines.filter((line) => /^T\d /.test(line.title));
    const levelLines = targets.filter((line) => line.key.startsWith("lvl-"));
    assert.ok(levelLines.every((line) => (chain.callRows || []).some((row) => Math.abs(Number(row.strike) - line.price) < 0.006)),
      "every level target is a C/P Levels call strike");
    if (strikes.length) {
      assert.ok(levelLines.length > 0, `C/P Levels ${strikes.join(", ")} but no level target`);
      assert.ok(Math.abs(levelLines[0].price - strikes[0]) < 0.6, `T-level ${levelLines[0].price} vs nearest level ${strikes[0]}`);
    }
    const prices = targets.map((line) => line.price);
    assert.deepEqual(prices, [...prices].sort((a, b) => a - b), "nearest first");
    // His IBM screenshot 2026-12-03 "Why I see targets are white?": every target box is drawn in a target
    // color, never the Entry white (the canvas reports the colors it drew on the hidden tag).
    await page.waitForFunction((sel) => String(document.querySelector(sel)?.dataset.colors || "").includes("entry="),
      `section.oi-finder-chart-card[data-chart-symbol="AAPL"] ${LINES}`, { timeout: 30_000 });
    const colors = Object.fromEntries(String(await chart.locator(LINES).getAttribute("data-colors")).split("|").map((item) => item.split("=")));
    assert.equal(colors.entry, "#e8f4ff");
    const drawnTargets = targets.filter((line) => colors[line.key]);
    assert.ok(drawnTargets.length > 0, `no target box drawn: ${JSON.stringify(colors)}`);
    for (const line of drawnTargets) assert.notEqual(colors[line.key], "#e8f4ff", `${line.title} is drawn white`);
    noPageErrors(app);
  });
});
}

e2eTest("the target switch shows 1 to 6 targets", async () => {
  await withApp(chartAppOptions(), async (app) => {
    const { page } = app;
    const chart = await chartCard(page, "AAPL");
    const roi = await openCard(chart);
    const countTargets = async () => (await drawnLines(chart)).filter((line) => /^T\d /.test(line.title)).length;
    assert.equal(await roi.locator('[aria-label="Show 3 targets"]').getAttribute("aria-pressed"), "true", "three by default");
    for (const count of [6, 1, 4]) {
      await roi.locator(`[aria-label="Show ${count} target${count === 1 ? "" : "s"}"]`).click();
      const until = Date.now() + 15_000;
      while (await countTargets() !== count && Date.now() < until) await page.waitForTimeout(250);
      assert.equal(await countTargets(), count);
      assert.equal((await plans(page)).AAPL.targetCount, count);
      assert.equal(await roi.locator(".chart-project-roi-orders").first().locator("span.is-gain").count(), count, `broker box lists ${count} sells`);
    }
    await waitAllLabelsDrawn(page, chart);
    noPageErrors(app);
  });
});

e2eTest("ROI on the toolbar: selected = lines on, tap again = off (the plan is kept)", async () => {
  await withApp(chartAppOptions(), async (app) => {
    const { page } = app;
    const chart = await chartCard(page, "AAPL");
    const roiButton = chart.locator("button.oi-finder-chart-roi");
    assert.equal(await roiButton.getAttribute("aria-pressed"), "false");
    assert.equal(await chart.locator("button.oi-finder-chart-roi-side").count(), 0, "no side buttons while ROI is off");
    await openCard(chart);
    await chart.locator(LINES).waitFor({ state: "attached", timeout: 60_000 });
    assert.equal(await roiButton.getAttribute("aria-pressed"), "true");
    assert.equal(await chart.locator("button.oi-finder-chart-roi-side").count(), 3, "Call, Put and Auto (Both removed 2026-12-03)");
    const before = (await plans(page)).AAPL;
    // Off: lines and card go, side buttons hide, the plan stays.
    await roiButton.click();
    await chart.locator(LINES).waitFor({ state: "detached", timeout: 10_000 });
    await chart.locator(ROI).waitFor({ state: "detached", timeout: 10_000 });
    assert.equal(await roiButton.getAttribute("aria-pressed"), "false");
    assert.equal(await chart.locator("button.oi-finder-chart-roi-side").count(), 0);
    const hidden = (await plans(page)).AAPL;
    assert.equal(hidden.hidden, true);
    assert.equal(hidden.createdAt, before.createdAt, "the plan is kept");
    // On again: the same plan comes back.
    await roiButton.click();
    await chart.locator(LINES).waitFor({ state: "attached", timeout: 10_000 });
    await waitAllLabelsDrawn(page, chart);
    assert.equal((await plans(page)).AAPL.hidden, false);
    assert.equal((await plans(page)).AAPL.createdAt, before.createdAt);
    // Tapping the picked side closes and reopens the card.
    await side(chart, "call").click();
    await chart.locator(ROI).waitFor({ state: "detached", timeout: 10_000 });
    await side(chart, "call").click();
    await chart.locator(ROI).waitFor({ state: "visible", timeout: 10_000 });
    noPageErrors(app);
  });
});

e2eTest("on a phone ROI + one C/P/A button fit the toolbar row; the button steps Call, Put, Auto", async () => {
  await withApp(chartAppOptions({ viewport: PHONE }), async (app) => {
    const { page } = app;
    const chart = await chartCard(page, "AAPL");
    await chart.locator("button.oi-finder-chart-roi").click();
    const cycle = chart.locator("button.oi-finder-chart-roi-cycle");
    await cycle.waitFor({ state: "visible", timeout: 30_000 });
    assert.equal(await chart.locator("button.oi-finder-chart-roi-side:visible").count(), 0, "the three desktop buttons are hidden on a phone");
    // The row must not overflow: an overflowing row is what slid it under the ticker box.
    const row = await chart.locator(".oi-finder-chart-actions").evaluate((node) => ({
      overflow: node.scrollWidth - node.clientWidth, vertical: node.scrollHeight - node.clientHeight, y: getComputedStyle(node).overflowY,
    }));
    assert.ok(row.overflow <= 1, `the toolbar row overflows by ${row.overflow}px`);
    assert.equal(row.y, "hidden");
    // Call -> Put -> Auto -> Call (Both removed 2026-12-03).
    for (const [label, side] of [["P", "PUT"], ["A", "AUTO"], ["C", "CALL"]]) {
      await cycle.click();
      await page.waitForFunction((want) => {
        const plan = JSON.parse(localStorage.getItem("agx.chartProjectRoi.v1") || "{}").AAPL || {};
        return (plan.auto === true ? "AUTO" : plan.both === true ? "BOTH" : String(plan.side)) === want;
      }, side, { timeout: 10_000 });
      assert.equal((await cycle.innerText()).trim(), label);
    }
    assert.equal(await overflowsSideways(page), false);
    noPageErrors(app);
  });
}, { timeout: 420_000 });

// 2026-11-26 ("I have to choose call or puts or both, can we do automatic based on trend" -> "Build it now"):
// 2026-12-03 (his "20 ema"): Auto draws Call when the price is above the 20 EMA on 5-minute candles and Put when it is
// below. The chart is the real AAPL chart, so the spec reads the card's own line and checks the side against the two
// prices in it; "waiting" only while the chart has fewer than 20 five-minute candles.
async function autoIsConsistent(page, chart, roi) {
  const note = roi.locator('[data-testid="chart-project-roi-auto"]');
  await note.waitFor({ state: "visible", timeout: 15_000 });
  const text = (await note.innerText()).trim();
  const drawnSide = await note.getAttribute("data-side");
  const plan = (await plans(page)).AAPL;
  assert.equal(plan.auto, true);
  assert.equal(plan.both, false, "Auto draws one side");
  assert.equal(plan.side, drawnSide, "the card shows the side the plan holds");
  if ((await note.getAttribute("data-ema")) === "") {
    assert.match(text, /^Auto: waiting for the 20 EMA \(5m\) · (Call|Put) kept$/);
  } else {
    const found = text.match(/^Auto: (Call|Put) · AAPL ([\d.]+) is (above|below|right at) the 20 EMA \(5m\) ([\d.]+)/);
    assert.ok(found, text);
    const [, name, price, where, ema] = found;
    assert.equal(ema, await note.getAttribute("data-ema"), "the line named is the one Auto used");
    assert.equal(name.toUpperCase(), drawnSide);
    if (where === "above") { assert.equal(name, "Call"); assert.ok(Number(price) > Number(ema), text); }
    if (where === "below") { assert.equal(name, "Put"); assert.ok(Number(price) < Number(ema), text); }
  }
  const letter = drawnSide === "PUT" ? "P" : "C";
  const lines = await drawnLines(chart);
  assert.ok(lines.length >= 3, "Entry, a target and the stop are drawn");
  assert.ok(lines.some((line) => line.key === "entry" && line.title.includes(letter)), `the Entry box names a ${drawnSide} contract: ${JSON.stringify(lines)}`);
  // 2026-12-03 (QBTS premarket, "the stop loss should be above the entry?"): a put's stop is above the Entry line and
  // a call's below it, also when the option quotes are still from the close.
  const entryLine = lines.find((line) => line.key === "entry");
  const stopLine = lines.find((line) => line.key === "stop");
  if (stopLine) assert.ok(drawnSide === "PUT" ? stopLine.price > entryLine.price : stopLine.price < entryLine.price, `${drawnSide} stop on the losing side: ${JSON.stringify(lines)}`);
  return text;
}

e2eTest("ROI Auto on the toolbar: one side is drawn from the 20 EMA, and a hand pick turns Auto off", async () => {
  await withApp(chartAppOptions(), async (app) => {
    const { page } = app;
    const chart = await chartCard(page, "AAPL");
    const roi = await openCard(chart);
    const auto = side(chart, "auto");
    await auto.click();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem("agx.chartProjectRoi.v1") || "{}").AAPL?.auto === true, null, { timeout: 10_000 });
    assert.equal(await auto.getAttribute("aria-pressed"), "true");
    for (const other of ["call", "put"]) assert.equal(await side(chart, other).getAttribute("aria-pressed"), "false", `${other} is not lit while Auto is on`);
    if (!(await roi.isVisible())) await auto.click(); // tapping the lit button opens the card
    await autoIsConsistent(page, chart, roi);
    assert.equal(await roi.locator('button[aria-label="Pick the side automatically"]').getAttribute("aria-pressed"), "true");
    // The carried choice: the next ticker starts on Auto too.
    assert.equal(JSON.parse(await readStorage(page, "agx.chartProjectRoi.carry.v1")).auto, true);

    // A hand pick in the card takes the plan off Auto.
    await roi.locator('.chart-project-roi-side button', { hasText: "Put" }).click();
    await page.waitForFunction(() => {
      const plan = JSON.parse(localStorage.getItem("agx.chartProjectRoi.v1") || "{}").AAPL || {};
      return plan.auto === false && plan.side === "PUT";
    }, null, { timeout: 10_000 });
    assert.equal(await roi.locator('[data-testid="chart-project-roi-auto"]').count(), 0);
    assert.equal(await side(chart, "put").getAttribute("aria-pressed"), "true");
    assert.equal(await auto.getAttribute("aria-pressed"), "false");

    // And back on from inside the card.
    await roi.locator('button[aria-label="Pick the side automatically"]').click();
    await autoIsConsistent(page, chart, roi);
    noPageErrors(app);
  });
}, { timeout: 420_000 });

e2eTest("on a phone a plan saved on Auto opens on Auto: the card says why and nothing is cut off", async () => {
  const saved = { AAPL: { side: "CALL", auto: true, both: false, contracts: 1, targetCount: 3, show: "roi", createdAt: Date.now() - 60_000 } };
  await withApp(chartAppOptions({ viewport: PHONE, storage: { [PLAN_KEY]: JSON.stringify(saved) } }), async (app) => {
    const { page } = app;
    const chart = await chartCard(page, "AAPL");
    const cycle = chart.locator("button.oi-finder-chart-roi-cycle");
    await cycle.waitFor({ state: "visible", timeout: 30_000 });
    assert.equal((await cycle.innerText()).trim(), "A");
    assert.equal(await cycle.getAttribute("aria-label"), "ROI side auto, tap to change");
    // Odds no longer opens the card (2026-11-30): ROI off and on does.
    await chart.locator("button.oi-finder-chart-roi").click();
    await chart.locator("button.oi-finder-chart-roi").click();
    const roi = chart.locator(ROI);
    await roi.waitFor({ state: "visible", timeout: 30_000 });
    await roi.locator(".chart-project-roi-title").waitFor({ state: "visible", timeout: 120_000 });
    await autoIsConsistent(page, chart, roi);
    const box = await roi.locator('[data-testid="chart-project-roi-auto"]').boundingBox();
    const card = await roi.boundingBox();
    assert.ok(box && card && box.x >= card.x - 1 && box.x + box.width <= card.x + card.width + 1, "the Auto line fits inside the card");
    assert.equal(await overflowsSideways(page), false);
    noPageErrors(app);
  });
}, { timeout: 420_000 });

// 2026-12-03 (his "I clicked auto and ROI for both sides and it says puts on my app but the web version says calls"):
// two screens that saved different sides draw the SAME side on Auto, at any hour (the 20 EMA since the same day).
e2eTest("Auto draws the same side whatever side the screen had saved before", async () => {
  const drawn = [];
  for (const savedSide of ["PUT", "CALL"]) {
    const saved = { AAPL: { side: savedSide, auto: true, both: false, contracts: 1, targetCount: 3, show: "roi", createdAt: Date.now() - 60_000 } };
    await withApp(chartAppOptions({ storage: { [PLAN_KEY]: JSON.stringify(saved) } }), async (app) => {
      const { page } = app;
      const chart = await chartCard(page, "AAPL");
      const roi = await openCard(chart);
      const note = roi.locator('[data-testid="chart-project-roi-auto"]');
      await note.waitFor({ state: "visible", timeout: 60_000 });
      await page.waitForFunction(() => document.querySelector('[data-testid="chart-project-roi-auto"]')?.getAttribute("data-ema"), null, { timeout: 60_000 });
      const text = await autoIsConsistent(page, chart, roi);
      assert.doesNotMatch(text, /waiting/, "the chart has a 20 EMA to compare with");
      drawn.push({ savedSide, side: await note.getAttribute("data-side"), text });
      noPageErrors(app);
    });
  }
  // Right at the line (inside 0.05%) the side is kept on purpose, so only then may the two differ.
  if (!drawn.some((d) => d.text.includes("right at"))) assert.equal(drawn[0].side, drawn[1].side, JSON.stringify(drawn));
}, { timeout: 600_000 });

// 2026-12-03 review: the line Auto compares with must not depend on the timeframe, or a phone on 1h and the web on 5m
// disagree. Two AAPL charts, 5m and 1h, both use the 20 EMA of 5-minute candles.
e2eTest("a 5m and a 1h AAPL chart compare with the same 20 EMA and draw the same Auto side", async () => {
  const saved = { AAPL: { side: "CALL", auto: true, both: false, contracts: 1, targetCount: 3, show: "roi", createdAt: Date.now() - 60_000 } };
  await withCharts({ workspace: { layoutId: "two-columns", symbols: ["AAPL"], timeframes: ["5m", "1h"] }, storage: { [PLAN_KEY]: JSON.stringify(saved) } }, async (app) => {
    const { page } = app;
    await waitForTape(page, { index: 0, symbol: "AAPL" });
    await waitForTape(page, { index: 1, symbol: "AAPL" });
    const readAuto = async (index) => {
      const button = card(page, index).locator('button.oi-finder-chart-roi-side[aria-label="ROI auto side"]');
      await button.waitFor({ state: "attached", timeout: 60_000 });
      let title = "";
      const until = Date.now() + 60_000;
      while (Date.now() < until) {
        title = (await button.getAttribute("title")) || "";
        if (/EMA \(5m\) \d/.test(title)) break;
        await page.waitForTimeout(500);
      }
      const found = title.match(/^Auto: (Call|Put) · AAPL [\d.]+ is (above|below|right at) the 20 EMA \(5m\) ([\d.]+)/);
      assert.ok(found, `panel ${index}: ${title}`);
      return { side: found[1], where: found[2], ema: found[3], title };
    };
    const fiveMinute = await readAuto(0);
    const hourly = await readAuto(1);
    assert.equal(hourly.ema, fiveMinute.ema, `same 20 EMA on 5m and 1h: ${fiveMinute.title} | ${hourly.title}`);
    if (fiveMinute.where !== "right at" && hourly.where !== "right at") assert.equal(hourly.side, fiveMinute.side);
    noPageErrors(app);
  });
}, { timeout: 600_000 });
