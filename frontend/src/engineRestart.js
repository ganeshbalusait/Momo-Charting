// Settings "Restart scanner engine" (2026-12-07, his "Don't restart the pc required restart the app"): the screen
// logic, kept out of the component so node:test can check it. The engine answers, ends itself, and the PC watchdog
// starts a fresh one with the new code within about 15 s; the card waits until a NEW engine answers.

export const ENGINE_URL = "/api/momx-scanner/engine";
export const ENGINE_RESTART_URL = ENGINE_URL + "/restart";
export const ENGINE_POLL_MS = 3000;
export const ENGINE_GIVE_UP_MS = 3 * 60 * 1000;

export const ENGINE_OLD_TEXT =
  "This engine is older than the button. Restart it once from the PC (admin PowerShell); after that this button works.";
export const ENGINE_CONFIRM_TEXT =
  "Restart the scanner engine now? For about a minute the scanner, chart Trade, Ticker trader and Webull practice " +
  "pause, and open trades' stops are not watched. Charts keep working. Saved trades and waiting orders carry on after.";

const ET_TIME = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
const ET_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });

/** "2:31 PM ET", with the date in front when it was not today. */
export function engineStartedText(startedAt, now = new Date()) {
  const at = new Date(startedAt || "");
  if (!startedAt || Number.isNaN(at.getTime())) return "";
  const time = ET_TIME.format(at) + " ET";
  const day = ET_DAY.format(at);
  return day === ET_DAY.format(now) ? time : `${day} ${time}`;
}

/** What the card says after the Restart tap is answered. `ok` says whether to start waiting for the new engine. */
export function restartAnswer(status, body) {
  if (status === 200 && body?.ok) {
    return { ok: true, text: body.already ? "A restart is already on its way..." : "Restarting the scanner engine..." };
  }
  if (status === 404) return { ok: false, text: ENGINE_OLD_TEXT };
  if (status === 403) return { ok: false, text: "Only the owner can restart the scanner engine." };
  if (!status) return { ok: false, text: "Could not reach the scanner engine. Try again in a moment." };
  return { ok: false, text: body?.error || "Could not restart the scanner engine." };
}

function clock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * One poll of the waiting loop. `before` is the old engine's startedAt; `reply` is the GET engine body, or null
 * when nothing answered (the engine is between lives). Done only when a DIFFERENT engine answers, or at the cap.
 */
export function restartProgress({ before, reply, elapsedMs, now = new Date() }) {
  if (reply && reply.startedAt && reply.startedAt !== before) {
    return { done: true, back: true, text: `Scanner engine is back with the new code (started ${engineStartedText(reply.startedAt, now)}).` };
  }
  if (elapsedMs >= ENGINE_GIVE_UP_MS) {
    return { done: true, back: false,
      text: "Still starting after 3 minutes. The PC watchdog brings it back on its own; check again shortly." };
  }
  return { done: false, back: false, text: `Restarting the scanner engine... ${clock(elapsedMs)} (about a minute)` };
}
