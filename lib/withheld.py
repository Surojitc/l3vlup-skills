"""
Figures not to put in a workbook, and why.

The website holds back a company's revenue or EBITDA where its structured data is
known not to give the figure its statements print, or where the year holds a
business it has since sold or spun off. These workbooks read the same data, and
printed what the site would not: Republic Services at $19,027m of revenue against
$16,591m on its income statement.

`withheld_figures.json` beside this file is the website's list
(data/withheld-figures.json in L3vlup) with the companies its restatement rule
catches written out, since that rule needs the quarters this library does not
always read. Refresh the copy when the website's list changes.

Each line is judged on the figure read HERE. This library adds the amortisation a
filer tags apart, so AbbVie's D&A is right here and is left alone.
"""
from __future__ import annotations

import json
from datetime import date
from pathlib import Path

_DATA = json.loads((Path(__file__).parent / "withheld_figures.json").read_text(encoding="utf-8"))
CHECKED_ON: str = _DATA["checkedOn"]

#: The website's own line for "not the printed figure".
APART = 0.05
#: The lists round a year end to the end of its month, as the SEC's data sets do.
ROUNDED_DAYS = 7

OPERATING = ("revenue", "gross_profit", "operating_income", "d_and_a")
WHY = {
    "split": ("{name}: the last full year includes a business it has since split off, so revenue, gross profit, "
              "operating income and D&A are left out."),
    "restated": ("{name}: the last full year was restated by 5% or more, as after a sale or spin-off, so revenue, "
                 "gross profit, operating income and D&A as first filed are left out."),
    "revenue": ("{name}: the revenue in the filing's data differs by 5% or more from the total its income statement "
                "prints, so it is left out."),
    "d_and_a": ("{name}: the D&A in the filing's data differs from what the cash flow statement prints by enough to "
                "move EBITDA 5% or more, so D&A and EBITDA are left out."),
}


def _same_year(a: str, b: str) -> bool:
    return abs((date.fromisoformat(a) - date.fromisoformat(b)).days) <= ROUNDED_DAYS


def _at(series: dict, end: str) -> float | None:
    return next((o.value / 1e6 for e, o in series.items() if _same_year(e, end)), None)


def held(cik: str, name: str, annual: dict[str, dict]) -> dict[str, str]:
    """
    The lines to leave out and the sentence for each. `annual` is line key to
    {period end: Observation}. A year checked that is not among the figures read
    leaves the line held: what stands in its place is an older year.
    """
    me = int(cik)
    out: dict[str, str] = {}
    last = max(annual.get("revenue") or {}, default=None)
    for kind, rows in (("split", _DATA["splitOff"]), ("restated", _DATA["restated"])):
        if any(r[0] == me and last and _same_year(last, r[2]) for r in rows):
            out.update({k: WHY[kind].format(name=name) for k in OPERATING})

    row = next((r for r in _DATA["revenue"] if r[0] == me), None)
    if row and "revenue" not in out:
        read, printed = _at(annual.get("revenue") or {}, row[2]), row[4]
        if read is None or abs(read - printed) >= APART * abs(printed):
            out["revenue"] = WHY["revenue"].format(name=name)

    row = next((r for r in _DATA["ebitda"] if r[0] == me), None)
    if row and "d_and_a" not in out:
        read, printed = _at(annual.get("d_and_a") or {}, row[2]), row[5]
        ebit = _at(annual.get("operating_income") or {}, row[2]) or 0
        if read is None or abs(read - printed) >= APART * abs(ebit + printed):
            out["d_and_a"] = WHY["d_and_a"].format(name=name)
    return out
