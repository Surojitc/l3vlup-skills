"""
The balance sheets the precedent suites read, as EDGAR rendered them, and the
balances tagged at the same date: recorded, so no suite touches the network.
fixtures/precedent-balance-sheets.json.gz holds {"facts": {cik: company facts
at one date}, "pages": {url: page, or null where EDGAR has none}}.
"""

from __future__ import annotations

import copy
import gzip
import json
from pathlib import Path

_ALL = json.loads(gzip.decompress((Path(__file__).parent / "fixtures" / "precedent-balance-sheets.json.gz").read_bytes()))
FACTS, PAGES = _ALL["facts"], _ALL["pages"]


def with_balances(companyfacts: dict, cik: str) -> dict:
    """A fixture's company facts with the balance sheet's own tags beside them; what the fixture carries stands."""
    out = copy.deepcopy(companyfacts)
    for tax, tags in FACTS.get(str(cik).zfill(10), {"facts": {}})["facts"].items():
        mine = out.setdefault("facts", {}).setdefault(tax, {})
        for tag, node in tags.items():
            mine.setdefault(tag, node)
    return out


def fetch(url: str, accept: str = "text/html", **_kw) -> bytes:
    if PAGES.get(url) is None:
        raise RuntimeError("HTTP Error 404: not recorded")
    return PAGES[url].encode()
