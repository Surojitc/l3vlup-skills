#!/usr/bin/env python3
"""
Check data/precedent-verified.curated.json against the filings it cites: every
passage must be in its document, word for word. Reads sec.gov and writes
nothing. Exits 1 where a passage is not found.

  python3 scripts/precedent-verified.py                  every deal
  python3 scripts/precedent-verified.py 0001193125-17-005295
  python3 scripts/precedent-verified.py --review         no network: the valued deals whose own
                                                         announcement gives another figure, largest first

The review list is where a review starts, not a list of errors. Many entries
are right as they stand: an announcement gives the cash portion, the price of
the shares a parent did not hold, or a sum with a contingent payment in it. In
December 2026 it is how American Capital (counted on its buyer's shares) and
Hughes Telematics (on shares cancelled for nothing) were found.
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from precedent_transactions import filings, verified  # noqa: E402


def plain(s: str) -> str:
    """Quotation marks, dashes and spacing differ between a filing and its copy, and mean nothing here."""
    s = s.replace("’", "'").replace("‘", "'").replace("“", '"').replace("”", '"').replace("–", "-").replace("—", "-")
    return re.sub(r"\s+", " ", s).strip()


def review() -> int:
    rows = json.loads((verified.FILE.parent / "precedent-transactions.auto.json").read_text())["transactions"]
    out = []
    for r in rows:
        said, eq = r.get("announcement") or {}, r.get("equityValue")
        if r["status"] != "ok" or not eq or r.get("verified"):
            continue
        ev, count = r.get("ev") or eq, r.get("sharesOut")
        v = {k: said[k]["value"] for k in ("equity", "enterprise", "headline", "perShare") if said.get(k)}
        off = []
        if "perShare" in v and count and not 0.85 <= v["perShare"] / (eq / count) <= 1.18:
            off.append(f"${eq / count:,.2f} a share, announced ${v['perShare']:,.2f}")
        if "equity" in v and not 0.8 <= eq / v["equity"] <= 1.25:
            off.append(f"equity {eq:,.0f}, announced {v['equity']:,.0f}")
        if "headline" in v and not 0.8 * min(eq, ev) <= v["headline"] <= 1.25 * max(eq, ev):
            off.append(f"equity {eq:,.0f} and EV {ev:,.0f}, headline {v['headline']:,.0f}")
        if "enterprise" in v and r.get("ev") and not 0.7 <= ev / v["enterprise"] <= 1.4:
            off.append(f"EV {ev:,.0f}, announced {v['enterprise']:,.0f}")
        if off:
            out.append((eq, f"{r['id']}  {(r['target'].get('name') or '')[:34]:34}  {r['announced'][:7]}  {'; '.join(off)}"))
    for _, line in sorted(out, reverse=True):
        print(line)
    print(f"{len(out)} to look at")
    held = [r for r in rows if (r.get("announcement") or {}).get("held")]
    for r in sorted(held, key=lambda r: -(r.get("equityValue") or 0)):
        moves = "; ".join(f"{k} {v[0]} to {v[1]}" for k, v in r["announcement"]["held"].items() if isinstance(v, list))
        print(f"held  {r['id']}  {(r['target'].get('name') or '')[:34]:34}  {r['announced'][:7]}  {moves}")
    print(f"{len(held)} readings held")
    return 0


def main(argv: list[str]) -> int:
    if "--review" in argv:
        return review()
    deals = json.loads(verified.FILE.read_text())["deals"]
    by_url: dict[str, list[tuple[str, str]]] = {}
    for rid, d in deals.items():
        if argv and rid not in argv:
            continue
        for src in d["sources"]:
            by_url.setdefault(src["url"], []).append((rid, src["says"]))
    missing = 0
    for url, wanted in by_url.items():
        try:
            text = plain(filings.to_text(filings.fetch(url)))
        except Exception as e:  # noqa: BLE001
            print(f"NOT READ {url}: {e}")
            missing += len(wanted)
            continue
        for rid, says in wanted:
            ok = plain(says) in text
            missing += not ok
            print(f"{'found  ' if ok else 'MISSING'} {deals[rid]['name']}: {says[:90]}" + ("" if ok else f"\n        {url}"))
    print(f"{missing} missing")
    return 1 if missing else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
