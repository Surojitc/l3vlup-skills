/**
 * Programme-type inference, exercised against the title patterns US banks
 * actually use for sophomore and diversity insight programmes.
 *
 * The negatives matter more than the positives: nearly every one of these
 * titles also contains "program" or "intern", so a loose pattern would file
 * ordinary summer internships as insight programmes and quietly corrupt the
 * tracker's biggest category.
 */
import { inferProgrammeAndLevel } from '../sync-ats.mjs';

const cases = [
  ['Sophomore Insight Program - Investment Banking', 'Insight Program'],
  ['2027 Freshman Discovery Program', 'Insight Program'],
  ['Early Insights Program, Global Markets', 'Insight Program'],
  ['Women in Finance Immersion Program', 'Insight Program'],
  ['Explore Program – Sales & Trading', 'Insight Program'],
  ['First-Year Analyst Insight Series', 'Insight Program'],
  ['Spring Week - Investment Banking', 'Spring Week'],
  ['Spring Insight Week 2027', 'Spring Week'],
  ['Discover DRW - London', 'Insight Program'],
  ['FutureFocus: Quants 2027', 'Insight Program'],
  ['Placement, Client Service, 2027', 'Summer Internship'],
  // Must NOT be swallowed by the insight branch:
  ['Investment Banking Summer Analyst Intern 2027', 'Summer Internship'],
  ['Quantitative Research Intern', 'Summer Internship'],
  ['Software Engineer Co-op', 'Summer Internship'],
  ['Graduate Analyst Programme', 'Graduate Programme'],
  ['Investment Banking Analyst', 'Graduate Programme'],
  // Summer seats are internships whether or not the title says "intern".
  ['Banking - Corporate Banking, Summer Analyst, Hong Kong – APAC, 2027', 'Summer Internship'],
  ['2027 Asset & Wealth Management U.S. Private Bank MBA Summer Associate Program', 'Summer Internship'],
  ['MBA, Investment Banking Summer Associate - Summer 2027', 'Summer Internship'],
  ['Working in Technology (WiT) Software Engineering - Summer 2027', 'Summer Internship'],
  // …and nothing else is: not a full-time hire, a town, or a season with no class year.
  ['2027 Investment Banking Full-Time MBA Associate', 'Graduate Programme'],
  ['2027 Commercial Real Estate Full-Time Analyst Program', 'Graduate Programme'],
  ['Private Client Banker - Summerville, SC', 'Graduate Programme'],
  ['2027 Spring Insights: Analyse & Trade at JPMorganChase – London', 'Spring Week'],
  // "Internal" and "International" are not internships.
  ['2027 Internal Audit Analyst Program - Full Time Analyst Opportunity', 'Graduate Programme'],
  ['International Private Bank Analyst Program', 'Graduate Programme'],
  ['Summer Internships 2027 - Markets', 'Summer Internship'],
  ['Technology Interns', 'Summer Internship'],
];

let pass = 0, fail = 0;
for (const [title, want] of cases) {
  const got = inferProgrammeAndLevel(title).programmeType;
  const ok = got === want;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${title}\n        -> ${got}${ok ? '' : `  (want ${want})`}`);
  ok ? pass++ : fail++;
}
console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
