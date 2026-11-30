// The chart toolbar's Odds button (2026-11-30, Ganesh: "Odds click - on/off, ROI click - on/off/card open").
// Odds only shows or hides the odds % on the Entry / Target / Stop lines; it never opens the ROI card.

export function oddsButtonTap(plan) {
  const value = String(plan?.show || "").toLowerCase();
  const show = value === "odds" || value === "both" ? value : "roi";
  return { ...plan, show: show === "roi" ? "both" : "roi" };
}
