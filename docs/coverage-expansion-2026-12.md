# Coverage expansion: 38 boards on public job APIs (22 December 2026)

531 employer names not in `lib/sources/ats-registry.json` were tried against
the Greenhouse and Ashby public job APIs, the two methods `source-terms.json`
records as permitted that need no crawl delay. 234 boards answered. The 38
below were added. Every count is a live read on 22 December through the
collector's own `FETCHERS`, `toOpportunity`, `toExperiencedOpportunity` and
`capExperienced`. Nothing has been through a publishing run, so the effect on
the feed is a projection until the next daily run.

**Projected: 221 early-career and 186 experienced roles.**

A board was added when it publishes at least one early-career role in a seat
the tracker covers, or, at a trading firm, any role the experienced rules
accept. The board was matched to the employer by its own name or by its
postings naming the firm.

| Firm | System | Tier | Postings | Early career | Experienced |
|---|---|---|---|---|---|
| Keyrock | Ashby | Trading Tech | 12 | 8 | 1 |
| Old Mission | Ashby | Trading Tech | 36 | 8 | 24 |
| TransMarket Group | Greenhouse | Trading Tech | 17 | 6 | 9 |
| Eclipse Trading | Greenhouse | Trading Tech | 17 | 4 | 6 |
| Selini Capital | Greenhouse | Trading Tech | 4 | 1 | 2 |
| Gelber Group | Greenhouse | Trading Tech | 14 | 1 | 12 |
| B2C2 | Greenhouse | Trading Tech | 5 | 0 | 2 |
| FalconX | Greenhouse | Trading Tech | 16 | 0 | 2 |
| IEX | Greenhouse | Trading Tech | 8 | 0 | 2 |
| 3Red Partners | Greenhouse | Trading Tech | 5 | 0 | 3 |
| Battery Ventures | Greenhouse | Growth Equity | 1 | 1 | 0 |
| Upstart | Greenhouse | Fintech | 56 | 1 | 0 |
| Oscar Health | Greenhouse | Fintech | 161 | 4 | 0 |
| Thunes | Greenhouse | Fintech | 39 | 4 | 0 |
| Clara | Greenhouse | Fintech | 116 | 1 | 0 |
| Wayve | Ashby | AI Lab | 134 | 3 | 44 |
| Helsing | Greenhouse | AI Lab | 152 | 2 | 60 |
| Etched | Ashby | Enterprise Tech | 128 | 17 | 0 |
| Crusoe | Ashby | Enterprise Tech | 235 | 3 | 0 |
| Mercor | Ashby | AI Lab | 93 | 6 | 19 |
| Waymo | Greenhouse | Big Tech | 310 | 42 | 0 |
| Skydio | Ashby | Enterprise Tech | 194 | 28 | 0 |
| Rubrik | Greenhouse | Enterprise Tech | 239 | 8 | 0 |
| Celonis | Greenhouse | Enterprise Tech | 251 | 12 | 0 |
| Wolt | Greenhouse | Enterprise Tech | 185 | 4 | 0 |
| Riot Games | Greenhouse | Enterprise Tech | 189 | 15 | 0 |
| Epic Games | Greenhouse | Enterprise Tech | 105 | 6 | 0 |
| Quora | Ashby | Enterprise Tech | 7 | 2 | 0 |
| SeatGeek | Greenhouse | Enterprise Tech | 34 | 2 | 0 |
| Hex | Ashby | Enterprise Tech | 42 | 2 | 0 |
| Tanium | Greenhouse | Enterprise Tech | 72 | 5 | 0 |
| Axon | Greenhouse | Enterprise Tech | 433 | 3 | 0 |
| Sigma Computing | Greenhouse | Enterprise Tech | 74 | 6 | 0 |
| Cresta | Greenhouse | Enterprise Tech | 58 | 1 | 0 |
| Braze | Greenhouse | Enterprise Tech | 385 | 3 | 0 |
| Moloco | Greenhouse | Enterprise Tech | 46 | 3 | 0 |
| Doctolib | Ashby | Enterprise Tech | 115 | 5 | 0 |
| HelloFresh | Greenhouse | Enterprise Tech | 331 | 4 | 0 |

## Measured and left out

- **Wrong company under the guessed token:** Founders Fund (`founders` is an
  animal hospital), Primer (a school group).
- **Hardware and manufacturing boards**, where most of the early-career roles
  are mechanical or build work: SpaceX, Rocket Lab, Relativity Space,
  Astranis, Saronic, Lucid Motors.
- **AI labs with experienced roles only today:** Faculty, Tenstorrent,
  CoreWeave, Cerebras, ElevenLabs, Legora, Decagon, Cognition, Thinking
  Machines and others. Re-probe when their graduate roles open.
- **Early-career roles outside the covered seats:** SumUp, Vestwell, Enova,
  Strava, Back Market, ClickHouse, AppLovin, Labelbox, Nuro.

# Workday's bot check, what it cost, and the way round that is not one (23 December 2026)

Since 2 December the shared Workday shards answer the collector with a
Cloudflare challenge (`lib/host-throttle.mjs`). 92 or 93 of 100 Workday boards
have failed every day since at least 9 December. The roles were carried as
unconfirmed for 14 days from their last read on 6 December, and on 21 December
**543 roles, 527 of them early-career, left the feed together**: NVIDIA 121,
Intel 57, Barclays 55, Prudential plc 33, Accenture 27 and 42 more firms. The
archive marks each `expired`, which means unread, never closed.

The challenge is not worked round. Many of the same employers publish the same
postings on a careers site of their own, with a job sitemap and schema.org
JobPosting markup, both made for machines to read. The Phenom reader already
did exactly this for BCG. It now also reads any such site (`postingPath`), one
brand of a group site (`slugMatch`), and keeps Workday ids (`idAts`), so a role
that comes back comes back at its old URL.

| Firm | Before | Early-career roles, live read 23 December |
|---|---|---|
| Marsh McLennan (Oliver Wyman, NERA) | parked | 29 |
| State Street | failing | 22 |
| G-Research | failing | 8 |
| BMO Capital Markets | parked | 5 |
| Financial Technology Partners (Greenhouse, new) | not tracked | 4 |
| Amber Group (Lever, new) | not tracked | 1 |

69 in all, a projection until a publishing run. The careers sites of about 50
employers were looked at. Terms were read before any was added:

- **Refused, so not read:** Citi, RBC, Fidelity, Mastercard, U.S. Bank, and NVIDIA
  (terms forbid any robot or automatic device; its Eightfold feed answered 403 to
  the one request made).
- **Added on the owner's decision, 23 December:** Barclays (84 candidate postings,
  56 early-career in a live read) and Wells Fargo (73 and 11). Robots.txt allows
  the pages; the parent sites' terms restrict copying or commercial use of
  content, so only a posting's facts are kept, with a link to it.
- **Refuses us now:** Manulife answers 403 to every automated request,
  robots.txt included. Not worked round.
- **Competitors are not a source.** Trackr, CareerHound and Simplify each
  forbid automated reading in their terms, and are on the restricted list.
  Open web search finds an employer or a board; the employer's own page or
  public board decides whether a role is published. Three funds came in that
  way: G2 Venture Partners, Lexington Partners and Weiss Asset Management.
- **No usable job sitemap found:** Intel, Lloyds, Bank of America (search pages
  only), Invesco, TD, Travelers, Vanguard, Allstate, Northern Trust, Aviva.

326 more finance names were tried on Greenhouse and Ashby, and most of them on
Lever; the two new rows above are what met the bar.

## Venture portfolios and start-up boards (23 December 2026)

Portfolio companies mostly hire on Greenhouse, Ashby and Lever, which publish
their postings for reading, so the company's own board is read and the start-up
job site is not needed. Several hundred venture-backed names were tried on the
three; the 15 rows added are those with an internship or graduate programme.

- **Wellfound (once AngelList Talent):** terms forbid harvesting and competitive
  use. Not read. **We Work Remotely:** API only, no storing. Not read.
- **Nomads and Remote OK:** Remote OK's API is open if each role carries a
  followed link and its name. Its latest 100 roles held no internship, graduate
  or junior title on the day, so it is not added.
- Fund portfolio boards run by Getro and Consider stay unread, as before.

## Banks, funds and trading firms, name by name (23 December 2026)

A list of about 390 core banks, private equity firms, hedge funds, trading firms
and venture funds was checked one firm at a time for the site's firm checklists.
Twelve public Greenhouse boards came out of it with a student or graduate role
on them that day: Graham Capital Management, Norwest, Flagship Pioneering,
Solomon Partners, Roark Capital, Maven Securities, Da Vinci, Headlands
Technologies, Warburg Pincus, Chicago Trading Company's campus board and two
Marshall Wace campus boards. Several firms keep students on a second board the
main careers page does not name, so a firm with a row here can still be missing
its internships: search for the campus board before concluding it has none.

- A summer analyst title that names no team reads as Private Equity at a
  single-strategy buyout house and stays Other at a multi-strategy one.
- Sculptor stays parked: its robots.txt still disallows the career site.
- Firms with a programme on a page and no board are entered by hand in L3vlup's
  `data/opportunities.curated.json`.

## What a published comparison found missing (23 December 2026)

A tracker comparison dated 9 December checked fifteen US and UK finance
internships against fifteen trackers. Ours listed three. Each miss, and what
the cause was:

| Role | Cause | Now |
|---|---|---|
| J.P. Morgan equity research off-cycle, London | Read the evening it opened; the check was hours earlier | On the board |
| Rothschild leveraged finance, London | Not read until 21 December, then filed as private credit | On the board, as investment banking |
| Citi 2028, New York | Citi's terms refuse automated reading | Added by hand |
| Houlihan Lokey insight day, London | Workday refuses us | Added by hand |
| HSBC investment banking, New York | We parked the wrong board (experienced hires). The early-careers site is open | Read daily |
| Santander structured finance credit risk, New York | Workday refuses us | Its own site is read; this role is no longer on it |
| State Street market risk, Boston | Workday refuses us | Its own site is read |
| BlackRock quantitative masters, London | On BlackRock's own site, whose terms forbid copying | Not read; its applications site is |
| RBC real estate, Dallas | RBC's terms refuse automated reading | Not read |
| PJT restructuring associate, New York | Our row names the board `Careers`; its students page links a separate `Students` board | Open: see below |
| MUFG investment banking, Los Angeles | The same: `MUFG-Careers` is read, `MUFG-EarlyCareers` is the campus board | Open: see below |
| Vanguard investment management, London | Workday refuses us; its own site lists no postings | Open |

PJT and MUFG are fixable in the registry in one line each, but both boards are
Workday's, and no new Workday board is added while its terms are unanswered
(`lib/restricted-hosts.mjs`). The owner decides.

The same article showed Blackstone's real estate portfolio management seat
under Hedge Fund. Portfolio management at a private-markets firm now reads as
Private Equity.

## 218 employers found from the open web index and employers' own sites (23 December 2026)

**Where the names came from.** Nothing was taken from another tracker.

1. Common Crawl's public index (October to December 2026) lists the board
   addresses it has seen: 6,325 on Greenhouse, 2,073 on Ashby, 267 on Lever.
2. `scripts/survey-employer-sites.mjs` read 6,691 finance firms' own websites
   once, honouring robots.txt, and recorded the hiring system each links to.
   5,997 answered. Most small funds link to none.

**What was asked.** Each Greenhouse, Ashby and Lever board was read once
through its documented public API (`lib/sources/source-terms.json`, permitted).
Five Recruitee boards were read the same way. Boards on Workable and Pinpoint,
whose terms are unclear, were left out; so was every Workday tenant.

**What was kept.** Chosen by hand: finance firms whether or not a student role
is open today, and technology and AI employers with one open now. Left out:
civil engineering, manufacturing, retail and charity boards; paid placement
schemes that call themselves internships; invitation-only and single-university
boards; an "expression of interest" board; Dimensional, a robotics firm that
shares a name with the fund manager.

**Trial read, 23 December.** 218 boards answered in about a minute. They held
733 early-career roles and 371 experienced ones. 210 of the early-career roles
are software engineering and 240 fit no area we name.

**Recruitee needs the employer's token from 10 February 2027.** The five boards
stop then unless the employer issues one.

**Titles.** "Praktikum", "Stagiair", "Estágio", "Werkstudent", "Trainee" and
the PhD class-year titles were refused by the early-career rule and are now
read. The effect on every published title was checked: no early-career row in
the feed was lost except one "Talent Community" form.
