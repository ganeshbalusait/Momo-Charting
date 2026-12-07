"""The MomX scanner as its OWN process. Not a workaround - the architecture.

Why this is a separate process, measured 2026-08-28 07:20 ET:

    same 30-minute fetch, same machine, same network
      standalone process : 60 symbols in 10.0s
      inside api_server   : still running after 5h19m

api_server is CPU-saturated by the chart engine (study-extend, chart warmers,
chain builders - visible all through api_server.out.log). It had burned 19,480
CPU-seconds in 5h19m wall. A 357-symbol board build sharing that GIL crawls,
and worse, it steals cycles from the charts the trader is actually looking at.
This repo has a documented history of exactly this failure (the OI-finder
saturation, the six-chart study starvation).

So the scanner owns a process. It cannot starve the chart engine and the chart
engine cannot starve it. api_server proxies the momx routes here and NEVER
builds a board itself - see the note on _momx_proxy in api_server.

Supervised by scripts/scanner_watchdog.ps1 alongside api_server and the gateway.
Run standalone with:  .venv/Scripts/python.exe momx_worker.py
"""

from __future__ import annotations

import gzip
import json
import sys
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

import atexit
import signal
import time

from momx import board, fastlane, feed, grade_log, history, live_rvol, momo_alert, movers, query, service

PORT = 3010


class ScannerHTTPServer(ThreadingHTTPServer):
    request_queue_size = 128

#: Momentum event ledger, keyed by list name. Lives here rather than in
#: api_server so the diff runs in the process that owns the board snapshots.
_LEDGERS: dict[str, dict] = {}

#: Momo Alert state, PER USER (2026-08-30: each account tunes its own
#: timeframes/thresholds/sound/phone topic; one user change never touches
#: another). Board baselines (prev/stamps) are shared - there is one market -
#: but every account gets its own cooldown ledger and alert list, evaluated
#: against ITS config. A background thread evaluates every ~10s so a user
#: phone push fires from the worker even with every browser closed; the
#: request handlers only READ.
import threading as _threading

_MOMO = {
    "stamps": {},  # list name -> last diffed generatedAt (shared)
    "prev": {},    # list name -> last completed payload (shared)
    "users": {},   # email -> {"cooldown": {sym: epoch}, "alerts": [...]}
}
_MOMO_LOCK = _threading.Lock()
#: The chart Entry route (2026-12-07 review): start_chart + open_trade + set_follow as one step, one tap at a time.
#: 2026-12-07 every Entry is its own order: it no longer guards "never two buys on one ticker and side"; it serializes
#: Entries, so each one's cash check sees the one before it.
_ENTRY_LOCK = _threading.Lock()
_MOMO_ALERT_CAP = 20
_MOMO_EVAL_SECONDS = 10.0


def _momo_user_state(email: str) -> dict:
    held = _MOMO["users"].get(email)
    if held is None:
        held = {"cooldown": {}, "alerts": []}
        _MOMO["users"][email] = held
    return held


def _momo_evaluate() -> None:
    """Diff any new builds against EVERY account config, push per account.

    Both directions of each list (spec 2026-09-24): the bear board is keyed
    "<list> BEAR" in the ledgers and in the alert's ``list`` text, so a bear
    RVOL spike reads "MOMO NVDA ... (Mag7 BEAR)" on the phone."""
    for name in ("Mag7", "Watchlist"):
      for direction in ("bull", "bear"):
        key = name if direction == "bull" else f"{name} BEAR"
        try:
            current = service.snapshot(name, direction)
        except Exception:  # noqa: BLE001 - one bad list must not kill alerts
            continue
        if current.get("warming") or current.get("fromDisk"):
            continue  # not a completed live build; keep the old baseline
        current = {**current, "list": key}
        stamp = current.get("generatedAt")
        per_user_fresh = []
        with _MOMO_LOCK:
            if not stamp or stamp == _MOMO["stamps"].get(key):
                continue
            previous = _MOMO["prev"].get(key)
            _MOMO["prev"][key] = current
            _MOMO["stamps"][key] = stamp
            for email, config in momo_alert.all_user_configs().items():
                state = _momo_user_state(email)
                fresh = momo_alert.detect(current, previous, config, state["cooldown"])
                if fresh:
                    state["alerts"] = (fresh[::-1] + state["alerts"])[:_MOMO_ALERT_CAP]
                    per_user_fresh.append((config, fresh))
        # Pushes OUTSIDE the lock: network calls must never block readers.
        # The push window gates ONLY the phone push (trader, 2026-08-31:
        # "ntfy alert momo scanner from 9:15am to 3:30pm est"); the in-app
        # alerts were already recorded above regardless.
        for config, fresh in per_user_fresh:
            if not momo_alert.push_window_allows(config):
                continue
            momo_alert.push_ntfy(fresh, config.get("ntfyTopic") or "")


#: The auto-managed list of the day's biggest gainers. Named like any other
#: list so it appears in the picker, the history archive and the alerts with
#: no special-casing anywhere downstream.
MOVERS_LIST_NAME = "Movers"

#: Every 5 minutes. The screener is one small HTTP call, but each MEMBERSHIP
#: change costs a board build, so this is slow enough that the list settles.
_MOVERS_REFRESH_SECONDS = 300.0

#: Regular trading hours only, in ET minutes-of-day. The screener reports the
#: regular session; premarket movers are the Premarket scanner's job, and a
#: list that silently held yesterday's names overnight would be worse than an
#: empty one.
_MOVERS_OPEN_MINUTE = 9 * 60 + 25
_MOVERS_CLOSE_MINUTE = 16 * 60 + 5


def _movers_credentials() -> tuple[str, str]:
    """The PAPER5 profile: measured 2026-09-03, the only key of the four that
    the screener accepts (the rest 401 on market data too - they are dead)."""
    import os

    return (
        os.getenv("ALPACA_PROFILE_PAPER5_KEY_ID", "") or "",
        os.getenv("ALPACA_PROFILE_PAPER5_SECRET_KEY", "") or "",
    )


def _movers_window_open(now_et) -> bool:
    if now_et.weekday() >= 5:
        return False
    minute = now_et.hour * 60 + now_et.minute
    return _MOVERS_OPEN_MINUTE <= minute <= _MOVERS_CLOSE_MINUTE


def _movers_refresh() -> dict:
    """One pass: fetch, filter, and write ONLY if the membership changed."""
    key, secret = _movers_credentials()
    gainers = movers.fetch_gainers(key, secret)
    if not gainers:
        # A dead key, a rate limit or a screener outage. Leave the list alone;
        # emptying a board he is watching is far worse than a stale one.
        return {"ok": False, "reason": "no gainers returned", "wrote": False}
    # Oversample, then cut to the cap only after the no-options names are gone
    # (2026-09-26: 101 of 162 movers the back-test traded had no options; with
    # the scanner now options-only they would take slots and never show).
    picked = movers.select_movers(gainers, limit=movers.MAX_SYMBOLS * 3)
    if picked:
        # Second pass, against the asset NAMES: 2x/3x single-stock wrappers
        # look like ordinary tickers (MSTX, HOOG, SNOU) and filled 20 of the
        # first 26 slots with geared copies of the same few underlyings.
        picked = movers.drop_leveraged(picked, movers.fetch_asset_names(picked, key, secret))
    picked = service.drop_no_options(picked)[: movers.MAX_SYMBOLS]
    if not picked:
        return {"ok": True, "reason": "nothing cleared the filters", "wrote": False}
    try:
        current = board.load_universe(MOVERS_LIST_NAME)
    except Exception:  # noqa: BLE001 - the list does not exist yet
        current = []
    if not movers.membership_changed(current, picked):
        return {"ok": True, "reason": "unchanged", "wrote": False, "count": len(picked)}
    board.save_universe(picked, MOVERS_LIST_NAME, create=True)
    service.refresh_now(MOVERS_LIST_NAME)
    return {"ok": True, "wrote": True, "count": len(picked), "symbols": picked[:10]}


def _movers_loop() -> None:
    from datetime import datetime
    from zoneinfo import ZoneInfo

    eastern = ZoneInfo("America/New_York")
    while True:
        try:
            if _movers_window_open(datetime.now(eastern)):
                _movers_refresh()
        except Exception:  # noqa: BLE001 - this loop must never take the worker down
            pass
        time.sleep(_MOVERS_REFRESH_SECONDS)


def _momo_loop() -> None:
    while True:
        time.sleep(_MOMO_EVAL_SECONDS)
        try:
            _momo_evaluate()
        except Exception:  # noqa: BLE001 - the evaluator must never die
            pass


def _momo_alerts(email: str) -> dict:
    """This account recent alerts. Evaluation is the loop job; a poll only
    piggybacks a catch-up call so a just-started worker answers fresh."""
    try:
        _momo_evaluate()
    except Exception:  # noqa: BLE001
        pass
    config = momo_alert.load_user_config(email)
    with _MOMO_LOCK:
        state = _momo_user_state(email)
        return {
            "alerts": list(state["alerts"]),
            "sound": bool(config.get("sound", True)),
        }


def _ledger_key(name: str, direction: str) -> str:
    return f"{name}|bear" if direction == "bear" else name


def _direction(query: dict) -> str:
    """``?dir=bear`` selects the BEAR board (spec 2026-09-24); anything else is bull."""
    try:
        return "bear" if str(query.get("dir", [""])[0]).strip().lower() == "bear" else "bull"
    except (AttributeError, IndexError, TypeError):
        return "bull"


#: X-AGX-User email -> (checked at, is admin). api_server forwards the session
#: email on every proxied request; the role is read from the app's user table
#: READ-ONLY (never AuthService - its constructor writes the schema) and held
#: ADMIN_CACHE_SECONDS so a 15 s poll never hits the database each time.
ADMIN_CACHE_SECONDS = 300
_ADMIN_CACHE: dict[str, tuple[float, bool]] = {}


def viewer_can_trade(email: object) -> bool:
    """Webull and the chart Trade (2026-12-02, "only allow to me for now"): the owner, and accounts he switches on in
    Settings. Any error -> False."""
    try:
        import feature_access
        return feature_access.can_trade(email)
    except Exception:  # noqa: BLE001 - nobody, never everybody
        return False


def viewer_is_owner(email: object) -> bool:
    """Only the owner (the AI read spends the owner's AI share). Any error -> False."""
    try:
        import feature_access
        owner = feature_access.owner_email()
        return bool(owner) and str(email or "").strip().lower() == owner.strip().lower()
    except Exception:  # noqa: BLE001
        return False


def viewer_is_admin(email: object, db_path: object = None) -> bool:
    """True only for an active admin account. No email / any error -> False."""
    key = str(email or "").strip().lower()
    if not key:
        return False
    held = _ADMIN_CACHE.get(key)
    now = time.monotonic()
    if held is not None and now - held[0] < ADMIN_CACHE_SECONDS:
        return held[1]
    result = False
    try:
        import sqlite3
        from pathlib import Path
        from config import DATABASE_PATH
        uri = Path(db_path or DATABASE_PATH).resolve().as_uri() + "?mode=ro"
        connection = sqlite3.connect(uri, uri=True, timeout=5.0)
        try:
            row = connection.execute(
                "SELECT role FROM app_users WHERE email = ? COLLATE NOCASE AND is_active = 1", (key,)
            ).fetchone()
        finally:
            connection.close()
        result = bool(row) and str(row[0]) == "admin"
    except Exception:  # noqa: BLE001 - unknown means not admin
        result = False
    _ADMIN_CACHE[key] = (now, result)
    return result


# ---- Webull practice next to the Ticker trader (2026-12-01) ------------------------------------
WEBULL_NOT_RUNNING = "Webull practice is not running."


def _webull_destination(mode: object) -> str:
    """The chart Entry box's "where it goes" line for the Webull practice switch."""
    return {"cash": "Ticker trader + Webull Cash", "margin": "Ticker trader + Webull Margin",
            "both": "Ticker trader + Webull Cash and Margin"}.get(str(mode or ""), "Ticker trader")


def _webull_sims(runs: list) -> dict:
    """The Ticker trader's numbers for each chart Entry (by entryId), shown next to each Webull leg:
    waiting (no buy yet), open (realized + open P&L at the last bid) or closed (its P&L)."""
    sims: dict = {}
    for run in runs or []:
        if not isinstance(run, dict):
            continue
        for trade in run.get("trades") or []:
            if isinstance(trade, dict) and trade.get("entryId"):
                sims[str(trade["entryId"])] = {"status": "closed", "qty": trade.get("qty"),
                                               "entry": trade.get("entry"), "pl": trade.get("pl"),
                                               "follows": trade.get("followName")}
        held, chart = run.get("open"), run.get("chart")
        if isinstance(held, dict) and held.get("entryId"):
            open_pl = run.get("openPl")
            pl = None if open_pl is None else round(float(held.get("pl") or 0.0) + float(open_pl), 2)
            sims[str(held["entryId"])] = {"status": "open", "qty": held.get("qty"), "entry": held.get("entry"),
                                          "pl": pl, "follows": held.get("followName")}
        elif isinstance(chart, dict) and chart.get("entryId") and run.get("status") == "waiting":
            sims[str(chart["entryId"])] = {"status": "waiting", "qty": chart.get("qty"), "entry": None, "pl": None}
    return sims


def _webull_alert(title: str, body: str) -> None:
    """The engine's 3:58 PM phone push to the owner's topics. Never raises: one failed topic does not
    stop the next, and a failure is only printed."""
    try:
        from momx import momo_alert as _alert_push
        from momx import trade_check as _alert_owners
        topics = _alert_owners.owner_topics(viewer_is_admin)
    except Exception as exc:  # noqa: BLE001
        print(f"[webull-paper] alert not sent: {type(exc).__name__}: {exc}", flush=True)
        return
    for topic in topics:
        try:
            _alert_push._default_poster(topic, title, body, "warning")
        except Exception as exc:  # noqa: BLE001
            print(f"[webull-paper] alert not sent: {type(exc).__name__}: {exc}", flush=True)


def _momentum(list_name: str | None, direction: str = "bull") -> dict:
    """New-match and RVOL-crossing events since the previous completed build.

    Re-diffs ONLY when generatedAt moves (once per build), so the panel's 15s
    poll costs microseconds no matter how often it is called. The bear board
    keeps its own ledger under ``<list>|bear``.
    """
    direction = "bear" if direction == "bear" else "bull"
    current = service.snapshot(list_name, direction)
    name = str(current.get("list") or "")
    key = _ledger_key(name, direction)
    held = _LEDGERS.get(key) or {"stamp": None, "prev": None, "events": []}
    stamp = current.get("generatedAt")
    if stamp and stamp != held["stamp"] and not current.get("warming"):
        # NEW matches plus RVOL 1h / 2h / 4h at 1.0 or more; no LOST chips (2026-12-01).
        fresh = fastlane.strip_events(held["prev"], current)
        held["events"] = fastlane.merge_events(held["events"], fresh, cap=50)
        held["prev"] = current
        held["stamp"] = stamp
        _LEDGERS[key] = held
    # On EVERY read, not just on a new build: right after a paste the
    # snapshot is a warming placeholder carrying the new universe, and the
    # chips for the tickers he just removed must go now, not 30s later.
    pruned = fastlane.prune_events(held["events"], current)
    if len(pruned) != len(held["events"]):
        held["events"] = pruned
        _LEDGERS[key] = held
    return {"events": held["events"], "list": name, "generatedAt": stamp, "direction": direction}


def _clear_momentum(list_name: str | None) -> dict:
    """Empty the strip for one list. The diff baseline is kept, so the next
    build reports only what changes after the clear, not a replay."""
    current = service.snapshot(list_name)
    name = str(current.get("list") or "")
    for key in (name, _ledger_key(name, "bear")):   # both directions of the list
        held = _LEDGERS.get(key)
        if held is not None:
            held["events"] = []
            _LEDGERS[key] = held
    return {"events": [], "list": name, "generatedAt": current.get("generatedAt"), "cleared": True}


def _int_or_zero(value) -> int:
    """A query-string integer, or 0. Never raises on a hand-typed URL."""
    try:
        return max(0, int(str(value).strip()))
    except (TypeError, ValueError):
        return 0


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt: str, *args: object) -> None:
        return  # a 15s poll would fill the log with noise

    def _momo_user(self) -> str:
        """The account this request acts for. api_server forwards the session
        email in X-AGX-User; a bare :3010 request (local tooling) falls back
        to the shared default profile."""
        return str(
            self.headers.get("X-AGX-User") or momo_alert.DEFAULT_USER
        ).strip().lower() or momo_alert.DEFAULT_USER

    #: Below this, gzip costs more CPU than the bytes it saves.
    GZIP_MIN_BYTES = 8192

    def _json(self, status: HTTPStatus, payload: object) -> None:
        """JSON, gzipped when the client asked and it is worth it.

        The scanner history made this necessary: ONE day of the Watchlist
        board is 423 snapshots and 846 KB uncompressed by 09:00, growing all
        session, and every snapshot repeats the same cell/colour keys. The
        trader saw "Loading the Watchlist history..." and empty panels on the
        desktop while that downloaded and parsed - over the Cloudflare tunnel
        on a phone it is far worse. The payload is ~10x compressible because
        it is so repetitive, which makes this the cheapest possible fix.

        Compression is skipped for small bodies and whenever the client did
        not offer gzip, so nothing else on this worker changes behaviour.
        """
        body = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        encoding = None
        if len(body) >= self.GZIP_MIN_BYTES and "gzip" in (
            self.headers.get("Accept-Encoding") or ""
        ).lower():
            try:
                # Level 5: measured on this payload as ~95% of the size
                # reduction of level 9 for a fraction of the CPU, and this
                # runs on the box that also builds the boards.
                body = gzip.compress(body, compresslevel=5)
                encoding = "gzip"
            except Exception:
                encoding = None  # never fail a response over compression
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        if encoding:
            self.send_header("Content-Encoding", encoding)
            self.send_header("Vary", "Accept-Encoding")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        try:
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            # Leaving the scanner cancels its reads. The departed client
            # cannot receive a second error reply on this same socket.
            self.close_connection = True

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        query = parse_qs(parsed.query)
        wanted = str(query.get("list", [""])[0]).strip() or None
        # ?dir=bear on any board route serves the BEAR side (spec 2026-09-24).
        direction = _direction(query)
        try:
            if path == "/api/momx-scanner":
                service.note_viewed(wanted)
                self._json(HTTPStatus.OK, service.snapshot(wanted, direction))
                return
            if path == "/api/momx-scanner/engine":
                # Settings "Restart scanner engine" (2026-12-07): when this engine started - owner only.
                if not viewer_is_admin(self.headers.get("X-AGX-User")):
                    self._json(HTTPStatus.FORBIDDEN, {"error": "admin only"})
                    return
                from momx import engine_restart
                self._json(HTTPStatus.OK, engine_restart.status())
                return
            if path == "/api/momx-scanner/chart-pattern":
                # Breakout / Breakdown pattern lines for a chart (any ticker, D/W/M).
                from momx import monthly_breakout
                self._json(HTTPStatus.OK, monthly_breakout.chart_patterns(query.get("symbol", [""])[0]))
                return
            if path == "/api/momx-scanner/ai-report":
                # The shadow AI model's nightly score (2026-10-17) - admin only.
                if not viewer_is_admin(self.headers.get("X-AGX-User")):
                    self._json(HTTPStatus.FORBIDDEN, {"error": "admin only"})
                    return
                from momx import ai_filter
                latest = ai_filter.report()
                latest["perDay"] = [{k: d.get(k) for k in ("day", "aucToDate", "bullToDate", "bearToDate")}
                                    for d in latest.get("perDay") or []]
                # AI score vs his REAL paper fills: every closed paper trade, split by
                # whether the shadow model scored it a pick (>= 0.50) or not.
                paper = {}
                try:
                    from momx import paper_mirror
                    for m in paper_mirror.current():
                        split = {"aiPick": [0, 0, 0.0], "notPick": [0, 0, 0.0], "unscored": [0, 0, 0.0]}
                        for h in m.history(60):
                            scores = ai_filter.scores_for(h["day"])
                            for r in h["rows"]:
                                if r.get("status") != "closed" or r.get("pl") is None:
                                    continue
                                p = scores.get(f"{r.get('side')}|{r.get('rule')}|{r.get('symbol')}|{r.get('at')}")
                                k = "unscored" if p is None else ("aiPick" if p >= 0.5 else "notPick")
                                split[k][0] += 1
                                split[k][1] += 1 if r["pl"] > 0 else 0
                                split[k][2] += float(r["pl"])
                        paper[m.account] = {k: {"trades": v[0], "wins": v[1], "pl": round(v[2], 2)}
                                            for k, v in split.items()}
                except Exception:  # noqa: BLE001 - the report must still answer
                    paper = {}
                self._json(HTTPStatus.OK, {"latest": latest, "history": ai_filter.history(), "paper": paper})
                return
            if path == "/api/momx-scanner/paper-learning":
                if not viewer_is_admin(self.headers.get("X-AGX-User")):
                    self._json(HTTPStatus.FORBIDDEN, {"error": "admin only"})
                    return
                from momx import paper_learning
                self._json(HTTPStatus.OK, paper_learning.status())
                return
            if path == "/api/momx-scanner/rule-lab":
                # Per-Setup-rule scorecard + AI chart-check tests (2026-11-05) - admin only.
                if not viewer_is_admin(self.headers.get("X-AGX-User")):
                    self._json(HTTPStatus.FORBIDDEN, {"error": "admin only"})
                    return
                from momx import rule_lab
                self._json(HTTPStatus.OK, rule_lab.status())
                return
            if path == "/api/momx-scanner/chain-history":
                # What the 30-day option chain history holds (2026-11-10) - admin only.
                if not viewer_is_admin(self.headers.get("X-AGX-User")):
                    self._json(HTTPStatus.FORBIDDEN, {"error": "admin only"})
                    return
                from momx import chain_history
                self._json(HTTPStatus.OK, chain_history.book().status())
                return
            if path == "/api/momx-scanner/ticker-trader":
                # Ticker trader (2026-11-13): simulated runs, no broker - admin only.
                if not viewer_can_trade(self.headers.get("X-AGX-User")):
                    self._json(HTTPStatus.FORBIDDEN, {"error": "admin only"})
                    return
                from momx import ticker_trader
                _tt = ticker_trader.current()
                if _tt is None:
                    self._json(HTTPStatus.SERVICE_UNAVAILABLE, {"error": "The Ticker trader is not running yet."})
                    return
                self._json(HTTPStatus.OK, _tt.snapshot())
                return
            if path == "/api/momx-scanner/ticker-trader/journal":
                # Ticker trader journal (2026-11-13): one run (?id=NVDA-CALL) or all (?id=all),
                # with his notes and today's cached AI review. Read-only; no AI call. Owner only.
                if not viewer_can_trade(self.headers.get("X-AGX-User")):
                    self._json(HTTPStatus.FORBIDDEN, {"error": "admin only"})
                    return
                from momx import ticker_trader
                _tt = ticker_trader.current()
                if _tt is None:
                    self._json(HTTPStatus.SERVICE_UNAVAILABLE, {"error": "The Ticker trader is not running yet."})
                    return
                try:
                    self._json(HTTPStatus.OK, _tt.journal(str(query.get("id", ["all"])[0])[:40]))
                except ticker_trader.TraderError as exc:
                    self._json(HTTPStatus(exc.status), {"ok": False, "error": exc.message})
                return
            if path == "/api/momx-scanner/ticker-trader/entry":
                # The chart Entry box (2026-12-01): the contract's live bid/ask/mid, the default
                # contracts, busy/window, and where the trade goes (Webull practice switch). Owner only.
                if not viewer_can_trade(self.headers.get("X-AGX-User")):
                    self._json(HTTPStatus.FORBIDDEN, {"error": "admin only"})
                    return
                from momx import ticker_trader, webull_paper
                _tt = ticker_trader.current()
                if _tt is None:
                    self._json(HTTPStatus.SERVICE_UNAVAILABLE, {"error": "The Ticker trader is not running yet."})
                    return
                try:
                    _en_ticker = ticker_trader.clean_ticker(query.get("ticker", [""])[0])
                    _en_side = ticker_trader.clean_side(query.get("side", ["CALL"])[0])
                    _en_contract = ticker_trader.clean_contract(query.get("contract", [""])[0], _en_ticker, _en_side)
                    _en_info = _tt.entry_info(_en_ticker, _en_side)
                except ticker_trader.TraderError as exc:
                    self._json(HTTPStatus(exc.status), {"ok": False, "error": exc.message})
                    return
                # The quote read is outside every lock, with the trader's short timeout; any failure = no quote.
                try:
                    _en_quote = ((_tt._quotes_fetch([_en_contract]) or {}).get("quotes") or {}).get(_en_contract)
                except Exception:  # noqa: BLE001 - the box still opens; he types the price
                    _en_quote = None
                _en_quote = _en_quote if isinstance(_en_quote, dict) else {}
                _en_bid, _en_ask = ticker_trader._pos(_en_quote.get("bid")), ticker_trader._pos(_en_quote.get("ask"))
                _en_mid = round((_en_bid + _en_ask) / 2, 2) if _en_bid and _en_ask else None
                _wb = webull_paper.current()
                try:
                    _wb_mode = _wb.mode() if _wb is not None else None
                except Exception:  # noqa: BLE001
                    _wb_mode = None
                self._json(HTTPStatus.OK, {
                    "ok": True, "bid": _en_bid, "ask": _en_ask, "mid": _en_mid,
                    "quoteAt": ticker_trader._num(_en_quote.get("quoteAt")),
                    "live": bool(_en_mid) and ticker_trader.fresh(_en_quote, _tt._clock()),
                    "defaultQty": _tt.default_qty(_en_mid) if _en_mid else None,
                    "busy": _en_info["busy"], "busyText": _en_info["busyText"], "pending": _en_info.get("pending"),
                    # 2026-12-07 every Entry is its own order: what already runs on this ticker and side (one line
                    # each in the box), and independent = this worker adds a new order next to them (an older worker
                    # replaces a waiting one, so the box blocks a second order until the next PC restart)
                    "entries": _en_info.get("entries") or [], "independent": bool(_en_info.get("independent")),
                    "windowOpen": _en_info["windowOpen"],
                    # 2026-12-07: this worker sells at a dragged target (the chart's Entry box says so, or that the
                    # next PC restart is needed while an older worker still runs)
                    "targetSell": True,
                    "account": _en_info["account"], "mode": _wb_mode, "destination": _webull_destination(_wb_mode)})
                return
            if path == "/api/momx-scanner/ticker-trader/webull":
                # The Bot page's Webull practice cards and this app's Webull trades (2026-12-01), each next
                # to the Ticker trader's own numbers. Reads nothing from Webull here. Owner only.
                if not viewer_can_trade(self.headers.get("X-AGX-User")):
                    self._json(HTTPStatus.FORBIDDEN, {"error": "admin only"})
                    return
                from momx import ticker_trader, webull_paper
                _wb = webull_paper.current()
                if _wb is None:
                    self._json(HTTPStatus.SERVICE_UNAVAILABLE, {"error": WEBULL_NOT_RUNNING})
                    return
                _tt = ticker_trader.current()
                _wb_sims = _webull_sims(_tt.snapshot()["runs"]) if _tt is not None else {}
                _wb_view = _wb.view(_wb_sims)
                if isinstance(_wb_view.get("journalReview"), dict):
                    # Only the owner can ask for the AI read (it spends the owner's AI share); others see no button.
                    _wb_owner = viewer_is_owner(self.headers.get("X-AGX-User"))
                    _wb_view["journalReview"]["canAsk"] = _wb_owner
                    if not _wb_owner:
                        _wb_view["journalReview"]["review"] = None
                self._json(HTTPStatus.OK, _wb_view)
                return
            if path == "/api/momx-scanner/bot-accounts":
                # Bot accounts (2026-11-26): each account's run, money, open trades and journal.
                # Read-only, saved files only - admin only.
                if not viewer_is_admin(self.headers.get("X-AGX-User")):
                    self._json(HTTPStatus.FORBIDDEN, {"error": "admin only"})
                    return
                from momx import bot_accounts
                _ba = bot_accounts.current()
                if _ba is None:
                    self._json(HTTPStatus.SERVICE_UNAVAILABLE, {"ok": False, "error": "The Bot accounts are not running yet."})
                    return
                self._json(HTTPStatus.OK, _ba.snapshot())
                return
            if path == "/api/momx-scanner/trade-check":
                # Size & check (2026-11-30): his limits, today's closed P&L from the saved Schwab fills,
                # earnings, IV rank, market day and today's plans. Saved files only - admin only.
                if not viewer_is_admin(self.headers.get("X-AGX-User")):
                    self._json(HTTPStatus.FORBIDDEN, {"error": "admin only"})
                    return
                from momx import trade_check
                try:
                    self._json(HTTPStatus.OK, trade_check.build(query.get("symbol", [""])[0]))
                except trade_check.CheckError as exc:
                    self._json(HTTPStatus(exc.status), {"ok": False, "error": exc.message})
                return
            if path == "/api/momx-scanner/paper-mirror":
                # Alpaca PAPER fills of the Jev BOT trades (2026-10-16) - admin only.
                if not viewer_is_admin(self.headers.get("X-AGX-User")):
                    self._json(HTTPStatus.FORBIDDEN, {"error": "admin only"})
                    return
                from momx import paper_mirror
                try:
                    mirror_days = int(str(query.get("days", ["0"])[0]))
                except ValueError:
                    mirror_days = 0
                out = []
                for m in paper_mirror.current():
                    doc = m.status()
                    if mirror_days > 0:
                        doc["history"] = m.history(mirror_days)
                    out.append(doc)
                self._json(HTTPStatus.OK, {"mirrors": out})
                return
            if path == "/api/momx-scanner/bot":
                # The virtual BOT page (Ganesh 2026-09-28) - ADMIN ONLY, refused
                # here on the server so a user never receives the trades.
                if not viewer_is_admin(self.headers.get("X-AGX-User")):
                    self._json(HTTPStatus.FORBIDDEN, {"error": "admin only"})
                    return
                from momx import option_track, trade_news
                try:
                    days = int(str(query.get("days", ["5"])[0]))
                except ValueError:
                    days = 5
                # newsJev per trade (2026-10-07): Jev's read of the ticker's news
                # at entry, for the Bot page's "News trade" book.
                self._json(HTTPStatus.OK, {
                    "bull": option_track.history(service.grade_dir(), days),
                    "bear": option_track.history(service.grade_dir("bear"), days),
                    "keepDays": option_track.KEEP_DAYS,
                })
                return
            if path == "/api/momx-scanner/lists":
                self._json(HTTPStatus.OK, service.lists())
                return
            if path == "/api/momx-scanner/data-source":
                # The toolbar "TOS" checkbox (2026-09-30): "tos" | "alpaca".
                self._json(HTTPStatus.OK, {"source": feed.get_data_source()})
                return
            if path == "/api/momx-scanner/live-rvol":
                # The forming bar's RVOL rescored from the Schwab stream every
                # few seconds (momx/live_rvol.py, 2026-11-03): the board itself
                # is ~2.5 min old by the time a Watchlist build lands.
                symbols = str(query.get("symbols", [""])[0]).split(",")
                self._json(HTTPStatus.OK, live_rvol.compute(symbols))
                return
            if path == "/api/momx-scanner/option-spreads":
                # The board's Spread column (momx/option_spread.py, 2026-11-03):
                # option bid/ask width class per ticker, measured from the
                # chains api_server already saved - no broker call here.
                from momx import option_spread
                raw = str(query.get("symbols", [""])[0])
                symbols = [s for s in raw.split(",") if s.strip()] or None
                self._json(HTTPStatus.OK, option_spread.book().snapshot(symbols))
                return
            if path == "/api/momx-scanner/live-seeds":
                # The LIVE ⚡ seeds (momx/live_bolt.py) for api_server's
                # per-second layer. Loopback consumer only.
                self._json(HTTPStatus.OK, {"list": wanted, "seeds": service.live_seeds(wanted)})
                return
            if path == "/api/momx-scanner/tos-debug":
                # Read-only TOS budget/store state (2026-10-01); ?symbols=A,B
                # narrows the per-symbol ages.
                raw = (parse_qs(urlparse(self.path).query).get("symbols") or [""])[0]
                symbols = [s for s in raw.split(",") if s.strip()] or None
                self._json(HTTPStatus.OK, feed.tos_debug(symbols))
                return
            if path == "/api/momx-scanner/status":
                self._json(HTTPStatus.OK, service.status())
                return
            if path == "/api/momx-scanner/daybars":
                # The ticker card's "today 4:00-20:00 ET" chart (momx/daybars.py).
                from momx.daybars import day_bars
                self._json(HTTPStatus.OK, day_bars(str(query.get("symbol", [""])[0]),
                                                   str(query.get("day", [""])[0]) or None))
                return
            if path == "/api/momx-scanner/momentum":
                self._json(HTTPStatus.OK, _momentum(wanted, direction))
                return
            if path == "/api/momx-scanner/momo-alerts":
                self._json(HTTPStatus.OK, _momo_alerts(self._momo_user()))
                return
            if path == "/api/momx-scanner/momo-config":
                self._json(
                    HTTPStatus.OK, momo_alert.load_user_config(self._momo_user())
                )
                return
            if path == "/api/momx-scanner/history":
                # 30-day scan-match archive. Absent day / unknown symbol /
                # empty archive all answer with an EMPTY payload, never an
                # error -- a quiet day is a fact worth seeing. api_server
                # already proxies every /api/momx-scanner* path here, so no
                # api_server change exists for this route.
                # NOT `query` - that name is the momx.query MODULE, imported
                # at the top of this file. Python makes a name assigned
                # anywhere in a function local to the WHOLE function, so this
                # one line turned every `query.query(...)` in the
                # history-query branch below into an unbound local and every
                # search into a 500. The restart script then reported "still
                # answers 404", which was a wrong diagnosis on top of a real
                # bug. Found by an audit, confirmed by symtable and by
                # execution against the real archive.
                history_args = parse_qs(parsed.query)
                self._json(
                    HTTPStatus.OK,
                    history.history_response(
                        wanted or board.DEFAULT_LIST_NAME,
                        date=str(history_args.get("date", [""])[0]).strip() or None,
                        symbol=str(history_args.get("symbol", [""])[0]).strip() or None,
                        directory=service.history_dir(direction),
                        # Rows back from the newest. Junk becomes 0 rather than
                        # an error: a bad offset should show page one, not a
                        # 500 on a tab he only opened to look at history.
                        offset=_int_or_zero(history_args.get("offset", ["0"])[0]),
                    ),
                )
                return
            if path == "/api/momx-scanner/history-query":
                # "Which tickers ever matched this condition" over the 30-day
                # archive. The BROWSER sends the resolved condition - the
                # timeframe, the threshold, the exact colours that count -
                # derived from the same momxFilters.js that paints the live
                # board, so this side never learns what "cyan" means and the
                # two cannot drift apart. See momx/query.py.
                #
                # It cannot be done in the browser: a day file is 8.8-25.5 MB
                # and /history only ever ships the newest 400 of ~11,770
                # snapshots, so a client-side filter would search 3% of the day
                # and present the answer as if it covered all of it.
                query_args = parse_qs(parsed.query)

                def _one(name: str) -> str:
                    return str(query_args.get(name, [""])[0]).strip()

                date = _one("date")
                # The function-level `query` is the parsed query string, which
                # hides the momx.query module here; import it under its own name.
                from momx import query as query_module
                try:
                    self._json(
                        HTTPStatus.OK,
                        query_module.query(
                            wanted or board.DEFAULT_LIST_NAME,
                            {
                                "section": _one("section"),
                                "timeframe": _one("timeframe"),
                                "min": _one("min") or None,
                                "bg": _one("bg"),
                                "fg": _one("fg"),
                            },
                            directory=service.history_dir(direction),
                            # No date = every day this board has. One date pins
                            # it, which is what the "this day" scope sends.
                            dates=[date] if date else None,
                            limit=_int_or_zero(query_args.get("limit", ["0"])[0])
                            or query_module.MAX_RESULTS,
                        ),
                    )
                except query_module.ConditionError as exc:
                    # 400, not an empty result: "nothing matched" and "I could
                    # not understand you" must never look alike in a search.
                    self._json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                return
            if path == "/api/momx-scanner/grade-tape":
                # One symbol's 5-minute grade samples for the chart's circles.
                # NOT `query` as the local name - see the /history note above.
                tape_args = parse_qs(parsed.query)
                symbol = str(tape_args.get("symbol", [""])[0]).strip().upper()
                if not symbol:
                    self._json(HTTPStatus.BAD_REQUEST, {"error": "symbol is required"})
                    return
                days = _int_or_zero(tape_args.get("days", ["5"])[0]) or 5
                self._json(
                    HTTPStatus.OK,
                    grade_log.tape_response(
                        service.grade_dir(direction), symbol, days=max(1, min(10, days))
                    ),
                )
                return
            if path == "/api/momx-scanner/grade-record":
                # Track record beside the letter: recorded, else the back-test,
                # else {"source": None} ("track record unavailable").
                self._json(HTTPStatus.OK, grade_log.record_response(service.grade_dir(direction), direction))
                return
            if path == "/healthz":
                self._json(HTTPStatus.OK, {"ok": True})
                return
        except board.UnknownListError as exc:
            self._json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return
        except Exception as exc:  # noqa: BLE001
            self._json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})
            return
        self._json(HTTPStatus.NOT_FOUND, {"error": f"no route {path}"})

    def do_POST(self) -> None:
        path = urlparse(self.path).path
        try:
            length = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(length) or b"{}") if length else {}
            if path == "/api/momx-scanner/momo-config":
                self._json(
                    HTTPStatus.OK,
                    momo_alert.save_user_config(self._momo_user(), body),
                )
                return
            if path == "/api/momx-scanner/universe":
                self._json(
                    HTTPStatus.OK,
                    service.set_universe(body.get("text"), body.get("list")),
                )
                return
            if path == "/api/momx-scanner/universe/add":
                # APPEND, not replace. The one the trader reaches for daily.
                self._json(
                    HTTPStatus.OK,
                    service.add_universe(body.get("text"), body.get("list")),
                )
                return
            if path == "/api/momx-scanner/universe/remove":
                self._json(
                    HTTPStatus.OK,
                    service.remove_universe(body.get("text"), body.get("list")),
                )
                return
            if path == "/api/momx-scanner/lists/create":
                self._json(
                    HTTPStatus.OK,
                    service.create_list(body.get("name"), body.get("text")),
                )
                return
            if path == "/api/momx-scanner/lists/rename":
                self._json(
                    HTTPStatus.OK,
                    service.rename_list(body.get("list"), body.get("name")),
                )
                return
            if path == "/api/momx-scanner/lists/delete":
                self._json(HTTPStatus.OK, service.delete_list(body.get("list")))
                return
            if path == "/api/momx-scanner/ema-timeframe":
                # Monthly / Weekly / Daily on the 21 / 50 EMA touch lists, and
                # on the Breakout / Breakdown lists ({"breakout": "up"|"down"}).
                if body.get("vcp") is not None:
                    # Daily / Weekly on the VCP list (momx/vcp.py).
                    result = service.set_vcp_timeframe(body.get("timeframe"))
                elif body.get("breakout") is not None:
                    result = service.set_breakout_timeframe(body.get("breakout"), body.get("timeframe"))
                else:
                    result = service.set_ema_timeframe(body.get("length"), body.get("timeframe"))
                self._json(HTTPStatus.OK, result)
                return
            if path == "/api/momx-scanner/lists/active":
                self._json(HTTPStatus.OK, service.set_active(body.get("list")))
                return
            if path == "/api/momx-scanner/universe/reset":
                # The undo for the Tickers box. Restores ONE list to its
                # default ticker set; api_server proxies it by path prefix,
                # so no route is needed there.
                self._json(
                    HTTPStatus.OK,
                    service.reset_universe(body.get("list")),
                )
                return
            if path == "/api/momx-scanner/momentum/clear":
                self._json(HTTPStatus.OK, _clear_momentum(body.get("list")))
                return
            if path == "/api/momx-scanner/movers/refresh":
                self._json(HTTPStatus.OK, _movers_refresh())
                return
            if path == "/api/momx-scanner/engine/restart":
                # Settings "Restart scanner engine" (2026-12-07, his "Don't restart the pc required restart the
                # app"): answer, wait for any Ticker trader / Webull practice save, then end; the PC watchdog
                # starts the new engine within about 15 s. Owner only, re-checked here. No order is touched.
                who = self.headers.get("X-AGX-User")
                if not viewer_is_admin(who):
                    self._json(HTTPStatus.FORBIDDEN, {"error": "admin only"})
                    return
                from momx import engine_restart
                self._json(HTTPStatus.OK, engine_restart.ask(who))
                return
            if path.startswith("/api/momx-scanner/ticker-trader/"):
                # Ticker trader buttons (2026-11-13): Trade, Stop, Reset, Trade again.
                # Simulated inside the app: no order goes to any broker. 2026-12-02: the owner, and accounts he
                # switches on in Settings (feature_access.py).
                if not viewer_can_trade(self.headers.get("X-AGX-User")):
                    self._json(HTTPStatus.FORBIDDEN, {"error": "admin only"})
                    return
                from momx import ticker_trader
                _tt, _tt_action = ticker_trader.current(), path.rsplit("/", 1)[-1]
                if not isinstance(body, dict):
                    body = {}
                if _tt_action not in ("start", "stop", "reset", "again", "note", "review", "entry", "webull-mode",
                                      "webull-stop", "webull-journal-review", "move-stop", "move-target"):
                    self._json(HTTPStatus.NOT_FOUND, {"error": "unknown Ticker trader action"})
                    return
                from momx import webull_paper
                _wb = webull_paper.current()
                if _tt_action == "webull-mode":
                    # The Bot page switch (2026-12-01): Off / Cash / Margin / Both, for new chart trades only.
                    if _wb is None:
                        self._json(HTTPStatus.SERVICE_UNAVAILABLE, {"ok": False, "error": WEBULL_NOT_RUNNING})
                        return
                    try:
                        self._json(HTTPStatus.OK, {"ok": True, "mode": _wb.set_mode(body.get("mode"))})
                    except ValueError as exc:
                        self._json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": str(exc)})
                    return
                if _tt_action == "webull-stop":
                    # Stop on one Webull practice trade (Bot page, 2026-12-02): only flags it; the engine's next
                    # pass cancels the open buy and sells what Webull holds. Never talks to Webull here.
                    if _wb is None:
                        self._json(HTTPStatus.SERVICE_UNAVAILABLE, {"ok": False, "error": WEBULL_NOT_RUNNING})
                        return
                    _wb_entry = str(body.get("entryId") or "").strip()
                    if not _wb_entry:
                        self._json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Which Webull trade? The entry is missing."})
                        return
                    if not _wb.has_entry(_wb_entry):
                        self._json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "No Webull practice trade with that entry."})
                        return
                    _wb.stop_entry(_wb_entry)
                    self._json(HTTPStatus.OK, {"ok": True})
                    return
                if _tt_action == "webull-journal-review":
                    # Today's AI read of the Webull Journal (2026-12-03, "Use AI summaries in smart way"): at most
                    # one AI call per ET day, on the owner's share; the numbers are worked out by the engine.
                    if not viewer_is_owner(self.headers.get("X-AGX-User")):
                        self._json(HTTPStatus.FORBIDDEN, {"ok": False, "error": "The AI read is for the owner's account only."})
                        return
                    if _wb is None:
                        self._json(HTTPStatus.SERVICE_UNAVAILABLE, {"ok": False, "error": WEBULL_NOT_RUNNING})
                        return
                    try:
                        from pathlib import Path as _WbPath
                        from config import ARTIFACTS_DIR as _wb_artifacts
                        from momx import chat_tools
                        _wb_known = chat_tools.market_tickers(_WbPath(_wb_artifacts))
                    except Exception:  # noqa: BLE001 - the capitals and $word checks still run
                        _wb_known = frozenset()
                    try:
                        self._json(HTTPStatus.OK, {"ok": True, **_wb.journal_review(body.get("account"), body.get("range"),
                                                                                     known=_wb_known)})
                    except ValueError as exc:
                        self._json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": str(exc)})
                    return
                if _tt is None:
                    self._json(HTTPStatus.SERVICE_UNAVAILABLE, {"error": "The Ticker trader is not running yet."})
                    return
                if _tt_action == "move-stop":
                    # He dragged the chart's Stop line (2026-12-06): a running chart Entry takes the new stock stop,
                    # and so do its Webull practice legs (their stop lives in the app: nothing goes to Webull). The
                    # stock price it is checked against is read fresh here, outside every lock (as GET /entry does).
                    # A move never sells: a stop the stock is already through is refused.
                    _ms_id = str(body.get("id") or "")[:40]
                    # 2026-12-07: the run's own ticker, never its id ("NVDA-CALL-2".rpartition gives NVDA-CALL)
                    _ms_ticker = (_tt.run_of(_ms_id) or {}).get("ticker")
                    _ms_stock = _tt.stock_now(_ms_ticker) if _ms_ticker else None
                    try:
                        _tt_run = _tt.move_stop(_ms_id, body.get("entryId"), body.get("stopStock"),
                                                body.get("stopValue"), _ms_stock)
                    except ticker_trader.TraderError as exc:
                        self._json(HTTPStatus(exc.status), {"ok": False, "error": exc.message})
                        return
                    _ms_chart = _tt_run.get("chart") or {}
                    _ms_open = _tt_run.get("open") or {}
                    _ms_followed = bool(_ms_open.get("follow") or _ms_chart.get("follow"))
                    _ms_entry = _ms_open.get("entryId") or _ms_chart.get("entryId")
                    _ms_out = {"moved": 0, "error": WEBULL_NOT_RUNNING if _ms_followed else None}
                    if _wb is not None:
                        try:
                            _ms_out = {"moved": int(_wb.move_stop(_ms_entry, body.get("stopStock"),
                                                                  body.get("stopValue"))), "error": None}
                        except Exception as exc:  # noqa: BLE001 - the Ticker trader's move stands regardless
                            print(f"[webull-paper] stop move not passed on: {type(exc).__name__}: {exc}", flush=True)
                            _ms_out = {"moved": 0, "error": "Webull practice could not move the stop."}
                    self._json(HTTPStatus.OK, {"ok": True, "run": _tt_run, "account": _tt.account(), "webull": _ms_out})
                    return
                if _tt_action == "move-target":
                    # He dragged a chart target line (2026-12-07, "Also sell at my target"): a running chart Entry
                    # sells all it holds once the stock reaches it, and so do its Webull practice legs (their target
                    # lives in the app: nothing goes to Webull). targetStock null takes it away. Like move-stop, the
                    # stock price is read fresh here, outside every lock, and a move never sells: a target the stock
                    # is already past is refused.
                    _mt_id = str(body.get("id") or "")[:40]
                    _mt_ticker = (_tt.run_of(_mt_id) or {}).get("ticker")      # 2026-12-07: the run's own ticker
                    _mt_target = body.get("targetStock")
                    _mt_stock = _tt.stock_now(_mt_ticker) if _mt_ticker and _mt_target is not None else None
                    try:
                        _tt_run = _tt.move_target(_mt_id, body.get("entryId"), _mt_target, _mt_stock)
                    except ticker_trader.TraderError as exc:
                        self._json(HTTPStatus(exc.status), {"ok": False, "error": exc.message})
                        return
                    _mt_chart = _tt_run.get("chart") or {}
                    _mt_open = _tt_run.get("open") or {}
                    _mt_followed = bool(_mt_open.get("follow") or _mt_chart.get("follow"))
                    _mt_entry = _mt_open.get("entryId") or _mt_chart.get("entryId")
                    _mt_out = {"moved": 0, "error": WEBULL_NOT_RUNNING if _mt_followed else None}
                    if _wb is not None:
                        try:
                            _mt_out = {"moved": int(_wb.move_target(_mt_entry, _mt_target)), "error": None}
                        except Exception as exc:  # noqa: BLE001 - the Ticker trader's move stands regardless
                            print(f"[webull-paper] target move not passed on: {type(exc).__name__}: {exc}", flush=True)
                            _mt_out = {"moved": 0, "error": "Webull practice could not move the target."}
                    self._json(HTTPStatus.OK, {"ok": True, "run": _tt_run, "account": _tt.account(), "webull": _mt_out})
                    return
                try:
                    if _tt_action == "note":
                        # His note on one journal trade: plain text, size-limited, kept on the server.
                        self._json(HTTPStatus.OK, {"ok": True, "note": _tt.save_note(body.get("id"), body.get("text"))})
                        return
                    if _tt_action == "review":
                        # Today's AI review of one run (or all): at most one AI call per run per ET day,
                        # under the owner's share of the AI allowance; quietly none when the AI is down.
                        try:
                            from pathlib import Path as _TtPath
                            from config import ARTIFACTS_DIR as _tt_artifacts
                            from momx import chat_tools
                            _tt_known = chat_tools.market_tickers(_TtPath(_tt_artifacts))
                        except Exception:  # noqa: BLE001 - the capitals and $word checks still run
                            _tt_known = frozenset()
                        self._json(HTTPStatus.OK, {"ok": True, **_tt.review(body.get("id") or "all", known=_tt_known)})
                        return
                    if _tt_action == "entry":
                        # The chart Entry tap (2026-12-01): the Ticker trader checks it first (busy, window,
                        # bad input refuse here and nothing goes to Webull); only then is the same trade
                        # saved for Webull practice. The engine's loop sends it; this route never waits on Webull.
                        # 2026-12-03 ("If Webull didn't sell off don't do anything. Sync up with Webull"): when
                        # Webull practice is on, the simulated run follows Webull's own fills and sales.
                        try:
                            _wb_on = _wb is not None and _wb.mode() != "off"
                        except Exception:  # noqa: BLE001 - no mode read: the simulated trade runs alone
                            _wb_on = False
                        # Review 2026-12-07: one Entry at a time, from start_chart to the Webull legs and set_follow.
                        # 2026-12-07 every Entry is its own order: nothing is replaced any more; the lock serializes
                        # Entries so each one's cash check sees the one before it.
                        # Review 2026-12-07: a target rides this Entry, so a fresh stock price is read first, outside
                        # every lock (as move-target does): a target the stock is already past is refused.
                        _en_target_now = (_tt.stock_now(body.get("ticker"))
                                          if body.get("targetStock") is not None else None)
                        with _ENTRY_LOCK:
                            _tt_run = _tt.start_chart(
                                body.get("ticker"), body.get("side"), contract=body.get("contract"),
                                strike=body.get("strike"), expiry=body.get("expiry"), price=body.get("price"),
                                qty=body.get("qty"), stop_stock=body.get("stopStock"), follow=_wb_on,
                                stop_loss_pct=body.get("stopLossPct"),
                                # 2026-12-07 drag a target: his dragged target rides the Entry (absent = +100% only)
                                target_stock=body.get("targetStock"), stock_now=_en_target_now,
                                # 2026-12-07 every Entry is its own order (no replace=): a repeat of the same tap
                                # (clientKey) answers the order it already made and sends nothing again
                                client_key=body.get("clientKey"))
                            _tt_chart = _tt_run.get("chart") or {}
                            if _tt_run.get("repeat"):
                                try:
                                    _wb_state = _wb.entry_state(_tt_chart.get("entryId")) if _wb is not None else None
                                    _wb_out = {"mode": _wb.mode() if _wb is not None else None,
                                               "accounts": ([_wb_state.get("name") or _wb_state.get("account")]
                                                            if _wb_state else []),
                                               "error": None if _wb is not None else WEBULL_NOT_RUNNING}
                                except Exception:  # noqa: BLE001 - a repeat sends nothing either way
                                    _wb_out = {"mode": None, "accounts": [], "error": None}
                                self._json(HTTPStatus.OK, {"ok": True, "run": _tt_run, "account": _tt.account(),
                                                           "webull": _wb_out, "repeat": True})
                                return
                            if _wb is None:
                                _wb_out = {"mode": None, "accounts": [], "error": WEBULL_NOT_RUNNING}
                            else:
                                try:
                                    _wb_out = _wb.open_trade({
                                        "entryId": _tt_chart.get("entryId"), "ticker": _tt_run.get("ticker"),
                                        "side": _tt_run.get("side"), "contract": _tt_chart.get("contract"),
                                        "strike": _tt_chart.get("strike"), "expiry": _tt_chart.get("expiry"),
                                        "price": _tt_chart.get("limit"), "qty": _tt_chart.get("qty"),
                                        "stopStock": _tt_chart.get("stopStock"),
                                        "stopLossPct": _tt_chart.get("stopLossPct"),
                                        "targetStock": _tt_chart.get("targetStock")})
                                except Exception as exc:  # noqa: BLE001 - the simulated trade stands regardless
                                    print(f"[webull-paper] open_trade failed: {type(exc).__name__}: {exc}", flush=True)
                                    _wb_out = {"mode": None, "accounts": [],
                                               "error": "Webull practice could not take this trade."}
                                    try:
                                        # Review 2026-12-03: the legs can be live even though saving them failed; the
                                        # Simulation then follows them instead of saying nothing was bought.
                                        _wb_state = _wb.entry_state(_tt_chart.get("entryId"))
                                    except Exception:  # noqa: BLE001
                                        _wb_state = None
                                    if _wb_state:
                                        _wb_out = {"mode": _wb.mode(), "accounts": [_wb_state.get("account")], "error": None}
                            if _wb_on:
                                _tt_took = _wb_out.get("accounts") if not _wb_out.get("error") else None
                                _tt_now = _tt.set_follow(_tt_run.get("id"), _tt_chart.get("entryId"), _tt_took,
                                                         _wb_out.get("error"))
                                if _tt_now is not None:
                                    _tt_run = _tt_now
                        self._json(HTTPStatus.OK, {"ok": True, "run": _tt_run, "account": _tt.account(),
                                                   "webull": _wb_out})
                        return
                    if _tt_action == "start":
                        _tt_run = _tt.start(body.get("ticker"), body.get("side"), body.get("size"))
                    elif _tt_action == "reset":
                        _tt_run = _tt.reset(body.get("id"), body.get("size"))
                    else:
                        _tt_run = getattr(_tt, _tt_action)(body.get("id"))
                    if _tt_action == "stop" and _wb is not None:
                        # Stop on a Ticker trader run also stops EVERY Webull practice leg of that run (an older
                        # chart Entry the run no longer points at included): the engine's next pass cancels
                        # the open buys and sells what Webull holds.
                        try:
                            _wb.stop_run(_tt_run.get("id") if isinstance(_tt_run, dict) else body.get("id"))
                        except Exception as exc:  # noqa: BLE001 - the simulated Stop stands regardless
                            print(f"[webull-paper] stop not passed on: {type(exc).__name__}: {exc}", flush=True)
                except ticker_trader.TraderError as exc:
                    self._json(HTTPStatus(exc.status), {"ok": False, "error": exc.message})
                    return
                self._json(HTTPStatus.OK, {"ok": True, "run": _tt_run, "account": _tt.account()})
                return
            if path in ("/api/momx-scanner/bot-accounts/reset", "/api/momx-scanner/bot-accounts/money"):
                # Bot accounts buttons (2026-11-26): Reset (new starting money, the run so far is
                # kept as a past run) and the money per trade. Bookkeeping only: no order is sent,
                # changed or cancelled. Admin only, re-checked here.
                who = self.headers.get("X-AGX-User")
                if not viewer_is_admin(who):
                    self._json(HTTPStatus.FORBIDDEN, {"error": "admin only"})
                    return
                from momx import bot_accounts
                _ba = bot_accounts.current()
                if _ba is None:
                    self._json(HTTPStatus.SERVICE_UNAVAILABLE, {"ok": False, "error": "The Bot accounts are not running yet."})
                    return
                if not isinstance(body, dict):
                    body = {}                     # a list or a bare string: the 400 below explains
                try:
                    if path.endswith("/reset"):
                        _ba_account = _ba.reset(body.get("account"), body.get("money"), body.get("perTrade"), str(who or ""))
                    else:
                        _ba_account = _ba.set_per_trade(body.get("account"), body.get("perTrade"), str(who or ""))
                except bot_accounts.AccountsError as exc:
                    self._json(HTTPStatus(exc.status), {"ok": False, "error": exc.message})
                    return
                self._json(HTTPStatus.OK, {"ok": True, "account": _ba_account})
                return
            if path in ("/api/momx-scanner/trade-check/limits", "/api/momx-scanner/trade-check/limits/reset",
                        "/api/momx-scanner/trade-check/plan"):
                # Size & check (2026-11-30): save his limits, reset them, or save a plan. Bookkeeping
                # only: no order is placed, changed or cancelled. Admin only, re-checked here.
                if not viewer_is_admin(self.headers.get("X-AGX-User")):
                    self._json(HTTPStatus.FORBIDDEN, {"error": "admin only"})
                    return
                from momx import trade_check
                if not isinstance(body, dict):
                    body = {}                     # a list or a bare string: the 400 below explains
                try:
                    if path.endswith("/reset"):
                        self._json(HTTPStatus.OK, {"ok": True, "limits": trade_check.reset_limits()})
                    elif path.endswith("/limits"):
                        self._json(HTTPStatus.OK, {"ok": True, "limits": trade_check.save_limits(body.get("limits"))})
                    else:
                        self._json(HTTPStatus.OK, {"ok": True, "plan": trade_check.save_plan(body)})
                except trade_check.CheckError as exc:
                    self._json(HTTPStatus(exc.status), {"ok": False, "error": exc.message})
                return
            if path == "/api/momx-scanner/paper-control":
                # Scorecard buttons (2026-11-09, his "Yes" + "stuck orders give
                # me button to remove"): pause / resume one paper account's NEW
                # buys, or remove a stuck buy. Admin only, re-checked here.
                who = self.headers.get("X-AGX-User")
                if not viewer_is_admin(who):
                    self._json(HTTPStatus.FORBIDDEN, {"error": "admin only"})
                    return
                if not isinstance(body, dict):
                    body = {}                     # a list or a bare string: the 400 below explains
                action, account = body.get("action"), body.get("account")
                if (action not in ("pause", "resume", "remove") or not isinstance(account, str)
                        or (action == "remove" and not isinstance(body.get("key"), str))):
                    self._json(HTTPStatus.BAD_REQUEST,
                               {"error": "Send account and action: pause, resume or remove (with the order key)"})
                    return
                from datetime import datetime as _pc_datetime
                from momx import paper_control, paper_mirror
                mirror = next((m for m in paper_mirror.current() if m.account == account), None)
                if mirror is None:
                    self._json(HTTPStatus.CONFLICT,
                               {"ok": False, "error": "That paper account is not running on the scanner worker."})
                    return
                if action == "remove":
                    result = mirror.remove_stuck(body["key"], str(who or ""))
                else:
                    stamp = _pc_datetime.now(paper_mirror.ET).replace(microsecond=0).isoformat()
                    try:
                        paper_control.set_paused(mirror.directory.parent, account, action == "pause", str(who or ""), stamp)
                        result = {"ok": True, "account": account, "paused": action == "pause", "at": stamp}
                    except OSError as exc:
                        # Never report a pause that was not saved.
                        result = {"ok": False, "error": f"Could not save the change: {exc}"}
                self._json(HTTPStatus.OK if result.get("ok") else HTTPStatus.CONFLICT, result)
                return
            if path == "/api/momx-scanner/paper-experiment-decision":
                # His Approve / Reject for a Paper 5 rule that passed the
                # forward test and the statistics check (2026-11-05). Used only
                # in sign-off mode (paper_experiments.APPROVAL_REQUIRED); by his
                # choice rules switch on automatically. Admin only, re-checked here.
                who = self.headers.get("X-AGX-User")
                if not viewer_is_admin(who):
                    self._json(HTTPStatus.FORBIDDEN, {"error": "admin only"})
                    return
                decision = body.get("decision")
                if decision not in ("approve", "reject") or not isinstance(body.get("id"), str):
                    self._json(HTTPStatus.BAD_REQUEST, {"error": "Send id and decision: approve or reject"})
                    return
                from momx import paper_experiments
                result = paper_experiments.decide(body["id"], decision == "approve", str(who or ""))
                self._json(HTTPStatus.OK if result.get("ok") else HTTPStatus.CONFLICT, result)
                return
            if path == "/api/momx-scanner/rebuild":
                # Queues the build on the warmer thread and returns at once;
                # the current generatedAt lets the client detect the new one.
                self._json(HTTPStatus.OK, service.request_rebuild(body.get("list")))
                return
            if path == "/api/momx-scanner/data-source":
                # The toolbar "TOS" checkbox (2026-09-30). GLOBAL - every
                # viewer's board changes source - so ADMIN ONLY, refused here
                # as well as in api_server (same as /bot). The switch drops
                # the feed caches; the rebuild is queued, never run here.
                if not viewer_is_admin(self.headers.get("X-AGX-User")):
                    self._json(HTTPStatus.FORBIDDEN, {"error": "admin only"})
                    return
                try:
                    source = feed.set_data_source(body.get("source"))
                except ValueError as exc:
                    self._json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                    return
                self._json(HTTPStatus.OK, {
                    "source": source,
                    "rebuild": service.request_rebuild(body.get("list")),
                })
                return
        except board.UnknownListError as exc:
            self._json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return
        except Exception as exc:  # noqa: BLE001
            self._json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})
            return
        self._json(HTTPStatus.NOT_FOUND, {"error": f"no route {path}"})


def _deprioritise() -> None:
    """Scanner priority: NORMAL, level with api_server, power throttling off.

    2026-11-02: BELOW_NORMAL left the Watchlist at 3.5 min (he wants under
    1 min); IDLE before that starved it outright. The pool children set the
    same in their initializer. Measurements: momx/worker_priority.py.
    """
    try:
        from momx.worker_priority import set_current_process

        set_current_process()
        print("priority: NORMAL for serving and calculation children, power throttling off", flush=True)
    except Exception as exc:  # noqa: BLE001 - non-Windows or restricted
        print(f"priority: unchanged ({exc})", flush=True)


def _shutdown_pool_and_exit(signum=None, frame=None):
    """Take the process pool down with us.

    ProcessPoolExecutor children do NOT die when the parent is killed. Every
    restart of this worker on 2026-08-28 stranded 8 pool processes at NORMAL
    priority with no parent - they kept burning CPU and outranked both
    api_server and this worker (which are BelowNormal), and the trader reported
    the app was very slow at the open. Eight of them were found alive at 08:34.

    atexit covers a clean exit; SIGTERM/SIGINT cover the usual kills. A hard
    taskkill /F still cannot be caught, so the watchdog's port check remains
    the backstop - but the common cases are covered here.
    """
    try:
        board.shutdown_pool()
    except Exception:  # noqa: BLE001
        pass
    try:
        from momx import chart_signals
        chart_signals.shutdown_executor()       # the chart-arrow child too
    except Exception:  # noqa: BLE001
        pass
    if signum is not None:
        raise SystemExit(0)


def start_learning_background(books):
    """Research recovery must never delay binding the scanner API listener."""
    def run():
        try:
            from momx import paper_learning
            paper_learning.start(books)
        except Exception as exc:
            print(f"[paper-learning] not started: {type(exc).__name__}: {exc}", flush=True)
    worker = _threading.Thread(target=run, name="paper-learning-startup", daemon=True)
    worker.start()
    return worker


def main() -> int:
    _deprioritise()
    atexit.register(_shutdown_pool_and_exit)
    for _sig in (signal.SIGTERM, signal.SIGINT):
        try:
            signal.signal(_sig, _shutdown_pool_and_exit)
        except Exception:  # noqa: BLE001 - not all signals exist on Windows
            pass
    service.start_warmer()
    _threading.Thread(target=_momo_loop, name="momo-eval", daemon=True).start()
    _threading.Thread(target=_movers_loop, name="movers-refresh", daemon=True).start()
    # Alpaca PAPER orders for the Jev BOT trades (2026-10-16, his "B" -> "Go").
    # Paper accounts only; off with AGX_MOMX_PAPER_MIRROR=0 or artifacts/paper_mirror_off.
    try:
        from pathlib import Path
        from config import ARTIFACTS_DIR
        from momx import paper_mirror
        paper_mirror.start({"bull": service._OPTION_TRACK, "bear": service._BEAR_OPTION_TRACK},
                           Path(ARTIFACTS_DIR) / "momx_paper_mirror")
        # The AI bot (2026-11-10): an AI ranks the signals waiting for one of
        # Paper 5's slots. It only reorders; with no answer the rules order applies.
        from momx import paper_picker
        paper_picker.start(paper_mirror.current())
    except Exception as exc:  # noqa: BLE001 - the scanner must start regardless
        print(f"[paper-mirror] not started: {type(exc).__name__}: {exc}", flush=True)
    # Ticker trader (2026-11-13): simulated runs he starts by typing a ticker.
    # Reads quotes only; places no orders anywhere.
    try:
        from pathlib import Path
        from config import ARTIFACTS_DIR
        from momx import ticker_trader
        ticker_trader.start(Path(ARTIFACTS_DIR) / "momx_ticker_trader")
    except Exception as exc:  # noqa: BLE001 - the scanner must start regardless
        print(f"[ticker-trader] not started: {type(exc).__name__}: {exc}", flush=True)
    # Webull practice (2026-12-01): chart Entry trades also go to his Webull PRACTICE accounts
    # (sandbox host only). Its own loop talks to Webull; routes never wait on it.
    try:
        from pathlib import Path
        from config import ARTIFACTS_DIR
        from momx import ticker_trader, webull_paper
        webull_paper.start(Path(ARTIFACTS_DIR) / "momx_webull_paper", quotes_fetch=ticker_trader._default_quotes,
                           alert=_webull_alert)
        if ticker_trader.current() is not None:
            # A chart Entry sent to Webull follows Webull's fills (2026-12-03 "Sync up with Webull").
            ticker_trader.current().follow_with(
                lambda entry_id, account=None: (webull_paper.current().entry_state(entry_id, account=account)
                                                if webull_paper.current() else None))
    except Exception as exc:  # noqa: BLE001 - the scanner must start regardless
        print(f"[webull-paper] not started: {type(exc).__name__}: {exc}", flush=True)
    # Bot accounts (2026-11-26): starting money, reset and past runs for Paper 3 / Paper 5 /
    # Research / Ticker. One small file of runs; reads saved files only, places no orders.
    try:
        from pathlib import Path
        from config import ARTIFACTS_DIR
        from momx import bot_accounts
        bot_accounts.start(Path(ARTIFACTS_DIR) / "momx_bot_accounts")
    except Exception as exc:  # noqa: BLE001 - the scanner must start regardless
        print(f"[bot-accounts] not started: {type(exc).__name__}: {exc}", flush=True)
    # Size & check daily-limit phone alert (2026-11-30): one ntfy push a day when today's closed
    # P&L from the saved Schwab fills reaches his daily loss limit. Reads saved files only;
    # never blocks or places a trade. Off with AGX_TRADE_CHECK_ALERT=0.
    try:
        from momx import trade_check
        trade_check.start(viewer_is_admin)
    except Exception as exc:  # noqa: BLE001 - the scanner must start regardless
        print(f"[trade-check-alert] not started: {type(exc).__name__}: {exc}", flush=True)
    # Shadow AI filter (2026-10-17): scores every Bot trade, retrains nightly
    # after 16:40 ET in its own low-priority process, grades itself walk-forward.
    # Places no orders.
    try:
        from momx import ai_filter
        ai_filter.start({"bull": service._OPTION_TRACK, "bear": service._BEAR_OPTION_TRACK})
    except Exception as exc:  # noqa: BLE001
        print(f"[ai-filter] not started: {type(exc).__name__}: {exc}", flush=True)
    start_learning_background({"bull": service._OPTION_TRACK, "bear": service._BEAR_OPTION_TRACK})
    # Loss lessons (2026-11-09): each evening the AI studies the paper bot's
    # losing real fills per strategy and writes a suggestion for the Scorecard.
    # It reads the paper files only and can never block or place a trade.
    try:
        from pathlib import Path
        from config import ARTIFACTS_DIR
        from momx import bot_desk, loss_lessons
        loss_lessons.start(Path(ARTIFACTS_DIR), lambda: bot_desk.EVALUATION_START)
    except Exception as exc:  # noqa: BLE001
        print(f"[loss-lessons] not started: {type(exc).__name__}: {exc}", flush=True)
    # 30 days of option chains (2026-11-10): a copy of the chain files every
    # 30 minutes of the session, for the AI agents, back-tests and the chatbot.
    try:
        from momx import chain_history
        chain_history.start()
    except Exception as exc:  # noqa: BLE001
        print(f"[chain-history] not started: {type(exc).__name__}: {exc}", flush=True)
    # Spread column (2026-11-03): reads saved chain files 10:00-15:30 ET only.
    try:
        from momx import option_spread
        option_spread.start()
    except Exception as exc:  # noqa: BLE001
        print(f"[option-spread] not started: {type(exc).__name__}: {exc}", flush=True)
    server =ScannerHTTPServer(("127.0.0.1", PORT), Handler)
    print(f"momx worker on http://127.0.0.1:{PORT}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
