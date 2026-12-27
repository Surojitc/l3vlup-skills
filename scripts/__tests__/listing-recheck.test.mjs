// The daily check of roles found by research (lib/listing-recheck.mjs).
import { readFileSync } from 'node:fs';
import { TERMS_DAYS, judge, mayRecheck, plain, recheckListings } from '../../lib/listing-recheck.mjs';
import { employerListings } from '../../lib/employer-listings.mjs';

let pass = 0; let fail = 0;
const eq = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`}`); };

const T = '2027-01-10';
const role = (o = {}) => ({ key: 'a-role', basis: 'employer-page', firm: 'A Family Office', role: 'Tax Analyst', reviewedBy: 'A person', verifiedAt: '2026-12-27', recheck: { page: 'https://a.example/careers', mark: 'Tax Analyst', termsReadAt: '2026-12-27' }, ...o });
const page = (body) => `<html><body>${body}${' words'.repeat(60)}</body></html>`;
const site = (map) => { const asked = []; return { asked, get: async (u) => { asked.push(u); const r = map[new URL(u).pathname]; if (r === undefined) return { status: 404, text: '' }; if (r instanceof Error) throw r; return r; } }; };
const run = async (e, map) => { const s = site(map); const r = await recheckListings([e], T, s.get, async () => {}); return { e: r.entries[0], v: r.log[0]?.verdict, asked: s.asked.length }; };

eq('markup, entities and dashes never decide', plain('<h3>Tax&nbsp;Analyst &#8211; R&amp;D</h3><script>x</script>'), 'tax analyst - r&d');
eq('a signed employer page with terms read may be checked', mayRecheck(role(), T), true);
eq('nothing else may', [
  role({ recheck: undefined }), role({ basis: 'recruiter-page' }), role({ reviewedBy: undefined }), role({ status: 'closed' }),
  role({ recheck: { ...role().recheck, mark: 'Tax' } }), role({ recheck: { ...role().recheck, page: 'http://a.example' } }), role({ recheck: { ...role().recheck, termsReadAt: undefined } }),
].map((e) => mayRecheck(e, T)), Array(7).fill(false));
eq(`terms are read again after ${TERMS_DAYS} days`, [mayRecheck(role(), '2027-03-27'), mayRecheck(role(), '2027-03-28')], [true, false]);

const live = await run(role(), { '/careers': { status: 200, text: page('<b>Tax</b> Analyst') } });
eq('still on the page: checked today', [live.v, live.e.verifiedAt, live.asked], ['live', T, 2]);
const gone = await run(role(), { '/careers': { status: 200, text: page('No openings') } });
eq('no longer on the page: left out', [gone.v, gone.e.status, gone.e.verifiedAt], ['gone', 'closed', '2026-12-27']);
eq('a closure costs one second look', gone.asked, 3);
eq('the page itself is gone', (await run(role(), {})).v, 'gone');
for (const [name, map] of [
  ['the site refuses', { '/careers': { status: 403, text: '' } }],
  ['the site is down', { '/careers': new Error('timeout') }],
  ['a challenge page', { '/careers': { status: 200, text: 'One moment, please...' } }],
  ['a rate limit', { '/careers': { status: 429, text: page('Too many') } }],
  ['a server error', { '/careers': { status: 502, text: page('Bad gateway') } }],
  ['an error page served as 200', { '/careers': { status: 200, text: page('Something went wrong. Please try again later.') } }],
  ['a maintenance page served as 200', { '/careers': { status: 200, text: page('Our site is under maintenance.') } }],
  ['a redirect to the home page', { '/careers': { status: 200, text: page('Welcome to our firm'), url: 'https://a.example/' } }],
  ['named, but the page says it is filled', { '/careers': { status: 200, text: page('Tax Analyst. This position has now been filled.') } }],
  ['robots.txt cannot be read', { '/robots.txt': { status: 503, text: '' }, '/careers': { status: 200, text: page('Tax Analyst') } }],
]) { const r = await run(role(), map); eq(`${name}: nothing changes`, [r.v, r.e], ['unknown', role()]); }
{
  // The first look misses the role and the second does not answer, or finds it.
  const turns = async (...pages) => { let n = 0; const r = await recheckListings([role()], T, async (u) => { if (u.endsWith('/robots.txt')) return { status: 404, text: '' }; const p = pages[n]; n += 1; if (p instanceof Error) throw p; return p; }, async () => {}); return [r.log[0].verdict, r.entries[0].status ?? null]; };
  const empty = { status: 200, text: page('No openings') };
  eq('gone once, then a timeout: not a closure', await turns(empty, new Error('timeout')), ['unknown', null]);
  eq('gone once, then rate limited: not a closure', await turns({ status: 404, text: '' }, { status: 429, text: '' }), ['unknown', null]);
  eq('gone once, then there: live', await turns(empty, { status: 200, text: page('Tax Analyst') }), ['live', null]);
  eq('gone twice: closed', await turns(empty, empty), ['gone', 'closed']);
}
eq('found after a redirect is still found', judge(role(), { status: 404 }, { status: 200, text: page('Tax Analyst'), url: 'https://a.example/about/careers' }), 'live');
eq('a trailing slash and www are the same page', judge(role(), { status: 404 }, { status: 200, text: page('Tax Analyst'), url: 'https://www.a.example/careers/' }), 'live');
eq('a long careers page may use the words of an error page', judge(role(), { status: 404 }, { status: 200, text: page(`Openings: Controller. ${'We invest for families. '.repeat(120)} If something went wrong, write to us.`) }), 'gone');
const barred = await run(role(), { '/robots.txt': { status: 200, text: 'User-agent: *\nDisallow: /careers' }, '/careers': { status: 200, text: page('Tax Analyst') } });
eq('robots.txt says no: the page is never asked for', [barred.v, barred.asked], ['unknown', 1]);
eq('judge agrees with robots.txt', judge(role(), { status: 200, text: 'User-agent: *\nDisallow: /' }, { status: 200, text: page('Tax Analyst') }), 'unknown');

{
  const s = site({ '/careers': { status: 200, text: page('Tax Analyst, Controller') } });
  const input = [role(), role({ key: 'b-role', recheck: { ...role().recheck, mark: 'Controller' } }), role({ key: 'c', recheck: undefined })];
  const before = JSON.stringify(input);
  const r = await recheckListings(input, T, s.get, async () => {});
  eq('two roles on one page cost one read of it', [s.asked.length, r.log.length], [2, 2]);
  eq('the input is untouched', JSON.stringify(input), before);
}

const file = JSON.parse(readFileSync(new URL('../../data/opportunities.employer.json', import.meta.url), 'utf8'));
const taxonomy = JSON.parse(readFileSync(new URL('../../data/taxonomy.json', import.meta.url), 'utf8'));
eq('every committed recheck is usable or finished', file.listings.filter((e) => e.recheck && e.status !== 'closed' && !mayRecheck(e, e.recheck.termsReadAt)).map((e) => e.key), []);
{
  const listed = file.listings.filter((e) => e.recheck && e.status !== 'closed');
  const late = '2027-01-20';
  const seen = await recheckListings(listed, late, async (u) => (u.endsWith('/robots.txt') ? { status: 404, text: '' } : { status: 200, text: page(listed.map((e) => e.recheck.mark).join(' ')) }));
  eq('after 14 days a role lapses unless its page was read', [employerListings(listed, taxonomy, late).rows.length, employerListings(seen.entries, taxonomy, late).rows.length], [0, listed.filter((e) => !e.closingDate || e.closingDate >= late).length]);
}
{
  const sync = readFileSync(new URL('../sync-ats.mjs', import.meta.url), 'utf8');
  eq('the check runs before the listings are published', sync.indexOf('recheckListings(file.listings') > 0 && sync.indexOf('recheckListings(file.listings') < sync.indexOf('employerListings(file.listings'), true);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
