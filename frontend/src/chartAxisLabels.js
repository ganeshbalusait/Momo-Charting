function axisLabelParts(label) {
  if (Array.isArray(label?.parts) && label.parts.length) return label.parts;
  return [{ key: label?.key || "", title: label?.title || "", color: label?.color || "#8fa7c5" }];
}

function isPivotPart(part) {
  return String(part?.key || "").startsWith("pivot-");
}

function isOiPart(part) {
  return String(part?.key || "").startsWith("oi-wall-");
}

function axisLabelPriority(label) {
  const keys = axisLabelParts(label).map(({ key }) => String(key || ""));
  if (keys.some((key) => key === "live-price")) return 1_000;
  if (keys.some((key) => key.startsWith("price-alert-"))) return 900;
  if (keys.some((key) => key.startsWith("oi-wall-"))) {
    return 800 + Math.max(0, Number(label?.priority) || 0);
  }
  if (keys.some((key) => key.startsWith("session-level-"))) return 700;
  // Big swing Fib (2026-11-20): above the pivots, or a busy chart showed no
  // Fib tag at all; below the walls and session levels.
  if (keys.some((key) => key.startsWith("fib-swing-"))) return 650;
  // Chart pattern (chartPattern.js, 2026-11-20): the line that broke and its
  // target - one or two tags, just above the Fib tags so a busy D/W/M chart
  // still names the pattern.
  if (keys.some((key) => key.startsWith("chart-pattern-"))) return 660;
  // VCP plan (vcp.js, 2026-12-05): entry / stop / targets / exit, same tier.
  if (keys.some((key) => key.startsWith("vcp-"))) return 660;
  if (keys.some((key) => key.startsWith("pivot-"))) return 600;
  if (keys.some((key) => key.startsWith("persons-pivot-"))) return 550;
  return 400 + Math.max(0, Number(label?.priority) || 0);
}

// Names a blocked MTF MA level may add to the chip that displaced it.
const MAX_MERGED_NAMES = 2;
const MERGED_OVERFLOW_KEY = "merged-overflow";
// Chips already on a row before a Fib tag may sit beside them: LIVE plus the
// four D / W lines, which often all sit near the price.
const MAX_FIB_BESIDE = 4;

// How far (px, from the chip's normal right edge) a "beside" chip moves left:
// past every chip it sits beside, measured where possible. widthOf(key)
// returns a chip's text width in px or null when it is not on screen yet.
export function axisLabelBesideOffsets(labels, widthOf = () => null, spacing = 6) {
  const list = Array.isArray(labels) ? labels : [];
  const byKey = new Map(list.map((label) => [String(label.key || label.title), label]));
  const offsets = new Map();
  const estimate = (label) => String(label?.title || "").length * 5.6 + 8;
  const resolve = (key, depth = 0) => {
    if (offsets.has(key)) return offsets.get(key);
    const label = byKey.get(key);
    if (!label || !Array.isArray(label.beside) || !label.beside.length || depth > 8) {
      offsets.set(key, 0);
      return 0;
    }
    let offset = 0;
    label.beside.forEach((otherKey) => {
      const other = byKey.get(otherKey);
      if (!other) return;
      const measured = Number(widthOf(otherKey));
      const width = Number.isFinite(measured) && measured > 0 ? measured : estimate(other);
      offset = Math.max(offset, resolve(otherKey, depth + 1) + width + spacing);
    });
    offsets.set(key, offset);
    return offset;
  };
  list.forEach((label) => resolve(String(label.key || label.title)));
  return offsets;
}

export function layoutChartAxisLabels(labels, {
  paneHeight,
  padding = 9,
  minimumGap = 18,
} = {}) {
  const height = Number(paneHeight);
  const gap = Math.max(1, Number(minimumGap) || 18);
  const inset = Math.max(0, Number(padding) || 0);
  const minimumTop = inset;
  const maximumTop = Math.max(minimumTop, height - inset);
  if (!Number.isFinite(height) || height <= inset * 2) return [];

  const candidates = (Array.isArray(labels) ? labels : [])
    .flatMap((label, index) => {
      const top = Number(label?.top);
      // A visible name must remain welded to the y-coordinate of the line it
      // identifies. Moving edge labels inward made them point at a different
      // price, so let the chart's existing edge badges handle off-screen
      // levels instead.
      if (!Number.isFinite(top) || top < minimumTop || top > maximumTop) return [];
      return [{
        ...label,
        top,
        _axisOrder: index,
        _axisPriority: axisLabelPriority(label),
      }];
    });

  // LIVE, alerts, and OI walls identify an exact tradable price. Keep their
  // surviving chips on that exact y-coordinate, choosing the most important
  // one when two fixed labels cannot both fit.
  const fixed = [];
  candidates
    .filter((label) => label.preservePricePosition)
    .sort((left, right) => (
      right._axisPriority - left._axisPriority
      || left._axisOrder - right._axisOrder
    ))
    .forEach((label) => {
      if (fixed.some((existing) => Math.abs(existing.top - label.top) < gap)) return;
      fixed.push(label);
    });

  // Ordinary study labels must also remain on the exact y-coordinate of the
  // line they name. Keep the highest-value label when levels are crowded and
  // hide colliding names; sliding a name into a free row creates a misleading
  // visual gap between the indicator and its label.
  const positioned = [...fixed];
  candidates
    .filter((label) => !label.preservePricePosition)
    .sort((left, right) => (
      right._axisPriority - left._axisPriority
      || left._axisOrder - right._axisOrder
    ))
    .forEach((label) => {
      const blockerIndex = positioned.findIndex((existing) => (
        Math.abs(existing.top - label.top) < gap
      ));
      if (blockerIndex < 0) {
        positioned.push(label);
        return;
      }
      // Hiding a blocked name is right for the crowded studies (a pane full of
      // pivots would otherwise concatenate into one unreadable chip), but a
      // level whose whole purpose is to be read at a price should not vanish
      // just because a wall sits a pixel away - an MTF MA level at 510.08
      // against a 4K wall at 510.00 is 1.5px apart and always lost. Labels that
      // opt in join the chip that displaced them instead, the same way a pivot
      // sharing an exact price merges with its wall.
      if (!label.mergeWhenBlocked) return;
      const blocker = positioned[blockerIndex];
      const blockerParts = axisLabelParts(blocker);
      // A Fib tag blocked by the LIVE tag or another Fib tag sits BESIDE it on
      // the same row, to its left, so every Fib line keeps its "W Fib 50%
      // (328.94)" tag like the M one (2026-11-21 "I need label W fib 50%",
      // then "See how big swing fib label for M do the same"). Before, it hid.
      // App.jsx moves the chip left of the chips named in `beside`. At most
      // MAX_FIB_BESIDE chips share one row so a crowded pane stays readable.
      const isFibLabel = axisLabelParts(label).some(({ key }) => String(key || "").startsWith("fib-swing-"));
      const blockerIsFibOrLive = ({ key }) => String(key || "") === "live-price"
        || String(key || "").startsWith("fib-swing-");
      if (isFibLabel && blockerParts.some(blockerIsFibOrLive)) {
        const neighbours = positioned.filter((existing) => Math.abs(existing.top - label.top) < gap);
        if (neighbours.length > MAX_FIB_BESIDE) return;
        positioned.push({ ...label, beside: neighbours.map((existing) => String(existing.key || existing.title)) });
        return;
      }
      // The LIVE chip names the traded price and nothing may join it: on a
      // $3.97 ticker (MNKD 2026-09-30) nine MA levels sat within a few cents,
      // merged into LIVE, and the chip outgrew the phone pane, pushing the
      // price itself off-screen.
      if (blockerParts.some(({ key }) => String(key || "") === "live-price")) return;
      // A Fib tag never joins another Fib tag (2026-11-20, NVDA W on a phone:
      // three nearby Fib levels made one 399px chip). It still joins a wall,
      // a session level or an alert, so its line keeps a name.
      const isFib = ({ key }) => String(key || "").startsWith("fib-swing-");
      if (axisLabelParts(label).some(isFib) && blockerParts.some(isFib)) return;
      const extraParts = axisLabelParts(label)
        .filter((part) => !blockerParts.some(({ key, title }) => (
          key === part.key || (part.title && title === part.title)
        )));
      if (!extraParts.length) return;
      const mergedCount = Number(blocker._axisMergedCount) || 0;
      const hiddenCount = Number(blocker._axisHiddenCount) || 0;
      // At most MAX_MERGED_NAMES names ride on one chip; the rest are counted
      // ("+2") so a crowded cheap ticker cannot build a pane-wide chip.
      const room = Math.max(0, MAX_MERGED_NAMES - mergedCount);
      const shown = extraParts.slice(0, room);
      const nextHidden = hiddenCount + extraParts.length - shown.length;
      const baseParts = blockerParts.filter(({ key }) => key !== MERGED_OVERFLOW_KEY);
      const parts = [
        ...baseParts,
        ...shown,
        ...(nextHidden > 0 ? [{ key: MERGED_OVERFLOW_KEY, title: `+${nextHidden}`, color: "#8fa7c5" }] : []),
      ];
      positioned[blockerIndex] = {
        ...blocker,
        parts,
        title: parts.map(({ title }) => title).filter(Boolean).join(" · "),
        _axisMergedCount: mergedCount + shown.length,
        _axisHiddenCount: nextHidden,
      };
    });

  return positioned
    .sort((left, right) => left.top - right.top || left._axisOrder - right._axisOrder)
    .map(({ _axisOrder, _axisPriority, _axisMergedCount, _axisHiddenCount, ...label }) => label);
}

export function mergePivotAndOiAxisLabels(labels, tolerance = 0.000001) {
  return (Array.isArray(labels) ? labels : []).reduce((merged, label) => {
    const labelParts = axisLabelParts(label);
    const labelHasPivot = labelParts.some(isPivotPart);
    const labelHasOi = labelParts.some(isOiPart);
    const matchingIndex = merged.findIndex((existing) => {
      if (Math.abs(Number(existing.price) - Number(label.price)) > tolerance) return false;
      const existingParts = axisLabelParts(existing);
      return (labelHasPivot && existingParts.some(isOiPart))
        || (labelHasOi && existingParts.some(isPivotPart));
    });
    if (matchingIndex < 0) return [...merged, { ...label, parts: labelParts }];

    const existing = merged[matchingIndex];
    const parts = [...axisLabelParts(existing), ...labelParts]
      .filter((part, index, all) => all.findIndex(({ key }) => key === part.key) === index);
    const oiLabel = labelHasOi ? label : existing;
    const combined = {
      ...existing,
      ...oiLabel,
      key: parts.map(({ key }) => key).join("+"),
      title: parts.map(({ title }) => title).filter(Boolean).join(" · "),
      parts,
      preservePricePosition: true,
      priority: Math.max(Number(existing.priority || 0), Number(label.priority || 0)),
    };
    return merged.map((item, index) => (index === matchingIndex ? combined : item));
  }, []);
}
