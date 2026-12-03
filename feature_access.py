"""Who may use the Webull features and the chart Trade (2026-12-02).

Ganesh: "Webull features and trade turn off the users only allow to me for now, in settings our app give me option
to enable the features". The Ticker trader and both Webull practice accounts are HIS (one shared account), so only
the owner uses them unless he switches another account on in Settings.

The owner is the earliest active admin: the same account the app already runs market data on. AGX_OWNER_EMAIL in the
environment names it instead. Anything broken (no database, a bad settings file) falls back to owner only, and with
no database, to nobody: never to everybody.
"""
from __future__ import annotations

import json
import os
import sqlite3
import threading
import time
from pathlib import Path

from config import DATABASE_PATH

SETTINGS_PATH = Path(__file__).resolve().parent / "artifacts" / "feature_access.json"
CACHE_SECONDS = 15.0

_lock = threading.Lock()
_cache: dict = {}


def clear_cache() -> None:
    with _lock:
        _cache.clear()


def _clean(email: object) -> str:
    return str(email or "").strip().lower()


def _users() -> list[dict]:
    """Every account, oldest first: email, display name, role, active. [] when the database cannot be read."""
    with _lock:
        held = _cache.get("users")
        if held and time.monotonic() - held[0] < CACHE_SECONDS:
            return held[1]
    rows: list[dict] = []
    try:
        path = Path(DATABASE_PATH)
        if path.exists():
            con = sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=5.0)
            try:
                con.row_factory = sqlite3.Row
                for r in con.execute("SELECT email, display_name, role, is_active FROM app_users ORDER BY created_at, email"):
                    rows.append({"email": _clean(r["email"]), "displayName": str(r["display_name"] or ""),
                                 "role": str(r["role"] or "user"), "active": bool(r["is_active"])})
            finally:
                con.close()
    except Exception:  # noqa: BLE001 - unreadable: nobody is the owner, nobody trades
        rows = []
    with _lock:
        _cache["users"] = (time.monotonic(), rows)
    return rows


def owner_email() -> str:
    named = _clean(os.environ.get("AGX_OWNER_EMAIL"))
    if named:
        return named
    return next((u["email"] for u in _users() if u["active"] and u["role"] == "admin"), "")


def _settings() -> dict:
    try:
        doc = json.loads(Path(SETTINGS_PATH).read_text(encoding="utf-8"))
        return doc if isinstance(doc, dict) else {}
    except Exception:  # noqa: BLE001 - missing or broken: nobody but the owner
        return {}


def allowed_emails() -> list[str]:
    """The accounts the owner switched on (the owner is always on and never listed)."""
    raw = _settings().get("webullTrade")
    return sorted({_clean(e) for e in raw if _clean(e)}) if isinstance(raw, list) else []


def can_trade(email: object) -> bool:
    """True for the owner, and for an active account the owner switched on."""
    key = _clean(email)
    if not key:
        return False
    owner = owner_email()
    if owner and key == owner:
        return True
    if key not in allowed_emails():
        return False
    return any(u["email"] == key and u["active"] for u in _users())


def set_allowed(email: object, allowed: bool) -> list[str]:
    """Switch an account on or off. The owner cannot be switched off; an unknown account is refused."""
    key = _clean(email)
    if key and key == owner_email():
        raise ValueError("The owner always has Webull and Trade.")
    if not any(u["email"] == key for u in _users()):
        raise ValueError("No such account.")
    keep = set(allowed_emails())
    if allowed:
        keep.add(key)
    else:
        keep.discard(key)
    doc = _settings()
    doc["webullTrade"] = sorted(keep)
    path = Path(SETTINGS_PATH)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(doc, indent=1), encoding="utf-8")
    os.replace(tmp, path)
    return sorted(keep)


def accounts() -> list[dict]:
    """The Settings list: each active account, the owner first, with whether it may use Webull and Trade."""
    owner, allowed = owner_email(), set(allowed_emails())
    rows = [u for u in _users() if u["active"]]
    rows.sort(key=lambda u: 0 if u["email"] == owner else 1)
    return [{"email": u["email"], "displayName": u["displayName"], "role": u["role"],
             "allowed": u["email"] == owner or u["email"] in allowed, "isOwner": u["email"] == owner} for u in rows]


def public(email: object) -> dict:
    """What the screen is told about the signed-in account."""
    key = _clean(email)
    return {"webullTrade": can_trade(key), "isOwner": bool(key) and key == owner_email()}
