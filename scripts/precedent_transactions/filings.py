"""
EDGAR: the documents and the tagged numbers behind one deal.

Everything here is a public SEC endpoint that needs no key and no account. The
SEC asks for a descriptive User-Agent with a contact address and for a polite
request rate, and both are honoured:
https://www.sec.gov/os/accessing-edgar-data

Three things are read:

  the filing index   which documents a filing contains, their type and size,
                     so the transaction statement can be told from its exhibits
  the documents      the HTML itself, reduced to running text for parse.py
  company facts      the target's own XBRL tags, from which the share count,
                     the last twelve months and net debt at announcement follow

The XBRL client is the subset of the site's own Filings class that a precedent
row uses. It keeps that class's rules, because a precedent must be built the
way the site builds every other filed figure: balance-sheet items come from the
latest periodic filing on or before the date, flows come as last fiscal year
plus current year-to-date less prior year-to-date, and across candidate tags
the one reaching the most recent period wins, because filers abandon concepts.
"""

from __future__ import annotations

import copy
import html
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request
from dataclasses import asdict, dataclass
from datetime import date, timedelta

from . import announcement, balance, implied, parse, split, total, whole

UA = os.environ.get("SEC_USER_AGENT", "L3VLUP open skills contact@l3vlup.com")
ARCHIVES = "https://www.sec.gov/Archives/edgar"
SUBMISSIONS = "https://data.sec.gov/submissions"
COMPANY_FACTS = "https://data.sec.gov/api/xbrl/companyfacts"

ANNUAL = {"10-K", "10-K/A", "20-F", "40-F"}
PERIODIC = ANNUAL | {"10-Q", "10-Q/A", "6-K"}

#: forms whose primary document is the proxy behind a 13E-3 wrapper
PROXY_FORMS = {"PREM14A", "DEFM14A", "PREM14C", "DEFM14C", "PRER14A", "DEFR14A"}

#: the merger proxies a public-merger row is read from: the definitive proxy,
#: and since December 2026 the preliminary one, which is filed weeks earlier
#: with the same background, offer and fairness opinion. A deal read from both
#: is one deal (database.dedupe): the later filing stating an offer is primary.
MERGER_PROXIES = ("DEFM14A", "DEFM14C", "PREM14A", "PREM14C")

#: key -> (label, unit, candidate tags in order). Coverage decides between them.
#: Only the concepts a precedent row needs; the site's full table is far longer.
CONCEPTS: dict[str, tuple[str, str, list[str]]] = {
    "revenue": ("Revenue", "USD", ["RevenueFromContractWithCustomerExcludingAssessedTax", "Revenues", "RevenueFromContractWithCustomerIncludingAssessedTax", "SalesRevenueNet"]),
    "netInterest": ("Net interest income", "USD", ["InterestIncomeExpenseNet"]),
    "ebit": ("Operating income", "USD", ["OperatingIncomeLoss"]),
    "dAndA": ("Depreciation and amortisation", "USD", ["DepreciationDepletionAndAmortization", "DepreciationAndAmortization", "DepreciationAmortizationAndAccretionNet", "Depreciation"]),
    "cash": ("Cash and equivalents", "USD", ["CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"]),
    "shortTermInvestments": ("Short-term investments", "USD", ["ShortTermInvestments", "MarketableSecuritiesCurrent", "AvailableForSaleSecuritiesDebtSecuritiesCurrent"]),
    "shortTermDebt": ("Short-term debt", "USD", ["LongTermDebtCurrent", "DebtCurrent", "ShortTermBorrowings", "LongTermDebtAndCapitalLeaseObligationsCurrent"]),
    "longTermDebt": ("Long-term debt", "USD", ["LongTermDebtNoncurrent", "LongTermDebtAndCapitalLeaseObligations", "LongTermDebtAndFinanceLeaseLiabilitiesNoncurrent", "LongTermDebt"]),
    "sharesOutstanding": ("Shares outstanding", "shares", ["EntityCommonStockSharesOutstanding", "CommonStockSharesOutstanding", "CommonStockSharesIssued"]),
    "impairment": ("Impairment charges", "USD", ["AssetImpairmentCharges", "GoodwillImpairmentLoss", "ImpairmentOfIntangibleAssetsExcludingGoodwill", "ImpairmentOfLongLivedAssetsHeldForUse", "GoodwillAndIntangibleAssetImpairment"]),
}

#: Concepts a filer uses for the whole line where none of the usual ones is
#: current: a regulated utility's operating revenue (WGL, Delta Natural Gas),
#: a goods company's net sales before 2018 (Snyder's-Lance, Mead Johnson), a
#: utility's depreciation inside operating expenses (El Paso Electric). They
#: are read only when every usual concept is missing or stale at the date,
#: because a company that tags the total under a usual concept may also tag a
#: part of it under one of these (goods sales beside service revenue), and the
#: part must never stand in for the whole.
FALLBACK: dict[str, list[str]] = {
    "revenue": ["RegulatedAndUnregulatedOperatingRevenue", "SalesRevenueGoodsNet", "RegulatedOperatingRevenue", "ElectricUtilityRevenue"],
    "dAndA": ["UtilitiesOperatingExpenseDepreciationAndAmortization", "DepreciationAndAmortizationExcludingNuclearFuel"],
}

#: the usual D&A concepts that are the whole line, in the order they are read;
#: the rest of the dAndA list (Depreciation) is a part of it, and the utility
#: concepts of FALLBACK are read only where no usual concept, Depreciation
#: included, gives the twelve months (Filings._da_to)
DA_WHOLE = [t for t in CONCEPTS["dAndA"][2] if t != "Depreciation"]
#: what Depreciation leaves out, added for the same twelve months where tagged
DA_PARTS = ["AmortizationOfIntangibleAssets", "DepletionOfOilAndGasProperties"]

#: the impairment share of EBITDA above which EV / EBITDA is not a multiple of
#: the business's earnings, the threshold the site's precedent rule applies
IMPAIRMENT_SHARE = 0.10


# ── HTTP ─────────────────────────────────────────────────────────────────────

_last = 0.0


def _of_the_sec(url: str) -> str:
    """The address, if it is the SEC's; an error if it is anyone else's."""
    host = urllib.parse.urlsplit(url)
    if host.scheme != "https" or not (host.hostname == "sec.gov" or (host.hostname or "").endswith(".sec.gov")):
        raise ValueError(f"not an SEC address: {url[:120]}")
    return url


class _StayAtTheSec(urllib.request.HTTPRedirectHandler):
    """Every hop of a redirect is held to the rule the first address is."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return super().redirect_request(req, fp, code, msg, headers, _of_the_sec(newurl))


_opener = urllib.request.build_opener(_StayAtTheSec)


def _get(url: str, accept: str = "application/json", cap: int = 15_000_000) -> bytes:
    """One polite request to the SEC: a contact in the user agent and a short gap. Nowhere else is read, whatever a link in the data says."""
    global _last
    _of_the_sec(url)
    wait = _last + 0.15 - time.time()
    if wait > 0:
        time.sleep(wait)
    _last = time.time()
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": accept})
    with _opener.open(req, timeout=60) as res:
        return res.read(cap)


def fetch(url: str, accept: str = "text/html", tries: int = 3, cap: int | None = None) -> bytes:
    """_get with a short retry: EDGAR answers 429 or 503 now and then under a steady rate."""
    last: Exception | None = None
    for i in range(tries):
        try:
            return _get(url, accept=accept, **({"cap": cap} if cap else {}))
        except Exception as e:  # noqa: BLE001
            last = e
            if "404" in str(e):
                raise
            time.sleep(1.5 * (i + 1))
    raise last  # type: ignore[misc]


def fetch_json(url: str):
    return json.loads(fetch(url, accept="application/json").decode("utf-8", "ignore"))


def submissions(cik: str) -> dict:
    """A filer's submissions record: its industry code, its state and its recent filings."""
    return fetch_json(f"{SUBMISSIONS}/CIK{cik}.json")


# ── documents ────────────────────────────────────────────────────────────────


def to_text(raw: bytes) -> str:
    """A filing's HTML as running text: tags gone, entities decoded, one space between words, a newline per block."""
    s = raw.decode("utf-8", "ignore")
    s = re.sub(r"(?is)<(script|style)[^>]*>.*?</\1>", "", s)
    s = re.sub(r"(?i)<br\s*/?>|</p>|</div>|</tr>|</li>|</h\d>", "\n", s)
    s = re.sub(r"<[^>]+>", " ", s)
    s = html.unescape(s).replace("\xa0", " ").replace("\u200b", "")
    s = re.sub(r"[ \t\r\f]+", " ", s)
    s = re.sub(r"\n\s*\n+", "\n", s)
    return s


def index_page(url: str) -> list[dict]:
    """The documents on a filing's index page: description, file name, type, size and URL."""
    raw = fetch(url).decode("utf-8", "ignore")
    out = []
    for row in re.findall(r"<tr[^>]*>(.*?)</tr>", raw, re.S):
        cells = [html.unescape(re.sub(r"<[^>]+>", "", c)).strip() for c in re.findall(r"<td[^>]*>(.*?)</td>", row, re.S)]
        href = re.search(r'href="([^"]+)"', row)
        if len(cells) < 5 or not href:
            continue
        name = cells[2].split()[0] if cells[2] else ""
        try:
            size = int(cells[4])
        except ValueError:
            size = 0
        link = href.group(1)
        # An inline-XBRL viewer link wraps the real path; take the path.
        link = link.split("/ix?doc=", 1)[1] if "/ix?doc=" in link else link
        out.append({"description": cells[1], "name": name, "type": cells[3], "size": size, "url": "https://www.sec.gov" + link if link.startswith("/") else link})
    return out


def docs_for(tx: dict, sub: dict) -> list[dict]:
    """The documents worth reading for a take-private, in order: the 13E-3 itself, its (a) exhibits largest first, then the target's own proxy."""
    accn = tx["id"]
    index_url = tx["filings"][0]["filingUrl"]
    docs = index_page(index_url)
    r = sub.get("filings", {}).get("recent", {})
    primary_name = None
    for a, d in zip(r.get("accessionNumber", []), r.get("primaryDocument", [])):
        if a == accn:
            primary_name = d
            break
    out = []
    primary = next((d for d in docs if d["name"] == primary_name), None) or next((d for d in docs if d["type"].startswith("SC 13E3")), None)
    if primary:
        out.append({**primary, "role": "primary"})
    exhibits = [d for d in docs if re.match(r"EX-99\.?\(?A\)?", d["type"], re.I) or re.search(r"\(A\)", d["description"], re.I)]
    exhibits = [d for d in exhibits if d["name"].lower().endswith((".htm", ".html", ".txt")) and d["size"] > 100_000]
    for d in sorted(exhibits, key=lambda d: -d["size"])[:2]:
        out.append({**d, "role": "exhibit"})
    filed = date.fromisoformat(tx["filings"][0]["filed"])
    proxies = []
    for a, d, form, fd in zip(r.get("accessionNumber", []), r.get("primaryDocument", []), r.get("form", []), r.get("filingDate", [])):
        if form in PROXY_FORMS and abs((date.fromisoformat(fd) - filed).days) <= 150:
            proxies.append((abs((date.fromisoformat(fd) - filed).days), a, d, form, fd))
    for _, a, d, form, fd in sorted(proxies)[:1]:
        out.append({"name": d, "type": form, "size": 0, "url": f"{ARCHIVES}/data/{int(tx['target']['cik'])}/{a.replace('-', '')}/{d}", "role": "proxy", "filed": fd})
    return out


def read_documents(row: dict, docs: list[dict], *, cap: int | None = None, on_text=None) -> dict:
    """
    The reading every precedent row gets, whatever filing it came from: the
    agreement date, the offer, the premiums and the stated share count out of
    each document, then the company facts at announcement. `cap` raises the
    fetch ceiling for a document that is the whole proxy rather than a
    wrapper, and `on_text(row, text)` is where a builder reads the fields only
    its own filing carries.
    """
    cik = row["target"]["cik"]
    statements: list[dict] = []
    aside: list[dict] = []
    texts: list[str] = []
    urls: list[str] = []
    for d in docs:
        own = any(s["basis"] == "close" and s["unaffected"] and not s["proposal"] for s in statements)
        if row["offerPrice"] is not None and own and row["announcedBasis"] in AGREEMENT_BASES:
            break
        try:
            text = to_text(fetch(d["url"], cap=cap))
        except Exception as e:  # noqa: BLE001
            row["readErrors"].append(f"{d['name']}: {str(e)[:60]}")
            continue
        row["documentsRead"].append(d["url"])
        texts.append(text)
        urls.append(d["url"])
        if "securitiesSought" not in row:
            sought = parse.securities_sought(text)
            if sought:
                row["securitiesSought"] = sought
                row["securitiesReader"] = SECURITIES_READER
        if row["announcedBasis"] != "merger agreement":
            agreed = parse.parse_agreement_date(text)
            if agreed:
                row["announced"], row["announcedBasis"] = agreed, "merger agreement"
        resolve_announcement(row, [text])
        if row["offerPrice"] is None:
            offer, basis = parse.parse_offer(text, row["target"].get("name"))
            if offer is not None:
                row["offerPrice"], row["offerBasis"] = offer, basis
        if parse.mixed_consideration(text):
            row["consideration"] = "cash and stock"
        if on_text:
            on_text(row, text)
        # The agreement date, not the filing date, is what a premium is measured
        # to; a proxy is filed weeks later.
        agreed = row["announced"] if row["announcedBasis"] in AGREEMENT_BASES else None
        kept, set_aside = parse.premium_statements(text, row.get("offerPrice"), agreed, cash_only=row.get("consideration") == "cash", original=row.get("announcedOriginal"))
        statements.extend({**s, "document": d["url"]} for s in kept)
        aside.extend({**s, "document": d["url"]} for s in set_aside)
    # The share count from every document read: what each class receives can
    # sit in a different document from the count of each (parse.stated_shares).
    if "statedShares" not in row:
        set_stated_shares(row, parse.stated_shares(texts, company=target_names(row, urls, texts), offer=row.get("offerPrice")))
    # Shares combined after the last cover and before the deal (split.py). Two years back is further than any cover used.
    if row.get("announced") and row.get("filed"):
        combined = split.read(texts, (date.fromisoformat(row["announced"][:10]) - timedelta(days=730)).isoformat(), row["filed"][:10])
        if combined:
            row["reverseSplit"] = {**combined, "reader": split.SPLIT_READER}
    # The documents read, the premiums are read again against the whole offer:
    # its parts can sit in different documents (the ADS ratio on a cover, the
    # package's value in the proxy).
    if texts:
        resolve_offer(row, urls, texts)
        statements, aside = tied_statements(row, urls, texts)
    apply_premiums(row, statements, aside, texts)
    if set_aside_cashout(row, texts):
        return row
    reason = parse.not_control_reason(row.get("securitiesSought"))
    if reason:
        # A tender for warrants, notes or a dividend-bearing preferred is not a
        # control acquisition: no precedent, and no premium or multiple of one.
        row["status"], row["error"] = "rejected", reason
        return row
    if row["offerPrice"] is None:
        row["status"] = "no-offer"
        return row
    try:
        fin = financials_at(cik, row["announced"], (row.get("target") or {}).get("sic"))
    except Exception as e:  # noqa: BLE001
        fin, asked = {}, "404" in str(e)  # nothing there is an answer; a request that failed is asked again
        row["readErrors"].append(f"company facts: {str(e)[:60]}")
    else:
        asked = True
    for k in FINANCIAL_FIELDS:
        if k in fin:
            row[k] = fin[k]
    row["formsUsed"] = fin.get("forms", [])
    row["financialsReader"] = FINANCIALS_READER if asked else SHARES_READER
    # A filer that stopped tagging its share count still states it in the
    # transaction statement; that is the count at announcement, near enough.
    _stated_fallback(row)
    return row


# ── the order rows due a re-read are worked through ──────────────────────────
#
# Every pass below reads again the stored rows an earlier reader wrote, inside
# a time budget, and a run cut short leaves the rest due for the next. On 22
# October 2026 review run 3 hit those budgets before reaching 182 ok rows, almost
# all filed between September 2025 and October 2026, because each pass worked
# oldest filing first. Those rows kept the 11 October reading, and Finance OS's
# default Premiums Paid sample, drawn from recent deals, fell to 24.
#
# So every pass now does the rows filed in the last RECENT_MONTHS first, then
# the rest, keeping its own priority inside each group. Nothing is skipped: a
# row not reached keeps its old reader version, so it is still due and the next
# run starts on it. Rows are due only when a reader version moves, and a new
# filing is read at the current versions, so the due set only shrinks between
# version bumps and the older rows are reached once the recent ones are done.

#: how far back a filing counts as recent for the re-read passes
RECENT_MONTHS = 24


def recent_cutoff(today: date | None = None) -> str:
    """The first filing date that counts as recent: RECENT_MONTHS before today, as an ISO date."""
    t = today or date.today()
    months = t.year * 12 + (t.month - 1) - RECENT_MONTHS
    y, m = divmod(months, 12)
    m += 1
    last = (date(y + (m == 12), m % 12 + 1, 1) - timedelta(days=1)).day
    return date(y, m, min(t.day, last)).isoformat()


def is_recent(row: dict, cutoff: str) -> bool:
    """Whether a row was filed on or after `cutoff` (its announcement date where it records no filing date)."""
    return (row.get("filed") or row.get("announced") or "")[:10] >= cutoff


def recent_first(ids, rows: dict[str, dict], key=None, today: date | None = None) -> list[str]:
    """
    `ids` with the rows filed in the last RECENT_MONTHS first, then the rest,
    each group in the pass's own order: by `key` where one is given, else as
    `ids` came (the sort is stable).
    """
    cutoff = recent_cutoff(today)
    return sorted(ids, key=lambda i: (not is_recent(rows[i], cutoff), key(i) if key else 0))


#: The securities-class reading the stored rows were made with. A 13E-3 row
#: read before it has its cover read again (one cached document): a tender for
#: warrants, notes or a dividend-bearing preferred is rejected, with the reason.
SECURITIES_READER = 1


def needs_securities_reread(row: dict) -> bool:
    return (row.get("securitiesReader") or 0) < SECURITIES_READER and bool(row.get("documentsRead")) and (row.get("readStatus") or row.get("status")) in ("ok", "no-offer") and (row.get("source") or "SC 13E3") == "SC 13E3"


def reread_securities(row: dict) -> dict:
    """A stored 13E-3 row's cover read again for the class it seeks; nothing else changes unless the class is not the company's equity."""
    if not needs_securities_reread(row):
        return row
    try:
        text = to_text(fetch(row["documentsRead"][0]))
    except Exception as e:  # noqa: BLE001
        row.setdefault("readErrors", []).append(f"cover: {str(e)[:60]}")
        return row
    sought = parse.securities_sought(text)
    if sought:
        row["securitiesSought"] = sought
    row["securitiesReader"] = SECURITIES_READER
    reason = parse.not_control_reason(sought)
    if reason:
        row.pop("readStatus", None)
        row["status"], row["error"] = "rejected", reason
    return row


def reread_stale_securities(rows: dict[str, dict], ids: list[str], write, *, minutes: float = 10) -> int:
    """The stored 13E-3 rows in `ids` read before the securities-class reading, read again until the budget is spent, recent filings first (recent_first)."""
    budget = float(os.environ.get("PRECEDENTS_SECURITIES_MINUTES", minutes)) * 60
    todo = recent_first([i for i in ids if needs_securities_reread(rows[i])], rows)
    if not todo:
        return 0
    print(f"{len(todo)} rows read before the securities-class reading; reading their covers for up to {budget / 60:.0f} minutes", file=sys.stderr, flush=True)
    started, done = time.time(), 0
    for i in todo:
        if time.time() - started > budget:
            break
        reread_securities(rows[i])
        done += 1
        if done % 25 == 0:
            write(rows)
    print(f"{done} of {len(todo)} rows' covers read again", file=sys.stderr, flush=True)
    return done


#: The premium reading the stored rows were made with. A row read before this
#: version has its premiums read again from the documents it read (premiums
#: only: nothing else on the row changes), so a correction reaches every deal
#: already on file and not only the next one. 4: a statement whose reference
#: price plus its premium is not the final offer is another bid's (Baldwin's
#: 83% is the $31.75 Round 2 bid's), and a joint proxy whose registrant issues
#: the shares is the buyer's (set_aside_buyer). 5: the price is the whole
#: offer (resolve_offer), per share or per ADS, cash and stock alike; a
#: premium on a package whose value cannot be found stands untied and says so
#: (premiumTie). 6: a premium that prices another instrument's terms (a capped
#: call's cap, a conversion, exercise or strike price) is set aside: TESCO's
#: 75% is the cap on Nabors' capped calls, and its own premium is 19%.
#: 7: a proposal's premium is the deal's only where it names the agreed offer
#: or is measured to the price the filing calls unaffected
#: (parse.premium_eligible): CIBC's $47.00 proposal, Party C REIT's 15%,
#: Redfin's proposals had stood as the premium. A statement naming a proposal
#: by its defined term ("the “Party A May 2025 Proposal”": Axalta's 15%) is a
#: proposal's; an unaffected close the clause also calls the 52-week high is
#: a close (Exact Sciences' 51%, which a proposal's 66% had displaced); and a
#: proposal named only as the day a reference ends ("the 30 trading days
#: prior to its receipt of the going-private proposal"), one whose stated
#: reference price makes the agreed offer (Trean's 80.1% over $3.42 is $6.15)
#: and one whose only proposal word is the filing's preliminary proxy
#: (Leafly) are the deal's own. An average over 52 weeks is not the 52-week
#: high (NTS Realty's 129%). Only the rows read under 6 whose
#: stored premiums show it are read again (premium_symptoms).
PREMIUM_READER = 7

#: the premium reader whose stored statements carry the flags premium_symptoms reads
_FLAGGED_PREMIUM_READER = 6


#: The offer reading the stored rows were made with. 2: the whole offer
#: (parse.read_offer): a contingent payment is not the price, the offer per
#: ADS from the ADS ratio the filing states, and a package with stock valued
#: as the filing states it on the reference day or from its stated parts. Each
#: part is kept with its passage and document (offerComponents), and a row
#: read before this version has its offer read again from its documents, so
#: the guard records every change under this version. 3: a ratio written out
#: as a compound ("seventy-two": Zhangmen) is read, a price per ADS over the
#: ratio is kept to eight significant figures rather than four decimal places
#: ($0.56 / 72 = $0.0077778 a share, not $0.0078), a per-share price the
#: filing states is kept only where times the ratio it comes back to the price
#: per ADS (Youku's rounded $1.53 x 18 is not $27.60), and the offer per ADS
#: is the one read or the one the filing states beside the product (LAIX's
#: $1.90, not $0.1357 x 14 = $1.8998). finalize values the shares only at a
#: price per share (equityValueBasis). 4: an all-stock deal is read too
#: (parse.read_stock_offer): a row with no cash price was left with
#: no offer at all, though its proxy states what the acquirer's shares were
#: worth ("The Arrangement values the Common Shares at $4.62 per share based on
#: Nabors' closing share price of $6.80 on August 11, 2017": TESCO, 0.68 x
#: $6.80 = $4.624). The package is valued by the rules a package with stock
#: already had, a price read that is the package's stated value is taken as
#: that value, the row's consideration is "stock" where no cash is part of it,
#: and a stock package's premium is tied only on the day its value is stated
#: for, the row saying so where it is not (premiumTie). 5: a ratio in a
#: holding company's shares for another company's shares is that company's
#: share exchange, not the target's consideration (Siliconware was paid cash;
#: ASE's shares moved into ASE Industrial Holding), on a package with cash and
#: an all-stock reading alike, and a re-read that finds no stock puts back the
#: cash the offer reader had called cash and stock.
#: 6: a price is read where the holders are paid, not where it is recited
#: (parse.offer_refusal): never the issuer's own repurchase or self-tender (FS
#: Investment Corp III and IV stood at the $9.24 of a 2018 quarterly tender),
#: never a proposal, framework or bid the background recites (Medley
#: Management at its first framework's $3.75 cash rather than the agreed $3.44;
#: Welbilt at Party A's $15.00), never a share count printed with a dollar
#: sign. Where every passage of the figure stated most often is refused, the
#: price is the one the sentences paying the holders state, and with none the
#: stored price is withdrawn with the reason (offerWithdrawn) rather than kept.
#: 7: a tender offer's own words for its price are read ("$0.91 per Share,
#: net to the seller in cash"), and two more
#: figures are refused: the company's own sale of shares in a placement or an
#: offering (Satsuma stood at its 2021 placement's $5.68, not the $0.91 and a
#: CVR its tender offer paid) and a payment per $1,000 of a debt security's
#: principal (The GEO Group at a notes tender's $1,043.45). A sentence pays
#: the holders where the payee named before the figure is them, whatever the
#: rest of the package after it ("$4.04 per share ..., plus (ii) one ...
#: contingent value right": Monogram, which had no price). And a ratio of
#: shares makes the consideration cash and stock only where it is the
#: holders' consideration, not a convertible's conversion rate, an exercise,
#: a holding with a fraction of a share or a section number
#: (parse.mixed_consideration): Integer Holdings' $127.00 is all cash.
#: Only the rows read under 6 that show what 7 reads differently are due
#: again (offer_symptoms); every row read before 6 is due as it was.
#: 8: four more figures are refused, found by reading all 1,838 cash proxies
#: again in December 2026: what the holders of an earlier deal were paid
#: (Kraft Foods stood at Heinz's $72.50 of 2013); shares or warrants the company sold, issued or exercised; shares
#: "valued at" a figure; and the price of a dollar of something else (a tax
#: credit). And a price in another country's dollars carries its currency
#: (offerCurrency): Turquoise Hill's C$43.00 and Hutchison Telecom's HK$2.20
#: were each counted as US dollars. 49 of the 1,838 read differently. Eleven of those are a price per
#: ADS, which the row turns into a price per share; the rest were wrong, and
#: each was then read individually (data/precedent-verified.curated.json). So
#: the rows read under 7 have been through 8 already and are not due again.
OFFER_READER = 8

#: the reader whose rows were all read again under 8 before it shipped
SWEPT_READER = 7

#: the first offer reader that read the whole offer, against which premiums are tied (offer_ties)
WHOLE_OFFER_READER = 6

#: the fields the offer reader owns, cleared before each reading
OFFER_FIELDS = ("offerComponents", "offerImplied", "offerImpliedMethod", "offerImpliedDate", "offerImpliedBasis", "adsRatio", "offerPerAds", "offerUnresolved", "offerWithdrawn", "offerCurrency")


def _where(urls: list[str], flat: list[str], excerpt: str | None) -> str | None:
    """The document a passage was read from."""
    if not excerpt:
        return None
    probe = excerpt[20:100] if len(excerpt) > 120 else excerpt
    for url, t in zip(urls, flat):
        if probe in t:
            return url
    return None


def valued_whole(row: dict, stock: bool) -> bool:
    """Whether something other than the price a share puts a value on the deal: the proxy's own value of the package, which needs the shares it is made of to have been read, or the announcement."""
    return bool(stock and (row.get("statedTotal") or {}).get("value") or any((row.get("announcement") or {}).get(k) for k in ("perShare", "equity", "enterprise", "headline")) or (row.get("impliedValue") or {}).get("value"))


def resolve_offer(row: dict, urls: list[str], texts: list[str], *, reread: bool = False) -> dict:
    """
    The whole offer onto the row, every part with its passage, its document
    and this reader's version. On a re-read the per-share cash is read again
    too (a stored row may carry a contingent payment as its price); a reading
    that finds none keeps the stored figure.
    """
    refused = None
    if reread:
        for text in texts:
            offer, basis = parse.parse_offer(text, (row.get("target") or {}).get("name"))
            if offer is not None:
                if offer != row.get("offerPrice"):
                    row["offerPrice"], row["offerBasis"] = offer, basis
                # A row left with no price by an earlier reader stands as a
                # deal again once one is read where its holders are paid
                # (Monogram's $4.04), and its financials are read at the
                # announcement by the financials pass, as a new row's are.
                if row.get("status") == "no-offer":
                    row["status"] = "ok"
                    row.pop("financialsReader", None)
                break
        else:
            # Nothing read. The stored figure stands where this reader cannot
            # see it at all, and is withdrawn where every passage it is stated
            # in is one the reader now refuses: a price is never kept because
            # an earlier reader took it from the wrong sentence.
            refused = parse.refused_offer(texts, row.get("offerPrice"), (row.get("target") or {}).get("name"))
    # Cash and stock is the offer reader's own call where no document says
    # the consideration is mixed: on a re-read it is made again, so a
    # correction that finds no stock puts the cash back.
    if reread and row.get("consideration") == "cash and stock" and not any(parse.mixed_consideration(t) for t in texts):
        row["consideration"] = "cash"
    total = row.get("statedTotal")
    for k in OFFER_FIELDS:
        row.pop(k, None)
    row["offerReader"] = OFFER_READER
    # A total the filing works from the buyer's shares alone (2.44 Equitrans
    # shares at $8.68) never rested on the cash figure now refused.
    if refused and total and not total.get("cash"):
        row["statedTotal"] = total
    if refused:
        was = row.get("offerPrice")
        row["offerPrice"], row["offerBasis"] = None, None
        row["offerWithdrawn"] = f"no per-share price is stated where the holders are paid; the ${was:,.4g} read before is {refused['reason']}: {refused['excerpt'][:300]}"
    agreed = row.get("announced") if row.get("announcedBasis") in AGREEMENT_BASES else None
    # With no cash price the deal is read as one paid in stock: the value its
    # filing states for the acquirer's shares, or the ratio times the close it
    # states, and nothing where it states neither (parse.read_stock_offer).
    o = parse.read_offer(texts, row.get("offerPrice"), row.get("offerBasis"), agreed, row.get("announcedOriginal"), (row.get("target") or {}).get("name"))
    # The price was wrong, not the deal. Where the filing or the announcement
    # puts a value on the whole of it (Energy Transfer Partners, $21.3bn), the
    # row stands on that with no price a share.
    if refused and row.get("status") == "ok" and o["implied"] is None and not valued_whole(row, o["stock"] or row.get("consideration") in ("cash and stock", "stock")):
        row["status"] = "no-offer"
    if row.get("offerPrice") is None and not o["stock"]:
        if row.get("offerWithdrawn"):
            row["offerUnresolved"] = row["offerWithdrawn"]
        return row
    if o["perShare"]:
        # The price read was the price per ADS: the row's price is per share.
        row["offerPrice"], row["offerBasis"] = o["perShare"]
    flat = [re.sub(r"\s+", " ", t) for t in texts]
    money = parse.offer_currency(flat, row.get("offerPrice"))
    if money:
        row["offerCurrency"] = money
    row["offerComponents"] = [{**c, "document": _where(urls, flat, c.get("excerpt")), "reader": OFFER_READER} for c in o["components"]][:12]
    if o["allStock"]:
        # Paid in the acquirer's shares alone: no cash price was read, or the
        # price read is the stated value of shares the ratio alone makes up.
        row["consideration"] = "stock"
    elif o["stock"] and row.get("consideration") in ("cash", None):
        row["consideration"] = "cash and stock"
    if o["implied"] is not None:
        row["offerImplied"], row["offerImpliedMethod"], row["offerImpliedDate"], row["offerImpliedBasis"] = o["implied"], o["method"], o["date"], o["basis"]
    if o["adsRatio"]:
        row["adsRatio"] = o["adsRatio"]
    if o["perAds"] is not None:
        row["offerPerAds"] = o["perAds"]
    if o["unresolved"]:
        row["offerUnresolved"] = o["unresolved"]
        read_whole_price(row, urls, texts)
    if row.get("consideration") in ("cash and stock", "stock"):
        read_stated_total(row, urls, texts)
        read_implied(row, urls, texts)
    return row


def read_implied(row: dict, urls: list[str], texts: list[str]) -> dict:
    """What the proxy says the whole package was worth on the last day before it was announced (implied.py), from the first document that says."""
    row["impliedValue"] = {"reader": implied.IMPLIED_READER}
    for u, t in zip(urls, texts):
        found = implied.read(t, row["announced"], row.get("offerPrice")) if row.get("announced") else None
        # Shares alone, worth less than the cash the filing pays: they are paid beside it, or in place of it, and are not the whole.
        cash = (row.get("wholePrice") or {}).get("reads") in ("part", "choice") or "in cash" in str(row.get("offerBasis") or "").lower()
        if found and found.get("shares") and cash and (row.get("offerPrice") or 0) > found["value"]:
            found = None
        if found:
            row["impliedValue"] = {**found, "document": u, "reader": implied.IMPLIED_READER}
            break
    return row


def read_stated_total(row: dict, urls: list[str], texts: list[str]) -> dict:
    """The package's value where the filing prints it and the terms reproduce it (total.py), with its day, the buyer's price and the passage."""
    reads = (row.get("wholePrice") or {}).get("reads")
    # A price that is all a holder is paid needs no sum (Nalco's $38.80, or 0.7005 of an Ecolab share).
    if reads in ("cash", "choice", "value"):
        return row
    found = total.stated_total(texts, row.get("offerPrice"), row.get("announced"), (row.get("target") or {}).get("name"), reads != "part", row.get("unaffectedPriceStated"))
    row["statedTotal"] = {"reader": total.TOTAL_READER} if not found else {**found, "document": _where(urls, [re.sub(r"\s+", " ", t) for t in texts], found["excerpt"]), "reader": total.TOTAL_READER}
    return row


def read_whole_price(row: dict, urls: list[str], texts: list[str]) -> dict:
    """
    What the filing says the price read is, on a row whose package it does not
    value (whole.py): kept with its passage, and kept as read-and-unsettled
    where the wording settles nothing, so a reader knows it was looked for.
    """
    found = whole.whole_price(texts, row.get("offerPrice"), (row.get("target") or {}).get("name"))
    flat = [re.sub(r"\s+", " ", t) for t in texts]
    row["wholePrice"] = {"reads": None, "reader": whole.WHOLE_READER} if not found else {
        "reads": found["reads"], "excerpt": found["excerpt"], "document": _where(urls, flat, found["excerpt"]), "reader": whole.WHOLE_READER}
    return row


def set_aside_cashout(row: dict, texts: list[str]) -> bool:
    """
    A going-private by reverse stock split is rejected, as a tender for
    another security is: its price is a cash-out of fractional holdings, and
    no company is sold (parse.reverse_split_cashout). The price stays on the
    row with the sentence it was read from (cashoutBasis), so the call can be
    checked against the filing. From offerReader 7.
    """
    if row.get("status") not in ("ok", "no-offer"):
        return False
    found = parse.reverse_split_cashout(texts, row.get("offerPrice"))
    if not found:
        return False
    row["status"] = "rejected"
    row["error"] = "a reverse-split cash-out: holders left with a fraction of a share are paid for it and the company continues, owned by its larger holders; no sale of control"
    row["cashoutBasis"] = found["excerpt"]
    return True


def offer_ties(row: dict) -> list[tuple[float, str]] | None:
    """What a premium is tied to: the whole offer per share and per ADS, [] where it is unresolved, None for a row read before the offer reader."""
    if not row.get("offerReader") or (row.get("offerReader") or 1) < WHOLE_OFFER_READER:
        return None
    if row.get("offerImplied") is None:
        # Quoted per ADS with no ratio stated: the ADS price alone.
        return [(row["offerPerAds"], "ADS")] if row.get("offerPerAds") is not None and not row.get("offerUnresolved") else []
    ties = [(row["offerImplied"], "share")]
    if row.get("offerPerAds") is not None:
        ties.append((row["offerPerAds"], "ADS"))
    return ties


def tied_statements(row: dict, urls: list[str], texts: list[str]) -> tuple[list[dict], list[dict]]:
    """Every document's premium statements, tied to the row's whole offer."""
    statements: list[dict] = []
    aside: list[dict] = []
    agreed = row.get("announced") if row.get("announcedBasis") in AGREEMENT_BASES else None
    ties = offer_ties(row)
    for url, text in zip(urls, texts):
        kept, set_aside = parse.premium_statements(text, row.get("offerPrice"), agreed, cash_only=row.get("consideration") == "cash", original=row.get("announcedOriginal"), ties=ties, tie_date=row.get("offerImpliedDate"))
        statements.extend({**s, "document": url} for s in kept)
        aside.extend({**s, "document": url} for s in set_aside)
    return statements, aside


def apply_premiums(row: dict, statements: list[dict], aside: list[dict], texts: list[str]) -> dict:
    """The deal's premiums onto its row, with every statement kept and set aside as the provenance behind them."""
    chosen = parse.choose_premiums(statements, row.get("offerPrice"), cash_only=row.get("consideration") == "cash", texts=texts, ties=offer_ties(row))
    # Where the package includes stock and the filing gives no value for it,
    # there is nothing to check a premium against. The premium is then the
    # filing's own statement, untied, as it was before the offer reader, and
    # the row says so: setting every such statement aside would take the
    # premium off some 330 stock deals whose proxies state it plainly.
    row.pop("premiumTie", None)
    # A package with stock is worth what the acquirer's shares are worth on the
    # day: its premium is checked against the whole offer where it is measured
    # on the day the offer is valued (premium_statements), or where the price
    # it states reproduces it from the whole offer (Coventry's 30.2% is the
    # $42.08 of 17 August over the $32.32 unaffected close of 14 August), and
    # stands untied, saying so, where it is measured on another day or on none
    # and nothing checks it (TWC's 17% is to 11 February, the package valued on
    # the 12th).
    valued_on = row.get("offerImpliedDate") if row.get("consideration") != "cash" else None
    if row.get("offerReader") and statements:
        if row.get("offerUnresolved"):
            row["premiumTie"] = f"untied: the offer is unresolved ({row['offerUnresolved']}); the premium is the filing's own statement, not checked against the offer"
        elif offer_ties(row) and chosen.get("premium1DayUntied"):
            row["premiumTie"] = f"untied: the premium {chosen['premium1DayUntied']}; a stock package's premium over its unaffected price is often measured on its value at signing, so the premium is the filing's own statement, not checked against the offer"
        elif offer_ties(row) and valued_on and chosen["premium1Day"] is not None and chosen["unaffectedDate"] != valued_on and chosen["unaffectedPriceStated"] is None:
            on = f"measured to {chosen['unaffectedDate']}" if chosen["unaffectedDate"] else "measured to no stated day"
            row["premiumTie"] = f"untied: the premium is {on} and the whole offer is valued on {valued_on}; a package with stock is worth what the acquirer's shares are worth on the day, so the premium is the filing's own statement, not checked against the offer"
        elif offer_ties(row):
            row["premiumTie"] = "tied to the whole offer"
    for k in ("premium1Day", "premium30DayVwap", "premium52WeekHigh", "unaffectedPriceStated", "unaffectedPricePer", "unaffectedDate", "unaffectedPriceBasis", "premiumBasis", "premiumPreAnnouncement", "premiumPreAnnouncementDate"):
        row[k] = chosen[k]
    keep = ("basis", "window", "premium", "price", "date", "unaffected", "proposal", "proposalReference", "proposalDocument", "fitsOffer", "namesOffer", "sharesReference", "excerpt", "document")
    row["premiumStatements"] = [{**{k: s.get(k) for k in keep}, **({"untied": s["untied"]} if s.get("untied") else {})} for s in statements][:12]
    row["premiumsSetAside"] = [{k: s.get(k) for k in ("reason", "excerpt", "document")} for s in aside][:8]
    row["premiumReader"] = PREMIUM_READER
    return row


#: the bases under which "announced" is an agreement's date, so a premium's reference date can be measured against it
AGREEMENT_BASES = ("merger agreement", "amended merger agreement")

#: The rule that dates a row. 2: the loose reading takes only the deal's own
#: agreement ("entered into a merger agreement", "an Asset Purchase
#: Agreement"), not any agreement the proxy recites (a settlement, a credit
#: facility, a confidentiality agreement). A row dated under an earlier
#: rule is resolved again with its premiums; the guard lets a date move only
#: when this moves, and the financials then move with it.
ANNOUNCED_READER = 2


def resolve_announcement(row: dict, texts: list[str]) -> dict:
    """
    The date of the agreement whose terms the row records, where the row has
    only the filing date or an agreement date more than a year before the
    filing (which finalize replaces with the filing date):

      - a revised deal is dated by its latest amendment or restatement
        (Alere's $51.00 is the April 2017 amendment's; the January 2016
        agreement goes to announcedOriginal), and
      - an agreement the filing names without "Agreement and Plan of Merger,
        dated ..." is read from its other wordings (Paramount's "transaction
        agreement, dated as of July 7, 2024").

    A filing date stands where neither is stated. A row re-dated here has its
    financials read again at the new date (financialsReader is cleared).
    """
    filed = row.get("filed") or row.get("announced")
    if not filed:
        return row
    row["announcedReader"] = ANNOUNCED_READER
    floor = (date.fromisoformat(filed[:10]) - timedelta(days=400)).isoformat()
    current = row.get("announced") or ""
    amended = max((d for d in (parse.parse_amendment_date(t) for t in texts) if d and floor <= d <= filed), default=None)
    # A row already dated by an agreement stands, unless the documents state a
    # later amendment of it that changed the price the row records: iRobot's
    # $51.75 is the July 2023 amendment's ("reduced from $61.00 in cash, to
    # $51.75 in cash"). Most amendments are technical and leave the terms, the
    # announcement and the premium's reference where they were.
    if row.get("announcedBasis") in AGREEMENT_BASES and floor <= current <= filed and not (amended and amended > current and parse.price_revised(texts, row.get("offerPrice"))):
        return row
    loose = None
    for t in texts:
        loose = loose or parse.parse_agreement_date_loose(t, floor, filed)
    if amended and (not loose or amended >= loose):
        was_agreement = row.get("announcedBasis") in AGREEMENT_BASES and current and current != amended
        # The first agreement, which may be well over a year before the filing.
        earlier = [d for t in texts for d in [parse.parse_agreement_date(t) or parse.parse_agreement_date_loose(t, "1990-01-01", amended)] if d and d < amended]
        original = current if was_agreement else (min(earlier) if earlier else None)
        if original:
            row["announcedOriginal"] = original
        row["announced"], row["announcedBasis"] = amended, "amended merger agreement"
    elif loose:
        row["announced"], row["announcedBasis"] = loose, "merger agreement"
    if row.get("announced") != current:
        row.pop("financialsReader", None)
    return row


def set_aside_buyer(row: dict, found: dict | None) -> dict:
    """
    A proxy whose registrant issues the shares is the buyer's, not the
    target's (parse.filer_is_buyer): no price, no premium and no multiple of
    its own, the same verdict as an acquirer-side vote. Only a merger proxy
    still standing as a deal is judged: a de-SPAC or a rejection stands.
    """
    if not found or (row.get("source") or "SC 13E3") not in MERGER_PROXIES or row.get("status") not in ("ok", "no-offer"):
        return row
    row["offerPrice"], row["offerBasis"] = None, None
    row["status"] = "no-consideration"
    row["error"] = "the filer issues the shares: it is the buyer in a joint proxy, not the company acquired"
    row["acquirerSideBasis"] = found.get("evidence") or []
    return row


#: The rule that says which company a row is about. 2: the company whose
#: holders are paid. A merger proxy that pays another company's holders in the
#: registrant's own stock is the buyer's (parse.paid_elsewhere: Endologix for
#: Nellix, Real Goods Solar for Earth Friendly, Crescent Capital BDC for
#: Alcentra), one that puts a split-off to its own holders acquires nothing
#: (parse.split_off: FNF's FNFV redemption, Liberty Interactive's and Liberty
#: Media's), and either is set aside with its reason rather than kept as a deal
#: for the wrong company. The name is the one the registrant filed under (the
#: form index), not the one EDGAR shows today: Meredith, not "Hawkeye
#: Acquisition, Inc.", the vehicle Gray merged into it; Brigham Minerals, not
#: "MNRL Sub Inc.". A take-private statement the deck index now files under
#: another deal's subject company takes that company (Liberty TripAdvisor's
#: last 13E-3 amendment was stored under Tripadvisor, its buyer). A row judged
#: before this version is judged again from its first document, and the guard
#: records each change under this version.
#: 3: a registrant whose own holders receive only shares of its successor
#: formed for the deal ("New Medtronic", "New ARRIS", "the new holding
#: company") is not paid by anyone; the other company's holders, paid in that
#: successor's shares, are (parse._into_successor). Medtronic's proxy stood as
#: a deal for Medtronic at Covidien's $35.19, ARRIS's at Pace's cash, Endo's
#: at Paladin's, Charter's at Time Warner Cable's. Only a row whose reading
#: has stock in it can be such a buyer, so only those judged under 2 are
#: judged again (target_due).
TARGET_READER = 3


def set_aside_target(row: dict, split: dict | None, paid: dict | None) -> dict:
    """
    A merger proxy that is not the acquired company's own: a split-off is
    rejected (nothing is acquired), a proxy that pays another company's
    holders in the registrant's stock is the buyer's (no-consideration, as an
    acquirer-side vote is). Only a row still standing as a deal is judged.
    """
    if (row.get("source") or "SC 13E3") not in MERGER_PROXIES or row.get("status") not in ("ok", "no-offer"):
        return row
    # A reverse merger is kept and labelled for what it is (formindex.judge_spac):
    # the private company's holders are paid in the listed company's stock by design.
    if row.get("dealType") == "reverse-merger" and not split:
        return row
    if split:
        row["offerPrice"], row["offerBasis"] = None, None
        row["status"] = "rejected"
        row["error"] = "a split-off: the filer redeems its own stock for a subsidiary's shares, and no company is acquired"
        row["targetBasis"] = split.get("evidence") or []
    elif paid:
        row["offerPrice"], row["offerBasis"] = None, None
        row["status"] = "no-consideration"
        row["error"] = f"the consideration is paid to {', '.join(paid.get('paid') or ['another company'])}'s holders, in the filer's own stock: the filer is the buyer, not the company acquired"
        row["targetBasis"] = paid.get("evidence") or []
    return row


def name_as_filed(row: dict, filed: str | None) -> dict:
    """
    The target under the name it filed under. EDGAR's name is today's, and a
    company bought is often renamed for the vehicle merged into it ("Hawkeye
    Acquisition, Inc." for Meredith); today's name is kept beside it as
    currentName, since it is the one EDGAR searches by.
    """
    target = row.get("target") or {}
    filed = (filed or "").strip()
    if filed and parse.norm_name(filed) != parse.norm_name(target.get("name")):
        target.setdefault("currentName", target.get("name"))
        target["name"] = filed
    return row


def _reading_status(row: dict) -> str | None:
    """A row's own reading's status: a duplicate keeps it as readStatus, and is judged on it."""
    return row.get("readStatus") if row.get("status") == "duplicate" else row.get("status")


def judge_target(row: dict, text: str | None, filed: str | None = None) -> dict:
    """
    A stored merger proxy's target judged again from its first document: the
    name it filed under, then whose holders it pays. A duplicate is judged on
    its own reading, which dedupe restores before it re-decides the deal: a
    buyer's earlier proxy left standing as a duplicate would otherwise become
    the deal's primary once the later one is set aside.
    """
    name_as_filed(row, filed)
    if text:
        name = (row.get("target") or {}).get("name") or ""
        dup = row.get("status") == "duplicate"
        if dup:
            row["status"] = row.get("readStatus")
        set_aside_buyer(row, parse.filer_is_buyer(text, name))
        set_aside_target(row, parse.split_off(text, name), parse.paid_elsewhere(text, name))
        if dup:
            row["readStatus"], row["status"] = row["status"], "duplicate"
    row["targetReader"] = TARGET_READER
    return row


def reidentify_target(row: dict, target: dict, basis: str) -> dict:
    """
    A row stored under the wrong company takes the right one. What was read
    at the old company's CIK (the share count, the LTM, the balance sheet) is
    dropped, so the financials pass reads it again at the new one.
    """
    row["target"] = {k: target.get(k) for k in ("name", "cik", "sic", "sicDescription", "state")}
    row["targetBasis"] = [basis]
    # The buyer is derived again from the deal's buyer group (database.finalize).
    for k in FINANCIAL_FIELDS + ("formsUsed", "financialsReader", "companyFactsMissing", "acquirer"):
        row.pop(k, None)
    row["targetReader"] = TARGET_READER
    return row


def target_due(row: dict) -> bool:
    """
    Whether a row's target is judged again: every row judged before rule 2,
    and one judged under 2 whose reading has stock in it, the only kind rule 3
    can set aside. A buyer whose holders are exchanged into its successor
    pays the target's holders in that successor's shares, so its proxy's
    reading always has stock: a consideration of stock or cash and stock, or
    a part of the offer in stock. On the 7 November 2026 file this makes 960
    rows judged under 2 due again, of some 1,800; judged again, the all-cash
    rest would not change.
    """
    v = row.get("targetReader") or 1
    if v >= TARGET_READER:
        return False
    if v < 2:
        return True
    return row.get("consideration") in ("stock", "cash and stock") or any(c.get("part") == "stock" for c in row.get("offerComponents") or [])


def needs_target_reread(row: dict) -> bool:
    """A merger proxy still standing as a reading of a deal (a duplicate on its own reading) whose target was judged under an earlier rule (target_due)."""
    return target_due(row) and (row.get("source") or "SC 13E3") in MERGER_PROXIES and _reading_status(row) in ("ok", "no-offer") and bool(row.get("documentsRead"))


def reread_stale_targets(rows: dict[str, dict], ids: list[str], write, *, filed: dict[str, str] | None = None, cap: int | None = None, minutes: float = 15) -> int:
    """
    Judge again the target of every merger proxy in `ids` judged under an
    earlier rule, from its first document only, until the time budget is
    spent; a run cut short carries on next time. Filings of the last
    RECENT_MONTHS first, then the rest, oldest first within each (recent_first).
    `filed` maps an accession to the name its filer filed under (the form index).
    """
    budget = float(os.environ.get("PRECEDENTS_TARGET_MINUTES", minutes)) * 60
    todo = recent_first([i for i in ids if needs_target_reread(rows[i])], rows, key=lambda i: rows[i].get("filed") or "")
    if not todo:
        return 0
    print(f"{len(todo)} merger proxies whose target was judged under an earlier rule; judging them again for up to {budget / 60:.0f} minutes", file=sys.stderr, flush=True)
    started, done, aside = time.time(), 0, 0
    for i in todo:
        if time.time() - started > budget:
            break
        row = rows[i]
        try:
            text = to_text(fetch(row["documentsRead"][0], cap=cap))
        except Exception as e:  # noqa: BLE001
            row.setdefault("readErrors", []).append(f"{row['documentsRead'][0].rsplit('/', 1)[-1]}: {str(e)[:60]}")
            continue
        status = row.get("status")
        judge_target(row, text, (filed or {}).get(i))
        aside += row.get("status") != status
        done += 1
        if done % 10 == 0:
            write(rows)
    print(f"{done} of {len(todo)} targets judged again, {aside} set aside", file=sys.stderr, flush=True)
    return done


def reread_premiums(row: dict, *, cap: int | None = None, filed: str | None = None) -> dict:
    """
    A stored row's premiums read again from the documents it was read from.
    The agreement date and the financials stand: they were not what was
    wrong. The offer is read again only where an earlier offer reader read it
    (resolve_offer), and premiums are then tied to the whole offer.
    """
    statements: list[dict] = []
    aside: list[dict] = []
    texts: list[str] = []
    urls = row.get("documentsRead") or []
    for url in urls:
        try:
            texts.append(to_text(fetch(url, cap=cap)))
        except Exception as e:  # noqa: BLE001
            row.setdefault("readErrors", []).append(f"{url.rsplit('/', 1)[-1]}: {str(e)[:60]}")
            return row
    # A row dated by its filing, or by an agreement since revised, is dated
    # by the agreement it records before any premium is measured against it.
    resolve_announcement(row, texts)
    if offer_due(row):
        resolve_offer(row, urls, texts, reread=True)
        if set_aside_cashout(row, texts):
            return row
    statements, aside = tied_statements(row, urls, texts)
    row = apply_premiums(row, statements, aside, texts)
    # A stored merger proxy read again is asked the joint-proxy question too
    # (Teledyne's proxy for FLIR stood as a deal for FLIR at $56.00), and
    # whose holders it pays.
    if texts and (row.get("source") or "SC 13E3") in MERGER_PROXIES:
        return judge_target(row, texts[0], filed)
    return row


def reread_stale_premiums(rows: dict[str, dict], ids: list[str], write, *, cap: int | None = None, minutes: float | None = None, filed: dict[str, str] | None = None) -> int:
    """
    Read again the premiums of every row in `ids` that an earlier reader
    wrote, filings of the last RECENT_MONTHS first and then the rest, oldest
    first within each (recent_first), until the time budget is spent. A run
    cut short keeps what it read (written every ten rows) and the next run
    carries on, so a correction to the reader reaches the whole database over
    a run or two without a step ever overrunning its timeout.
    """
    budget = float(os.environ.get("PRECEDENTS_REREAD_MINUTES", minutes if minutes is not None else 40)) * 60
    todo = recent_first([i for i in ids if needs_premium_reread(rows[i])], rows, key=lambda i: rows[i].get("filed") or "")
    if not todo:
        return 0
    print(f"{len(todo)} rows read with an earlier premium reader; reading their premiums again for up to {budget / 60:.0f} minutes", file=sys.stderr, flush=True)
    started, done = time.time(), 0
    for i in todo:
        if time.time() - started > budget:
            break
        reread_premiums(rows[i], cap=cap, filed=(filed or {}).get(i))
        done += 1
        if done % 10 == 0:
            write(rows)
    print(f"{done} of {len(todo)} rows' premiums read again", file=sys.stderr, flush=True)
    return done


def needs_premium_reread(row: dict) -> bool:
    """A stored row with documents read and premiums, its date or its offer from an earlier reading."""
    stale = premium_due(row) or (row.get("announcedReader") or 1) < ANNOUNCED_READER or offer_due(row)
    return stale and bool(row.get("documentsRead")) and row.get("status") in ("ok", "no-offer")


#: an unaffected close a stored statement goes on to call the period's high
_CLOSE_THEN_HIGH = re.compile(r"\b(?:unaffected|undisturbed)\s+(?:closing\s+)?(?:share\s+|stock\s+|trading\s+)?(?:price|clos)[^%]{0,240}?(?:highest|52[\s-]*week|\bhigh\b)", re.I)


def premium_symptoms(row: dict) -> list[str]:
    """
    What, on a row whose premiums premium reader 6 chose, reader 7 chooses
    differently, from the stored statements alone and with no request:

      - a premium chosen from a statement flagged a proposal's that neither
        names the agreed offer nor is measured to the unaffected price;
      - one chosen from a statement naming a proposal by its defined term,
        or saying what was proposed, which 6 did not flag;
      - a statement read as a premium to the 52-week high whose clause is a
        premium to the unaffected close that it also calls the high.

    A row with none of them chooses the same premiums under 7.
    """
    out: list[str] = []
    stmts = row.get("premiumStatements") or []
    chosen = []
    for field, basis in (("premium1Day", "close"), ("premium30DayVwap", "vwap"), ("premium52WeekHigh", "high")):
        v = row.get(field)
        if v is None:
            continue
        chosen += [x for x in stmts if x.get("basis") == basis and x.get("premium") == v and (basis != "close" or x.get("date") == row.get("unaffectedDate"))]
    if any(not parse.premium_eligible(x) for x in chosen):
        out.append("a premium chosen from another proposal's statement")
    if any(not x.get("proposal") and (parse._NAMED_PROPOSAL.search(x.get("excerpt") or "") or re.search(r"\bpropos(?:ed|es|ing)\s+(?:that|to)\b", x.get("excerpt") or "", re.I)) for x in chosen):
        out.append("a premium chosen from a statement naming a proposal")
    if any(x.get("basis") == "high" and _CLOSE_THEN_HIGH.search(x.get("excerpt") or "") for x in stmts):
        out.append("an unaffected close read as the 52-week high")
    return out


def premium_due(row: dict) -> bool:
    """Whether a row's premiums are read again: every row read before reader 6, and one read under 6 with a symptom of what 7 chooses differently (premium_symptoms)."""
    v = row.get("premiumReader") or 1
    if v >= PREMIUM_READER:
        return False
    if v < _FLAGGED_PREMIUM_READER:
        return True
    return bool(premium_symptoms(row))


def offer_symptoms(row: dict) -> list[str]:
    """
    What, on a row read by offer reader 6, reader 7 reads differently, from
    the stored reading alone and with no request. Each correction 7 makes
    leaves a mark on the row it was wrong on:

      - a consideration called cash and stock where no part of the offer read
        is stock: the label came from a count of ratios that 7 no longer
        makes (a conversion rate, a fractional holding, a section number);
      - a price withdrawn, or left unresolved, because no sentence paying the
        holders stated one: 7 reads a sentence that pays them a price and a
        CVR, or an option, after it;
      - two readings filed the same day stating different prices (the
        placement's $5.68 beside the tender offer's $0.91);
      - a price above $1,000 a share, which a debt security's payment per
        $1,000 of principal reads as;
      - a part in stock whose passage names shares or holders the target's
        name does not plainly cover: in a joint proxy for two mergers it may
        be the other merger's ratio (Medley Management stood at Medley
        Capital's 0.8050). Many such names are the target's own ticker, and
        a re-read leaves those as they were.

    A row with none of them reads the same under 7, so it is not read again.
    On the 7 November 2026 file these make 312 rows due that were not, where
    a plain bump would have made every row read under 6 due (2,265 of the ok
    rows alone) and changed nothing on almost all of them.
    """
    out: list[str] = []
    parts = row.get("offerComponents") or []
    if row.get("consideration") == "cash and stock" and not any(c.get("part") not in ("cash", None) for c in parts):
        out.append("cash and stock with no part of the offer read in stock")
    reason = row.get("offerWithdrawn") or row.get("offerUnresolved") or ""
    if reason.startswith("no per-share price is stated where the holders are paid"):
        out.append("no price where the holders are paid")
    same_day: dict[str, set] = {}
    for o in row.get("offerHistory") or []:
        same_day.setdefault(o.get("filed"), set()).add(o.get("offerPrice"))
    if any(len(v) > 1 for v in same_day.values()):
        out.append("readings filed the same day state different prices")
    if (row.get("offerPrice") or 0) > 1000:
        out.append("a price above $1,000 a share")
    # A reverse split's cash-out (set_aside_cashout), or a price for a block
    # of shares, leaves its mark on what is derived from it: a going-private
    # statement that names no buyer, or an equity value far out of line with
    # the company's revenue or its own fee table.
    if row.get("source") in ("SC 13E3", "DEFM14C", "PREM14C") and row.get("offerPrice") is not None and not row.get("acquirer") and not (row.get("buyers") or []):
        out.append("a going-private statement naming no buyer")
    if any("above 60x" in f or "fee-table value" in f for f in row.get("flags") or []):
        out.append("an equity value out of line with revenue or the fee table")
    name = (row.get("target") or {}).get("name")
    if any(c.get("part") == "stock" and parse.names_another_party(c.get("excerpt") or "", name) for c in parts):
        out.append("a stock part whose passage may pay another company's holders")
    return out


def offer_due(row: dict) -> bool:
    """Whether a row's offer is read again: every row read before reader 6, and a row read under 6 with a symptom of what 7 corrects (offer_symptoms). None read under 7 is: see OFFER_READER 8."""
    v = row.get("offerReader") or 1
    if v >= SWEPT_READER:
        return False
    if v < WHOLE_OFFER_READER:
        return True
    return bool(offer_symptoms(row))


# ── XBRL company facts ───────────────────────────────────────────────────────


def _within_week(a: str, b: str) -> bool:
    """Two period ends within a week of each other: one period, whatever weekday a 52-53 week year ends on."""
    return abs((date.fromisoformat(a) - date.fromisoformat(b)).days) <= 7


@dataclass
class Fact:
    """One tagged figure with the filing it came from, or the rule it was built by."""

    key: str
    label: str
    value: float
    unit: str
    tag: str
    start: str | None
    end: str
    form: str
    filed: str
    accession: str
    period: str
    url: str
    #: how the number was built when it is not a single filed figure
    basis: str | None = None
    #: the other filing a built figure draws on (the 10-K behind an LTM sum)
    also: str | None = None


def _period_values(rows: list[dict]) -> dict[tuple[str, str], float]:
    """The latest filed figure for each period."""
    out: dict[tuple[str, str], dict] = {}
    for r in rows:
        k = (r["start"], r["end"])
        if k not in out or (r.get("filed") or "") >= (out[k].get("filed") or ""):
            out[k] = r
    return {k: float(r["val"]) for k, r in out.items()}


def _years_mended(rows: list[dict], whole: list[dict]) -> list[dict]:
    """
    A year cannot hold less than nine months of itself. Ladenburg Thalmann
    tagged all its revenue as contract revenue in its 10-Qs ($1,036m to
    September 2018) and only a part of it in its 10-K ($474m for the year), so
    the twelve months to September 2019 came to $512m in place of $1,429m.
    Where a year is below a shorter period from the same first day, the
    Revenues total for that year takes its place, if one is tagged and is not.
    """
    vals, tot = _period_values(rows), _period_values(whole)
    bad = {k for k, v in vals.items() if any(s == k[0] and e < k[1] and x > v for (s, e), x in vals.items())}
    fix = {k for k in bad if k in tot and tot[k] >= max(x for (s, e), x in vals.items() if s == k[0] and e < k[1])}
    return [r for r in rows if (r["start"], r["end"]) not in fix] + [r for r in whole if (r["start"], r["end"]) in fix] if fix else rows


class Filings:
    """
    A filer's XBRL company facts, read as they stood on a given day.

    `asof` drops every observation ending after it, and `known` every one
    filed after it (by default the same day), so the balance sheet, the LTM
    and the share count read as they were public at announcement: no period
    ending before the announcement but filed after it, and no restatement
    filed after it. A precedent is priced on the day it was agreed. Until
    December 2026 only the period end was checked, and an LTM ending weeks
    before the announcement was routinely a 10-Q filed after the deal was
    public (Ortho Clinical, announced 11 April 2022: the quarter to 3 April,
    filed 10 May).
    """

    def __init__(self, cik: str, asof: str | None = None, known: str | None = None):
        self.cik = str(cik).zfill(10)
        self.asof = asof
        self.known = known if known is not None else asof
        self.facts = fetch_json(f"{COMPANY_FACTS}/CIK{self.cik}.json")
        self.name = (self.facts.get("entityName") or "").strip()
        self._cache: dict[str, Fact | None] = {}

    def observations(self, tag: str, unit: str) -> list[dict]:
        """Every observation of one tag, in the first taxonomy that carries it, ending on or before `asof` and filed on or before `known`."""
        for tax in ("us-gaap", "ifrs-full", "dei", "srt"):
            node = self.facts.get("facts", {}).get(tax, {}).get(tag)
            if not node:
                continue
            rows = node.get("units", {}).get(unit)
            if not rows:
                continue
            out = []
            for r in rows:
                if not isinstance(r.get("val"), (int, float)):
                    continue
                if self.asof and r.get("end", "") > self.asof:
                    continue
                if self.known and (r.get("filed") or "") > self.known:
                    continue
                out.append({**r, "tag": f"{tax}:{tag}"})
            return out
        return []

    def at(self, tag: str, end: str) -> dict | None:
        """What a periodic filing of the day tagged at one balance sheet date, as first filed."""
        rows = [r for r in self.observations(tag, "USD") if r["end"] == end and not r.get("start") and r.get("form") in PERIODIC]
        return min(rows, key=lambda r: r.get("filed") or "9999", default=None)

    def sheet_date(self, floor: str) -> str | None:
        """The latest balance sheet filed by the day, no older than `floor`."""
        ends = [r["end"] for t in ("Assets", "LiabilitiesAndStockholdersEquity") for r in self.observations(t, "USD") if r.get("form") in PERIODIC]
        end = max(ends, default="")
        return end if end >= floor else None

    @staticmethod
    def _days(r: dict) -> float | None:
        if not r.get("start"):
            return None
        return (date.fromisoformat(r["end"]) - date.fromisoformat(r["start"])).days

    def _url(self, accn: str) -> str:
        return f"{ARCHIVES}/data/{int(self.cik)}/{accn.replace('-', '')}/{accn}-index.htm"

    @staticmethod
    def _period(r: dict) -> str:
        """
        The period's own label. Company facts' fy and fp describe the filing
        the figure came from, not the figure: the prior-year comparative in a
        Q3 2022 10-Q carries fp Q3 and fy 2022 though it ends in September
        2021. The label is read from the period's end and length.
        """
        y, m = r["end"][:4], int(r["end"][5:7])
        days = Filings._days(r)
        if days is not None and days >= 340:
            return f"FY{y}" if r.get("fp") == "FY" and str(r.get("fy")) == y else f"year to {r['end']}"
        if days is not None and days > 100:
            return f"{round(days / 91.3)}Q to {r['end']}"
        return f"Q{(m + 2) // 3} {y}" if days is not None else (f"FY{y}" if r.get("form") in ANNUAL else f"Q{(m + 2) // 3} {y}")

    def _fact(self, key: str, r: dict, basis: str | None = None, value: float | None = None) -> Fact:
        label, unit, _ = CONCEPTS[key]
        return Fact(
            key=key, label=label, value=float(value if value is not None else r["val"]), unit=unit, tag=r["tag"],
            start=r.get("start"), end=r["end"], form=r.get("form", ""), filed=r.get("filed", ""),
            accession=r.get("accn", ""), period=self._period(r), url=self._url(r.get("accn", "")), basis=basis,
        )

    # ── instants: the latest balance sheet ───────────────────────────────
    def instant(self, key: str) -> Fact | None:
        """Newest balance-sheet figure across every periodic filing."""
        ck = f"i:{key}"
        if ck in self._cache:
            return self._cache[ck]
        _, unit, tags = CONCEPTS[key]
        best = None
        for tag in tags:
            rows = [r for r in self.observations(tag, unit) if r.get("form") in PERIODIC and (self._days(r) or 0) <= 1]
            if not rows:
                continue
            by_end: dict[str, dict] = {}
            for r in rows:
                k = by_end.get(r["end"])
                if not k or (r.get("filed") or "9999") < (k.get("filed") or "9999"):
                    by_end[r["end"]] = r
            newest = max(by_end.values(), key=lambda r: r["end"])
            if not best or newest["end"] > best["end"]:
                best = newest
        f = self._fact(key, best) if best else None
        self._cache[ck] = f
        return f

    # ── flows ────────────────────────────────────────────────────────────
    def _durations(self, key: str, only: list[str] | None = None) -> tuple[str, list[dict]]:
        _, unit, tags = CONCEPTS[key]
        if only is not None:
            tags = only

        def best(candidates: list[str]) -> tuple[str, list[dict], str]:
            best_tag, best_rows, best_end = None, [], ""
            for tag in candidates:
                rows = [r for r in self.observations(tag, unit) if r.get("form") in PERIODIC and r.get("start")]
                if not rows:
                    continue
                end = max(r["end"] for r in rows)
                if end > best_end:
                    best_tag, best_rows, best_end = tag, rows, end
            return best_tag or "", best_rows, best_end

        tag, rows, end = best(tags)
        if only is not None:
            return tag, rows
        # Revenue is the total. A REIT tags its rent as lease income and only
        # its fees as contract revenue, beside a Revenues total (Wheeler: $0.2m
        # of contract revenue in a $18.7m quarter); where another revenue
        # concept is tagged for the same latest period and is larger, it is
        # the total and the smaller one is a part of it.
        # Only the Revenues total takes over, never a figure including excise
        # and sales taxes (RevenueFromContractWithCustomerIncludingAssessedTax
        # is larger for a brewer, and is not its revenue).
        if key == "revenue" and rows and tag != "Revenues":
            tot = [r for r in self.observations("Revenues", unit) if r.get("form") in PERIODIC and r.get("start")]
            mine = [r for r in rows if r["end"] == end]
            at = [r for r in tot if r["end"] == end]
            if at and mine and max(abs(float(r["val"])) for r in at) > max(abs(float(r["val"])) for r in mine):
                tag, rows = "Revenues", tot
            else:
                rows = _years_mended(rows, tot)
        # The fallback concepts, only where every usual one is missing or more
        # than fifteen months older than the date (see FALLBACK).
        floor = (date.fromisoformat(self.asof) - timedelta(days=456)).isoformat() if self.asof else ""
        if key in FALLBACK and (not rows or (floor and end < floor)):
            ftag, frows, fend = best(FALLBACK[key])
            if frows and fend > end:
                return ftag, frows
        return tag, rows

    def annual(self, key: str, only: list[str] | None = None) -> Fact | None:
        """The latest fiscal-year figure."""
        _, rows = self._durations(key, only)
        years = [r for r in rows if r.get("form") in ANNUAL and 340 <= (self._days(r) or 0) <= 400]
        if not years:
            return None
        by_end: dict[str, dict] = {}
        for r in years:
            k = by_end.get(r["end"])
            if not k or (r.get("filed") or "9999") < (k.get("filed") or "9999"):
                by_end[r["end"]] = r
        return self._fact(key, max(by_end.values(), key=lambda r: r["end"]))

    def ltm(self, key: str, only: list[str] | None = None) -> Fact | None:
        """The last twelve months of one line (_ltm); for revenue, from the concept that gives the latest (_latest_revenue)."""
        out = self._ltm(key, only)
        if key == "revenue" and only is None:
            ck = "L:revenue"
            if ck not in self._cache:
                self._cache[ck] = self._latest_revenue(out)
            return self._cache[ck]
        return out

    def _latest_revenue(self, first: Fact | None) -> Fact | None:
        """
        The revenue concept read first is the one tagged to the latest period,
        but it can have no fiscal year filed by the announcement, or only an
        old one, while another concept has a later twelve months. McAfee,
        announced 18 August 2010, tagged SalesRevenueNet in its 10-Qs and
        Revenues in its 10-K for 2009: as filed by then, SalesRevenueNet has
        no year and Revenues gives the twelve months to March 2010. So each
        usual concept is read on its own and one ending later than the first
        reading (by more than a week) takes over, if it is not a part of the
        first (_not_a_part); the fallback concepts only
        where no usual one ends within fifteen months (Wright Medical: net
        sales to March 2019 beside a Revenues year last tagged for 2014). A
        tie keeps the first reading, so a total chosen over its part (Wheeler)
        stands.
        """
        best = first
        usual = [f for f in (self._ltm("revenue", [t]) for t in CONCEPTS["revenue"][2]) if f]
        floor = (date.fromisoformat(self.asof) - timedelta(days=456)).isoformat() if self.asof else ""
        if not any(f.end >= floor for f in usual):
            usual += [f for f in (self._ltm("revenue", [t]) for t in FALLBACK["revenue"]) if f]
        for f in usual:
            if best is None or ((date.fromisoformat(f.end) - date.fromisoformat(best.end)).days > 7 and (first is None or self._not_a_part(f, first))):
                best = f
        return best

    def _not_a_part(self, cand: Fact, first: Fact) -> bool:
        """
        Whether a revenue concept may take over from the first reading: on
        the latest period both tag, it is not more than a tenth below it. A
        part (contract revenue beside a Revenues total, goods beside goods and
        services) can run to a later quarter than the total, which may have
        fallen back to its fiscal year, and must never replace it. With no
        period in common nothing shows it is the whole, and it does not.
        """
        mine = {(r.get("start"), r["end"]): float(r["val"]) for r in self.observations(cand.tag.split(":")[1], "USD") if r.get("start")}
        theirs = {(r.get("start"), r["end"]): float(r["val"]) for r in self.observations(first.tag.split(":")[1], "USD") if r.get("start")}
        common = [k for k in mine if k in theirs and theirs[k] > 0]
        if not common:
            return False
        k = max(common, key=lambda k: (k[1], k[0] or ""))
        return mine[k] >= 0.9 * theirs[k]

    def _ltm(self, key: str, only: list[str] | None = None) -> Fact | None:
        """
        Last twelve months: fiscal year + current YTD - prior-year YTD.

        The 10-Q carries the year-to-date figure and the comparative for the
        same months a year earlier, so the twelve months to the latest quarter
        end are one subtraction away from the 10-K. When the pieces are not
        there the fiscal year stands, and the basis says which.
        """
        ck = f"l:{key}:{','.join(only) if only else ''}"
        if ck in self._cache:
            return self._cache[ck]
        fy = self.annual(key, only)
        if not fy:
            self._cache[ck] = None
            return None
        _, rows = self._durations(key, only)
        fy_end = date.fromisoformat(fy.end)
        ytd = [r for r in rows if r.get("start") == (fy_end + timedelta(days=1)).isoformat() and r["end"] > fy.end and (self._days(r) or 0) < 300]
        out = fy
        if ytd:
            # The latest year to date as first filed, like the year itself: a
            # later filing's restated comparative of it was not there to read.
            cur = min(ytd, key=lambda r: (-date.fromisoformat(r["end"]).toordinal(), r.get("filed") or "9999"))
            cur_days = self._days(cur) or 0
            # A year earlier, within the week the match allows: a period ending
            # 29 February has no anniversary to replace(year=) into (Lennar).
            prior_end = date.fromisoformat(cur["end"]) - timedelta(days=365)
            prior = [r for r in rows if r.get("start") == fy.start and abs(date.fromisoformat(r["end"]) - prior_end).days <= 7 and abs((self._days(r) or 0) - cur_days) <= 7]
            if prior:
                p = self._prior_ytd(fy, cur, prior, rows)
                value = fy.value + cur["val"] - p["val"]
                out = self._fact(key, {**cur, "val": value}, basis=f"{fy.period} + {self._period(cur)} YTD − prior YTD", value=value)
                out.start = (date.fromisoformat(cur["end"]) - timedelta(days=365)).isoformat()
                out.also = f"{fy.form} for {fy.period}"
        self._cache[ck] = out
        return out

    def upto(self, end: str) -> "Filings":
        """
        The same company facts read as they stood at an earlier `end`, with
        no second request: the twelve months to a period end before the latest.
        """
        if self.asof and end >= self.asof:
            return self
        view = object.__new__(type(self))
        view.cik, view.asof, view.known, view.facts, view.name, view._cache = self.cik, end, self.known, self.facts, self.name, {}
        return view

    def _da_to(self, end: str) -> Fact | None:
        """
        D&A for the twelve months to `end`, within the week, as the whole line.

        A concept that is the whole line is read first, in the order of the
        list, each on its own (WGL tags utility D&A to the quarter, total D&A
        only to the year). Depreciation alone is a part of it: by the
        taxonomy's definition it leaves out the amortisation of intangible
        assets and the depletion of oil and gas properties, so where it is the
        only D&A filed for the period, the same twelve months of those two are
        added where the filer tags them. Snap One tagged Depreciation of $11.5m
        for 2023 beside AmortizationOfIntangibleAssets of $49.6m, and its cost
        of sales line states D&A of $61.1m, the sum; Jagged Peak, $1.9m beside
        depletion of $220.3m. Until November 2026 the reader took whichever
        concept reached the latest period, and 324 of 1,818 EBITDA figures on
        file were operating income plus depreciation alone.

        No guard against a filer that tags its whole D&A line as Depreciation
        is applied, because none that the company facts allow is sound. The
        test tried in review, Depreciation at or above a whole-line concept
        for some other period, fired on 31 of the 207 rows this path reaches
        in the run of 1 December 2026, and all 11 of them checked against the
        10-K (Exact Sciences, Stericycle, Everi's quarter, PAE, HMS, Intersil,
        Axiall, Callidus, Catalyst, Adesto, DigitalGlobe) present
        depreciation and the amortisation of intangibles as separate lines:
        the filer had put the whole-line concept on its depreciation alone,
        and the sum is right. 36 of the 207 tag a whole-line figure equal to
        depreciation plus amortisation for some period, which confirms it;
        none shows the reverse.

        A D&A that reads negative is no D&A: a sign or scale slip in the
        filing (Greystone tagged its $174,289 as negative; Belo its $30,103
        thousand as $30,103), and the twelve months built from it are passed
        over.
        """
        for t in DA_WHOLE:
            f = self.ltm("dAndA", [t])
            if f and _within_week(f.end, end) and f.value >= 0:
                return f
        dep = self.ltm("dAndA", ["Depreciation"])
        if dep and _within_week(dep.end, end) and dep.value >= 0:
            parts = [f for f in (self.ltm("dAndA", [t]) for t in DA_PARTS) if f and _within_week(f.end, end) and f.value > 0]
            if not parts:
                return dep
            tag = "+".join([dep.tag] + [f.tag.split(":")[1] for f in parts])
            return Fact(**{**asdict(dep), "value": dep.value + sum(f.value for f in parts), "tag": tag})
        # The utility concepts, as FALLBACK has them, only where no usual one
        # gives the twelve months: WGL tags utility D&A to the quarter and its
        # total D&A only to the year. A filer that tags Depreciation for the
        # period never has a segment's D&A read before it.
        for t in FALLBACK["dAndA"]:
            f = self.ltm("dAndA", [t])
            if f and _within_week(f.end, end) and f.value >= 0:
                return f
        return None

    @staticmethod
    def _prior_ytd(fy: Fact, cur: dict, prior: list[dict], rows: list[dict]) -> dict:
        """
        The prior-year year to date subtracted from the fiscal year, on the
        fiscal year's own basis. A company that moves a business to
        discontinued operations, or adopts a standard retrospectively, files
        the same months twice on two bases, and the twelve months are the year
        less its first months on the year's basis, plus the current months.

          the year's own quarters    where the annual filing tags the quarters
                                     before the prior year to date ends, their
                                     sum; where it tags those after, the year
                                     less their sum. Either is on the year's
                                     basis by construction.
                                     CAI International's 10-K for 2020 (rail
                                     moved to discontinued operations) states
                                     the first quarter of 2020 at $69.1m of
                                     revenue; the 10-Q of May 2020 had stated
                                     $105.0m with rail. LTM to March 2021:
                                     $294.0m + $80.8m - $69.1m = $305.7m, not
                                     $269.8m. L3's 10-K for 2017 states its
                                     fourth quarter's operating income at $263m
                                     of the year's $1,020m, so the nine months
                                     on that basis are $757m, not the $628m its
                                     10-Q had first filed: LTM to September
                                     2018 $1,107m, not $1,236m.
          a year restated later      otherwise, where a later filing states the
                                     year at another figure, the year is on
                                     the basis before that restatement: the
                                     months as last filed on or before the
                                     annual filing. Steel Connect's 10-K for
                                     fiscal 2021 includes IWCO; its 10-Q of
                                     June 2022 restates the nine months
                                     without it, and its next 10-K restates
                                     the year.
          a year not restated        otherwise the year is on the latest basis,
                                     and the months are the current filing's
                                     comparative (Sanara MedTech moved a
                                     business to discontinued operations in
                                     its third quarter of 2025: its 10-K for
                                     2025 is on the new basis, and the 10-Q of
                                     August 2026 restates the first half of
                                     2025 to $3.3m of operating income from the
                                     -$2.1m first filed)
          the first filed            where neither is filed, as before
        """
        fy_q = sorted((r for r in rows if r.get("accn") == fy.accession and r.get("start") and fy.start <= r["start"] and r["end"] <= fy.end and 80 <= (Filings._days(r) or 0) <= 100), key=lambda r: r["start"])
        target = max(prior, key=lambda r: r["end"])["end"]
        after = (date.fromisoformat(target) + timedelta(days=1)).isoformat()
        for start, stop in ((fy.start, target), (after, fy.end)):
            tiles, at = [], start
            for r in fy_q:
                if r["start"] == at and r["end"] <= stop:
                    tiles.append(r)
                    at = (date.fromisoformat(r["end"]) + timedelta(days=1)).isoformat()
            if tiles and _within_week(tiles[-1]["end"], stop):
                total = sum(float(r["val"]) for r in tiles)
                return {**tiles[-1], "start": fy.start, "end": target, "val": total if start == fy.start else fy.value - total}
        # A year that a later filing restates to another figure was filed on
        # the basis before the restatement: the months as they stood when it
        # was filed. A year never restated is on the latest basis: the months
        # as the current filing restates them beside its own year to date.
        restated = any(r.get("start") == fy.start and r["end"] == fy.end and (r.get("filed") or "") > (fy.filed or "") and abs(float(r["val"]) - fy.value) > 0.005 * abs(fy.value) for r in rows)
        if restated:
            then = [r for r in prior if (r.get("filed") or "9999") <= (fy.filed or "")]
            if then:
                return max(then, key=lambda r: r.get("filed") or "")
        else:
            same = [r for r in prior if r.get("accn") and r.get("accn") == cur.get("accn")]
            if same:
                return same[0]
        return min(prior, key=lambda r: r.get("filed") or "9999")

    def ebitda(self) -> Fact | None:
        """
        LTM operating income plus LTM depreciation and amortisation, both for
        the same twelve months, to the week: one period per multiple, never
        operating income of one year added to depreciation of another.

        The twelve months are the latest that both pieces are filed for. Most
        filers tag both to the latest quarter, and that is the period. Where
        they do not, the pieces are read again as they stood at the earlier of
        the two ends, rather than giving up:

          operating income ends first   New Senior (2021) and American
                                        Independence (2016) tagged operating
                                        income in the 10-K but not the next
                                        10-Q, while D&A ran a quarter later: the
                                        EBITDA is the fiscal year's, operating
                                        income and D&A both to 31 December
          the first D&A concept has     Ortho Clinical Diagnostics (2021) tagged
          no year                       quarterly D&A as DepreciationDepletion-
                                        AndAmortization but the year, in its first
                                        10-K, as DepreciationAndAmortization: no
                                        LTM under the first, $332.9m under the
                                        second, to the same 3 October 2021
          D&A ends first                operating income is read to D&A's end

        Until November 2026 the first case and the second gave no EBITDA at
        all: the reader asked only whether each concept's latest twelve months
        matched operating income's, and stopped when the first concept had no
        year. The October 2026 reading had added the pieces across periods
        instead; FINANCIALS_READER 3 withdrew that, and these three lost their
        EBITDA multiple with it.
        """
        ebit = self.ltm("ebit")
        if not ebit:
            return None
        da = self._da_to(ebit.end) or self.upto(ebit.end)._da_to(ebit.end)
        if not da:
            # D&A filed only to an earlier period: operating income to that end.
            ends = sorted({f.end for f in (self.ltm("dAndA", [t]) for t in CONCEPTS["dAndA"][2] + FALLBACK["dAndA"]) if f and f.end < ebit.end}, reverse=True)
            for end in ends[:1]:
                earlier = self.upto(end)
                e2 = earlier.ltm("ebit")
                if e2 and _within_week(e2.end, end):
                    ebit, da = e2, earlier._da_to(end)
            if not da:
                return None
        basis = f"operating income + D&A ({ebit.tag.split(':')[1]} + {da.tag.split(':')[1]})"
        if ebit.basis:
            basis = f"{ebit.basis}; {basis}"
        return Fact(**{**asdict(ebit), "key": "ebitda", "label": "EBITDA", "value": ebit.value + da.value, "basis": basis, "also": ebit.also})


def _shares_at(fl: Filings, asof: str, floor: str) -> tuple[float | None, dict | None]:
    """
    Cover-page shares (dei) at the last cover date on or before `asof`, the
    classes on one cover summed; the balance-sheet count when the filer
    stopped tagging the cover (some did in 2018). None when both are older
    than `floor`.
    """
    rows = [r for r in fl.observations("EntityCommonStockSharesOutstanding", "shares") if r.get("end", "") <= asof]
    if rows:
        latest = max(r["end"] for r in rows)
        if latest >= floor:
            on = [r for r in rows if r["end"] == latest]
            # One filing, several rows: share classes (their sum is the count).
            # Several filings on one date: an amendment repeating the original.
            by_accn: dict[str, list] = {}
            for r in on:
                by_accn.setdefault(r.get("accn", ""), []).append(r)
            accn, group = sorted(by_accn.items(), key=lambda kv: max(x.get("filed", "") for x in kv[1]))[-1]
            total = sum(sorted({float(r["val"]) for r in group}))
            return total / 1e6, {"tag": "dei:EntityCommonStockSharesOutstanding", "end": latest, "form": group[0].get("form", ""), "accession": accn}
    f = fl.instant("sharesOutstanding")
    if f and f.end >= floor:
        return f.value / 1e6, {"tag": f.tag, "end": f.end, "form": f.form, "accession": f.accession}
    return None, None


#: a tagged count at least this large (millions) is checked against the count
#: the transaction statement states: no target on file has had more than 4.9
#: billion shares (Hutchison Telecommunications International, 2010)
SCALE_FLOOR = 10_000.0
#: the band around 1,000 within which a tagged count over the stated count is
#: the same count with three zeros too many
SCALE_BAND = (975.0, 1025.0)


def _thousandfold(row: dict) -> bool:
    """Whether the row's company facts count is the count the statement states, a thousand times over (scale_by_stated)."""
    shares, stated = row.get("sharesOut"), row.get("statedShares")
    tag = (row.get("sharesBasis") or {}).get("tag")
    return bool(shares and stated and tag not in (None, STATED) and shares >= SCALE_FLOOR and stated >= 1.0 and SCALE_BAND[0] <= shares / stated <= SCALE_BAND[1])


def scale_by_stated(row: dict) -> None:
    """
    A company facts count of ten billion shares or more that is 1,000 times
    the count the transaction statement states, written out in full, is the
    same count tagged with three zeros too many, and is read in thousands
    (sharesBasis.scaled says so; equity value follows). Three rows of the
    file of 7 November 2026, each priced above any company on earth:

      Platinum Underwriters  24,827,245,000 on the cover and the balance
      (2014)                 sheet; the proxy states 24,836,879 issued and
                             outstanding, the 10-Q's weighted average 25,731,000
      Sun Healthcare (2012)  25,272,379,000 on the cover; 25,535,462 stated,
                             25,272,000 on the balance sheet
      HUGHES Telematics      105,895,928,000 on the cover and the balance
      (2012)                 sheet; 105,895,928 stated

    The tagged count must be the large one and the stated count written out
    in full (a million or more): Antero Midstream's proxy states "186,170
    shares of AMGP outstanding" from a table in thousands, beside a tagged
    186,209,000 that is right. The weighted average is no referee: Enzo
    Biochem, Safeguard Scientifics, Cadista and PSS World Medical each tag it
    in thousands' place (52,000 beside a cover of 52,402,804).

    It reads only the row, so a row is put right when its reader version is
    stamped, with no request.
    """
    if not _thousandfold(row):
        return
    shares, stated = row["sharesOut"], row["statedShares"]
    row["sharesBasis"] = {**row["sharesBasis"], "scaled": f"the tagged count, {shares * 1e6:,.0f}, is {shares / stated:,.1f} times the {stated * 1e6:,.0f} the transaction statement states: read in thousands"}
    row["sharesOut"] = round(shares / 1000, 3)



def _millions(value: float) -> float:
    """
    A flow in $m. Below $1m it keeps thousands: Arena Pharmaceuticals filed
    $37 thousand of revenue for the twelve months to September 2021, which at
    one decimal reads as 0.0, a revenue of nothing it never filed. A figure is
    0.0 only where the filing says zero.
    """
    return round(value / 1e6, 1 if abs(value) >= 1e6 else 3)


#: the figures a row is checked for, where nothing filed by the announcement gives them
POINT_IN_TIME = ("ltmRevenue", "ltmEbitda", "ltmEbit", "netDebt", "sharesOut")


def financials_at(cik: str, asof: str, sic: str | None = None) -> dict:
    """
    LTM revenue and EBITDA to the last period end on or before `asof`, the
    balance sheet at that date and the cover-page shares, in $mm and mm shares,
    all as filed on or before `asof` (Filings.known).

    A figure the filings of the day do not give stays absent, and is never
    filled from a later filing. Where a later filing would have given it,
    filedAfterAnnouncement names it, so the row can say why it is missing (an
    LTM whose only 10-Q was filed after the deal was public, a company whose
    first 10-K came after it).
    """
    fl = Filings(cik, asof=asof)
    out = _financials(fl, asof, sic)
    gaps = [k for k in POINT_IN_TIME if out.get(k) is None]
    if gaps:
        later = object.__new__(Filings)
        later.cik, later.asof, later.known, later.facts, later.name, later._cache = fl.cik, asof, None, fl.facts, fl.name, {}
        after = _financials(later, asof, sic)
        out["filedAfterAnnouncement"] = [k for k in gaps if after.get(k) is not None] or None
    return out


def part_of_a_lender(fl: "Filings", rev: "Fact", floor: str, sic: str | None, trade: str | None) -> str | None:
    """
    Why a bank's or a lender's revenue is only a part of it, or None.

    A bank tags its card and account fees as revenue from contracts with
    customers and its interest under other names, so the usual concepts read
    1st Constitution's $0.5m of fees as all it earned, beside $58.5m of net
    interest income. TCF tags its fees as Revenues, so the concept's name does
    not tell. The whole cannot be less than the net interest inside it, and
    that does: a bank that tags its whole revenue keeps it (Webster, PacWest),
    as does one with no lending of its own (BM Technologies). Only for banks
    and lenders: elsewhere the concept can be interest on idle cash.
    """
    if not (str(sic or "").startswith(("60", "61")) or str(trade or "").startswith(("a bank:", "a lender:"))):
        return None
    net = fl.ltm("netInterest")
    if not net or net.end < floor or not 0 <= rev.value < net.value:
        return None
    return f"the {rev.value / 1e6:,.1f} tagged as revenue is less than the net interest income of {net.value / 1e6:,.1f}, so it is only the fees"


def _financials(fl: "Filings", asof: str, sic: str | None = None) -> dict:
    """financials_at on a Filings view."""
    out: dict = {"forms": []}
    rev = fl.ltm("revenue")
    ebitda = fl.ebitda()
    ebit = fl.ltm("ebit")
    # A stale series (the tag was abandoned years before the deal) is not the
    # LTM at announcement: keep flows ending within fifteen months of the date.
    floor = (date.fromisoformat(asof) - timedelta(days=456)).isoformat()
    if rev and rev.end >= floor:
        out["ltmRevenue"] = _millions(rev.value)
        out["ltmPeriodEnd"] = rev.end
        out["forms"].extend([f"{rev.form} for {rev.period}"] + ([rev.also] if rev.also else []))
    if rev and rev.end >= floor:
        out["ltmRevenueEnd"] = rev.end
        out["revenueTag"] = rev.tag
    if ebitda and ebitda.end >= floor:
        out["ltmEbitda"] = _millions(ebitda.value)
        out["ltmPeriodEnd"] = out.get("ltmPeriodEnd") or ebitda.end
        out["ltmEbitdaEnd"] = ebitda.end
        out["ebitdaBasis"] = ebitda.basis
        # The impairment charged inside the same twelve months, as tagged, so
        # a reader can see an EBITDA that a write-down has depressed.
        imp = fl.ltm("impairment")
        if imp and not _within_week(imp.end, ebitda.end):
            # An EBITDA for an earlier twelve months than the latest (see
            # Filings.ebitda) is read beside that period's impairment.
            imp = fl.upto(ebitda.end).ltm("impairment")
        if imp and _within_week(imp.end, ebitda.end) and imp.value > 0:
            out["ltmImpairment"] = round(imp.value / 1e6, 1)
            out["impairmentTag"] = imp.tag
    # Operating income on its own twelve months, whether or not EBITDA was
    # built: an EV / EBIT multiple needs only the one concept, and a row whose
    # EBITDA pieces did not line up keeps its EBIT (Capri: $528m).
    if ebit and ebit.end >= floor:
        out["ltmEbit"] = _millions(ebit.value)
        out["ltmEbitEnd"] = ebit.end
    # Debt and cash at one balance sheet, proved on the page the filing prints
    # or withheld with the reason (balance.py): a tag that is not on a list is
    # never a company that owes nothing.
    end = fl.sheet_date(floor)
    if end:
        got = balance.net_debt(fl, fetch, end, sic)
        out["balanceSheetDate"] = end
        out["netDebt"], out["netDebtBasis"], out["netDebtProof"], out["netDebtWhy"] = got.get("netDebt"), got.get("basis"), got.get("proof"), got.get("why")
    why = part_of_a_lender(fl, rev, floor, sic, out.get("netDebtWhy")) if out.get("ltmRevenue") is not None else None
    if why:
        for k in ("ltmRevenue", "ltmRevenueEnd", "revenueTag"):
            out.pop(k, None)
        out["ltmPeriodEnd"] = out.get("ltmEbitdaEnd")
        out["ltmRevenueWhy"] = why
    shares, meta = _shares_at(fl, asof, floor)
    if shares and meta:
        out["sharesOut"] = round(shares, 3)
        out["sharesBasis"] = meta
    out["entityName"] = fl.name
    return out


# ── reading stored rows again ───────────────────────────────────────────────


#: what financials_at puts on a row
FINANCIAL_FIELDS = ("sharesOut", "ltmRevenue", "ltmEbitda", "ltmEbit", "ltmEbitEnd", "netDebt", "ltmPeriodEnd", "ltmRevenueEnd", "ltmEbitdaEnd", "revenueTag", "ltmImpairment", "impairmentTag", "balanceSheetDate", "ebitdaBasis", "netDebtBasis", "sharesBasis", "netDebtProof", "netDebtWhy", "ltmRevenueWhy", "filedAfterAnnouncement")

#: The reading a row's financials were made with. 3: the concept list (a
#: priced row read before it has its company facts read again, one request:
#: those with no revenue or no EBITDA first, because the concepts added may
#: give them one, then the rest, because an EBITDA read before may add
#: operating income and D&A of different twelve months). 4: the share count
#: the transaction statement states is a count of the shares outstanding,
#: never the shares issuable under options, awards, warrants or convertibles
#: (parse.outstanding_count). A row whose share count is the stated one, or
#: whose stated count's phrase now fails, has the count read again from its
#: own documents (stated_shares_stale); nothing else is asked of EDGAR, and
#: a row with neither is stamped without a request. 5: where the documents
#: state the target's share classes, the count is the sum of the classes that
#: receive the consideration on the same terms, or none (parse.stated_shares),
#: and a count naming another company is passed over; read again the same way.
#: The budget spreads it over a run or two. 6: the company facts are read
#: again for every priced row, because each of these can move a figure and
#: only the last can be told from the row alone:
#:   an EBITDA whose operating income and D&A the filer tagged to different
#:   latest periods is built for the latest twelve months both are filed for,
#:   instead of none (Filings.ebitda);
#:   D&A is the whole line, depreciation alone only with the amortisation and
#:   depletion beside it, and never negative (Filings._da_to);
#:   the prior-year months subtracted from the fiscal year are on the year's
#:   own basis (Filings._prior_ytd), so a filer that restated them (a business
#:   moved to discontinued operations, a standard adopted retrospectively) is
#:   no longer read on two bases at once;
#:   a cover count tagged a thousand times too large is read in thousands
#:   (scale_by_stated, from the row).
#: About 2,620 requests on the file of 7 November, inside one monthly run: the
#: run of 7 November made 2,342 within the pass's 30 minutes. A row read at
#: SHARES_READER or later has no document fetched again for its share count.
#: 7: net debt is proved on the balance sheet the filing prints, or withheld
#: with the reason (balance.py). Up to two requests more a row, so it is spread
#: over two or three monthly runs, recent filings first.
FINANCIALS_READER = 7
#: the version at which the company-facts reading last changed: a row read at
#: it or later is not asked for its company facts again when only the share
#: count's reading moves on
FACTS_CONCEPTS = 7
#: the version at which the stated share count's reading last changed: a row
#: read at it or later has its documents read again only when that moves
SHARES_READER = 5

#: days before a target whose company facts were not found (EDGAR answers 404:
#: it filed before XBRL, or not as itself) is asked again, rather than every month
FACTS_404_RETRY_DAYS = 183

#: what sharesOut says when it is the count the transaction statement states
STATED = "stated in the transaction statement"


def _facts_due(row: dict, today: date | None = None) -> bool:
    """Whether a row's company facts are to be asked for: read under an earlier concept list, or a 404 that has waited its six months."""
    missing = row.get("companyFactsMissing")
    if missing:
        try:
            return ((today or date.today()) - date.fromisoformat(missing[:10])).days >= FACTS_404_RETRY_DAYS
        except ValueError:
            return True
    # A deal whose agreement day has been corrected to an earlier one: accounts
    # closed after it are not what the buyer paid for (EMC, agreed in October
    # 2015, stood on its March 2016 balance sheet).
    if row.get("balanceSheetDate") and row.get("announced") and row["balanceSheetDate"] > row["announced"][:10]:
        return True
    return (row.get("financialsReader") or 1) < FACTS_CONCEPTS


def _shares_due(row: dict) -> bool:
    """Whether the stated share count is to be read again from the row's documents: read before its reading last changed, and stale."""
    return (row.get("financialsReader") or 1) < SHARES_READER and stated_shares_stale(row)


def needs_financials_reread(row: dict, today: date | None = None) -> bool:
    if not (row.get("status") == "ok" and row.get("offerPrice") is not None):
        return False
    # A 404 waits its six months for the company facts, but not for the share
    # count, which is read from the row's own documents.
    return (row.get("financialsReader") or 1) < FINANCIALS_READER or _facts_due(row, today)


def stated_shares_stale(row: dict) -> bool:
    """
    Whether the row's stated share count is to be read again from its
    documents: where it is the row's share count (the company facts carry
    none), always, because the count chosen is the one stated most often and
    passing over an award's or a holding's mention of the same number can
    change which that is; elsewhere, where the phrase kept with it is one the
    reader now passes over (the phrase is the whole match, so it is judged
    again on its own). A stated count beside the company facts' count is not
    the one equity value is built on, so its phrase is enough (the words
    before a count are not kept with it, so a count only they disqualify is
    judged when the row's documents are next read).
    """
    if row.get("statedShares") is None:
        return False
    if (row.get("sharesBasis") or {}).get("tag") == STATED:
        return True
    n, _ = parse.parse_shares(row.get("statedSharesBasis") or "")
    return n is None or round(n, 3) != row["statedShares"]


def reread_stated_shares(row: dict, *, cap: int | None = None) -> bool:
    """
    A stale stated share count read again from the documents the row was read
    from, as on a first reading (parse.stated_shares: the first that states
    one gives it, all of them read for the target's classes and what each
    receives); none stated, none kept. False where a document could not be
    fetched: the row keeps what it has and is asked again next run.
    """
    if not stated_shares_stale(row):
        return True
    texts = []
    for url in row.get("documentsRead") or []:
        try:
            texts.append(to_text(fetch(url, cap=cap)))
        except Exception as e:  # noqa: BLE001
            row.setdefault("readErrors", []).append(f"{url.rsplit('/', 1)[-1]}: {str(e)[:60]}")
            return False
    for k in ("statedShares", "statedSharesBasis", "statedSharesClasses"):
        row.pop(k, None)
    set_stated_shares(row, parse.stated_shares(texts, company=target_names(row, row.get("documentsRead") or [], texts), offer=row.get("offerPrice")))
    return True


def target_names(row: dict, urls: list[str], texts: list[str]) -> tuple[str, ...]:
    """
    The names a share count may call the target by: its name now, and the
    name on the cover of a document filed in its own EDGAR folder (the
    registrant, or a 13E-3's subject company). PhenixFIN's merger proxy was
    filed as Medley Capital Corporation, and states "54,474,211 shares of MCC
    Common Stock outstanding": the target's own count, under its old name.
    """
    target = row.get("target") or {}
    names = [target.get("name")] if target.get("name") else []
    try:
        folder = f"/data/{int(target.get('cik') or 0)}/"
    except ValueError:
        folder = None
    for url, text in zip(urls, texts):
        if folder and folder in url:
            names += [n for n in parse.registrant_names(text) if n not in names]
    return tuple(names)


def set_stated_shares(row: dict, reading: dict | None) -> None:
    """
    A stated share reading put on a row: statedShares (millions, to the
    thousand) and statedSharesBasis (the phrase), and, where the documents
    state classes, statedSharesClasses: each class's count, the classes summed
    and the sentence that shows they receive the same consideration, those
    left out and why, or why there is no count.
    """
    if not reading:
        return
    if reading.get("count"):
        row["statedShares"], row["statedSharesBasis"] = round(reading["count"], 3), reading.get("phrase")
    if reading.get("classes"):
        row["statedSharesClasses"] = {k: reading[k] for k in ("classes", "summed", "terms", "excluded", "classPrices", "why") if reading.get(k)}


def _stated_fallback(row: dict) -> None:
    """The share count the transaction statement gives, where the company facts carry none; a stated count withdrawn takes sharesOut with it. A sum of classes says which, on sharesBasis."""
    scale_by_stated(row)
    if (row.get("sharesBasis") or {}).get("tag") == STATED and row.get("sharesOut") != row.get("statedShares"):
        row["sharesOut"] = None
        row["sharesBasis"] = None
    if not row.get("sharesOut") and row.get("statedShares"):
        row["sharesOut"] = row["statedShares"]
        row["sharesBasis"] = None
    if row.get("sharesOut") and (row.get("sharesBasis") is None or row["sharesBasis"].get("tag") == STATED):
        basis = {"tag": STATED, "phrase": row.get("statedSharesBasis")}
        classes = row.get("statedSharesClasses") or {}
        if classes.get("summed"):
            basis["classes"] = classes["summed"]
            basis["terms"] = classes.get("terms")
            if classes.get("excluded"):
                basis["excluded"] = classes["excluded"]
            if classes.get("classPrices"):
                basis["classPrices"] = classes["classPrices"]
        row["sharesBasis"] = basis


def reread_financials(row: dict, *, cap: int | None = None) -> dict:
    """A stored row's financials at announcement read again; nothing else on the row changes."""
    # The share count first: a document that cannot be fetched leaves the row
    # as it was, at the reader it was read with, for the next run. A row read
    # at SHARES_READER or later read its count as the reader reads it now.
    if (row.get("financialsReader") or 1) < SHARES_READER and not reread_stated_shares(row, cap=cap):
        return row
    if not _facts_due(row):
        # Only the share count's reading moved since this row's company facts
        # were read (or EDGAR said it has none, and the six months are not up):
        # no request, and the facts stand as they were read.
        row["financialsReader"] = FINANCIALS_READER
        _stated_fallback(row)
        return row
    try:
        fin = financials_at(row["target"]["cik"], row["announced"], row["target"].get("sic"))
    except Exception as e:  # noqa: BLE001
        # EDGAR has no company facts for the target: keep the financials the
        # row has, record when it was asked, and ask again only after
        # FACTS_404_RETRY_DAYS rather than on every monthly run. Any other
        # failure is retried next run, as before.
        if "404" in str(e):
            row["companyFactsMissing"] = date.today().isoformat()
            row["readErrors"] = [x for x in (row.get("readErrors") or []) if "404" not in x] + [f"company facts: {str(e)[:60]}"]
            # The share count was read at this version all the same; the
            # marker, not the version, brings the facts back in six months.
            row["financialsReader"] = FINANCIALS_READER
            _stated_fallback(row)
        else:
            row.setdefault("readErrors", []).append(f"company facts: {str(e)[:60]}")
        return row
    row.pop("companyFactsMissing", None)
    # Every field the reader owns is replaced, a missing one included: an
    # EBITDA whose operating income and D&A were for different twelve months
    # is withdrawn, not left standing beside the corrected revenue.
    for k in FINANCIAL_FIELDS:
        row[k] = fin.get(k)
    row.pop("netDebtCheck", None)  # what an earlier reader said of its own debt
    row["formsUsed"] = fin.get("forms", [])
    # What is here now is this row's own reading, not another filing's, though
    # the two may agree: dedupe() would otherwise give an equal figure back.
    borrowed = {f: d for f, d in (row.get("filledFrom") or {}).items() if f != "formsUsed" and f not in FINANCIAL_FIELDS}
    row.pop("filledFrom", None)
    if borrowed:
        row["filledFrom"] = borrowed
    row["financialsReader"] = FINANCIALS_READER
    # The share count the transaction statement gives stands where the
    # company facts carry none, as on a first reading.
    _stated_fallback(row)
    return row


def reread_stale_financials(rows: dict[str, dict], ids: list[str], write, *, minutes: float = 30, cap: int | None = None) -> int:
    """The priced rows in `ids` read under an earlier financials reader, read again until the budget is spent, recent filings first (recent_first)."""
    budget = float(os.environ.get("PRECEDENTS_FINANCIALS_MINUTES", minutes)) * 60
    due = [i for i in ids if needs_financials_reread(rows[i])]
    if not due:
        return 0
    # Filings of the last RECENT_MONTHS first, then the rest (recent_first).
    # Within each, the rows that need a request (company facts, or a stated
    # share count read again from the documents) first, those with no revenue
    # or no EBITDA first among them; a row whose only change is the version is
    # stamped without one, and the file is written every ten requests, not
    # every ten rows.
    asks = lambda i: _facts_due(rows[i]) or _shares_due(rows[i])  # noqa: E731
    todo = recent_first(due, rows, key=lambda i: (not asks(i), rows[i].get("ltmRevenue") is not None and rows[i].get("ltmEbitda") is not None, rows[i].get("filed") or ""))
    n_ask = sum(1 for i in due if asks(i))
    print(f"{len(todo)} priced rows read under an earlier financials reader, {n_ask} needing a request (company facts, or a stated share count read again from the documents); reading them for up to {budget / 60:.0f} minutes", file=sys.stderr, flush=True)
    started, done, asked = time.time(), 0, 0
    for i in todo:
        if time.time() - started > budget:
            break
        ask = asks(i)
        reread_financials(rows[i], cap=cap)
        done += 1
        if ask:
            asked += 1
            if asked % 10 == 0:
                write(rows)
    print(f"{done} of {len(todo)} rows' financials read again, {asked} with a request", file=sys.stderr, flush=True)
    return done


# ── what was announced ───────────────────────────────────────────────────────


#: the most filings, documents a filing and characters a document read around one deal's day
_ANNOUNCED_FILINGS, _ANNOUNCED_DOCS, _ANNOUNCED_CHARS = 5, 4, 45_000


def announced_documents(cik: str, day: str, sub: dict | None = None) -> list[dict]:
    """The releases, decks and letters the target filed around the day of the deal: [{"u": url, "x": text}]."""
    sub = sub or submissions(str(cik).zfill(10))
    on = date.fromisoformat(day[:10])
    first, last = on + timedelta(announcement.DAYS[0]), on + timedelta(announcement.DAYS[1])
    pages = [sub["filings"]["recent"]]
    for f in sub["filings"].get("files") or []:
        # A company with a long record has its older filings on further pages.
        if f["filingTo"] >= first.isoformat() and f["filingFrom"] <= last.isoformat():
            pages.append(fetch_json(f"{SUBMISSIONS}/{f['name']}"))
    near = []
    for p in pages:
        for form, filed, acc in zip(p["form"], p["filingDate"], p["accessionNumber"]):
            if form in announcement.FORMS and first.isoformat() <= filed <= last.isoformat():
                near.append((filed, f"{ARCHIVES}/data/{int(cik)}/{acc.replace('-', '')}/{acc}-index.htm"))
    out: list[dict] = []
    for _, url in sorted(near)[:_ANNOUNCED_FILINGS]:
        took = 0
        for q in index_page(url):
            kind = q.get("type") or ""
            if not re.search(r"\.(?:htm|html|txt)$", q["url"]) or not (kind.startswith("EX-99") or kind in ("425", "DEFA14A", "6-K", "8-K")):
                continue
            out.append({"u": q["url"], "x": re.sub(r"\s+", " ", to_text(fetch(q["url"])))[:_ANNOUNCED_CHARS]})
            took += 1
            if took >= _ANNOUNCED_DOCS:
                break
        if len(out) >= 9:
            break
    return out


def name_at(sub: dict, day: str) -> str | None:
    """The company's name on a day, where EDGAR has since recorded another: DIRECTV's buyer renamed Time Warner "Warner Media, LLC"."""
    for f in sub.get("formerNames") or []:
        if (f.get("from") or "")[:10] <= day[:10] <= (f.get("to") or "")[:10]:
            return f.get("name")
    return None


def hold_if_it_moves(row: dict, before: dict) -> dict:
    """
    A reading made on a deal already published, set beside what it would change.

    A run reads announcements with nobody looking on, and some of what they
    say is another deal's or another measure's. Where the reading would move
    the value or the status of a deal on the site, it is kept on the row under
    announcement.held, with the figures before and after, and values nothing.
    scripts/precedent-verified.py --review lists what is held; an entry in
    data/precedent-verified.curated.json, with its passage, is how one is let
    through. A reading that changes nothing published stands as read.
    """
    from . import database

    was, now = (database.finalize(copy.deepcopy(r)) for r in (before, row))
    moved = {k: [was.get(k), now.get(k)] for k in ("status", "equityValue", "ev") if was.get(k) != now.get(k)}
    if moved:
        then = (row.get("target") or {}).get("nameThen")
        row["target"] = copy.deepcopy(before.get("target"))
        row["announcement"]["held"] = {**moved, **({"nameThen": then} if then and then != row["target"].get("nameThen") else {})}
    return row


def announcement_due(row: dict) -> bool:
    return row.get("status") == "ok" and bool(row.get("announced")) and bool((row.get("target") or {}).get("cik")) and ((row.get("announcement") or {}).get("reader") or 0) < announcement.ANNOUNCEMENT_READER


def read_announcement(row: dict) -> dict:
    """What the target's own releases said the deal was worth, and the name it went by. A figure read here is settled against the rest of the row (announcement.settle) before it values anything."""
    sub = submissions(str(row["target"]["cik"]).zfill(10))
    found = announcement.read(announced_documents(row["target"]["cik"], row["announced"], sub), row.get("offerPrice"))
    row["announcement"] = {**found, "reader": announcement.ANNOUNCEMENT_READER}
    then = name_at(sub, row["announced"])
    if then and then.lower() != (row["target"].get("name") or "").lower():
        row["target"]["nameThen"] = then
    return row


def reread_stale_announcements(rows: dict[str, dict], ids: list[str], write, *, minutes: float = 15) -> int:
    """The priced rows in `ids` whose announcement has not been read, read until the budget is spent: those with no equity value first, recent filings first within each. What would move a published value is held for a review (hold_if_it_moves)."""
    from . import database

    budget = float(os.environ.get("PRECEDENTS_ANNOUNCEMENT_MINUTES", minutes)) * 60
    todo = recent_first([i for i in ids if announcement_due(rows[i])], rows, key=lambda i: (rows[i].get("equityValue") is not None, rows[i].get("filed") or ""))
    if not todo:
        return 0
    print(f"{len(todo)} priced rows whose announcement is unread; reading them for up to {budget / 60:.0f} minutes", file=sys.stderr, flush=True)
    started, done = time.time(), 0
    published = set(database._baseline or {})
    for i in todo:
        if time.time() - started > budget:
            break
        before = copy.deepcopy(rows[i])
        try:
            read_announcement(rows[i])
            if i in published:
                hold_if_it_moves(rows[i], before)
        except Exception as e:  # noqa: BLE001
            # Left due: the next run asks again.
            rows[i].setdefault("readErrors", []).append(f"announcement: {str(e)[:90]}")
            continue
        done += 1
        if done % 25 == 0:
            write(rows)
    print(f"{done} of {len(todo)} announcements read", file=sys.stderr, flush=True)
    return done
