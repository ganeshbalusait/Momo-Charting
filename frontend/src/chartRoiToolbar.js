// What the chart toolbar's ROI, Odds and phone side (C) buttons do (2026-11-30).
// Ganesh: "keep ROI and odds ... turn on/off to click" - picked "Plain on/off, no card".
// ROI shows / hides its lines and Odds its % labels; neither tap opens the ROI card any more.
// The card opens from the lit side button (desktop) or the C button (phone).

// ROI on/off. On brings back the kept plan (or a fresh one); off keeps the plan and closes the card.
export function roiButtonTap(plan, freshPlan) {
  const on = Boolean(plan) && plan.hidden !== true;
  if (on) return { plan: { ...plan, hidden: true }, closeCard: true };
  return { plan: plan ? { ...plan, hidden: false } : freshPlan(), closeCard: false };
}

// Odds on/off: the % labels on Entry / Target / Stop. The card stays as it is.
export function oddsButtonTap(plan) {
  const show = plan?.show === "odds" || plan?.show === "both" ? plan.show : "roi";
  return { ...plan, show: show === "roi" ? "both" : "roi" };
}

// Phone C button: opens or closes the ROI card (the side is picked inside the card).
export function phoneSideButtonTap(cardOpen) {
  return !cardOpen;
}
