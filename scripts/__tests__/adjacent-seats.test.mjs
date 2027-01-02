/**
 * Experienced seats beside the desk (lib/adjacent-seats.mjs), and what the
 * collector does with them. Every title below is a real one, read from the
 * live boards on 26 December 2026.
 */
import { classifyAdjacentSeat, isFinanceOrDealSeat, readsAdjacent } from '../../lib/adjacent-seats.mjs';
import { ADJACENT_PER_COMPANY_CEILING, capFirmExperienced, isExperiencedRow, settlePool, toExperiencedOpportunity, toOpportunity } from '../sync-ats.mjs';

let passed = 0;
let failed = 0;
function eq(name, got, want) {
  if (JSON.stringify(got) === JSON.stringify(want)) {
    passed += 1;
    return;
  }
  failed += 1;
  console.log(`FAIL  ${name}\n        got  ${JSON.stringify(got)}\n        want ${JSON.stringify(want)}`);
}
// A company read for its finance and deal seats alone (27 December 2026).
{
  const AXLE = { firm: 'Axle', ats: 'greenhouse', token: 'axle', tier: 'Enterprise Tech', experiencedSeats: 'finance' };
  const row = (title, firm = AXLE) => toExperiencedOpportunity({ id: '1', title, location: 'London', url: 'https://example.com/1' }, firm)?.vertical ?? null;
  for (const [t, v] of [
    ['Corporate Development Senior Analyst', 'Corporate Development'],
    ['Manager, Corporate FP&A', 'Finance & Accounting'],
    ['Treasury Analyst', 'Finance & Accounting'],
    ['Capital Markets Associate', 'Finance & Accounting'],
    ['Senior Business Controller', 'Finance & Accounting'],
    ['Senior Treasury Specialist', 'Finance & Accounting'],
    ['Financial Risk Analyst', 'Finance & Accounting'],
  ]) eq(`finance only, kept: ${t}`, row(t), v);
  for (const t of ['Senior Accountant', 'Tax Manager', 'Internal Audit Manager', 'Senior Product Manager', 'Strategy & Operations Manager', 'Project Controller', 'Plant Controller', 'Accounting Controller', 'Controller', 'Head of Business Controlling'])
    eq(`finance only, left out: ${t}`, row(t), null);
  eq('without the setting the product manager is read', row('Senior Product Manager', { ...AXLE, experiencedSeats: undefined }), 'Product Management');
  eq('a renamed board keeps the ids its roles had', [
    toExperiencedOpportunity({ id: '1', title: 'Treasury Analyst', location: 'London', url: 'https://example.com/1' }, { ...AXLE, token: 'renamed', idToken: 'axle' })?.id,
    row('Treasury Analyst', { ...AXLE, token: 'renamed' }),
  ], ['greenhouse-axle-1', 'Finance & Accounting']);
  eq('no seat is no finance seat', isFinanceOrDealSeat('Treasury Analyst', null), false);
}
const area = (title, tier) => classifyAdjacentSeat(title, { tier })?.vertical ?? null;

for (const [tier, title, want] of [
  ['Enterprise Tech', 'Senior Associate, Corporate Development', 'Corporate Development'],
  ['Fintech', 'Corporate Development Lead', 'Corporate Development'],
  ['AI Lab', 'Strategic Finance, Research', 'Finance & Accounting'],
  ['Fintech', 'Financial Planning and Analysis (FP&A) Analyst', 'Finance & Accounting'],
  ['Fintech', 'Treasury Manager', 'Finance & Accounting'],
  ['Fintech', 'Manager, Capital Markets', 'Finance & Accounting'],
  ['Big Tech', 'Senior Product Manager, Ads Ranking', 'Product Management'],
  ['Enterprise Tech', 'Strategy & Operations Manager, EMEA Growth & Engagement', 'Operations'],
  ['Fintech', 'Senior Credit Risk Analyst', 'Risk'],
  ['Fintech', 'KYC Officer', 'Compliance & Legal'],
  ['Consulting', 'Management Consulting, Manager', 'Consulting'],
  ['Independent Advisory', 'Automotive & Industrials - Senior Vice President', 'Consulting'],
  ['Independent Advisory', 'Management Berater:in - Healthcare & Life Sciences', 'Consulting'],
  ['Consulting', 'Associate, MBA - Corporate Finance', 'Consulting'],
  ['Consulting', 'Associate - Financial Due Diligence', 'Consulting'],
  ['Research & Ratings', 'Funds Ratings - Associate / Associate Director (Dublin)', 'Research & Ratings'],
  ['Research & Ratings', 'Refining Analyst', 'Research & Ratings'],
  ['Research & Ratings', 'Economist - Macro Forecasting', 'Research & Ratings'],
  ['Research & Ratings', 'Equity Research Analyst', 'Equity Research'],
  ['Growth Equity', 'Senior Associate, Growth Investing', 'Venture Capital'],
  ['Mid-Market', 'Associate, Private Debt', 'Private Credit'],
  ['Mid-Market', 'Investment Associate', 'Private Equity'],
  ['Asset Manager', 'Infrastructure Credit Associate', 'Private Credit'],
  ['Asset Manager', 'Associate, PE Secondaries Investment', 'Asset Management'],
  ['Asset Manager', 'Senior Analyst, Operational Due Diligence', 'Finance & Accounting'],
  ['Multi-Manager', 'Compliance Associate, Trading Compliance', 'Compliance & Legal'],
]) eq(`${tier}: ${title}`, area(title, tier), want);

for (const [tier, title] of [
  // Sales, delivery and support work that carries a seat's words.
  ['Fintech', 'Account Executive, Product - Issuing & Treasury (Grower)'],
  ['Enterprise Tech', 'Solution Consultant'],
  ['Enterprise Tech', 'Warehouse Associate II (Forklift Operator)'],
  ['AI Lab', 'IT Systems Engineer, M&A'],
  ['Enterprise Tech', 'Senior Accountant, M&A Accounting, Payroll'],
  ['Big Tech', 'Product Marketing Manager'],
  ['Enterprise Tech', 'Senior Software Engineer'],
  ['Consulting', 'Senior Consultant - Murex/Capital Markets'],
  ['Consulting', 'Temenos Configuration Specialist - Credit / Lending'],
  ['Independent Advisory', 'eDiscovery | Consultant, Project Manager'],
  ['Research & Ratings', 'Senior Data Analyst – Revenue Intelligence'],
  ['Research & Ratings', 'Associate Director, Investor Coverage - Funds'],
  ['Research & Ratings', 'Market Research Associate'],
  ['Fintech', 'AI Product Operator, Compliance (Night Shift )'],
  ['Middle Market', 'Engenheiro de Software Sênior - Credit Risk'],
  // A bench scientist, not an investor.
  ['Growth Equity', 'Senior Research Associate, In Vivo Pharmacology'],
  // A portfolio company's job on a venture firm's board.
  ['Growth Equity', 'Product Manager (Portfolio Company Role)'],
  // Too senior.
  ['Enterprise Tech', 'Corporate Development Director'],
  ['Enterprise Tech', 'Head of M&A'],
  ['Consulting', 'Managing Principal (Director) - Financial Crime Transform'],
  // Early career, which the other path reads.
  ['Fintech', 'Strategic Finance Intern'],
  ['Consulting', 'Associate, Client Service, Korean/English Speaker, 2027'],
  ['Enterprise Tech', 'Junior Product Manager'],
  // Tiers this file does not read.
  ['Bulge Bracket', 'Compliance Officer'],
  ['Other', 'Finance Manager'],
]) eq(`refused, ${tier}: ${title}`, area(title, tier), null);

eq('operational risk is the second line, not the Risk area', area('Operational Risk Manager', 'Trading Tech'), null);
eq('an empty title', classifyAdjacentSeat('', { tier: 'Fintech' }), null);
eq('no tier', classifyAdjacentSeat('Finance Manager'), null);
eq('the largest banks are not read here', readsAdjacent('Bulge Bracket'), false);

/* ------------------------------ the collector ------------------------------ */

const firm = { firm: 'Example Pay', ats: 'greenhouse', token: 'examplepay', tier: 'Fintech' };
const LAB = { firm: 'Example Lab', ats: 'greenhouse', token: 'examplelab', tier: 'AI Lab' };
const job = (id, title, city = 'New York, NY') => ({ id: String(id), title, location: city, url: `https://boards.greenhouse.io/x/jobs/${id}` });

const corp = toExperiencedOpportunity(job(1, 'Corporate Development Manager'), firm);
eq('a row is lateral, experienced and in its own area', [corp.programmeType, corp.level, corp.vertical], ['Lateral / Experienced', 'Experienced', 'Corporate Development']);
eq('and stays out of every early-career count', isExperiencedRow(corp), true);
eq('the early-career path does not take it too', toOpportunity(job(1, 'Corporate Development Manager'), firm), null);

const many = [corp];
for (let i = 0; i < 40; i += 1) many.push(toExperiencedOpportunity(job(100 + i, 'Senior Product Manager', `City ${i}`), firm));
const kept = capFirmExperienced(many, firm);
eq('one company is capped', kept.rows.length, ADJACENT_PER_COMPANY_CEILING);
eq('its one corporate development seat survives forty product managers', kept.rows.some((o) => o.vertical === 'Corporate Development'), true);
eq('no internal field reaches the feed', kept.rows.some((o) => '_adjacent' in o || '_seniority' in o), false);

const lab = [];
for (let i = 0; i < 20; i += 1) lab.push(toExperiencedOpportunity(job(200 + i, 'Research Engineer, Pretraining', `City ${i}`), LAB));
const before = capFirmExperienced(lab, LAB).rows.length;
lab.push(toExperiencedOpportunity(job(300, 'Strategic Finance Manager'), LAB));
eq('a lab keeps its researchers and gains the seat', capFirmExperienced(lab, LAB).rows.length, before + 1);

/* ------------------------- advising the family (27 December) ------------------------ */

for (const t of ['Associate, Client Advisory', 'Vice President, Client Advisory', 'Client Advisory Team Analyst', 'Associate Wealth Advisor, UHNW']) eq(`a wealth manager's own seat: ${t}`, area(t, 'Asset Manager'), 'Wealth Management');
eq('a family office inside a growth fund', area('Senior Associate, Family Office Advisory (New York and San Francisco)', 'Growth Equity'), 'Wealth Management');
for (const t of ['Senior Wealth Advisor (Orange County)', 'Financial Planner (Austin, TX)', 'Partner, Senior Wealth Advisor', 'Wealth Channel Marketing, Associate', 'Business Development Senior Analyst - Wealth Client Services', 'Associate, Wealth Management Operations']) eq(`not one: ${t}`, area(t, 'Asset Manager'), null);
for (const t of ['Vice President, Investments', 'Direct Investments Associate', 'Investment Strategist', 'Associate, Manager Research']) eq(`choosing investments: ${t}`, area(t, 'Asset Manager'), 'Asset Management');
for (const t of ['Family Office Associate', 'Senior Associate, Multi-Family Office']) eq(`the family office itself: ${t}`, area(t, 'Asset Manager'), 'Wealth Management');
for (const t of ['Associate, Investments Operations', 'Family Office Accounting Associate', 'Alternative Investments Product Associate']) eq(`beside it: ${t}`, area(t, 'Asset Manager'), null);
for (const t of ['Associate Financial Advisor, Retail Banking', 'Wealth Management Associate, Insurance Sales', 'Associate Financial Planner - Annuities', 'Wealth Management Relationship Manager, Vice President', 'Wealth Management Associate, Mortgage Lending', 'Associate Financial Advisor, Branch', 'Wealth Management Sales Associate']) eq(`selling to the public: ${t}`, area(t, 'Asset Manager'), null);
eq('a bank is read by its own rules', area('Associate, Client Advisory', 'Bulge Bracket'), null);
eq('and a technology company has none', area('Associate, Client Advisory', 'Enterprise Tech'), null);

/* --------------------------------- the pool -------------------------------- */

let running = 0;
let peak = 0;
const started = [];
const results = await settlePool([1, 2, 3, 4, 5, 6], 2, async (n) => {
  started.push(n);
  running += 1;
  peak = Math.max(peak, running);
  await new Promise((r) => setTimeout(r, n === 6 ? 20 : 2));
  running -= 1;
  if (n === 3) throw new Error('no answer');
  return n * 10;
}, (n) => (n === 6 ? 0 : 1));
eq('results come back in the order given', results.map((r) => r.value ?? r.reason.message), [10, 20, 'no answer', 40, 50, 60]);
eq('a failure settles rather than ending the run', results[2].status, 'rejected');
eq('never more than the pool at once', peak, 2);
eq('the slow one starts first', started[0], 6);

// The grade between associate and principal outside the United States, and one posting for several seats.
for (const t of ['Investment Manager', 'Associate / Investment Manager', 'Investment Associates/Senior Associates', 'Senior Associate - Investment Execution']) eq(`an investing seat: ${t}`, area(t, 'Asset Manager'), 'Asset Management');
eq('at a mid-market firm it is private equity', area('Investment Manager', 'Mid-Market'), 'Private Equity');
for (const t of ['Investment Manager Relations', 'Investment Manager Research Operations', 'Trainee Investment Manager', 'Head of Investment Managers']) eq(`not one: ${t}`, area(t, 'Asset Manager'), area('Office Manager', 'Asset Manager'));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
