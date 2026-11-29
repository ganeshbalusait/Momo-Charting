// The popup the chart's news and earnings icons open (moved out of ChartEventMarkers.jsx 2026-11-29 so the
// earnings card in EarningsBoard.jsx can use it too).

import { useEffect } from "react";
import { createPortal } from "react-dom";

export function Popup({ label, testId, anchor, onClose, children }) {
  useEffect(() => {
    const onKey = (event) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  // Desktop: a card just above the icon that was tapped. Phone: the stylesheet turns it into a bottom sheet.
  const style = anchor ? { "--chart-events-left": `${anchor.left}px`, "--chart-events-bottom": `${anchor.bottom}px` } : undefined;
  return createPortal(
    <div className="chart-events-backdrop" onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="chart-events-popup" role="dialog" aria-modal="true" aria-label={label} data-testid={testId} style={style}>
        {children}
      </section>
    </div>,
    document.fullscreenElement || document.body,
  );
}

export default Popup;
