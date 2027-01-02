#!/usr/bin/env python3
"""
A merger proxy's buyer type follows the deal's 13E-3 buyer group where that
group names a sponsor fund.

    python3 scripts/__tests__/precedent-group-buyer.test.py

WHY THIS EXISTS
---------------
Dell's 2013 take-private is stored as its merger proxy (DEFM14A), whose buyer
is the merger vehicle, Denali Holding Inc.; read off that name alone it was
classed Strategic. The going-private statement filed for the same deal lists
Michael S. Dell and Silver Lake Partners III, L.P., and the precedent database
already lends that group to the proxy row as `buyers`. parse.group_buyer_type
reads the group, and dedupe moves the row to Financial sponsor, with the
reason, and back again if the group goes.
"""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

from precedent_transactions import parse  # noqa: E402

passed = failed = 0


def eq(name, got, want):
    global passed, failed
    ok = got == want
    print(f"{'PASS' if ok else 'FAIL'}  {name}" + ("" if ok else f" — got {got!r}, want {want!r}"))
    if ok:
        passed += 1
    else:
        failed += 1


eq("the vehicle alone reads as strategic, which is the fault", parse.classify_buyer("Denali Holding Inc."), "Strategic")
eq("Dell's group names a sponsor fund", parse.group_buyer_type(["Michael S. Dell", "Silver Lake Partners III, L.P.", "Denali Holding Inc."]), "Financial sponsor")
eq("a founder and a vehicle alone say nothing more", parse.group_buyer_type(["Michael S. Dell", "Denali Holding Inc."]), None)
eq("an operating company with Partners in a subsidiary's name is not a sponsor", parse.group_buyer_type(["Acme Energy Partners"]), None)
eq("no group, no change", parse.group_buyer_type([]), None)
eq("none, no change", parse.group_buyer_type(None), None)

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
