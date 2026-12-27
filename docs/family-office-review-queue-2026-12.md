# Family offices: four boards and a review queue (27 December 2026)

## Four boards read by the collector

ICONIQ (`iconiq`), Pathstone (`pathstone`), Soros Fund Management
(`familyoffice`) and Tolleson Wealth Management (`tollesonwealthmanagement`),
all on Greenhouse's public board API, a method `lib/sources/source-terms.json`
already permits. They carried 14, 34, 10 and 5 postings on 27 December. That is
every posting, not the number the tracker keeps: the usual screens apply, and
some seats are office support or technology. Jordan Park was already read.

## The queue

Most family offices have no board. They put one advert on their own page, or
give it to a recruiter. `data/opportunities.employer.json` already carried roles
an employer sent us; it now also carries roles found by research, with a
`basis`. The rules are in `lib/employer-listings.mjs`:

- **Nothing is published until a person signs it.** An entry with no
  `reviewedBy` and `verifiedAt` waits. The 27 entries added today all wait.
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

27 roles: 22 seen on the firm's own page on 27 December, and five recruiter
adverts found by search and not opened by us. The recruiters' terms on linking
have not been read; do that before signing one.

## Finding more

A search in a Claude session finds adverts without an extra API. Of six
searches on 27 December most results were job-board copies or adverts months
old, so it is a way to find a page, never a reason to publish it. It is
automated access like any other: a page that shows a challenge, a login or
terms against it is left to a person with a browser. No scheduled job was added.
