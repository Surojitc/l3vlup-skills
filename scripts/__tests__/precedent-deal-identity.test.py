#!/usr/bin/env python3
"""
Which deal a row is, and at what price: the review of 22 October 2026.

    python3 scripts/__tests__/precedent-deal-identity.test.py

WHY THIS EXISTS
---------------
A review of the precedent rows against their filings found prices, labels and
targets that the filings do not support, and a sweep of the 7 November file
found each of them to be a class, not a case:

  a placement      Satsuma Pharmaceuticals stood at $5.68, the price of its
                   own 2021 private placement, recited in the tender offer
                   that paid $0.91 and a CVR. The tender offer's words for its
                   price ("$0.91 per Share, net to the seller in cash") were
                   never read. Five more rows stood at a placement's or a
                   preferred offering's price (Adynxx's $5.00 among them).
  notes            The GEO Group stood at $1,043.45, a notes tender's payment
                   per $1,000 of principal, in the proxy for its REIT
                   reorganisation.
  a CVR after      Monogram had no price: the sentence paying its holders
                   "$4.04 per share ... plus (ii) one ... contingent value
                   right" was read as a CVR's sentence because the CVR follows
                   the price.
  a ratio count    Integer Holdings, paid $127.00 all in cash, stood as cash
                   and stock: its convertible notes' conversion rates ("11.4681
                   shares of ITGR common stock per $1,000") and an
                   institution's fractional holding ("1,821,161.01 shares")
                   were counted as an exchange ratio. 74 of the 177 rows called
                   cash and stock with no part read in stock were such misreads.
  another merger   Medley Management stood at Medley Capital's 0.8050 Sierra
                   shares, the other merger in their joint proxy; its own ratio
                   is 0.3836.
  a holding co.    Medtronic's proxy stood as a deal for Medtronic at Covidien's
                   $35.19, ARRIS's at Pace's cash, Endo's at Paladin's,
                   Charter's at Time Warner Cable's: the buyer's own holders
                   are exchanged into its successor ("New Medtronic") and the
                   target's are paid in that successor's shares.
  an acquirer      Farmer Bros. was its own acquirer, and RE/MAX's was Real's
                   holding company: the agreement sentence says which party is
                   acquired and which is another's subsidiary.
  one deal twice   Parker Drilling's reverse split at $30.00 was two deals: its
                   13E-3 and the final amendment, 191 days apart, neither
                   dating an agreement.

  a proposal     Exact Sciences stood at a proposal's 57%, its 51% over the
                   unaffected close read as a 52-week-high statement because
                   the clause calls that close the high too; PrivateBancorp at
                   CIBC's $47.00 proposal's 25.9%, Axalta at Party A's 15%:
                   a proposal's premium is the deal's only where it names the
                   agreed offer, is measured to the unaffected price, or names
                   the proposal only as the day its reference ends (Giant
                   Interactive's 31.6% to the 30 days before its going-private
                   proposal stands).

  no sale at all   Leafly, Parker Drilling and Powin were reverse-split
                   cash-outs: holders left with a fraction of a share are paid
                   for it and the company carries on (45 of the 324 rows a
                   symptom makes due in the combined run). Tropicana and HASCO
                   stood at a holder's example for 100 and 1,000 shares,
                   Evofem at Aditxt's price for Appili's shares, IsoPlexis at
                   its Series D preferred's purchase price, Alliqua at a
                   buyer's revised terms it then rescinded.

And two that were right already and only waited to be read: Pingtan Marine
(the China Equity Growth combination) and ZAIS Group's 2015 proxy (HF2
Financial's) are de-SPACs the evidence rule rejects once it reaches them, and
Acacia's $70.00 of 2019 is the original agreement its 2021 amended and
restated one replaced, the same deal under the revised-deal rule.

Every correction is general and every one is read again only where the stored
row shows its symptom (filings.offer_symptoms, filings.target_due), so a
version bump does not make every row due.

The fixtures are each row's documents cut to the passages the readers look at
(every offer pattern, ratio, stated value and premium passage, the cover, the
definitions and every payment sentence in the front of a proxy), at their own
offsets; each reads as its whole document did, checked when the fixture was
cut and recorded as `reading`. The de-SPAC rows carry the evidence counted on
the whole document. Stored rows are as the 7 November file holds them.
"""

from __future__ import annotations

import copy
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

from precedent_transactions import database, filings, formindex, guard, parse  # noqa: E402

_FIX = json.loads((ROOT / "scripts" / "__tests__" / "fixtures" / "precedent-deal-identity.json").read_text())
FIX = {d["key"]: d for d in _FIX["documents"]}
ROWS = _FIX["rows"]
passed = failed = 0


def eq(name, got, want):
    global passed, failed
    ok = got == want
    print(f"{'PASS' if ok else 'FAIL'}  {name}" + ("" if ok else f" — got {got!r}, want {want!r}"))
    if ok:
        passed += 1
    else:
        failed += 1


def placed(pieces) -> str:
    """The excerpt as the reader sees it: each passage at its own offset, the gaps blank and closed with ';'."""
    out, at = [], 0
    for off, t in pieces:
        gap = off - at
        if gap > 0:
            out.append(";" + "\n" * (gap - 2) + ";" if gap >= 2 else "\n" * gap)
        out.append(t)
        at = off + len(t)
    return "".join(out)


def texts(key: str) -> list[str]:
    return [placed(d["pieces"]) for d in FIX[key]["documents"]]


def stored(key: str, **extra) -> dict:
    return {**copy.deepcopy(FIX[key]["stored"] if key in FIX else ROWS[key]), **extra}


def reread(key: str, **extra) -> dict:
    """The offer and premiums read again as reread_premiums reads them, on the excerpt."""
    r = stored(key, **extra)
    t = texts(key)
    filings.resolve_announcement(r, t)
    if filings.offer_due(r):
        filings.resolve_offer(r, r["documentsRead"], t, reread=True)
    s, aside = filings.tied_statements(r, r["documentsRead"], t)
    return filings.apply_premiums(r, s, aside, t)


def revisions(before: dict, after: dict) -> dict:
    rows = {before["id"]: after}
    guard.protect({before["id"]: before}, rows)
    return {v["field"]: (v["from"], v["to"], v["cause"]) for v in rows[before["id"]].get("revisions") or [] if v["run"] == guard.RUN_AT}


# ── 0. the excerpts read as their documents did ───────────────────────────────

for key, d in FIX.items():
    r, t = d["stored"], texts(key)
    sig = {"offers": [list(parse.parse_offer(x, r["target"]["name"])) for x in t], "mixed": [parse.mixed_consideration(x) for x in t]}
    ref = parse.refused_offer(t, r.get("offerPrice"), r["target"]["name"])
    sig["refused"] = ref and ref["reason"]
    st = parse.stock_terms(t, r.get("offerPrice"), r["target"]["name"])
    sig["ratio"] = st["ratio"] and st["ratio"][0]
    if r.get("source") in ("DEFM14A", "DEFM14C"):
        pe = parse.paid_elsewhere(t[0], r["target"]["name"])
        sig["paidElsewhere"] = pe and pe["paid"]
        sig["filerIsBuyer"] = bool(parse.filer_is_buyer(t[0], r["target"]["name"]))
    sig["cashout"] = bool(parse.reverse_split_cashout(t, r.get("offerPrice")))
    x = copy.deepcopy(r)
    filings.resolve_announcement(x, t)
    sig["announced"] = [x.get("announced"), x.get("announcedBasis"), x.get("announcedOriginal")]
    x = filings.resolve_offer(x, x["documentsRead"], t, reread=True)
    s, aside = filings.tied_statements(x, x["documentsRead"], t)
    filings.apply_premiums(x, s, aside, t)
    sig["resolved"] = {k: x.get(k) for k in ("offerPrice", "consideration", "offerImplied", "status", "premium1Day", "premium30DayVwap", "premium52WeekHigh", "unaffectedDate", "premiumTie", "offerUnresolved", "offerWithdrawn")}
    eq(f"{key}: the excerpt reads as the whole filing did", json.loads(json.dumps(sig, default=str)), d["reading"])

# ── 1. a tender offer's price, and a placement's ─────────────────────────────

c = [c for t in texts("SATSUMA") for c in parse.offer_candidates(t)]
five = [x for x in c if x["value"] == 5.68]
eq("Satsuma: $5.68 is stated once, as its 2021 private placement's price", (len(five), "unregistered offering" in five[0]["excerpt"], "gross proceeds" in five[0]["excerpt"]), (1, True, True))
eq("and it is refused as the company's own sale of shares", five[0]["refused"], "the company's own sale of shares (a placement or an offering), not a buyer's price for them")
eq("the offer's own words are read: '$0.91 per Share, net to the seller in cash'", sorted({x["phrase"] for x in c if x["value"] == 0.91 and "net" in x["phrase"]}), ["$0.91 per Share (the “Cash Consideration”), net to the seller in cash", "$0.91 per Share, net in cash", "$0.91 per Share, net to the seller in cash"])
r = reread("SATSUMA")
eq("Satsuma: the price is $0.91, the cash its holders are paid beside one CVR", (r["offerPrice"], r["offerImplied"], r["consideration"], r["offerReader"]), (0.91, 0.91, "cash", filings.OFFER_READER))
eq("and its 37.9% premium ties to it: $0.91 over the $0.66 close of 14 April 2023", (r["premium1Day"], r["premiumTie"], round(0.91 / 1.379, 2)), (0.379, "tied to the whole offer", 0.66))
eq("the guard records $5.68 to $0.91 under the offer reader", revisions(stored("SATSUMA"), r).get("offerPrice"), (5.68, 0.91, f"offerReader 6 to {filings.OFFER_READER}"))
eq("the stored row shows why it is read again: its two same-day readings disagree", filings.offer_symptoms(stored("SATSUMA")), ["readings filed the same day state different prices"])
eq("a lower-case recital is not counted twice: 'per share, net to the seller in cash' is the first pattern's alone",
   [x["value"] for x in parse.offer_candidates("Parent commenced a tender offer at a purchase price of $21.00 per share, net to the seller in cash.")], [21.0, 21.0])
eq("a buyer's tender is still a price: '$21.00 per Share, net to the seller in cash'", parse.parse_offer("Purchaser is offering to purchase all outstanding Shares at $21.00 per Share, net to the seller in cash, without interest.")[0], 21.0)
for s in ("In March 2021 we sold 5,000,000 shares in an underwritten public offering at a price of $12.50 per share in cash.",
          "The Company completed a registered direct offering of 2,000,000 shares at a purchase price of $3.10 per share, for gross proceeds of $6.2 million."):
    eq(f"an offering of the company's own shares is not the price: {s[:55]}...", parse.parse_offer(s), (None, None))
eq("a sentence paying the holders stands though it names an offering: 'you will receive $9.00 in cash, the price of the IPO'",
   parse.parse_offer("If the merger is completed, you will receive $9.00 in cash for each share, the same price as in our initial public offering."), (9.0, "$9.00 in cash"))
r = reread("ADYNXX")
eq("Adynxx: its $5.00 was a 2017 private placement's; withdrawn, with the reason", (r["offerPrice"], r["status"], r["offerWithdrawn"].startswith("no per-share price is stated where the holders are paid; the $5 read before is the company's own sale of shares")), (None, "no-offer", True))

# ── 2. a debt security's payment per $1,000 ──────────────────────────────────

g = [c for t in texts("GEO") for c in parse.offer_candidates(t)]
eq("GEO: the only figure is a notes tender's $1,043.45 'for each $1,000 principal amount', refused", [(x["value"], x["refused"]) for x in g], [(1043.45, "a payment per $1,000 of a debt security's principal, not a price per share")])
r = reread("GEO")
eq("GEO's REIT reorganisation has no price: withdrawn, the row no deal", (r["offerPrice"], r["status"]), (None, "no-offer"))
eq("the stored row shows why it is read again: a price above $1,000 a share", filings.offer_symptoms(stored("GEO")), ["a price above $1,000 a share"])
eq("a price stated per share and not per principal stands", parse.offer_refusal("will receive $1,043.45 in cash per share of Class A stock", 14, 22), None)

# ── 3. the payee is named before the figure ──────────────────────────────────

m = [c for t in texts("MONOGRAM") for c in parse.offer_candidates(t)]
eq("Monogram: $4.00, the counterproposal, and $4.04, the agreed cash, are each stated eight times", (sum(1 for x in m if x["value"] == 4.0), sum(1 for x in m if x["value"] == 4.04)), (8, 8))
eq("every $4.00 is refused as a proposal", {x["refused"] for x in m if x["value"] == 4.0}, {"a proposal, framework or bid before the one agreed, not the deal's terms"})
eq("four sentences pay the holders $4.04, a CVR following it", sum(1 for x in m if x["value"] == 4.04 and x["pays"]), 4)
eq("a CVR's own payment is never the price: '$1.04 per CVR for the First Milestone'", {x["refused"] for x in m if x["value"] == 1.04}, {"a contingent payment (a CVR or milestone), not the price"})
was = stored("MONOGRAM")
eq("the stored row shows why it is read again: no price where the holders are paid", filings.offer_symptoms(was), ["no price where the holders are paid"])
r = reread("MONOGRAM", financialsReader=5)
eq("Monogram: $4.04, a deal again, its financials to be read at the announcement", (r["offerPrice"], r["status"], r["consideration"], "financialsReader" in r), (4.04, "ok", "cash", False))
eq("and its premium ties to $4.04", (r["premium1Day"], r["premiumTie"]), (0.23, "tied to the whole offer"))
eq("the guard records the price gained under the offer reader", revisions(was, r).get("offerPrice"), (None, 4.04, f"offerReader 6 to {filings.OFFER_READER}"))
eq("an option's payout is still not the holders': 'each option ... the excess of $4.04 over its exercise price'",
   [x["pays"] for x in parse.offer_candidates("Each vested option will be converted into the right to receive cash equal to $4.04 in cash less its exercise price.")], [False, False, False])

# ── 4. cash and stock only where stock is paid ───────────────────────────────

t = texts("INTEGER")[0]
eq("Integer Holdings: the ratio the old count took is its convertible notes' conversion rate", "conversion rate of 11.4681 shares of ITGR common stock per $1,000 in principal amount" in t, True)
eq("a fraction of a share inside a larger number is not a ratio: '1,821,161.01 shares of ITGR'", parse._MIXED.search("over 1,821,161.01 shares of ITGR common stock"), None)
eq("so the consideration is cash", parse.mixed_consideration(t), False)
r = reread("INTEGER")
eq("Integer: $127.00 in cash, the whole offer, and its 51.8% premium tied to it", (r["consideration"], r["offerImplied"], r["premium1Day"], r["premiumTie"]), ("cash", 127.0, 0.518, "tied to the whole offer"))
eq("the stored row shows why it is read again", filings.offer_symptoms(stored("INTEGER")), ["cash and stock with no part of the offer read in stock"])
eq("the guard records cash and stock to cash under the offer reader", revisions(stored("INTEGER"), r).get("consideration"), ("cash and stock", "cash", f"offerReader 6 to {filings.OFFER_READER}"))
for s in ("The Series A Preferred Stock is convertible into 2.2955 shares of Common Stock.",
          "Each warrant entitles the holder to purchase 0.2857 shares of common stock at $40.25.",
          "Section 3.05 Shares of Dissenting Holders. Section 3.06 Shares of Dissenting Holders."):
    eq(f"not the holders' consideration: {s[:50]}...", parse.mixed_consideration(s + " " + s), False)
eq("a ratio the holders receive still counts: 'converted into the right to receive (x) 0.8660 shares of AbbVie'", parse.mixed_consideration(texts("ALLERGAN")[0]), True)

# ── 5. another merger's ratio in a joint proxy ───────────────────────────────

t = texts("MEDLEY")
d = parse.defined_names(t[0])
eq("Medley's proxy defines MCC and MDLY for two companies", (d["mcc"], d["mdly"]), ("Medley Capital Corporation", "Medley Management Inc."))
eq("Medley Management's ratio is its own 0.3836 Sierra shares, not Medley Capital's 0.8050", parse.stock_terms(t, 3.44, "MEDLEY MANAGEMENT INC.")["ratio"][0], 0.3836)
eq("the stored row's 0.8050 passage names MCC's shares: a reason to read it again", parse.names_another_party(next(c["excerpt"] for c in stored("MEDLEY")["offerComponents"] if c.get("part") == "stock"), "MEDLEY MANAGEMENT INC."), "MCC")
eq("a ticker the document never defines is not judged", parse.ratio_for_another("each share of ITGR common stock will be converted into the right to receive", "Integer Holdings Corp", {}), None)

# ── 6. a buyer exchanging its own holders into its successor ─────────────────

for key, paid in (("ARRIS", ["Pace", "Pace Scheme"]), ("MEDTRONIC", ["Covidien"]), ("ENDO", ["Paladin"]), ("CHARTER", ["TWC"]), ("ATLANTIC", ["Cpilp"])):
    was = stored(key)
    eq(f"{was['target']['name']}: the proxy pays {paid[0]}'s holders, in its own successor's shares", parse.paid_elsewhere(texts(key)[0], was["target"]["name"])["paid"], paid)
    eq(f"{was['target']['name']}: judged again, for its reading has stock in it", filings.needs_target_reread(was), True)
    r = filings.judge_target(copy.deepcopy(was), texts(key)[0])
    eq(f"{was['target']['name']}: set aside as the buyer, its ${was['offerPrice']} withdrawn", (r["status"], r["offerPrice"]), ("no-consideration", None))
    rev = revisions(was, r)
    eq(f"{was['target']['name']}: the guard records it under the target rule", (rev["status"][2], rev["offerPrice"][2]), (f"targetReader {was.get('targetReader') or 1} to {filings.TARGET_READER}", f"reclassified ok/public merger to no-consideration/public merger under targetReader {was.get('targetReader') or 1} to {filings.TARGET_READER}"))
eq("Medtronic's own holders get one share of New Medtronic, which pays nobody", parse._into_successor({"medtronic"}, "", "Medtronic shareholders will receive one New Medtronic ordinary share for each Medtronic share"), True)
eq("but cash beside the successor's shares is a payment", parse._into_successor({"medtronic"}, "", "Medtronic shareholders will receive $10.00 in cash and one ordinary share of New Medtronic"), False)
eq("and cash for a fraction of a share is not", parse._into_successor({"charter"}, "", "Charter stockholders will receive cash in lieu of any fractional shares of New Charter Class A common stock"), True)
eq("another company's 'New' name is not the registrant's successor", parse._into_successor({"covidien"}, "", "Covidien shareholders will receive 0.956 of a New Medtronic ordinary share"), False)
eq("Allergan, paid cash and AbbVie shares, is still the target", parse.paid_elsewhere(texts("ALLERGAN")[0], "Allergan plc"), None)
cash_row = {"targetReader": 2, "consideration": "cash", "source": "DEFM14A", "status": "ok", "documentsRead": ["x"]}
eq("an all-cash proxy judged under rule 2 is not judged again: no buyer pays in its successor's shares with cash alone", filings.needs_target_reread(cash_row), False)
eq("one judged before rule 2 is", filings.needs_target_reread({**cash_row, "targetReader": None}), True)
eq("and one judged now is not", filings.needs_target_reread({**cash_row, "consideration": "stock", "targetReader": filings.TARGET_READER}), False)

# ── 7. de-SPACs: right already, waiting to be reached ────────────────────────

for key in ("PINGTAN", "ZAIS15"):
    was = stored(key)
    ev = was["spacEvidenceWhole"]
    eq(f"{was['target']['name']} ({was['filed'][:4]}): the shell's own proxy, {ev['trustAccount']} trust-account mentions", (parse.is_despac(ev), ev["trustAccount"] >= parse.SPAC_TRUST_MIN), (True, True))
    eq(f"{was['target']['name']} ({was['filed'][:4]}): never judged by the evidence rule, so due", formindex.needs_spac_check(was), True)
    r = formindex.judge_spac(copy.deepcopy(was), ev)
    eq(f"{was['target']['name']} ({was['filed'][:4]}): rejected once reached", (r["status"], r["error"].startswith("de-SPAC")), ("rejected", True))
ev = stored("ZAIS18")["spacEvidenceWhole"]
eq("ZAIS Group's 2018 take-private at $4.10 recites its SPAC past three times, and is no de-SPAC", (ev["trustAccount"], parse.is_despac(ev), formindex.judge_spac(stored("ZAIS18"), ev)["status"]), (3, False, "ok"))
eq("Pingtan's proxy also pays CDGC's and Merchant Supreme's holders in the shell's shares: the shell is the buyer", parse.paid_elsewhere(texts("PINGTAN")[0], stored("PINGTAN")["target"]["name"])["paid"], ["CDGC", "CDGC and Merchant Supreme"])

# ── 8. a revised deal, and a statement and its amendment ─────────────────────

r = reread("ACACIA21")
eq("Acacia: the 2021 proxy is dated by the amended and restated agreement, the 2019 one kept as the original", (r["announced"], r["announcedBasis"], r["announcedOriginal"]), ("2021-01-14", "amended merger agreement", "2019-07-08"))
eq("so the $70.00 reading of 2019 is the same deal, revised to $115.00", database.same_deal(database.finalize(copy.deepcopy(r)), database.finalize(stored("ACACIA19"))), True)
rows = {x["id"]: database.finalize(x) for x in (copy.deepcopy(r), stored("ACACIA19"))}
out = database.dedupe(rows)
eq("one deal at $115.00, the $70.00 in its offer history", (out[r["id"]]["status"], out[stored("ACACIA19")["id"]]["status"], [o["offerPrice"] for o in out[r["id"]]["offerHistory"]]), ("ok", "duplicate", [70.0, 115.0]))
a, b = stored("PARKER19"), stored("PARKER20")
eq("Parker Drilling: the 13E-3 and its final amendment, 191 days apart, both at $30.00 and neither dating an agreement", ((database._day(b) - database._day(a)).days, a["offerPrice"], b["offerPrice"], a["announcedBasis"], b["announcedBasis"]), (191, 30.0, 30.0, "filing date", "filing date"))
eq("are one deal", database.same_deal(a, b), True)
out = database.dedupe({a["id"]: copy.deepcopy(a), b["id"]: copy.deepcopy(b)})
eq("the later filing carries it, the earlier a duplicate of it", (out[b["id"]]["status"], out[a["id"]]["status"], out[a["id"]]["duplicateOf"]), ("ok", "duplicate", b["id"]))
eq("at another price they are two", database.same_deal(a, {**b, "offerPrice": 31.0}), False)
eq("and two agreements a year apart at one price are two", database.same_deal({**a, "announcedBasis": "merger agreement"}, {**b, "announcedBasis": "merger agreement"}), False)
eq("nor does the rule reach past a year", database.same_deal(a, {**b, "announced": "2020-09-30", "filed": "2020-09-30"}), False)

# ── 9. the acquirer the agreement sentence names ─────────────────────────────

for key, buyer in (("FARMER", "Royal Cup, Inc."), ("ARDEA", "AstraZeneca PLC")):
    was = stored(key)
    r = database.finalize(copy.deepcopy(was))
    eq(f"{was['target']['name']}: '{was['acquirer']}' gives way to {buyer!r}", r["acquirer"], buyer)
    eq(f"{was['target']['name']}: and the guard records it under the acquirer reader", revisions(was, r).get("acquirer"), (was["acquirer"], buyer, f"acquirerReader {was.get('acquirerReader') or 1} to {database.ACQUIRER_READER}"))
    eq(f"{was['target']['name']}: a second write changes nothing", database.finalize(copy.deepcopy(r))["acquirer"], buyer)
eq("a buyer the sentence names as a party stands", database.finalize(stored("ACACIA21"))["acquirer"], "Cisco Systems, Inc.")
eq("RE/MAX: 'Rome Wildlife, Inc.', the holding company Real forms to own the combined group, is a company and not a merger vehicle, and stays (Real is only a defined term in the sentence)", database.finalize(stored("REMAX"))["acquirer"], "Rome Wildlife, Inc.")

# ── 10. a proposal's premium is not the deal's ───────────────────────────────

r = reread("EXACT")
eq("Exact Sciences: 51% over the unaffected close of 18 November 2025, a close the clause also calls the 52-week high", (r["premium1Day"], r["unaffectedDate"], r["premiumTie"]), (0.51, "2025-11-18", "tied to the whole offer"))
eq("not the 57% to 13 October, nor the October 29 Proposal's 66%", stored("EXACT")["premium1Day"], 0.57)
eq("the stored row shows why it is read again", filings.premium_symptoms(stored("EXACT")), ["an unaffected close read as the 52-week high"])
eq("the guard records 57% to 51% under the premium reader", revisions(stored("EXACT"), r).get("premium1Day"), (0.57, 0.51, f"premiumReader 6 to {filings.PREMIUM_READER}"))
r = reread("AXALTA")
eq("Axalta: the 15% is Party A's May 2025 proposal (its own defined term), and no premium of the deal", (stored("AXALTA")["premium1Day"], r["premium1Day"]), (0.15, None))
eq("the stored row shows why", filings.premium_symptoms(stored("AXALTA")), ["a premium chosen from a statement naming a proposal"])
r = reread("PVTB")
eq("PrivateBancorp: 25.9% was CIBC's $47.00 proposal; no premium of the deal is stated", (stored("PVTB")["premium1Day"], r["premium1Day"]), (0.259, None))
eq("the statement stays on the row as read, a proposal's", any(x["premium"] == 0.259 and x["proposal"] for x in r["premiumStatements"]), True)
r = reread("GIANT")
eq("Giant Interactive: a premium measured to the day before a going-private proposal is the deal's own, and stands", (r["premium1Day"], r["premium30DayVwap"]), (stored("GIANT")["premium1Day"], stored("GIANT")["premium30DayVwap"]))
r = reread("TREAN")
eq("Trean: the October Altaris Proposal's 80.1% over the $3.42 30-day VWAP is $6.15, the price agreed, and stands", (r["premium30DayVwap"], round(3.42 * 1.801, 2)), (0.801, 6.16))
eq("and its premium to the close is the one read before", r["premium1Day"], stored("TREAN")["premium1Day"])
r = reread("LEAFLY")
eq("Leafly: 'the date prior to the filing of the preliminary proxy statement' is no proposal: the cash-out price's 22% over the 30-day VWAP stands", r["premium30DayVwap"], 0.22)
eq("a preliminary proxy is not a bid", parse.premium_eligible({"proposal": True, "proposalDocument": True}), True)
eq("a stated reference price that makes the agreed offer is the deal's", parse.premium_eligible({"proposal": True, "fitsOffer": True}), True)
eq("a premium the agreed offer names stands though the sentence calls it a proposal ('best and final')", parse.premium_eligible({"proposal": True, "namesOffer": True}), True)
eq("one measured to the unaffected price stands", parse.premium_eligible({"proposal": True, "unaffected": True}), True)
eq("another bid's does not", parse.premium_eligible({"proposal": True, "excerpt": "Party B's proposal represented a 38% premium over the closing price on that date"}), False)
eq("a premium to the 52-week high stays one", parse._basis("over the 52-week high closing price of $40.10"), ("high", None))
plain6 = {"premiumReader": 6, "announcedReader": filings.ANNOUNCED_READER, "offerReader": filings.OFFER_READER, "documentsRead": ["x"], "status": "ok", "premium1Day": 0.3, "unaffectedDate": "2020-01-02",
          "premiumStatements": [{"basis": "close", "premium": 0.3, "date": "2020-01-02", "proposal": False, "unaffected": True, "excerpt": "a premium of 30% to the unaffected closing price on January 2, 2020"}]}
eq("a row whose premiums 6 chose from the deal's own statement is not read again", filings.needs_premium_reread(plain6), False)
eq("one whose premium was another bid's is", filings.needs_premium_reread({**plain6, "premiumStatements": [{**plain6["premiumStatements"][0], "proposal": True, "unaffected": False, "excerpt": "Party B's proposal represented a 30% premium"}]}), True)

# ── 11. a price that is no sale of the company ───────────────────────────────

for key, why in (("LEAFLY", "1 for 200 to 1 for 500"), ("PARKER", "reverse/forward stock split"), ("POWIN", "fraction of a share")):
    was = stored(key)
    t = texts(key)
    eq(f"{was['target']['name']}: ${was['offerPrice']:,.2f} is a reverse split's cash-out of fractional holdings", bool(parse.reverse_split_cashout(t, was["offerPrice"])), True)
    eq(f"{was['target']['name']}: the stored row is due again, naming no buyer", "a going-private statement naming no buyer" in filings.offer_symptoms(was), True)
    r = filings.resolve_offer(copy.deepcopy(was), was["documentsRead"], t, reread=True)
    eq(f"{was['target']['name']}: rejected, with the cash-out sentence kept", (filings.set_aside_cashout(r, t), r["status"], r["error"].startswith("a reverse-split cash-out"), bool(r["cashoutBasis"])), (True, "rejected", True, True))
    eq(f"{was['target']['name']}: set aside, it leaves the guard's count of rows carrying a price", (r["status"] in guard.SET_ASIDE, r["offerPrice"]), (True, was["offerPrice"]))
eq("a merger paying cash for fractions of the buyer's shares is no cash-out: its price is stated elsewhere too", parse.reverse_split_cashout(texts("MEDTRONIC"), stored("MEDTRONIC")["offerPrice"]), None)
eq("Parker Drilling's statement: 'for $30.00 per share in cash in lieu of issuing fractional shares to holders of less than 100 shares ... after the proposed reverse/forward stock split'", "in lieu of issuing fractional shares" in parse.reverse_split_cashout(texts("PARKER"), 30.0)["excerpt"], True)
for key, block, each in (("TROPICANA", 100, 74.18), ("HASCO", 1000, 0.02333)):
    r = reread(key)
    eq(f"{stored(key)['target']['name']}: 'if you own {block:,} shares ... you will receive' is priced per share: ${stored(key)['offerPrice']:,.2f} / {block:,}", (r["offerPrice"], r["offerBasis"].endswith(f"(for {block:,} shares)")), (each, True))
eq("Tropicana's equity value is then the $1.77bn the information statement estimates", round(74.18 * stored("TROPICANA")["sharesOut"]), 1768)
r = reread("EVOFEM")
eq("Evofem: $116.75 is Aditxt's price for each Appili Share, another company's; withdrawn", (r["offerPrice"], "Appili" in r["offerWithdrawn"]), (None, True))
r = reread("ISOPLEXIS")
eq("IsoPlexis: $76.92 is its Series D preferred's purchase price; withdrawn, the Berkeley Lights deal being all stock", (r["offerPrice"], r["consideration"]), (None, "stock"))
eq("and the deal stands on what its proxy values those shares at: 0.612 x $2.39 = $1.46", (r["status"], r["offerImplied"]), ("ok", round(0.612 * 2.39, 2)))
r = filings.resolve_offer(stored("ALLIQUA"), stored("ALLIQUA")["documentsRead"], texts("ALLIQUA"), reread=True)
eq("Alliqua (Adynxx) 2018: $3.60 was a buyer's revised terms, then rescinded; read again, the asset sale has no price a share", (r["offerPrice"], r["status"]), (None, "no-offer"))
eq("but the stored row shows no symptom, so it is not read again: a limitation", filings.offer_symptoms(stored("ALLIQUA")), [])
eq("a price the holders are paid stands though the sentence recites the company's IPO", parse.parse_offer("Each share will be converted into the right to receive $9.00 in cash, the price of our initial public offering.")[0], 9.0)

# ── 12. a cash-out's other readings, and a second attempt ────────────────────

t19 = texts("PARKER19DOC")
eq("Parker Drilling's 2019 statement and proxy are the same $30.00 cash-out, read on their own", bool(parse.reverse_split_cashout(t19, 30.0)), True)
eq("but a duplicate is never read again, so only the 2020 reading was rejected: the 2019 one must go with it", (a19 := stored("PARKER19"))["status"] in ("ok", "duplicate") and not filings.needs_premium_reread({**a19, "status": "duplicate"}), True)
a19, a20 = stored("PARKER19"), stored("PARKER20")
r20 = filings.resolve_offer(copy.deepcopy(a20), a20["documentsRead"], texts("PARKER"), reread=True)
filings.set_aside_cashout(r20, texts("PARKER"))
rows = {a19["id"]: copy.deepcopy(a19), r20["id"]: r20}
database.dedupe(rows)
eq("the 2020 amendment rejected, the 2019 statement of the same transaction is rejected with it, never promoted to the deal", (rows[a20["id"]]["status"], rows[a19["id"]]["status"], rows[a19["id"]]["cashoutOf"]), ("rejected", "rejected", a20["id"]))
eq("its own reading kept beneath the marking", rows[a19["id"]]["statusBeforeCashout"], "ok")
rep_rows = {k: database.finalize(v) for k, v in rows.items()}
guard.protect({a19["id"]: a19}, rep_rows)
rev = [v for v in rep_rows[a19["id"]].get("revisions") or [] if v["field"] == "status" and v["run"] == guard.RUN_AT]
eq("the guard records it, with the reading that showed it", (rev[0]["from"], rev[0]["to"], rev[0]["cause"].startswith(f"reverse-split cash-out, the same transaction as {a20['id']}")), ("ok", "rejected", True))
database.dedupe(rows)
eq("dedupe takes the marking off and puts it back: a second write changes nothing", (rows[a19["id"]]["status"], rows[a19["id"]]["cashoutOf"]), ("rejected", a20["id"]))
rows[a20["id"]]["status"] = "ok"
rows[a20["id"]].pop("cashoutBasis")
database.dedupe(rows)
eq("and if the reading that showed it stands again, so does its sibling", (rows[a19["id"]]["status"] in ("ok", "duplicate"), "cashoutOf" in rows[a19["id"]]), (True, False))
for key, price in (("CHINA14", 1.75), ("CHINA15", 3.0)):
    eq(f"China Housing {stored(key)['filed'][:4]}: ${price:.2f} for the fractions of a reverse split (the 2015 one 1-for-50,000), a second attempt and no sale", bool(parse.reverse_split_cashout(texts(key), price)), True)
eq("China Housing 2015: two of its six passages are a fairness opinion's, and it is caught for the four that are the cash-out's", (lambda c: (len(c), sum(1 for x in c if parse._CASHOUT.search(x["excerpt"]))))([c for x in texts("CHINA15") for c in parse.offer_candidates(x) if c["value"] == 3.0]), (6, 4))
eq("the 2015 proxy names no merger, arrangement or tender", any(parse._NOT_SPLIT_ONLY.search(x) for x in texts("CHINA15")), False)
eq("a merger proxy is held to every passage: half is not enough where a merger is named", parse.reverse_split_cashout(["Agreement and Plan of Merger. In lieu of issuing fractional shares after the Reverse Stock Split, holders will receive $5.00 in cash. The board considered the $5.00 in cash fair."], 5.0), None)

# ── 13. one write and the next decide the same deal ──────────────────────────


def writes(keys, n=3):
    """The readings through dedupe and finalize, as each write does, n times: the statuses after each."""
    rows = {ROWS[k]["id"]: copy.deepcopy(ROWS[k]) for k in keys}
    seen = []
    for _ in range(n):
        database.dedupe(rows)
        for r in rows.values():
            database.finalize(r)
        seen.append({k: rows[ROWS[k]["id"]]["status"] for k in keys})
    return seen, rows


seen, rows = writes(["ALERIS_A", "ALERIS_B"])
eq("AlerisLife's two statements filed the same day: the deal stays where it was, write after write", seen, [{"ALERIS_A": "ok", "ALERIS_B": "duplicate"}] * 3)
eq("and it is the $1.31 the holders were paid", rows[ROWS["ALERIS_A"]["id"]]["offerPrice"], 1.31)
eq("a duplicate's own flags are counted as if it stood as the deal, never as the empty list finalize leaves it", database._own_flags({**ROWS["ALERIS_B"], "status": "duplicate", "flags": []}) == database._own_flags({**ROWS["ALERIS_B"], "status": "ok"}), True)
seen, rows = writes(["BATTALION_A", "BATTALION_B"])
eq("Battalion Oil: the December 2023 agreement at $9.80 is the amended $7.00 deal's original, settled after one write", seen[1:], [{"BATTALION_A": "ok", "BATTALION_B": "duplicate"}] * 2)
eq("a clause read as a buyer is cleared whatever the row's status, so a duplicate names no buyer its deal does not", database.finalize({**copy.deepcopy(ROWS["BATTALION_B"]), "status": "duplicate", "acquirerBasis": None, "acquirer": "Luminus Energy Partners Master Fund, LTD."})["acquirer"], None)

# ── 14. what the review of 5 December found ──────────────────────────────────

# A real company behind the agreement sentence's words stays the buyer; only a
# merger vehicle gives way to nobody (the sentences as the published file
# stores them).
cases = (
    ("Agreement and Plan of Merger, dated as of August 25, 2015, is by and among Schlumberger Holdings Corporation, a Delaware corporation and an indirect wholly owned subsidiary of Schlumberger (“ Schlumberger US ”), Rain Merger Sub LLC, a Delaware limited liability company and a direct wholly owned subsidiary of Schlumberger US (“ Merger Sub ”), Schlumberger N.V., a Curaçao corpora",
     "Schlumberger Holdings Corporation", "CAMERON INTERNATIONAL CORP", "Schlumberger Holdings Corporation"),
    ("Agreement and Plan of Merger, dated as of January 16, 2017 (the “Agreement”), by and among BAT, BATUS Holdings, Inc., an indirect wholly owned subsidiary of BAT, Flight Acquisition Corporation, an indirect wholly owned subsidiary of BAT (“Acquisition Sub”), and the Company.",
     "BATUS Holdings, Inc.", "REYNOLDS AMERICAN INC", "BATUS Holdings, Inc."),
    ("Agreement and Plan of Merger, referred to (as it may be amended from time to time) as the “merger agreement”, dated as of January 2, 2017, by and among Delek, Alon USA Energy, Inc. (“Alon”), Delek Holdco, Inc., a wholly owned subsidiary of Delek (“HoldCo”), Dione Mergeco, Inc., a wholly owned subsidiary of HoldCo",
     "Delek Holdco, Inc.", "Alon USA Energy, Inc.", "Delek Holdco, Inc."),
    ("Agreement and Plan of Merger, dated as of March 1, 2016, by and among Skyworks, Comet Acquisition Corp., a Delaware corporation and a wholly owned subsidiary of Skyworks, and the Company.",
     "Comet Acquisition Corp.", "Qorvo, Inc.", None),
)
for sentence, stored_buyer, target, want in cases:
    eq(f"{target}: '{stored_buyer}' {'stays the buyer' if want else 'is a merger vehicle and gives way to nobody'}", parse.acquirer_in_sentence(sentence, stored_buyer, target)[1], want)
eq("a parent the sentence names as a company replaces its subsidiary (Ardea: Zeneca Inc. to AstraZeneca PLC)", database.finalize(stored("ARDEA"))["acquirer"], "AstraZeneca PLC")
eq("a parent is never taken for a target that only shares its first word: Hilltop Holdings Inc. is not Hilltop Securities Holdings LLC",
   parse.acquirer_in_sentence("Agreement and Plan of Merger, dated as of March 31, 2014, by and among Hilltop Holdings Inc., Peruna LLC, a Delaware limited liability company and a wholly owned subsidiary of Hilltop Holdings Inc., and SWS Group, Inc.", "Peruna LLC", "Hilltop Securities Holdings LLC")[1], "Hilltop Holdings Inc.")

# A merger agreed weeks after a cash-out, at another price, is a deal of its own.
cash_out = {**copy.deepcopy(ROWS["PARKER20"]), "id": "cashout", "status": "rejected", "filed": "2019-09-01", "announced": "2019-09-01", "announcedBasis": "filing date", "offerPrice": 30.0,
            "cashoutBasis": "for $30.00 per share in cash in lieu of issuing fractional shares after the reverse stock split", "error": "a reverse-split cash-out", "readStatus": None, "duplicateOf": None}
merger = {**copy.deepcopy(ROWS["PARKER20"]), "id": "merger", "status": "ok", "filed": "2019-12-20", "announced": "2019-11-30", "announcedBasis": "merger agreement", "offerPrice": 45.0, "acquirer": "Buyer Holdings, Inc.", "readStatus": None, "duplicateOf": None}
rows = {"cashout": cash_out, "merger": merger}
database.dedupe(rows)
eq("a real merger agreed after a cash-out, at $45.00 with a named buyer, is not rejected with it", rows["merger"]["status"], "ok")
rows = {"cashout": copy.deepcopy(cash_out), "merger": {**copy.deepcopy(merger), "offerPrice": 30.0, "announcedBasis": "filing date", "announced": "2019-12-20"}}
database.dedupe(rows)
eq("the same $30.00 read again, dating no agreement, is", rows["merger"]["status"], "rejected")

import time  # noqa: E402
started = time.time()
parse._BEFORE_PROPOSAL.search("prior to " + "Mr." * 60 + "x")
eq("a run of 'Mr.' never backtracks: 60 of them read in well under a second", time.time() - started < 0.5, True)
eq("and a proposal after a 'Mr.' still names the reference day", bool(parse._BEFORE_PROPOSAL.search("immediately prior to the public announcement of the Company’s receipt of Mr. Han and Mr. He’s “going private” proposal")), True)

t = "For example, if you own 100 shares of Common Stock, you will be entitled to receive $74.18 per share in cash, or $7,418.00 in total."
eq("a figure the example states per share is not divided by the block; the block's total is", sorted({c["value"] for c in parse.offer_candidates(t)}), [74.18])

# ── 15. a quarter read while open is read once more after it closes ─────────

import tempfile  # noqa: E402
from datetime import date  # noqa: E402

reads: list[str] = []
EDGAR = {"2026Q3": [{"accession": "a-1", "filed": "2026-07-15", "form": "DEFM14A"}, {"accession": "0001104659-26-111962", "filed": "2026-09-29", "form": "DEFM14A"}],
         "2026Q2": [{"accession": "b-1", "filed": "2026-05-01", "form": "DEFM14A"}], "2026Q4": [{"accession": "c-1", "filed": "2026-10-02", "form": "DEFM14A"}]}
real_read, real_index = formindex.read_quarter, formindex.INDEX
formindex.read_quarter = lambda q, tries=4: (reads.append(q), copy.deepcopy(EDGAR.get(q, [])))[1]
with tempfile.TemporaryDirectory() as tmp:
    formindex.INDEX = Path(tmp) / "merger-index.auto.json"
    # A file as main writes it: 2026Q3 cached on 1 September, while still open, without the late September proxy.
    formindex.INDEX.write_text(json.dumps({"quarters": {"2026Q2": EDGAR["2026Q2"], "2026Q3": EDGAR["2026Q3"][:1]}}))
    got = formindex.index(since=2026, today=date(2026, 12, 1))
    eq("a file from before readOn: every quarter of the last year is read once more, the current one with them", reads[:], ["2026Q1", "2026Q2", "2026Q3", "2026Q4"])
    eq("and DoubleVerify's late-September proxy is found", "0001104659-26-111962" in {r["accession"] for r in got}, True)
    stored_index = json.loads(formindex.INDEX.read_text())
    eq("the day each quarter was read is recorded", (stored_index["readOn"]["2026Q3"], stored_index["readOn"]["2026Q4"]), ("2026-12-01", "2026-12-01"))
    reads.clear()
    formindex.index(since=2026, today=date(2027, 1, 1))
    eq("a month on, the closed quarters read after closing stay as they are; the one read while open, 2026Q4, is read once more", reads, ["2026Q4", "2027Q1"])
    reads.clear()
    formindex.index(since=2026, today=date(2027, 2, 1))
    eq("and then never again", reads, ["2027Q1"])
formindex.read_quarter, formindex.INDEX = real_read, real_index
eq("a quarter ends on its last day", (formindex.quarter_end("2026Q3"), formindex.quarter_end("2026Q4")), (date(2026, 9, 30), date(2026, 12, 31)))

# ── 15b. an index EDGAR serves empty, or short, never replaces one read before ─

# The real answer for 2012 Q4 on 5 December 2026: a 200, the header, no rows.
EMPTY_2012Q4 = (Path(__file__).parent / "fixtures" / "edgar-index" / "2012-QTR4-form.idx").read_bytes()


class _Answer:
    def __init__(self, body: bytes):
        self.body = body

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def read(self, n=-1):
        out, self.body = (self.body, b"") if n < 0 else (self.body[:n], self.body[n:])
        return out


real_urlopen, real_sleep = formindex.urllib.request.urlopen, formindex.time.sleep
formindex.time.sleep = lambda s: None
formindex.urllib.request.urlopen = lambda req, timeout=None: _Answer(EMPTY_2012Q4)
try:
    formindex.read_quarter("2012Q4")
    eq("a header with no rows is not read as a quarter without deals", "returned", "raised")
except formindex.EmptyIndex:
    eq("a header with no rows is not read as a quarter without deals", "raised", "raised")
full = EMPTY_2012Q4 + (
    b"10-K             ACME CORP                                                     1234567     2012-11-01  edgar/data/1234567/0001234567-12-000001.txt\n"
    b"SC 13E3          BIRCH BRANCH INC                                              857872      2012-10-05  edgar/data/857872/0001144204-12-054964.txt\n"
)
formindex.urllib.request.urlopen = lambda req, timeout=None: _Answer(full)
eq("and a whole one still reads", [r["accession"] for r in formindex.read_quarter("2012Q4")], ["0001144204-12-054964"])
formindex.urllib.request.urlopen, formindex.time.sleep = real_urlopen, real_sleep

reads.clear()
HELD = {"2012Q3": [{"accession": "q3-1", "filed": "2012-08-01", "form": "SC 13E3"}, {"accession": "q3-2", "filed": "2012-09-01", "form": "DEFM14A"}],
        "2012Q4": [{"accession": "q4-1", "filed": "2012-10-05", "form": "SC 13E3"}, {"accession": "q4-2", "filed": "2012-11-01", "form": "DEFM14A"}]}


def _edgar_2012(q, tries=4):
    reads.append(q)
    if q == "2012Q4":
        raise formindex.EmptyIndex("2012Q4 form index came back with no rows")
    if q == "2012Q3":
        return [copy.deepcopy(HELD["2012Q3"][1]), {"accession": "q3-3", "filed": "2012-09-20", "form": "DEFM14A"}]
    return []


formindex.read_quarter = _edgar_2012
with tempfile.TemporaryDirectory() as tmp:
    formindex.INDEX = Path(tmp) / "merger-index.auto.json"
    formindex.INDEX.write_text(json.dumps({"quarters": copy.deepcopy(HELD), "readOn": {"2012Q3": "2013-01-02", "2012Q4": "2013-01-02"}}))
    got = {r["accession"] for r in formindex.index(since=2012, today=date(2026, 12, 5), refresh=True)}
    stored = json.loads(formindex.INDEX.read_text())
    eq("a forced re-read that EDGAR answers empty keeps the quarter read before", {"q4-1", "q4-2"} <= got and len(stored["quarters"]["2012Q4"]) == 2, True)
    eq("a short answer keeps every filing either read saw", sorted(a["accession"] for a in stored["quarters"]["2012Q3"]), ["q3-1", "q3-2", "q3-3"])
    eq("and neither is counted as read today", (stored["readOn"]["2012Q3"], stored["readOn"]["2012Q4"]), ("2013-01-02", "2013-01-02"))
    formindex.INDEX.write_text(json.dumps({"quarters": {}, "readOn": {}}))
    try:
        formindex.index(since=2012, today=date(2026, 12, 5))
        eq("a closed quarter never read, and served empty, stops the run", "carried on", "stopped")
    except formindex.EmptyIndex:
        eq("a closed quarter never read, and served empty, stops the run", "stopped", "stopped")
    formindex.read_quarter = lambda q, tries=4: (_ for _ in ()).throw(formindex.EmptyIndex(f"{q} empty"))
    formindex.INDEX.write_text(json.dumps({"quarters": {}, "readOn": {}}))
    eq("the first day of a quarter, before its index has a row, is an empty quarter and no error", formindex.index(since=2027, today=date(2027, 1, 1)), [])
formindex.read_quarter, formindex.INDEX = real_read, real_index

# ── 16. only the rows that show a symptom are read again ─────────────────────

plain = {"premiumReader": filings.PREMIUM_READER, "announcedReader": filings.ANNOUNCED_READER, "offerReader": 6, "documentsRead": ["x"], "status": "ok", "consideration": "cash", "offerPrice": 20.0}
eq("a row read under offer reader 6 with no symptom is not read again", filings.needs_premium_reread(plain), False)
eq("one with a symptom is", filings.needs_premium_reread({**plain, "consideration": "cash and stock", "offerComponents": [{"part": "cash", "value": 20.0}]}), True)
eq("a part in stock beside the cash is no symptom", filings.offer_symptoms({**plain, "consideration": "cash and stock", "offerComponents": [{"part": "cash", "value": 20.0}, {"part": "stock", "exchangeRatio": 0.5, "excerpt": "each share of Company common stock will be converted into the right to receive 0.5 shares"}]}), [])
eq("every row read before 6 is due as it was", filings.needs_premium_reread({**plain, "offerReader": 5}), True)
eq("and one read now is not", filings.needs_premium_reread({**plain, "offerReader": filings.OFFER_READER, "consideration": "cash and stock"}), False)
eq("premiums are still tied for a row read under 6", filings.offer_ties({**plain, "offerImplied": 20.0}), [(20.0, "share")])

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
