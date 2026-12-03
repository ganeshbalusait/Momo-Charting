// Option chain ROI targets (2026-12-03, Ganesh: "we have high vol, high oi, strong oi like this why we cannot use the
// targets?"; he chose "Tagged strikes only"). The chain's ROI / Γ ROI columns keep the ENTRY (the OTM contract just
// under 0.20 delta) and show a % only on the strikes the Strike column tags: HIGH VOL, OI WALL, STRONG / MOD OI and
// EM HIGH / EM LOW, on the trade side of the stock (calls above it, puts below), before AND past the entry.
// A tagged strike is a level the stock may reach, not a forecast that it will (OI walls back-test 2026-11-16).

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const levelStrong = (levels, strike) => (Array.isArray(levels) ? levels : []).some((level) => {
  const s = num(level?.strike);
  const strength = String(level?.strength || "").toLowerCase();
  return s !== null && Math.abs(s - strike) < 1e-6 && (strength === "strong" || strength === "moderate");
});

/** The strikes the Strike column tags (App.jsx OptionStrikeBadges): HIGH VOL or OI WALL on either side, a STRONG or
 *  MOD OI level (weak ones are not shown, so they are no target), and the EM HIGH / EM LOW strikes. */
export function chainTaggedStrikes(rows, { oiLevelModel = null, emHighStrike = null, emLowStrike = null } = {}) {
  const tagged = new Set();
  for (const row of Array.isArray(rows) ? rows : []) {
    const strike = num(row?.strike);
    if (strike === null) continue;
    const flag = (name) => Boolean(row?.call?.[name] || row?.put?.[name]);
    if (flag("is_high_volume") || flag("is_liquidity_wall")
      || levelStrong(oiLevelModel?.callLevels, strike) || levelStrong(oiLevelModel?.putLevels, strike)
      || (emHighStrike != null && strike === num(emHighStrike)) || (emLowStrike != null && strike === num(emLowStrike))) {
      tagged.add(strike);
    }
  }
  return tagged;
}

/** The ROI map the chain shows: the entry, its targets that sit on a tagged strike, and a target on every tagged strike
 *  past the entry. Past the entry the % is what the entry contract is worth with the stock at that strike: `project`
 *  (the delta-gamma estimate, for Γ ROI) when given, else at least its intrinsic value (for ROI). */
export function taggedRoiTargets(estimates, { side = "CALL", spot, tagged, project = null } = {}) {
  const out = new Map();
  if (!(estimates instanceof Map)) return out;
  const entry = [...estimates.values()].find((e) => e?.kind === "entry");
  if (!entry) return out;
  const isCall = String(side || "CALL").toUpperCase() !== "PUT";
  const spotPrice = num(spot);
  const entryStrike = num(entry.entryStrike);
  const entryPrice = num(entry.entryPrice);
  out.set(entryStrike, entry);
  const marks = tagged instanceof Set ? tagged : new Set();
  for (const [strike, estimate] of estimates) {
    if (estimate?.kind === "target" && marks.has(Number(strike))) out.set(Number(strike), estimate);
  }
  if (spotPrice === null || entryStrike === null || !(entryPrice > 0)) return out;
  for (const strike of marks) {
    const pastEntry = isCall ? strike > entryStrike : strike < entryStrike;
    if (!pastEntry || out.has(strike)) continue;
    if (project) {
      const est = project({ side: isCall ? "CALL" : "PUT", spotPrice, strike: entryStrike, entryPrice, targetPrice: strike,
        delta: entry.entryDelta, gamma: entry.gamma });
      if (!est) continue;
      out.set(strike, { kind: "target", percent: Math.round(est.roiPercent), entryStrike, entryPrice,
        estimatedExitPrice: est.estimatedExitPrice, targetStrike: strike, gamma: est.gamma, source: "delta-gamma" });
    } else {
      const worth = Math.round(Math.abs(strike - entryStrike) * 100) / 100;
      out.set(strike, { kind: "target", percent: Math.round((worth / entryPrice - 1) * 100), entryStrike, entryPrice,
        estimatedExitPrice: worth, targetStrike: strike, source: "intrinsic" });
    }
  }
  return out;
}
