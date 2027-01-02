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
| Teamtailor | Each site publishes a job feed, and a `Content-Signal` saying whether it may be indexed for search. Read (batch 2) only where it does not say `search=no`: Antin and Pareto Securities say no |
| Personio | Publishes an XML feed of open positions. Read (batch 2) |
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

## Batch 2: firms' own pages

21 employers, three new readers, and no new running cost: two requests a firm a
day, robots.txt and the list.

- **`careerspage`** (`lib/careers-page.mjs`), 16 firms whose vacancies are links
  on their own page: Trexquant, Waterland, Y-Intercept, Heitman, Arrowpoint,
  Arma, IFBC and others. A registry row says where the page is, what a vacancy's
  address looks like, where a vacancy is when the page does not say, and some
  text that is always there. If that text goes, the board is reported as failed,
  so a redesign can never read as "nothing open".
- **`teamtailor`**, 1: Areim.
- **`personio`**, 4: Clearwater, Ufenau, Prime Capital, IEG.

On 27 December all 21 answered, and held 25 early-career and 30 or more
experienced roles. Y-Intercept served another page on a second read minutes later; one
read a day is what the collector makes.

### Terms

49 firms were ready to read. Each site's robots.txt was read first, then every
sentence about permitted use on its terms, legal and imprint pages, twice on 27
December. It is not a lawyer's reading. The line drawn:

- **Left out**: terms that bar automated access or scraping, bar links, allow
  only personal, private, internal or non-commercial use, bar republishing the
  site's information, or bar aggregation. Also any site whose terms we could not
  open.
- **Kept**: sites with no such term, including those that only restate copyright
  law. We keep a title, a place and a link to the firm's own page, never its
  text.

28 firms were taken out under that rule. Eleven in the first reading: GIC, Nordic
Capital, Bayforest, Basis Investment Group, ParaFi, Partners Capital, AEW,
Stephens, PATRIZIA, Fulcrum and Savills Investment Management. Seventeen in the
second, which read whole passages and the main site behind each hosted board:
Lynx (its terms bar robots and scraping); Maycomb, Silvercrest, Spark, Polaris
Growth, Cavendish, BU Bregal, Deutsche Beteiligungs (restricted use); All
Options, Boussard & Gavaudan, Driehaus, Swedbank, ABG Sundal Collier (no
republishing without consent); Investor AB, Anatole, Dolat and Everbright (terms
could not be opened). Each is marked in `data/employer-discovery.json` with the
reason, and each could be asked. GIC alone held 35 roles. Of the 21 kept,
Westminster & Partners expressly allows links; most of the rest have no terms
page at all, which is not the same as permission.

Five more bar robots or scraping:
Livingstone Partners, Silver Point, Marex, ACORE Capital and Reinova. Helaba,
SBI Capital Markets and IQ-EQ were left out because their pages do not give a
usable title. Legal & General's own site shows ten vacancies a page and its
robots.txt disallows the later pages, so it stays parked.

Three title rules changed with it: a season a full-time seat starts ("Summer
2027 Start") is not an internship; an invitation to send a CV is not a vacancy;
and "Investment Intern" at an asset manager is asset management, not Other.

**To add a firm**: look it up in `data/employer-discovery.json`, read its terms,
add a row like the others, and check what it gives with the collector's own
functions before opening a pull request.

## Measures

| Measure | Before 26 December | After #479 | Batch 1 | Batch 2 |
|---|---|---|---|---|
| Employers read | 564 | 604 | 626 | 647 |
| Active sources | 567 | 607 | 629 | 650 |
| Roles published | 4,800 | 6,253 | after the next collection | after the next collection |
| of which experienced | 1,816 | 3,262 | | |

`node scripts/coverage-report.mjs` prints the rest from the committed files:
roles and employers by sector, region and city, and the last week's board
reliability.

On the evening of 26 December, over 607 boards: 523 answered, 81 Workday boards
were not asked because their servers had refused that morning, and 3 failed.
Asset management (7 employers with a role listed), wealth management (5),
venture (8) and private credit (10) are the thinnest areas.

## Batch 5: wealth, private equity and family office boards (27 December 2026)

456 investment firms not in the registry were tried by name on the six
permitted board systems, with the weight on the Gulf, Singapore, Hong Kong,
India and the UK. About 60 names answered with postings. About fifteen were the firm
meant: the rest belong to other companies of the same name ("LMR" is a
Californian ranch, "Pantheon" a web host), which is why every hit is read by
hand before it is added. Greenhouse rate-limited 64 of the requests, so those names are
not settled.

Added, with what the collector's own rules keep today:

| Employer | System | Early | Experienced |
|---|---|---|---|
| IEQ Capital | Greenhouse | 0 | 11 |
| Range | Ashby | 1 | 8 |
| HQ Trust | own page | 6 | 0 |
| Moneybox | Ashby | 0 | 4 |
| Altruist | Greenhouse | 0 | 4 |
| Client Associates | own page | 1 | 3 |
| BBR Partners | Greenhouse | 0 | 2 |
| Kedaara Capital | Lever | 0 | 2 |
| Verdane | Personio | 2 | 0 |
| CJH Family Office | own page | 1 | 0 |
| Nordic Capital | Teamtailor | 1 | 0 |
| Glenmede | Lever | 0 | 1 |

Read and left out on their terms: NewEdge Wealth (bars robots and scraping),
Groupe Bruxelles Lambert (written permission to reuse data or build a
database), Marcard, Stein & Co (written consent to reproduce data) and
Swisseon (no commercial use). Digital Currency Group, Allocate, Arta Finance,
Paradigm, Emergence and Lakestar have boards with nothing the tracker covers.

`lib/adjacent-seats.mjs` now also reads "Investment Research" as choosing
investments, at the firms the rule already applied to.

## Batch 6: the Gulf, Luxembourg, Malaysia and the development banks (27 December 2026)

The 17-city survey had not looked at Saudi Arabia, Qatar, Kuwait, Bahrain,
Malaysia, Luxembourg or the development finance institutions. 127 more
employers' own sites were read once; `data/employer-discovery.json` says what
each answered. Two could be added:

| Employer | System | Early | Experienced |
|---|---|---|---|
| Tamara (Riyadh, Dubai) | Greenhouse | 4 | 7 (with the region fix, in its own pull request) |
| Norfund (Oslo) | own page | 0 | 1 |

Norfund's page also links to jobs in its African offices, without saying where
they are in a way the reader can use. They are left out rather than shown as Oslo.

The yield is small because the large employers there are closed to us:

- **Refuse automated requests**: Public Investment Fund, Qatar Investment
  Authority, QNB, Investment Corporation of Dubai, Khazanah, Kamco, Markaz,
  Waha, Wafra, ADNOC, British International Investment, CIMB, RHB.
- **Terms need permission first**: Asian Development Bank, Islamic Development
  Bank, IQ-EQ, Quintet, SBI Capital Markets, Fullerton, Banque de Luxembourg.
  Each lists real vacancies on a readable page, so these are worth asking.
- **On a system we do not read**: Oracle (ADIB, Kuwait Finance House), Workable
  (Abu Dhabi Investment Council), SmartRecruiters (Mumtalakat), Workday (Apex,
  Aztec), Zoho and Darwinbox (most Indian firms).
- **Outside the tracker**: Dubai Holding, whose board is mostly theme parks and
  property. Ocorian is readable but spreads its list over eight pages, which the
  own-page reader does not follow.

`lib/adjacent-seats.mjs` now reads "Investment Manager", the usual grade between
associate and principal outside the United States, and titles in the plural
("Investment Associates"). Tested on 36,439 postings from 537 boards: a handful
gained, none lost.

## Batch 7: every public Greenhouse, Ashby and Lever board (27 December 2026)

The earlier batches started from finance firms and looked for their boards. This
one started from the boards: 10,143 names not already read, taken from Common
Crawl's public index, each asked once through its documented public API. 7,893
answered, 2,250 no longer exist.

**Funds and banks on these systems are close to exhausted.** Of 7,893 boards, 28
belong to a firm whose own work is investing, trading or advising on deals and
which we did not already read. The ones worth having are now added.

**The rest is finance work at companies.** 1,261 boards hold at least one
corporate development, finance or strategy seat, 2,724 seats in all, but 983 of
those are general accounting and most boards have one seat. Each added company
was read by hand, and has two such seats or one in corporate development.

Kept by the collector's own rules in a trial read: 154 employers, 119
early-career and 649 experienced roles, 768 in all. By area: Finance &
Accounting 304, Product Management 152, Operations 76, Corporate Development 50,
Software Engineering 47.

Left out by hand: boards that repeat one advert by the hundred under several
company names, recruiters advertising for unnamed clients, law firms, internal
or closed duplicates of a public board, and One Acre Fund, whose roles are in
countries the tracker has no region for.

**A new setting, `earlySeats: "business"`.** Outside finance, most internships
are mechanical engineering, recruiting and events. These firms' early-career
rows are published only for finance, strategy, deals, data and software. Without
it the same boards gave 448 early-career rows, mostly irrelevant.

Nubank moved from Greenhouse, where its board is now empty, to Ashby.

## Batch 8: employers with one or two openings, and research houses (27 December 2026)

Batch 7 left out every company with a single relevant seat. An employer with one
opening is still worth listing, so those boards were read again: 510 had at
least one corporate finance, deal, treasury, FP&A or credit seat, and 408 were
added after reading each name. Left out: law firms' business development,
staffing agencies, boards that repeat one advert under many company names,
employers in countries with no region, and general invitations to apply.

**A new setting, `experiencedSeats: "finance"`.** These companies are read for
finance and deal seats only. Their accountants, tax, audit, product and
operations roles are not published.

**Research houses.** Added: Energy Aspects, Aurora Energy Research, Oxford
Economics and CFRA (Pinpoint), Guidepoint, Trepp, CoStar, Beauhurst, Consumer
Edge and Similarweb (Greenhouse), Quartr, RavenPack and Kepler Cheuvreux
(Teamtailor), Kaiko (Lever, European host). Several had nothing relevant open.

**Pinpoint is now a permitted source.** Its documentation offers the feed "to help
display your jobs on another website" and describes how a job board tags it. The
rule against guessed names stays: 65 of 3,976 guessed finance names answered, and
most were unused accounts showing sample jobs.

Kept by the collector's rules in a trial read: 593 roles, 83
early-career and 510 experienced. By area: Finance & Accounting 429, Research &
Ratings 36, Consulting 21, Software Engineering 20, Corporate Development 16,
Quant 16. With this batch the largest Research & Ratings employer (Fitch) falls
from about 66% of that category to under half.

**Still closed**, of 90 ratings and research firms checked: Morningstar DBRS, ISS and
Ankura (Workday), Control Risks, Dialectica, Vortexa and With Intelligence
(Workable), Fastmarkets (SmartRecruiters), Glass Lewis and K2 Integrity (HiBob),
Forensic Risk Alliance and Wolfe Research (ApplyToJob), Eurasia Group (Rippling),
Scope Group (a page our reader cannot parse). AM Best, Egan-Jones, CARE, ICRA,
CRISIL, RAM, MARC and PEFINDO publish on their own pages or by email only.

## Second site survey (27 December 2026)

1,460 more firms' own websites were read once, to size what is left. Outcomes are
in `data/employer-discovery.json` (`secondPass` and `siteSurvey`).

- **Boards on systems we may read: close to exhausted.** 18 boards gave one role in
  scope.
- **Firms' own pages: about 150 to 200 roles at about 105 firms**, mostly boutiques
  (Green Court, Marathon, NCF, Waystone). An estimate from a hand-read sample of 50
  of the 241 pages with text like a job title. Each needs its terms read and its
  own row.
- **Workday** is where the larger ones are (PIMCO, HOOPP, Sixth Street, Future
  Fund). No new Workday board is added without permission.

### What those firms' terms allow (27 December 2026, later the same day)

The estimate above counted roles, not permission. The terms were then read for the
81 firms whose page named a role in scope, and for 20 larger employers on
SuccessFactors, Avature, Phenom or tal.net that the tracker does not have.

- **One new row**: C Cubed Capital Partners, one role in scope.
- **Fifty employers bar links, republishing, commercial use or automated reading.**
  Each is marked `permission` or `terms` in `data/employer-discovery.json`.
- **The rest had nothing to add**: already collected (Heitman, Trexquant, Green
  Century, Y-Intercept), applications on a system we do not read (BambooHR,
  Rippling, Workday), a check in front of the page, or standing adverts with no
  sign that a vacancy is open.

So firms' own pages will not add 150 roles by themselves. Most of those roles need a
letter first.

**Worth asking first**, by roles in scope on the day. DZ Bank and ANZ were counted by
the collector's rules in a trial read, never published; the others are counts of
titles on the public page.

| Employer | Roles | What they are |
|---|---|---|
| DZ Bank | 23 | 20 trainee programmes, an M&A analyst, two others |
| Legal & General | 9 | two finance internships for 2027, a data apprenticeship, investment roles |
| ANZ | 6 | graduate programme registrations, financial control, trading |
| Network Corporate Finance | about 7 | M&A and debt advisory analysts, associates and trainees |
| Waystone | about 6 | fund accounting, valuation, regulatory compliance |
| Marathon Asset Management | 4 | commercial real estate debt, maritime, tax |
| Green Court Capital | 4 | internships and analyst programmes in Hong Kong and Shanghai |
| AltamarCAM | 4 | three internships, portfolio analytics |
| K1 | 4 | three intern or analyst seats, a fund accountant |

Swiss Re, Pictet, Macquarie, Truist, Brevan Howard, Berenberg, Carnegie, FMO, AIIB and
Capital Fund Management also need permission; their boards were not read, so no count
is given.

DekaBank and Zürcher Kantonalbank show their vacancies only through the browser, by a
path their robots.txt excludes. TMF Group and Vistra are readable but almost all their
roles are payroll, company secretarial and local accounting, which the tracker leaves
out.

## Batch 9: Swedish employers, and boards that moved (2 January 2027)

The Swedish public employment service's open adverts (CC0, no key) were searched by
finance occupation: 353 employers, of which 236 were not obviously recruiters, and each
was read once through the collector's own rules. Recruiters, clinics and restaurants were left out by
hand, and so were three employers whose adverts apply on a Workday or Oracle board.

- **Eight employers added**, eight roles on the day: Vattenfall, Saab, Toyota
  Material Handling Europe, HMS Networks, Heimstaden, Anticimex, Alleima, Svea Bank.
- **"Business Controller" is now read** as the planning and analysis seat it is in Nordic,
  Dutch and German companies. Project, plant and accounting controllers are not.
- **Three boards parked after answering 404**: CB Insights (its careers address too), F. Schumacher and Branch Metrics
  (both moved to Rippling, which is not read).
- **No early-career role** came from this batch. Of the paused employers searched by name,
  only Accenture advertised there, with one general call for consultants.
