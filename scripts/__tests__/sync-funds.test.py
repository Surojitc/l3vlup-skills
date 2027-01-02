#!/usr/bin/env python3
"""
The 13F collector's amendment and status rules, offline.

    python3 scripts/__tests__/sync-funds.test.py

WHY THIS EXISTS
---------------
The collector used to read a period's original 13F-HR and apply an amendment
only when it restated the whole table. NEW HOLDINGS amendments, which add lines
the original left out, were counted and dropped. For Invesco that was 101
Nasdaq-100 lines, about $407bn, in each of 2025 Q4 and 2026 Q1, so the 2026 Q2
page read the lines' return as $583bn of buying. Notices (13F-NT) were ignored
too, so Pershing Square, whose holdings moved into its listed parent's report,
looked like a manager whose last book was current.

What is pinned here: how an amendment is applied (appended, summed, or treated
as the whole table it plainly is), the order amendments apply in, that a merged
prior quarter changes what reads as "new", whether a manager is current, behind
a notice, stopped, or overdue, the user agent coming from the environment, and the
honest counts beside the capped lists.

EDGAR is replaced by a stub; nothing here touches the network.
"""

from __future__ import annotations

import importlib.util
import io
import os
import sys
import tempfile
from contextlib import redirect_stdout
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def load(env_ua: str | None = None):
    if env_ua is None:
        os.environ.pop("SEC_USER_AGENT", None)
    else:
        os.environ["SEC_USER_AGENT"] = env_ua
    spec = importlib.util.spec_from_file_location("sync_funds", ROOT / "scripts" / "sync_funds.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


sf = load()
passed = failed = 0


def check(name: str, cond: bool, detail: object = "") -> None:
    global passed, failed
    if cond:
        passed += 1
        print(f"PASS  {name}")
    else:
        failed += 1
        print(f"FAIL  {name}{f' — {detail}' if detail != '' else ''}")


def pos(cusip, value, shares, cls="COM", issuer=None):
    return {"cusip": cusip, "issuer": issuer or cusip, "class": cls, "value": float(value), "shares": shares}


def filing(acc, holdings, *, quarter="2026Q1", period="2026-03-31", filed="2026-05-15"):
    total = sum(p["value"] for p in holdings)
    return {
        "accession": acc, "quarter": quarter, "periodOfReport": period, "filed": filed,
        "form": "13F-HR", "filingUrl": f"https://example/{acc}", "scale": 1.0,
        "aum": round(total / 1e6, 1), "positions": len(holdings),
        "top10Pct": None, "checks": {}, "holdings": sorted(holdings, key=lambda p: -p["value"]),
    }


# ── 1. merge_amendment ───────────────────────────────────────────────────────
base = filing("B", [pos("AAA", 600e6, 100), pos("BBB", 400e6, 50)])

# Invesco shape: lines the original left out, one of them a security already held.
extra = filing("X", [pos("CCC", 300e6, 30), pos("AAA", 60e6, 10)])
merged, mode = sf.merge_amendment(base, extra)
by = {p["cusip"]: p for p in merged["holdings"]}
check("new holdings: mode appended", mode == "appended", mode)
check("new holdings: new CUSIP joins the table", "CCC" in by)
check("new holdings: same CUSIP and class summed (value)", by["AAA"]["value"] == 660e6, by["AAA"])
check("new holdings: same CUSIP and class summed (shares)", by["AAA"]["shares"] == 110, by["AAA"])
check("new holdings: aum recomputed", merged["aum"] == 1360.0, merged["aum"])
check("new holdings: positions recomputed", merged["positions"] == 3, merged["positions"])
check("new holdings: largest first", [p["cusip"] for p in merged["holdings"]] == ["AAA", "BBB", "CCC"])
check("new holdings: top10Pct recomputed", merged["top10Pct"] == 1.0, merged["top10Pct"])
check("new holdings: the original's accession and link stand", merged["accession"] == "B" and merged["filingUrl"].endswith("/B"))
check("new holdings: base not mutated", len(base["holdings"]) == 2 and base["holdings"][0]["value"] == 600e6)

# A call option on a held stock is its own position, not a top-up of the stock.
opt = filing("X2", [pos("AAA", 5e6, 1, cls="COM CALL")])
merged_opt, _ = sf.merge_amendment(base, opt)
check("new holdings: different class stays a separate line",
      sum(1 for p in merged_opt["holdings"] if p["cusip"] == "AAA") == 2)

# First Eagle shape: the whole table again under the NEW HOLDINGS label, slightly larger.
whole = filing("W", [pos("AAA", 610e6, 101), pos("BBB", 400e6, 50), pos("DDD", 10e6, 5)])
got, mode = sf.merge_amendment(base, whole)
check("whole table by size: mode replaced", mode == "replaced", mode)
check("whole table by size: not doubled", got["aum"] == 1020.0, got["aum"])
check("whole table by size: the amendment's lines are the table", {p["cusip"] for p in got["holdings"]} == {"AAA", "BBB", "DDD"})

# Smaller than 90% but mostly the original's lines at identical share counts.
repeat = filing("R", [pos("AAA", 600e6, 100), pos("EEE", 50e6, 5)])
got, mode = sf.merge_amendment(base, repeat)
check("whole table by overlap: mode replaced", mode == "replaced", mode)

# Farallon shape: one late line worth more than the rest of a small original.
big = filing("G", [pos("NEW", 1500e6, 9)])
_, mode = sf.merge_amendment(base, big)
check("a large addition of new securities is still appended", mode == "appended", mode)

# Invesco shape: more shares of names already reported, below the size bar.
sleeve = filing("I", [pos("AAA", 400e6, 70), pos("BBB", 200e6, 20)])
_, mode = sf.merge_amendment(base, sleeve)
check("added shares of held names (different counts) are appended", mode == "appended", mode)

# A corrected whole table: same securities, revised share counts, full size.
corrected = filing("C", [pos("AAA", 640e6, 105), pos("BBB", 410e6, 51)])
_, mode = sf.merge_amendment(base, corrected)
check("a corrected whole table (same names, full size) is replaced", mode == "replaced", mode)

# An addition the size of a modest slice is an addition.
small = filing("S", [pos("FFF", 100e6, 10)])
_, mode = sf.merge_amendment(base, small)
check("a modest addition is appended", mode == "appended", mode)

# ── 2. build_manager: order of amendments, and the diff afterwards ──────────
def sub_of(rows, notices=()):
    forms, dates, filed, acc = [], [], [], []
    for form, period, fdate, a in list(rows) + list(notices):
        forms.append(form); dates.append(period); filed.append(fdate); acc.append(a)
    return {"name": "TEST CAPITAL", "addresses": {"business": {"stateOrCountry": "NY"}},
            "filings": {"recent": {"form": forms, "reportDate": dates, "filingDate": filed, "accessionNumber": acc}}}


def run_build(sub, tables, covers, notices_meta=None, today="2026-10-08"):
    """build_manager with read_filing, read_cover and read_notice stubbed."""
    def fake_read_filing(cik, f, use_cache=True):
        t = tables.get(f["accession"])
        if t is None:
            return None
        return filing(f["accession"], [dict(p) for p in t],
                      quarter=f["quarter"], period=f["periodOfReport"], filed=f["filed"])
    sf.read_filing = fake_read_filing
    sf.read_cover = lambda cik, acc, use_cache=True: covers.get(acc, {})
    sf.read_notice = lambda cik, acc, use_cache=True: (notices_meta or {}).get(acc, {})
    stats = {k: 0 for k in ("fetched", "cached", "filingErrors", "filingsEmpty", "amendmentsSkipped",
                            "amendmentsApplied", "amendmentsTreatedAsRestated", "tickerTried", "tickerHit")}
    stats.update({"totalMismatch": [], "failed": [], "notCurrent": []})
    with redirect_stdout(io.StringIO()):
        m = sf.build_manager({"name": "Test Capital"}, "0000000001", sub, 8,
                             use_cache=False, tickers={}, stats=stats, today=today)
    return m, stats


# EA shape: a position disclosed late for Q1 by amendment is held, not new, in Q2.
sub = sub_of([
    ("13F-HR", "2026-06-30", "2026-08-14", "Q2"),
    ("13F-HR/A", "2026-03-31", "2026-06-20", "Q1A"),
    ("13F-HR", "2026-03-31", "2026-05-15", "Q1"),
])
tables = {
    "Q2": [pos("AAA", 600e6, 100), pos("EA0", 1620e6, 9)],
    "Q1": [pos("AAA", 600e6, 100), pos("BBB", 400e6, 50)],
    "Q1A": [pos("EA0", 1520e6, 9)],
}
covers = {"Q1A": {"amendmentType": "NEW HOLDINGS"}}
m, stats = run_build(sub, tables, covers)
hold = {h["cusip"]: h for h in m["latest"]["holdings"]}
check("diff: a line added by last quarter's amendment is not 'new'", hold["EA0"]["action"] == "held", hold["EA0"]["action"])
check("diff: prevShares comes from the amended prior quarter", hold["EA0"]["prevShares"] == 9)
q1 = next(h for h in m["history"] if h["quarter"] == "2026Q1")
check("history: amended quarter's aum includes the added lines", q1["aum"] == 2520.0, q1["aum"])
check("history: amendedBy recorded", q1.get("amendedBy") == [{"accession": "Q1A", "filed": "2026-06-20", "mode": "appended"}], q1.get("amendedBy"))
check("stats: amendment counted as applied", stats["amendmentsApplied"] == 1 and stats["amendmentsSkipped"] == 0, stats)
check("exits: BBB left, counted in exitedTotal", m["latest"]["exitedTotal"] == 1 and len(m["latest"]["exited"]) == 1)

# Same-day RESTATEMENT and NEW HOLDINGS, and NEW HOLDINGS followed by a later RESTATEMENT.
sub = sub_of([
    ("13F-HR/A", "2026-06-30", "2026-09-01", "R2"),
    ("13F-HR/A", "2026-06-30", "2026-08-20", "N2"),
    ("13F-HR/A", "2026-06-30", "2026-08-20", "N1"),
    ("13F-HR", "2026-06-30", "2026-08-14", "O"),
])
tables = {
    "O": [pos("AAA", 100e6, 10)],
    "R1": [pos("AAA", 120e6, 12)],
    "N1": [pos("AAA", 120e6, 12)],
    "N2": [pos("ZZZ", 5e6, 1)],
    "R2": [pos("AAA", 130e6, 13), pos("ZZZ", 5e6, 1)],
}
# Same filing day: EDGAR's accession sequence decides; N1 (restatement) precedes N2.
covers = {"R1": {"amendmentType": "RESTATEMENT"}, "N1": {"amendmentType": "RESTATEMENT"},
          "N2": {"amendmentType": "NEW HOLDINGS"}, "R2": {"amendmentType": "RESTATEMENT"}}
m, _ = run_build(sub, tables, covers, today="2026-09-10")
check("a later restatement replaces the table and the additions before it",
      m["latest"]["aum"] == 135.0 and m["latest"]["positions"] == 2 and "amendedBy" not in m["latest"], m["latest"])

sub = sub_of([
    ("13F-HR/A", "2026-06-30", "2026-08-20", "N2"),
    ("13F-HR/A", "2026-06-30", "2026-08-20", "N1"),
    ("13F-HR", "2026-06-30", "2026-08-14", "O"),
])
m, _ = run_build(sub, tables, covers, today="2026-09-10")
check("same-day restatement then addition (accession order): both stand",
      m["latest"]["aum"] == 125.0 and m["latest"]["positions"] == 2, m["latest"]["aum"])

# An amendment of an unknown type is still skipped and counted.
sub = sub_of([("13F-HR/A", "2026-06-30", "2026-08-20", "U"), ("13F-HR", "2026-06-30", "2026-08-14", "O")])
m, stats = run_build(sub, {"O": [pos("AAA", 100e6, 10)], "U": [pos("QQQ", 1e6, 1)]}, {"U": {"amendmentType": "SOMETHING ELSE"}}, today="2026-09-10")
check("unknown amendment type: skipped, table unchanged", m["latest"]["positions"] == 1 and stats["amendmentsSkipped"] == 1)

# ── 3. the cap: what the list covers, and the exits it does not print ───────
orig_cap, orig_exit = sf.HOLDINGS_CAP, sf.EXITED_CAP
sf.HOLDINGS_CAP, sf.EXITED_CAP = 2, 1
sub = sub_of([("13F-HR", "2026-06-30", "2026-08-14", "Q2"), ("13F-HR", "2026-03-31", "2026-05-15", "Q1")])
tables = {
    "Q2": [pos("AAA", 50e6, 5), pos("BBB", 30e6, 3), pos("CCC", 20e6, 2)],
    "Q1": [pos("AAA", 50e6, 5), pos("X1", 9e6, 1), pos("X2", 8e6, 1), pos("X3", 7e6, 1)],
}
m, _ = run_build(sub, tables, {})
lat = m["latest"]
check("cap: two rows printed of three", len(lat["holdings"]) == 2 and lat["positions"] == 3)
check("cap: holdingsCapped", lat["holdingsCapped"] is True)
check("cap: holdingsValuePct is the printed share of the book", lat["holdingsValuePct"] == 0.8, lat["holdingsValuePct"])
check("exits: one printed, three counted", len(lat["exited"]) == 1 and lat["exitedTotal"] == 3, lat["exitedTotal"])
sf.HOLDINGS_CAP, sf.EXITED_CAP = orig_cap, orig_exit

# ── 4. filer_status ──────────────────────────────────────────────────────────
check("due period: 8 Oct 2026 owes Q2 2026", sf.latest_due_period("2026-10-08") == "2026-06-30")
check("due period: 15 Aug 2026 still inside grace for Q2", sf.latest_due_period("2026-08-15") == "2026-03-31")
check("due period: 1 Mar 2026 owes Q4 2025", sf.latest_due_period("2026-03-01") == "2025-12-31")
check("status: current", sf.filer_status("2026-06-30", [], "2026-10-08") == {"status": "current"})
check("status: overdue a quarter", sf.filer_status("2026-03-31", [], "2026-10-08") == {"status": "overdue", "period": "2026Q2"})
nt = [{"form": "13F-NT", "periodOfReport": "2026-06-30", "quarter": "2026Q2", "filed": "2026-08-14",
       "reportedBy": {"cik": "0002026053", "name": "PERSHING SQUARE INC.", "fileNumber": "028-25746"}}]
st = sf.filer_status("2026-03-31", nt, "2026-10-08")
check("status: notice names who reports the holdings",
      st["status"] == "notice" and st["period"] == "2026Q2" and st["reportedBy"]["cik"] == "0002026053", st)
old_nt = [dict(nt[0], periodOfReport="2025-12-31", quarter="2025Q4")]
check("status: an old notice before the latest report does not count",
      sf.filer_status("2026-06-30", old_nt, "2026-10-08") == {"status": "current"})

# A manager an editor has found stopped filing (Scion, Eisler, Tybourne after Q3 2025)
# reads as stopped, not overdue, and says why; nothing else about the rule moves.
stop = {"since": "2025-12-31", "reason": "ceased", "text": "No 13F since Q3 2025.",
        "evidence": "https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0001649339&type=13F"}
st = sf.filer_status("2025-09-30", [], "2026-11-08", stopped=stop)
check("stopped: a manager that stopped filing is told apart from an overdue one",
      st == {"status": "stopped", "period": "2025Q4", "reason": "ceased",
             "text": "No 13F since Q3 2025.", "evidence": stop["evidence"]}, st)
check("stopped: without the record the same manager is overdue",
      sf.filer_status("2025-09-30", [], "2026-11-08") == {"status": "overdue", "period": "2026Q2"})
check("stopped: a later report wins over the record",
      sf.filer_status("2026-06-30", [], "2026-11-08", stopped=stop) == {"status": "current"})
check("stopped: a later report that is itself behind is overdue, not stopped",
      sf.filer_status("2025-12-31", [], "2026-11-08", stopped=stop) == {"status": "overdue", "period": "2026Q2"})
check("stopped: a later notice wins over the record",
      sf.filer_status("2025-09-30", [dict(nt[0])], "2026-11-08", stopped=stop)["status"] == "notice")
check("stopped: a stop not yet due does not fire",
      sf.filer_status("2026-06-30", [], "2026-11-08", stopped=dict(stop, since="2026-09-30")) == {"status": "current"})
check("stopped: a well-formed record has no problems", sf.stopped_problems({"name": "X", "stopped": stop}) == [])
check("stopped: a bad date, reason or evidence is refused",
      len(sf.stopped_problems({"name": "X", "stopped": {"since": "2025-11-30", "reason": "gone",
                                                         "evidence": "https://example.com"}})) == 4)

# A notice, as EDGAR writes it (Pershing Square, 2026 Q2, trimmed).
NT_XML = """<?xml version="1.0" encoding="UTF-8"?>
<edgarSubmission xmlns="http://www.sec.gov/edgar/thirteenffiler" xmlns:ns1="http://www.sec.gov/edgar/common">
  <schemaVersion>X0202</schemaVersion>
  <headerData><submissionType>13F-NT</submissionType></headerData>
  <formData><coverPage>
    <reportCalendarOrQuarter>06-30-2026</reportCalendarOrQuarter>
    <filingManager><name>Pershing Square Capital Management, L.P.</name></filingManager>
    <reportType>13F NOTICE</reportType>
    <otherManagersInfo><otherManager>
      <cik>0002026053</cik><form13FFileNumber>028-25746</form13FFileNumber><name>PERSHING SQUARE INC.</name>
    </otherManager></otherManagersInfo>
  </coverPage></formData>
</edgarSubmission>"""
check("parse_notice: the other manager's CIK, name and file number",
      sf.parse_notice(NT_XML) == {"cik": "0002026053", "name": "PERSHING SQUARE INC.", "fileNumber": "028-25746"},
      sf.parse_notice(NT_XML))
check("parse_notice: a notice naming nobody gives nothing",
      sf.parse_notice(NT_XML.replace("<otherManagersInfo>", "<x>").replace("</otherManagersInfo>", "</x>").replace("otherManager", "y")) == {})

sub = sub_of([("13F-HR", "2026-03-31", "2026-05-15", "Q1")], notices=[("13F-NT", "2026-06-30", "2026-08-14", "NT2")])
m, stats = run_build(sub, {"Q1": [pos("AAA", 1e6, 1)]}, {},
                     notices_meta={"NT2": {"cik": "0002026053", "name": "PERSHING SQUARE INC."}})
check("build: notice status on the manager", m["status"]["status"] == "notice" and m["status"]["reportedBy"]["cik"] == "0002026053", m["status"])
check("build: a notice is not a holdings report (latest stays Q1)", m["latest"]["quarter"] == "2026Q1")
check("build: not-current managers listed in the run", len(stats["notCurrent"]) == 1)
check("filings_13f ignores notices", all(f["form"].startswith("13F-HR") for f in sf.filings_13f(sub)))

# ── 5. real shapes ───────────────────────────────────────────────────────────
# Every NEW HOLDINGS amendment for periods 2024 Q2 to 2026 Q2 across the 26
# managers that filed any 13F-HR/A (81 filings) was measured against the table
# it amends: extra/base value, the share of its value on lines the base carries
# at identical share counts, and the share on securities the base holds. The
# two populations are far apart: 79 genuine additions with 0% identical-share
# overlap (77 of them on securities the base did not hold at all, at most 16.6%
# of the base), and 2 whole tables at 90% and 99% identical. The cases below
# rebuild those shapes with synthetic CUSIPs and the real line counts, ratios
# and totals, so a change to the thresholds that would flip a real filing fails
# here first.

def book(prefix, n, total, *, shares=1000, cls="COM"):
    """n positions summing to total dollars, descending, distinct CUSIPs."""
    weights = [n - i for i in range(n)]
    s = sum(weights)
    return [pos(f"{prefix}{i:05d}", total * w / s, shares + i, cls=cls) for i, w in enumerate(weights)]


def scaled(rows, total):
    s = sum(p["value"] for p in rows)
    return [dict(p, value=p["value"] * total / s) for p in rows]


# ValueAct 2024 Q3 (0001418812-24-000022): base 10 positions, $3,935.7m; the
# "NEW HOLDINGS" amendment is 11 lines, $4,374.0m (111% of the base), 89.98% of
# its value on the base's lines at identical shares, plus one new name.
va_base = book("VA", 10, 3935.7e6)
va_same = scaled([dict(p) for p in va_base], 0.8998 * 4374.0e6)
va_extra = va_same + [pos("VANEW0001", 0.1002 * 4374.0e6, 777)]
got, mode = sf.merge_amendment(filing("VA0", va_base), filing("VA1", va_extra))
check("ValueAct shape (11 lines, 111%, 90% identical shares): replaced", mode == "replaced", mode)
check("ValueAct shape: aum is the amendment's $4,374.0m, not $8,309.7m", got["aum"] == 4374.0, got["aum"])
check("ValueAct shape: positions are the amendment's 11", got["positions"] == 11, got["positions"])

# First Eagle 2026 Q2 (0001325447-26-000033): base 424 positions, $59,922.9m;
# amendment 616 lines aggregating to 425 positions, $60,751.0m (101.4%), 98.64%
# of its value at identical shares.
fe_base = book("FE", 424, 59922.9e6)
fe_same = scaled([dict(p) for p in fe_base], 0.9864 * 60751.0e6)
fe_extra = fe_same + [pos("FENEW0001", 0.0136 * 60751.0e6, 555)]
got, mode = sf.merge_amendment(filing("FE0", fe_base), filing("FE1", fe_extra))
check("First Eagle shape (425 positions, 101%, 99% identical shares): replaced", mode == "replaced", mode)
check("First Eagle shape: aum $60,751.0m, not doubled", got["aum"] == 60751.0, got["aum"])
check("First Eagle shape: the original's accession stands on the record", got["accession"] == "FE0")

# Invesco 2025 Q4 (0000914208-26-000214): base 3,745 positions, $652,195.1m;
# 101 lines, $407,450.4m (62.5%), every CUSIP already in the base (other
# sleeves), not one at the base's share count. Re-summed independently from
# the information tables and from SEC's bulk data set: $1,059.6bn.
iv_base = book("IV", 3745, 652195.1e6)
iv_extra = scaled([dict(p, shares=p["shares"] * 3) for p in iv_base[:101]], 407450.4e6)
got, mode = sf.merge_amendment(filing("IV0", iv_base), filing("IV1", iv_extra))
check("Invesco shape (101 lines, 62.5%, all known, none identical): appended", mode == "appended", mode)
check("Invesco shape: aum $1,059,645.5m", got["aum"] == 1059645.5, got["aum"])
check("Invesco shape: positions unchanged at 3,745 (lines summed into held names)", got["positions"] == 3745, got["positions"])
# 2026 Q1 (0000914208-26-000216): $653,293.9m + $370,669.4m (56.7%).
iv1 = book("IV", 3739, 653293.9e6)
got, mode = sf.merge_amendment(filing("IQ0", iv1), filing("IQ1", scaled([dict(p, shares=p["shares"] * 3) for p in iv1[:101]], 370669.4e6)))
check("Invesco 2026 Q1 shape: appended, aum $1,023,963.3m", mode == "appended" and abs(got["aum"] - 1023963.3) <= 0.1, (mode, got["aum"]))

# The size rule's edge, on the Invesco shape. A sleeve addition of 101 lines
# against 3,745 is never a whole table, however large: the line-count guard
# keeps it appended even at 90% and 150% of the base's value, where size and
# known-security overlap alone would have dropped the original.
_, mode = sf.merge_amendment(filing("E0", iv_base), filing("E1", scaled(iv_extra, 0.89 * 652195.1e6)))
check("size edge: all-known addition at 89% of the base is appended", mode == "appended", mode)
_, mode = sf.merge_amendment(filing("E0", iv_base), filing("E2", scaled(iv_extra, 0.90 * 652195.1e6)))
check("size edge: a 101-line addition at 90% of a 3,745-line base stays appended", mode == "appended", mode)
_, mode = sf.merge_amendment(filing("E0", iv_base), filing("E3", scaled(iv_extra, 1.5 * 652195.1e6)))
check("size edge: a 101-line addition at 150% of the base stays appended", mode == "appended", mode)

# The identical-share rule's edge: exactly half is not "more than half".
half = [pos("AAA", 500e6, 100), pos("HNEW", 500e6, 7)]
_, mode = sf.merge_amendment(base, filing("H1", half))
check("identical-share edge: 50% identical is appended", mode == "appended", mode)
_, mode = sf.merge_amendment(base, filing("H2", [pos("AAA", 510e6, 100), pos("HNEW", 490e6, 7)]))
check("identical-share edge: 51% identical is replaced", mode == "replaced", mode)

# Davidson Kempner 2025 Q1 (0001595082-25-000075), the largest genuine
# addition by ratio: base 190 positions, $4,861.6m; 5 new names, $804.8m (16.6%).
dk_base = book("DK", 190, 4861.6e6)
got, mode = sf.merge_amendment(filing("DK0", dk_base), filing("DK1", book("DKN", 5, 804.8e6)))
check("Davidson Kempner shape (5 new names, 16.6%): appended, $5,666.4m, 195 positions",
      mode == "appended" and got["aum"] == 5666.4 and got["positions"] == 195, (mode, got["aum"], got["positions"]))

# Farallon 2025 Q1 (0000908834-25-000247): base 135 positions, $17,935.8m;
# 7 new names, $2,225.8m (12.4%). And 2026 Q1 (0000908834-26-000434): one line,
# $1,522.9m (8.7% of $17,542.7m), confidential treatment expired.
got, mode = sf.merge_amendment(filing("FA0", book("FA", 135, 17935.8e6)), filing("FA1", book("FAN", 7, 2225.8e6)))
check("Farallon shape (7 new names, 12.4%): appended, $20,161.6m", mode == "appended" and got["aum"] == 20161.6, (mode, got["aum"]))
got, mode = sf.merge_amendment(filing("FB0", book("FB", 89, 17542.7e6)), filing("FB1", [pos("EAEAEA001", 1522.9e6, 7)]))
check("Farallon shape (1 line, 8.7%): appended, $19,065.6m", mode == "appended" and got["aum"] == 19065.6, (mode, got["aum"]))

# Davidson Kempner 2024 Q4: ten NEW HOLDINGS amendments to one quarter, filed
# from May 2025 to February 2026 (0001595082-25-000038 to -26-000021), each a
# handful of new names on a 189-position, $4,356.0m base. All ten apply, in
# filing order, and the quarter becomes the base plus every declared addition.
dk_amends = [("2025-05-15", 2, 273.2e6), ("2025-05-15", 2, 180.1e6), ("2025-05-15", 1, 21.0e6),
             ("2025-08-14", 1, 31.3e6), ("2025-08-14", 4, 266.2e6), ("2025-08-14", 2, 116.4e6),
             ("2025-11-14", 1, 78.2e6), ("2026-02-17", 1, 530.2e6), ("2026-02-17", 1, 19.8e6),
             ("2026-02-17", 1, 100.0e6)]
rows = [("13F-HR", "2024-12-31", "2025-02-14", "DKQ4")]
tables = {"DKQ4": book("DQ", 189, 4356.0e6)}
covers = {}
for i, (filed, n, v) in enumerate(dk_amends):
    acc = f"DKA{i:02d}"
    rows.append(("13F-HR/A", "2024-12-31", filed, acc))
    tables[acc] = book(f"D{i:02d}N", n, v)
    covers[acc] = {"amendmentType": "NEW HOLDINGS"}
m, stats = run_build(sub_of(rows), tables, covers, today="2025-03-01")
want = round((4356.0e6 + sum(v for _, _, v in dk_amends)) / 1e6, 1)
check("ten amendments to one quarter: all appended", stats["amendmentsApplied"] == 10 and len(m["latest"]["amendedBy"]) == 10, stats)
check("ten amendments to one quarter: aum is the base plus every declared addition ($5,972.4m)",
      m["latest"]["aum"] == want == 5972.4, (m["latest"]["aum"], want))
check("ten amendments to one quarter: 189 + 16 new positions", m["latest"]["positions"] == 205, m["latest"]["positions"])
check("ten amendments to one quarter: applied in filing order",
      [a["filed"] for a in m["latest"]["amendedBy"]] == sorted(a["filed"] for a in m["latest"]["amendedBy"]))

# ── 6. one manager, several filers ──────────────────────────────────────────
# Pershing Square's 2026 Q2 book is in its listed parent's report; the parent also
# filed a one-line report of its own for Q1, which must not displace the manager's.
def run_multi(sources, tables, notices_meta=None, today="2026-10-08", entry=None, covers=None):
    seen_ciks = []
    def fake_read_filing(cik, f, use_cache=True):
        seen_ciks.append((cik, f["accession"]))
        t = tables.get(f["accession"])
        if t is None:
            return None
        return filing(f["accession"], [dict(p) for p in t],
                      quarter=f["quarter"], period=f["periodOfReport"], filed=f["filed"])
    sf.read_filing = fake_read_filing
    sf.read_cover = lambda cik, acc, use_cache=True: (covers or {}).get(acc, {})
    sf.read_notice = lambda cik, acc, use_cache=True: (notices_meta or {}).get(acc, {})
    stats = {k: 0 for k in ("fetched", "cached", "filingErrors", "filingsEmpty", "amendmentsSkipped",
                            "amendmentsApplied", "amendmentsTreatedAsRestated", "tickerTried", "tickerHit")}
    stats.update({"totalMismatch": [], "failed": [], "notCurrent": [], "filerChanges": []})
    e = entry or {"name": "Pershing Square Capital Management LP", "id": "pershing-square-capital-management"}
    with redirect_stdout(io.StringIO()):
        m = sf.build_manager(e, sources[-1][0]["cik"], sources[-1][1], 8, use_cache=False,
                             tickers={}, stats=stats, today=today, sources=sources)
    return m, stats, seen_ciks


old_cik, new_cik = "0001336528", "0002026053"
pscm = {"cik": old_cik, "edgarName": "Pershing Square Capital Management, L.P.", "to": "2026-03-31"}
psi = {"cik": new_cik, "edgarName": "PERSHING SQUARE INC.", "from": "2026-06-30", "check": "compared"}
old_sub = sub_of(
    [("13F-HR", "2026-03-31", "2026-05-15", "O-Q1"), ("13F-HR", "2025-12-31", "2026-02-17", "O-Q4")],
    notices=[("13F-NT", "2026-06-30", "2026-08-14", "O-NT")],
)
new_sub = sub_of([
    ("13F-HR", "2026-06-30", "2026-08-14", "N-Q2"),
    ("13F-HR", "2026-03-31", "2026-05-15", "N-Q1"),   # the parent's own one-line report
    ("13F-HR", "2025-12-31", "2026-02-17", "N-Q4"),
])
tables = {
    "O-Q4": [pos("HLT", 2000e6, 20), pos("CMG", 1000e6, 10)],
    "O-Q1": [pos("HLT", 2100e6, 20), pos("CMG", 900e6, 9), pos("UBER", 500e6, 5)],
    "N-Q1": [pos("HHH", 569e6, 7)],
    "N-Q4": [pos("HHH", 500e6, 7)],
    "N-Q2": [pos("HLT", 2300e6, 22), pos("UBER", 800e6, 8), pos("HHH", 600e6, 7)],
}
m, stats, seen = run_multi([(pscm, old_sub), (psi, new_sub)], tables,
                           covers={"N-Q2": {"otherManagers": ["Pershing Square Capital Management, L.P.",
                                                              "Pershing Square HHH Holdings, LLC"]}})
qs = [(h["quarter"], h["cik"], h["accession"]) for h in m["history"]]
check("identity: one manager across the filer change (three quarters, one row)",
      [q for q, _, _ in qs] == ["2026Q2", "2026Q1", "2025Q4"], qs)
check("identity: each quarter keeps the CIK and accession that actually filed it",
      qs == [("2026Q2", new_cik, "N-Q2"), ("2026Q1", old_cik, "O-Q1"), ("2025Q4", old_cik, "O-Q4")], qs)
check("identity: the successor's reports outside its window are never read",
      not any(acc in ("N-Q1", "N-Q4") for _, acc in seen), seen)
check("identity: each filing is read under its own filer's CIK",
      all((c == new_cik) == acc.startswith("N-") for c, acc in seen), seen)
check("identity: the slug is the manager's id, not the filer's", m["slug"] == "pershing-square-capital-management")
check("identity: the row's CIK is the filer reporting now", m["cik"] == new_cik)
check("identity: status is current once the successor reports", m["status"] == {"status": "current"}, m["status"])
hold = {h["cusip"]: h for h in m["latest"]["holdings"]}
check("identity: the diff runs across the filer change (HLT added)", hold["HLT"]["action"] == "added", hold["HLT"])
check("identity: a security the successor adds is new", hold["HHH"]["action"] == "new", hold["HHH"])
check("identity: an exit is measured against the predecessor's last book",
      [e["cusip"] for e in m["latest"]["exited"]] == ["CMG"] and m["latest"]["exitedTotal"] == 1, m["latest"]["exited"])
check("identity: filers listed with their windows",
      [(f["cik"], f.get("from"), f.get("to")) for f in m["filers"]]
      == [(old_cik, None, "2026-03-31"), (new_cik, "2026-06-30", None)], m.get("filers"))
fc = m["filerChanges"]
check("identity: the change is recorded with the book's ratio",
      fc == [{"quarter": "2026Q2", "fromCik": old_cik, "toCik": new_cik, "aumRatio": round(3700 / 3500, 3), "checked": True,
              "includedManagers": ["Pershing Square Capital Management, L.P.", "Pershing Square HHH Holdings, LLC"]}], fc)

# The successor's cover names the other managers its report includes.
cover_xml = """<edgarSubmission xmlns="http://www.sec.gov/edgar/thirteenffiler">
  <schemaVersion>X0202</schemaVersion>
  <formData>
    <coverPage><filingManager><name>PERSHING SQUARE INC.</name></filingManager></coverPage>
    <summaryPage>
      <otherIncludedManagersCount>2</otherIncludedManagersCount>
      <tableEntryTotal>15</tableEntryTotal><tableValueTotal>19465692772</tableValueTotal>
      <otherManagers2Info>
        <otherManager2><sequenceNumber>1</sequenceNumber>
          <otherManager><form13FFileNumber>028-11694</form13FFileNumber><name>Pershing Square Capital Management, L.P.</name></otherManager>
        </otherManager2>
        <otherManager2><sequenceNumber>2</sequenceNumber>
          <otherManager><name>Pershing Square HHH Holdings, LLC</name></otherManager>
        </otherManager2>
      </otherManagers2Info>
    </summaryPage>
  </formData>
</edgarSubmission>"""
cov = sf.parse_primary(cover_xml)
check("cover: the other managers a report includes are read",
      cov["otherManagers"] == ["Pershing Square Capital Management, L.P.", "Pershing Square HHH Holdings, LLC"], cov)
check("cover: a report with none says so", sf.parse_primary(cover_xml.replace("otherManager>", "x>"))["otherManagers"] == [])

# Before the successor has filed, the predecessor's notice still dates the page.
m2, _, _ = run_multi([(pscm, old_sub), (psi, sub_of([]))], tables,
                     notices_meta={"O-NT": {"cik": new_cik, "name": "PERSHING SQUARE INC."}})
check("identity: no successor report yet, the notice stands",
      m2["status"].get("status") == "notice" and m2["latest"]["quarter"] == "2026Q1", m2["status"])

# A successor whose book is a different size, not confirmed by an editor, is flagged.
big = dict(psi); big.pop("check")
tables_big = dict(tables, **{"N-Q2": [pos("HLT", 9000e6, 90)]})
_, stats3, _ = run_multi([(pscm, old_sub), (big, new_sub)], tables_big)
check("identity: an unchecked successor with a different-sized book is flagged",
      any("UNCHECKED" in s for s in stats3["filerChanges"]), stats3["filerChanges"])

# A stop record contradicted by a later report reads as the filings do, and says so.
m_stop, stats_stop, _ = run_multi([(pscm, old_sub), (psi, new_sub)], tables, today="2026-11-08",
                                  entry={"name": "Pershing Square Capital Management LP",
                                         "id": "pershing-square-capital-management",
                                         "stopped": {"since": "2026-03-31", "reason": "ceased",
                                                     "text": "x", "evidence": "https://www.sec.gov/x"}})
check("stopped: build_manager ignores a record a later report contradicts",
      m_stop["status"] == {"status": "current"}, m_stop["status"])
check("stopped: and asks for the record to be removed",
      any("remove `stopped`" in s_ for s_ in stats_stop["notCurrent"]), stats_stop["notCurrent"])
quiet_sub = sub_of([("13F-HR", "2026-03-31", "2026-05-15", "O-Q1"), ("13F-HR", "2025-12-31", "2026-02-17", "O-Q4")])
m_stop2, _, _ = run_multi([({"cik": old_cik}, quiet_sub)], tables, today="2026-11-08",
                          entry={"name": "Scion Asset Management LLC", "id": "scion-asset-management",
                                 "stopped": {"since": "2026-06-30", "reason": "ceased",
                                             "text": "x", "evidence": "https://www.sec.gov/x"}})
check("stopped: build_manager writes status stopped from the universe entry",
      m_stop2["status"] == {"status": "stopped", "period": "2026Q2", "reason": "ceased",
                            "text": "x", "evidence": "https://www.sec.gov/x"}, m_stop2["status"])

# A bare cik is one filer for all time, exactly as before.
plain = sf.entry_filers({"name": "X", "cik": "914208"})
check("filers: a bare cik is one open filer", plain == [{"cik": "0000914208"}], plain)
check("filers: windows are inclusive of their end dates",
      sf.in_window(pscm, "2026-03-31") and not sf.in_window(pscm, "2026-06-30")
      and sf.in_window(psi, "2026-06-30") and not sf.in_window(psi, "2026-03-31"))
check("filers: overlapping windows are refused",
      sf.filer_problems({"name": "X", "filers": [{"cik": "1", "to": "2026-06-30"}, {"cik": "2", "from": "2026-06-30"}]}) != [])
check("filers: an open predecessor is refused",
      sf.filer_problems({"name": "X", "filers": [{"cik": "1"}, {"cik": "2", "from": "2026-06-30"}]}) != [])

# The real universe: every id unique and fixed, every filer list consistent.
import json as _json
uni = _json.loads((ROOT / "data" / "funds.universe.json").read_text())
ids = [m_["id"] for m_ in uni["managers"]]
check("universe: every manager has an id", all(ids) and len(ids) == len(uni["managers"]))
check("universe: ids are unique", len(set(ids)) == len(ids))
check("universe: no filer list is inconsistent",
      [p_ for m_ in uni["managers"] for p_ in sf.filer_problems(m_)] == [])
check("universe: an entry's cik is its current filer",
      all(m_["cik"] == sf.entry_filers(m_)[-1]["cik"] for m_ in uni["managers"] if m_.get("filers")))
multi = {m_["id"] for m_ in uni["managers"] if m_.get("filers")}
check("universe: Pershing, Janus, Caxton, Eisler and Elliott carry their filers",
      {"pershing-square-capital-management", "janus-henderson-group", "caxton-associates",
       "eisler-capital-management", "elliott-investment-management"} <= multi, multi)
check("universe: every editor's note names its quarter, its text and its evidence",
      all(n.get("quarter") and n.get("text") and n.get("evidence")
          for m_ in uni["managers"] for n in m_.get("notes", [])))
check("universe: a successor that changed reporting entity carries evidence",
      all(f.get("evidence") for m_ in uni["managers"] for f in sf.entry_filers(m_)[1:]))
check("universe: every stop record is well formed",
      [p_ for m_ in uni["managers"] for p_ in sf.stopped_problems(m_)] == [])
stopped_ids = {m_["id"] for m_ in uni["managers"] if m_.get("stopped")}
check("universe: Eisler, Scion and Tybourne carry their stop records",
      {"eisler-capital-management", "scion-asset-management", "tybourne-capital-management-hk"} <= stopped_ids,
      stopped_ids)

# ── 6b. a failed read is not a quiet quarter (January 2027) ────────────────
sub = sub_of([
    ("13F-HR", "2026-06-30", "2026-08-14", "L2"),
    ("13F-HR", "2026-03-31", "2026-05-15", "L1"),
])
good = {"L2": [pos("AAA", 600e6, 100)], "L1": [pos("AAA", 500e6, 90)]}


def build_with(read):
    sf.read_filing = read
    sf.read_cover = lambda cik, acc, use_cache=True: {}
    sf.read_notice = lambda cik, acc, use_cache=True: {}
    stats = {k: 0 for k in ("fetched", "cached", "filingErrors", "filingsEmpty", "amendmentsSkipped",
                            "amendmentsApplied", "amendmentsTreatedAsRestated", "tickerTried", "tickerHit")}
    stats.update({"totalMismatch": [], "failed": [], "notCurrent": []})
    with redirect_stdout(io.StringIO()):
        return sf.build_manager({"name": "Test Capital"}, "0000000001", sub, 8,
                                use_cache=False, tickers={}, stats=stats, today="2026-10-08")


def timeout_on(acc):
    def read(cik, f, use_cache=True):
        if f["accession"] == acc:
            raise RuntimeError("https://www.sec.gov/... failed after 4 attempts: timed out")
        return filing(f["accession"], [dict(p) for p in good[f["accession"]]],
                      quarter=f["quarter"], period=f["periodOfReport"], filed=f["filed"])
    return read


try:
    build_with(timeout_on("L2"))
    check("a latest quarter EDGAR would not serve fails the manager", False, "built from the older quarter")
except RuntimeError as e:
    check("a latest quarter EDGAR would not serve fails the manager", "could not be read" in str(e), e)
m = build_with(timeout_on("L1"))
check("an older quarter that fails costs only that quarter",
      m["latest"]["quarter"] == "2026Q2" and [h["quarter"] for h in m["history"]] == ["2026Q2"], m["history"])
check("...and nothing is read as an exit against the missing quarter", m["latest"]["exitedTotal"] == 0)


def empty_latest(cik, f, use_cache=True):
    if f["accession"] == "L2":
        return None  # a filing with no table: the filer's own report, not a failure
    return filing(f["accession"], [dict(p) for p in good[f["accession"]]],
                  quarter=f["quarter"], period=f["periodOfReport"], filed=f["filed"])


check("a latest filing with no table is not treated as a failure", build_with(empty_latest) is not None)

prev_doc = {"managers": [{"slug": "alpha", "latest": {"quarter": "2026Q2"}}, {"slug": "beta", "latest": {"quarter": "2026Q2"}},
                         {"slug": "gone", "latest": {"quarter": "2026Q1"}}]}
rows, carried = sf.carry_failed([{"slug": "alpha", "latest": {"quarter": "2026Q3"}}],
                                [{"id": "beta", "name": "Beta"}, {"id": "new-one", "name": "New"}], prev_doc)
check("carry: a manager that failed keeps its published row", [r["slug"] for r in rows] == ["alpha", "beta"] and carried == ["beta"], rows)
check("carry: a manager read this run is not replaced by its old row", rows[0]["latest"]["quarter"] == "2026Q3")
check("carry: a manager never published has nothing to carry", "new-one" not in carried)
check("carry: a manager no longer in the universe is not carried", "gone" not in [r["slug"] for r in rows])
rows, carried = sf.carry_failed([], [{"name": "Beta"}], {"managers": [{"slug": "beta"}]})
check("carry: matched by the slug the collector would give the entry", carried == ["beta"], carried)
check("carry: no previous file carries nothing", sf.carry_failed([], [{"id": "beta"}], None) == ([], []))

# An amendment that fails is named, not silently dropped from the reading.
sub = sub_of([
    ("13F-HR/A", "2026-06-30", "2026-09-01", "UA"),
    ("13F-HR", "2026-06-30", "2026-08-14", "UO"),
])


def amendment_times_out(cik, f, use_cache=True):
    if f["accession"] == "UA":
        raise RuntimeError("timed out")
    return filing(f["accession"], [pos("AAA", 100e6, 10)], quarter=f["quarter"], period=f["periodOfReport"], filed=f["filed"])


sf.read_filing = amendment_times_out
sf.read_cover = lambda cik, acc, use_cache=True: {"amendmentType": "NEW HOLDINGS"} if acc == "UA" else {}
st = {k: 0 for k in ("fetched", "cached", "filingErrors", "filingsEmpty", "amendmentsSkipped",
                     "amendmentsApplied", "amendmentsTreatedAsRestated", "tickerTried", "tickerHit")}
st.update({"totalMismatch": [], "failed": [], "notCurrent": []})
with redirect_stdout(io.StringIO()):
    fs = sf.quarter_filings([({"cik": "0000000001"}, sub)])
    planned = sf.plan_quarters(fs, use_cache=False, stats=st)
    got = sf.read_quarter({"name": "T"}, planned[0], use_cache=False, stats=st)
check("unread amendment: the quarter is still read from its original", got is not None and got["accession"] == "UO", got and got.get("accession"))
check("unread amendment: and names the amendment it could not read", got.get("unread") == ["UA"], got.get("unread"))
check("unread amendment: the signature it was read from leaves it out",
      sf.read_signature(planned[0], got) == ["UO"] and sf.quarter_signature(planned[0]) == ["UO", "UA"],
      (sf.read_signature(planned[0], got), sf.quarter_signature(planned[0])))

# ── 7. the user agent ────────────────────────────────────────────────────────
check("user agent: fallback contact without the environment", "contact@l3vlup.com" in sf.UA, sf.UA)
sf_env = load("L3VLUP data desk data@example.com")
check("user agent: SEC_USER_AGENT wins", sf_env.UA == "L3VLUP data desk data@example.com", sf_env.UA)
sf_blank = load("   ")
check("user agent: a blank variable falls back", "contact@l3vlup.com" in sf_blank.UA, sf_blank.UA)
os.environ.pop("SEC_USER_AGENT", None)

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
