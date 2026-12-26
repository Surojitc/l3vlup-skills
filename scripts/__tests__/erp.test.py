#!/usr/bin/env python3
"""
The equity risk premium reader, offline.

    python3 scripts/__tests__/erp.test.py

Damodaran's country sheet holds two tables with different column orders. Until
December 2026 both were read with the first one's columns, so the 21 countries
with no sovereign rating were published with their country risk premium filed
as a default spread and no country risk premium at all. Held here: each table
is read by its own header, a header nobody has seen is refused rather than
guessed at, and a total that is not base plus CRP stops the file being written.
"""

from __future__ import annotations

import sys
import types
from datetime import datetime
from pathlib import Path

# The parser never opens a workbook here, so the suite does not need openpyxl.
sys.modules.setdefault("openpyxl", types.ModuleType("openpyxl"))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import sync_erp as erp  # noqa: E402

failed = 0


def ok(name: str, cond: bool, detail="") -> None:
    global failed
    print(f"{'PASS' if cond else 'FAIL'}  {name}" + ("" if cond else f"\n      {detail}"))
    failed += 0 if cond else 1


RATED = ("Country", "Africa", "Moody's rating", "Rating-based Default Spread", "Total Equity Risk Premium", "Country Risk Premium")
UNRATED = ("Country", "PRS Composite Risk Score", "ERP", "CRP", "Default Spread", None)


def sheet(second=UNRATED):
    return [
        ("Date of update:", datetime(2026, 1, 1)),
        ("Implied ERP for S&P 500", 0.0423),
        RATED,
        ("Brazil", "Central and South America", "Ba1", 0.02127, 0.07471, 0.03241),
        ("Germany", "Western Europe", "Aaa", 0, 0.0423, 0),
        (None,),
        second,
        ("Algeria", 66.5, 0.10058, 0.05828, 0.03825, None),
    ]


countries, _, updated, base, _ = erp.parse_countries(sheet())
by = {c["country"]: c for c in countries}
ok("both tables are read and neither header is a country", sorted(by) == ["Algeria", "Brazil", "Germany"], sorted(by))
ok("the date and the base are read", updated == "2026-01-01" and base == 4.23, (updated, base))
ok("a rated country keeps its columns", by["Brazil"] == {"country": "Brazil", "region": "Central and South America", "rating": "Ba1", "defaultSpread": 2.127, "totalErp": 7.471, "crp": 3.241}, by["Brazil"])
ok("an unrated country is read by its own header", by["Algeria"] == {"country": "Algeria", "region": "", "rating": "", "defaultSpread": 3.825, "totalErp": 10.058, "crp": 5.828}, by["Algeria"])
ok("every total is the base plus the CRP", erp.misaligned(countries, base) == [], erp.misaligned(countries, base))

try:
    erp.parse_countries(sheet(("Country", "PRS Composite Risk Score", "CRP", "ERP", "Default Spread")))
    ok("a second header in an unknown order is refused", False, "no error raised")
except ValueError:
    ok("a second header in an unknown order is refused", True)

shifted = [{"country": "Algeria", "defaultSpread": 5.828, "totalErp": 3.825, "crp": None}]
ok("the old misreading is caught before publication", erp.misaligned(shifted, 4.23) == ["Algeria"])

print(f"\n{'all passed' if not failed else f'{failed} failed'}")
sys.exit(1 if failed else 0)
