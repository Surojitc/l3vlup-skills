/**
 * A firm's own careers page read as a board (lib/careers-page.mjs), and the
 * rules its titles go through. Fixtures cut down from pages read on 26 December
 * 2026; nothing is fetched except by the stubbed reader at the end.
 *
 *   node scripts/__tests__/careers-page.test.mjs
 */
import { readFileSync } from 'node:fs';
import { parseCareersPage } from '../../lib/careers-page.mjs';
import { verdictFor } from '../../lib/restricted-hosts.mjs';
import { FETCHERS, inferProgrammeAndLevel, inferVertical, isNotAPosting, placeInTitle, readsExperienced, toExperiencedOpportunity, toOpportunity, unaskablePosting } from '../sync-ats.mjs';

let pass = 0, fail = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `\n        got  ${JSON.stringify(got)}\n        want ${JSON.stringify(want)}`}`);
  ok ? pass++ : fail++;
};
const throws = (name, fn, re) => { let m = "no error"; try { fn(); } catch (e) { m = e.message; } eq(name, re.test(m) || m, true); };

const F = { listUrl: 'https://www.firm.com/careers/', jobPath: 'firm\\.com/careers/[a-z0-9-]{3,}', defaultLocation: 'Boston', pageMark: 'open-roles' };
const page = (rows) => `<nav><a href="/careers/">Careers</a><a href="/team/jane">Jane, Analyst</a></nav><div class="open-roles">${rows}</div>`;
const read = (rows, extra = {}) => parseCareersPage(page(rows), { ...F, ...extra }, placeInTitle);
const short = (jobs) => jobs.map((j) => [j.id, j.title, j.location]);

eq('the words of the link are the title, the slug the id', short(read('<a href="/careers/investment-analyst">Investment Analyst</a>')), [['investment-analyst', 'Investment Analyst', 'Boston']]);
eq('a heading inside a card wins over the card\'s other words', short(read('<a href="/careers/x-1"><h3>Direct Lending Associate</h3><p>Join a team of 40</p></a>')), [['x-1', 'Direct Lending Associate', 'Boston']]);
eq('"Read more" takes the heading above it', short(read('<h3>Summer Analyst</h3><p>text</p><a href="/careers/sa-27">Read more</a><h3>Vice President</h3><a href="/careers/vp-1">Apply now</a>')).map((j) => j[1]), ['Summer Analyst', 'Vice President']);
eq('a link with no words takes its address', short(read('<a href="/careers/buyout-internship"><img src="a.png"></a>'))[0][1], 'Buyout internship');
eq('one vacancy linked twice is one vacancy', read('<a href="/careers/a-b">Analyst, Credit</a><a href="/careers/a-b">Apply</a>').length, 1);
eq('a place in the title', short(read('<a href="/careers/a-1">Compliance Manager – Dubai</a>'))[0][2], 'Dubai');
eq('a place beside the link is not read unless the page is known to print one', short(read('<a href="/careers/a-1">Portfolio Analyst</a><p>Our London office opened in 1999</p>'))[0][2], 'Boston');
const heitman = '<tr><td><a href="/careers/job1">Analyst, Portfolio</a></td><td><a href="/careers/job1">London, England</a></td></tr><tr><td><a href="/careers/job2">Working Student</a></td><td><a href="/careers/job2">Frankfurt, Germany</a></td></tr>';
eq('a row that links the role and then its place', short(read(heitman, { placeNear: 'after' })).map((j) => j[2]), ['London', 'Frankfurt']);
const waterland = '<article><span>Germany</span><h3>Praktikant Investment</h3><a href="/careers/prk1">Read more</a></article><article><span>France</span><h3>Stage</h3><a href="/careers/stg1">Read more</a></article>';
eq('a page that prints the place above each role', short(read(waterland, { placeNear: 'before' })).map((j) => j[2]), ['Germany', 'France']);
eq('a reference and place cut from the title, the place kept', short(read('<a href="/careers/ref1">Junior Asset Manager R2444 | Berlin, Germany</a>', { titleCut: '\\s+R\\d+\\s*\\|.*$' })), [['ref1', 'Junior Asset Manager', 'Berlin']]);
eq('a name given by hand where the link says nothing', short(read('<a href="/careers/interns">Interns page</a>', { titles: { interns: 'Off-Cycle Internship, Munich' } }))[0][1], 'Off-Cycle Internship, Munich');
eq('links in scripts and comments are not vacancies', read('<!-- <a href="/careers/old-role">Old role</a> --><script>"<a href=\'/careers/tpl\'>Template</a>"</script>').length, 0);
eq('nothing open is no roles, not a failure', read('<p>No current vacancies</p>'), []);
throws('a page without its mark is a failed board, never "nothing open"', () => parseCareersPage('<h1>Please accept cookies</h1>', F), /changed shape/);
throws('a row without a default place is refused', () => parseCareersPage(page(''), { ...F, defaultLocation: undefined }), /defaultLocation/);

const board = { ...F, firm: 'Test Fund', ats: 'careerspage', tier: 'Multi-Manager' };
eq('a page is read whole, so its experienced roles count', readsExperienced(board), true);
const [assoc] = read('<a href="/careers/dla">Direct Lending Associate</a>');
eq('an experienced seat, its id from the firm and the address', [toExperiencedOpportunity(assoc, board)].map((o) => [o.id, o.vertical, o.level])[0], ['careerspage-test-fund-dla', 'Private Credit', 'Experienced']);

eq('a PDF or a hiring system we do not ask is linked, never requested', ['https://a.com/jd.pdf', 'https://dbag.careers.hibob.com/jobs/1', 'https://a.com/careers/x'].map((applicationUrl) => unaskablePosting({ id: 'careerspage-a-1', applicationUrl })), [true, true, false]);
eq('only for these rows', unaskablePosting({ id: 'greenhouse-a-1', applicationUrl: 'https://a.com/jd.pdf' }), false);

/* Title rules these pages needed */
eq('a season a full-time seat starts is not a summer job', inferProgrammeAndLevel('Associate, Private Equity (Summer 2027 Start)').level, 'Graduate');
eq('a summer seat still is', [inferProgrammeAndLevel('Data Science - Summer 2027').level, inferProgrammeAndLevel('Summer Associate, 2027 start').level], ['Internship', 'Internship']);
eq('an invitation to send a CV is not a vacancy', ['Speculative Application', 'Initiative Application (w/m/d)', 'Initiativbewerbung (m/w/d)', 'Unsolicited Application (m/f/d)', 'Spontaneous Application', 'Application Support Analyst'].map(isNotAPosting), [true, true, true, true, true, false]);
eq('a French or Dutch private equity stage is an internship', !!toOpportunity({ id: '1', title: 'Private Equity Stage Benelux (m/f/d)', location: 'Amsterdam', url: 'https://a.com' }, { ...board, tier: 'Mid-Market' }), true);
eq('a stage of company is not', toOpportunity({ id: '1', title: 'Early Stage Investment Director', location: 'London', url: 'https://a.com' }, board), null);
eq('an investing seat is placed by its employer', [['Investment Intern', 'Asset Manager'], ['Intern, Private Real Estate', 'Megafund'], ['Praktikum Investment Advisory Team', 'Mid-Market'], ['Investment Operations Intern', 'Asset Manager']].map(([t, tier]) => inferVertical(t, { firm: 'X', tier })), ['Asset Management', 'Private Equity', 'Private Equity', 'Operations']);

/* The registry */
const firms = JSON.parse(readFileSync(new URL('../../lib/sources/ats-registry.json', import.meta.url), 'utf8')).firms.filter((f) => f.ats === 'careerspage');
eq('every registered page is complete', firms.filter((f) => !f.listUrl || !f.jobPath || !f.defaultLocation || !f.pageMark || (f.placeNear && !['before', 'after'].includes(f.placeNear))).map((f) => f.firm), []);
eq('no registered page matches its own list as a vacancy', firms.filter((f) => new RegExp(f.jobPath, 'i').test(f.listUrl)).map((f) => f.firm), []);
eq('none is a host we may not ask', firms.filter((f) => verdictFor(f.listUrl) !== 'allowed').map((f) => f.firm), []);

/* The request: robots.txt first, every time */
const real = globalThis.fetch;
const serve = (robots, status = 200) => { const asked = []; globalThis.fetch = async (u) => { asked.push(String(u)); return String(u).endsWith('robots.txt') ? new Response(robots, { status }) : new Response(page('<a href="/careers/investment-analyst">Investment Analyst</a>')); }; return asked; };
const outcome = async () => { try { return (await FETCHERS.careerspage(board)).length; } catch (e) { return e.message; } };
let asked = serve('User-agent: *\nAllow: /');
eq('two requests a firm', [await outcome(), asked], [1, ['https://www.firm.com/robots.txt', F.listUrl]]);
asked = serve('User-agent: *\nDisallow: /careers');
eq('a page robots.txt disallows is not asked', [await outcome(), asked.length], ['robots.txt no longer allows this page', 1]);
asked = serve('User-agent: *\nContent-Signal: search=no, ai-train=no');
eq('nor one that says it is not to be indexed', [await outcome(), asked.length], ['robots.txt no longer allows this page', 1]);
asked = serve('', 503);
eq('a robots.txt that cannot be read is not permission', [await outcome(), asked.length], ['503', 1]);
asked = serve('', 404);
eq('no robots.txt is no rule', await outcome(), 1);
globalThis.fetch = real;

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
