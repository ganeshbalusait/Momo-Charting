// Settings, "Webull and Trade" (2026-12-02, his "Webull features and trade turn off the users only allow to me for
// now, in settings our app give me option to enable the features"). The owner's own card: every account with a switch.
// An account switched on can use the Ticker trader, the chart Trade box and the Webull practice section, all of which
// run on the owner's own accounts.
import { useEffect, useState } from "react";
import { FEATURE_ACCESS_URL, accessRows, useIsOwner } from "./featureAccess.js";
import "./featureAccess.css";

export default function FeatureAccessSettings() {
  const owner = useIsOwner();
  const [doc, setDoc] = useState(null);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  useEffect(() => {
    if (!owner) return undefined;
    let live = true;
    fetch(FEATURE_ACCESS_URL, { credentials: "same-origin" })
      .then((res) => res.json().then((body) => ({ res, body })))
      .then(({ res, body }) => { if (live) { if (res.ok) setDoc(body); else setMessage(body?.error || "Could not read the list."); } })
      .catch(() => { if (live) setMessage("Could not read the list."); });
    return () => { live = false; };
  }, [owner]);
  if (!owner) return null;

  const flip = async (row) => {
    setBusy(row.email);
    setMessage("");
    try {
      const res = await fetch(FEATURE_ACCESS_URL, {
        method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: row.email, allowed: !row.allowed }),
      });
      const body = await res.json().catch(() => null);
      if (res.ok && body) setDoc(body);
      else setMessage(body?.error || "Could not save the change.");
    } catch {
      setMessage("Could not save the change.");
    }
    setBusy("");
  };

  const rows = accessRows(doc);
  return (
    <section className="data-card feature-access-card" data-testid="feature-access-card">
      <div className="table-toolbar">
        <span>WEBULL AND TRADE</span>
        <span>Owner only</span>
      </div>
      <div className="feature-access-body">
        <small>Who can use the Ticker trader, the chart Trade box and the Webull practice section. They trade on your own
          Ticker trader and Webull practice accounts, so switch on only people you trust.</small>
        {!doc && !message ? <small>Reading the list...</small> : null}
        <ul className="feature-access-list">
          {rows.map((row) => (
            <li key={row.email} data-testid="feature-access-row" data-email={row.email}>
              <span className="feature-access-who">
                <b>{row.name}</b>
                <small>{row.name !== row.email ? row.email + " · " : ""}{row.role}</small>
              </span>
              <button type="button" role="switch" aria-checked={row.allowed} aria-label={"Webull and Trade for " + row.name}
                className={"feature-access-switch" + (row.allowed ? " is-on" : "")}
                disabled={row.locked || busy === row.email} onClick={() => flip(row)}>
                {busy === row.email ? "Saving..." : row.state}
              </button>
            </li>
          ))}
        </ul>
        {message ? <div className="schwab-settings-message" role="alert">{message}</div> : null}
      </div>
    </section>
  );
}
