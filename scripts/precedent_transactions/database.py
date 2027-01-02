"""
The database file: what is already on it, what a finished row looks like, and
how it is written back.

Two builders write to one file, so neither of them owns it. A row carries the
form it was read from, and each builder refreshes only its own rows; everything
else on the file passes through untouched. `finalize` runs on every write
rather than only on a fresh read, so a change to the derived figures or to the
sanity checks reaches every row without reading a single filing again.
"""

from __future__ import annotations

import copy
import hashlib
import json
import os
import re
import sys
from difflib import SequenceMatcher
from collections import Counter
from datetime import date, datetime, timedelta, timezone
from itertools import combinations
from pathlib import Path

from .balance import TRADES
from . import announcement, guard, parse, split, verified

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "data"
#: the take-private index sync-decks.mjs builds and commits
DECKS = DATA / "decks.auto.json"
OUT = DATA / "precedent-transactions.auto.json"


#: the file as it stood the first time this process read it: what guard.py protects on every write
_baseline: dict[str, dict] | None = None
#: that same file's generatedAt and sha256, for a run that was not told where it started
_first_read: dict = {}

#: where collect.yml's seed step (scripts/precedent-seed.mjs) leaves its record
#: of the dataset this run started from: published main, or a seed. Outside the
#: checkout, so the record itself is never published.
STARTED_FROM_ENV = "PRECEDENTS_STARTED_FROM"
_START_KEYS = ("dataset", "ref", "commit", "generatedAt", "sha256", "mergerIndex", "main", "run")


def load_stored() -> dict[str, dict]:
    """Every row already on file, by id, whichever builder wrote it."""
    global _baseline, _first_read
    if not OUT.exists():
        rows: dict[str, dict] = {}
    else:
        try:
            rows = {r["id"]: r for r in json.loads(OUT.read_text()).get("transactions", [])}
        except Exception:  # noqa: BLE001
            rows = {}
    if _baseline is None:
        # The guard's baseline is this file as first read: in a seeded run,
        # the seed, which the seed step has already written here.
        _baseline = copy.deepcopy(rows)
        _first_read = _describe(OUT)
    return rows


def _describe(path: Path) -> dict:
    """A file's generatedAt and sha256, or nothing when it cannot be read."""
    try:
        raw = path.read_bytes()
    except OSError:
        return {}
    try:
        stamp = json.loads(raw).get("generatedAt")
    except Exception:  # noqa: BLE001
        stamp = None
    return {"generatedAt": stamp if isinstance(stamp, str) else None, "sha256": hashlib.sha256(raw).hexdigest()}


def started_from() -> dict:
    """
    Which dataset this run started from, as the seed step recorded it: published
    main at a commit, or a seed (its branch, commit, generatedAt and sha256).
    Every write carries it, so a reviewer can tell what a run's guard compared
    against without reading its revision causes. Outside the workflow there is
    no record, and the file as this process first read it is described instead.
    """
    path = os.environ.get(STARTED_FROM_ENV)
    if path:
        try:
            rec = json.loads(Path(path).read_text())
            if isinstance(rec, dict) and rec.get("dataset") in ("seed", "published main"):
                return {k: rec[k] for k in _START_KEYS if k in rec}
        except (OSError, ValueError):
            pass
        print(f"{STARTED_FROM_ENV} names {path}, which is not a start record; the file on disk is described instead", file=sys.stderr, flush=True)
    return {"dataset": "file on disk", **_first_read}


def set_baseline(rows: dict[str, dict] | None) -> None:
    """The observations a write must not lose (tests, and a caller that loads the file itself)."""
    global _baseline
    _baseline = copy.deepcopy(rows) if rows is not None else None


# ── the sector bucket ────────────────────────────────────────────────────────

_sector_map: dict[str, Counter] | None = None


def _sector_table() -> dict[str, Counter]:
    """SIC prefix to the sector the deck index gives it, by the deals already bucketed there."""
    global _sector_map
    if _sector_map is None:
        table: dict[str, Counter] = {}
        for path in (DECKS, OUT):
            if not path.exists():
                continue
            try:
                deals = json.loads(path.read_text()).get("transactions") or []
            except Exception:  # noqa: BLE001
                continue
            for d in deals:
                sic = str((d.get("target") or {}).get("sic") or "")
                sector = d.get("sector")
                if not sic or not sector:
                    continue
                for n in (4, 3, 2):
                    table.setdefault(sic[:n], Counter())[sector] += 1
        _sector_map = table
    return _sector_map


#: the divisions EDGAR's codes fall in, for an industry no deal has reached yet
_SECTOR_FALLBACK = [
    (("60", "61", "62", "63", "64", "67"), "Financials"),
    (("65",), "Real Estate"),
    (("13", "29", "46", "1311"), "Energy"),
    (("49",), "Utilities"),
    (("48", "27", "78", "79"), "Media & Telecom"),
    (("28", "80", "384", "283"), "Healthcare"),
    (("35", "36", "737", "738"), "Technology"),
    (("10", "12", "14", "26", "30", "32", "33"), "Materials"),
    (("40", "41", "42", "44", "45", "47"), "Industrials"),
    (("87", "73", "82"), "Business Services"),
    (("20", "21", "22", "23", "25", "31", "52", "53", "54", "55", "56", "57", "58", "59", "70", "72"), "Consumer & Retail"),
]


def sector_for_sic(sic: str | None) -> str | None:
    """The sector bucket the deck index would give an industry code, longest prefix first."""
    s = str(sic or "")
    if not s:
        return None
    table = _sector_table()
    for n in (4, 3, 2):
        c = table.get(s[:n])
        if c:
            return c.most_common(1)[0][0]
    for prefixes, sector in _SECTOR_FALLBACK:
        if any(s.startswith(p) for p in prefixes):
            return sector
    return "Other"


# ── the derived figures ──────────────────────────────────────────────────────


def _year_before(iso: str) -> str:
    """The same day a year earlier, for bounding a merger agreement date."""
    try:
        return (date.fromisoformat(iso[:10]) - timedelta(days=400)).isoformat()
    except ValueError:
        return "0000-00-00"


#: The acquirer reading. A guard that protects stored figures can protect the
#: acquirer from this version on: a change made under the same version is a
#: lost reading, one made under a newer version is the reader's correction.
#: 3: the agreement sentence's own words overrule the party picked from it
#: (parse.acquirer_in_sentence): the company it says is acquired is never the
#: buyer; a party it calls another's wholly owned subsidiary gives way to the
#: parent where the sentence names it as a company, and otherwise only a
#: merger vehicle gives way (to nobody), every other subsidiary staying the
#: buyer. Applied by finalize to every row on the next write, with no request.
ACQUIRER_READER = 3

#: an unaffected date more than this many days before the announcement is flagged long-unaffected-window
LONG_UNAFFECTED_DAYS = 90


def _price_per_share(row: dict) -> float | None:
    """
    The row's offer per share, or None where it is quoted per ADS with no
    ratio stated. The offer reader turns a price per ADS into one per share
    where the filing states the ratio, and leaves it per ADS (offerPerAds,
    with no offerImplied) where it does not; a row it has not read is judged
    by the phrase its price was read from.
    """
    offer = row.get("offerPrice")
    if row.get("offerReader"):
        per_ads = row.get("offerImplied") is None and row.get("offerPerAds") is not None and row.get("offerPerAds") == offer and not row.get("adsRatio")
    else:
        per_ads = bool(re.search(r"per\s+(?:ADS|American\s+Depositary)", row.get("offerBasis") or "", re.I))
    return None if per_ads else offer


#: rows whose price or share count was read individually in the filings and found not to value the deal, by row id
HELD: dict[str, str] = {
    "0001193125-23-214556": "the filing counts 3.2m shares and the cover before it 31.0m, ten times as many",  # Liminal BioSciences
    "0001104659-25-041353": "the count read is of the Series B shares alone",  # Liberty TripAdvisor
    "0001193125-23-008976": "the count read is of the Class A shares alone, and most of the company is held in Class B",  # Weber
    "0001140361-20-026471": "the $0.39492 in cash is paid beside the buyer's shares, and the one total found leaves it out",  # MVC Capital
    "0001193125-21-207026": "the filing counts 63.2m shares and the last cover before the agreement 57.8m",  # Chiasma
    "0001104659-21-088893": "the filing counts 159.4m shares and the last cover before the agreement 132.1m",  # KushCo
    "0001193125-18-300842": "the filing pays 2.3m creditor warrants as shares, which the 7.2m counted leave out",  # GulfMark
    "0001493152-19-011133": "the filer is the buyer: the price is what Pointer Telocation's holders are paid",  # ID SYSTEMS
    "0001047469-18-004165": "both companies' shares are exchanged for a new company's, whose shares had no price",  # BIOCRYST
    "0001047469-18-002332": "both companies' shares are exchanged for a new company's, whose shares had no price",  # BIOCRYST
    "0001193125-15-200274": "the $9.89 is a special dividend paid beside the buyer's shares and cash, and no one total is read",  # MONTPELIER RE
    "0001104659-14-063466": "one agreement prices the common units and the shares of Kinder Morgan Management apart, and only the common units are counted",  # KINDER MORGAN ENERGY PARTNERS L P
    "0001193125-14-150945": "the filer is the buyer: the price is what EPL's holders are paid",  # Energy XXI Ltd
    "0001193125-12-386182": "the filer is the buyer: the price is of its own shares, issued for LINC Logistics",  # UNIVERSAL LOGISTICS HOLDINGS, INC.
    "0001193125-21-006091": "the price is what Strategic Storage Growth Trust's holders were paid in 2019",  # Strategic Storage Trust IV, Inc.
    "0001140361-25-023211": "the filing counts 21.9m shares and the count read is 19.4m",  # Piedmont Lithium Inc.
    "0001193125-22-253356": "the filing counts its shares both before and after a reverse split",  # U.S. WELL SERVICES HOLDINGS, LLC
    "0001213900-25-010950": "the filing counts 15.0m Class A and 2.4m Class V shares, and the 13.0m read is neither",  # Stronghold Digital Mining, Inc.
}


#: how far from the agreement a package's value may be taken and still be the value agreed
SIGNING_DAYS = 14


def _at_signing(row: dict) -> tuple[float | None, str | None, dict | None]:
    """
    The value of the whole package nearest the agreement, its day, and the
    arithmetic where the terms reproduce it. offerImplied is the value on the
    day the premium is measured to, which can be weeks before a leak: ANSYS's
    $390.19 is of 21 December 2023, and its proxy also gives $367.57 on 12
    January 2024, the last trading day before the agreement.
    """
    value, day, sums = row.get("offerImplied"), row.get("offerImpliedDate"), None
    signed = date.fromisoformat(row["announced"][:10]) if row.get("announced") else None
    away = lambda d: abs((date.fromisoformat(d) - signed).days)  # noqa: E731
    t = row.get("statedTotal") or {}
    if t.get("buyerPrice") and t["buyerPrice"] in (((row.get("announcement") or {}).get("perShare") or {}).get("value"), (row.get("impliedValue") or {}).get("value")):
        # The price taken for the buyer's is what the companies say the whole package is worth: Oclaro's $9.99.
        t = {}
    before = row.get("unaffectedPriceStated")
    # Well below what the shares traded at, a total is some other company's or some other deal's.
    if t.get("value") and not (before and t["value"] < 0.8 * before):
        if value is None:
            return t["value"], t["date"], t
        if day and signed and away(t["date"]) < away(day) - 3:
            value, day, sums = t["value"], t["date"], t
    if value is None or not day or not signed:
        return value, day, sums
    others = [(away(c["date"]), c["value"], c["date"]) for c in row.get("offerComponents") or []
              if c.get("part") in ("stated value", "filing's sum") and c.get("date") and c.get("value") and c.get("of") != "stock" and c["value"] > (row.get("offerPrice") or 0) * 0.98]
    best = min(others, default=None)
    return (best[1], best[2], None) if best and best[0] < away(day) - 3 else (value, day, sums)


#: "a per share price of $105.29, the average closing market price over the first five business days": what
#: item 402(t) of Regulation S-K has a filer value its executives' awards at. Visteon's proxy for the sale of a
#: business, PHH's for its servicing rights and Seritage's for its wind-up were each valued on one.
_AWARD_PRICE = re.compile(r"per\s+share\s+price\s+of\s+\$", re.I)


CURRENCIES = {"HKD": "Hong Kong dollars", "CAD": "Canadian dollars", "AUD": "Australian dollars", "NZD": "New Zealand dollars", "TWD": "New Taiwan dollars", "SGD": "Singapore dollars", "BRL": "Brazilian reais", "MXN": "Mexican pesos", "CLP": "Chilean pesos", "ARS": "Argentine pesos"}


def _valued_at(row: dict) -> tuple[float | None, str]:
    """
    The price per share a deal is valued at, and what it is; (None, why) where
    the filing does not show it.

    For an all-cash deal, the offer. Where shares are part of the package, the
    package's value as the filing states it, on the day the row records. With
    no such value, the price read stands only where the filing's own words, or
    its own premium, show it is all a holder is paid. Anything else is a part
    of a price: until December 2026 it was multiplied out as the whole.
    """
    read = row.get("verified") or {}
    if read.get("unvalued"):
        return None, read["unvalued"]
    if read.get("perShare") is not None:
        day = read.get("perShareDate")
        return read["perShare"], "the whole package as the filings value it" + (f" on {day}" if day else "") + ", read individually in the filings"
    if row.get("consideration") == "cash" and row.get("premium1Day") is None and _AWARD_PRICE.match(str(row.get("offerBasis") or "")):
        return None, "the only price read is the one the filing values share awards at, not an offer"
    held = HELD.get(row.get("id")) or ("both companies' filings are on file for this deal, and which was bought is not settled" if row.get("pairUnsettled") else None)
    if row.get("offerCurrency"):
        return None, f"the price is in {CURRENCIES.get(row['offerCurrency'], row['offerCurrency'])}, and no US dollar figure for it has been read"
    # What the announcement puts on the whole, where the rest of the row bears it out.
    said = (row.get("announcedValue") or {}).get("perShare")
    if held:
        return None, held
    each = _price_per_share(row)
    if row.get("consideration") not in ("cash and stock", "stock"):
        return each, ""
    value, why = _proxy_value(row, each)
    if value is None:
        v = _implied(row)
        if v:
            return v["value"], "the whole package as the filing values it" + (f" on {v['date']}" if v.get("date") else " before it was announced")
    if value is None and said:
        return said, "the whole package as the announcement values it"
    return value, why


def _implied(row: dict) -> dict | None:
    """
    The value the proxy gives the package on the last day before the deal
    (implied.py), unless the premium the filing states says otherwise. A
    sentence that names the figure stands over a premium, which can be measured
    to another price; a column of a table does not.
    """
    v = row.get("impliedValue") or {}
    before, premium = row.get("unaffectedPriceStated"), row.get("premium1Day")
    if not v.get("value"):
        return None
    if v["how"] == "table" and before and premium is not None and abs(v["value"] / (before * (1 + premium)) - 1) > 0.03:
        return None
    return v


def _proxy_value(row: dict, each: float | None) -> tuple[float | None, str]:
    """The value of a package with shares in it as the proxy gives it, and what it is; (None, why) where it does not."""
    value, day, sums = _at_signing(row)
    if value is not None:
        off = abs((date.fromisoformat(day) - date.fromisoformat(row["announced"][:10])).days) if day and row.get("announced") else 0
        if off > SIGNING_DAYS:
            return None, f"the filing values the package only on {day}, {off} days from the agreement"
        # Two steps: a quote reused inside an f-string does not parse before Python 3.12, and the collection runs on 3.11.
        cash = f"${sums['cash']:g} + " if sums and sums["cash"] else ""
        made = f" ({cash}{sums['ratio']:g} of the buyer's share at ${sums['buyerPrice']:,.2f})" if sums else ""
        return value, "the whole package as the filing values it" + (f" on {day}" if day else "") + made
    if each is None and row.get("offerWithdrawn"):
        return None, "no price a share is stated where the holders are paid"
    if each is None:
        return None, "the offer is quoted per ADS and the filing states no ADS ratio"
    before, premium = row.get("unaffectedPriceStated"), row.get("premium1Day")
    if before and each < 0.8 * before:
        return None, f"${each:,.2f} is below the ${before:,.2f} the shares traded at, so it is a part of the price"
    reads = (row.get("wholePrice") or {}).get("reads")
    if reads == "part":
        return None, "the filing pays this in cash together with shares, and no value for the two near the agreement was found in it"
    if reads == "cash":
        return each, "the cash the holders are paid, and nothing beside it"
    if reads == "choice":
        return each, "the cash a holder may choose in place of the shares"
    if reads == "value":
        return each, "the value the filing gives the whole package"
    if before and premium is not None and abs(each / before - 1 - premium) <= 0.015:
        return each, "the price the filing's own premium is measured to"
    return None, "the package includes shares, and the filing does not show that the price read is the whole of it"


def finalize(row: dict) -> dict:
    """
    The derived fields from the stored reading: the acquirer, the reference
    prices behind the stated premiums, equity and enterprise value, the
    multiples, and the flags. Run on every write, so a change here reaches
    every row without reading the filings again.
    """
    # Where a row parsed its acquirer out of the merger agreement sentence
    # there is no filer list to rank, so the parse stands.
    if not row.get("acquirerBasis"):
        row["acquirer"] = parse.acquirer_of(row.get("buyers") or [], (row.get("target") or {}).get("name"))
    elif row.get("acquirer") and parse._defined_vehicle(re.sub(r"\s+", " ", row["acquirerBasis"]), row["acquirer"]):
        # A row read before the agreement's own defined terms were honoured
        # may name the merger vehicle ('ALTA Acquisition Corp. ("Merger Sub")')
        # as the buyer. The stored sentence says who its parent is.
        row["acquirer"] = parse.vehicle_parent(row["acquirerBasis"], row["acquirer"], (row.get("target") or {}).get("name") or "")
    # A stored acquirer the agreement sentence itself says is the company
    # acquired (Farmer Bros. for Royal Cup's purchase of it) gives way to the
    # buyer the sentence names, or to none. One it calls another party's
    # wholly owned subsidiary gives way to that parent where the sentence
    # names it as a company (Zeneca Inc. to AstraZeneca PLC); with no such
    # parent, a merger vehicle ("Comet Acquisition Corp.") gives way to none,
    # and any other subsidiary stays ("BATUS Holdings, Inc.", RE/MAX's "Rome
    # Wildlife, Inc.") (acquirerReader 3).
    if row.get("acquirer") and row.get("acquirerBasis"):
        wrong, buyer = parse.acquirer_in_sentence(row["acquirerBasis"], row["acquirer"], (row.get("target") or {}).get("name") or "")
        if wrong:
            row["acquirer"] = buyer
    row["acquirer"] = parse.pretty(row.get("acquirer")) or None
    # A fragment of the sentence is no buyer: a page would read that "Inc."
    # or "Holding" bought Tiffany. The parent the sentence names stands where
    # it names one; otherwise the acquirer is left empty rather than wrong.
    if row.get("acquirer") and not buyer_named(row) and not parse.same_registrant(row["acquirer"], (row.get("target") or {}).get("name") or ""):
        words = parse.norm_name(row["acquirer"]).split()
        if not words or all(w in _FRAGMENT for w in words):
            row["acquirer"] = None
    if (row.get("verified") or {}).get("acquirer"):
        row["acquirer"] = row["verified"]["acquirer"]
    row["acquirerReader"] = ACQUIRER_READER
    if not row.get("source"):
        row["source"] = "SC 13E3"
    if not row.get("dealType"):
        row["dealType"] = "take-private" if row["source"] == "SC 13E3" else "public merger"
    if row["dealType"] == "public merger":
        # A proxy names no buyer group, so the type is read off the name.
        row["buyerType"] = parse.classify_buyer(row.get("acquirer"))
    flags: list[str] = []
    # What each flag puts in doubt. A stock deal's cash-per-share figure is not
    # the price, so its multiples are unusable, but the premium the filing
    # states is still the premium. A row is rarely wrong in every direction,
    # and discarding all of it loses precedents worth citing.
    doubt: set[str] = set()

    def flag(text: str, puts_in_doubt: str) -> None:
        flags.append(text)
        doubt.add(puts_in_doubt)

    for k in ("unaffectedPrice", "unaffectedPriceMethod", "vwap30", "high52", "equityValue", "equityValueBasis", "evBasis", "ev", "evLtmRev", "evLtmEbitda", "evLtmEbit", "dealValueRatio", "doubt", "unaffectedGapDays", "announcedValue"):
        row.pop(k, None)
    # Days from the filing's unaffected date to the announcement. The filing
    # defines the unaffected day and its price is the record, but a reference
    # months before the announcement (a leak, an approach disclosed early, a
    # first agreement since revised) measures more than the deal's own
    # premium, so the gap is on the row and a long one is flagged.
    if row.get("unaffectedDate") and row.get("announced"):
        try:
            row["unaffectedGapDays"] = (date.fromisoformat(row["announced"][:10]) - date.fromisoformat(row["unaffectedDate"][:10])).days
        except ValueError:
            pass
    offer = row.get("offerPrice")
    # A clause or the filer itself is no buyer, on a deal and on each of its
    # duplicates alike (as before, other statuses keep what they read): a
    # duplicate that kept one ("Luminus Energy Partners Master Fund, LTD.",
    # read as a clause, on Battalion Oil's statement) named a buyer that its
    # deal's other reading does not, so the two were two deals on one write
    # and one deal on the next, which cleared it again.
    acq = (row.get("acquirer") or "").strip()
    target_name = (row.get("target") or {}).get("name") or ""
    # The filer itself, or a name extending it; not a shorter name the
    # target's own merely starts with (Hilltop Holdings Inc. bought SWS, since
    # renamed Hilltop Securities Holdings LLC).
    acquirer_is_filer = bool(acq) and parse.same_registrant(acq, target_name) and parse._is_or_under_target(acq, target_name)
    if (row.get("verified") or {}).get("acquirer"):
        # Named individually from the filing. A filer that has since taken its buyer's name, or shares most of it (Carter Validus REIT and REIT II), is still two companies.
        acquirer_is_filer = False
    elif acq and (parse.is_clause(acq) or acquirer_is_filer) and row.get("status") in ("ok", "duplicate"):
        row["acquirer"] = None
    if row.get("status") != "ok" or offer is None and not (row.get("verified") or {}).get("notItsPrice") and not row.get("offerWithdrawn"):
        row["flags"] = flags
        row["doubt"] = sorted(doubt)
        return row
    # Sanity on the reading itself, before anything is derived from it. These
    # are the three ways a parsed figure has actually been wrong: a dollar
    # amount that was never per-share, a clause captured instead of a party,
    # and a proxy in which the filer is the buyer rather than the target.
    # A merger agreement is signed shortly before the proxy goes out, so an
    # agreement date years earlier is a date lifted from somewhere else in the
    # document. Keep the filing date, which is always true, and say so.
    filed, announced = row.get("filed"), row.get("announced")
    if filed and announced and not (filed >= announced >= _year_before(filed)):
        row["announced"] = filed
        row["announcedBasis"] = "filing date"
        row["readErrors"] = (row.get("readErrors") or []) + [f"agreement date {announced} is not within a year of the filing"]
    if offer is not None and offer > 2000:
        flag(f"consideration of ${offer:,.2f} per share: not a per-share figure", "multiples")
        doubt.add("premiums")
    if acquirer_is_filer:
        flag("the buyer named in the merger agreement is the filer: an acquirer-side vote", "multiples")
        doubt.add("premiums")
    same_day = {}
    for o in row.get("offerHistory") or []:
        same_day.setdefault(o["filed"], set()).add(o["offerPrice"])
    clash = [f for f, v in same_day.items() if len(v) > 1]
    if clash:
        flag(f"filings of this deal made on {clash[0]} state different offers ({', '.join(f'${v:,.2f}' for v in sorted(same_day[clash[0]]))}): one of them is misread", "multiples")
        doubt.add("premiums")
    if row.get("consideration") in ("cash and stock", "stock"):
        flag("consideration includes stock: its value moves with the buyer's shares", "multiples")
    # The unaffected price as the filing states it, where it does. Otherwise,
    # for an all-cash deal only, the offer over one plus the stated premium,
    # labelled as worked back: a rounded percentage ("approximately 29%") gives
    # a price that is near, not exact. A cash-and-stock deal's per-share cash is
    # not the whole consideration, so nothing is worked back from it.
    cash_only = row.get("consideration", "cash") == "cash"
    if row.get("unaffectedPriceStated") is not None:
        row["unaffectedPrice"] = row["unaffectedPriceStated"]
        row["unaffectedPriceMethod"] = "stated"
    elif row.get("premium1Day") is not None and cash_only:
        row["unaffectedPrice"] = round(offer / (1 + row["premium1Day"]), 2)
        row["unaffectedPriceMethod"] = "computed from the offer and the stated premium"
    for prem, key in (("premium30DayVwap", "vwap30"), ("premium52WeekHigh", "high52")):
        if row.get(prem) is not None and cash_only:
            row[key] = round(offer / (1 + row[prem]), 2)
    if row.get("premium1Day") is not None and (row.get("unaffectedGapDays") or 0) > LONG_UNAFFECTED_DAYS:
        flag(f"long-unaffected-window: the unaffected date is {row['unaffectedGapDays']} days before the announcement", "premiums")
    if row.get("premium1Day") is not None and row["premium1Day"] > 1.5:
        flag(f"premium of {row['premium1Day']:.0%}: distressed or misread", "premiums")
    read = row.get("verified") or {}
    shares = read.get("shares") or row.get("sharesOut")
    # Shares combined between the cover's day and the deal: the price is of the new ones.
    after = None if read.get("shares") else split.restated(row.get("sharesOut") or 0, row.get("reverseSplit"), (row.get("sharesBasis") or {}).get("end"), row.get("statedShares"))
    if after:
        shares = round(after, 3)
    announced_value = announcement.settle(row)
    if announced_value:
        row["announcedValue"] = announced_value
    whose = None if read.get("shares") else _not_its_count(row)
    if row.pop("countWithheld", None) and not whose and row.get("sharesOut") is None:
        # Its earlier name has been read since: the count was the target's all along.
        shares = row["sharesOut"] = shares or row.get("statedShares")
    if whose:
        shares, row["sharesOut"], row["countWithheld"] = None, None, whose
        flag(f"no equity value: the count of shares the filing states is of {whose}'s shares, not the target's", "multiples")
    # Equity value is a price times a count in the same unit. The count is
    # always of shares: the company facts' cover count, or the transaction
    # statement's count of its ordinary or common shares (parse_shares never
    # reads a count of ADSs). LAIX's 50,173,363 are Ordinary Shares, and its
    # $0.1357 is per Ordinary Share: $6.8m, which the filing's own funding
    # need confirms ($1.92m for the 28.3% the buyers did not hold). So the
    # price must be per share: an offer quoted only per ADS, with no ratio to
    # turn it into a price per share, gives no equity value at all.
    each, what = _valued_at(row)
    whole = announced_value.get("equity") if announced_value and announced_value.get("stands") and (read or not row.get("offerCurrency")) else None
    if read.get("valueAs") == "announced":
        each, whole, what = None, (read.get("announced") or {}).get("equity"), "the entry gives no equity value announced"
    # The enterprise value as the companies announced it, where an individual reading found the row's own parts do not make it.
    given = (announced_value or {}).get("wholeStands")
    if read.get("evAs") == "announced" and given is not None:
        row["ev"], row["evBasis"] = round(given, 1), "the enterprise value the deal was announced at, read individually in the filings"
    if read.get("classes") or (each is None and whole and not read.get("unvalued") and (read or row.get("id") not in HELD and not row.get("pairUnsettled"))):
        # No price a share, or more than one, and a sum for the whole that
        # stands on its own: each class at its price, or the equity value as
        # it was announced.
        if read.get("classes"):
            whole = sum(c["count"] * c["price"] for c in read["classes"])
            what = " + ".join(f"${c['price']:,.2f} a share x {c['count']:,.3f}m {c['class']} shares" for c in read["classes"])
        else:
            what = f"the equity value the deal was announced at{', read individually in the filings' if read else ''}"
        row["equityValue"], row["equityValueBasis"] = round(whole, 1), what
    elif shares and offer is not None and _price_per_share(row) is None and row.get("offerImplied") is None:
        flag("the offer is quoted per ADS and the filing states no ADS ratio: no price per share to value the shares with", "multiples")
    elif (shares or read.get("unvalued")) and each is None:
        flag(f"no equity value: {what or 'no price a share is stated where the holders are paid'}", "multiples")
    elif each is not None and not shares and not whose:
        flag("no equity value: no share count at announcement has been read from its filings", "multiples")
    if shares and each is not None and row.get("equityValue") is None:
        # Classes bought at prices of their own: equity value is each class's
        # count times its own price (sharesBasis.classPrices, each with the
        # passage that prices it), never the offer times them all. A class
        # priced at the offer (price None) takes the offer per share.
        parts = (row.get("sharesBasis") or {}).get("classPrices")
        tag = "the count the filing prints" if read.get("shares") else f"counted after the reverse split of {row['reverseSplit']['date']}" if after else (row.get("sharesBasis") or {}).get("tag") or "company facts"
        if parts:
            row["equityValue"] = round(sum(p["count"] * (each if p["price"] is None else p["price"]) for p in parts), 1)
            row["equityValueBasis"] = " + ".join(f"${each if p['price'] is None else p['price']:,.8g} a share x {p['count']:,.3f}m {p['class']} shares" for p in parts) + f" ({tag})"
        else:
            row["equityValue"] = round(each * shares, 1)
            row["equityValueBasis"] = f"${each:,.8g} a share{f', {what},' if what else ''} x {shares:,.3f}m shares ({tag})"
    if row.get("equityValue") is not None or row.get("ev") is not None:
        # No net debt, no enterprise value: until December 2026 the equity
        # value stood in for it, which is a debt of nil nobody had read.
        # An announcement that gives both, and whose equity value the row bears
        # out, gives the enterprise value as well. Not for a bank or an insurer.
        if row.get("ev") is not None:
            pass
        elif row.get("netDebt") is None and given and not str(row.get("netDebtWhy") or "").startswith(TRADES):
            row["ev"], row["evBasis"] = round(given, 1), "the enterprise value the deal was announced at: no net debt was read at the announcement"
        elif read.get("noEv"):
            flag(f"no enterprise value: {read['noEv']}", "multiples")
        elif row.get("netDebt") is None:
            flag(f"no enterprise value: {row.get('netDebtWhy') or 'no balance sheet at announcement'}", "multiples")
        else:
            row["ev"] = round(row["equityValue"] + row["netDebt"], 1)
        rev, ebitda = row.get("ltmRevenue"), row.get("ltmEbitda")
        # No multiple is drawn from a non-positive enterprise value, as none is
        # drawn on a non-positive revenue, EBIT or EBITDA: the ratio values
        # nothing, and a reader averaging the column would take -19.74x
        # (Singular Genomics) for a price. EV itself stands, and the flag
        # below says why the multiples are missing.
        valued = (row.get("ev") or 0) > 0
        if valued and rev and rev > 0:
            row["evLtmRev"] = round(row["ev"] / rev, 2)
        if valued and row.get("ltmEbit") and row["ltmEbit"] > 0:
            row["evLtmEbit"] = round(row["ev"] / row["ltmEbit"], 2)
        if valued and ebitda and ebitda > 0:
            row["evLtmEbitda"] = round(row["ev"] / ebitda, 2)
            # EBITDA after a write-down is not the business's earnings. The
            # multiple stays on the row, but the filed impairment in the same
            # twelve months is named and puts the EBITDA multiple in doubt.
            imp = row.get("ltmImpairment")
            if imp and imp >= 0.10 * ebitda:
                flag(f"LTM EBITDA of {ebitda:,.1f} is after a tagged impairment of {imp:,.1f} ({imp / ebitda:.0%}): EV / EBITDA is not a multiple of earnings", "ebitda")
    # Cross-checks. The fee-table value is the aggregate the filer computed,
    # so an equity value well below it means the price or the share count was
    # misread; well above it is a minority buyout, where the fee is on the
    # shares bought, and is fine within reason.
    dv, eq = row.get("dealValue"), row.get("equityValue")
    if dv and eq:
        ratio = eq / dv
        row["dealValueRatio"] = round(ratio, 2)
        if ratio < 0.5 or ratio > 12:
            flag(f"equity value {eq:,.0f} vs fee-table value {dv:,.0f}", "multiples")
    # A company held through a partnership (an "Up-C") lists its Class A and
    # leaves the rest of its owners in partnership units, each paired with a
    # Class B vote that is cancelled for nothing. The price of the Class A is
    # true and is not the price of the company: Sculptor's $300m beside the
    # $639m its buyer announced.
    basis = row.get("sharesBasis") or {}
    counted = read.get("classes") or read.get("shares") or read.get("valueAs") == "announced"
    if eq and not counted and not read.get("partial") and row.get("evBasis") is None and (
        any(c.get("why", "").startswith("cancelled for no consideration") for c in basis.get("excluded") or [])
        or not basis.get("classes") and re.search(r"\bClass A\b", basis.get("phrase") or "") and not re.search(r"\bClass [B-Z]\b", basis.get("phrase") or "") and basis.get("tag") == "stated in the transaction statement"
    ):
        flag("the equity value counts the Class A shares alone: units or shares of another class are not in it, so EV and the multiples may understate the company", "multiples")
    if eq and read.get("partial"):
        flags.append(f"the equity value counts {read['partial']}")
        if read.get("evAs") != "announced":
            doubt.add("multiples")
    if row.get("evLtmEbitda") is not None and read.get("ebitdaAfter"):
        flag(f"LTM EBITDA is after {read['ebitdaAfter']}: EV / EBITDA is not a multiple of earnings", "ebitda")
    # An enterprise value at or below nil is a company whose net cash is worth
    # more than the price: a bank's deposits read as net cash, a biotech
    # bought for its cash. It is a true reading of the filing, but no multiple
    # of it is a valuation, and a negative EV / revenue fell under neither
    # bound below: in October 2026, 24 rows with no flag and no doubt carried
    # one into the samples (iClick at -0.29x in a software screen).
    if row.get("ev") is not None and row["ev"] <= 0:
        flag(f"enterprise value of {row['ev']:,.1f} is not positive: net cash exceeds the price, so no multiple is a valuation", "multiples")
    # A negative LTM revenue is a reversal or a contra line, not sales: five
    # ok rows carried one in October 2026 (Capstone Holding -2.0, Fantex
    # -1.5), three of them clean. No revenue multiple is drawn from it above;
    # this says why, on the row a page displays.
    if row.get("ltmRevenue") is not None and row["ltmRevenue"] < 0:
        flag(f"LTM revenue of {row['ltmRevenue']:,.1f} is negative: a reversal or contra line, not sales", "multiples")
    # EBITDA is revenue less operating costs other than D&A, so it cannot
    # exceed the revenue it is earned on. Where the filed figures say it does,
    # the revenue read is a part of the total (Valero Energy Partners tags
    # $107.9m of contract revenue beside $452m from leases to its parent;
    # Triton tags its container sales, not its leasing) or operating income
    # carries gains on sales (Duke Realty, Forestar): either way neither
    # multiple is a multiple of the business. Eight ok rows in November 2026,
    # three of them clean.
    # The two can be for different twelve months (an EBITDA for the fiscal
    # year beside revenue to a later quarter), and the flag says so.
    if (row.get("ltmRevenue") or 0) > 0 and (row.get("ltmEbitda") or 0) > row["ltmRevenue"]:
        ee, re_ = row.get("ltmEbitdaEnd"), row.get("ltmRevenueEnd")
        apart = bool(ee and re_ and abs((date.fromisoformat(ee) - date.fromisoformat(re_)).days) > 7)
        when = f" (EBITDA to {ee}, revenue to {re_}: the periods differ)" if apart else ""
        flag(f"LTM EBITDA of {row['ltmEbitda']:,.1f} exceeds LTM revenue of {row['ltmRevenue']:,.1f}{when}: the revenue read is a part of the total, or operating income includes gains", "multiples")
    # The debt read for net debt, against what else the company facts tag at
    # the same balance sheet date: on rows read before version 7 only, whose
    # debt was not proved on the printed balance sheet. Where a larger debt
    # liability goes unread, or the current debt may be counted twice, by
    # more than a tenth of the value, the EV is not known well enough to
    # divide: the row says so and its multiples are in doubt. netDebt is left
    # as read, because which concept is the total differs from filer to filer.
    # The financials are as filed by the announcement. A figure that only a
    # later filing gives is left out, never filled from it, and the row says
    # which: no multiple is drawn on it, and a balance sheet missing for this
    # reason already puts the multiples in doubt above.
    late = [k for k in (row.get("filedAfterAnnouncement") or []) if row.get(k) is None]
    if late:
        names = {"ltmRevenue": "LTM revenue", "ltmEbitda": "LTM EBITDA", "ltmEbit": "LTM EBIT", "netDebt": "net debt", "sharesOut": "the share count"}
        flags.append(f"not filed by the announcement: {', '.join(names.get(k, k) for k in late)} first filed after the deal was public, so not used")
    chk = row.get("netDebtCheck")
    if chk and row.get("ev") is not None:
        gap = (chk["value"] - chk["read"]) if chk["kind"] == "larger" else chk["value"]
        if gap > 0.10 * max(abs(row["ev"]), row.get("equityValue") or 0.0):
            if chk["kind"] == "larger":
                flag(f"net debt may be partial: {chk['tag']} of {chk['value']:,.1f} is tagged at {chk['end']} beside the {chk['read']:,.1f} of debt read, so EV is uncertain", "multiples")
            else:
                flag(f"net debt may count {chk['value']:,.1f} of current debt twice: LongTermDebt, which includes current maturities, was read beside {chk['tag']} at {chk['end']}, so EV is uncertain", "multiples")
    if row.get("evLtmEbitda") is not None and not 1.0 <= row["evLtmEbitda"] <= 75:
        flag(f"EV / LTM EBITDA {row['evLtmEbitda']:.1f}x outside 1x to 75x", "multiples")
    if row.get("evLtmRev") is not None and row["evLtmRev"] > 60:
        flag(f"EV / LTM revenue {row['evLtmRev']:.1f}x above 60x", "multiples")
    _keep_borne_out(row)
    row["flags"] = flags
    row["doubt"] = sorted(doubt)
    return row


def _keep_borne_out(row: dict) -> None:
    """
    Print an announced figure only beside a value of the row's own that it is
    near. Read by its label alone, "enterprise value" took $420bn for a part of
    Dominion (the two companies together) and TerraForm Power's "$300 million
    of equity" was an issue of shares. The reading and its passage stay on
    `announcement`; a figure read individually in the filings is printed as it is.
    """
    row.pop("announcedDiffers", None)
    said = row.get("announcedValue")
    if not said or said.get("because") == "read individually in the filings":
        return
    own = {"equity": [row.get("equityValue")], "enterprise": [row.get("ev")], "headline": [row.get("equityValue"), row.get("ev")]}
    for k, values in own.items():
        if k in said and not any(v and v > 0 and 0.75 <= said[k] / v <= 1.35 for v in values):
            if any(values):
                # Not printed: of the 173 in December 2026 most are another thing's figure (Dominion's $420bn is the two
                # companies together, SailPoint's $190bn what its buyer manages). Kept for `precedent-verified.py --review`.
                row.setdefault("announcedDiffers", {})[k] = said[k]
            del said[k]
    if "headline" not in said:
        said.pop("headlineIncludesDebt", None)
    if not any(k in said for k in own):
        del row["announcedValue"]


# ── one row per transaction ──────────────────────────────────────────────────
#
# A deal is read from every filing that states it: the 13E-3 and the merger
# proxy of one take-private, a proxy and its supplement after a raised offer,
# the same statement listed under two joint filers. Each reading stays on file
# as it was read, and one of them carries the deal:
#
#   the identity    the target's CIK and its merger agreement. Two readings of
#                   one target are the same deal where both state the
#                   agreement's date and the dates agree within a week (an
#                   amendment restates the original date), or, where either
#                   date is only a filing date, where they fall within 180 days
#                   of each other. Two buyers each named by the filings are two
#                   deals, however close the dates: a contested sale is two
#                   precedents (Netflix's and Paramount's bids for Warner Bros.
#                   Discovery), not one read twice.
#   the primary     the latest filing that states an offer, because a revised
#                   offer is the deal's final terms; where none states one,
#                   the latest filing. Its own reading stands.
#   what it borrows a field the primary's own documents did not give (the
#                   premiums, the financials at announcement, the buyer group,
#                   the advisers and the fee-table value a 13E-3 carries) is
#                   taken from another reading of the same deal, and
#                   filledFrom names the reading each came from.
#   the others      status "duplicate", duplicateOf the primary, and their own
#                   reading kept untouched beside readStatus, so nothing read is
#                   lost and the deal is counted once.
#
# Offers that differ across the readings are listed in offerHistory; where
# two readings filed on the same day disagree, the row is flagged, because
# that is a misreading rather than a revised offer.

DEAL_DAYS = 180
SAME_AGREEMENT_DAYS = 7
#: how far apart two readings dated only by their filings, at one price, may be and still be one deal
SAME_PRICE_DAYS = 366


def _same_price(a: dict, b: dict) -> bool:
    """Whether two readings state the same price per share, to the cent."""
    pa, pb = a.get("offerPrice"), b.get("offerPrice")
    return pa is not None and pb is not None and abs(pa - pb) < 0.005

#: fields borrowed together, so a premium never travels without its sentence
#: and a multiple never mixes one reading's share count with another's LTM
_BORROW = (
    ("premiums", ("premium1Day", "premium30DayVwap", "premium52WeekHigh", "premiumBasis", "unaffectedPriceStated", "unaffectedDate", "unaffectedPriceBasis", "premiumStatements"), "premium1Day"),
    ("financials", ("sharesOut", "sharesBasis", "ltmRevenue", "ltmEbitda", "ltmEbit", "netDebt", "ltmPeriodEnd", "balanceSheetDate", "ebitdaBasis", "netDebtBasis", "netDebtProof", "formsUsed"), "ltmRevenue"),
    ("deck", ("buyers", "advisers", "dealValue"), "dealValue"),
)
_NET_DEBT = ("netDebt", "netDebtBasis", "netDebtProof")


def _day(row: dict) -> date | None:
    v = (row.get("announced") or row.get("filed") or "")[:10]
    try:
        return date.fromisoformat(v)
    except ValueError:
        return None


def _original(row: dict) -> date | None:
    """The first agreement of a revised deal, where the row records an amendment of it."""
    if row.get("announcedBasis") != "amended merger agreement" or not row.get("announcedOriginal"):
        return None
    try:
        return date.fromisoformat(row["announcedOriginal"][:10])
    except ValueError:
        return None


def _agreed(row: dict) -> date | None:
    return _day(row) if row.get("announcedBasis") == "merger agreement" else None


#: what a reading's acquirer can be without naming a buyer: a corporate suffix
#: or a holding word on its own, the pieces a split clause leaves ("Holding",
#: "Inc.", "Merger SPV.")
_FRAGMENT = {"holding", "holdings", "inc", "corp", "corporation", "co", "company", "llc", "lp", "ltd", "limited", "parent", "merger", "spv", "gp", "group", "sub", "plc"}


def _defined_as(sentence: str, term: str) -> str | None:
    """The full name a defined term stands for in the agreement sentence: 'Northern Tier Energy GP LLC (“NTI GP”)' for NTI GP."""
    m = re.search(r"\(\s*(?:the\s+)?[“\"]\s*" + re.escape(term.strip()) + r"\s*[”\"]\s*\)", sentence or "", re.I)
    if not m:
        return None
    pieces = [p.strip() for p in re.split(r",\s*", sentence[: m.start()].rstrip(" ,")) if p.strip()]
    if not pieces:
        return None
    name = pieces[-1]
    # "Western Refining, Inc." splits at its comma: the suffix joins the name before it.
    if len(pieces) > 1 and re.fullmatch(r"(?:Inc|Corp|Corporation|LLC|L\.?L\.?C|Ltd|L\.?P|LP|plc|N\.V|S\.A)\.?", name, re.I):
        name = f"{pieces[-2]}, {name}"
    name = re.sub(r"^(?:.*\bby\s+and\s+(?:among|between)\s+)", "", name, flags=re.I)
    return name or None


def _one_edit(a: str, b: str) -> bool:
    """Whether two names differ by at most one letter (a typo on a filer list: 'ReadD' for 'RealD')."""
    if abs(len(a) - len(b)) > 1 or min(len(a), len(b)) < 4:
        return False
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1] <= 1


def names_no_one(row: dict) -> bool:
    """
    Whether a reading's acquirer names no buyer at all: empty, a merger
    vehicle, a fragment of the agreement sentence, or the target and its own
    affiliates. A 13E-3 lists the target's general partner beside the buyer
    ("NTI GP" is Northern Tier Energy GP LLC, Northern Tier's own), and a
    misspelt target ("ReadD Inc." for RealD) is still the target. A name with
    no corporate suffix ("Eli Lilly", "QUALCOMM Incorporated" before the
    suffix list knew "Incorporated") is not one of these: it names someone.
    """
    a = (row.get("acquirer") or "").strip()
    # A clause read as a buyer names no one, as finalize clears it (Battalion
    # Oil's "Luminus Energy Partners Master Fund, LTD.").
    if not a or parse.is_vehicle(a) or parse.is_clause(a):
        return True
    words = parse.norm_name(a).split()
    if not words or all(w in _FRAGMENT for w in words):
        return True
    target = ((row.get("target") or {}).get("name") or "").strip()
    full = _defined_as(row.get("acquirerBasis") or "", a) or a
    for name in {a, full}:
        if target and (parse.same_company(name, target) or parse.same_registrant(name, target)):
            return True
        tw, nw = parse.norm_name(target).split(), parse.norm_name(name).split()
        # The target's own general partner or holding company: its name opens
        # with the target's first word and is a GP ("TransMontaigne GP L.L.C."
        # for TransMontaigne Partners, "Northern Tier Energy GP LLC"), or with
        # its first two words and is a holding company.
        if tw and len(nw) >= 2 and len(tw[0]) > 3 and nw[0] == tw[0] and re.search(r"\bGP\b|General\s+Partner", name, re.I):
            return True
        if len(tw) >= 2 and len(nw) >= 3 and nw[:2] == tw[:2] and re.search(r"\bHoldings?\b", name, re.I):
            return True
        if target and (SequenceMatcher(None, parse.norm_name(name), parse.norm_name(target)).ratio() >= 0.88 or _one_edit(parse.norm_name(name), parse.norm_name(target))):
            return True
    return False


def buyer_named(row: dict) -> str | None:
    """
    The buyer a reading names, as a firm, or None where it names no one (see
    names_no_one) or a name carrying no corporate suffix. Two readings that
    differ only because one holds no buyer are one deal.
    """
    a = (row.get("acquirer") or "").strip()
    if names_no_one(row) or not parse.is_firm(a):
        return None
    return a


def _buyer(row: dict) -> str | None:
    """The buyer a reading names, where it names a firm rather than a vehicle or a defined term."""
    return buyer_named(row)


def _named_in(row: dict, buyer: str) -> bool:
    """Whether a reading's own agreement sentence names this buyer as a party."""
    sentence = row.get("acquirerBasis") or ""
    core = parse.norm_name(buyer)
    return bool(core) and core in parse.norm_name(sentence)


def same_deal(a: dict, b: dict) -> bool:
    """Whether two readings of one target are the same transaction (see above)."""
    # A revised deal is dated by its amendment and keeps the agreement it
    # amended as announcedOriginal: a reading of that agreement, by the same
    # buyer, is the same deal (iRobot's $61.00 of August 2022, revised to
    # $51.75 in July 2023).
    for x, y in ((a, b), (b, a)):
        oa, gy = _original(x), _agreed(y) or _original(y)
        if oa and gy and abs((oa - gy).days) <= SAME_AGREEMENT_DAYS:
            bx, by = _buyer(x), _buyer(y)
            if not (bx and by) or parse.same_company(bx, by) or parse.same_registrant(bx, by):
                return True
    ba, bb = _buyer(a), _buyer(b)
    if ba and bb and not parse.same_company(ba, bb) and not parse.same_registrant(ba, bb):
        # Two buyers are two deals unless both are parties to one agreement:
        # each reading names the other's buyer in its agreement sentence
        # (Medley Management's merger with Sierra Income, to which Medley
        # Capital is also a party).
        if not (_named_in(a, bb) or _named_in(b, ba)):
            return False
    ga, gb = _agreed(a), _agreed(b)
    if ga and gb:
        return abs((ga - gb).days) <= SAME_AGREEMENT_DAYS
    da, db = _day(a), _day(b)
    if not (da and db):
        return False
    if abs((da - db).days) <= DEAL_DAYS:
        return True
    # Neither reading states an agreement, and both state the same price: a
    # transaction statement and its last amendment, filed months apart. Parker
    # Drilling's reverse stock split at $30.00 a share was filed in September
    # 2019 and its final amendment in March 2020, 191 days later; no merger
    # agreement dates either, and two deals at one price within a year for
    # one company are one deal read twice.
    return not (ga or gb or _original(a) or _original(b)) and _same_price(a, b) and abs((da - db).days) <= SAME_PRICE_DAYS


def deal_groups(rows: dict[str, dict]) -> list[list[dict]]:
    """The readings of each transaction, oldest first; a rejected or failed reading is no deal's."""
    by_target: dict[str, list[dict]] = {}
    for r in rows.values():
        if r.get("status") in ("rejected", "error"):
            continue
        cik = str((r.get("target") or {}).get("cik") or "").zfill(10)
        if cik.strip("0"):
            by_target.setdefault(cik, []).append(r)
    groups: list[list[dict]] = []
    for readings in by_target.values():
        readings.sort(key=lambda r: (_day(r) or date.min, r.get("filed") or "", r["id"]))
        mine: list[list[dict]] = []
        for r in readings:
            home = next((g for g in mine if all(same_deal(r, x) for x in g)), None)
            if home is None:
                mine.append([r])
            else:
                home.append(r)
        groups.extend(mine)
    return groups


def _own_flags(row: dict) -> int:
    """
    How many flags a reading raises as a deal of its own: finalize on a copy,
    standing as ok. A duplicate's stored flags are always empty (finalize
    flags only an ok row), so ranking readings by their stored flags made
    the duplicate the cleaner one on the next write, and two readings filed
    the same day swapped places on every run (Satsuma, AlerisLife, Juno and
    seven more, on main as on this branch). A deal that stands with no price a
    share is weighed the same way (Spectrum Brands' two proxies of one day).
    """
    if row.get("status") != "ok":
        return len(row.get("flags") or [])
    return len(finalize(copy.deepcopy(row)).get("flags") or [])


def _primary(group: list[dict], was_primary: set[str] | None = None) -> dict:
    """
    The reading that carries the deal: the latest filed that states an
    offer; on the same day, the one raising fewer flags as a deal of its own
    (_own_flags), then the one that carried the deal on the last write, so
    readings otherwise equal never trade places from one write to the next
    (AlerisLife's $1.31 statement stays the deal over the same day's $1.98
    reading), and last the accession number.
    """
    priced = [r for r in group if r.get("status") == "ok" and r.get("offerPrice") is not None]
    pool = priced or group
    kept = was_primary or set()
    return max(pool, key=lambda r: (r.get("filed") or "", -_own_flags(r), r["id"] in kept, r["id"]))


def reject_cashout_siblings(rows: dict[str, dict]) -> int:
    """
    Every other reading of a transaction one reading shows to be a reverse
    split's cash-out (filings.set_aside_cashout) is rejected with it. A
    rejected reading is no deal's (deal_groups), so without this the reading
    it carried as a duplicate would stand as the deal: Parker Drilling's 2020
    final amendment was rejected and its September 2019 statement, the same
    $30.00 cash-out, became the deal of record. The sibling keeps its own
    reading under statusBeforeCashout and cashoutOf names the reading that
    showed it, so dedupe takes the marking back off before deciding again.
    """
    shown = [r for r in rows.values() if r.get("status") == "rejected" and r.get("cashoutBasis") and not r.get("cashoutOf")]
    n = 0
    for c in shown:
        cik = str((c.get("target") or {}).get("cik") or "").zfill(10)
        for r in rows.values():
            if r is c or r.get("status") in ("rejected", "error") or str((r.get("target") or {}).get("cik") or "").zfill(10) != cik:
                continue
            # The same cash-out read again: one price, and no merger agreement
            # dating the sibling. A merger agreed weeks after a cash-out was
            # filed, at another price, is a deal of its own.
            if not same_deal(r, c) or not _same_price(r, c) or _agreed(r) or _original(r):
                continue
            r["statusBeforeCashout"] = r.get("status")
            r["status"] = "rejected"
            r["error"] = f"a reverse-split cash-out: the same transaction as {c['id']}, whose statement shows it"
            r["cashoutBasis"] = c["cashoutBasis"]
            r["cashoutOf"] = c["id"]
            n += 1
    return n


_GENERIC = frozenset("the a an of and inc corp corporation company co companies holdings holding holdco group llc llp ltd limited lp plc nv sa ag trust partners bancorp financial bancshares bank energy oil gas american america first united national global international new parent sub merger acquisition capital resources health healthcare media realty properties".split())


def _names(*said) -> set[str]:
    """The words of a company's names that are its own: 'Avago Technologies LTD' gives avago and technologies."""
    return {w for s in said if s for w in re.findall(r"[a-z0-9]{3,}", s.lower()) if w not in _GENERIC}


def both_sides(rows: dict[str, dict]) -> int:
    """
    Where both companies in a merger filed, one deal is on file twice, and the
    buyer's copy reads as though the buyer were sold: Avago stood as a company
    sold for $14 billion. Two rows for one day at one price, of different
    companies where one names the other as its acquirer, are such a pair. Which
    is which the names do not settle (Avago's proxy was read as Broadcom buying
    it), so neither is valued until the filings have been read one by one (verified.py).
    """
    by: dict[tuple, list[dict]] = {}
    for r in rows.values():
        r.pop("pairUnsettled", None)
        if r.get("status") == "ok" and r.get("offerPrice") and r.get("announced"):
            by.setdefault((r["announced"], r["offerPrice"]), []).append(r)
    own = lambda r: _names((r.get("target") or {}).get("name"), (r.get("target") or {}).get("nameThen"))  # noqa: E731
    found = 0
    for group in by.values():
        for a, b in combinations(group, 2):
            if (a.get("target") or {}).get("cik") == (b.get("target") or {}).get("cik") or a.get("verified") or b.get("verified") or own(a) & own(b):
                continue
            if _names(a.get("acquirer")) & own(b) or _names(b.get("acquirer")) & own(a):
                a["pairUnsettled"], b["pairUnsettled"] = b["id"], a["id"]
                found += 1
    return found


def _not_its_count(row: dict) -> str | None:
    """
    Whose shares the stated count is of, where they are not the target's. A
    joint proxy counts both companies' shares for its two votes: Abington was
    valued on Susquehanna's 130 million, not its own 20 million.
    """
    basis = row.get("sharesBasis") or {}
    m = re.search(r"(?:shares?|units?)\s+of\s+((?:[A-Z][\w&'’.-]*\s+){1,4}?)(?:Class\s+\w\s+|voting\s+|non-?voting\s+)?(?:common|ordinary|capital|stock|shares)\b", basis.get("phrase") or "")
    # A sum of classes was read with each class's terms, from the target's own capitalisation.
    if not m or basis.get("classes") or basis.get("tag") != "stated in the transaction statement":
        return None
    said, target = m.group(1).strip(), row.get("target") or {}
    flat = lambda s: re.sub(r"[^a-z0-9]", "", (s or "").lower())  # noqa: E731
    called = [target.get("nameThen") or target.get("name")]
    buyer = row.get("acquirer")
    if re.match(r"(?:the\s+)?(?:company|parent|our|class|common|series)\b", said, re.I):
        return None
    if buyer and (flat(said) in flat(buyer) or _names(said) & _names(buyer)) and not _names(said) & _names(*called):
        return said
    # Its name, then or now, or an abbreviation of it: MSLO, G&W, TSFG for The South Financial Group.
    for name in filter(None, called + [target.get("name")]):
        letters = iter(flat("the " + name) if said.startswith("T") else flat(name))
        if flat(said) in flat(name) or _names(said) & _names(name) or all(c in letters for c in flat(said)):
            return None
    # A ticker can spell anything (JAXB is Jacksonville Bancorp's); a name in words is somebody's.
    return None if re.fullmatch(r"[A-Z&]{2,5}", said) else said


def dedupe(rows: dict[str, dict]) -> dict[str, dict]:
    """
    One row per transaction (see above). Idempotent: every earlier marking and
    every borrowed field is taken back off first, so a run that adds a reading
    re-decides the deal from the readings themselves.
    """
    # The readings that carried their deal on the last write (_primary).
    was_primary = {r["id"] for r in rows.values() if r.get("status") != "duplicate" and r.get("readings")}
    for r in rows.values():
        if r.get("cashoutOf"):
            r["status"] = r.pop("statusBeforeCashout", None) or "ok"
            for k in ("cashoutOf", "cashoutBasis", "error"):
                r.pop(k, None)
        if r.get("readStatus"):
            r["status"] = r.pop("readStatus")
        r.pop("duplicateOf", None)
        # A borrowed field is given back only while it is still the donor's
        # value: a field the row has since read for itself stays.
        for f, donor in (r.pop("filledFrom", None) or {}).items():
            if donor in rows and r.get(f) == rows[donor].get(f):
                r.pop(f, None)
        for k in ("dealId", "readings", "offerHistory"):
            r.pop(k, None)
        # A type taken from a borrowed buyer group is worked out again below.
        if r.pop("buyerTypeBasis", None):
            r["buyerType"] = parse.classify_buyer(r.get("acquirer"))
    reject_cashout_siblings(rows)
    ids: dict[str, list[dict]] = {}
    for group in deal_groups(rows):
        primary = _primary(group, was_primary)
        first = min(min(d for d in (_day(r), _original(r)) if d) if (_day(r) or _original(r)) else date.max for r in group)
        primary["dealId"] = f"{str(primary['target']['cik']).zfill(10)}:{first.isoformat() if first != date.max else primary['id']}"
        ids.setdefault(primary["dealId"], []).append(primary)
        if len(group) == 1:
            continue
        primary["readings"] = [{"id": r["id"], "form": r.get("source") or "SC 13E3", "filed": r.get("filed"), "url": r.get("filingUrl"), "status": r.get("status"), "offerPrice": r.get("offerPrice")} for r in group]
        offers = sorted({(r.get("filed") or "", r["offerPrice"]) for r in group if r.get("status") == "ok" and r.get("offerPrice") is not None})
        if len({o for _, o in offers}) > 1:
            primary["offerHistory"] = [{"filed": f, "offerPrice": o} for f, o in offers]
        filled: dict[str, str] = {}
        for what, fields, probe in _BORROW:
            if primary.get(probe) not in (None, [], ""):
                continue
            if "target" in (primary.get("beforeVerified") or {}):
                # The filer is not the company bought (Coca-Cola Enterprises kept Europe): its accounts were taken off this row, and another reading of the same filer has no others to lend.
                break
            candidates = [r for r in sorted(group, key=lambda r: r.get("filed") or "", reverse=True) if r is not primary and r.get(probe) not in (None, [], "")]
            if what == "premiums":
                # A premium belongs to the offer it was stated for: a reading
                # of the same offer may lend its premium, a reading of a
                # different offer never does (iRobot's $51.75 is not 22% over
                # anything: the 22% was the $61.00 offer's).
                po = primary.get("offerPrice")
                candidates = [r for r in candidates if po is None or r.get("offerPrice") is None or abs(r["offerPrice"] - po) <= 0.005 * po]
            donor = next(iter(candidates), None)
            if donor:
                # A net debt is lent only where the lender's was proved, and
                # never to a row whose own reading gave the reason it has none.
                lent = [f for f in fields if f not in _NET_DEBT or (donor.get("netDebtProof") and not primary.get("netDebtWhy"))]
                for f in lent:
                    if donor.get(f) not in (None, [], "") and primary.get(f) in (None, [], ""):
                        primary[f] = donor[f]
                        filled[f] = donor["id"]
        # The deal's buyer, where the primary's own reading names none (a
        # 13E-3 that lists the target's general partner, a clause fragment):
        # the latest reading that names one, and filledFrom says which.
        if names_no_one(primary):
            named = next((r for r in sorted(group, key=lambda r: r.get("filed") or "", reverse=True) if r is not primary and buyer_named(r)), None)
            if named:
                primary["acquirer"] = named["acquirer"]
                filled["acquirer"] = named["id"]
        # A merger proxy's buyer type is read off the merger vehicle's name; a
        # buyer group borrowed from the deal's 13E-3 that names a sponsor fund
        # says more (Dell: Denali Holding Inc. read as strategic, with Silver
        # Lake Partners in the group). It only ever moves a row to sponsor.
        if primary.get("dealType") == "public merger" and parse.group_buyer_type(primary.get("buyers")) and primary.get("buyerType") != "Financial sponsor":
            primary["buyerType"] = "Financial sponsor"
            primary["buyerTypeBasis"] = "a financial sponsor among the buyer group the deal's Schedule 13E-3 names"
        if filled:
            primary["filledFrom"] = filled
        for r in group:
            if r is primary:
                continue
            r["readStatus"] = r.get("status")
            r["status"] = "duplicate"
            r["duplicateOf"] = primary["id"]
            r["dealId"] = primary["dealId"]
    # Two deals for one target dated the same day (a contested sale read with
    # one agreement date) keep one identity each: the later primary's carries
    # its buyer (Neff: H&E Equipment Services and United Rentals).
    for did, prims in ids.items():
        if len(prims) < 2:
            continue
        for p in sorted(prims, key=lambda r: (r.get("filed") or "", r["id"]))[1:]:
            slug = re.sub(r"[^a-z0-9]+", "-", parse.norm_name(p.get("acquirer") or p["id"])).strip("-")[:40] or p["id"]
            new = f"{did}:{slug}"
            for r in rows.values():
                if r.get("dealId") == did and (r is p or r.get("duplicateOf") == p["id"]):
                    r["dealId"] = new
    return rows


def line(row: dict) -> str:
    """One row as the run log prints it."""
    name = parse.pretty(row["target"]["name"])[:30]
    if row["status"] != "ok":
        return f"{name:<30} {row['announced']}  {row['status']}" + (f": {row.get('error', '')}" if row.get("error") else "")
    offer = f"${row['offerPrice']:,.2f}" if row.get("offerPrice") is not None else "no price"
    mult = f"{row['evLtmEbitda']:.1f}x EBITDA" if row.get("evLtmEbitda") is not None else ("n.a. EBITDA" if row.get("ltmEbitda") is None else "neg. EBITDA")
    prem = f"{row['premium1Day']:.0%} premium" if row.get("premium1Day") is not None else "no premium stated"
    flag = "  [check]" if row.get("flags") else ""
    return f"{name:<30} {row['announced']}  {offer:>9}  {mult:<14} {prem}{flag}"


# ── writing ──────────────────────────────────────────────────────────────────

METHOD = {
    "source": "SEC EDGAR: Schedule 13E-3 transaction statements and the proxy statements attached to or filed with them (dealType take-private), and DEFM14A / DEFM14C definitive merger proxies found through the quarterly form index (dealType public merger); XBRL company facts for the target's financials",
    "acquirer": "for a take-private, the buyer a page names from the 13E-3 filer list; for a merger proxy, the first named party of the merger agreement sentence that is neither the target nor a merger vehicle (acquirerBasis is the sentence), null where the parties are named only by defined term or the reading names no one (a sentence fragment such as 'Inc.', the merger vehicle, the target's own general partner, a party the sentence itself says is acquired, or a merger vehicle the sentence calls another party's wholly owned subsidiary; a subsidiary whose parent the sentence names as a company gives way to that parent, and any other subsidiary that is not a merger vehicle stays the buyer); the primary then takes the buyer the latest reading of the deal names (filledFrom.acquirer). acquirerReader is the version of this rule",
    "target": "the company whose holders are paid: for a merger proxy, the registrant, under the name it filed under (the form index; currentName is EDGAR's name today, where the company has since been renamed, often for the vehicle merged into it), unless the proxy pays another company's holders in the registrant's own stock (its own holders exchanged only into its successor, 'New Medtronic', count as paid by no one) or puts a split-off to its own holders, when the row is set aside (status) with targetBasis the sentences; for a take-private, the subject company the deck index or the 13E-3 filer list names, and a statement the deck index files under another deal takes that deal's subject. targetReader is this rule's version",
    "dealId": "one transaction: the target's CIK and the date of its earliest reading. A deal read from several filings (a 13E-3 and its proxy, a proxy and its supplement) has one primary row, the latest filing to state an offer; the others are status 'duplicate' with duplicateOf the primary and their own reading kept under readStatus. readings lists every filing of the deal, offerHistory the offers they state where they differ, filledFrom the reading each borrowed field came from. Two buyers each named by the filings are two deals, unless each is a party to the other's agreement; a second deal for one target that starts on the same day carries its buyer after the date",
    "status": "ok, duplicate (another reading of a deal on file under duplicateOf), no-offer (read, no per-share cash figure stated), no-consideration (an acquirer-side vote: the filer's own holders voted on issuing shares, or a joint proxy whose registrant issues the shares and so is the buyer, acquirerSideBasis the sentences that say so, or a proxy that pays another company's holders in the registrant's own stock, targetBasis the sentences), rejected (a blank-check shell, a fund reorganisation, a split-off the registrant puts to its own holders (targetBasis), a tender offer for warrants, notes or dividend-bearing preferred stock rather than the company's equity, or a reverse-split cash-out of fractional holdings with no sale of the company (cashoutBasis the sentence; every other reading of the same transaction with it, cashoutOf naming the reading that showed it): not a precedent transaction; error says which, and securitiesSought the class the 13E-3 cover names) or error",
    "announced": "the merger agreement date as stated in the transaction statement; the 13E-3 filing date when no agreement date is stated (announcedBasis). announcedReader is the date rule's version: 2 reads only the deal's own agreement (a merger, arrangement, transaction, implementation or business combination agreement, or the purchase, sale, contribution or share exchange agreement of an asset sale or share purchase), never a credit, settlement, lease, confidentiality, voting or financing agreement the proxy recites. A date moves only when that version, the target or the classification does, and the LTM financials move with it",
    "reverseMergerBasis": "dealType 'reverse-merger': the proxy states that a private company's holders will own the majority (60% or more) of the listed company and its current holders the rest; the sentence and both stakes are kept. Such a row is not a control acquisition of the listed company",
    "spacEvidence": "for a merger proxy, how often its documents mention a trust account, an initial business combination, a blank-check company and a special purpose acquisition company; a proxy with at least 100 of the first and 5 of any other is a de-SPAC and rejected (spacRule 2), whatever its counterparty is called",
    "offerPrice": "per-share cash consideration as stated in the filing: the figure stated most often (offerBasis is the phrase matched), never a proposal, framework or bid the background recites, the issuer's own repurchase or self-tender, a share count printed with a dollar sign, the company's own sale of shares in a placement or an offering, or a payment per $1,000 of a debt security's principal; a stored price the reader now refuses everywhere is withdrawn and offerWithdrawn says why, and a row that had none stands as a deal again once one is read where its holders are paid (offerReader 7)",
    "offerImplied": "the whole offer per share (offerReader 4): the cash of an all-cash deal, or a package with stock, an all-stock deal included, at the value its filing states for it on the last trading day before the announcement, as the agreed price or on a date near the agreement ('stated', offerImpliedDate), or as the filing works it from its own parts, an exchange ratio times the acquirer's stated close, plus any cash ('computed from stated components'). A value stated only at the proxy's practicable date is never the offer, no ratio is assumed and no price looked up: such a row carries offerUnresolved instead. offerComponents keeps every part with its passage and document; consideration is 'stock' where no cash is part of the package. premiumTie says whether the premium was checked against the whole offer: a stock package's premium is checked only on the day the package is valued, or where its stated price reproduces it",
    "statedTotal": "the value of a package with shares where the filing prints it and cash + exchange ratio x the buyer's printed share price reproduces it to the cent: the day, the buyer's price assumed, and the passage. Only a reader version where none was found, which is not to say the filing gives none",
    "impliedValue": "what the filing says the whole package was worth on the last trading day before the deal, in a sentence or in a price table whose rows prove one exchange ratio; used where offerImplied and statedTotal give nothing, and not where a stated premium contradicts a table",
    "announcement": "what the target's own releases of the days around the deal (8-K, 425, 6-K and their exhibits) said it was worth, by label: equity, enterprise, headline (the figure put on the deal, with whether debt is said to be inside it), debt and perShare, each with its passage and document. As read, and by itself it values nothing",
    "announcedDiffers": "a figure read under one of those labels that is unlike anything on the row, so not printed: most are another thing's (the two companies together, what the buyer manages). For whoever reviews the row",
    "verifiedLeft": "what the last write left in each field an individual reading corrected, by which a fresh reading is told from an old correction",
    "announcedValue": "the same three figures kept apart, and whether the rest of the row bears them out (stands, because). An equity value that stands values a deal whose package the proxy does not; an enterprise value that stands is used where no net debt was read (evBasis). One that does not stand is used nowhere, and is printed only where it is within a quarter or so of the row's own value; every reading, printed or not, is on announcement",
    "verified": "figures read individually in the filings, by an AI agent and not a person, where no rule could settle them (data/precedent-verified.curated.json), each beside the words and the document that give it; scripts/precedent-verified.py checks the words. What the reader had is kept in beforeVerified",
    "counterpartOf": "a buyer's own proxy, or one step of a purchase, for a deal whose target has its own row: the row that carries the value. pairUnsettled: both companies' filings are on file and which was bought has not been settled, so neither is valued",
    "reverseSplit": "shares combined between the cover the count comes from and the deal, with the ratio, the day and the passage; the count after it is used",
    "offerCurrency": "the currency offerPrice is stated in, where it is not US dollars: CAD for Turquoise Hill's C$43.00. No equity value, enterprise value or multiple is drawn from such a price unless a filing gives it in US dollars",
    "wholePrice": "for a package with shares that the filing does not value: what its wording says offerPrice is, with the passage. cash (all the holders are paid), choice (all in cash, in place of the shares), value (the filing's value for the whole package), part (paid together with shares), or null where the wording settles nothing",
    "premiums": "as the filing states them for its own deal, to the unaffected close (the last trading day before the news, as the filing defines it), the 30-trading-day VWAP and the 52-week high; a financial adviser's analysis (an illustrative range, comparable deals), an earlier proposal and the terms of another instrument (a capped call's cap, a conversion, exercise or strike price) are never read as the deal's premium, nor, for an all-cash deal, a statement whose reference price plus its premium is not the final offer to within two points (another bid's), unless it names the agreed consideration; a proposal's statement (proposal true) is the deal's premium only where it names the agreed offer, is measured to the unaffected price, makes the agreed offer from its stated reference price (fitsOffer), names the proposal only as the day its reference ends (proposalReference), or whose only proposal word is the filing's preliminary proxy (proposalDocument), and a row with no other statement carries no premium (premiumReader 7). premiumStatements lists every statement kept with its document, premiumsSetAside the ones left out and why, premiumBasis the sentences chosen. A 30-day VWAP or 52-week-high premium measured to the same day as a kept unaffected statement is kept with sharesReference true, and fills only a basis the agreement window left empty; a premium is borrowed from another reading only where that reading states the same offer",
    "unaffectedGapDays": "days from unaffectedDate to announced; a row whose gap exceeds 90 days is flagged 'long-unaffected-window: ...' with its premiums in doubt, and keeps the filing's own unaffected price. premiumPreAnnouncement (and its date) is the premium the filing states to the last close before the announcement, where it states one",
    "announcedBasis": "merger agreement (the agreement's date as stated), amended merger agreement (a revised deal: the latest amendment or restatement, where the filings state that it revised the agreed price to the row's offer; announcedOriginal the first agreement's date, which also dates the deal's dealId) or filing date (no agreement date stated)",
    "unaffectedPrice": "the closing price the filing states for the unaffected date (unaffectedPriceMethod 'stated', unaffectedDate the date); for an all-cash deal whose filing states only the percentage, offer / (1 + premium1Day) ('computed from the offer and the stated premium'); none for a deal paid partly in stock. vwap30 and high52 are offer / (1 + premium), all-cash deals only",
    "financials": "USD millions; sharesOut from the transaction statement when the company facts carry no count at announcement: the count of shares (common, ordinary or Class A) or common units it states as outstanding, never of ADSs, the most often stated; a count of shares issuable under or underlying options, awards, RSUs, warrants, convertibles or plans, reserved, held in treasury, authorized, a holding stated as a percentage of the outstanding, a count of preferred stock, or a count of another company's shares (one whose words name an issuer other than the target) is passed over, and where the statement gives no other there is no count and no equity value; a count is the target's when its words name the target by its name, the name its own filing's cover gives (a former name), a ticker or a short name the documents define for it, and a count that names the target beats one that names no one; where the documents state the count of each of the target's share classes, the count is the sum of the classes the filing shows receive the merger consideration (sharesBasis.classes names them and sharesBasis.terms quotes the clause), a class it shows has no economic interest, is cancelled for no consideration or is paid a nominal sum for its votes is left out and named with the reason (sharesBasis.excluded), a class exchanged into the paid class before the merger counts with it, where the filing prices each class reliably each is counted at its own price (sharesBasis.classPrices, with the passage), and a class whose terms it does not show leaves no count and no equity value (statedSharesClasses.why); LTM to the last fiscal period end on or before announcement, from what was filed on or before it (no later 10-Q, 10-K or restatement; a figure first filed after is left out and filedAfterAnnouncement names it) (fiscal year + YTD - prior YTD, the prior YTD on the fiscal year's basis: from the annual filing's own quarters where it tags them; else, for a year a later filing restates, as filed with the year; else as the current filing restates it), EBITDA = operating income + D&A, net debt = debt - cash and short-term investments at the same balance sheet; sharesOut = cover-page shares (dei) at the last cover date on or before announcement, millions; a tagged count of ten billion or more that is 1,000 times the count the transaction statement states in full is read in thousands (sharesBasis.scaled). Revenue is the filed total: a larger Revenues figure for the same period replaces a part of it (a REIT's contract revenue beside its rent). A figure under $1m keeps thousands, so 0.0 means the filing says zero. companyFactsMissing is the day EDGAR last answered that it has no company facts for the target; such a row keeps what it has and is asked again after 183 days",
    "values": "equityValue = the whole price per share x sharesOut (equityValueBasis says what the price is): for an all-cash deal the offer; for one that includes shares, the value the filing gives the package nearest the agreement and within 14 days of it, or the price read where the filing's own words (wholePrice) or its own premium show it is all a holder is paid; and none, with the reason in flags, where the price is the cash part alone or may be, or where the row was read individually in the filings and held: sharesOut is a count of shares, never of ADSs, and an offer quoted only per ADS with no ratio stated gives no equity value; where sharesBasis.classPrices prices the classes apart, equityValue is the sum of each class's count times its own price (a class priced at the offer at the offer per share); ev = equityValue + netDebt, and there is none where netDebt is withheld (netDebtWhy says why), never the equity value in its place; no multiple is drawn where it is nil or negative (flagged, multiples in doubt); dealValue = the aggregate value from the filing-fee table, kept as a cross-check; evLtmEbit = ev / ltmEbit, LTM operating income to ltmEbitEnd, kept whether or not EBITDA could be built",
    "periods": "each multiple has one period: EV at the deal against LTM revenue to ltmRevenueEnd (revenueTag the concept read), or against LTM EBITDA to ltmEbitdaEnd, whose operating income and D&A end within a week of each other: the latest twelve months both are filed for, which can be the fiscal year where the filer stopped tagging one of them in its next 10-Q. An EBITDA above the revenue is flagged, multiples in doubt. Revenue and D&A fall back to a utility's or a goods company's own concepts only where none of the usual ones is current. netDebt is the borrowing on the balance sheet the target printed, less cash and short-term investments, where its liabilities add up line by line; else from tags that give both sides of the debt; else none, with netDebtWhy the reason, as for a bank, an insurer or a lender (netDebtBasis lists the lines, netDebtProof says which reading). Lease liabilities, preferred stock and minority interests are not in it. On rows read before version 7, netDebtCheck is what the company facts tag at the balance sheet date against the debt read: a larger debt liability not read ('larger'), or LongTermDebt read beside a current concept with no non-current one ('doubled'); netDebt is not changed, and where the difference exceeds a tenth of EV the row is flagged, multiples in doubt. ltmImpairment is the impairment the filing tags inside the EBITDA's twelve months; at 10% of EBITDA or more the row is flagged and doubt includes 'ebitda'",
    "revisions": "every change a run made to a sourced figure or the acquirer (offer, consideration, deal value, premiums and the unaffected price, shares, LTM revenue, EBITDA and EBIT, net debt): run, field, from, to and cause (a reader version moving forward, a target re-identified, a reclassification, or read again), newest 20 kept. A re-read that fails, or that loses a figure without one of those causes, keeps the prior reading (readErrors says so); a run that would withdraw a figure from more than 5% of the rows carrying it is refused (scripts/precedent_transactions/guard.py)",
    "startedFrom": "the dataset this run started from, which is the precedent guard's baseline: 'published main' (the commit, and the precedent file's generatedAt and sha256), or 'seed' for a review run started from another branch's copy of this file and the merger index (its ref and commit, the seed file's generatedAt and sha256, and the main it replaced). A seeded run's kept figures and revisions are relative to the seed, not to main, and a seeded run is never published on the scheduled branch (scripts/precedent-seed.mjs). 'file on disk' is a run outside the workflow",
    "flags": "rows whose figures fail a sanity check (stock in the consideration, equity value far from the fee-table value, a premium above 150%, multiples out of range) are kept but flagged, and select() leaves them out",
}


def write(rows: dict[str, dict]) -> dict:
    """
    Finalize every row, order the file most recent first, and write it, after
    guard.py has put back what this run lost without a reason and checked that
    no field loses too much at once (GuardRefused leaves the file as it was).
    """
    for r in rows.values():
        verified.apply(r)
    both_sides(rows)
    dedupe(rows)
    if _baseline:
        report = guard.protect(_baseline, rows)
        guard.check(_baseline, rows, report)
    ordered = sorted((finalize(r) for r in rows.values()), key=lambda r: (r.get("announced") or "", r["id"]), reverse=True)
    for r in ordered:
        verified.seal(r)
        guard.settle(_baseline.get(r["id"]) if _baseline else None, r)
    counts = {
        "transactions": len(ordered),
        "deals": sum(1 for r in ordered if r.get("status") != "duplicate"),
        "duplicates": sum(1 for r in ordered if r.get("status") == "duplicate"),
        "withOffer": sum(1 for r in ordered if r.get("offerPrice") is not None),
        "withMultiples": sum(1 for r in ordered if r.get("evLtmEbitda") is not None),
        "withRevenueMultiple": sum(1 for r in ordered if r.get("evLtmRev") is not None),
        "withPremium": sum(1 for r in ordered if r.get("premium1Day") is not None),
        "flagged": sum(1 for r in ordered if r.get("flags")),
        "noOffer": sum(1 for r in ordered if r.get("status") == "no-offer"),
        "noConsideration": sum(1 for r in ordered if r.get("status") == "no-consideration"),
        "rejected": sum(1 for r in ordered if r.get("status") == "rejected"),
        "errors": sum(1 for r in ordered if r.get("status") == "error"),
        "takePrivates": sum(1 for r in ordered if r.get("dealType") == "take-private"),
        "publicMergers": sum(1 for r in ordered if r.get("dealType") == "public merger"),
        "reverseMergers": sum(1 for r in ordered if r.get("dealType") == "reverse-merger"),
    }
    out = {
        "generatedAt": datetime.now(timezone.utc).replace(microsecond=0, tzinfo=None).isoformat() + "Z",
        "startedFrom": started_from(),
        "method": METHOD,
        "counts": counts,
        "transactions": ordered,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(out, indent=1) + "\n")
    return out
