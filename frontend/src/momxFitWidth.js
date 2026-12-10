// Fit the scanner board to the screen (2026-12-10, his ask: "all columns need
// to fit it to any desktop/monitors"). On a desktop the whole table is drawn
// smaller, just enough that every column is on screen with no sideways
// scroll. A phone (<= 760px) keeps the full-size table and its sideways
// scroll, as he chose on 2026-11-20 ("don't remove column").
//
// The board is scaled with CSS `zoom` on the table box, so sticky headers,
// the frozen Industry/Symbol columns and clicks keep working.

// 0.75, not lower: at 0.6 he could not read it ("too small for me, i cannot see",
// 2026-12-10). A board still wider than that scrolls sideways as before.
export const FIT_MIN_ZOOM = 0.75;
export const FIT_PHONE_MAX_WIDTH = 760;

/**
 * The zoom that makes a table `natural` px wide fit in `available` px.
 * 1 when it already fits (never enlarged), on a phone, or when either width
 * is unknown; never below FIT_MIN_ZOOM (text would be unreadable). Rounded
 * DOWN to 3 decimals so rounding can never leave a 1px sideways scroll.
 */
export function fitZoom(natural, available, viewportWidth) {
  const n = Number(natural);
  const a = Number(available);
  const vw = Number(viewportWidth);
  if (Number.isFinite(vw) && vw > 0 && vw <= FIT_PHONE_MAX_WIDTH) return 1;
  if (!Number.isFinite(n) || !Number.isFinite(a) || n <= 0 || a <= 0) return 1;
  if (n <= a) return 1;
  return Math.max(FIT_MIN_ZOOM, Math.floor((a / n) * 1000) / 1000);
}

// The Fresh column (2026-12-10, his ask: "give me option resize"). Its text
// ("RVOL 5m 3.0 09:47 · ADX 5m bull cross (ADX 17) 09:42 · 2m") made it ~660px
// wide, which shrank the whole fitted board until he "cannot see". It now has
// a set width (text wraps inside it) that he drags wider or narrower from the
// right edge of its header; the rest of the board fits around it.
export const FRESH_WIDTH_KEY = "momx.scanner.freshWidth";
export const FRESH_WIDTH_DEFAULT = 180;
export const FRESH_WIDTH_MIN = 90;
export const FRESH_WIDTH_MAX = 700;

export function clampFreshWidth(value) {
  const n = Number(value);
  if (value === null || value === undefined || value === "" || !Number.isFinite(n)) return FRESH_WIDTH_DEFAULT;
  return Math.round(Math.min(FRESH_WIDTH_MAX, Math.max(FRESH_WIDTH_MIN, n)));
}

/** A drag of `dx` screen px on a board drawn at `zoom` moves the edge dx / zoom CSS px. */
export function draggedFreshWidth(startWidth, dx, zoom) {
  const z = Number(zoom) > 0 ? Number(zoom) : 1;
  return clampFreshWidth(Number(startWidth) + (Number(dx) || 0) / z);
}

export function readFreshWidth(storage) {
  try {
    const raw = (storage || window.localStorage).getItem(FRESH_WIDTH_KEY);
    return raw == null ? FRESH_WIDTH_DEFAULT : clampFreshWidth(raw);
  } catch {
    return FRESH_WIDTH_DEFAULT;
  }
}

export function writeFreshWidth(width, storage) {
  try {
    (storage || window.localStorage).setItem(FRESH_WIDTH_KEY, String(clampFreshWidth(width)));
  } catch {
    // Private mode or a full quota: the width resets next time, nothing breaks.
  }
}
