/**
 * Phenom career sites (lib/phenom.mjs): the job sitemap, the slug filter that
 * decides which posting pages are worth a load, and one posting page trimmed
 * from BCG's live site of 20 December 2026.
 *
 *   node scripts/__tests__/phenom.test.mjs
 */
import { readFileSync } from 'node:fs';
import { sitemapLocs, phenomJobRef, parsePhenomJob, phenomSlugWanted } from '../../lib/phenom.mjs';
import { toOpportunity } from '../sync-ats.mjs';

let pass = 0, fail = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n        got  ${JSON.stringify(got)}\n        want ${JSON.stringify(want)}`}`);
  ok ? pass++ : fail++;
};

// The index, then a sitemap of postings, as BCG publishes them.
const index = `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <sitemap><loc>https://careers.bcg.com/global/en/sitemap1.xml</loc><lastmod>2026-12-20T11:08:18+00:00</lastmod></sitemap>
  <sitemap><loc>https://careers.bcg.com/global/en/sitemap2.xml</loc></sitemap></sitemapindex>`;
eq('the sitemap index names its sitemaps', sitemapLocs(index), ['https://careers.bcg.com/global/en/sitemap1.xml', 'https://careers.bcg.com/global/en/sitemap2.xml']);
// BCG's slugs carry zero-width spaces and percent-encoded scripts.
const ref = phenomJobRef('https://careers.bcg.com/global/en/job/56555/Delivery-\u200bAI-UX-Design-Intern');
eq('a posting URL gives its id and the title its slug spells, zero-width spaces dropped', [ref.id, ref.slugTitle, ref.url.includes('\u200b')], ['56555', 'Delivery AI UX Design Intern', false]);
eq('an encoded slug is decoded', phenomJobRef('https://careers.bcg.com/global/en/job/70001/Data-Scientist-%E6%96%B0%E5%8D%92-New-Graduate-2028').slugTitle, 'Data Scientist 新卒 New Graduate 2028');
eq('a page that is not a posting is no reference', phenomJobRef('https://careers.bcg.com/global/en/c/consulting-jobs'), null);

const wanted = (slug) => phenomSlugWanted({ slugTitle: slug });
eq('campus slugs are fetched', ['Associate 2027 Belgium', 'Business Analyst Internship Indonesia', 'Working Student Strategic Alliances', 'BCG Summer Internship 2027 Azerbaijan', 'Data Scientist 新卒 New Graduate 2028'].map(wanted), [true, true, true, true, true]);
eq('senior slugs are not, nor slugs with no campus word', ['Senior Analyst BCG Vantage', 'Analyst Relations Manager', 'Associate Director Pricing', 'Global Risk Manager Internal Audit', 'Principal Engineer'].map(wanted), [false, false, false, false, false]);

const html = readFileSync(new URL('./fixtures/phenom-bcg-job.html', import.meta.url), 'utf8');
const job = parsePhenomJob(html, 'https://careers.bcg.com/global/en/job/58047/Associate-2027-Belgium');
eq('a posting page: id, title, place and the employer page as the link', [job.id, job.title, job.location, job.url], ['58047', 'Associate 2027, Belgium', 'Brussels, Belgium', 'https://careers.bcg.com/global/en/job/58047/Associate-2027-Belgium']);
eq('the posting date from the JobPosting block, the category as department', [job.postedAt, job.department], ['2026-12-18', 'Consulting']);
eq('the description is plain text: escaped markup decoded and stripped', [job.description.startsWith('Who We Are Boston Consulting Group'), /<|&lt;|&amp;/.test(job.description)], [true, false]);
eq('no validThrough on this posting, so no deadline is invented', job.deadline, undefined);
const dated = parsePhenomJob(html.replace('"@type": "JobPosting"', '"@type": "JobPosting", "validThrough": "2027-01-15"'), 'https://careers.bcg.com/global/en/job/58047/Associate-2027-Belgium');
eq('a posting that states validThrough carries it as the deadline', dated.deadline, '2027-01-15');
eq('a page with neither a JobPosting block nor the data object reads as nothing', parsePhenomJob('<html><body>Careers</body></html>', ''), null);
eq('a malformed JobPosting block alone reads as nothing, never a half-row', parsePhenomJob('<script type="application/ld+json">{ not json</script>', ''), null);

const board = { firm: 'Boston Consulting Group', ats: 'phenom', sitemap: 'https://careers.bcg.com/global/en/sitemap_index.xml', tier: 'Consulting' };
eq('without the firm\'s campus title, a bare "Associate 2027" is not admitted', toOpportunity(job, board), null);
const registry = JSON.parse(readFileSync(new URL('../../lib/sources/ats-registry.json', import.meta.url), 'utf8'));
const campus = new RegExp(registry.firms.find((f) => f.firm === 'Boston Consulting Group').campusTitle, 'i');
eq('BCG\'s campus title: Associate and Visiting Associate, never an Associate Director', ['Associate 2027, Belgium', 'Visiting Associate, Internship, Finland', 'Associates Internship, Peru', 'Associate Director, Pricing', 'Senior Associate Manager'].map((t) => campus.test(t)), [true, true, true, false, false]);
const row = toOpportunity({ ...job, earlyCareerConfirmed: campus.test(job.title) }, board);
eq('BCG\'s Associate 2027 is an early-career Consulting row in Europe, linked to its posting', [row?.id, row?.vertical, row?.region, row?.applicationUrl, row?.openingDate], ['phenom-boston-consulting-group-58047', 'Consulting', 'Europe', 'https://careers.bcg.com/global/en/job/58047/Associate-2027-Belgium', '2026-12-18']);
const recruiting = toOpportunity({ ...job, title: 'EMESA Talent Acquisition Sourcing & Intelligence Intern' }, board);
eq('a recruiting internship at a consultancy is not a consulting seat', recruiting === null || recruiting.vertical !== 'Consulting', true);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
