// Bot home page. 2026-11-25: Paper 3 / Paper 5 home (state, Journal, Trades, Learned, Ready).
// 2026-12-02 (his "Remove paper trade 3 and 5"): the Paper 3 and Paper 5 screens are gone from the app. The page
// is the panel row, the title and the Webull practice section (WebullPractice.jsx): the switch for where chart
// trades go and both Webull practice accounts. The Paper 3 / Paper 5 bots themselves are not touched here.
import WebullPractice from "./WebullPractice.jsx";
import { useCanTrade } from "./featureAccess.js";
import "./botHome.css";

export default function BotHome({ top }) {
  // 2026-12-02 ("Webull features and trade turn off the users only allow to me"): the owner, and accounts he
  // switches on in Settings, see the Webull section.
  const canTrade = useCanTrade();
  return (
    <div className="bh" data-testid="bh-root">
      {top || null}
      <header className="bh-top">
        <h2>Bot</h2>
      </header>
      {canTrade ? <WebullPractice /> : (
        <p className="bh-locked" data-testid="bh-webull-locked">Webull and Trade are switched off for this account. The owner can switch them on in Settings.</p>
      )}
    </div>
  );
}
