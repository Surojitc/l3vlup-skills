"""
The deals the deck index cannot see: public mergers, and take-privates before 2020.

data/decks.auto.json only reaches back to 2020, and a Schedule 13E-3 is only
filed when an affiliate sits on the buy side, so a database built from it alone
skews recent, small and often distressed. It leaves out the strategic deals a
sector banker actually cites, and it leaves out every take-private filed before
2020.

Both gaps are filled from EDGAR's own quarterly form index, which lists every
filing of every form. Three of them are read here: the definitive merger proxy
(DEFM14A, or DEFM14C where the vote is taken by written consent) for
public-target mergers, and the going-private statement (SC 13E3) for the older
take-privates.

  the index      each quarter is about 57 MB, so it is streamed and filtered
                 line by line, and only the rows of those three forms are kept,
                 cached to data/merger-index.auto.json. A closed quarter is
                 read once and never downloaded again, and `forms` narrows
                 which of the cached types a pass reads.
  the subject    a 13E-3 is filed jointly, so the index prints a line per filer
                 and one statement arrives as several rows with different CIKs:
                 the company being bought, the vehicle buying it, the sponsor,
                 sometimes a named person. The rows are grouped by accession
                 and the filing's own index page says which filer is the
                 subject company, because only that one has the XBRL facts the
                 row needs. Where the page names no subject the filers are
                 tried in order and the first that files its own periodic
                 reports is taken. subjectBasis says which of those it was.
  the rejects    a de-SPAC vote is not a precedent transaction and there are
                 hundreds of them, so blank-check shells go by name before a
                 request is spent and by SIC once the filer is known; so do
                 closed-end fund reorganisations, and any filer already in the
                 database from its own 13E-3 for the same deal.
  the read       the same reading in every case (filings.read_documents), over
                 a different document list. A DEFM14A is the proxy, not a
                 wrapper around one, so its list is its own primary document; a
                 13E-3 gets the statement, its (a) exhibits and the target's
                 own proxy, which is the list a deck-index take-private gets.
                 Those run to tens of megabytes, hence the raised fetch cap.
  acquirer       there is no buyer group to rank in either case, so it is
                 parsed from the merger agreement sentence ("by and among Acme
                 Corporation, Bolt Merger Sub, Inc. and Target Inc."): the
                 first named party that is neither the target nor a merger
                 vehicle. acquirerBasis is the sentence it was read from, and
                 both are null where no party is named rather than guessed at.
  consideration  a public merger is frequently cash and stock, or all stock.
                 Stock in the consideration means a per-share cash figure is
                 not the price, so finalize flags the row and the multiples are
                 not to be used. The premium the filing states is still good,
                 and is kept.

buyers, advisers and the fee-table dealValue come from the deck index and no
filing here carries them, so rows read from the form index leave them out
rather than inventing them.

A proxy in which the filer's own holders vote on issuing shares rather than on
being acquired yields no per-share figure for the filer, correctly: it is an
acquirer-side vote, and it is recorded as status "no-consideration" so the
counts say how many of these the run met.
"""

from __future__ import annotations

import html
import json
import os
import re
import sys
import time
import urllib.request
from datetime import date, datetime, timedelta, timezone

from . import database, filings, parse

INDEX = database.DATA / "merger-index.auto.json"
FULL_INDEX = "https://www.sec.gov/Archives/edgar/full-index"

#: the definitive merger proxies (a vote at a meeting, and by written consent)
#: and the going-private statement. The transaction statement is how a
#: take-private before 2020 is found at all: the deck index that supplies the
#: newer ones only reaches back that far.
FORMS = ("DEFM14A", "DEFM14C", "PREM14A", "PREM14C", "SC 13E3")

#: the preliminary merger proxies. They are read only when filed in the last
#: PRELIM_DAYS: an older deal has its definitive proxy on file already, and the
#: point of reading them is to put a deal on the tape weeks before that proxy.
PRELIMINARY = ("PREM14A", "PREM14C")
PRELIM_DAYS = 270

#: form.idx is fixed width, and the form type occupies the first field. A form
#: type with a space in it ("SC 13E3") cannot be read by splitting on spaces.
FORM_COLS = 17

#: a merger proxy is the whole document, not a wrapper: tens of megabytes
DOC_CAP = 48_000_000

#: 13E-3 and DEFM14A are filed weeks apart for the same deal
DUP_DAYS = 180

#: the forms a company files about itself. A buyout vehicle files none of them
#: and neither does a person, so filing them is what marks the company whose
#: financials the row needs.
_REPORTS = {"10-K", "10-K405", "10-KSB", "10-KT", "10-Q", "10-QSB", "20-F", "40-F"}

#: how many filers are worth a submissions request before the first is taken
_TRIES = 5

#: the de-SPAC rule a row was judged by. Version 1 rejected a proxy whose
#: merger agreement named a counterparty called "... Acquisition Corp.", which
#: took Synopsys's merger subsidiary for a shell and threw out its purchase of
#: Ansys with 60 other strategic and sponsor deals; those rows are read again.
SPAC_RULE = 2
_OLD_DESPAC = "de-SPAC: the counterparty is a blank-check shell"


def wrongly_rejected(row: dict) -> bool:
    """A row the name-only de-SPAC rule rejected, to be read again under the evidence rule."""
    return row.get("status") == "rejected" and row.get("error") == _OLD_DESPAC and (row.get("spacRule") or 1) < SPAC_RULE


# ── the quarterly form index ─────────────────────────────────────────────────


def quarters(since: int, through: date | None = None) -> list[str]:
    """Every quarter from the first of `since` to the one `through` falls in, as '2024Q1'."""
    end = through or date.today()
    out = []
    for y in range(since, end.year + 1):
        for q in range(1, 5):
            if y == end.year and q > (end.month - 1) // 3 + 1:
                break
            out.append(f"{y}Q{q}")
    return out


def _form_of(line: str) -> str:
    return line[:FORM_COLS].strip() if line else ""


def parse_index_line(line: str) -> dict | None:
    """
    One fixed-width form.idx row to a candidate. The company name carries
    spaces and the file name does not, so the line is split from the right:
    file name, date, CIK, and everything before them is form plus name.
    """
    form = _form_of(line)
    parts = line[FORM_COLS:].rstrip().rsplit(None, 3)
    if not form or len(parts) != 4:
        return None
    name, cik, filed, file_name = parts
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", filed) or not cik.isdigit():
        return None
    accession = file_name.rsplit("/", 1)[-1].removesuffix(".txt")
    if not re.fullmatch(r"\d{10}-\d{2}-\d{6}", accession):
        return None
    return {"form": form, "name": name.strip(), "cik": cik.zfill(10), "filed": filed, "accession": accession, "file": file_name}


class EmptyIndex(RuntimeError):
    """EDGAR answered with the index's header and no rows under it."""


def read_quarter(quarter: str, tries: int = 4) -> list[dict]:
    """
    The FORMS rows of one quarterly form index, streamed.

    The file is about 57 MB and a single response is capped well below that, so
    it is read here in chunks and split on newlines, never held whole. A
    transfer that long gets cut off now and then, and a truncated quarter would
    silently lose deals, so a failed read starts the quarter again rather than
    keeping what it got. The index is ordered by form type, so once the read is
    past the last of FORMS there is nothing left to find; the ordering is
    checked as it goes and the shortcut is dropped if the file ever comes back
    unsorted.

    A file with no rows of any form at all is no index: on 5 December 2026
    EDGAR answered 200 for 2012 Q2, Q3 and Q4 with the header alone. That is
    read again like a cut-off transfer and, if it stays empty, raised as
    EmptyIndex rather than returned as a quarter without deals.
    """
    year, q = quarter.split("Q")
    url = f"{FULL_INDEX}/{year}/QTR{q}/form.idx"
    last: Exception | None = None
    for attempt in range(tries):
        # The same polite gap every other request keeps, before a download that
        # holds the connection open for a while.
        time.sleep(0.15 + 2.0 * attempt)
        req = urllib.request.Request(url, headers={"User-Agent": filings.UA, "Accept": "text/plain"})
        out: list[dict] = []
        prev, ordered, seen, listed = "", True, False, 0
        buf = b""
        try:
            with urllib.request.urlopen(req, timeout=300) as res:
                while True:
                    chunk = res.read(1 << 20)
                    if not chunk:
                        break
                    buf += chunk
                    lines = buf.split(b"\n")
                    buf = lines.pop()
                    stop = False
                    for raw in lines:
                        line = raw.decode("utf-8", "ignore")
                        form = _form_of(line)
                        if not form or form.startswith("-"):
                            continue
                        if "edgar/data/" in line:
                            listed += 1
                        if form < prev:
                            ordered = False
                        prev = form
                        if form in FORMS:
                            seen = True
                            row = parse_index_line(line)
                            if row:
                                out.append(row)
                        elif ordered and seen and form > max(FORMS):
                            stop = True
                            break
                    if stop:
                        break
        except Exception as e:  # noqa: BLE001
            last = e
            print(f"  {quarter}: {type(e).__name__}, reading it again", file=sys.stderr, flush=True)
            continue
        if listed == 0:
            last = EmptyIndex(f"{quarter} form index came back with no rows")
            print(f"  {quarter}: the index came back with no rows, reading it again", file=sys.stderr, flush=True)
            continue
        return out
    if isinstance(last, EmptyIndex):
        raise last
    raise RuntimeError(f"{quarter} form index could not be read: {last}")


def quarter_end(quarter: str) -> date:
    """The last day of a quarter such as '2026Q3'."""
    y, q = int(quarter[:4]), int(quarter[-1])
    return (date(y + (q == 4), (q * 3) % 12 + 1, 1) - timedelta(days=1))


def index(since: int = 2020, refresh: bool = False, today: date | None = None) -> list[dict]:
    """
    Every filing of a form in FORMS since `since`, from the cache where a
    quarter is already there and closed, from EDGAR otherwise. The quarter
    now running is always re-read, because it grows every day, and a quarter
    last read while it was still running is read once more after it closes,
    and only then kept as it is: its later filings were not in the index yet.
    Read only while open, 2026Q3 lost DoubleVerify's and Finward Bancorp's
    September proxies for good. `readOn` records the day each quarter was
    read.
    """
    cache: dict = {}
    read_on: dict | None = None
    stored_forms: list[str] = list(FORMS)
    if INDEX.exists():
        try:
            stored = json.loads(INDEX.read_text())
            cache = stored.get("quarters") or {}
            read_on = stored.get("readOn")
            stored_forms = stored.get("forms") or ["DEFM14A", "DEFM14C", "SC 13E3"]
        except Exception:  # noqa: BLE001
            cache = {}
    today = today or date.today()
    current = f"{today.year}Q{(today.month - 1) // 3 + 1}"
    # A file written before a form was added to FORMS lacks that form's rows in
    # every cached quarter. The quarters the preliminary window reaches are read
    # once more; older ones keep what they hold, since no form added later is
    # read that far back.
    stale_forms = INDEX.exists() and read_on is not None and set(FORMS) - set(stored_forms)
    if stale_forms:
        horizon = (today - timedelta(days=PRELIM_DAYS + 92)).isoformat()
        read_on = {q: d for q, d in read_on.items() if quarter_end(q).isoformat() < horizon}
    if read_on is None:
        # A file from before readOn says nothing of when a quarter was read.
        # The quarters the monthly runs saw while open are the recent ones, so
        # every quarter ending in the last year is read once more (a handful of
        # requests), and the older ones, first read long after they closed,
        # stand.
        horizon = (today - timedelta(days=366)).isoformat()
        read_on = {q: quarter_end(q).isoformat() + "+" for q in cache if quarter_end(q).isoformat() < horizon}
    rows: list[dict] = []
    changed = False
    for quarter in quarters(since, today):
        final = quarter in read_on and read_on[quarter] > quarter_end(quarter).isoformat()
        if quarter in cache and quarter != current and final and not refresh:
            rows.extend(cache[quarter])
            continue
        print(f"reading the {quarter} form index ...", file=sys.stderr, flush=True)
        held = cache.get(quarter)
        try:
            got = read_quarter(quarter)
        except EmptyIndex as e:
            # A quarter's index only grows, so an empty answer is EDGAR's
            # fault, not news. What was read before stands, and is read again
            # next time; a quarter never read, and closed, stops the run.
            if held is not None:
                print(f"::warning::{e}; the {len(held)} filings read before are kept and the quarter will be read again", flush=True)
                rows.extend(held)
                continue
            if quarter_end(quarter) >= today:
                got = []
            else:
                raise
        seen = {r["accession"] for r in got}
        dropped = [r for r in (held or []) if r["accession"] not in seen]
        if dropped:
            # A filing read before is missing from this answer. An index only
            # grows, so keep every filing either read saw, and do not count the
            # quarter as read: a short answer from EDGAR never replaces a whole one.
            got = got + dropped
            print(f"::warning::{quarter} form index came back without {len(dropped)} filings read before; both reads are kept and the quarter will be read again", flush=True)
            cache[quarter] = got
            changed = True
            rows.extend(got)
            continue
        cache[quarter] = got
        read_on[quarter] = today.isoformat()
        changed = True
        rows.extend(got)
        print(f"  {quarter}: {len(got)} filings", file=sys.stderr, flush=True)
    if changed:
        INDEX.parent.mkdir(parents=True, exist_ok=True)
        generated = datetime.now(timezone.utc).replace(microsecond=0, tzinfo=None).isoformat() + "Z"
        INDEX.write_text(json.dumps({"generatedAt": generated, "source": f"{FULL_INDEX}/<year>/QTR<n>/form.idx, {' and '.join(FORMS)} rows only", "forms": list(FORMS), "readOn": dict(sorted(read_on.items())), "quarters": dict(sorted(cache.items()))}, indent=1) + "\n")
    rows.sort(key=lambda r: (r["filed"], r["accession"]))
    return rows


# ── what has already been counted ────────────────────────────────────────────


def duplicate_of(cand: dict, take_privates: dict[str, list[tuple[str, str]]]) -> str | None:
    """
    The 13E-3 row for the same deal, when there is one. A take-private files
    both the transaction statement and the merger proxy, weeks apart, so the
    same deal would otherwise be counted twice. The same filer plus an
    announcement within six months is close enough: no company does two of
    these at once.
    """
    for announced, deal_id in take_privates.get(cand["cik"], []):
        try:
            gap = abs((date.fromisoformat(cand["filed"]) - date.fromisoformat(announced[:10])).days)
        except ValueError:
            continue
        if gap <= DUP_DAYS:
            return deal_id
    return None


def take_private_deals(stored: dict[str, dict]) -> dict[str, list[tuple[str, str]]]:
    """CIK to the (announcement date, accession) of each 13E-3 row it filed, for the duplicate check."""
    out: dict[str, list[tuple[str, str]]] = {}
    for row in stored.values():
        if (row.get("source") or "SC 13E3") != "SC 13E3":
            continue
        cik = str((row.get("target") or {}).get("cik") or "").zfill(10)
        if not cik.strip("0"):
            continue
        out.setdefault(cik, []).append((row.get("announced") or row.get("filed") or "", row.get("id") or ""))
    return out


# ── the subject company of a going-private statement ─────────────────────────

#: one filer of a filing index page. EDGAR gives each its own companyInfo
#: block, with the role in brackets after the name and the CIK in the link.
_PARTY_BLOCK = re.compile(r'<div class="companyInfo">(.*?)</div>', re.S | re.I)
_PARTY_HEAD = re.compile(r'<span class="companyName">\s*(.*?)\s*<acronym', re.S | re.I)
#: the name is everything before the role, and a name can carry brackets of
#: its own ("Acme (Jersey) Ltd"), so the role is the last bracketed piece
_PARTY_ROLE = re.compile(r"^(.*)\(([^()]{1,40})\)\s*$", re.S)


def group_13e3(cands: list[dict]) -> list[dict]:
    """
    One candidate per Schedule 13E-3, carrying every CIK the form index printed
    for it.

    A 13E-3 is filed jointly and the index prints a line per filer, so one
    statement arrives as several rows: the subject company, the buyout vehicle,
    the sponsor, sometimes a named individual. Left as they are they would read
    one filing several times over and store the row under whichever filer came
    last. The merger proxies pass through untouched, each being one filer's own
    filing.
    """
    out: list[dict] = []
    seen: dict[str, dict] = {}
    for c in cands:
        if c["form"] != "SC 13E3":
            out.append(c)
            continue
        g = seen.get(c["accession"])
        if g is None:
            g = {**c, "ciks": [], "names": []}
            seen[c["accession"]] = g
            out.append(g)
        if c["cik"] not in g["ciks"]:
            g["ciks"].append(c["cik"])
            g["names"].append(c["name"])
        g["filed"] = min(g["filed"], c["filed"])
    return out


def filing_parties(url: str) -> list[dict]:
    """
    The filers of one filing with the role EDGAR gives each ("Subject",
    "Filer", "Filed by"), read from its index page. Returns [] where the page
    cannot be read or names nobody, which the caller falls back from.

    A company that both filed the statement and is its subject gets a block per
    role, so the blocks are collapsed by CIK and the subject role wins: the
    question the caller asks is which company is being bought, and a filer that
    is named the subject anywhere on the page is that company.
    """
    try:
        raw = filings.fetch(url).decode("utf-8", "ignore")
    except Exception:  # noqa: BLE001
        return []
    out: list[dict] = []
    by_cik: dict[str, dict] = {}
    for block in _PARTY_BLOCK.findall(raw):
        head = _PARTY_HEAD.search(block)
        cik = re.search(r"CIK=(\d{10})", block)
        if not head or not cik:
            continue
        text = re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", head.group(1)))).strip()
        m = _PARTY_ROLE.match(text)
        name, role = (m.group(1).strip(), m.group(2).strip()) if m else (text, "")
        if not name:
            continue
        sic = re.search(r"SIC=(\d{3,4})", block)
        p = by_cik.get(cik.group(1))
        if p is None:
            p = {"name": name, "role": role, "cik": cik.group(1), "sic": sic.group(1) if sic else None}
            by_cik[p["cik"]] = p
            out.append(p)
        elif "subject" in role.lower():
            p["role"] = role
    return out


def party_rank(party: dict) -> int:
    """
    How likely a filer is the company being bought, from its name alone: an
    operating company first, a buyout vehicle after it, a named individual
    last. The patterns are the ones the 13E-3 filer list is already ranked by,
    so a vehicle reads the same here as it does there.
    """
    name = party.get("name") or ""
    # No corporate suffix anywhere in the name: a person, and a person has no
    # financials at all.
    if not parse.is_firm(name):
        return 3
    if parse.is_vehicle(name) or parse.shellish(name) or parse.shell_name(name) or str(party.get("sic") or "") == "6770":
        return 2
    return 1


def files_reports(sub: dict) -> bool:
    """Whether a filer files periodic reports about itself, which is what a subject company does and a vehicle does not."""
    forms = ((sub.get("filings") or {}).get("recent") or {}).get("form") or []
    return any(str(f).split("/")[0] in _REPORTS for f in forms)


def resolve_subject(cand: dict, parties: list[dict]) -> tuple[dict, dict, str]:
    """
    Which joint filer of a 13E-3 is the company being taken private, its
    submissions record, and a sentence saying how that was decided.

    EDGAR labels one filer the subject company on the filing index, and where
    it does that is the answer: only the subject has the XBRL company facts the
    row needs, and reading a vehicle's CIK gives a row with no financials or
    with the buyer's. Where the page names no subject, or names more than one,
    the filers are tried in turn (an operating company before a vehicle, a
    vehicle before a person) and the first that files its own periodic reports
    is taken. Where none of them does, the best-ranked name stands and the row
    says so, which is honest about a filing whose subject could not be settled.
    """
    listed = parties or [{"name": n, "role": "", "cik": c, "sic": None} for c, n in zip(cand.get("ciks") or [cand["cik"]], cand.get("names") or [cand["name"]])]
    where = "the filing index" if parties else "the form index"
    subjects = [p for p in listed if "subject" in (p.get("role") or "").lower()]
    pool = sorted(subjects or listed, key=lambda p: (party_rank(p), listed.index(p)))
    subs: dict[str, dict] = {}

    def submissions(cik: str) -> dict:
        if cik not in subs:
            try:
                subs[cik] = filings.submissions(cik)
            except Exception:  # noqa: BLE001
                subs[cik] = {}
        return subs[cik]

    if len(subjects) == 1:
        p = pool[0]
        return p, submissions(p["cik"]), f"{where} names {parse.pretty(p['name'])} the subject company"
    for p in pool[:_TRIES]:
        sub = submissions(p["cik"])
        if sub and files_reports(sub):
            if subjects:
                return p, sub, f"{where} names {len(subjects)} subject companies and {parse.pretty(p['name'])} is the one that files its own periodic reports"
            return p, sub, f"{where} names no subject company; {parse.pretty(p['name'])} is the first of its {len(listed)} filers that files its own periodic reports"
    p = pool[0]
    return p, submissions(p["cik"]), f"{where} names no subject company and none of its {len(listed)} filers file periodic reports; {parse.pretty(p['name'])} is the first that is neither a merger vehicle nor a person"


# ── one deal ─────────────────────────────────────────────────────────────────


def _primary_doc(cand: dict, sub: dict) -> dict | None:
    """
    The proxy itself. The submissions file names the primary document of each
    filing, which is the whole proxy; where the filing is too old to be in the
    recent list, the index page's largest document is the same thing.
    """
    accn = cand["accession"]
    base = f"{filings.ARCHIVES}/data/{int(cand['cik'])}/{accn.replace('-', '')}"
    r = (sub.get("filings") or {}).get("recent") or {}
    for a, d in zip(r.get("accessionNumber", []), r.get("primaryDocument", [])):
        if a == accn and d:
            return {"name": d, "type": cand["form"], "size": 0, "url": f"{base}/{d}", "role": "proxy"}
    docs = [d for d in filings.index_page(f"{base}/{accn}-index.htm") if d["name"].lower().endswith((".htm", ".html", ".txt"))]
    if not docs:
        return None
    d = max(docs, key=lambda d: d["size"])
    return {**d, "role": "proxy"}


def build_proxy_row(cand: dict) -> dict:
    """
    One precedent row from one merger proxy: the same reading a 13E-3 row
    gets, over the proxy itself, plus the acquirer parsed from the merger
    agreement sentence. `finalize` derives the values.
    """
    sub = filings.submissions(cand["cik"])
    sic = str(sub.get("sic") or "") or None
    sic_description = sub.get("sicDescription") or None
    # The name the registrant filed under, from the form index. EDGAR's own is
    # today's, and a company bought is often renamed after the vehicle merged
    # into it: Meredith files under "Hawkeye Acquisition, Inc." now.
    name = (cand["name"] or sub.get("name") or "").strip()
    row: dict = {
        "id": cand["accession"],
        "source": cand["form"],
        "dealType": "public merger",
        "target": {"name": name, "cik": cand["cik"], "sic": sic, "sicDescription": sic_description, "state": sub.get("stateOfIncorporation")},
        "sector": database.sector_for_sic(sic),
        "buyers": [],
        "buyerType": "Unclassified",
        "advisers": [],
        "dealValue": None,
        "filed": cand["filed"],
        "filingUrl": f"{filings.ARCHIVES}/data/{int(cand['cik'])}/{cand['accession'].replace('-', '')}/{cand['accession']}-index.htm",
        "announced": cand["filed"],
        "announcedBasis": "filing date",
        "offerPrice": None,
        "offerBasis": None,
        "consideration": "cash",
        "acquirer": None,
        "acquirerBasis": None,
        "premium1Day": None,
        "premium30DayVwap": None,
        "premium52WeekHigh": None,
        "premiumBasis": [],
        "documentsRead": [],
        "readErrors": [],
        "status": "ok",
    }
    reason = parse.reject_reason(name, sic, sic_description)
    if reason:
        row["status"], row["error"] = "rejected", reason
        return row
    doc = _primary_doc(cand, sub)
    if not doc:
        row["status"], row["error"] = "error", "no document on the filing index"
        return row
    row["primaryDocUrl"] = doc["url"]
    seen: dict = {}

    def on_text(r: dict, text: str) -> None:
        """The two fields a proxy carries that a 13E-3 filer list does not."""
        if not r.get("acquirer"):
            acq, basis = parse.parse_acquirer(text, r["target"]["name"])
            if acq:
                r["acquirer"], r["acquirerBasis"] = acq, basis
        seen["stock"] = seen.get("stock") or parse.mixed_consideration(text)
        seen["acquirerSide"] = seen.get("acquirerSide") or parse.acquirer_side(text)
        seen["filerBuys"] = seen.get("filerBuys") or parse.filer_is_buyer(text, r["target"]["name"])
        seen["splitOff"] = seen.get("splitOff") or parse.split_off(text, r["target"]["name"])
        seen["paidElsewhere"] = seen.get("paidElsewhere") or parse.paid_elsewhere(text, r["target"]["name"])
        ev = parse.spac_evidence(text)
        seen["spac"] = {k: seen.get("spac", {}).get(k, 0) + v for k, v in ev.items()}
        seen["reverse"] = seen.get("reverse") or parse.reverse_merger_evidence(text)

    row = filings.read_documents(row, [doc], cap=DOC_CAP, on_text=on_text)
    # All stock is still a merger and still gives a premium; it gives no cash
    # price, so the row says so and finalize keeps it out of the multiples.
    # (Unless the offer reader found cash in the package: a sum of the
    # filing's own, a ratio times a price plus cash.)
    if seen.get("stock") and row.get("offerPrice") is None and row.get("consideration") != "cash and stock":
        row["consideration"] = "stock"
    if seen.get("acquirerSide"):
        row["offerPrice"], row["offerBasis"] = None, None
        row["status"] = "no-consideration"
        row["error"] = "the filer's own holders voted on issuing shares, not on being acquired"
    else:
        judge_spac(row, seen.get("spac") or {}, seen.get("reverse"))
        filings.set_aside_buyer(row, seen.get("filerBuys"))
        filings.set_aside_target(row, seen.get("splitOff"), seen.get("paidElsewhere"))
    current = (sub.get("name") or "").strip()
    if current and parse.norm_name(current) != parse.norm_name(name):
        row["target"]["currentName"] = current
    row["spacRule"] = SPAC_RULE
    row["targetReader"] = filings.TARGET_READER
    return row


def judge_spac(row: dict, ev: dict[str, int], reverse: dict | None = None) -> dict:
    """
    A de-SPAC read from the operating company's side is rejected: the shell is
    the counterparty rather than the filer, and $10.00 a trust unit is not an
    offer price. It is known by what the proxy describes (the shell's trust
    account and its initial business combination), never by a counterparty's
    name: a strategic buyer's merger subsidiary is as often "... Acquisition
    Corp." as a shell is. The counts stay on the row, so the call can be
    checked against the filing.
    """
    row["spacEvidence"] = dict(ev)
    if parse.is_despac(ev):
        row["status"] = "rejected"
        row["error"] = f"de-SPAC: the proxy describes the counterparty's trust account ({ev['trustAccount']} mentions) and its initial business combination ({ev['initialBusinessCombination']})"
    elif reverse:
        # Not a SPAC, and not a control acquisition either: a private
        # company's holders take the majority of the listed one (MabVax into
        # Telik, Viveve into PLC Systems). Kept, and labelled for what it is,
        # with the proxy's sentence that says so.
        row["dealType"] = "reverse-merger"
        row["reverseMergerBasis"] = reverse
    row["spacRule"] = SPAC_RULE
    return row


def needs_spac_check(row: dict, forms: tuple[str, ...] = filings.MERGER_PROXIES) -> bool:
    """An accepted proxy judged before the evidence rule: it may be a de-SPAC the name test missed."""
    return (row.get("spacRule") or 1) < SPAC_RULE and row.get("status") in ("ok", "no-offer", "no-consideration") and bool(row.get("documentsRead")) and row.get("source") in forms


#: the years de-SPACs cluster in: the 2018-2023 boom holds 52 of the 65 the
#: October 2026 dry run found among 3,399 proxies
SPAC_YEARS = ("2018", "2023")


def _shell_price(offer) -> bool:
    """A trust unit's $10.00 (a few cents of interest either side), or a warrant's $11.50 strike."""
    return isinstance(offer, (int, float)) and (9.5 <= offer <= 10.6 or abs(offer - 11.5) < 0.005)


def spac_check_order(rows: dict[str, dict], today: date | None = None) -> list[str]:
    """
    The order the stale proxies are checked in, most likely de-SPAC first, so
    a run cut short by its budget has spent it where the misreadings are: a
    shell's price ($10.00 a unit, $11.50 a warrant) or a shell's name as the
    counterparty, then the filings of the last RECENT_MONTHS
    (filings.recent_first), then the 2018-2023 boom, then the rest, newest
    first within each. Against the 65 de-SPACs a full check of 3,399 proxies
    found in October 2026, the first 545 checks (a 20-minute run at EDGAR's
    slowest) reach 0 of them oldest first, 8 newest first and 45 with the
    shell tier, the boom and the rest; the first 1,200 reach 2, 38 and 58.

    Recency is a tier of its own after the shell tier, not a key inside each
    tier. As a key it would change nothing: every tier is already newest
    first, and no filing of the last two years is in the 2018-2023 tier, so
    the recent proxies would still wait behind all 1,112 boom-year ones (the
    October 2026 file), three runs at 545 a run. They are the deals a default
    precedent or premiums sample is drawn from, where an undetected de-SPAC's
    $10.00 does the most harm, and the shell tier still goes first because it
    is where a de-SPAC is most likely whenever it was filed. The cost is one
    run: on that file the 409 recent proxies fill the first run's budget after
    the 167 in the shell tier, and the boom tier starts on the second.
    """
    cutoff = filings.recent_cutoff(today)

    def tier(r: dict) -> int:
        acq = r.get("acquirer") or ""
        if _shell_price(r.get("offerPrice")) or (acq and (parse.shell_name(acq) or parse.shellish(acq))):
            return 0
        if filings.is_recent(r, cutoff):
            return 1
        if SPAC_YEARS[0] <= (r.get("filed") or "")[:4] <= SPAC_YEARS[1]:
            return 2
        return 3

    newest = sorted(rows, key=lambda k: rows[k].get("filed") or "", reverse=True)
    return sorted(newest, key=lambda k: tier(rows[k]))


def check_stale_spac(rows: dict[str, dict], write, *, forms: tuple[str, ...] = filings.MERGER_PROXIES, minutes: float = 20) -> int:
    """
    Every accepted proxy judged by the name-only rule is read again for the
    evidence, most likely de-SPAC first (spac_check_order), within a time
    budget; a run cut short keeps what it read and the next carries on.
    Odysseus, D-Wave, Hagerty and BigBear.ai, each a shell's $10.00 a unit,
    had been stored as acquisitions. Only the documents already read are
    fetched, and only the de-SPAC call can change.
    """
    budget = float(os.environ.get("PRECEDENTS_SPAC_MINUTES", minutes)) * 60
    todo = spac_check_order({k: r for k, r in rows.items() if needs_spac_check(r, forms)})
    if not todo:
        return 0
    print(f"{len(todo)} proxies judged by the name-only de-SPAC rule; checking their evidence for up to {budget / 60:.0f} minutes", file=sys.stderr, flush=True)
    started, done, rejected, reverse_mergers = time.time(), 0, 0, 0
    for k in todo:
        if time.time() - started > budget:
            break
        r, ev, reverse = rows[k], {}, None
        try:
            for url in r["documentsRead"]:
                text = filings.to_text(filings.fetch(url, cap=DOC_CAP))
                for name, n in parse.spac_evidence(text).items():
                    ev[name] = ev.get(name, 0) + n
                reverse = reverse or parse.reverse_merger_evidence(text)
        except Exception as e:  # noqa: BLE001
            # Left unjudged, so the next run tries again.
            print(f"  {k}: {type(e).__name__}: {str(e)[:80]}", file=sys.stderr)
            continue
        judge_spac(r, ev, reverse)
        rejected += r["status"] == "rejected"
        reverse_mergers += r.get("dealType") == "reverse-merger"
        done += 1
        if done % 10 == 0:
            write(rows)
    print(f"{done} of {len(todo)} checked, {rejected} found to be de-SPACs and rejected, {reverse_mergers} labelled reverse mergers", file=sys.stderr, flush=True)
    return done


def _buyer_type(acquirer: str | None) -> str | None:
    """
    The buyer type for a row that has no buyer group to read it from. The pages
    print it where they have no acquirer name, so a bucket that says nothing
    ("Unclassified") is worse than none at all and is dropped.
    """
    kind = parse.classify_buyer(acquirer) if acquirer else "Unclassified"
    return None if kind == "Unclassified" else kind


def build_13e3_row(cand: dict) -> dict:
    """
    One take-private row from one Schedule 13E-3: the row the deck index would
    have given us had it reached this far back.

    The reading is the one a deck-index take-private gets, over the same
    document list (the statement, its (a) exhibits and the target's own proxy),
    against the filer resolved as the subject company. The buyers, the advisers
    and the fee-table value are the deck index's own and no filing carries
    them, so they are left out; the acquirer is read from the merger agreement
    sentence the way a merger proxy's is.
    """
    accn = cand["accession"]
    folder = accn.replace("-", "")
    ciks = cand.get("ciks") or [cand["cik"]]

    def index_url(cik: str) -> str:
        return f"{filings.ARCHIVES}/data/{int(cik)}/{folder}/{accn}-index.htm"

    # EDGAR serves the filing from every filer's own path, so the roles can be
    # read before there is any view on which filer the row belongs to.
    parties = filing_parties(index_url(ciks[0]))
    party, sub, basis = resolve_subject(cand, parties)
    cik = party["cik"]
    sic = str(sub.get("sic") or party.get("sic") or "") or None
    sic_description = sub.get("sicDescription") or None
    name = (sub.get("name") or party["name"] or "").strip()
    row: dict = {
        "id": accn,
        "source": "SC 13E3",
        "dealType": "take-private",
        "target": {"name": name, "cik": cik, "sic": sic, "sicDescription": sic_description, "state": sub.get("stateOfIncorporation")},
        "sector": database.sector_for_sic(sic),
        "subjectBasis": basis,
        "filers": [{"name": p["name"], "cik": p["cik"], "role": p["role"]} for p in parties],
        "buyerType": None,
        "filed": cand["filed"],
        "filingUrl": index_url(cik),
        "announced": cand["filed"],
        "announcedBasis": "filing date",
        "offerPrice": None,
        "offerBasis": None,
        "consideration": "cash",
        "acquirer": None,
        "acquirerBasis": None,
        "premium1Day": None,
        "premium30DayVwap": None,
        "premium52WeekHigh": None,
        "premiumBasis": [],
        "documentsRead": [],
        "readErrors": [],
        "status": "ok",
    }
    reason = parse.reject_reason(name, sic, sic_description)
    if reason:
        row["status"], row["error"] = "rejected", reason
        return row
    # docs_for wants a deck-index entry; a candidate off the form index has
    # only the accession, the date and the CIK just resolved, which is all of
    # that entry the document list is built from.
    tx = {"id": accn, "target": {"cik": cik}, "filings": [{"filed": cand["filed"], "filingUrl": row["filingUrl"]}]}
    docs = filings.docs_for(tx, sub)
    if not docs:
        row["status"], row["error"] = "error", "no document on the filing index"
        return row
    row["primaryDocUrl"] = docs[0]["url"]
    seen: dict = {}

    def on_text(r: dict, text: str) -> None:
        """The acquirer, which a 13E-3 read this way has no filer list to give."""
        if not r.get("acquirer"):
            acq, sentence = parse.parse_acquirer(text, r["target"]["name"])
            if acq:
                r["acquirer"], r["acquirerBasis"] = acq, sentence
        seen["stock"] = seen.get("stock") or parse.mixed_consideration(text)

    row = filings.read_documents(row, docs, cap=DOC_CAP, on_text=on_text)
    # An affiliate merger paid in stock is rare but real, and its cash figure
    # is not the price; the premium the filing states still is.
    # (Unless the offer reader found cash in the package: a sum of the
    # filing's own, a ratio times a price plus cash.)
    if seen.get("stock") and row.get("offerPrice") is None and row.get("consideration") != "cash and stock":
        row["consideration"] = "stock"
    row["buyerType"] = _buyer_type(row.get("acquirer"))
    return row


def recent_enough(cand: dict, today: date | None = None) -> bool:
    """A preliminary proxy only within PRELIM_DAYS of today; every other form always."""
    if cand.get("form") not in PRELIMINARY:
        return True
    try:
        filed = date.fromisoformat(str(cand.get("filed") or "")[:10])
    except ValueError:
        return False
    return (today or date.today()) - filed <= timedelta(days=PRELIM_DAYS)


def build_row(cand: dict) -> dict:
    """One precedent row from one indexed filing, read as what it is: a merger proxy, or a going-private statement."""
    return build_13e3_row(cand) if cand["form"] == "SC 13E3" else build_proxy_row(cand)


# ── the builder ──────────────────────────────────────────────────────────────


def build(limit: int | None = None, since: int = 2020, only: str | None = None, full: bool = False, forms: tuple[str, ...] = FORMS) -> dict:
    """
    Read the index, add or refresh rows, write the shared database and return it.

    `forms` narrows which of the indexed form types are read this pass. The
    index itself is always built for every form in FORMS and cached per
    quarter, so reading one type now and another later costs no second
    download of a 57 MB quarter.
    """
    stored = database.load_stored()
    # A row already on file is never read again, whichever builder wrote it:
    # the deck-index take-privates are keyed by the same 13E-3 accessions this
    # pass would read, and that is what keeps a deal out of the database twice.
    known = {k for k, v in stored.items() if (v.get("source") or "SC 13E3") in forms}
    # --full drops this pass's own rows and reads them again. The take-privates
    # takeprivates.py read from the deck index share their source with ours and
    # are not this builder's to throw away, so they are told apart by the
    # subject resolution only a form-index row carries.
    owned = {k: v for k, v in stored.items() if k in known and (v.get("source") != "SC 13E3" or "subjectBasis" in v)}
    existing: set[str] = set() if full else known
    # --full with --only means "read that one again", not "start the universe
    # over", so the other rows stay where they are.
    rows = {k: v for k, v in stored.items() if k not in owned} if (full and not only) else dict(stored)
    take_privates = take_private_deals(stored)

    cands = group_13e3([c for c in index(since=since) if c["form"] in forms and recent_enough(c)])
    todo, spacs, dups = [], 0, 0
    for c in cands:
        if only:
            if c["accession"] == only:
                todo.append(c)
            continue
        if c["accession"] in existing:
            continue
        # On a 13E-3 the shell is a filer beside the company being bought, so
        # only a filing with nothing else on it is a shell's own.
        if all(parse.shell_name(n) for n in (c.get("names") or [c["name"]])):
            spacs += 1
            continue
        if any(duplicate_of({**c, "cik": cik}, take_privates) for cik in (c.get("ciks") or [c["cik"]])):
            dups += 1
            continue
        todo.append(c)
    if only and not todo:
        raise SystemExit(f"{only} is not in the merger index.")
    # Rows the name-only de-SPAC rule rejected are read again, first: they are
    # deals the database should have had all along.
    if not only:
        again = [{"form": r.get("source") or "DEFM14A", "name": r["target"]["name"], "cik": r["target"]["cik"], "filed": r.get("filed") or r.get("announced"), "accession": r["id"], "file": ""} for r in rows.values() if wrongly_rejected(r) and (r.get("source") or "SC 13E3") in forms]
        if again:
            print(f"{len(again)} rows rejected by the earlier name-only de-SPAC rule, read again under the evidence rule", file=sys.stderr)
        todo = again + todo
        # And proxies the name rule accepted are checked for the evidence.
        check_stale_spac(rows, database.write, forms=tuple(f for f in forms if f != "SC 13E3"))
    if limit:
        todo = todo[:limit]
    print(f"{len(cands)} {' and '.join(forms)} filings since {since}, {len(known)} already in the database, {spacs} blank-check shells and {dups} deals already read from another filing skipped, {len(todo)} to read", file=sys.stderr)

    if not only:
        # The name each proxy's registrant filed under, for the stored rows
        # judged before the target rule read it.
        filed = {c["accession"]: c["name"] for c in cands if c["form"] != "SC 13E3"}
        filings.reread_stale_targets(rows, [k for k in owned if k in rows], database.write, filed=filed, cap=DOC_CAP, minutes=15)
        filings.reread_stale_premiums(rows, [k for k in owned if k in rows], database.write, cap=DOC_CAP, minutes=60, filed=filed)

    read = 0
    for i, c in enumerate(todo, 1):
        try:
            row = database.finalize(build_row(c))
        except KeyboardInterrupt:
            raise
        except Exception as e:  # noqa: BLE001
            row = {"id": c["accession"], "source": c["form"], "dealType": "take-private" if c["form"] == "SC 13E3" else "public merger", "target": {"name": c["name"], "cik": c["cik"], "sic": None, "sicDescription": None, "state": None}, "sector": None, "announced": c["filed"], "announcedBasis": "filing date", "filed": c["filed"], "filingUrl": f"{filings.ARCHIVES}/data/{int(c['cik'])}/{c['accession'].replace('-', '')}/{c['accession']}-index.htm", "status": "error", "error": f"{type(e).__name__}: {str(e)[:120]}", "flags": []}
        rows[row["id"]] = row
        read += 1
        print(f"[{i}/{len(todo)}] {database.line(row)}", file=sys.stderr, flush=True)
        # Write as it goes, so a run cut short keeps what it read.
        if i % 10 == 0:
            database.write(rows)
    # Rows read under the earlier concept list, after the new filings.
    if not only:
        filings.reread_stale_financials(rows, [k for k in owned if k in rows], database.write, minutes=30, cap=DOC_CAP)
        filings.reread_stale_announcements(rows, [k for k in owned if k in rows], database.write)
    out = database.write(rows)
    c = out["counts"]
    print(f"\n{read} filings read. {c['transactions']} transactions on file: {c['publicMergers']} public mergers, {c['takePrivates']} take-privates, {c['withOffer']} with an offer price, {c['withMultiples']} with EV / LTM EBITDA, {c['withPremium']} with a stated premium, {c['flagged']} flagged for checking, {c['noOffer']} with no offer found, {c['noConsideration']} acquirer-side votes, {c['rejected']} rejected, {c['errors']} errors.", file=sys.stderr)
    return out
