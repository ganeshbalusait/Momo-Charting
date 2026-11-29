"""A short AI summary of one earnings report, for the chart's earnings popup
(2026-11-29, Ganesh, from a TradingView screenshot of an earnings summary).

The summary is written from the company's own press release: the exhibit 99.1
of the 8-K it files with the SEC on the day it reports (item 2.02, "results of
operations"). This module holds the pure steps that find that release in SEC
answers handed to it, turn its HTML into text, and ask the app's AI for one
headline and up to five bullets.

Same rules as headline_digest: no I/O (the filing list, the folder listing and
the release text are handed in), no SDK import at module level, no model call
with nothing to say, and nothing raises. The summary says what the release
says and nothing else: no advice, no price call.
"""

from __future__ import annotations

import re
from datetime import date, timedelta
from html.parser import HTMLParser
from typing import Any

from agents.catalyst_explainer import (
    _parse_model_payload,
    _provider_available,
    _provider_name,
    _resolve_provider,
    _result,
)
from agents.headline_digest import quick_provider

MAX_RELEASE_CHARS = 12000
MAX_HEADLINE_CHARS = 90
MAX_BULLETS = 5
MAX_BULLET_CHARS = 320

# The 8-K with the results is filed the day of the report, sometimes the
# evening before (the provider dates an after-close report the next morning)
# or a few days after.
FILED_BEFORE_DAYS = 1
FILED_AFTER_DAYS = 4
EARNINGS_ITEM = "2.02"

SYSTEM_PROMPT = (
    "You write the earnings summary a trader reads in a stock chart's earnings popup.\n"
    "\n"
    "You will be given a ticker, the numbers of one earnings report, and the text of the company's own "
    "press release for that report. Write:\n"
    "- headline: one short line, at most 90 characters (about 12 words), with the single most important result of the quarter "
    "(for example the revenue growth and what drove it).\n"
    "- bullets: up to five bullet points, each one full sentence with the key numbers: revenue and its "
    "growth, the main business segments, earnings per share, margins, and the company's guidance for "
    "the next quarter or year when the release gives it.\n"
    "\n"
    "Rules:\n"
    "- Use ONLY what the press release and the report numbers say. Never add a fact, a number, a date "
    "or a cause that is not there.\n"
    "- Say which quarter or year a number is for, the way the release names it.\n"
    "- No advice: never say buy, sell, bullish or bearish, and never predict the stock price.\n"
    "- Plain words. No dashes used as punctuation.\n"
    "- If the release says little, write fewer bullets.\n"
    "- A long release is cut short and then says so: summarise only what you were shown.\n"
    "\n"
    "Answer as JSON only: {\"headline\": \"...\", \"bullets\": [\"...\", ...]}"
)

RESPONSE_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "headline": {"type": "string"},
        "bullets": {"type": "array", "maxItems": MAX_BULLETS, "items": {"type": "string"}},
    },
    "required": ["headline", "bullets"],
    "additionalProperties": False,
}


# ---- finding the press release -------------------------------------------------


def _day(value: object) -> date | None:
    try:
        return date.fromisoformat(str(value or "")[:10])
    except ValueError:
        return None


def pick_earnings_filing(submissions: object, report_date: object) -> dict | None:
    """The 8-K that carries this report's results, out of an SEC submissions
    record (https://data.sec.gov/submissions/CIK##########.json): an 8-K whose
    items include 2.02, filed from one day before to four days after the
    report date; the one filed closest to it.

    Returns {"form", "filingDate", "accessionNumber", "primaryDocument"} or None.
    """
    day = _day(report_date)
    recent = ((submissions.get("filings") or {}).get("recent") or {}) if isinstance(submissions, dict) else {}
    forms = recent.get("form") if isinstance(recent, dict) else None
    if day is None or not isinstance(forms, list):
        return None

    def column(name: str) -> list:
        values = recent.get(name)
        return values if isinstance(values, list) else []

    filed, accessions, items, documents = column("filingDate"), column("accessionNumber"), column("items"), column("primaryDocument")
    best: tuple[int, dict] | None = None
    for index, form in enumerate(forms):
        if str(form or "").upper() not in ("8-K", "8-K/A"):
            continue
        codes = [code.strip() for code in str(items[index] if index < len(items) else "").split(",")]
        filed_day = _day(filed[index] if index < len(filed) else "")
        accession = str(accessions[index] if index < len(accessions) else "").strip()
        if EARNINGS_ITEM not in codes or filed_day is None or not accession:
            continue
        gap = (filed_day - day).days
        if not -FILED_BEFORE_DAYS <= gap <= FILED_AFTER_DAYS:
            continue
        # The original filing before an amended one, then the nearest date.
        rank = abs(gap) * 2 + (1 if str(form).upper().endswith("/A") else 0)
        if best is None or rank < best[0]:
            best = (rank, {
                "form": str(form), "filingDate": filed_day.isoformat(), "accessionNumber": accession,
                "primaryDocument": str(documents[index] if index < len(documents) else ""),
            })
    return best[1] if best else None


OLDER_THAN_RECENT_REASON = "The summary is only available for this company's reports from about the last year."


def older_than_recent_filings(submissions: object, report_date: object) -> bool:
    """Is the report older than every filing in the SEC's "recent" list? That
    list holds the latest thousand or so filings: for a company that files
    thousands a year (JPM, GS, BAC) it reaches back about one year, so an
    older report's 8-K cannot be in it."""
    day = _day(report_date)
    recent = ((submissions.get("filings") or {}).get("recent") or {}) if isinstance(submissions, dict) else {}
    filed = recent.get("filingDate") if isinstance(recent, dict) else None
    days = [found for found in (_day(value) for value in (filed if isinstance(filed, list) else [])) if found is not None]
    return day is not None and bool(days) and day < min(days)


def filing_folder(cik: object, accession: object) -> str:
    """The SEC folder of one filing; its index.json lists the files."""
    return f"https://www.sec.gov/Archives/edgar/data/{int(cik)}/{str(accession).replace('-', '')}/"


# "ex991", "exhibit991", "ex99-1", "ex99_1", and Citigroup's "ex99d1" (d for the dot).
_EXHIBIT_991 = re.compile(r"ex(?:hibit)?[\W_]*99[\W_d]*0?1(?!\d)", re.IGNORECASE)
# "pr" counts only when it stands alone ("q3fy27pr"): a name that merely ends in
# "pr" is not the release (Goldman's "...earningsresultspr.htm" is its slide deck).
_PRESS_RELEASE = re.compile(r"(?:press[\W_]*release|earnings[\W_]*release|(?<![a-z])pr(?![a-z]))", re.IGNORECASE)
_NOT_A_DOCUMENT = re.compile(r"^(?:R\d+|.*-index(?:-headers)?)\.html?$", re.IGNORECASE)
# The first line of an exhibit page in a filing folder is its SEC type.
_RELEASE_TYPE = re.compile(r"^\s*EX-99(?:\.0?1)?\s*$", re.IGNORECASE)


def is_release_exhibit(text: object) -> bool:
    """Does this page's text start with the type of a press release ("EX-99.1",
    or "EX-99" when the filing has a single exhibit 99)? "EX-99.2" is the
    second exhibit: a slide deck, a data supplement or the CFO's commentary."""
    first = str(text or "").strip().split("\n", 1)[0]
    return bool(_RELEASE_TYPE.match(first))


def exhibit_candidates(index: object, primary_document: object = "") -> list[str]:
    """Every page of a filing folder that could be the press release, the most
    likely first: the exhibit 99.1 by name ("ex991", "exhibit991", "ex99-1",
    "ex99_1", "ex99d1"), then a file named as a press release
    ("q3fy27pr.htm"), then the other .htm pages that are not the 8-K itself;
    the largest first within each."""
    items = ((index.get("directory") or {}).get("item") or []) if isinstance(index, dict) else []
    primary = str(primary_document or "").strip().lower()
    pages: list[tuple[str, int]] = []
    for item in items if isinstance(items, list) else []:
        name = str(item.get("name") or "").strip() if isinstance(item, dict) else ""
        if not name.lower().endswith((".htm", ".html")) or name.lower() == primary or _NOT_A_DOCUMENT.match(name):
            continue
        try:
            size = int(str(item.get("size") or "0").strip() or 0)
        except ValueError:
            size = 0
        pages.append((name, size))
    def rank(page: tuple[str, int]) -> tuple[int, int]:
        stem = page[0].rsplit(".", 1)[0]
        named = 0 if _EXHIBIT_991.search(stem) else 1 if _PRESS_RELEASE.search(stem) else 2
        return named, -page[1]

    return [name for name, _size in sorted(pages, key=rank)]


def pick_exhibit(index: object, primary_document: object = "") -> str:
    """The press release's file name out of a filing folder's index.json (the
    first of ``exhibit_candidates``), or "" when the folder has no such file.
    The caller checks the page's first line with ``is_release_exhibit`` and
    tries the next candidate when it is another exhibit."""
    names = exhibit_candidates(index, primary_document)
    return names[0] if names else ""


class _Text(HTMLParser):
    """HTML -> text: scripts and styles dropped, table cells kept apart."""

    SKIP = {"script", "style", "head", "title", "ix:header"}
    LINE = {"p", "div", "tr", "br", "li", "table", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "hr"}
    CELL = {"td", "th"}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self.skipping = 0

    def handle_starttag(self, tag, attrs):
        if tag in self.SKIP:
            self.skipping += 1
        elif tag in self.LINE:
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag in self.SKIP:
            self.skipping = max(0, self.skipping - 1)
        elif tag in self.CELL:
            self.parts.append(" | ")
        elif tag in self.LINE:
            self.parts.append("\n")

    def handle_data(self, data):
        if not self.skipping:
            self.parts.append(data)


def html_to_text(html: object) -> str:
    """A filing's HTML as plain text: one line per paragraph or table row,
    the cells of a row separated by " | ". Never raises."""
    if isinstance(html, (bytes, bytearray)):
        html = bytes(html).decode("utf-8", errors="replace")
    source = str(html or "")
    reader = _Text()
    try:
        reader.feed(source)
        reader.close()
        raw = "".join(reader.parts)
    except Exception:  # noqa: BLE001 - broken markup: strip the tags the blunt way
        raw = re.sub(r"<[^>]+>", " ", source)
    lines = []
    for line in raw.replace("\xa0", " ").split("\n"):
        line = re.sub(r"\s+", " ", line)
        # Empty cells ("| | |") and a "$" or "%" left alone in its own cell say nothing.
        line = re.sub(r"(?:\|\s*)+\|", "|", line)
        line = re.sub(r"\$\s*\|\s*", "$", line)
        line = re.sub(r"\s*\|\s*(%|\))", r"\1", line)
        line = line.strip(" |")
        if line:
            lines.append(line)
    return "\n".join(lines)


# ---- the summary -------------------------------------------------------------


def _money(value: object) -> str:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return ""
    for size, unit in ((1e9, "billion"), (1e6, "million")):
        if abs(number) >= size:
            return f"${number / size:,.2f} {unit}"
    return f"${number:,.0f}"


def _report_lines(report: object) -> list[str]:
    row = report if isinstance(report, dict) else {}
    lines = []
    if row.get("date"):
        when = str(row.get("timing") or "").strip()
        lines.append(f"Reported: {row['date']}" + (f" ({when.lower()})" if when and row.get("timingCode") != "tbd" else ""))
    quarter, year = row.get("fiscalQuarter"), row.get("fiscalYear")
    if quarter and year:
        lines.append(f"Fiscal quarter: Q{quarter} of fiscal year {year}")
    for label, actual, estimate, show in (
        ("Earnings per share", row.get("epsActual"), row.get("epsEstimate"), lambda value: f"${float(value):,.2f}"),
        ("Revenue", row.get("revenueActual"), row.get("revenueEstimate"), _money),
    ):
        try:
            text = f"{label}: {show(actual)}" if actual is not None else ""
            if text and estimate is not None:
                text += f" against {show(estimate)} expected by analysts"
        except (TypeError, ValueError):
            text = ""
        if text:
            lines.append(text)
    return lines


CUT_NOTE = "(The release continues after this point and is not shown. Do not guess at what is not shown.)"


def cut_release(text: object, limit: int = MAX_RELEASE_CHARS) -> tuple[str, bool]:
    """(the start of the release, was it cut). A release longer than ``limit``
    is cut at the end of the last whole line that fits, so the model never
    reads half a sentence or half a table row."""
    whole = str(text or "").strip()
    if len(whole) <= limit:
        return whole, False
    kept = whole[:limit]
    if whole[limit] != "\n" and "\n" in kept[limit // 2:]:
        kept = kept[: kept.rindex("\n")]
    return kept.rstrip(), True


def _user_prompt(symbol: str, report: object, text: str, cut: bool = False) -> str:
    lines = [f"Ticker: {symbol}", "", "The report's numbers (from the earnings calendar):"]
    lines += _report_lines(report) or ["(none given)"]
    lines += ["", "The company's press release:", text]
    if cut:
        lines += ["", CUT_NOTE]
    return "\n".join(lines)


def _plain(value: object) -> str:
    text = " ".join(str(value or "").split())
    # No long dashes in what the trader reads.
    text = re.sub(r"\s*[—–]\s*", ", ", text)
    return text.lstrip("-•* ").strip()


def _cut(text: str, limit: int) -> str:
    if len(text) <= limit:
        return text
    kept = text[: limit - 3]
    if " " in kept[limit // 2:]:
        kept = kept[: kept.rindex(" ")]
    return kept.rstrip(" ,;:") + "..."


def digest(symbol: str, report: object, release_text: object, *, provider=None) -> dict:
    """One headline and up to five bullets on one earnings report, written from
    the press release text given. Never raises.

    Returns {available, reason, headline, bullets, symbol, provider, generatedAt}.
    """
    ticker = str(symbol or "").strip().upper()
    text, cut = cut_release(release_text)
    common = {"symbol": ticker, "headline": "", "bullets": []}

    resolved = _resolve_provider(provider if provider is not None else quick_provider())
    if resolved is None or not _provider_available(resolved):
        return _result(False, "The AI summary is off (no AI key is set).", **common)
    name = _provider_name(resolved)

    if not text:
        return _result(False, "The company's press release for this report was not found, so there is no summary.", provider=name, **common)

    try:
        response = resolved.complete(
            system=SYSTEM_PROMPT,
            user=_user_prompt(ticker, report, text, cut),
            max_tokens=1200,
            schema=RESPONSE_SCHEMA,
        )
    except Exception as exc:  # noqa: BLE001 - a provider is contracted not to raise; trust nothing
        return _result(False, f"The AI call failed: {exc}", provider=name, **common)

    if not isinstance(response, dict) or not response.get("ok"):
        detail = str(response.get("error") or "").strip() if isinstance(response, dict) else ""
        return _result(
            False,
            f"The AI could not summarise the earnings report: {detail}" if detail else "The AI call did not succeed.",
            provider=name,
            **common,
        )

    data = _parse_model_payload(response)
    data = data if isinstance(data, dict) else {}
    headline = _cut(_plain(data.get("headline")), MAX_HEADLINE_CHARS)
    bullets: list[str] = []
    for item in data.get("bullets") if isinstance(data.get("bullets"), list) else []:
        if isinstance(item, dict):
            item = item.get("text")
        bullet = _cut(_plain(item), MAX_BULLET_CHARS)
        if bullet:
            bullets.append(bullet)
        if len(bullets) >= MAX_BULLETS:
            break
    if not headline and not bullets:
        return _result(False, "The AI gave no summary this time.", provider=name, **common)
    if not headline:
        headline = _cut(bullets[0], MAX_HEADLINE_CHARS)

    answered_by = response.get("provider") if isinstance(response.get("provider"), str) else name
    return _result(
        True, "Summarised from the company's press release.", provider=answered_by,
        **{**common, "headline": headline, "bullets": bullets},
    )
