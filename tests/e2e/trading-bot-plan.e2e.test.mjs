// Bot page -> the chart's Entry / Target / Stop plan on the Research trades table (2026-11-12, his "we have in chart
// 'entry, exit and target' use that entry the position and target 1,2,3 ... and stop loss").
// 2026-12-02: the Scorecard and the Paper 3 tab left the app ("Remove paper trade 3 and 5"), and their specs with them;
// only the Research trades table remains. Reads are canned; nothing is written.

import assert from "node:assert/strict";

import { e2eTest, withApp } from "./harness.mjs";
import { AI_READ, AI_REPORT, BOT_READ, LEARNING_READ, MIRROR_READ, TEAM, TODAY, mirrorDoc } from "./trading-bot.fixtures.mjs";

const texts = async (locator) => (await locator.allTextContents()).map((s) => s.trim());

// The Research table: one Level trade followed on the plan, one whose signal fired at midday.
const LEVEL = { rule: "level2", board: "bull", status: "closed", strike: 101, expiry: "2026-10-31", contract: "NVDA261031C00101000",
  eContract: "NVDA261031C00104000", eStrike: 104, eDelta: 0.19, eStatus: "closed", entry: 3, entryBid: 2.9, entryAsk: 3.1, eEntry: 1.2, eEntryBid: 1.15,
  eEntryAsk: 1.25, eExit: 1.6, eExitBid: 1.55, eExitAsk: 1.65, eClose: 1.5, eBest: 2.5, exitPrice: 3.4, exitBid: 3.3, exitAsk: 3.5,
  exitReason: "below EMA21", close: 3.3, best: 4, holdBest: 4, holdDone: true, spot: 100, expectedMove: 4,
  levelSignal: { version: 1, highestLevel: 2, strategyLevel: 2, setupCount: 3, setupTypes: [{ key: "tagRvol", text: "RVOL" }] }, virtualOnly: true };
const PLANNED = { ...LEVEL, symbol: "NVDA", at: `${TODAY}T10:05:00-04:00`, entryAt: `${TODAY}T10:05:02-04:00`, exitAt: `${TODAY}T10:40:00-04:00`,
  plan: { entry: 1.25, entrySpot: 100, stopStock: 97.26, t1: 102, t2: 104, t3: 108, delta: 0.19, gamma: 0.03 },
  planState: { status: "closed", qty: 3, held: 0, stopStock: 102, stopKind: "T1", pct: 56, reason: "Stop at T1: stock traded through 102.00",
    hits: [{ target: "T1", at: `${TODAY}T10:10:00-04:00` }, { target: "T2", at: `${TODAY}T10:15:00-04:00` }], sells: [] } };
const EARLY = { ...LEVEL, symbol: "AAPL", at: `${TODAY}T11:41:00-04:00`, entryAt: `${TODAY}T11:41:02-04:00`, exitAt: `${TODAY}T12:00:00-04:00`,
  planNote: "Not ordered: outside the buy windows (9:35-11:30, 1:00-3:30)" };
const BOT_DOC = { bull: [{ day: TODAY, trades: [PLANNED, EARLY] }], bear: [{ day: TODAY, trades: [] }], keepDays: 180 };

function canned(extra = {}) {
  return {
    [BOT_READ]: { json: BOT_DOC },
    [LEARNING_READ]: { json: TEAM },
    [AI_READ]: { json: AI_REPORT },
    [MIRROR_READ]: { json: { mirrors: [mirrorDoc("paper3"), mirrorDoc("paper5")] } },
    ...extra,
  };
}

e2eTest("Research trades: a Level trade shows its chart plan in one line, and a midday signal says Not ordered: outside the buy windows", async () => {
  await withApp({ view: "Bot", fakeReads: canned(), storage: { "bot.tab": "trades" } }, async (app) => {
    await app.page.locator("[data-testid='bot-view']").waitFor({ timeout: 60_000 });
    await app.page.locator(".bot-card .bot-card-head h3", { hasText: /^Trades/ }).waitFor({ timeout: 30_000 });
    const plans = app.page.locator(".bot-card [data-testid='bot-trade-plan']");
    await plans.first().waitFor({ timeout: 30_000 });
    const byTicker = await app.page.evaluate(() => Object.fromEntries([...document.querySelectorAll(".bot-card table.bot-table tbody tr")].map((tr) => [
      tr.querySelector("td:nth-child(3) b")?.textContent, tr.querySelector("[data-testid='bot-trade-plan']")?.textContent.trim()])));
    assert.equal(byTicker.NVDA,
      "Entry $1.25 · Stop 97.26 → 102.00 (T1) · T1 102.00 ✓ 10:10 · T2 104.00 ✓ 10:15 · T3 108.00 · on the plan +56% (Stop at T1: stock traded through 102.00)");
    assert.equal(byTicker.AAPL, "Not ordered: outside the buy windows (9:35-11:30, 1:00-3:30)");
    assert.ok((await texts(app.page.locator(".bot-card table.bot-table thead th"))).some((h) => h.startsWith("Chart plan")));
    assert.match(await app.page.locator("p.bot-foot").textContent(), /Chart plan \(Level trades recorded while the chart plan is running; a dash = recorded before that\) = three 0\.20-delta contracts bought at the ask/);
    assert.deepEqual(app.writes, []);
    assert.deepEqual(app.pageErrors, []);
  });
});
