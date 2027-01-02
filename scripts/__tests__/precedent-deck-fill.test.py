#!/usr/bin/env python3
"""
A pre-2020 take-private row takes its buyers, advisers and fee-table value
from the board-book index, and nothing else, and only where it has none.

    python3 scripts/__tests__/precedent-deck-fill.test.py

WHY THIS EXISTS
---------------
The form index reads a pre-2020 Schedule 13E-3 for its price and premiums, not
its filer list, so those rows carry no buyer group and no advisers. As the
board-book index reaches back to 2010 it reads the same statements' headers
and exhibits, under the same accession. takeprivates.fill_from_index copies
those three fields across without reading the filing again and without adding
a second row for the deal; this holds it to the fields a row lacks, to the
entry that is the row's own filing for the row's own company, and to keeping
the fee-table value apart from any equity or enterprise value.
"""

from __future__ import annotations

import copy
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

from precedent_transactions import takeprivates  # noqa: E402

passed = failed = 0


def eq(name, got, want):
    global passed, failed
    ok = got == want
    print(f"{'PASS' if ok else 'FAIL'}  {name}" + ("" if ok else f" — got {got!r}, want {want!r}"))
    if ok:
        passed += 1
    else:
        failed += 1


DELL = "0001193125-13-134593"
index = [{
    "id": DELL,
    "target": {"name": "DELL INC", "cik": "0000826083"},
    "buyers": ["Michael S. Dell", "Silver Lake Partners III, L.P.", "Denali Holding Inc."],
    "advisers": ["Evercore", "J.P. Morgan"],
    "transactionValue": 20747.0,
}]
row = {"id": DELL, "source": "SC 13E3", "target": {"name": "DELL INC", "cik": "0000826083"}, "equityValue": 24400.0, "buyerType": None}
rows = {DELL: copy.deepcopy(row)}
eq("a row with no buyer group is given the index's", takeprivates.fill_from_index(rows, index), 1)
r = rows[DELL]
eq("the buyers, in the index's order", r["buyers"], index[0]["buyers"])
eq("the advisers", r["advisers"], ["Evercore", "J.P. Morgan"])
eq("the fee-table value goes to dealValue", r["dealValue"], 20747.0)
eq("and never to the equity value", r["equityValue"], 24400.0)
eq("the classification is not guessed from the names here", r["buyerType"], None)
eq("fromDeckIndex names what came from the index", r["fromDeckIndex"], ["advisers", "buyers", "dealValue"])
eq("a second pass changes nothing", (takeprivates.fill_from_index(rows, index), rows[DELL]), (0, r))

own = {DELL: {**copy.deepcopy(row), "buyers": ["Denali Holding Inc."], "dealValue": 24900.0}}
takeprivates.fill_from_index(own, index)
eq("a field the row read for itself stays", (own[DELL]["buyers"], own[DELL]["dealValue"]), (["Denali Holding Inc."], 24900.0))
eq("only the missing field is filled", own[DELL]["fromDeckIndex"], ["advisers"])

other = {DELL: {**copy.deepcopy(row), "target": {"name": "Denali Holding", "cik": "0001571996"}}}
eq("an entry whose target is another company fills nothing", takeprivates.fill_from_index(other, index), 0)
proxy = {DELL: {**copy.deepcopy(row), "source": "DEFM14A"}}
eq("a merger proxy row is not this builder's", takeprivates.fill_from_index(proxy, index), 0)
eq("a deal not on file is left to be read, not invented", takeprivates.fill_from_index({}, index), 0)

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
