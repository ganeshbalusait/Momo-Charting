// Size & check (2026-11-30, his "Build it"): from My Trading, the owner types a trade and sees how
// many contracts fit his own limits, reads the check list, saves the plan, and edits his limits.
// The server's reply is a fixture (GET /api/momx-scanner/trade-check), so every state can be shown:
// a normal day, the daily limit reached, and a regular user. Every write is answered by the spec
// and nothing reaches Schwab or a broker. Desktop and phone width.

import assert from "node:assert/strict";

import { PHONE, e2eTest, overflowsSideways, withApp } from "./harness.mjs";
import { chartAppOptions, chartCard, noPageErrors } from "./charts-studies-helpers.mjs";

const VIEW = "My Trading";
const READ = "GET /api/momx-scanner/trade-check";
const PLAN = "POST /api/momx-scanner/trade-check/plan";
const LIMITS = "POST /api/momx-scanner/trade-check/limits";
const tid = (id) => `[data-testid="${id}"]`;

const LIMITS_DOC = { money: 5000, maxLossPerTrade: 150, maxMoneyPerTrade: 500, dailyLossLimit: 300, maxTradesPerDay: 3, windowStart: "09:35",
  windowEnd: "11:30", pauseAfterLossMinutes: 15, stopPct: 50, spreadWarnPct: 6, ivWarnRank: 70, savedAt: null };

function doc(over = {}, today = {}) {
  const now = new Date();
  return {
    ok: true, asOf: now.toISOString(), limits: LIMITS_DOC, defaults: LIMITS_DOC,
    today: { day: "2026-11-30", closedPnl: -90, trades: 2, lastLoss: null, limitReached: false,
             closed: [{ symbol: "NVDA", contract: "NVDA 185C 12/5", exitAt: now.toISOString(), pnl: -90 }],
             fromSchwab: { lastReadAt: now.toISOString(), state: "ok", canRefresh: false, nextManualAt: null }, ...today },
    holding: [], earnings: { date: "2027-01-29", daysAway: 60 },
    iv: { current: 28, low: 22, high: 40, rank: 33, days: 14, note: "IV vs the last 14 saved days (not a full year)" },
    market: { open: true, halfDay: false, closeAt: "16:00", note: "" }, plans: [], alert: { sentToday: false, sentAt: null },
    ...over,
  };
}

const sent = (app, key) => app.writes.filter((w) => `${w.method} ${w.path}` === key).map((w) => JSON.parse(w.body || "{}"));

async function openSheet(app) {
  const { page } = app;
  await page.locator(tid("my-trading-size-check")).waitFor({ timeout: 60_000 });
  await page.locator(tid("my-trading-size-check")).click();
  const sheet = page.locator(tid("trade-check"));
  await sheet.waitFor({ timeout: 15_000 });
  return sheet;
}

for (const [label, size] of [["desktop", {}], ["phone width", { viewport: PHONE }]]) {
  e2eTest(`${label}: Size & check sizes a typed trade by his own limits and says which limit decided`, async () => {
    await withApp({ view: VIEW, ...size, storage: { "tradeCheck.view": "size" }, fakeReads: { [READ]: (read) => ({ json: doc(read.search.includes("AAPL") ? {} : { earnings: null, iv: null }) }) } }, async (app) => {
      const sheet = await openSheet(app);
      await sheet.locator(tid("tc-symbol")).fill("aapl");
      await sheet.locator(tid("tc-symbol")).press("Enter");
      await sheet.locator(tid("tc-entry")).fill("2.40");
      // A blank stop is his "option down 50%" limit: $1.20, so $120 risk a contract.
      await sheet.locator(tid("tc-contracts"), { hasText: "1" }).waitFor({ timeout: 15_000 });
      assert.equal((await sheet.locator(tid("tc-cost")).innerText()).trim(), "$240");
      assert.equal((await sheet.locator(tid("tc-loss")).innerText()).trim(), "−$120");
      assert.equal(await sheet.locator(`${tid("tc-limit-row-loss")}`).getAttribute("data-decides"), "yes");
      assert.match(await sheet.locator(tid("tc-limit-row-room")).innerText(), /\$300 limit − \$90 lost = \$210/);
      // A cheaper stop: money per trade decides.
      await sheet.locator(tid("tc-entry")).fill("0.80");
      await sheet.locator(tid("tc-stop")).fill("0.70");
      await sheet.locator(tid("tc-contracts"), { hasText: "6" }).waitFor({ timeout: 15_000 });
      assert.equal(await sheet.locator(tid("tc-limit-row-money")).getAttribute("data-decides"), "yes");
      // A stop above the buy price is refused in words.
      await sheet.locator(tid("tc-stop")).fill("0.90");
      assert.equal((await sheet.locator(tid("tc-size-reason")).innerText()).trim(), "The stop must be below the buy price.");
      assert.ok(app.reads.some((r) => r.path === "/api/momx-scanner/trade-check" && r.search === "?symbol=AAPL"), "the sheet did not ask for AAPL");
      if (size.viewport) {
        assert.equal(await overflowsSideways(app.page), false, "the page scrolls sideways on a phone");
        const box = await sheet.boundingBox();
        assert.ok(box && box.width <= PHONE.width + 1, `the sheet is ${box?.width}px wide on a ${PHONE.width}px phone`);
      }
      assert.deepEqual(app.writes, []);
      assert.deepEqual(app.pageErrors, []);
    });
  });

  e2eTest(`${label}: the check lists what to read and saves the plan to the journal`, async () => {
    const fakeWrites = { [PLAN]: { json: { ok: true, plan: { id: "p1", at: new Date().toISOString(), symbol: "AAPL" } } } };
    await withApp({ view: VIEW, ...size, storage: { "tradeCheck.view": "size" },
      fakeReads: { [READ]: { json: doc({ holding: [{ optionSymbol: "AAPL  261205C00230000", quantity: 2, putCall: "CALL", strike: 230, expiry: "2026-12-05" }],
                                        iv: { current: 38, low: 22, high: 40, rank: 89, days: 14, note: "" } }) } }, fakeWrites }, async (app) => {
      const sheet = await openSheet(app);
      await sheet.locator(tid("tc-symbol")).fill("AAPL");
      await sheet.locator(tid("tc-symbol")).press("Enter");
      await sheet.locator(tid("tc-entry")).fill("2.40");
      await sheet.locator(tid("tc-run-check")).click();
      await sheet.locator(tid("tc-checks")).waitFor({ timeout: 15_000 });
      assert.equal(await sheet.locator(tid("tc-check-holding")).getAttribute("data-status"), "read");
      assert.equal(await sheet.locator(tid("tc-check-iv")).getAttribute("data-status"), "read");
      assert.equal(await sheet.locator(tid("tc-check-dayLoss")).getAttribute("data-status"), "ok");
      assert.match(await sheet.locator(tid("tc-check-iv")).innerText(), /IV rank 89/);
      // Read and stop rows come first.
      const statuses = await sheet.locator(`${tid("tc-checks")} li`).evaluateAll((rows) => rows.map((r) => r.dataset.status));
      const rank = { stop: 0, read: 1, ok: 2 };
      assert.deepEqual(statuses, [...statuses].sort((a, b) => rank[a] - rank[b]));
      assert.match(await sheet.locator(tid("tc-headline")).innerText(), /to read|stop/);
      await sheet.locator(tid("tc-save-plan")).click();
      await sheet.locator(tid("tc-plan-note")).waitFor({ timeout: 15_000 });
      const [plan] = sent(app, PLAN);
      assert.equal(plan.symbol, "AAPL");
      assert.equal(plan.qty, 1);
      assert.equal(plan.entry, 2.4);
      assert.equal(plan.stop, 1.2);
      assert.equal(plan.lossAtStop, 120);
      assert.ok(plan.checks.some((c) => c.key === "holding" && c.status === "read"));
      assert.equal(app.writes.length, 1);
      if (size.viewport) assert.equal(await overflowsSideways(app.page), false);
      assert.deepEqual(app.pageErrors, []);
    });
  });

  e2eTest(`${label}: his limits save, and a refused value is explained in words`, async () => {
    // Like the server: a saved set of limits is what the next read answers.
    let stored = LIMITS_DOC;
    const fakeWrites = {
      [LIMITS]: (write) => {
        const body = JSON.parse(write.body || "{}");
        if (body.limits.dailyLossLimit < 10) return { status: 400, json: { ok: false, error: "Daily loss limit must be at least $10." } };
        stored = { ...LIMITS_DOC, ...body.limits, savedAt: new Date().toISOString() };
        return { json: { ok: true, limits: stored } };
      },
    };
    await withApp({ view: VIEW, ...size, storage: { "tradeCheck.view": "limits" }, fakeReads: { [READ]: () => ({ json: doc({ limits: stored }) }) }, fakeWrites }, async (app) => {
      const sheet = await openSheet(app);
      await sheet.locator(tid("tc-limits")).waitFor({ timeout: 15_000 });
      assert.equal(await sheet.locator(tid("tc-limit-money")).inputValue(), "$5,000");
      await sheet.locator(tid("tc-limit-dailyLossLimit")).fill("$5");
      await sheet.locator(tid("tc-limits-save")).click();
      assert.equal((await sheet.locator(tid("tc-limits-error")).innerText()).trim(), "Daily loss limit must be at least $10.");
      await sheet.locator(tid("tc-limit-dailyLossLimit")).fill("$250");
      await sheet.locator(tid("tc-limit-maxLossPerTrade")).fill("$100");
      await sheet.locator(tid("tc-limits-save")).click();
      await sheet.locator(tid("tc-limits-note"), { hasText: "Saved." }).waitFor({ timeout: 15_000 });
      const bodies = sent(app, LIMITS);
      assert.equal(bodies.length, 2);
      assert.equal(bodies[1].limits.dailyLossLimit, 250);
      assert.equal(bodies[1].limits.maxLossPerTrade, 100);
      assert.equal(bodies[1].limits.windowStart, "09:35");
      // The size now follows the saved limits.
      await sheet.locator(tid("tc-view-size")).click();
      await sheet.locator(tid("tc-symbol")).fill("AAPL");
      await sheet.locator(tid("tc-entry")).fill("1.00");
      await sheet.locator(tid("tc-limit-row-loss")).waitFor({ timeout: 15_000 });
      assert.match(await sheet.locator(tid("tc-limit-row-loss")).innerText(), /\$100 ÷ \$50 risk/);
      if (size.viewport) assert.equal(await overflowsSideways(app.page), false);
      assert.deepEqual(app.pageErrors, []);
    });
  });

  e2eTest(`${label}: the daily limit reached shows the stop card and the stops`, async () => {
    const hit = doc({}, { closedPnl: -310, trades: 3, limitReached: true,
      closed: [{ symbol: "TSLA", contract: "TSLA 350C 12/5", exitAt: new Date().toISOString(), pnl: -100 }] });
    hit.alert = { sentToday: true, sentAt: new Date().toISOString() };
    await withApp({ view: VIEW, ...size, storage: { "tradeCheck.view": "check" }, fakeReads: { [READ]: { json: hit } } }, async (app) => {
      const sheet = await openSheet(app);
      const card = sheet.locator(tid("tc-limit-reached"));
      await card.waitFor({ timeout: 15_000 });
      assert.match(await card.innerText(), /Lost today: −\$310 of your \$300 limit, over 3 trades\./);
      assert.match(await card.innerText(), /Phone alert sent at/);
      assert.equal(await sheet.locator(tid("tc-check-dayLoss")).getAttribute("data-status"), "stop");
      assert.equal(await sheet.locator(tid("tc-check-trades")).getAttribute("data-status"), "stop");
      assert.match(await sheet.locator(tid("tc-view-check")).innerText(), /stop/);
      if (size.viewport) assert.equal(await overflowsSideways(app.page), false);
      // Close: the sheet goes away and My Trading is still there.
      await sheet.locator(tid("tc-close")).click();
      await app.page.locator(tid("trade-check")).waitFor({ state: "detached", timeout: 15_000 });
      assert.equal(await app.page.locator(tid("my-trading")).count(), 1);
      assert.deepEqual(app.writes, []);
      assert.deepEqual(app.pageErrors, []);
    });
  });
}

e2eTest("a refused read says only the owner can use it", async () => {
  await withApp({ view: VIEW, fakeReads: { [READ]: { status: 403, json: { error: "admin only" } } } }, async (app) => {
    const sheet = await openSheet(app);
    await sheet.locator(tid("tc-error"), { hasText: "Only the app owner can use Size & check." }).waitFor({ timeout: 15_000 });
    assert.deepEqual(app.writes, []);
    assert.deepEqual(app.pageErrors, []);
  });
});

// From the chart: the ROI card's Size & check opens the sheet with the card's own contract filled in.
async function openRoiCard(chart) {
  const roiButton = chart.locator("button.oi-finder-chart-roi");
  const roi = chart.locator('[data-testid="chart-project-roi"]');
  if (!(await roi.isVisible())) {
    // ROI is a plain on/off switch (2026-11-30): the lit side (desktop) or C (phone) opens the card.
    if ((await roiButton.getAttribute("aria-pressed")) !== "true") await roiButton.click();
    await chart.locator('button.oi-finder-chart-roi-side[aria-pressed="true"]:visible, button.oi-finder-chart-roi-cycle:visible').first().click();
  }
  await roi.waitFor({ state: "visible", timeout: 30_000 });
  await roi.locator(".chart-project-roi-title").waitFor({ state: "visible", timeout: 120_000 });
  return roi;
}

for (const [label, viewport] of [["desktop", undefined], ["phone width", PHONE]]) {
  e2eTest(`${label}: the chart ROI card opens Size & check with its contract, buy price and stop`, async () => {
    await withApp(chartAppOptions({ viewport, fakeReads: { [READ]: { json: doc() } } }), async (app) => {
      const { page } = app;
      const chart = await chartCard(page, "AAPL");
      const roi = await openRoiCard(chart);
      const title = (await roi.locator(".chart-project-roi-title b").innerText()).trim();
      const buy = (await roi.locator(".chart-project-roi-orders span:not(.is-stop):not(.is-gain) em").first().innerText()).trim();
      const stop = (await roi.locator(".chart-project-roi-orders .is-stop em").first().innerText()).trim();
      await roi.locator(tid("chart-roi-size-check")).scrollIntoViewIfNeeded();
      await roi.locator(tid("chart-roi-size-check")).click();
      const sheet = page.locator(tid("trade-check"));
      await sheet.waitFor({ timeout: 15_000 });
      await sheet.locator(tid("tc-view-size")).click();
      assert.equal((await sheet.locator(tid("tc-contract")).innerText()).trim(), title);
      assert.equal(`$${await sheet.locator(tid("tc-entry")).inputValue()}`, buy);
      assert.equal(`$${await sheet.locator(tid("tc-stop")).inputValue()}`, stop);
      assert.equal(await sheet.locator(tid("tc-symbol")).count(), 0, "the ticker comes from the chart");
      assert.match((await sheet.locator(tid("tc-contracts")).innerText()).trim(), /^\d+$/);
      await sheet.locator(tid("tc-view-check")).click();
      await sheet.locator(tid("tc-checks")).waitFor({ timeout: 15_000 });
      if (viewport) assert.equal(await overflowsSideways(page), false);
      await sheet.locator(tid("tc-close")).click();
      await page.locator(tid("trade-check")).waitFor({ state: "detached", timeout: 15_000 });
      assert.deepEqual(app.writes.filter((w) => w.path.includes("trade-check")), []);
      noPageErrors(app);
    });
  });
}
