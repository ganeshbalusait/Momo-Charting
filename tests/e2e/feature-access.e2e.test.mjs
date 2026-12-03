// Webull and Trade for the owner only (2026-12-02, his "Webull features and trade turn off the users only allow to
// me for now, in settings our app give me option to enable the features"). The signed-in account's status is faked
// (the live one with its "features" swapped), the Settings list and its switch are answered here, and the Webull
// read is canned, so nothing reaches Webull or changes the live settings.

import assert from "node:assert/strict";

import { PHONE, e2eTest, overflowsSideways, withApp } from "./harness.mjs";

const tid = (name) => `[data-testid='${name}']`;
const SETTINGS_READ = "GET /api/settings/feature-access";
const SETTINGS_WRITE = "POST /api/settings/feature-access";
const WEBULL_READ = "GET /api/momx-scanner/ticker-trader/webull";
const HOME = { "bot.view": "home", "bot.homeSeen": "1" };
const RESEARCH = { "bot.view": "research", "bot.homeSeen": "1", "bot.tickerTrader": "0" };

async function liveUser() {
  const res = await fetch("http://127.0.0.1:3001/api/auth/status");
  const body = await res.json();
  assert.ok(body.user, "the live app signs this PC in");
  return body;
}
const statusAs = (live, features) => ({ json: { ...live, user: { ...live.user, features } } });
const OWNER = { webullTrade: true, isOwner: true };
const LOCKED = { webullTrade: false, isOwner: false };

const accounts = (friendOn) => ({ owner: "owner@example.com", accounts: [
  { email: "owner@example.com", displayName: "Ganesh", role: "admin", allowed: true, isOwner: true },
  { email: "friend@example.com", displayName: "Friend", role: "user", allowed: friendOn, isOwner: false },
] });
const EMPTY_WEBULL = { mode: "off", keysSet: true, asOf: null, error: null, accounts: [], legs: [], unsold: [],
  journal: { error: null, asOf: null, accounts: {} } };

e2eTest("an account without Webull and Trade sees no Webull section, no Ticker panel and no Trade box", async () => {
  const live = await liveUser();
  await withApp({ view: "Bot", storage: HOME, fakeReads: { "GET /api/auth/status": statusAs(live, LOCKED) } }, async (app) => {
    const page = app.page;
    await page.locator(tid("bh-webull-locked")).waitFor({ timeout: 60_000 });
    assert.equal(await page.locator(tid("webull-practice")).count(), 0);
    assert.equal(await page.locator(tid("bh-panel-ticker")).count(), 0, "no Ticker panel");
    assert.ok(await page.locator(tid("bh-panel-research")).isVisible(), "the other panels stay");
    await page.locator(tid("bh-panel-research")).click();
    await page.locator(".bot-controls").first().waitFor({ timeout: 30_000 });
    assert.equal(await page.locator(tid("bot-quick-trade")).count(), 0, "no Trade a ticker box");
    assert.equal(app.reads.filter((r) => r.path.includes("/ticker-trader")).length, 0, "nothing asked of the Ticker trader");
    assert.deepEqual(app.pageErrors, []);
  });
  await withApp({ view: "Settings", fakeReads: { "GET /api/auth/status": statusAs(live, LOCKED) } }, async (app) => {
    await app.page.locator(".account-settings-card").first().waitFor({ timeout: 60_000 });
    assert.equal(await app.page.locator(tid("feature-access-card")).count(), 0, "the switches are the owner's alone");
    assert.equal(app.reads.filter((r) => r.path.includes("/api/settings/feature-access")).length, 0);
    assert.deepEqual(app.pageErrors, []);
  });
});

e2eTest("the owner sees Webull and the Ticker panel, and switches an account on in Settings", async () => {
  const live = await liveUser();
  await withApp({ view: "Bot", storage: HOME,
    fakeReads: { "GET /api/auth/status": statusAs(live, OWNER), [WEBULL_READ]: { json: EMPTY_WEBULL } } }, async (app) => {
    await app.page.locator(tid("webull-practice")).waitFor({ timeout: 60_000 });
    assert.equal(await app.page.locator(tid("bh-webull-locked")).count(), 0);
    assert.ok(await app.page.locator(tid("bh-panel-ticker")).isVisible());
    assert.deepEqual(app.pageErrors, []);
  });
  await withApp({ view: "Settings", fakeReads: { "GET /api/auth/status": statusAs(live, OWNER), [SETTINGS_READ]: { json: accounts(false) } },
    fakeWrites: { [SETTINGS_WRITE]: { json: accounts(true) } } }, async (app) => {
    const page = app.page;
    const card = page.locator(tid("feature-access-card"));
    await card.waitFor({ timeout: 60_000 });
    const owner = card.locator("[data-email='owner@example.com'] [role='switch']");
    const friend = card.locator("[data-email='friend@example.com'] [role='switch']");
    await friend.waitFor({ timeout: 30_000 });
    assert.equal(await owner.textContent(), "Always on");
    assert.ok(await owner.isDisabled(), "the owner cannot switch himself off");
    assert.equal(await friend.textContent(), "Off");
    await friend.click();
    await page.locator("[data-email='friend@example.com'] [role='switch'][aria-checked='true']").waitFor({ timeout: 10_000 });
    assert.equal(await friend.textContent(), "On");
    const sent = app.writes.filter((w) => w.path === "/api/settings/feature-access");
    assert.equal(sent.length, 1);
    assert.deepEqual(JSON.parse(sent[0].body), { email: "friend@example.com", allowed: true });
    assert.deepEqual(app.pageErrors, []);
  });
});

e2eTest("phone: the Settings switches fit, and a locked account's Research has no Trade box", async () => {
  const live = await liveUser();
  await withApp({ view: "Settings", viewport: PHONE,
    fakeReads: { "GET /api/auth/status": statusAs(live, OWNER), [SETTINGS_READ]: { json: accounts(false) } } }, async (app) => {
    const card = app.page.locator(tid("feature-access-card"));
    await card.locator("[data-email='friend@example.com']").waitFor({ timeout: 60_000 });
    await card.scrollIntoViewIfNeeded();
    const box = await card.boundingBox();
    const sw = await card.locator("[data-email='friend@example.com'] [role='switch']").boundingBox();
    assert.ok(box && sw && sw.x + sw.width <= box.x + box.width + 1, "the switch is inside the card");
    assert.equal(await overflowsSideways(app.page), false);
    assert.deepEqual(app.pageErrors, []);
  });
  await withApp({ view: "Bot", viewport: PHONE, storage: RESEARCH,
    fakeReads: { "GET /api/auth/status": statusAs(live, LOCKED) } }, async (app) => {
    await app.page.locator(tid("bh-panels")).first().waitFor({ timeout: 60_000 });
    assert.equal(await app.page.locator(tid("bh-panel-ticker")).count(), 0);
    assert.equal(await app.page.locator(tid("bot-quick-trade")).count(), 0);
    assert.deepEqual(app.pageErrors, []);
  });
});
