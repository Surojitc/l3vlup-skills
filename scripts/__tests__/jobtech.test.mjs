/**
 * The Swedish employment agency's open adverts, offline.
 *
 *   node scripts/__tests__/jobtech.test.mjs
 *
 * What it pins: a row reads one employer by its company number and no other,
 * no person's details survive, the link is the employer's own where there is
 * one, and a short or unknown answer is a failed board, never an empty one.
 */
import { readFileSync } from 'node:fs';
import { jobtechLink, jobtechLocation, jobtechToJobs, jobtechUrl } from '../../lib/jobtech.mjs';
import { FETCHERS, readsExperienced, toExperiencedOpportunity, toOpportunity } from '../sync-ats.mjs';

let pass = 0;
let fail = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
  ok ? pass++ : fail++;
};
const throws = (fn) => { try { fn(); return false; } catch { return true; } };

const ORG = '5164111683';
const advert = (id, headline, extra = {}) => ({
  id, headline, removed: false,
  webpage_url: `https://arbetsformedlingen.se/platsbanken/annonser/${id}`,
  publication_date: '2026-12-10T09:00:00', application_deadline: '2027-01-09T23:59:59',
  employer: { name: 'Nordea Bank Abp, filial i Sverige', organization_number: ORG, phone_number: '070-000 00 00', email: 'anna.andersson@example.se' },
  application_details: { url: `https://careers.nordea.com/job-invite/${id}/`, email: null },
  application_contacts: [{ name: 'Anna Andersson', email: 'anna.andersson@example.se' }],
  description: { text: 'Kontakta Anna Andersson, anna.andersson@example.se' },
  workplace_address: { municipality: 'Stockholm', country: 'Sverige' },
  ...extra,
});
const answer = (hits, total = hits.length) => ({ total: { value: total }, hits });
const board = { firm: 'Nordea', ats: 'jobtech', token: ORG, tier: 'Middle Market' };

const jobs = jobtechToJobs(answer([
  advert('1', 'Quantitative Risk Analyst'),
  advert('2', 'Risk Analyst', { employer: { name: 'Another firm', organization_number: '5560000000' } }),
  advert('3', 'Withdrawn Analyst', { removed: true }),
  advert('4', '  '),
  advert('5', 'Credit Analyst', { workplace_address: { municipality: 'Oslo', country: 'Norge' } }),
]), ORG);
eq('only this employer\'s live, titled adverts in Sweden', jobs.map((j) => j.id), ['1']);
eq('no contact, phone, email or text is carried', /anna|070|@|kontakta/i.test(JSON.stringify(jobs)), false);
eq('nor reaches a row', /anna|070|@|kontakta/i.test(JSON.stringify(toExperiencedOpportunity(jobs[0], board))), false);
eq('a row says where it was read', toExperiencedOpportunity(jobs[0], board)?.tags, ['Auto-sourced', 'Platsbanken']);
eq('and carries the place, the dates and the employer\'s own link', (({ location, openingDate, closingDate, applicationUrl }) => [location, openingDate, closingDate, applicationUrl])(toExperiencedOpportunity(jobs[0], board)),
  ['Stockholm, Sweden', '2026-12-10', '2027-01-09', 'https://careers.nordea.com/job-invite/1/']);
eq('an internship is early career', toOpportunity({ ...jobs[0], title: 'Summer Internship, Markets' }, board)?.level, 'Internship');
eq('with no page of its own the advert on Platsbanken is the link', jobtechLink(advert('9', 'x', { application_details: { url: null } })), 'https://arbetsformedlingen.se/platsbanken/annonser/9');
eq('an email address or a bare host is never a link', jobtechLink({ application_details: { url: 'mailto:a@b.se' }, webpage_url: 'www.b.se' }), null);
eq('a place is a town and the country', [jobtechLocation({ workplace_address: { municipality: 'Lund' } }), jobtechLocation({}), jobtechLocation({ workplace_address: { country: 'Norge', municipality: 'Oslo' } })], ['Lund, Sweden', 'Sweden', '']);
eq('a company number is ten digits or nothing is asked', throws(() => jobtechUrl('Nordea')), true);
eq('an unknown answer is a failure, not an empty board', throws(() => jobtechToJobs({ message: 'busy' }, ORG)), true);
eq('the whole employer is read, so experienced roles count', readsExperienced(board), true);

const real = globalThis.fetch;
const serve = (pages) => { const asked = []; globalThis.fetch = async (u) => { asked.push(String(u)); return new Response(JSON.stringify(pages.shift()), { status: 200, headers: { 'content-type': 'application/json' } }); }; return asked; };
const many = (from, n) => Array.from({ length: n }, (_, i) => advert(String(from + i), `Analyst ${from + i}`));
{
  const asked = serve([answer(many(0, 100), 130), answer(many(100, 30), 130)]);
  eq('two pages are walked to the stated total', [(await FETCHERS.jobtech(board)).length, asked.length, /offset=100$/.test(asked[1])], [130, 2, true]);
  serve([answer(many(0, 40), 130)]);
  eq('a short page fails the board', await FETCHERS.jobtech(board).then(() => 'read', () => 'failed'), 'failed');
  serve([answer([], 0)]);
  eq('an employer with nothing open is read, and empty', await FETCHERS.jobtech(board), []);
}
globalThis.fetch = real;

const reg = JSON.parse(readFileSync(new URL('../../lib/sources/ats-registry.json', import.meta.url), 'utf8'));
const rows = Object.values(reg).find((v) => Array.isArray(v) && v.length > 1000).filter((r) => r.ats === 'jobtech');
eq('every row names a valid company number once', rows.length > 0 && rows.every((r) => /^\d{10}$/.test(r.token)) && new Set(rows.map((r) => r.token)).size === rows.length, true);

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
