// The WATCHLISTS picker's "as of" time (2026-12-04, Ganesh: "lists look
// stale"). The server sends each list's newest bar time as `asOf`; this turns
// it into the ET clock time he reads in the header ("11:22 AM") and flags it
// amber when it is more than five minutes old while the market is open, so a
// stale list stands out without reading every time. Holidays count as open
// days here: the only effect is an amber time on a day nobody is trading.

const STALE_AFTER_MS = 5 * 60 * 1000;
const OPEN_MINUTE = 9 * 60 + 30;
const CLOSE_MINUTE = 16 * 60;

const CLOCK = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

const PARTS = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function marketOpenAt(ms) {
  const parts = Object.fromEntries(PARTS.formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  if (parts.weekday === "Sat" || parts.weekday === "Sun") return false;
  const minute = Number(parts.hour) * 60 + Number(parts.minute);
  return minute >= OPEN_MINUTE && minute < CLOSE_MINUTE;
}

export function listAsOfLabel(asOf, nowMs) {
  if (!asOf) return null;
  const ms = Date.parse(asOf);
  if (!Number.isFinite(ms)) return null;
  const stale = nowMs - ms > STALE_AFTER_MS && marketOpenAt(nowMs);
  return { text: CLOCK.format(new Date(ms)), stale };
}
