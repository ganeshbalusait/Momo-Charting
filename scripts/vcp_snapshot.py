"""Save the VCP Daily / Weekly lists as a file the app can show by itself.

Ganesh, 2026-12-06, away from the PC: "Vcp should see" / "I don't see it on
app". The VCP list (momx/vcp.py) is computed inside the scanner worker, and
the worker running on the PC was started before the VCP code landed. It runs
under the boot-time scheduled task, so it can only be restarted from an
administrator prompt at the PC. Until then the worker does not offer the list.

This script runs the SAME refresh the worker runs (momx.ema_touch.refresh ->
momx.vcp) in its own process, on the Watchlist, and writes the two list
entries exactly as GET /api/momx-scanner/lists would send them:

    {"savedAt", "periods", "watchlistCount",
     "lists": [{name: "VCP Daily", vcp: true, saved: true, timeframe,
                timeframes, count, vcpSetups, market}, {... "VCP Weekly"}]}

to frontend/public/vcp-snapshot.json (the dev server, and the next build)
and, when it exists, frontend/dist/vcp-snapshot.json (the built app that the
phone loads, at once). The scanner panel offers it as a "saved scan" only
while the worker's own lists have no VCP entry; once the worker restarts with
the VCP code the live list takes over and this file is ignored.

It never writes the app's own files: the refresh cache and the timeframe
setting go to a temporary folder. The only outside call is the Alpaca bar
read the worker makes (GET).

    .venv\\Scripts\\python.exe scripts\\vcp_snapshot.py
"""
from __future__ import annotations

import json
import os
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable

ROOT = Path(__file__).resolve().parents[1]
FILE_NAME = "vcp-snapshot.json"


def build(now: datetime | None = None, symbols: Iterable[str] | None = None) -> dict:
    """Run the refresh and return the snapshot document.

    The caller isolates the cache paths (``main`` does; the tests use their
    own scratch folder)."""
    from momx import board, ema_touch, vcp

    now = now or datetime.now(timezone.utc)
    watch = list(symbols) if symbols is not None else board.load_universe(board.WATCHLIST_LIST_NAME)
    summary = ema_touch.refresh(watch, now=now)
    lists = []
    for tf in vcp.TIMEFRAMES:
        name = vcp.list_name(tf)
        setups = vcp.details(watch, name)
        lists.append({
            "name": name,
            "count": sum(1 for state in setups.values() if state.get("trendOk")),
            "builtIn": True,
            "derived": True,
            "vcp": True,
            "saved": True,
            "timeframe": tf,
            "timeframes": list(vcp.TIMEFRAMES),
            "vcpSetups": setups,
            "market": vcp.market(name),
        })
    return {
        "savedAt": now.isoformat(),
        "periods": dict(summary.get("periods") or {}),
        "watchlistCount": len(watch),
        "lists": lists,
    }


def targets(root: Path = ROOT) -> list[Path]:
    """Where the file goes: public/ always, dist/ only when a build exists."""
    frontend = Path(root) / "frontend"
    out = [frontend / "public" / FILE_NAME]
    if (frontend / "dist").is_dir():
        out.append(frontend / "dist" / FILE_NAME)
    return out


def write(document: dict, paths: Iterable[Path]) -> list[Path]:
    """Write the document to every path, each one whole or not at all."""
    text = json.dumps(document, separators=(",", ":"), default=str)
    written = []
    for path in paths:
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = path.with_name(f".{path.name}.{os.getpid()}.tmp")
        temporary.write_text(text, encoding="utf-8")
        os.replace(temporary, path)
        written.append(path)
    return written


def _summary(document: dict) -> str:
    lines = [f"saved {document['savedAt']}  bars {document.get('periods')}"]
    for entry in document["lists"]:
        setups = entry.get("vcpSetups") or {}
        members = [s for s, v in setups.items() if v.get("trendOk")]
        shape = [s for s, v in setups.items() if not v.get("trendOk")]
        lines.append(f"{entry['name']}: {len(members)} pass {members}  shape only {shape}")
    market = (document["lists"][0].get("market") or {}) if document["lists"] else {}
    lines.append(f"market filter ok={market.get('ok')}")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    os.chdir(ROOT)
    if str(ROOT) not in sys.path:
        sys.path.insert(0, str(ROOT))
    scratch = Path(tempfile.mkdtemp(prefix="vcp_snapshot_"))
    # Never the live refresh cache or the live Daily/Weekly setting.
    os.environ["AGX_MOMX_EMA_TOUCH_PATH"] = str(scratch / "momx_ema_touch.json")
    os.environ["AGX_MOMX_EMA_TF_PATH"] = str(scratch / "momx_ema_touch_tf.json")
    os.environ.setdefault("AGX_MOMX_EMA_LISTS", "1")
    # Alpaca sometimes resets the first TLS handshake from this PC (seen
    # 2026-12-06, twice); a second try a few seconds later goes through.
    import time

    for attempt in range(1, 4):
        try:
            document = build()
            break
        except OSError as exc:  # requests' ConnectionError is an OSError
            if attempt == 3:
                raise
            print(f"Bar read failed ({exc.__class__.__name__}); trying again.", file=sys.stderr)
            time.sleep(5 * attempt)
    if not any((entry.get("vcpSetups") or entry.get("market")) for entry in document["lists"]):
        print("No bars came back (Alpaca down?) - the old file is kept.", file=sys.stderr)
        return 1
    for path in write(document, targets()):
        print("wrote", path)
    print(_summary(document))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
