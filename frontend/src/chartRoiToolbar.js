// The chart toolbar's ROI and Odds buttons (2026-11-30).
// Ganesh: "Odds click - on/off, ROI click - on/off/card open", then "When I click odds ROI is not turning off".
// So the two buttons swap: tapping the one that is off shows it alone (ROI lines, or the odds lines), tapping the
// one that is on takes it away. ROI on also opens the ROI card; Odds never opens it. With both on (picked in the
// card's ROI / Odds / Both switch) tapping one leaves the other. Nothing left = the plan is hidden, kept.

export function showOf(plan) {
  const value = String(plan?.show || "").toLowerCase();
  return value === "odds" || value === "both" ? value : "roi";
}

// Which buttons are lit.
export function roiToolbarState(plan) {
  const on = Boolean(plan) && plan.hidden !== true;
  const show = showOf(plan);
  return { on, roi: on && show !== "odds", odds: on && show !== "roi" };
}

function tap(which, plan, freshPlan) {
  const lit = roiToolbarState(plan);
  const other = which === "roi" ? "odds" : "roi";
  if (lit[which]) {
    // Take this one away; the other stays if it was on too, else everything hides.
    if (lit[other]) return { plan: { ...plan, show: other }, card: "keep" };
    return { plan: { ...plan, hidden: true }, card: "close" };
  }
  const base = plan || freshPlan();
  return { plan: { ...base, hidden: false, show: which }, card: which === "roi" ? "open" : "keep" };
}

export function roiButtonTap(plan, freshPlan) {
  return tap("roi", plan, freshPlan);
}

export function oddsButtonTap(plan, freshPlan) {
  return tap("odds", plan, freshPlan);
}
