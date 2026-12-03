// Webull and the chart Trade for the owner only (2026-12-02, "Webull features and trade turn off the users only
// allow to me for now, in settings our app give me option to enable the features").
import test from "node:test";
import assert from "node:assert/strict";

test("only an account the server marks for Webull and Trade may use them; no account, no access", async () => {
  const { canTrade, isOwner, setAccessUser, subscribeAccess, accessRows } = await import("./featureAccess.js");
  assert.equal(canTrade(), false);
  let told = 0;
  const stop = subscribeAccess(() => { told += 1; });
  setAccessUser({ email: "o@x.com", features: { webullTrade: true, isOwner: true } });
  assert.equal(canTrade(), true);
  assert.equal(isOwner(), true);
  assert.equal(told, 1);
  setAccessUser({ email: "o@x.com", features: { webullTrade: true, isOwner: true } });   // no change: nobody told
  assert.equal(told, 1);
  setAccessUser({ email: "a@x.com", isAdmin: true, features: { webullTrade: false, isOwner: false } });
  assert.equal(canTrade(), false, "an admin is not enough");
  assert.equal(isOwner(), false);
  setAccessUser({ email: "old@x.com", isAdmin: true });                                   // an old server: no features
  assert.equal(canTrade(), false);
  setAccessUser(null);
  assert.equal(canTrade(), false);
  assert.equal(told, 2, "told once for on, once for off; the repeats of off told nobody");
  stop();
  setAccessUser({ features: { webullTrade: true } });
  assert.equal(told, 2, "after stop, not told");

  // The Settings list: the owner first and fixed, the others with their switch.
  assert.deepEqual(accessRows({ accounts: [
    { email: "o@x.com", displayName: "Ganesh", role: "admin", allowed: true, isOwner: true },
    { email: "a@x.com", displayName: "", role: "admin", allowed: false, isOwner: false },
    { email: "f@x.com", displayName: "Friend", role: "user", allowed: true, isOwner: false },
  ] }), [
    { email: "o@x.com", name: "Ganesh", role: "Owner", allowed: true, locked: true, state: "Always on" },
    { email: "a@x.com", name: "a@x.com", role: "Admin", allowed: false, locked: false, state: "Off" },
    { email: "f@x.com", name: "Friend", role: "User", allowed: true, locked: false, state: "On" },
  ]);
  assert.deepEqual(accessRows(null), []);
});
