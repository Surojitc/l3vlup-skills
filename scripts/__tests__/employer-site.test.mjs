/**
 * Employers' own careers sites in front of Workday (lib/employer-site.mjs):
 * which sitemap URLs are postings, how a page is tied to the row the Workday
 * reader gave it, and that no Workday host is ever requested.
 *
 * The page fragments are trimmed from the live sites of 23 December 2026.
 *
 *   node scripts/__tests__/employer-site.test.mjs
 */
import { readFileSync } from 'node:fs';
import { employerJobRefs, employerSitemaps, employerSlugWanted, isWorkdayUrl, parseEmployerJob, workdayRefFromPage } from '../../lib/employer-site.mjs';
import { FETCHERS, toOpportunity } from '../sync-ats.mjs';

let pass = 0, fail = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n        got  ${JSON.stringify(got)}\n        want ${JSON.stringify(want)}`}`);
  ok ? pass++ : fail++;
};

const registry = JSON.parse(readFileSync(new URL('../../lib/sources/ats-registry.json', import.meta.url), 'utf8')).firms;
const rows = registry.filter((f) => f.ats === 'employersite' && !f.parked);
const row = (firm) => rows.find((f) => f.firm === firm);

// The registry: what every row must state.
eq('every row keeps the Workday ids and names its tenant, unless its pages state their own number', rows.filter((f) => (f.markup === 'microdata' ? f.idAts !== 'successfactors' || !f.host : f.idAts !== 'workday' || !f.tenant)).map((f) => f.firm), []);
eq('no row names a Workday host', rows.filter((f) => isWorkdayUrl(f.sitemap) || /myworkday/i.test(JSON.stringify(f))).map((f) => f.firm), []);
eq('no firm is read through both routes', rows.filter((f) => registry.some((g) => g.firm === f.firm && g.ats === 'workday' && !g.parked)).map((f) => f.firm), []);
eq('NVIDIA, whose careers site disallows general agents, is not read this way', Boolean(row('NVIDIA')), false);

// Real posting URLs, one a site.
const url = {
  Barclays: ['https://search.jobs.barclays/job/glasgow/2027-customer-and-digital-data-science-graduate-programme-glasgow/13015/104686572656', '2027 customer and digital data science graduate programme glasgow'],
  ING: ['https://careers.ing.com/en/job/amsterdam/intern-itp-trainee-manager-team-nl/3121/47997022720', 'intern itp trainee manager team nl'],
  'Wells Fargo': ['https://www.wellsfargojobs.com/en/jobs/r-581192/customer-service-representative-fresh-graduates/', 'customer service representative fresh graduates'],
  Mastercard: ['https://careers.mastercard.com/us/en/job/R-287594/Associate-Consultant-Intern-Summer-2027-Saudi-Arabia', 'Associate Consultant Intern Summer 2027 Saudi Arabia'],
  'State Street': ['https://careers.statestreet.com/global/en/job/STSTGLOBALR802587EXTERNALENGLOBAL/Software-Engineering-Intern', 'Software Engineering Intern'],
  'U.S. Bank': ['https://careers.usbank.com/global/en/job/UBNAGLOBAL20260034348EXTERNALENGLOBAL/FX-Trading-Associate', 'FX Trading Associate'],
  'Fidelity Investments': ['https://jobs.fidelity.com/en/jobs/2136479/senior-pension-administrator-early-career/', 'senior pension administrator early career'],
  OMERS: ['https://careers.omers.com/ca/en/job/JR-8593/Intern-Infrastructure-Investments-Summer-2027', 'Intern Infrastructure Investments Summer 2027'],
  TIAA: ['https://careers.tiaa.org/investment-accountant-i/job/01B825165C9AA2F7B775D6B8F6B88961', 'investment accountant i'],
  'G-Research': ['https://www.gresearch.com/vacancies/quant-research-internship/', 'quant research internship'],
  Assurant: ['https://jobs.assurant.com/en/jobs/job/summer-2027-intern-global-finance-intern-atlanta-r-115643/', 'summer 2027 intern global finance intern atlanta r 115643'],
  Santander: ['https://www.santandercareers.com/job/new-york/2027-legal-summer-associate-new-york/1771/104602375856', '2027 legal summer associate new york'],
  HSBC: ['https://apply.careers.hsbc.com/emergingtalent/job/New-York-Investment-Banking-Internship-NY-10001/1378904557/', 'New York Investment Banking Internship NY 10001'],
};
eq('every registry row has a posting URL tested here', rows.map((f) => f.firm).filter((f) => !url[f]), []);
for (const f of rows) if (url[f.firm]) eq(`${f.firm}: a posting URL gives the title its slug spells`, employerJobRefs([url[f.firm][0]], f.jobPath).map((r) => r.slugTitle), [url[f.firm][1]]);
eq('a page that is not a posting, a second locale and a repeat are left out', employerJobRefs([
  'https://www.wellsfargojobs.com/en/life-at-wells-fargo/', 'https://www.wellsfargojobs.com/fr-ca/jobs/r-584161/underwriting-associate-personal-loan/', url['Wells Fargo'][0], url['Wells Fargo'][0],
], row('Wells Fargo').jobPath).length, 1);
eq('HSBC: only the early-careers site is read, not every vacancy', employerJobRefs(['https://apply.careers.hsbc.com/job/Dubai-Head-of-Internal-Audit-66/1380318857/'], row('HSBC').jobPath).length, 0);
eq('an index is narrowed to the sitemaps that hold postings', employerSitemaps(['https://a.com/post-sitemap.xml', 'https://a.com/vacancy-sitemap.xml', 'https://a.wd3.myworkdayjobs.com/sitemap.xml'], 'vacanc'), ['https://a.com/vacancy-sitemap.xml']);

const want = (t) => employerSlugWanted({ slugTitle: t });
eq('campus slugs are worth a load, UK wording included', ['banking off cycle internship programme 2027 paris', 'degree apprenticeship operations', 'industrial placement technology', 'spring week markets'].map(want), [true, true, true, true]);
eq('senior slugs are not', ['placement manager', 'senior analyst', 'vice president apprenticeships'].map(want), [false, false, false]);

// The id: the end of the page's own Apply link, as the Workday reader read it.
const barclays = 'https://barclays.wd3.myworkdayjobs.com/External_Career_Site_Barclays/job/Gurugram-DLF-Downtown/Analyst---Reporting---Insights_JR-0000143534-1/apply';
eq('the Workday number, its suffix kept, matched to the number the page states', workdayRefFromPage(`<a href="${barclays}">`, 'barclays', 'JR-0000143534').id, 'JR-0000143534-1');
eq('a number with the title after it (G-Research)', workdayRefFromPage('<a href="https://gresearch.wd103.myworkdayjobs.com/G-Research/job/London-UK/Quant-Research-Internship_R3691/apply">', 'gresearch', 'R3691 Quant Research Internship').id, 'R3691');
eq('a myworkdaysite.com address (Wells Fargo)', workdayRefFromPage('"https://wd1.myworkdaysite.com/recruiting/wf/WellsFargoJobs/job/Taguig-City-Philippines/X_R-581192"', 'wf', 'R-581192').id, 'R-581192');
eq('escaped slashes in a script block', workdayRefFromPage('"https:\\/\\/omers.wd3.myworkdayjobs.com\\/OMERS_External\\/job\\/London\\/Intern_JR-8593\\/apply"', 'omers', 'JR-8593').id, 'JR-8593');
eq('a link to a different posting is not this one', workdayRefFromPage(`<a href="${barclays}">`, 'barclays', 'JR-0000999999'), null);
eq('a number that only begins the same is not this one', workdayRefFromPage(`<a href="${barclays}">`, 'barclays', 'JR-000014353'), null);
eq('another employer\'s tenant is not this one', workdayRefFromPage(`<a href="${barclays}">`, 'ing', undefined), null);
eq('two postings and no stated number: neither', workdayRefFromPage(`${barclays} ${barclays.replace('143534', '143535')}`, 'barclays', undefined), null);

const page = (ld, link) => `<h1>Heading</h1><script type="application/ld+json">${typeof ld === 'string' ? ld : JSON.stringify(ld)}</script><a href="${link}">Apply</a>`;
const wfLink = 'https://wd1.myworkdaysite.com/recruiting/wf/WellsFargoJobs/job/Taguig-City-Philippines/Customer-Service-Representative---Fresh-Graduates_R-581192';
const wells = parseEmployerJob(page({ '@type': 'JobPosting', title: 'Customer Service Representative - Fresh Graduates', identifier: 'R-581192', datePosted: '2026-10-12T00:00:00+00:00', jobLocation: [{ address: [{ addressCountry: 'Philippines', addressLocality: 'TAGUIG CITY', addressRegion: 'National Capital Region' }] }] }, wfLink), url['Wells Fargo'][0], row('Wells Fargo'));
eq('an address given as a list is read, so a Manila seat is not a US one', [wells.location, toOpportunity(wells, row('Wells Fargo'))?.region], ['TAGUIG CITY, National Capital Region, Philippines', 'Asia']);
const ing = (address, title = 'Intern, Transaction Services HK') => parseEmployerJob(page({ '@type': 'JobPosting', title, identifier: { value: 'REQ-1' }, jobLocation: { address } }, 'https://ing.wd3.myworkdayjobs.com/ICSGBLCOR/job/X/Y_REQ-1/apply'), url.ING[0], row('ING'));
eq('a country code is spelled out: HK is Hong Kong, not a US state', [ing({ addressLocality: 'Wan Chai', addressCountry: 'HK' }).location, toOpportunity(ing({ addressLocality: 'Wan Chai', addressCountry: 'HK' }), row('ING'))?.region], ['Wan Chai, Hong Kong SAR China', 'Asia']);
eq('a region stated as a number is dropped', ing({ addressLocality: 'Milan', addressRegion: '09', addressCountry: 'IT' }).location, 'Milan, Italy');
const broken = '{ "@context": "https://schema.org", "@type": "JobPosting", "title": "Quant Research Internship", "description": "a "quoted" word", "identifier": { "value": "R3691 Quant Research Internship" }, "datePosted": "2026-12-23", "jobLocation": { "address": { "addressLocality": "London", "addressCountry": "GB" } } }';
const gr = parseEmployerJob(page(broken, 'https://gresearch.wd103.myworkdayjobs.com/G-Research/job/London-UK/Quant-Research-Internship_R3691/apply'), url['G-Research'][0], row('G-Research'));
eq('markup that is not valid JSON still gives title, place and date', [gr.id, gr.title, gr.location, gr.postedAt], ['R3691', 'Quant Research Internship', 'London, United Kingdom', '2026-12-23']);
const fid = parseEmployerJob('<h1>April 2027 - Leap Systems Analyst</h1><a href="https://wd1.myworkdaysite.com/recruiting/fmr/FidelityCareers/job/Westlake-TX/April-2027---Leap-Systems-Analyst_2136143-1/apply">', url['Fidelity Investments'][0], row('Fidelity Investments'));
eq('no markup at all: the heading, and the place the address names', [fid.id, fid.title, fid.location], ['2136143-1', 'April 2027 - Leap Systems Analyst', 'Westlake, TX']);
eq('a page without its Workday number is not published', parseEmployerJob(page({ '@type': 'JobPosting', title: 'Analyst Intern' }, 'https://careers.example.com/apply'), 'https://careers.example.com/x', { tenant: 'x' }), null);
const kept = toOpportunity(gr, row('G-Research'));
eq('the row has the id the Workday reader gave it, and links to the employer', [kept.id, kept.applicationUrl], ['workday-gresearch-R3691', url['G-Research'][0]]);

// HSBC: SuccessFactors microdata, no Workday posting behind it.
const hsbcUrl = 'https://apply.careers.hsbc.com/emergingtalent/job/New-York-Investment-Banking-Internship-NY-10001/1378904557/';
const micro = (metas, title = 'Investment Banking   - Internship') => `<span itemprop="title" class="x">${title}</span>${Object.entries(metas).map(([k, v]) => `<meta itemprop="${k}" content="${v}">`).join('')}`;
const hs = parseEmployerJob(micro({ addressLocality: 'New York', addressRegion: 'NY', addressCountry: 'US', datePosted: 'Tue Dec 01 00:00:00 UTC 2026', validThrough: 'Fri Jan 01 23:00:00 UTC 2027' }), hsbcUrl, row('HSBC'));
const hsRow = toOpportunity(hs, row('HSBC'));
eq('HSBC: the posting states its own id, place and both dates', [hsRow.id, hsRow.role, hsRow.location, hsRow.region, hsRow.openingDate, hsRow.closingDate], ['successfactors-apply-careers-hsbc-com-1378904557', 'Investment Banking - Internship', 'New York, NY, United States', 'US', '2026-12-01', '2027-01-01']);
eq('a region cut to four letters is dropped outside North America', parseEmployerJob(micro({ addressLocality: 'Dubai', addressRegion: 'Duba', addressCountry: 'AE' }), hsbcUrl, row('HSBC')).location, 'Dubai, United Arab Emirates');
eq('a place stated as one line loses its postcode', parseEmployerJob(micro({ streetAddress: 'Singapore, SG, 018983' }), hsbcUrl, row('HSBC')).location, 'Singapore');
eq('a page with no title is not published', parseEmployerJob('<h1>Job search</h1>', hsbcUrl, row('HSBC')), null);

// The fetcher, on a fake network.
const real = globalThis.fetch;
const asked = [];
const site = (routes) => { globalThis.fetch = async (u) => { asked.push(String(u)); const r = routes[u] ?? { status: 404 }; return { ok: (r.status ?? 200) === 200, status: r.status ?? 200, headers: { get: (k) => (k === 'location' ? r.location ?? null : null) }, text: async () => r.body ?? '' }; }; };
const grRow = { ...row('G-Research'), sitemapPath: undefined };
const map = (...u) => ({ body: `<urlset>${u.map((x) => `<url><loc>${x}</loc></url>`).join('')}</urlset>` });
site({ [grRow.sitemap]: map(url['G-Research'][0]), [url['G-Research'][0]]: { status: 302, location: 'https://gresearch.wd103.myworkdayjobs.com/G-Research' } });
const redirected = await FETCHERS.employersite(grRow).then(() => 'read', (e) => e.message);
eq('a redirect to Workday is refused, and Workday is never asked', [redirected, asked.some(isWorkdayUrl)], ['no posting page could be read', false]);
site({ [grRow.sitemap]: map('https://www.gresearch.com/news/') });
eq('a sitemap with no posting is a broken reader, not an empty board', await FETCHERS.employersite(grRow).then(() => 'read', (e) => e.message), 'no posting in the job sitemap: the sitemap has changed shape');
site({ [grRow.sitemap]: map(url['G-Research'][0]), [url['G-Research'][0]]: { body: '<h1>Quant Research Internship</h1>' } });
eq('pages that lose their Workday number are a broken reader, not a closed board', await FETCHERS.employersite(grRow).then(() => 'read', (e) => e.message), 'no posting page carried its Workday number: the page has changed shape');
const barc = row('Barclays');
const vp = 'https://search.jobs.barclays/job/new-york/investment-banking-leveraged-finance-healthcare-vp/13015/1';
const ops = 'https://search.jobs.barclays/job/new-york/branch-cleaner/13015/2';
asked.length = 0;
site({ [barc.sitemap]: map(vp, ops), [vp]: { body: page({ '@type': 'JobPosting', title: 'Investment Banking Leveraged Finance Healthcare VP', identifier: { value: 'JR-0000135980' } }, 'https://barclays.wd3.myworkdayjobs.com/E/job/New-York/X_JR-0000135980-1/apply') } });
const got = await FETCHERS.employersite(barc);
eq('a board read for experienced seats still reads them, and nothing it does not cover', [got.map((j) => j.id), asked.includes(ops)], [['JR-0000135980-1'], false]);
globalThis.fetch = real;

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
