// Scanner History remembers where he was (2026-12-03, Ganesh: "when I search and if I go
// another tab like chart if I come back my search history is gone again I have to search",
// then "Until I clear the search history it should stay").
//
// The scanner page is taken down when he opens another tab, so everything it held in React
// state (the day, the ticker search, the page, FIND's result, the NEWS switch) was lost. This
// keeps it per scanner list in memory and in localStorage, so it is still there after another
// tab, a reload, or closing and reopening the app - until he clears it himself (Clear in the
// search box, the FIND result's close button, NEWS off, or the day arrows back to today).
// A saved day older than the 30-day archive falls back to the newest day.

const STORAGE_KEY = "momx-history-memory.v2";
const ARCHIVE_DAYS = 30;
const memory = new Map();

const blank = () => ({ date: null, offset: 0, search: "", newsOnly: false, findState: null, findResult: null });

function storage() {
  try {
    return typeof window !== "undefined" && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

function readStored() {
  try {
    const raw = storage()?.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

const isDay = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);

// Days the archive still holds: a day more than ARCHIVE_DAYS old has been deleted.
function stillArchived(day, nowMs) {
  const [y, m, d] = day.split("-").map(Number);
  const age = (nowMs - Date.UTC(y, m - 1, d)) / 86_400_000;
  return age <= ARCHIVE_DAYS + 1;
}

function clean(entry, nowMs) {
  const out = blank();
  if (!entry || typeof entry !== "object") return out;
  if (isDay(entry.date) && stillArchived(entry.date, nowMs)) out.date = entry.date;
  const offset = Number(entry.offset);
  const dayDropped = entry.date != null && out.date === null; // its page belonged to that day
  if (Number.isInteger(offset) && offset > 0 && !dayDropped) out.offset = offset;
  if (typeof entry.search === "string") out.search = entry.search.slice(0, 40);
  out.newsOnly = entry.newsOnly === true;
  if (entry.findState && typeof entry.findState === "object") out.findState = entry.findState;
  if (entry.findResult && typeof entry.findResult === "object") out.findResult = entry.findResult;
  return out;
}

// What the History view showed last time for this list; a blank start when nothing is held.
export function readHistoryMemory(list, nowMs = Date.now()) {
  const key = String(list || "");
  if (!key) return blank();
  if (memory.has(key)) return { ...memory.get(key) };
  return clean(readStored()[key], nowMs);
}

// Merge a change into this list's memory and save it.
export function writeHistoryMemory(list, patch, nowMs = Date.now()) {
  const key = String(list || "");
  if (!key || !patch || typeof patch !== "object") return;
  const next = clean({ ...readHistoryMemory(key, nowMs), ...patch }, nowMs);
  memory.set(key, next);
  const s = storage();
  if (!s) return;
  const all = readStored();
  const empty = !next.date && !next.offset && !next.search && !next.newsOnly && !next.findResult;
  if (empty) delete all[key];
  else all[key] = next;
  try {
    s.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {
    // A FIND result too big for the browser's storage: keep everything else saved.
    try {
      all[key] = { ...next, findResult: null };
      s.setItem(STORAGE_KEY, JSON.stringify(all));
    } catch {
      /* memory still holds it */
    }
  }
}

// The rows History last showed, by request (list, day, ticker, page), held while the app stays
// open (2026-12-04, Ganesh again: "if I come back my search history is gone"). The search box
// came back, but its rows were fetched from nothing, and a ticker search over 30 days took
// 37 seconds (2.8 MB): the table read "Loading..." long enough to look lost. Now the rows he
// left come back at once and are refreshed quietly behind them. Memory only: one search can be
// megabytes, too big for the browser's storage. The last few requests, newest kept.
const PAYLOAD_LIMIT = 8;
const payloads = new Map();

export function holdHistoryPayload(key, payload) {
  if (!key || !payload || typeof payload !== "object") return;
  payloads.delete(key);
  payloads.set(key, payload);
  while (payloads.size > PAYLOAD_LIMIT) payloads.delete(payloads.keys().next().value);
}

export function heldHistoryPayload(key) {
  return (key && payloads.get(key)) || null;
}

// Tests only.
export function resetHistoryMemoryForTests() {
  memory.clear();
  payloads.clear();
  try {
    storage()?.removeItem(STORAGE_KEY);
  } catch {
    /* nothing held */
  }
}
