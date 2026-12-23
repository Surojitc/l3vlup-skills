/**
 * Phenom career sites (lib/phenom.mjs): the job sitemap, the slug filter that
 * decides which posting pages are worth a load, and one posting page trimmed
 * from BCG's live site of 20 December 2026.
 *
 *   node scripts/__tests__/phenom.test.mjs
 */
import { readFileSync } from 'node:fs';
import { sitemapLocs, phenomJobRef, parsePhenomJob, phenomSlugWanted, workdayIdFromApply } from '../../lib/phenom.mjs';
import { inferRegion, toOpportunity } from '../sync-ats.mjs';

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

// An employer that left Workday's hosts for its own careers site (23 December 2026).
eq('an own-site posting is recognised by its registry path', phenomJobRef('https://www.gresearch.com/vacancies/quant-research-internship/', '/vacancies/')?.slugTitle, 'quant research internship');
eq('the vacancies index page is not a posting', phenomJobRef('https://www.gresearch.com/vacancies/', '/vacancies/'), null);
eq('the Workday id is read off the apply link, copy number and all', ['https://mmc.wd1.myworkdayjobs.com/MMC/job/Berlin/Consulting---Intern--m-f-d----Berlin_R_366549-1/apply', 'https://statestreet.wd1.myworkdayjobs.com/Global/job/Quincy/Intern--Jan---June-2027-_R-801232/apply'].map((u) => workdayIdFromApply(`<a href="${u}">Apply</a>`)), ['366549-1', 'R-801232']);
const pathOf = (firm) => ({
  Barclays: '^https://search\\.jobs\\.barclays/job/[^/]+/(?<slug>[^/]+)/\\d+/(?<id>\\d+)$',
  'Wells Fargo': '/en/jobs/(?<id>r-\\d+)/(?<slug>[^/]+)/$',
})[firm];
const refOf = (url, firm) => { const r = phenomJobRef(url, pathOf(firm)); return r && [r.id, r.slugTitle]; };
eq('a path that names its groups reads the id and the slug wherever they sit', [
  refOf('https://search.jobs.barclays/job/london/quantitative-analytics-summer-internship-programme-2027-london/13015/88899900', 'Barclays'),
  refOf('https://www.wellsfargojobs.com/en/jobs/r-588577/2028-investment-banking-summer-internship-early-careers/', 'Wells Fargo'),
  refOf('https://search.jobs.barclays/search-jobs/analyst', 'Barclays'),
], [['88899900', 'quantitative analytics summer internship programme 2027 london'], ['r-588577', '2028 investment banking summer internship early careers'], null]);
const shout = parsePhenomJob(`<script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', title: 'Banking &#8211; Summer Analyst', identifier: 'R-1', jobLocation: { address: [{ addressLocality: 'NEW YORK', addressCountry: 'United States' }] } })}</script>`, '');
eq('a string identifier, a list of addresses and a shouted city are read', [shout?.id, shout?.title, shout?.location], ['R-1', 'Banking \u2013 Summer Analyst', 'New York, United States']);
eq('no apply link, no id', workdayIdFromApply('<a href="/apply">Apply</a>'), null);
const moved = registry.firms.filter((f) => f.idAts === 'workday');
eq('each firm that moved keeps the tenant its ids were built from', Object.fromEntries(moved.map((f) => [f.firm, f.tenant])), {
  Mastercard: 'mastercard', Barclays: 'barclays', 'BMO Capital Markets': 'bmo', 'Wells Fargo': 'wf', ING: 'ing', Santander: 'santander', OMERS: 'omers', 'State Street': 'statestreet',
  'U.S. Bank': 'usbank', 'G-Research': 'gresearch', TIAA: 'tiaa', 'Fidelity Investments': 'fmr', Assurant: 'assurant', 'Marsh McLennan': 'mmc',
});
const ow = toOpportunity({ ...job, id: '363389-1', title: 'Oliver Wyman - Summer Internship 2027 - London', location: 'London, United Kingdom' }, registry.firms.find((f) => f.firm === 'Marsh McLennan'));
eq('an Oliver Wyman posting on the group site is an Oliver Wyman row under its old id', [ow?.id, ow?.firm, ow?.vertical, ow?.region], ['workday-mmc-363389-1', 'Oliver Wyman', 'Consulting', 'UK']);
eq('a place that names the United States is in the US, whatever its city', ['Cambridge, United States of America', 'Cambridge, United Kingdom', 'Remote, United States', 'London; Boston, United States', 'Portola Valley, CA', 'Porto, Portugal'].map(inferRegion), ['US', 'UK', 'Remote', 'UK', 'US', 'Europe']);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
