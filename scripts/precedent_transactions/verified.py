"""
Facts about a deal read individually in its filings, by an AI agent, and quoted, and how they reach its row.

Some deals cannot be valued from their proxy by any rule: Dell paid for EMC
partly in a share that tracked VMware and had never traded; Kinder Morgan
priced three companies in one agreement; the proxy that carries Medco's sale
was also filed by the buyer. data/precedent-verified.curated.json holds what
the filings say about those, each figure beside the words that give it, and
scripts/precedent-verified.py checks the words against the documents.

An entry corrects; it never deletes. What the reader read stays on the row, and
`verified` beside it says what stands instead and why.
"""
from __future__ import annotations

import copy
import json
from pathlib import Path

FILE = Path(__file__).resolve().parents[2] / "data" / "precedent-verified.curated.json"
#: what a row says of its offer, which goes when the figure read turns out not to be this deal's
OF_THE_PRICE = ("offerPrice", "offerBasis", "offerComponents", "offerImplied", "offerImpliedMethod", "offerImpliedDate", "offerImpliedBasis", "offerUnresolved", "offerPerAds", "adsRatio", "wholePrice")
_table: dict[str, dict] | None = None


def table() -> dict[str, dict]:
    global _table
    if _table is None:
        _table = json.loads(FILE.read_text())["deals"] if FILE.exists() else {}
    return _table


def of(row: dict) -> dict | None:
    return table().get(row.get("id") or "")


def _said(field: str, value):
    """A field as a correction left it. The name a company went by then is added to its target later (filings.read_announcement) and is no fresh reading of who was bought."""
    return {k: v for k, v in value.items() if k != "nameThen"} if field == "target" and isinstance(value, dict) else value


def undo(row: dict) -> None:
    """
    Take an earlier write's correction back off, so each write decides again
    from what was read. A field that is no longer what that write left has been
    read again since, and the fresh reading stands.
    """
    was, left = row.pop("beforeVerified", None), row.pop("verifiedLeft", None)
    row.pop("verified", None)
    for k, v in (was or {}).items():
        if left is not None and _said(k, row.get(k)) != _said(k, left.get(k)):
            continue
        if v is None:
            row.pop(k, None)
        else:
            row[k] = v


def seal(row: dict) -> None:
    """Record what this write leaves in each corrected field, for `undo` to tell a fresh reading by."""
    if row.get("beforeVerified"):
        row["verifiedLeft"] = {k: copy.deepcopy(row.get(k)) for k in row["beforeVerified"]}


def apply(row: dict) -> None:
    """The entry for this row, if there is one: who was bought by whom, and the entry itself for `finalize` to value it on."""
    now = row.get("target") or {}
    undo(row)
    e = of(row)
    target = row.get("target") or {}
    if now.get("nameThen") and not target.get("nameThen") and now.get("cik") == (((e or {}).get("target") or {}).get("cik") or target.get("cik")):
        # Kept through the undoing: it is read once, and belongs to the company with this number.
        then = now["nameThen"]
        if now.get("cik") == target.get("cik"):
            row["target"] = {**target, "nameThen": then}
    else:
        then = None
    if not e:
        return
    was: dict = {}

    def put(k: str, v) -> None:
        if row.get(k) != v:
            was[k] = copy.deepcopy(row.get(k))
            if v is None:
                row.pop(k, None)
            else:
                row[k] = v

    if e.get("role") == "buyer":
        # The buyer's own proxy pays none of its holders. The deal is the target's row.
        put("status", "no-consideration")
        put("acquirerSideBasis", [e["sources"][0]["says"]])
        put("counterpartOf", e.get("counterpart"))
    if e.get("role") == "step":
        # One purchase of some holders' shares on the way to a deal that has its own row.
        put("status", "no-consideration")
        put("counterpartOf", e.get("counterpart"))
    if e.get("role") == "not a deal":
        # The filer sold shares of its own, moved its listing or bought something: nobody bought it.
        put("status", "no-consideration")
    if e.get("acquirer"):
        put("acquirer", e["acquirer"])
    if e.get("agreed"):
        # The proxy's agreement was amended; the deal was struck, and priced, on the first one's day.
        put("announced", e["agreed"])
        put("announcedBasis", "merger agreement")
    if e.get("target"):
        put("target", {**(row.get("target") or {}), "name": e["target"]["name"], "cik": e["target"].get("cik") or (row.get("target") or {}).get("cik"), **({"nameThen": then} if then else {})})
        put("filedBy", (was.get("target") or {}).get("name"))
        # The accounts read are the filer's, which is not the company bought.
        for k in ("sharesOut", "statedShares", "netDebt", "ltmRevenue", "ltmEbitda", "ltmEbit"):
            put(k, None)
    if e.get("currency"):
        # The price read is the right one, in another country's money. Where a
        # filing says what that is in US dollars the row carries the dollars;
        # the premium is a ratio and stands, and a price beside it in the other
        # money does not.
        if e.get("perShare") is None:
            put("offerCurrency", e["currency"])
        else:
            for k in OF_THE_PRICE + ("offerCurrency", "unaffectedPriceStated"):
                put(k, None)
            put("offerPrice", e["perShare"])
            put("offerBasis", e["sources"][-1]["says"])
    if e.get("notItsPrice"):
        # The figure read is not what this deal's holders are paid (Heinz's
        # 2013 price, in Kraft's proxy), so nothing derived from it is either.
        # What they are paid takes its place: the whole of it, or the cash part
        # where the rest was not valued. With neither, the deal stands with no
        # price a share rather than with a wrong one.
        for k in OF_THE_PRICE:
            put(k, None)
        price = e.get("perShare") if e.get("perShare") is not None else e.get("cashPart")
        if price is not None:
            put("offerPrice", price)
            put("offerBasis", e["sources"][0]["says"])
        put("consideration", e["paid"])
        if e.get("cashPart") is not None:
            put("offerUnresolved", e["unvalued"])
        for k in ("premium1Day", "premium30DayVwap", "premium52WeekHigh", "unaffectedPriceStated", "unaffectedDate"):
            put(k, None)
    row["verified"] = {k: e[k] for k in ("acquirer", "perShare", "perShareDate", "perShareLocal", "shares", "classes", "announced", "valueAs", "evAs", "unvalued", "currency", "notItsPrice", "cashPart", "paid", "agreed", "within", "noEv", "partial", "ebitdaAfter", "note", "sources") if e.get(k)}
    if was:
        row["beforeVerified"] = was
