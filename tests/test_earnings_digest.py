"""The AI earnings summary (2026-11-29): finding the company's press release
in SEC answers, turning it into text, and the summary itself. No network: the
SEC answers are small hand-made copies of the real shapes and the AI is a fake."""

from __future__ import annotations

from agents import earnings_digest

SUBMISSIONS = {
    "cik": "0001045810",
    "filings": {"recent": {
        "form": ["4", "8-K", "8-K", "10-Q", "8-K/A", "8-K", "8-K"],
        "filingDate": ["2026-11-20", "2026-11-19", "2026-11-17", "2026-08-26", "2026-08-27", "2026-08-26", "2026-05-20"],
        "accessionNumber": [
            "0001045810-26-000090", "0001045810-26-000089", "0001045810-26-000088", "0001045810-26-000075",
            "0001045810-26-000074", "0001045810-26-000073", "0001045810-26-000051",
        ],
        "items": ["", "5.02,9.01", "2.02,9.01", "", "2.02,9.01", "2.02,9.01", "2.02,9.01"],
        "primaryDocument": [
            "form4.xml", "nvda-20261119.htm", "nvda-20261117.htm", "nvda-20260726.htm",
            "nvda-20260827a.htm", "nvda-20260826.htm", "nvda-20260520.htm",
        ],
    }},
}


def folder(*files):
    return {"directory": {"item": [{"name": name, "type": "text.gif", "size": str(size)} for name, size in files]}}


NVDA_FOLDER = folder(
    ("0001045810-26-000088-index-headers.html", ""), ("0001045810-26-000088-index.html", ""), ("0001045810-26-000088.txt", ""),
    ("FilingSummary.xml", 1695), ("nvda-20261117.htm", 26811), ("nvda-20261117_htm.xml", 2711), ("nvdalogoa19.jpg", 13441),
    ("q3fy27cfocommentary.htm", 251464), ("q3fy27pr.htm", 348063), ("R1.htm", 38221), ("report.css", 2767),
)
LITE_FOLDER = folder(
    ("0001628280-26-068655-index.html", ""), ("lite-20261102.htm", 30504), ("lite_ex991xq1fy27.htm", 359112),
    ("lumentum_logoa26.jpg", 11391), ("R1.htm", 38098),
)


# ---- which filing ---------------------------------------------------------------


def test_the_8k_with_the_results_is_the_one_filed_around_the_report_date():
    picked = earnings_digest.pick_earnings_filing(SUBMISSIONS, "2026-11-17")
    assert picked == {
        "form": "8-K", "filingDate": "2026-11-17", "accessionNumber": "0001045810-26-000088", "primaryDocument": "nvda-20261117.htm",
    }
    # An 8-K about something else (a new director, item 5.02) two days later is not it.
    assert earnings_digest.pick_earnings_filing(SUBMISSIONS, "2026-11-19") is None


def test_the_filing_may_come_a_day_before_or_a_few_days_after_the_report_date():
    # A provider that dates an after-close report on the next morning: the 8-K was filed the evening before.
    assert earnings_digest.pick_earnings_filing(SUBMISSIONS, "2026-05-21")["accessionNumber"] == "0001045810-26-000051"
    # Filed up to four days after the report.
    assert earnings_digest.pick_earnings_filing(SUBMISSIONS, "2026-05-16")["accessionNumber"] == "0001045810-26-000051"
    assert earnings_digest.pick_earnings_filing(SUBMISSIONS, "2026-05-15") is None
    assert earnings_digest.pick_earnings_filing(SUBMISSIONS, "2026-05-22") is None


def test_the_original_filing_wins_over_an_amended_one_next_to_it():
    assert earnings_digest.pick_earnings_filing(SUBMISSIONS, "2026-08-26")["accessionNumber"] == "0001045810-26-000073"
    assert earnings_digest.pick_earnings_filing(SUBMISSIONS, "2026-08-27")["accessionNumber"] == "0001045810-26-000074"


def test_an_unreadable_filing_list_or_date_gives_nothing():
    assert earnings_digest.pick_earnings_filing(None, "2026-11-17") is None
    assert earnings_digest.pick_earnings_filing({"filings": {"recent": {"form": "8-K"}}}, "2026-11-17") is None
    assert earnings_digest.pick_earnings_filing(SUBMISSIONS, "last week") is None
    short = {"filings": {"recent": {"form": ["8-K", "8-K"], "filingDate": ["2026-11-17"], "items": ["2.02"]}}}
    assert earnings_digest.pick_earnings_filing(short, "2026-11-17") is None  # no accession number


def test_the_filing_folder_address():
    assert earnings_digest.filing_folder("0001045810", "0001045810-26-000088") == (
        "https://www.sec.gov/Archives/edgar/data/1045810/000104581026000088/"
    )


# ---- which file in the folder ----------------------------------------------------


def test_the_press_release_is_the_exhibit_99_1_by_its_name():
    assert earnings_digest.pick_exhibit(LITE_FOLDER, "lite-20261102.htm") == "lite_ex991xq1fy27.htm"
    for name in ("ex991.htm", "exhibit991.htm", "a8k_ex99-1.htm", "ex99_1q3.htm", "EX-99.1.htm", "exhibit99-01.htm"):
        files = folder(("main8k.htm", 20000), ("ex992.htm", 900000), (name, 1000), ("R1.htm", 5000))
        assert earnings_digest.pick_exhibit(files, "main8k.htm") == name, name


def test_a_press_release_named_as_one_is_found_without_an_exhibit_number():
    # NVDA: "q3fy27pr.htm" is the release, "q3fy27cfocommentary.htm" the second exhibit.
    assert earnings_digest.pick_exhibit(NVDA_FOLDER, "nvda-20261117.htm") == "q3fy27pr.htm"
    files = folder(("main8k.htm", 20000), ("slides.htm", 900000), ("pressrelease-q3.htm", 1000))
    assert earnings_digest.pick_exhibit(files, "main8k.htm") == "pressrelease-q3.htm"


def test_with_no_telling_name_it_is_the_largest_page_that_is_not_the_8k_itself():
    files = folder(("main8k.htm", 900000), ("d123456dex.htm", 300000), ("d123456dother.htm", 40000), ("R1.htm", 999999),
                   ("0001-26-000001-index.html", ""), ("logo.jpg", 5000000))
    assert earnings_digest.pick_exhibit(files, "MAIN8K.htm") == "d123456dex.htm"
    assert earnings_digest.pick_exhibit(folder(("main8k.htm", 900000), ("logo.jpg", 1)), "main8k.htm") == ""
    assert earnings_digest.pick_exhibit(None) == "" and earnings_digest.pick_exhibit({"directory": {"item": "x"}}) == ""


# ---- HTML to text ----------------------------------------------------------------


def test_html_becomes_text_with_table_cells_kept_apart():
    html = b"""<html><head><title>ex991</title><style>td {color: red}</style></head><body>
      <script>var tracking = 1;</script>
      <div><p style="x">NVIDIA&nbsp;Announces   Financial Results for <b>Third Quarter</b> Fiscal&#160;2027</p></div>
      <p>Record revenue of $115.8&nbsp;billion, up 20% from Q2 &amp; up 103% from a year ago</p>
      <table>
        <tr><td>Revenue</td><td></td><td>$</td><td>115,844</td><td></td><td>$</td><td>96,221</td></tr>
        <tr><td>Gross margin</td><td>73.5</td><td>%</td></tr>
      </table></body></html>"""
    assert earnings_digest.html_to_text(html).split("\n") == [
        "NVIDIA Announces Financial Results for Third Quarter Fiscal 2027",
        "Record revenue of $115.8 billion, up 20% from Q2 & up 103% from a year ago",
        "Revenue | $115,844 | $96,221",
        "Gross margin | 73.5%",
    ]


def test_html_to_text_never_raises():
    assert earnings_digest.html_to_text(None) == ""
    assert earnings_digest.html_to_text("plain words, no tags") == "plain words, no tags"
    assert "Revenue" in earnings_digest.html_to_text("<p>Revenue <b>up<table><tr><td>broken")


# ---- the summary -----------------------------------------------------------------


class FakeProvider:
    name = "fake"

    def __init__(self, response):
        self.response = response
        self.calls = []

    def available(self):
        return True

    def complete(self, **kwargs):
        self.calls.append(kwargs)
        if isinstance(self.response, Exception):
            raise self.response
        return self.response


REPORT = {
    "date": "2026-11-17", "timingCode": "amc", "timing": "After market close", "epsActual": 2.68, "epsEstimate": 2.49,
    "revenueActual": 115844000000, "revenueEstimate": 109280400000, "fiscalQuarter": 3, "fiscalYear": 2027, "upcoming": False,
}
RELEASE = "NVIDIA Announces Financial Results for Third Quarter Fiscal 2027\nRecord revenue of $115.8 billion, up 103% from a year ago"


def test_the_summary_is_one_headline_and_up_to_five_bullets_from_the_release():
    provider = FakeProvider({"ok": True, "provider": "gemini", "data": {
        "headline": "Q3 revenue surged 103% YoY as Vera Rubin shipments began",
        "bullets": [f"- Bullet number {n} has a number in it." for n in range(1, 8)],
    }})
    body = earnings_digest.digest("nvda", REPORT, RELEASE, provider=provider)
    assert body["available"] is True and body["symbol"] == "NVDA" and body["provider"] == "gemini"
    assert body["headline"] == "Q3 revenue surged 103% YoY as Vera Rubin shipments began"
    assert body["bullets"] == [f"Bullet number {n} has a number in it." for n in range(1, 6)]
    # One call; the model was shown the release and the report's numbers, and told the rules.
    (call,) = provider.calls
    assert RELEASE in call["user"] and "Ticker: NVDA" in call["user"]
    assert "$2.68 against $2.49 expected" in call["user"] and "$115.84 billion against $109.28 billion expected" in call["user"]
    assert "Q3 of fiscal year 2027" in call["user"] and "2026-11-17 (after market close)" in call["user"]
    assert "ONLY" in call["system"] and "never predict" in call["system"]
    assert call["schema"]["properties"]["bullets"]["maxItems"] == 5


def test_a_long_headline_is_cut_to_ninety_characters_and_long_dashes_are_taken_out():
    long_headline = "Third quarter revenue rose sharply — data center sales more than doubled and the company raised its outlook again"
    provider = FakeProvider({"ok": True, "text": '```json\n{"headline": "%s", "bullets": ["Revenue was $115.8B – up 103%% from a year ago.", ""]}\n```' % long_headline})
    body = earnings_digest.digest("NVDA", REPORT, RELEASE, provider=provider)
    assert body["available"] is True
    assert len(body["headline"]) <= 90 and body["headline"].startswith("Third quarter revenue rose sharply, data center sales")
    assert body["headline"].endswith("...")
    assert body["bullets"] == ["Revenue was $115.8B, up 103% from a year ago."]
    assert "—" not in body["headline"] + "".join(body["bullets"])


def test_only_the_start_of_a_very_long_release_is_sent():
    provider = FakeProvider({"ok": True, "data": {"headline": "Revenue up", "bullets": ["Revenue rose."]}})
    earnings_digest.digest("NVDA", REPORT, "A" * 50000 + "THE-END", provider=provider)
    sent = provider.calls[0]["user"]
    assert "A" * 12000 in sent and "A" * 12001 not in sent and "THE-END" not in sent


def test_with_no_release_text_the_model_is_never_called():
    provider = FakeProvider({"ok": True, "data": {"headline": "x", "bullets": ["y"]}})
    for text in ("", "   ", None):
        body = earnings_digest.digest("NVDA", REPORT, text, provider=provider)
        assert body["available"] is False and body["headline"] == "" and body["bullets"] == []
        assert "press release" in body["reason"]
    assert provider.calls == []


def test_a_failed_or_empty_answer_is_said_in_plain_words():
    failed = earnings_digest.digest("NVDA", REPORT, RELEASE, provider=FakeProvider({"ok": False, "error": "quota"}))
    assert failed["available"] is False and "quota" in failed["reason"]
    raised = earnings_digest.digest("NVDA", REPORT, RELEASE, provider=FakeProvider(RuntimeError("boom")))
    assert raised["available"] is False and "boom" in raised["reason"]
    empty = earnings_digest.digest("NVDA", REPORT, RELEASE, provider=FakeProvider({"ok": True, "data": {"headline": " ", "bullets": []}}))
    assert empty["available"] is False and empty["bullets"] == []
    # Bullets without a headline: the first bullet stands in for it.
    no_headline = earnings_digest.digest("NVDA", REPORT, RELEASE, provider=FakeProvider({"ok": True, "data": {"bullets": ["Revenue rose 103%."]}}))
    assert no_headline["available"] is True and no_headline["headline"] == "Revenue rose 103%."


def test_with_no_ai_key_the_summary_is_off(monkeypatch):
    from agents import ai_provider

    monkeypatch.setattr(ai_provider, "get_provider", lambda *args, **kwargs: None)
    body = earnings_digest.digest("NVDA", REPORT, RELEASE)
    assert body["available"] is False and "off" in body["reason"] and body["bullets"] == []


# ---- 2026-11-29 review against the live SEC ---------------------------------------

# Goldman Sachs, report of 2026-10-13: the release is the big page; the page whose name
# only ENDS in "pr" is the presentation (its text starts "EX-99.2 ... Brand Colors").
GS_FOLDER = folder(
    ("0000886982-26-000301-index.html", ""), ("gs-20261013.htm", 31022), ("a3q26gsearningsresults.htm", 831124),
    ("a3q26gsearningsresultspr.htm", 42768), ("R1.htm", 40112),
)
# Citigroup, same day: "ex99d1" is exhibit 99.1; "ex99d2" is the 10 MB data supplement.
CITI_FOLDER = folder(
    ("c-20261013.htm", 30011), ("c-ex99d1.htm", 703225), ("c-ex99d2.htm", 10312433), ("c-20261013xex99d3.htm", 88120), ("R1.htm", 39870),
)


def test_a_name_that_only_ends_in_pr_is_not_taken_for_the_press_release():
    assert earnings_digest.pick_exhibit(GS_FOLDER, "gs-20261013.htm") == "a3q26gsearningsresults.htm"
    # NVDA's "q3fy27pr.htm" (the letters "pr" standing alone after the quarter) is still found by its name.
    assert earnings_digest.pick_exhibit(NVDA_FOLDER, "nvda-20261117.htm") == "q3fy27pr.htm"
    smaller = folder(("nvda-20261117.htm", 26811), ("q3fy27cfocommentary.htm", 451464), ("q3fy27pr.htm", 348063))
    assert earnings_digest.pick_exhibit(smaller, "nvda-20261117.htm") == "q3fy27pr.htm"


def test_exhibit_99_1_is_known_when_it_is_written_ex99d1():
    assert earnings_digest.pick_exhibit(CITI_FOLDER, "c-20261013.htm") == "c-ex99d1.htm"


def test_the_other_pages_are_offered_in_order_in_case_the_first_is_not_the_release():
    assert earnings_digest.exhibit_candidates(CITI_FOLDER, "c-20261013.htm") == ["c-ex99d1.htm", "c-ex99d2.htm", "c-20261013xex99d3.htm"]
    assert earnings_digest.exhibit_candidates(GS_FOLDER, "gs-20261013.htm") == ["a3q26gsearningsresults.htm", "a3q26gsearningsresultspr.htm"]
    assert earnings_digest.exhibit_candidates(NVDA_FOLDER, "nvda-20261117.htm") == ["q3fy27pr.htm", "q3fy27cfocommentary.htm"]
    assert earnings_digest.exhibit_candidates(None) == []


def test_a_page_says_which_exhibit_it_is_on_its_first_line():
    """Every exhibit page in an SEC filing folder starts with its type: "EX-99.1", "EX-99.2", "EX-99"."""
    assert earnings_digest.is_release_exhibit("EX-99.1\n2\na3q26gsearningsresults.htm\nThird Quarter 2026 Earnings Results") is True
    assert earnings_digest.is_release_exhibit("EX-99\nTexas Instruments reports third quarter results") is True
    assert earnings_digest.is_release_exhibit("  ex-99.01\nRelease") is True
    assert earnings_digest.is_release_exhibit("EX-99.2\n3\n114:151:197 255:255:255 0:0:0 Brand Colors") is False
    assert earnings_digest.is_release_exhibit("EX-99.1 CHARTER\nsomething") is False
    assert earnings_digest.is_release_exhibit("Zjan Announces Third Quarter Results") is False
    assert earnings_digest.is_release_exhibit("") is False and earnings_digest.is_release_exhibit(None) is False


def test_a_long_release_is_cut_at_the_end_of_a_line_and_the_model_is_told():
    """Real releases run 24,000 to 75,000 characters; the cut used to land mid-word ("is not mean", "Additio")."""
    line = "Data Center revenue was a record $107.6 billion, up 110% from a year ago."
    release = "\n".join(f"{number}. {line}" for number in range(1, 400))
    assert len(release) > 2 * earnings_digest.MAX_RELEASE_CHARS
    provider = FakeProvider({"ok": True, "data": {"headline": "Revenue up", "bullets": ["Revenue rose."]}})
    earnings_digest.digest("NVDA", REPORT, release, provider=provider)
    sent = provider.calls[0]["user"]
    shown = sent.split("The company's press release:\n", 1)[1]
    body, note = shown.rsplit("\n\n", 1)
    # Whole lines only, as many as fit.
    assert len(body) <= earnings_digest.MAX_RELEASE_CHARS < len(body) + len(line) + 8
    assert all(row.endswith("from a year ago.") for row in body.split("\n"))
    assert note == "(The release continues after this point and is not shown. Do not guess at what is not shown.)"

    # A release that fits is sent whole, with no such note.
    earnings_digest.digest("NVDA", REPORT, RELEASE, provider=provider)
    assert provider.calls[1]["user"].endswith(RELEASE) and "continues after this point" not in provider.calls[1]["user"]


def test_a_report_older_than_the_sec_recent_list_is_said_so():
    """JPM files 26,000 documents a year: its "recent" list reaches back about one year, so an
    older report's 8-K is never in it."""
    assert earnings_digest.older_than_recent_filings(SUBMISSIONS, "2026-02-25") is True
    assert earnings_digest.older_than_recent_filings(SUBMISSIONS, "2026-05-20") is False
    assert earnings_digest.older_than_recent_filings(SUBMISSIONS, "2026-11-17") is False
    for record in (None, {}, {"filings": {"recent": {"filingDate": []}}}, {"filings": {"recent": {"filingDate": ["soon"]}}}):
        assert earnings_digest.older_than_recent_filings(record, "2026-02-25") is False
    assert earnings_digest.older_than_recent_filings(SUBMISSIONS, "last week") is False
    assert earnings_digest.OLDER_THAN_RECENT_REASON == "The summary is only available for this company's reports from about the last year."

def test_an_estimated_report_date_is_never_summarised():
    """2026-11-29 review: the app's guessed next date sits in the same earnings rows; on that day the route
    would look for a press release the company never filed."""
    from datetime import date as _date

    from agents import ai_endpoints

    ai_endpoints.invalidate()
    asked = []
    today = _date.today().isoformat()
    answer = ai_endpoints.earnings_summary(
        "ZGES", today,
        reports_loader=lambda ticker: [{"date": today, "upcoming": True, "estimated": True}],
        release_loader=lambda ticker, report: asked.append(report) or {"reason": "none"},
    )
    assert answer["available"] is False and "no past earnings report" in answer["reason"]
    assert asked == []
