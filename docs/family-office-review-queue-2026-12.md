# Family offices: four boards and a review queue (27 December 2026)

## Four boards read by the collector

ICONIQ (`iconiq`), Pathstone (`pathstone`), Soros Fund Management
(`familyoffice`) and Tolleson Wealth Management (`tollesonwealthmanagement`),
all on Greenhouse's public board API, a method `lib/sources/source-terms.json`
already permits. They carried 14, 34, 10 and 5 postings on 27 December. That is
every posting, not the number the tracker keeps: the usual screens apply, and
some seats are office support or technology. Read through the collector's own rules
that day they gave 6 roles: it does not yet recognise a client advisory seat.
Jordan Park was already read.

## The queue

Most family offices have no board. They put one advert on their own page, or
give it to a recruiter. `data/opportunities.employer.json` already carried roles
an employer sent us; it now also carries roles found by research, with a
`basis`. The rules are in `lib/employer-listings.mjs`:

- **Nothing is published until it is signed.** An entry with no `reviewedBy` and
  `verifiedAt` waits.
- A signed role lasts 14 days, or until its closing date if that is sooner.
  Opening the page again and moving `verifiedAt` keeps it up.
- A board the collector reads wins over a hand entry with the same link.
- Household and personal staff roles are refused, and so are links to job
  boards and to sites we do not use.
- Facts only: title, place, seniority, dates, link. Never the advert's text.
- A recruiter's client is "Confidential family office" unless the advert names
  it, and the row says a recruiter advertised it.

### How to review, without an engineering release

On GitHub, open `data/opportunities.employer.json`, press the pencil, and for a
role whose page you have opened today add:

```json
"reviewedBy": "Suro",
"verifiedAt": "2026-12-28",
```

Correct anything the page says differently, and commit. The next daily
collection publishes it. To take a role down, set `"status": "closed"`. In a
checkout, `node scripts/review-listings.mjs` prints what waits, what lapses
within three days and what is wrong, and `--sign <key> --by <name>` or
`--close <key>` make the same edits.

### What is in it today

27 roles found, each checked on 27 December against its original page and the site's
terms:

- **8 signed** (and a ninth added since, from the same page as Ascend Interplay's), by a Claude session at Suro's request. The role was on the firm's
  own page that day and no term restricts this use: CJH Family Office (2),
  Elgethun (2), TwinFocus, Ascend Interplay, New City, Crescent Grove.
- **10 closed**, because the terms do not allow it: Groupe Bruxelles Lambert (2),
  Prime Quadrant (4, bars links), Colter Lewis, Angeles (2), Michael Page.
- **9 wait for a person**: Sofina, Marcuard, NewEdge (2) and Agreus bar or refuse
  automated reading, so open them in a browser; HAL names no open seat; King
  Deux (3) hosts its adverts on a site where we found no terms.

A Claude session may sign only an employer's own page whose terms were read and
restrict nothing. Everything else is a person's decision.

### Roles that check themselves

A signed role on an employer's own page can carry a `recheck`: the page to read,
the words that must still be on it, and the day the site's terms were read. The
daily collection then reads that page, after its robots.txt, and keeps the role,
or drops it when the words have gone. A site that refuses or does not answer
changes nothing, and the 14 days run on. The terms are good for 90 days, then a
person reads them again.

It never signs or adds a role. A recruiter's advert, and any site whose terms are
unclear, still needs a person. It adds no scheduled job and about a dozen small
requests a day. `lib/listing-recheck.mjs` holds the rules.

## Finding more

A search in a Claude session finds adverts without an extra API. Of six
searches on 27 December most results were job-board copies or adverts months
old, so it is a way to find a page, never a reason to publish it. It is
automated access like any other: a page that shows a challenge, a login or
terms against it is left to a person with a browser. No scheduled job was added.
