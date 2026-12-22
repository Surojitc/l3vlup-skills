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
