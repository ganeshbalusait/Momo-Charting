// Bot page -> the post-trade learning team and the AI
// model tab, end to end (2026-11-04 coverage pass). The paper / learning / AI
// reads are canned (trading-bot.fixtures.mjs) except where a spec says LIVE;
// the page only reads, and every spec asserts nothing was written.

import assert from "node:assert/strict";

import { e2eTest, withApp } from "./harness.mjs";
import {
  AI_READ, AI_REPORT, BOT_READ, LEARNING_READ, MIRRORS, MIRROR_READ, TEAM, TEAM_NOT_STARTED, botAnswer,
} from "./trading-bot.fixtures.mjs";

const LEVEL_SELECT = "select.bot-paper-select[aria-label='Level strategy']";
const LEARNING = "section.bot-jevbook-note[aria-label='Post-trade learning team']";

function canned(extra = {}) {
  return {
    [BOT_READ]: (read) => ({ json: botAnswer(read.search) }),
    [LEARNING_READ]: { json: TEAM },
    [AI_READ]: { json: AI_REPORT },
    [MIRROR_READ]: { json: MIRRORS },
    ...extra,
  };
}

async function openBot(app) {
  await app.page.locator("[data-testid='bot-view']").waitFor({ timeout: 60_000 });
  await app.page.locator(LEVEL_SELECT).waitFor({ timeout: 30_000 });
}

e2eTest("LIVE: the learning team panel settles on a real status within 20 s", async () => {
  await withApp({ view: "Bot", fakeReads: { [BOT_READ]: (read) => ({ json: botAnswer(read.search) }) } }, async (app) => {
    await openBot(app);
    const section = app.page.locator(LEARNING);
    await section.locator("b", { hasText: "Trade first · learn afterward" }).waitFor({ timeout: 30_000 });
    await section.locator("p", { hasText: /Reviews (ON|OFF) · \d+ trades reviewed|Review status unavailable/ }).first().waitFor({ timeout: 20_000 });
    assert.equal(await section.locator("p", { hasText: "Loading review status…" }).count(), 0);
    assert.deepEqual(app.pageErrors, []);
  });
});

e2eTest("the learning details open without errors and the experiment rule reads 09:05", async () => {
  await withApp({ view: "Bot", fakeReads: canned() }, async (app) => {
    await openBot(app);
    const section = app.page.locator(LEARNING);
    await section.locator("p", { hasText: "Reviews ON · 12 trades reviewed · 1 queued · 0 failed" }).waitFor({ timeout: 20_000 });
    for (const summary of ["Specialist scoreboard", "Latest agent discussion", "Experiment evidence · exp-1"]) {
      await section.locator("details > summary", { hasText: summary }).click();
    }
    assert.match(await section.locator("details", { has: app.page.locator("summary", { hasText: "Specialist scoreboard" }) }).innerText(), /execution: 4 calls · 2\/3 correct \(67%\)/);
    assert.match(await section.locator("details", { has: app.page.locator("summary", { hasText: "Experiment evidence" }) }).innerText(), /Candidate: Entries from 09:05 ET\./);
    assert.deepEqual(app.pageErrors, []);
  });
});

e2eTest("the learning panel shows in All trades, saying OFF before the team starts", async () => {
  await withApp({ view: "Bot", fakeReads: canned({ [LEARNING_READ]: { json: TEAM_NOT_STARTED } }) }, async (app) => {
    await openBot(app);
    const off = app.page.locator(`${LEARNING} p`, { hasText: "Reviews OFF · 0 trades reviewed · 0 queued · 0 failed" });
    await off.waitFor({ timeout: 20_000 });
    assert.equal(await app.page.locator(LEARNING).count(), 1);
    assert.deepEqual(app.pageErrors, []);
  });
});

e2eTest("the AI model tab opens with its score chart and folds on a tap", async () => {
  await withApp({ view: "Bot", fakeReads: canned(), storage: { "bot.tab": "ai" } }, async (app) => {
    await openBot(app);
    const card = app.page.locator("section.bot-jevbook-note[aria-label='AI model score']");
    await card.waitFor({ timeout: 30_000 });
    const header = card.locator("button.bot-refresh").first();
    assert.match(await header.innerText(), /^AI model \(shadow\) · score 0\.570 · edge · bull 0\.580 · bear 0\.520/);
    const chart = card.locator("svg[role='img'][aria-label='AI score chart']");
    await chart.waitFor({ state: "visible", timeout: 15_000 });
    assert.match(await card.innerText(), /Score by test day so far/);
    await header.click();
    await chart.waitFor({ state: "detached", timeout: 10_000 });
    assert.deepEqual(app.pageErrors, []);
  });
});

e2eTest("with no trained model the AI model tab is empty", async () => {
  await withApp({ view: "Bot", fakeReads: canned({ [AI_READ]: { json: { latest: {}, history: [], paper: {} } } }) }, async (app) => {
    await openBot(app);
    const tradesValue = async () => Number((await app.page.locator("section.bot-kpis[aria-label='Totals'] .bot-kpi", {
      has: app.page.locator(".bot-kpi-label", { hasText: /^Trades$/ }),
    }).locator(".bot-kpi-value").innerText()).trim());
    await app.page.locator("section.bot-kpis[aria-label='Totals'] .bot-kpi").first().waitFor({ timeout: 30_000 });
    assert.equal(await tradesValue(), 4);
    await app.page.locator("nav.bot-tabs button.bot-tab", { hasText: "AI model" }).click();
    await app.page.locator("button.bot-tab[aria-selected='true']", { hasText: "AI model" }).waitFor({ timeout: 10_000 });
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    assert.equal(await app.page.locator("section[aria-label='AI model score']").count(), 0);
    assert.deepEqual(app.pageErrors, []);
  });
});
