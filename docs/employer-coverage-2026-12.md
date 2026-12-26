# Employer coverage: funds, advisers and research firms (from 26 December 2026)

Suro asked for much wider coverage of private equity, growth and secondaries,
private credit, venture, hedge funds, research, infrastructure and real estate,
boutique banks, family offices and sovereign funds, found from each firm's own
careers page rather than by guessing board names. This is the working record:
what was tried, what came back, what is read, and the measures.

## The survey

The universe is `/tracker/firms/in/[city]` in the L3VLUP repository: the finance
firms in 17 of the cities asked for, less those already read. 5,019 firms with a
website. Each site was read once: robots.txt, the home page and up to five
careers pages, honouring robots.txt and `lib/restricted-hosts.mjs`.

| Outcome | Firms |
|---|---|
| No careers link a plain request can see | 3,402 |
| A careers page, no hiring system we recognise | 682 |
| A careers page linking to a hiring system | 287 |
| Refuses automated requests (not asked again) | 271 |
| Did not answer | 227 |
| Careers link is a portfolio talent board | 111 |
| robots.txt excludes the path | 38 |

`data/employer-discovery.json` holds the outcome for every firm. **Look there
before searching for a firm.** Most of the 3,402 are small advisers. 243 firms
invite a CV without a vacancy, or say none is open, and are marked
`speculative`. That mark is a pattern match on the page, not a hand check.

**A mistake, and the fix.** Many funds' careers links lead to a Getro or
Consider board on their own domain (`jobs.menlovc.com`). Both companies' terms
bar automated reading, and the survey asked about 110 of them for one to three
pages each before that was noticed. What was saved from them was deleted and
nothing was used. All 111 are now in `lib/restricted-hosts.mjs`. A fund's
`jobs.` or `careers.` subdomain not listed there must be checked by a person
before anything requests it. They list portfolio companies' jobs in any case,
not the fund's own.

## Hiring systems and what may be read

| System | Decision (26 December 2026) |
|---|---|
| SuccessFactors career sites | Read by the existing reader where the site's robots.txt allows the search path |
| Teamtailor | Each site publishes a job feed, and a `Content-Signal` saying whether it may be indexed for search. To be read only where it does not say `search=no` (Pareto Securities says no) |
| Personio | Publishes an XML feed of open positions. To be read |
| BambooHR | Terms prohibit robots. Blocked |
| Breezy | Terms allow only "publicly supported interfaces". Held until confirmed |
| HiBob, UKG, ADP, Paylocity, Paycom, Dayforce, iCIMS, Rippling, JazzHR, Oracle | Not read: drawn in the browser or terms not established |
| Workday, Workable, Pinpoint | No new boards, as before |

## Batch 1: no new code

22 employers on systems already read, WisdomTree among them, and two boards
read more fully:

- **Fitch Ratings** is read whole rather than by three searches. That is 13
  requests where it was 16, and it adds 57 experienced credit research roles.
- **Two Sigma** was already read whole. Its experienced roles are now kept: 26,
  for no extra request.

On the day the 22 held 3 early-career and 16 experienced roles. Fifteen held
none that the tracker covers. They are kept because each costs one request a
day and the firm is one the tracker should notice when it hires.

GIC's site can be read the same way and held 35 roles. It waits for a rule fix:
"Associate, Private Equity (Summer 2027 Start)" is a full-time seat and reads as
an internship.

## Measures

| Measure | Before 26 December | After #479 | After batch 1 |
|---|---|---|---|
| Employers read | 564 | 604 | 626 |
| Active sources | 567 | 607 | 629 |
| Firms surveyed on their own site | 0 of 5,019 | 0 | 5,019 |

Vacancies, sectors, places and reliability come from the published feed and
board checks once a collection has run on these rows.
