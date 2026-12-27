/**
 * Listings we were asked to take down (lib/listing-holds.mjs): the committed
 * file is sound and carries nothing personal, a held role leaves the feed and
 * the archive together, and a malformed hold stops the run.
 */
import { join } from 'node:path';
import { applyHolds, holdProblems, holdsOn, readHolds } from '../../lib/listing-holds.mjs';

let passed = 0;
let failed = 0;
const eq = (name, got, want) => {
  if (JSON.stringify(got) === JSON.stringify(want)) passed += 1;
  else {
    failed += 1;
    console.log(`FAIL  ${name}\n        got  ${JSON.stringify(got)}\n        want ${JSON.stringify(want)}`);
  }
};

eq('the committed file is sound', holdProblems(readHolds(join(import.meta.dirname, '../../lib/sources/listing-holds.json'))), []);

const listing = { ref: 'LR-0A1B2C3D', scope: 'listing', slug: 'acme-analyst', from: '2026-12-28', until: null };
const employer = { ref: 'LR-0A1B2C3E', scope: 'employer', firm: 'Beta Partners', from: '2026-12-28', until: '2027-01-31' };
const file = { holds: [listing, employer] };
const feed = () => [
  { slug: 'acme-analyst', firm: 'Acme' },
  { slug: 'acme-associate', firm: 'Acme' },
  { slug: 'beta-partners-analyst', firm: 'beta partners' },
  { slug: 'beta-partners-group-analyst', firm: 'Beta Partners Group' },
];
const archive = () => ({
  'acme-analyst': { firm: 'Acme' },
  'acme-associate': { firm: 'Acme' },
  'beta-partners-old-role': { firm: 'Beta Partners' },
});
const run = (day) => {
  const rows = feed();
  const roles = archive();
  const taken = applyHolds(rows, roles, holdsOn(file, day));
  return { rows: rows.map((r) => r.slug), roles: Object.keys(roles), taken };
};

eq('before the first day nothing is held', run('2026-12-27').taken, { roles: 0, archived: 0 });
eq('from the first day the role and the employer leave feed and archive', run('2026-12-28'), {
  rows: ['acme-associate', 'beta-partners-group-analyst'],
  roles: ['acme-associate'],
  taken: { roles: 2, archived: 2 },
});
eq('the last day is held', run('2027-01-31').taken, { roles: 2, archived: 2 });
eq('the day after, only the open-ended hold stands', run('2027-02-01').rows, ['acme-associate', 'beta-partners-analyst', 'beta-partners-group-analyst']);

for (const [name, bad] of [
  ['an unknown field, such as a contact', { ...listing, email: 'x' }],
  ['no reference', { ...listing, ref: undefined }],
  ['a whole address instead of a slug', { ...listing, slug: 'https://www.l3vlup.com/tracker/acme-analyst' }],
  ['a listing hold naming a firm too', { ...listing, firm: 'Acme' }],
  ['an employer hold with no firm', { ...employer, firm: ' ' }],
  ['an unknown scope', { ...listing, scope: 'firm' }],
  ['a missing until', { ...listing, until: undefined }],
]) {
  let threw = false;
  try {
    holdsOn({ holds: [bad] }, '2026-12-28');
  } catch {
    threw = true;
  }
  eq(`refused: ${name}`, threw, true);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
