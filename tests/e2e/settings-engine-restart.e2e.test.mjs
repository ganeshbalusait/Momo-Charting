// Settings "Restart scanner engine" (2026-12-07, his "Don't restart the pc required restart the app"). The engine
// reads and the restart are answered here, so nothing restarts: the first reads give the old engine's start time,
// and after the restart tap a new start time, as the PC watchdog's fresh engine would.

import assert from "node:assert/strict";

import { PHONE, e2eTest, overflowsSideways, withApp } from "./harness.mjs";

const tid = (name) => `[data-testid='${name}']`;
const READ = "GET /api/momx-scanner/engine";
const RESTART = "POST /api/momx-scanner/engine/restart";
const OLD = "2026-12-07T14:00:00+00:00";
const NEW = "2026-12-07T19:39:30+00:00";

async function liveUser() {
  const res = await fetch("http://127.0.0.1:3001/api/auth/status");
  const body = await res.json();
  assert.ok(body.user, "the live app signs this PC in");
  return body;
}
const statusAs = (live, features) => ({ json: { ...live, user: { ...live.user, features } } });
const OWNER = { webullTrade: true, isOwner: true };
const LOCKED = { webullTrade: false, isOwner: false };

for (const [label, viewport] of [["desktop", undefined], ["phone", PHONE]]) {
  e2eTest(`owner restarts the scanner engine and sees it come back (${label})`, async () => {
    const live = await liveUser();
    let restarted = false;
    let readsAfter = 0;
    const engineRead = () => {
      if (!restarted) return { json: { ok: true, startedAt: OLD, pid: 1, restarting: false } };
      readsAfter += 1;
      // First poll: the engine is between lives; then the new one answers.
      return readsAfter === 1 ? { status: 502, json: { error: "worker down" } }
        : { json: { ok: true, startedAt: NEW, pid: 2, restarting: false } };
    };
    await withApp({ view: "Settings", ...(viewport ? { viewport } : {}),
      fakeReads: { "GET /api/auth/status": statusAs(live, OWNER), [READ]: engineRead },
      fakeWrites: { [RESTART]: () => { restarted = true; return { json: { ok: true, already: false, startedAt: OLD, restarting: true } }; } },
    }, async (app) => {
      const page = app.page;
      const card = page.locator(tid("engine-restart-card"));
      await card.waitFor({ timeout: 60_000 });
      await card.scrollIntoViewIfNeeded();
      await page.locator(tid("engine-restart-started")).filter({ hasText: "Running since" }).waitFor({ timeout: 30_000 });

      // The first tap only asks; Cancel sends nothing.
      await page.locator(tid("engine-restart-button")).click();
      await page.locator(tid("engine-restart-confirm")).waitFor();
      assert.match(await page.locator(tid("engine-restart-confirm")).innerText(), /stops are not watched/);
      await page.getByRole("button", { name: "Cancel" }).click();
      assert.equal(app.writes.filter((w) => w.path.endsWith("/engine/restart")).length, 0);

      await page.locator(tid("engine-restart-button")).click();
      await page.getByRole("button", { name: "Yes, restart" }).click();
      await page.locator(tid("engine-restart-message")).filter({ hasText: "back with the new code" })
        .waitFor({ timeout: 30_000 });
      assert.equal(app.writes.filter((w) => w.path.endsWith("/engine/restart")).length, 1, "exactly one restart");
      assert.match(await page.locator(tid("engine-restart-started")).innerText(), /Running since 2:39 PM ET/);
      assert.ok(await page.locator(tid("engine-restart-button")).isEnabled());
      if (viewport) {
        assert.equal(await overflowsSideways(page), false, "nothing cut off on the phone");
        const box = await page.locator(tid("engine-restart-card")).boundingBox();
        assert.ok(box && box.x >= 0 && box.x + box.width <= PHONE.width + 1, "the card fits the phone width");
      }
      assert.deepEqual(app.pageErrors, []);
    });
  });
}

e2eTest("an engine older than the button says so and sends nothing", async () => {
  const live = await liveUser();
  await withApp({ view: "Settings",
    fakeReads: { "GET /api/auth/status": statusAs(live, OWNER), [READ]: { status: 404, json: { error: "Not found" } } } }, async (app) => {
    await app.page.locator(tid("engine-restart-started")).filter({ hasText: "older than the button" }).waitFor({ timeout: 60_000 });
    assert.ok(await app.page.locator(tid("engine-restart-button")).isDisabled());
    assert.equal(app.writes.length, 0);
    assert.deepEqual(app.pageErrors, []);
  });
});

e2eTest("an account that is not the owner sees no engine card", async () => {
  const live = await liveUser();
  await withApp({ view: "Settings", fakeReads: { "GET /api/auth/status": statusAs(live, LOCKED) } }, async (app) => {
    await app.page.locator(".account-settings-card").first().waitFor({ timeout: 60_000 });
    assert.equal(await app.page.locator(tid("engine-restart-card")).count(), 0);
    assert.equal(app.reads.filter((r) => r.path === "/api/momx-scanner/engine").length, 0);
    assert.deepEqual(app.pageErrors, []);
  });
});
