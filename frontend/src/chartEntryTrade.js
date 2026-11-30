// Tap the chart's Entry label -> trade it in the Ticker trader (2026-11-30).
// Ganesh: "In chart from entry ... if clicked the entry from the chart take trade 'ticker trade'".
// The tap only asks first; the trade starts after he confirms. SIMULATED: the Ticker trader
// has no broker client, it scores the trade at the option's ask / bid inside the app.

// Which label box (if any) a click at {x, y} landed on. boxes: {key: {x, y, w, h}} in the pane's media pixels.
export function labelAt(boxes, point) {
  if (!boxes || !point) return null;
  const x = Number(point.x);
  const y = Number(point.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  for (const [key, box] of Object.entries(boxes)) {
    if (!box) continue;
    if (x >= box.x - 2 && x <= box.x + box.w + 2 && y >= box.y - 2 && y <= box.y + box.h + 2) return key;
  }
  return null;
}

// The Ticker trader's start request for this chart's plan: the ticker and the side drawn
// (Both and Auto trade the side the plan is on). null when there is nothing to trade.
export function entryTradeRequest(ticker, plan) {
  const name = String(ticker || "").trim().toUpperCase();
  if (!name || !plan || plan.hidden === true) return null;
  const side = String(plan.side || "CALL").toUpperCase() === "PUT" ? "PUT" : "CALL";
  return { ticker: name, side };
}

export function entryTradeQuestion(request) {
  if (!request) return "";
  return `Trade ${request.ticker} ${request.side === "PUT" ? "Put" : "Call"} in the Ticker trader?`;
}
