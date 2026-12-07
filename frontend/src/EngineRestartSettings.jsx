// Settings, "Scanner engine" (2026-12-07, his "Don't restart the pc required restart the app" and "Yes" to a
// button). Owner only. Restarts the scanner engine (not the PC, not the charts) so new scanner / Trade / Webull
// practice code runs; then waits until the new engine answers. Logic in engineRestart.js.
import { useEffect, useRef, useState } from "react";
import { ENGINE_CONFIRM_TEXT, ENGINE_OLD_TEXT, ENGINE_POLL_MS, ENGINE_RESTART_URL, ENGINE_URL, engineStartedText,
  restartAnswer, restartProgress } from "./engineRestart.js";
import { useIsOwner } from "./featureAccess.js";
import "./engineRestart.css";

async function readEngine() {
  try {
    const res = await fetch(ENGINE_URL, { credentials: "same-origin", cache: "no-store" });
    const body = await res.json().catch(() => null);
    return { status: res.status, body };
  } catch {
    return { status: 0, body: null };
  }
}

export default function EngineRestartSettings() {
  const owner = useIsOwner();
  const [engine, setEngine] = useState(null);       // {status, body} of the last read
  const [step, setStep] = useState("idle");          // idle | confirm | sending | waiting | done
  const [message, setMessage] = useState("");
  const run = useRef(0);

  useEffect(() => {
    if (!owner) return undefined;
    let live = true;
    readEngine().then((read) => { if (live) setEngine(read); });
    return () => { live = false; run.current += 1; };
  }, [owner]);
  if (!owner) return null;

  const old = engine?.status === 404;
  const started = engine?.status === 200 ? engineStartedText(engine.body?.startedAt) : "";

  const restart = async () => {
    const mine = ++run.current;
    setStep("sending");
    setMessage("");
    const before = engine?.status === 200 ? engine.body?.startedAt || null : null;
    let status = 0;
    let body = null;
    try {
      const res = await fetch(ENGINE_RESTART_URL, {
        method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: "{}",
      });
      status = res.status;
      body = await res.json().catch(() => null);
    } catch {
      status = 0;
    }
    if (mine !== run.current) return;
    const answer = restartAnswer(status, body);
    setMessage(answer.text);
    if (!answer.ok) {
      setStep("done");
      if (status === 404) setEngine({ status: 404, body });
      return;
    }
    setStep("waiting");
    const t0 = Date.now();
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, ENGINE_POLL_MS));
      if (mine !== run.current) return;
      const read = await readEngine();
      if (mine !== run.current) return;
      const p = restartProgress({ before, reply: read.status === 200 ? read.body : null, elapsedMs: Date.now() - t0 });
      setMessage(p.text);
      if (p.done) {
        if (p.back) setEngine(read);
        setStep("done");
        return;
      }
    }
  };

  const busy = step === "sending" || step === "waiting";
  return (
    <section className="data-card engine-restart-card" data-testid="engine-restart-card">
      <div className="table-toolbar">
        <span>SCANNER ENGINE</span>
        <span>Owner only</span>
      </div>
      <div className="engine-restart-body">
        <small>Restarts the scanner engine (not the PC) so new scanner, chart Trade, Ticker trader and Webull practice
          changes start working. Takes about a minute; charts keep working.</small>
        <small data-testid="engine-restart-started">
          {old ? ENGINE_OLD_TEXT : started ? `Running since ${started}.` : engine ? "Could not read the engine." : "Reading..."}
        </small>
        {step === "confirm" ? (
          <div className="engine-restart-confirm" data-testid="engine-restart-confirm">
            <small>{ENGINE_CONFIRM_TEXT}</small>
            <div className="engine-restart-actions">
              <button type="button" className="engine-restart-button is-danger" onClick={restart}>Yes, restart</button>
              <button type="button" className="engine-restart-button" onClick={() => setStep("idle")}>Cancel</button>
            </div>
          </div>
        ) : (
          <div className="engine-restart-actions">
            <button type="button" className="engine-restart-button" data-testid="engine-restart-button"
              disabled={busy || old} onClick={() => { setMessage(""); setStep("confirm"); }}>
              {busy ? "Restarting..." : "Restart scanner engine"}
            </button>
          </div>
        )}
        {message ? <small className="engine-restart-message" data-testid="engine-restart-message" role="status">{message}</small> : null}
      </div>
    </section>
  );
}
