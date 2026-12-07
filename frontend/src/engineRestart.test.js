import assert from "node:assert/strict";
import test from "node:test";

import { ENGINE_GIVE_UP_MS, ENGINE_OLD_TEXT, ENGINE_RESTART_URL, ENGINE_URL, engineStartedText, restartAnswer,
  restartProgress } from "./engineRestart.js";

const NOW = new Date("2026-12-07T19:40:00Z");   // 2:40 PM ET

test("routes", () => {
  assert.equal(ENGINE_URL, "/api/momx-scanner/engine");
  assert.equal(ENGINE_RESTART_URL, "/api/momx-scanner/engine/restart");
});

test("started time reads in ET, with the date when not today", () => {
  assert.equal(engineStartedText("2026-12-07T19:31:00+00:00", NOW), "2:31 PM ET");
  assert.equal(engineStartedText("2026-12-05T14:05:00+00:00", NOW), "2026-12-05 9:05 AM ET");
  assert.equal(engineStartedText("", NOW), "");
  assert.equal(engineStartedText("not a time", NOW), "");
});

test("the restart answer", () => {
  assert.deepEqual(restartAnswer(200, { ok: true, already: false }), { ok: true, text: "Restarting the scanner engine..." });
  assert.equal(restartAnswer(200, { ok: true, already: true }).text, "A restart is already on its way...");
  assert.deepEqual(restartAnswer(404, { error: "Not found" }), { ok: false, text: ENGINE_OLD_TEXT });
  assert.equal(restartAnswer(403, { error: "admin only" }).text, "Only the owner can restart the scanner engine.");
  assert.equal(restartAnswer(0, null).ok, false);
  assert.match(restartAnswer(0, null).text, /Could not reach/);
  assert.equal(restartAnswer(500, { error: "boom" }).text, "boom");
});

test("waiting: the old engine answering again is not 'back'", () => {
  const before = "2026-12-07T14:00:00+00:00";
  const same = restartProgress({ before, reply: { startedAt: before }, elapsedMs: 4000, now: NOW });
  assert.equal(same.done, false);
  assert.match(same.text, /0:04/);
  const gap = restartProgress({ before, reply: null, elapsedMs: 21000, now: NOW });
  assert.equal(gap.done, false);
  assert.match(gap.text, /0:21 \(about a minute\)/);
});

test("waiting: a new engine is back, shown with its start time", () => {
  const p = restartProgress({ before: "2026-12-07T14:00:00+00:00", reply: { startedAt: "2026-12-07T19:39:30+00:00" },
    elapsedMs: 30000, now: NOW });
  assert.deepEqual([p.done, p.back], [true, true]);
  assert.equal(p.text, "Scanner engine is back with the new code (started 2:39 PM ET).");
  // An unknown "before" (the first read failed) still counts any answering engine as back.
  assert.equal(restartProgress({ before: null, reply: { startedAt: "2026-12-07T19:39:30+00:00" }, elapsedMs: 9000 }).back, true);
});

test("waiting gives up after 3 minutes", () => {
  const p = restartProgress({ before: "a", reply: null, elapsedMs: ENGINE_GIVE_UP_MS });
  assert.deepEqual([p.done, p.back], [true, false]);
  assert.match(p.text, /3 minutes/);
});
