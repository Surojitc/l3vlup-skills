#!/usr/bin/env python3
"""
Preliminary merger proxies put a deal on the tape weeks before its definitive
proxy, and only recent ones are read.

    python3 scripts/__tests__/precedent-preliminary.test.py

WHY THIS EXISTS
---------------
Until 21 December 2026 a deal reached the precedent database only on its
definitive proxy (DEFM14A or DEFM14C), filed one to three months after the
merger agreement, and the collector ran once a month. A deal signed in
October could first appear in January. The preliminary proxies (PREM14A and
PREM14C) state the same consideration and are filed weeks earlier, so the
form index now carries them, read for the last PRELIM_DAYS only: an older
deal has its definitive proxy on file, and reading every preliminary since
2020 would double the work for nothing.

WHAT THIS SHOWS
---------------
recent_enough lets every definitive proxy and transaction statement through
whatever its age, and a preliminary only inside the window. The form index,
written before the preliminaries were added, reads again the quarters the
window reaches and keeps the older ones from the cache; once rewritten it
names its forms, and a second run reads nothing it need not.
"""

from __future__ import annotations

import json
import sys
import tempfile
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

from precedent_transactions import filings, formindex  # noqa: E402

passed = failed = 0


def eq(name, got, want):
    global passed, failed
    if got == want:
        passed += 1
        print(f"PASS  {name}")
    else:
        failed += 1
        print(f"FAIL  {name}\n      got  {got!r}\n      want {want!r}")


TODAY = date(2026, 12, 21)

# ── the forms ────────────────────────────────────────────────────────────────

eq("the preliminaries are in the form index", all(f in formindex.FORMS for f in formindex.PRELIMINARY), True)
eq("the preliminaries are merger proxies", all(f in filings.MERGER_PROXIES for f in formindex.PRELIMINARY), True)
eq("the definitive proxies are merger proxies", all(f in filings.MERGER_PROXIES for f in ("DEFM14A", "DEFM14C")), True)
eq("a going-private statement is not a merger proxy", "SC 13E3" in filings.MERGER_PROXIES, False)

# ── recent_enough ────────────────────────────────────────────────────────────

eq("a definitive proxy from 2020 is read", formindex.recent_enough({"form": "DEFM14A", "filed": "2020-03-01"}, TODAY), True)
eq("a transaction statement from 2021 is read", formindex.recent_enough({"form": "SC 13E3", "filed": "2021-03-01"}, TODAY), True)
eq("a preliminary filed last month is read", formindex.recent_enough({"form": "PREM14A", "filed": "2026-11-20"}, TODAY), True)
eq("a preliminary information statement inside the window is read", formindex.recent_enough({"form": "PREM14C", "filed": "2026-04-01"}, TODAY), True)
eq("a preliminary on the last day of the window is read", formindex.recent_enough({"form": "PREM14A", "filed": "2026-03-26"}, TODAY), True)
eq("a preliminary the day before is not", formindex.recent_enough({"form": "PREM14A", "filed": "2026-03-25"}, TODAY), False)
eq("a preliminary from 2023 is not", formindex.recent_enough({"form": "PREM14A", "filed": "2023-06-01"}, TODAY), False)
eq("a preliminary with no date is not", formindex.recent_enough({"form": "PREM14A"}, TODAY), False)

# ── the cached form index re-reads the window once ───────────────────────────

reads: list[str] = []


def fake_read(quarter: str) -> list[dict]:
    reads.append(quarter)
    return [{"form": "PREM14A", "filed": formindex.quarter_end(quarter).isoformat(), "accession": f"p-{quarter}", "cik": "1", "company": "X"},
            {"form": "DEFM14A", "filed": formindex.quarter_end(quarter).isoformat(), "accession": f"d-{quarter}", "cik": "1", "company": "X"}]


with tempfile.TemporaryDirectory() as tmp:
    path = Path(tmp) / "merger-index.auto.json"
    formindex.INDEX = path
    formindex.read_quarter = fake_read
    quarters = formindex.quarters(2024, TODAY)
    old = {q: [{"form": "DEFM14A", "filed": formindex.quarter_end(q).isoformat(), "accession": f"d-{q}", "cik": "1", "company": "X"}] for q in quarters}
    read_on = {q: (formindex.quarter_end(q).isoformat() + "+") for q in quarters}
    path.write_text(json.dumps({"readOn": read_on, "quarters": old}))  # an index from before "forms"

    rows = formindex.index(since=2024, today=TODAY)
    # The window opens 270 days back (26 March 2026); quarters ending within a
    # quarter more of it (from 24 December 2025) are read again, so the first
    # quarter holding any preliminary in the window is whole.
    horizon = (TODAY - formindex.timedelta(days=formindex.PRELIM_DAYS + 92)).isoformat()
    window = [q for q in quarters if formindex.quarter_end(q).isoformat() >= horizon]
    eq("the re-read reaches the quarter the window opens in", "2026Q1" in window, True)
    eq("the quarters the window reaches are read again", sorted(reads), sorted(window))
    eq("older quarters come from the cache", "2024Q1" in reads, False)
    eq("the preliminaries from the re-read quarters are on the index", sum(r["form"] == "PREM14A" for r in rows), len(window))
    stored = json.loads(path.read_text())
    eq("the rewritten index names its forms", stored.get("forms"), list(formindex.FORMS))

    reads.clear()
    formindex.index(since=2024, today=TODAY)
    eq("a second run reads only the quarter now running", reads, [f"{TODAY.year}Q4"])

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
