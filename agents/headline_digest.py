"""Three short bullets on a ticker's recent headlines, for the chart's news
popup (2026-11-28, "Headlines for NVDA").

Same rules as catalyst_explainer: no I/O (headlines are handed in), no SDK
import at module level, no model call with nothing to say, and nothing raises.
The bullets are a summary of the headlines given and nothing else: no price
call, no buy or sell.
"""

from __future__ import annotations

from typing import Any

from agents.catalyst_explainer import (
    _parse_model_payload,
    _provider_available,
    _provider_name,
    _resolve_provider,
    _result,
)

MAX_HEADLINES = 20
MAX_BULLETS = 3
MAX_BULLET_CHARS = 320

SYSTEM_PROMPT = (
    "You write the news summary a trader reads before looking at a stock chart.\n"
    "\n"
    "You will be given a ticker and a numbered list of its recent headlines, newest first. "
    "Write up to three short bullet points that tell the trader what is going on with this company "
    "right now. Each bullet is one full sentence about one story, 20 to 40 words: say who did what and "
    "the detail the headline gives (names, numbers, countries, what happens next), the way a news wire "
    "would, not a five-word label.\n"
    "\n"
    "Rules:\n"
    "- Use ONLY what the headlines say. Never add a fact, a number, a date or a cause that is not "
    "in the list.\n"
    "- Lead with the stories that matter most to the stock: earnings, guidance, regulation, legal "
    "trouble, deals, products, analyst changes. Skip market wrap-ups that only mention the ticker.\n"
    "- Combine headlines about the same story into one bullet.\n"
    "- No advice: never say buy, sell, bullish or bearish, and never predict the price.\n"
    "- Fewer than three real stories means fewer than three bullets.\n"
    "- For each bullet also say its tone: is this story good or bad news for the company itself? "
    "positive, negative, or neutral. Judge the news, not the stock price. Use neutral when it is "
    "unclear, mixed, or only an opinion piece.\n"
    "\n"
    "Answer as JSON only: {\"bullets\": [{\"text\": \"...\", \"tone\": \"positive\"}, ...]}"
)

TONES = ("positive", "negative", "neutral")

RESPONSE_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {"bullets": {
        "type": "array",
        "maxItems": MAX_BULLETS,
        "items": {
            "type": "object",
            "properties": {"text": {"type": "string"}, "tone": {"type": "string", "enum": list(TONES)}},
            "required": ["text", "tone"],
            "additionalProperties": False,
        },
    }},
    "required": ["bullets"],
    "additionalProperties": False,
}


def _titles(headlines: object) -> list[dict]:
    rows: list[dict] = []
    seen: set[str] = set()
    for item in headlines if isinstance(headlines, (list, tuple)) else []:
        if isinstance(item, str):
            item = {"headline": item}
        if not isinstance(item, dict):
            continue
        title = " ".join(str(item.get("headline") or item.get("title") or "").split())
        key = title.casefold()
        if not title or key in seen:
            continue
        seen.add(key)
        stamp = str(item.get("publishedAt") or item.get("published_at") or "")[:10]
        rows.append({"title": title, "day": stamp})
        if len(rows) >= MAX_HEADLINES:
            break
    return rows


def _user_prompt(symbol: str, rows: list[dict]) -> str:
    lines = [f"Ticker: {symbol}", "", "Recent headlines, newest first:"]
    for position, row in enumerate(rows, start=1):
        lines.append(f"{position}. {row['title']}" + (f" [{row['day']}]" if row["day"] else ""))
    return "\n".join(lines)


def _clean_bullets(value: object) -> tuple[list[str], list[str]]:
    """The model's bullets as (texts, tones). A bullet may be an object
    {text, tone} or, from a model that ignored the shape, a bare string
    (tone neutral)."""
    bullets: list[str] = []
    tones: list[str] = []
    for item in value if isinstance(value, list) else []:
        tone = "neutral"
        if isinstance(item, dict):
            tone = str(item.get("tone") or "").strip().lower()
            tone = tone if tone in TONES else "neutral"
            item = item.get("text")
        text = " ".join(str(item or "").split()).lstrip("-•* ").strip()
        if not text:
            continue
        if len(text) > MAX_BULLET_CHARS:
            text = text[: MAX_BULLET_CHARS - 1].rstrip() + "…"
        bullets.append(text)
        tones.append(tone)
        if len(bullets) >= MAX_BULLETS:
            break
    return bullets, tones


# 2026-11-29 (Ganesh: "I don't see like TradingView AI summary"): the app's free
# Gemini model (gemini-3.6-flash) hung on every call, 45 s each, so the popup
# said "The AI is reading the headlines" and then nothing. The popup now gives
# the usual model a short wait and then asks a lighter model of the same
# service, which answered in under a second (measured).
QUICK_TIMEOUT_SECONDS = 12.0
BACKUP_TIMEOUT_SECONDS = 20.0
GOOGLE_BACKUP_MODEL = "gemini-flash-lite-latest"


def backup_model() -> str:
    """The model to ask when the usual one does not answer ("" for none):
    AGX_AI_BACKUP_MODEL, or the light Gemini model when the app's AI key is
    Google's free service. Never the usual model again."""
    import os

    named = (os.getenv("AGX_AI_BACKUP_MODEL") or "").strip()
    if not named and "generativelanguage.googleapis.com" in (os.getenv("OPENAI_BASE_URL") or ""):
        named = GOOGLE_BACKUP_MODEL
    return "" if named == (os.getenv("OPENAI_MODEL") or "").strip() else named


def with_backup(usual, backup):
    """``usual`` first, then ``backup`` when it fails (FallbackProvider)."""
    if usual is None or backup is None:
        return usual
    from agents.ai_provider import FallbackProvider

    return FallbackProvider([usual, backup])


def quick_provider():
    """The app's AI with a short wait, backed by a lighter model. None when
    no AI key is set. Never raises."""
    try:
        from agents.ai_provider import OpenAIProvider, get_provider

        usual = get_provider(timeout=QUICK_TIMEOUT_SECONDS)
        model = backup_model()
        backup = OpenAIProvider(model=model, timeout=BACKUP_TIMEOUT_SECONDS) if model else None
        if backup is not None and not backup.available():
            backup = None
        return with_backup(usual, backup)
    except Exception:  # noqa: BLE001 - fall back to the app's usual provider
        return None


def digest(symbol: str, headlines: object, *, provider=None) -> dict:
    """Up to three bullets on the headlines given. Never raises."""
    ticker = str(symbol or "").strip().upper()
    rows = _titles(headlines)
    common = {"symbol": ticker, "bullets": [], "bulletTones": [], "headlinesConsidered": len(rows)}

    resolved = _resolve_provider(provider if provider is not None else quick_provider())
    if resolved is None or not _provider_available(resolved):
        return _result(False, "The AI summary is off (no AI key is set). The headlines are below.", **common)
    name = _provider_name(resolved)

    if not rows:
        return _result(True, "No stored headlines for this ticker yet.", provider=name, **common)

    try:
        response = resolved.complete(
            system=SYSTEM_PROMPT,
            user=_user_prompt(ticker, rows),
            max_tokens=900,
            schema=RESPONSE_SCHEMA,
        )
    except Exception as exc:  # noqa: BLE001 - a provider is contracted not to raise; trust nothing
        return _result(False, f"The AI call failed: {exc}", provider=name, **common)

    if not isinstance(response, dict) or not response.get("ok"):
        detail = str(response.get("error") or "").strip() if isinstance(response, dict) else ""
        return _result(
            False,
            f"The AI could not summarise the headlines: {detail}" if detail else "The AI call did not succeed.",
            provider=name,
            **common,
        )

    data = _parse_model_payload(response)
    bullets, tones = _clean_bullets(data.get("bullets")) if isinstance(data, dict) else ([], [])
    if not bullets:
        return _result(False, "The AI gave no summary this time. The headlines are below.", provider=name, **common)

    answered_by = response.get("provider") if isinstance(response.get("provider"), str) else name
    return _result(True, "Summarised from the stored headlines.", provider=answered_by, **{**common, "bullets": bullets, "bulletTones": tones})
