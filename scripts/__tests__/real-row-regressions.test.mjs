/**
 * Rows the published feed got wrong on 22 December 2026, each as it was read.
 *
 * Every case here is a title, location or record taken from
 * data/opportunities.auto.json (generatedAt 2026-12-22T14:33:12Z) or from the
 * employer's own feed on 23 December, with the reading the feed published and
 * the reading it should have had. Found by the December 2026 tracker audit
 * (L3vlup docs/reset-programme-2026-12/04-tracker-data-quality.md), which read
 * 245 rows across every vertical and measured each pattern over all 2,895.
 *
 *   1. Jane Street states the level in `availability`; all 65 of its rows were
 *      published as Graduate, 41 of them summer internships.
 *   2. A firm's own graduate grade (`campusTitle`) confirmed "Associate,
 *      Experienced Hire" as early career.
 *   3. Staff who run campus hiring ("Campus Recruiter", "Intern Program
 *      Manager") were admitted on the word campus or intern.
 *   4. An internship named in German or French ("Werkstudent", "Praktikum",
 *      "Stagiaire") was filed as a graduate programme.
 *   5. "Summer 2027 Graduates" and a graduation window were read as a summer
 *      internship.
 *   6. Places the region table did not know fell through to US (Nicosia,
 *      "Zürich, CH", Trento, Ramat Gan), and a board whose location column is
 *      the working pattern ("In-Office") put London and Lisbon roles in the US.
 *   7. Assurance is audit: nine rows sat in Other and two in Software
 *      Engineering.
 *   8. SuccessFactors: "Chicago, IL, US" was spelled "Chicago, Israel".
 *   9. "Apply by January 3rd", a deadline with no year, was not read.
 */
import { inferProgrammeAndLevel, inferRegion, inferVertical, isEarlyCareer, toOpportunity, campusTitleConfirms } from '../sync-ats.mjs';
import { janeStreetToJob, programmeForAvailability } from '../../lib/janestreet.mjs';
import { spellCountry } from '../../lib/successfactors.mjs';

let pass = 0, fail = 0;
const eq = (name, got, want) => {
  const ok = got === want;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `   got ${JSON.stringify(got)} want ${JSON.stringify(want)}`}`);
  ok ? pass++ : fail++;
};

/* 1. Jane Street: the level is in `availability`, not the title. */
const JS = { firm: 'Jane Street', ats: 'janestreet', tier: 'Prop Trading' };
const intern = toOpportunity(janeStreetToJob({ id: 8632723002, position: 'Cybersecurity Engineer', availability: 'Summer Internship', city: 'NYC' }), JS);
const grad = toOpportunity(janeStreetToJob({ id: 8613910002, position: 'Cybersecurity Engineer', availability: 'Full-Time: New Grad', city: 'NYC' }), JS);
eq('Jane Street summer internship is an Internship', intern?.level, 'Internship');
eq('Jane Street summer internship is a Summer Internship', intern?.programmeType, 'Summer Internship');
eq('Jane Street new grad stays Graduate', grad?.level, 'Graduate');
eq('Jane Street new grad stays a Graduate Programme', grad?.programmeType, 'Graduate Programme');
eq('the id, and so the tracker URL, does not move', intern?.id, 'janestreet-jane-street-8632723002');
eq('a co-op is an internship', programmeForAvailability('Winter Co-Op')?.level, 'Internship');
eq('an availability that names no level decides nothing', programmeForAvailability('Full-Time'), null);

/* 2. A campus grade never confirms a title that says it is for experienced hires. */
const BCG_GRADE = '^(visiting )?associates?\\b(?!.*\\b(director|manager|partner)\\b)';
eq('BCG Associate is the graduate grade', campusTitleConfirms('Associate, United Kingdom', BCG_GRADE), true);
eq('BCG experienced-hire Associate is not', campusTitleConfirms('Associate, Experienced Hire, United States', BCG_GRADE), false);
eq('nor its bilingual twin', campusTitleConfirms('Associate, Experienced Hire, Canada I Analyste, Candidature expérimentée, Canada', BCG_GRADE), false);
eq('no pattern confirms nothing', campusTitleConfirms('Associate, United Kingdom', undefined), false);

/* 3. Staff who run campus hiring are not campus hires. */
for (const title of [
  'Campus Recruiting Associate - Commercial & Investment Bank Risk', // JPMorgan Chase
  'Campus Recruiter', // Qube Research & Technologies
  'Campus Recruitment Specialist', // Squarepoint Capital
  'Campus Recruiting Coordinator (Maternity Cover)', // William Blair
  'Campus Talent Associate', // Bridgewater Associates
  'Specialist, Campus Recruiter - Talent Acquisition', // BNY
  'Coordinator, Campus Recruitment', // AlphaSights
  'Talent Scout, Campus Recruiting', // Clearview Healthcare Partners
  'Intern Program Manager (12 month contract)', // Cloudflare
  'Sr. Associate - Students & Grads - Early Internship Program Manager', // Capital One
  'Sr. Associate- Students and Grads Analyst Program - Talent Development', // Capital One
]) eq(`refused: ${title}`, isEarlyCareer(title), false);
eq('kept: Linux Graphics Virtualization (SR-IOV) Intern', isEarlyCareer('Linux Graphics Virtualization (SR-IOV) Intern'), true); // Intel: SR is not "senior"
eq('kept: Werkstudent*in Talent Acquisition (m/w/d) Schwerpunkt Campus Recruitment', isEarlyCareer('Werkstudent*in Talent Acquisition (m/w/d) Schwerpunkt Campus Recruitment'), true); // AlphaSights: a working student
for (const title of [
  'Campus Recruiting – 2028 Investment Banking Summer Analyst – Boston, MA', // Piper Sandler's prefix on a real seat
  '2027 Campus Recruiting - Investment Banking Summer Associate - Chicago',
  '2027 Human Resources Summer Analyst Program – New York, Campus Recruiting', // Jefferies: an HR internship
  'Recruiting Intern Chile', // BCG: an internship in recruiting
  'Talent Acquisition Intern', // Guidepoint
  'International Campus Recruiting & Events Intern', // BCG
  'Associate Product Manager Intern', // Coinbase
  'Product Manager Intern (2027) - London, UK', // Cloudflare
  '2027 Technical Program Manager Intern', // Anduril
  '2027 Early Career Technical Program Manager', // Anduril
]) eq(`kept: ${title}`, isEarlyCareer(title), true);

/* 4. An internship in German or French is an internship. */
for (const title of [
  'Werkstudent (all genders) Marketing & Operations', // Roland Berger
  'Werkstudent*in Talent Acquisition (m/w/d) Schwerpunkt Campus Recruitment', // AlphaSights
  'Praktikum Corporate Tax Zürich (Graduate)', // EY
  'Praktikant/-in Corporate Tax in Luzern oder Zug (Graduate)', // EY
  'Stagiaire Consultant(e) (F/H) - 2027', // Roland Berger
  'Stage – Private Equity Investment Analyst – FAPI – Janvier / Mars 2027', // Rothschild & Co
  'Stage 2A Polytechnique - Consultant(e) Stagiaire (F/H) - 2027', // Roland Berger
]) eq(`internship: ${title}`, inferProgrammeAndLevel(title).level, 'Internship');
eq('"Late Stage Investor, New Grad" is not a French internship', inferProgrammeAndLevel('Late Stage Investor, New Grad').level, 'Graduate');
eq('"Early-Stage Analyst Programme" neither', inferProgrammeAndLevel('Early-Stage Analyst Programme').level, 'Graduate');

/* 5. A graduating class is not a summer internship. */
eq('Datadog: Summer 2027 Graduates', inferProgrammeAndLevel('Sales Development Representative - Summer 2027 Graduates (Denver)').level, 'Graduate');
eq('DoorDash: a graduation window', inferProgrammeAndLevel('Software Engineer I, Entry-Level (Graduation Date: Fall 2026-Summer 2027) - US').level, 'Graduate');
eq('a seat named for a summer is still an internship', inferProgrammeAndLevel('Data Science - Summer 2027').level, 'Internship');
eq('and a summer analyst', inferProgrammeAndLevel('2027 Graduate Summer Analyst - Markets').level, 'Internship');
eq('and a graduate student intern', inferProgrammeAndLevel('Graduate Student Intern - Summer 2027').level, 'Internship');

/* 6. Regions. */
eq('Nicosia is Europe', inferRegion('Nicosia, Cyprus, Cyprus'), 'Europe');
eq('Zürich with its umlaut is Europe', inferRegion('Zürich, CH'), 'Europe');
eq('Trento is Europe', inferRegion('Trento'), 'Europe');
eq('Reykjavík with its accent is Europe', inferRegion('Reykjavík'), 'Europe');
eq('Ramat Gan is Middle East', inferRegion('Ramat Gan'), 'Middle East');
eq('GIFT City is Asia', inferRegion('Gift City'), 'Asia');
eq('Woking is UK', inferRegion('Woking'), 'UK');
const CF = { firm: 'Cloudflare', ats: 'greenhouse', token: 'cloudflare', tier: 'Enterprise Tech' };
const lisbon = toOpportunity({ id: '1', title: 'Product Manager Intern (2027) - Lisbon, PT', location: 'In-Office', url: 'u' }, CF);
const london = toOpportunity({ id: '2', title: 'Software Engineer Intern (2027) - London, UK', location: 'In-Office', url: 'u' }, CF);
const austin = toOpportunity({ id: '3', title: 'Software Engineer Intern (2027) - Austin, TX', location: 'Hybrid', url: 'u' }, CF);
const nowhere = toOpportunity({ id: '4', title: 'Software Engineer Intern (2027)', location: 'In-Office', url: 'u' }, CF);
eq('a working pattern is not a place: the title places Lisbon', lisbon?.region, 'Europe');
eq('and London', london?.region, 'UK');
eq('and Austin', austin?.region, 'US');
eq('the location text is the board\'s own, unchanged', lisbon?.location, 'In-Office');
eq('no place anywhere keeps the fallback', nowhere?.region, 'US');
const real = toOpportunity({ id: '5', title: 'Software Engineer Intern - London', location: 'New York, NY', url: 'u' }, CF);
eq('a location that is a place is never overruled by the title', real?.region, 'US');
const fremont = toOpportunity({ id: '6', title: 'Manufacturing Engineer Intern', location: 'Fremont', url: 'u' }, CF);
eq('a town the table does not know is still a place ("turin" is inside Manufacturing)', fremont?.region, 'US');
const inside = toOpportunity({ id: '7', title: 'Manufacturing Engineer Intern', location: 'In-Office', url: 'u' }, CF);
eq('and a place inside a word is not a place', inside?.region, 'US');
const prague = toOpportunity({ id: '8', title: 'Consulting Internship (Prague, Czech Republic)', location: '', url: 'u' }, { firm: 'Accenture', ats: 'workday', tier: 'Consulting' });
eq('a blank location: the title places Prague', prague?.region, 'Europe');

/* 7. Assurance is audit. */
eq('BDO Assurance Intern', inferVertical('Assurance Intern - Winter 2028 (Raleigh)', { firm: 'BDO USA', tier: 'Other' }), 'Finance & Accounting');
eq('BDO Technology Risk Assurance', inferVertical('Assurance Associate, Technology Risk Assurance - Summer 2027 (Boston)', { firm: 'BDO USA', tier: 'Other' }), 'Finance & Accounting');
eq('EY Assurance graduate', inferVertical('Assurance Associate Graduate | Jersey, EY Channel Islands | FY28 (August 2027 start)', { firm: 'EY', tier: 'Consulting' }), 'Finance & Accounting');
eq('a team that assures standards is not audit', inferVertical('Summer Intern 2027 - Standards Assurance and Risk Monitoring', { firm: 'Manulife', tier: 'Other' }), 'Risk');
eq('nor is a company called Assurance', inferVertical('Internship Opportunities at Prudential Assurance Company Singapore (PACS)', { firm: 'Prudential plc', tier: 'Other' }), 'Other');
eq('quality assurance engineering is still engineering', inferVertical('Quality Assurance Engineer Intern', { firm: 'Stripe', tier: 'Fintech' }), 'Software Engineering');
eq('a tax consultant\'s LLM is a law degree', inferVertical('Tax - Tax Consultant - LLM - Summer 2027', { firm: 'Deloitte', tier: 'Consulting' }), 'Finance & Accounting');
eq('an LLM engineer is still AI', inferVertical('LLM Engineer Intern', { firm: 'Stripe', tier: 'Fintech' }), 'AI Engineering');
eq('and software QA is not audit', inferVertical('Software Quality Assurance Intern', { firm: 'Stripe', tier: 'Fintech' }) === 'Finance & Accounting', false);

/* 8. SuccessFactors: the country is the last part, never a state code before it. */
eq('Chicago, IL, US is not Israel', spellCountry('Chicago, IL, US'), 'Chicago, IL, United States');
eq('San Francisco, CA, US is not Canada', spellCountry('San Francisco, CA, US'), 'San Francisco, CA, United States');
eq('New York, NY, US', spellCountry('New York, NY, US'), 'New York, NY, United States');
eq('Dublin, IE is still Ireland', spellCountry('Dublin, IE'), 'Dublin, Ireland');
eq('London, GB', spellCountry('London, GB'), 'London, United Kingdom');
eq('a spelled country is left alone', spellCountry('Bogota, Colombia'), 'Bogota, Colombia');
eq('Chicago from the feed reads as US', inferRegion(spellCountry('Chicago, IL, US')), 'US');

/* 9. A deadline written without a year. William Blair, "2028 Investment Banking
 * Summer Analyst", read from its public board on 23 December 2026. */
const { extractDeadline } = await import('../../lib/deadline-extract.mjs');
const now = new Date('2026-12-23T12:00:00Z');
const wb = 'Deadline: Apply by January 3rd to be considered for this opportunity.';
eq('"Apply by January 3rd" on a posting from November is the coming January', extractDeadline(wb, { now, postedAt: '2026-11-10' }).closingDate, '2027-01-03');
eq('the British order', extractDeadline('Applications close on 15 January.', { now, postedAt: '2026-10-01' }).closingDate, '2027-01-15');
eq('with no posting date there is nothing to count from', extractDeadline(wb, { now }).closingDate, undefined);
eq('a posting left up since last year names a day that has passed', extractDeadline('Apply by October 15 for consideration.', { now, postedAt: '2025-08-20' }).closingDate, undefined);
eq('a day more than six months after the posting is not guessed', extractDeadline('Apply by November 30.', { now, postedAt: '2026-04-01' }).closingDate, undefined);
eq('a stated year is still believed over the posting date', extractDeadline('Apply by January 3rd, 2027.', { now, postedAt: '2025-01-01' }).closingDate, '2027-01-03');
eq('a day and month away from a deadline cue is not a deadline', extractDeadline('The programme starts on 15 June.', { now, postedAt: '2026-11-10' }).closingDate, undefined);

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
