#!/usr/bin/env python3
"""
The economic backdrop's Treasury bills, offline.

    python3 scripts/__tests__/econ.test.py

On 1 January 2027 the Treasury's file for the new year had no rows yet, the
reader returned None, and data/econ.auto.json was published with
`treasuryBills: null` under a fresh stamp. Held here: an empty current year
falls back to the year before, a read that still finds nothing carries the
published bills (marked), and a fresh reading always wins. No network: the
fetch is a stub.
"""

from __future__ import annotations

import io
import sys
import types
from contextlib import redirect_stdout
from datetime import datetime, timezone
from pathlib import Path

# The bills reader never opens a workbook, so the suite does not need openpyxl.
sys.modules.setdefault("openpyxl", types.ModuleType("openpyxl"))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import sync_econ as econ  # noqa: E402

failed = 0
passed = 0


def ok(name: str, cond: bool, detail="") -> None:
    global failed, passed
    print(f"{'PASS' if cond else 'FAIL'}  {name}" + ("" if cond else f"\n      {detail}"))
    failed += 0 if cond else 1
    passed += 1 if cond else 0


HEADER = "Date,1 Mo,1.5 Month,2 Mo,3 Mo,4 Mo,6 Mo,1 Yr,2 Yr\n"
DEC = HEADER + "12/31/2026,3.61,3.60,3.59,3.55,3.52,3.47,3.40,3.38\n12/30/2026,3.62,3.61,3.60,3.56,3.53,3.48,3.41,3.39\n"
NEW_YEAR = datetime(2027, 1, 1, 15, 0, tzinfo=timezone.utc)


def stub(files: dict):
    asked = []

    def fetch(url: str) -> bytes:
        year = int(url.split("daily-treasury-rates.csv/")[1][:4])
        asked.append(year)
        body = files.get(year)
        if isinstance(body, Exception):
            raise body
        return (body if body is not None else HEADER).encode("utf-8")
    return fetch, asked


got = econ.parse_bills(DEC)
ok("the newest row is read", got and got["asOf"] == "12/31/2026" and got["m3"] == 3.55 and got["y1"] == 3.40, got)
ok("a file with a header and no rows reads as nothing", econ.parse_bills(HEADER) is None)

fetch, asked = stub({2027: HEADER, 2026: DEC})
with redirect_stdout(io.StringIO()):
    got = econ.short_treasuries(NEW_YEAR, fetch)
ok("1 January: the new year's empty file falls back to December's curve", got and got["asOf"] == "12/31/2026", got)
ok("...asking this year first, then the one before", asked == [2027, 2026], asked)

fetch, asked = stub({2027: HEADER + "01/04/2027,3.58,3.57,3.56,3.52,3.50,3.45,3.38,3.36\n", 2026: DEC})
with redirect_stdout(io.StringIO()):
    got = econ.short_treasuries(datetime(2027, 1, 5, tzinfo=timezone.utc), fetch)
ok("once the new year has a row, it is read and last year is not asked", got["asOf"] == "01/04/2027" and asked == [2027], (got, asked))

fetch, asked = stub({2027: RuntimeError("HTTP 503"), 2026: DEC})
with redirect_stdout(io.StringIO()):
    got = econ.short_treasuries(NEW_YEAR, fetch)
ok("a current-year file that will not load also falls back", got and got["asOf"] == "12/31/2026", got)

fetch, _ = stub({2027: RuntimeError("HTTP 503"), 2026: RuntimeError("HTTP 503")})
with redirect_stdout(io.StringIO()):
    got = econ.short_treasuries(NEW_YEAR, fetch)
ok("both years failing reads as nothing", got is None, got)

published = {"treasuryBills": {"m1": 3.6, "m3": 3.55, "asOf": "12/30/2026", "source": {}}}
carried = econ.carry_bills(None, published)
ok("nothing read: the published bills are carried, dated and marked", carried and carried["asOf"] == "12/30/2026" and carried["carried"] is True, carried)
ok("a fresh reading always wins over the published one", econ.carry_bills({"m3": 3.5, "asOf": "01/04/2027"}, published)["asOf"] == "01/04/2027")
ok("a published null is not carried as bills", econ.carry_bills(None, {"treasuryBills": None}) is None)
ok("no published file carries nothing", econ.carry_bills(None, None) is None)

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
