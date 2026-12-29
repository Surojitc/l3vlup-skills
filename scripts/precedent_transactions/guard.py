"""
What a run may not do to the observations already on file.

The database accumulates: a deal read in 2021 is not read again in 2026
unless a reader changes. So a run that fails to read a filing, an EDGAR outage,
or a parser change that drops a figure it used to find, would otherwise
overwrite a good, sourced observation with a worse one, and the publication
gate (which counts rows) would not notice. This module is the line between the
two, applied on every write so that a run cut short leaves a checked file too.

Against the file as it stood when the run began (the baseline):

  - a row that disappears, or that a re-read turns into status "error", is put
    back as it was, and the run logs it for review;
  - a sourced field that goes from a value to nothing is put back, unless the
    reader that owns the field moved forward on that row in this run (a
    premiumReader, financialsReader or offerReader bump: a correction that withdraws a
    figure on purpose, such as an adviser's range read as a premium or an
    EBITDA whose parts were for different twelve months), the row's target
    changed (it was read for the wrong company), or the row was reclassified
    (rejected, duplicate, a different deal type);
  - every change to a sourced field, kept or withdrawn, is recorded on the row
    under `revisions` with the run, the old value, the new one and the cause,
    so a published figure can always be traced back to what it replaced;
  - which company a row is about is recorded too: a change of the target's
    name, and a status the target rule set aside (the buyer's proxy, a
    split-off), each under targetReader when that rule moved on the row, and
    the figures such a row loses are recorded with that cause;
  - the announcement date is watched the same way, because the financials are
    read at it: a date that moves without announcedReader moving (or the
    target or the classification changing) is put back with its basis, and so
    are the financials and their reader, since they were read at the wrong
    date. A date that moves for a reason is recorded, and so is every
    financial figure that moved with it, under the re-dating as the cause.

And once per write, a run-level check: if any sourced field is withdrawn, after
the protection above, from more than MAX_FIELD_LOSS of the rows that carried it
and from at least MIN_LOST rows, the write is refused. The file on
disk stays as the last write that passed, the report goes to the run log and to
a file outside the repository (`$RUNNER_TEMP` or the system temp directory), and
the run stops with GuardRefused. Nothing inside the checkout is written, because
the collect job stages every changed file and a stray report would block the
whole publication rather than just this one.

The thresholds were set against the first run of the merged readers over the
published database (October 2026): one-day premiums lost 48 of 1,724 (2.8%),
EBITDA 27 of 1,978 (1.4%), and three small fields crossed 5% on a handful of
rows (30-day VWAP 18 of 298, 52-week high 3 of 58, LTM EBIT 14 of 163). A share
alone would have refused that run over 3 rows, so a refusal needs both: more
than 5% and at least 25 rows. A reader that loses one figure in ten of any
field carried by 250 rows or more is stopped.
"""

from __future__ import annotations

import copy
import json
import os
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

from .balance import TRADES

#: the most a single field may lose, as a share of the rows that carried it, in one run
MAX_FIELD_LOSS = 0.05
#: and the fewest rows a field must lose before the share is judged at all
MIN_LOST = 25
#: the most revisions kept on one row, newest last
MAX_REVISIONS = 20

#: the figures read from a filing or the company facts, and the reader version that owns each.
#: The acquirer is guarded under acquirerReader, which finalize stamps on every
#: row: a rule that withdraws merger vehicles and sentence fragments ("Inc.",
#: "Holding") moves that version, so its withdrawals stand and are recorded,
#: while a re-read that simply loses the buyer's name is put back.
SOURCED: dict[str, str | None] = {
    "acquirer": "acquirerReader",
    "offerPrice": "offerReader",
    "consideration": "offerReader",
    "offerImplied": "offerReader",
    "adsRatio": "offerReader",
    "offerPerAds": "offerReader",
    "dealValue": None,
    "premium1Day": "premiumReader",
    "premium30DayVwap": "premiumReader",
    "premium52WeekHigh": "premiumReader",
    "unaffectedPriceStated": "premiumReader",
    "unaffectedDate": "premiumReader",
    "premiumPreAnnouncement": "premiumReader",
    "sharesOut": "financialsReader",
    "ltmRevenue": "financialsReader",
    "ltmEbitda": "financialsReader",
    "ltmEbit": "financialsReader",
    "netDebt": "financialsReader",
}

#: the announcement date and what describes it. It is not a figure the guard
#: counts, but the LTM financials are read at it, so a date that moves for no
#: reason would re-read them at the wrong date: TESCO's EBITDA went from $93.5m
#: to -$131.7m on a settlement agreement's date. Owned by announcedReader.
DATE_FIELDS = ("announced", "announcedBasis", "announcedOriginal")
DATE_READER = "announcedReader"
#: what is read at the announcement date, put back with the date
AT_DATE = ("sharesOut", "ltmRevenue", "ltmEbitda", "ltmEbit", "ltmEbitEnd", "netDebt", "ltmPeriodEnd", "ltmRevenueEnd", "ltmEbitdaEnd", "revenueTag", "ltmImpairment", "impairmentTag", "balanceSheetDate", "ebitdaBasis", "netDebtBasis", "netDebtCheck", "netDebtProof", "netDebtWhy", "ltmRevenueWhy", "filedAfterAnnouncement", "sharesBasis", "formsUsed", "financialsReader", "companyFactsMissing")

#: statuses a row can be moved to on purpose by a classification, after which its figures no longer count
SET_ASIDE = ("rejected", "duplicate", "no-consideration")


class GuardRefused(RuntimeError):
    """A write that would withdraw too many sourced figures at once."""


#: one stamp per process, so the repeated writes of a run record one revision per field, not one per write
RUN_AT = datetime.now(timezone.utc).replace(microsecond=0, tzinfo=None).isoformat() + "Z"


def _empty(v) -> bool:
    return v is None or v == "" or v == []


def _advanced(prev: dict, cur: dict, reader: str | None) -> bool:
    return bool(reader) and (cur.get(reader) or 1) > (prev.get(reader) or 1)


def _target(row: dict) -> str:
    return str(((row.get("target") or {}).get("cik")) or "").lstrip("0")


def _reclassified(prev: dict, cur: dict) -> bool:
    return (cur.get("status") in SET_ASIDE and prev.get("status") not in SET_ASIDE) or (cur.get("dealType") != prev.get("dealType"))


#: the rule that says which company a row is about (filings.TARGET_READER)
TARGET_READER = "targetReader"


def _by_target_rule(prev: dict, cur: dict) -> str:
    """' under targetReader 1 to 2' where the target rule moved on this row, else nothing."""
    return f" under {TARGET_READER} {prev.get(TARGET_READER) or 1} to {cur.get(TARGET_READER)}" if _advanced(prev, cur, TARGET_READER) else ""


def _corrected(prev: dict, cur: dict, field: str | None) -> bool:
    """
    Whether an individual reading accounts for this field. An entry answers
    only for the fields it sets, or set before and now gives back: a reworded
    note on Time Warner's entry must not excuse its net debt going missing.
    """
    if (cur.get("verified") or {}) == (prev.get("verified") or {}):
        return False
    return field is None or field in (cur.get("beforeVerified") or {}) or field in (prev.get("beforeVerified") or {})


def _cause(prev: dict, cur: dict, reader: str | None, field: str | None = None) -> str | None:
    """Why a sourced field may have changed on purpose, or None."""
    if _corrected(prev, cur, field) or (cur.get("counterpartOf") and not prev.get("counterpartOf")):
        return "read individually in the filings (data/precedent-verified.curated.json)"
    if _advanced(prev, cur, reader):
        return f"{reader} {prev.get(reader) or 1} to {cur.get(reader)}"
    if _target(prev) != _target(cur):
        return "target re-identified" + _by_target_rule(prev, cur)
    if _reclassified(prev, cur):
        return f"reclassified {prev.get('status')}/{prev.get('dealType')} to {cur.get('status')}/{cur.get('dealType')}" + _by_target_rule(prev, cur)
    return None


def _name(row: dict) -> str | None:
    return (row.get("target") or {}).get("name")


def _revise(row: dict, field: str, before, after, cause: str) -> None:
    revs = [r for r in (row.get("revisions") or []) if not (r.get("run") == RUN_AT and r.get("field") == field)]
    revs.append({"run": RUN_AT, "field": field, "from": before, "to": after, "cause": cause})
    row["revisions"] = revs[-MAX_REVISIONS:]


def settle(prev: dict | None, row: dict) -> None:
    """
    Drop what this run recorded and then undid. finalize() clears an acquirer
    that is the filer itself after protect() has compared the rows, so the
    same change, from nothing to a name that is not kept, was written down on
    every run, and twenty of those push out every real one. Repeats already on
    the row go too, the first kept.
    """
    revs = row.get("revisions")
    if not revs:
        return
    seen, kept = set(), []
    for r in revs:
        if r.get("run") == RUN_AT and prev is not None and r.get("field") in SOURCED and prev.get(r["field"]) == row.get(r["field"]):
            continue
        key = (r.get("field"), str(r.get("from")), str(r.get("to")), r.get("cause"))
        if r.get("cause") == "read again" and key in seen and kept and kept[-1].get("field") == r.get("field") and kept[-1].get("to") == r.get("to"):
            continue
        seen.add(key)
        kept.append(r)
    row["revisions"] = kept


def protect(baseline: dict[str, dict], rows: dict[str, dict]) -> dict:
    """
    Put back what this run lost without a reason, record what it changed, and
    return the report. `rows` is changed in place.
    """
    report = {"run": RUN_AT, "restoredRows": [], "keptPrior": [], "revised": 0}
    for rid, prev in baseline.items():
        cur = rows.get(rid)
        if cur is None:
            rows[rid] = copy.deepcopy(prev)
            report["restoredRows"].append({"id": rid, "why": "row missing from this run"})
            continue
        if cur.get("status") == "error" and prev.get("status") != "error":
            kept = copy.deepcopy(prev)
            kept.setdefault("readErrors", [])
            kept["readErrors"] = (kept["readErrors"] + [f"{RUN_AT}: re-read failed, prior reading kept: {str(cur.get('error') or '')[:100]}"])[-10:]
            rows[rid] = kept
            report["restoredRows"].append({"id": rid, "why": f"re-read ended in error: {str(cur.get('error') or '')[:100]}"})
            continue
        redated = None
        if prev.get("announced") and prev.get("announced") != cur.get("announced"):
            why = _cause(prev, cur, DATE_READER, "announced")
            if why is None:
                for k in DATE_FIELDS + AT_DATE:
                    if k in prev:
                        cur[k] = copy.deepcopy(prev[k])
                    else:
                        cur.pop(k, None)
                report["keptPrior"].append({"id": rid, "field": "announced", "value": prev.get("announced")})
            else:
                _revise(cur, "announced", prev.get("announced"), cur.get("announced"), why)
                report["revised"] += 1
                redated = f"re-dated {prev.get('announced')} to {cur.get('announced')} ({why})"
        # Which company the row is about is recorded too: its name, and a
        # status the target rule set aside. Neither is a figure the guard puts
        # back, but a reader can always see what the row used to be.
        for field, before, after in (("target.name", _name(prev), _name(cur)), ("status", prev.get("status"), cur.get("status"))):
            if before != after and (field == "target.name" or (_advanced(prev, cur, TARGET_READER) and after in ("no-consideration", "rejected"))):
                _revise(cur, field, before, after, (f"{TARGET_READER} {prev.get(TARGET_READER) or 1} to {cur.get(TARGET_READER)}" if _advanced(prev, cur, TARGET_READER) else _cause(prev, cur, None) or "read again"))
                report["revised"] += 1
            elif field == "status" and before != after and after == "rejected" and cur.get("cashoutBasis"):
                # A reverse split's cash-out, read from this row's documents or
                # shown by another reading of the same transaction (cashoutOf).
                _revise(cur, field, before, after, f"reverse-split cash-out{', the same transaction as ' + cur['cashoutOf'] if cur.get('cashoutOf') else ''} (offerReader {prev.get('offerReader') or 1} to {cur.get('offerReader') or 1})")
                report["revised"] += 1
        for field, reader in SOURCED.items():
            before, after = prev.get(field), cur.get(field)
            if before == after:
                continue
            cause = _cause(prev, cur, reader, field) or (redated if reader == "financialsReader" else None)
            if _empty(after) and not _empty(before) and cause is None:
                cur[field] = copy.deepcopy(before)
                report["keptPrior"].append({"id": rid, "field": field, "value": before})
                continue
            if _empty(before) and _empty(after):
                continue
            _revise(cur, field, before, after, cause or "read again")
            report["revised"] += 1
    return report


def losses(baseline: dict[str, dict], rows: dict[str, dict]) -> dict[str, dict]:
    """Per sourced field: how many rows carried it before, and how many of those are left without it."""
    out: dict[str, dict] = {}
    for field in SOURCED:
        carried = [rid for rid, r in baseline.items() if not _empty(r.get(field)) and r.get("status") not in SET_ASIDE]
        lost = [rid for rid in carried if rid in rows and _empty(rows[rid].get(field)) and rows[rid].get("status") not in SET_ASIDE]
        # A net debt is not lost where the row says the target is a bank, an
        # insurer or a lender: that turns on what the company is, by its
        # industry code and the page, and no failed reading can cause it. The
        # rows withheld because a page could not be read still count.
        if field == "netDebt":
            lost = [rid for rid in lost if not str(rows[rid].get("netDebtWhy") or "").startswith(TRADES)]
        # Of those, how many the reader withdrew as first filed after the
        # announcement (filings.financials_at names them in
        # filedAfterAnnouncement). For whoever reads the report only: they
        # count toward the refusal like any other loss, because the reader
        # that withdraws a figure must not also excuse it. A bulk withdrawal
        # from a fault in the filed-date cutoff would look just the same.
        named = [rid for rid in lost if field in (rows[rid].get("filedAfterAnnouncement") or [])]
        out[field] = {"carried": len(carried), "lost": len(lost), "share": (len(lost) / len(carried)) if carried else 0.0, "namedFiledAfterAnnouncement": len(named), "examples": lost[:10]}
    return out


def check(baseline: dict[str, dict], rows: dict[str, dict], report: dict) -> None:
    """Refuse the write when a field loses more than MAX_FIELD_LOSS of the rows that carried it."""
    loss = losses(baseline, rows)
    report["losses"] = {f: {k: v for k, v in d.items() if k != "examples"} for f, d in loss.items() if d["lost"]}
    over = {f: d for f, d in loss.items() if d["lost"] >= MIN_LOST and d["share"] > MAX_FIELD_LOSS}
    if report["restoredRows"] or report["keptPrior"]:
        print(f"guard: {len(report['restoredRows'])} rows and {len(report['keptPrior'])} fields kept as they were before this run (re-read failed or a figure was lost without a reader change)", file=sys.stderr, flush=True)
    if not over:
        return
    report["refused"] = {f: d for f, d in over.items()}
    where = Path(os.environ.get("RUNNER_TEMP") or tempfile.gettempdir()) / "precedent-transactions.guard.json"
    try:
        where.write_text(json.dumps(report, indent=1, default=str) + "\n")
    except OSError:
        where = None
    lines = "; ".join(f"{f}: {d['lost']} of {d['carried']} ({d['share']:.1%}), e.g. {', '.join(d['examples'][:3])}" for f, d in over.items())
    msg = f"guard: refused to write, more than {MAX_FIELD_LOSS:.0%} (and at least {MIN_LOST}) of the rows carrying a field would lose it: {lines}. The file keeps its last checked state." + (f" Report: {where}" if where else "")
    print(msg, file=sys.stderr, flush=True)
    raise GuardRefused(msg)
