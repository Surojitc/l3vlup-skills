/**
 * Early-career titles the collector used to refuse (A0), and the titles that
 * must stay refused while they are recovered.
 *
 *   node scripts/__tests__/early-career-recovery.test.mjs
 *
 * Every title here is real: read from the boards the collector reads, on 12
 * October 2026. The negatives matter as much as the positives. Each recovery
 * rule needs two signals (a level word and a seat, or a class year and a
 * campus word), and each negative below is a title that carries one of the
 * two and must not be promoted on it.
 */
import { isEarlyCareer, toExperiencedOpportunity, toOpportunity } from '../sync-ats.mjs';

let pass = 0;
let fail = 0;
const check = (title, want, why) => {
  const got = isEarlyCareer(title);
  const ok = got === want;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${want ? 'early ' : 'refuse'}  ${title}${why ? `  (${why})` : ''}${ok ? '' : `\n        got ${got}`}`);
  ok ? pass++ : fail++;
};

// ── Spelling: US "Program", plural "Insights" and "Careers" ───────────────────
check('2027 Commercial Real Estate Full-Time Analyst Program', true, 'US spelling');
check('2027 Commercial & Investment Bank Global Payments Full Time Analyst Program', true);
check('2027 Spring Insights: Analyse & Trade at JPMorganChase – London', true, 'plural');
check('2027 Spring Insights: Engineer & Innovate at JPMorganChase – Glasgow', true);
check('C++ Software Engineer, Early Careers', true, 'plural');
check('Graduate Program - Markets', true, 'US spelling, strong token');
// The UK spellings keep working.
check('Graduate Analyst Programme', true);
check('Spring Week - Investment Banking', true);

// ── Stated level ──────────────────────────────────────────────────────────────
check('Software Engineer (Entry-Level) - C++', true);
check('Software Engineer (Entry-Level) - Python', true);
check('Investment Accounting Associate (Entry-Level)', true);

// ── Junior, in front of a quant or trading seat ───────────────────────────────
check('Junior Quant Researcher', true);
check('Junior Quantitative Researcher - Deep Learning (Time Series)', true);
check('Junior Quant Developer', true);
check('Junior Quantitative Developer & Strategist', true);
check('Junior Quantitative Trader - APAC Delta One', true);
check('Junior Discretionary Trader', true);
check('Junior Execution Trader - Equity', true);
check('Junior Quant - MBS', true);
// Junior on its own is not a seat.
check('Junior Executive Assistant', false, 'junior, not a desk seat');
check('Junior Desktop Support Analyst', false, 'junior IT support');
check('Junior Platform Specialist', false);
check('CPS Learning Admin Junior Specialist', false);
check('(Junior) Financial Expert voor de regio Leuven', false);
check('Junior Project Manager / Business Analyst', false, 'manager, no strong token');
check('AI Engineer (Junior/Senior)', false, 'senior wins');
check('Investment Banking - TMT Equity Capital Markets - Senior Vice President/Junior Executive Director', false);
check('Junior Risk Manager', false, 'a manager; left for a decision, not promoted here');

// ── A class year beside a campus word ─────────────────────────────────────────
check('Quantitative Portfolio Analyst – 2026 Grad', true);
check('2027 Trading Analyst', true);
check('2027 Business Development Analyst - US Wealth', true);
check('2027 Full-Time Analyst, Valuations & Opinions Group', true);
check('2027 Data & AI - Full Time Analyst - London, Glasgow', true);
check('Working in Technology (WiT) Software Engineering - Summer 2027', true);
check('Working in Technology (WiT) Data Science - Summer 2027', true);
check('2027 Software Engineer Program - Full-time - Dublin', true);
check('2027 Sydney Traineeship Program', true);
check('2027 Chase Digital Development Programme – Full-time Analyst (London)', true);
// A year alone is not a campus seat.
check('Connect with us at ICLR 2026!', false, 'event, year only');
check('ISCA 2026', false);
check('LON - 2026 - Office Assistant', false);
check('Fast Track to Investment Banking - Fall 2026 Event', false);
check('Prosperity 2026 - Role Interest Form', false);
check('2026 Women in Finance Workshop', false);
check('NEW26RL - Account Specialist I - December 11, 2026', false);
check('Private Client Banker - Knightsville - Summerville, SC', false, 'Summerville is not summer');
check('Senior Home Lending Advisor, Summerville, SC', false);
// A year and a campus word, for experienced people.
check('2027 Full-Time Associate (FDD/TAS Experience Required)', false, 'experience required');
check('Point72 Academy 2026 Investment Analyst Program for Experienced Professionals – Hong Kong', false, 'for experienced professionals');
check('Point72 Academy 2026-2027 Investment Analyst Program for Experienced Professionals - US', false);
check('Senior Analyst - 2026 Budget Cycle', false, 'senior wins');

// ── MBA: the summer associate is early career; the full-time hire is not ──────
check('2027 Asset & Wealth Management U.S. Private Bank MBA Summer Associate Program', true);
check('MBA, Investment Banking Summer Associate - Summer 2027', true);
check('2027 Investment Banking Full-Time MBA Associate', false, 'post-MBA hire stays experienced');
check('Private Equity Senior Associate (Post-MBA)', false);

// ── Unchanged: titles that were already early career stay so ──────────────────
for (const t of ['Investment Banking Summer Analyst Intern 2027', 'Software Engineer, New Grad', 'Associate Product Manager - New Grad', 'Quantitative Research Intern', 'Industrial Placement - Technology']) {
  check(t, true, 'unchanged');
}
// …and experienced titles stay refused.
for (const t of ['Software Engineer - Risk Technology', 'Quantitative Researcher - Systematic Credit', 'Investment Banking Associate - Technology', 'Cubist Portfolio Manager']) {
  check(t, false, 'experienced, unchanged');
}

// ── The two paths stay disjoint ───────────────────────────────────────────────
// A recovered title is never also an experienced row: the experienced path
// reads only what the early-career path refused.
{
  const firm = { firm: 'Squarepoint Capital', ats: 'greenhouse', token: 'squarepointcapital', tier: 'Multi-Manager' };
  const job = { id: '1', title: 'Junior Quant Researcher', location: 'London', url: 'https://example.invalid/1' };
  const ok = toExperiencedOpportunity(job, firm) === null;
  console.log(`${ok ? 'PASS' : 'FAIL'}  a recovered title is not also an experienced row`);
  ok ? pass++ : fail++;
}

// ── Insight programmes without "spring" (17 November 2026) ──────────────────
// Real titles from docs/tracker-expansion-2026-10.md, refused until now.
check('General Trading & Technology Insight Programme - 2027', true, 'GSA Capital');
check('Women in Trading & Technology Insight Programme - 2027', true, 'GSA Capital');
check('AQR MBA Discovery - Early Engagement Program', true, 'AQR');
check('Investment Banking Insight Day 2027 - London', true);
check('Markets Discovery Week (First-Year Students)', true);
check('Asset Management Taster Day', true);
// A word about insight is not a programme.
check('Customer Insights Analyst', false, 'a job, not a programme');
check('Market Insights Associate', false);
check('Head of Data Insights', false, 'senior');
check('Insights Program Manager', false, 'a manager');
check('Market Insights Events Coordinator', false, 'events are not admitted on this word');
check('Software Engineer, Insight Partners Portfolio Support', false, 'a firm name');
check('Discovery Platform Engineer', false);

// ── Campus programmes known only by the firm's own name (22 December 2026) ───
// Real titles, live on the firms' boards and refused until now.
check('Discover DRW - London', true, 'DRW');
check('Discover DRW Trading - Singapore', true, 'DRW');
check('FutureFocus: Quants 2027', true, 'Optiver');
check('Early Careers Program 2027 🚀', true, 'Blockchain.com');
check('QuantFocus: Performance Research (2027)', true, 'Optiver');
check('Career Kickstarter: Women in Tech 2027', true, 'Optiver');
check('Trading Sneak Peek Program: August 2027', true, 'Akuna Capital');
check('QT Connect 2027 - EU/UK', true, 'Five Rings');
check('2027 Launchpad Quant Trading Program', true, 'IMC Trading');
check('Placement, Client Service, 2027', true, 'AlphaSights');
// The ordinary words in those names admit nothing alone.
check('Discover Card Operations Analyst', false);
check('Connect Platform Engineer', false);
check('Product Focus Lead', false, 'senior');
check('Launchpad Program Manager', false, 'a manager');
check('Placement Officer', false);
for (const [title, vertical, type] of [
  ['Discover DRW - London', 'Quant', 'Insight Program'],
  ['Discover DRW Technology', 'Software Engineering', 'Insight Program'],
  ['Discover DRW Trading', 'Sales & Trading', 'Insight Program'],
  ['FutureFocus: Quants 2027', 'Quant', 'Insight Program'],
  ['FutureFocus: Tech 2027', 'Software Engineering', 'Insight Program'],
  ['QT Connect 2027 - US', 'Quant', 'Insight Program'],
]) {
  const row = toOpportunity(
    { id: '1', title, location: 'London', url: 'https://example.invalid/1' },
    { firm: 'DRW', ats: 'greenhouse', token: 'drweng', tier: 'Trading Tech' },
  );
  const ok = row?.vertical === vertical && row?.programmeType === type;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${title} is ${type}, ${vertical}${ok ? '' : ` (got ${row?.programmeType}, ${row?.vertical})`}`);
  ok ? pass++ : fail++;
}

// ── 23 December 2026: the same seats under their local names, read off live boards ──
for (const t of [
  'Stagiair Private Equity June 2027', 'Praktikum im Consulting - Risk Advisory (m/w/d)', 'DSP Engineer - Werkstudent',
  "Transaction Services & Restructuring - Stagiaire de fin d'études", 'Estágio Regular em Capital Privado', 'Estagiário Jurídico | Corretora',
  'Stage - Strategy & Operations (x/f/m) - mars 2027', 'Financial Planning and Analysis (FP&A) - Trainee (12 months)',
  'Algorithm Developer (Quant Research & Trading) – 2027 PhDs', 'Associate, PhD - Finance Focus (2027)', 'Quantitative Trader/Researcher - 2027',
]) check(t, true, 'local name or PhD class year');
for (const t of [
  'Early Stage Investor', 'Growth Stage Partnerships', 'Stage Manager', 'Quantitative Researcher (PhD)', 'Quantitative Researcher',
  'Praktikumsbetreuer', 'Senior Quantitative Researcher - 2027', 'PhD Sourcing Specialist',
]) check(t, false, 'no signal, or only one');
for (const t of ['Spontaneous application - temporary roles (internships/apprenticeships)', '2027 EU Campus Programme Talent Community', '2027 US Chess Academy Interest Form']) {
  const row = toOpportunity({ id: '1', title: t, location: 'Paris', url: 'https://example.invalid/1' }, { firm: 'X', ats: 'greenhouse', token: 'x', tier: 'Asset Manager' });
  console.log(`${row ? 'FAIL' : 'PASS'}  not a posting: ${t}`);
  row ? fail++ : pass++;
}
{
  const row = toOpportunity({ id: '1', title: 'Stagiair Private Equity June 2027', location: 'Nederland', url: 'https://example.invalid/1' }, { firm: 'Egeria', ats: 'recruitee', token: 'egeria', tier: 'Mid-Market' });
  const ok = row?.region === 'Europe' && row?.vertical === 'Private Equity' && row?.level === 'Internship';
  console.log(`${ok ? 'PASS' : 'FAIL'}  a Dutch buyout internship is a European private equity internship`);
  ok ? pass++ : fail++;
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
