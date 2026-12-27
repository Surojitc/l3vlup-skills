#!/usr/bin/env node
/**
 * The review queue for roles found by hand (lib/employer-listings.mjs).
 *
 *   node scripts/review-listings.mjs                    what waits, what lapses soon, what is wrong
 *   node scripts/review-listings.mjs --sign <key> --by <name>    the page was opened today and the role is live
 *   node scripts/review-listings.mjs --close <key>      it is gone
 *
 * Edits data/opportunities.employer.json and nothing else; the next daily
 * collection publishes the change. The same edit can be made on GitHub in a
 * browser: set "reviewedBy" and "verifiedAt", or "status": "closed". Asks no
 * website anything: opening the page is the reviewer's job.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { awaitingReview, dueForCheck, listingProblems } from '../lib/employer-listings.mjs';

const PATH = new URL('../data/opportunities.employer.json', import.meta.url);
const file = JSON.parse(readFileSync(PATH, 'utf8'));
const taxonomy = JSON.parse(readFileSync(new URL('../data/taxonomy.json', import.meta.url), 'utf8'));
const args = process.argv.slice(2);
const value = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const today = new Date().toISOString().slice(0, 10);

const key = value('sign') ?? value('close');
if (key) {
  const e = file.listings.find((x) => x.key === key && x.basis);
  if (!e) { console.error(`no researched role with the key "${key}"`); process.exit(1); }
  if (value('close')) e.status = 'closed';
  else {
    if (!value('by')) { console.error('say who checked it: --by <name>'); process.exit(1); }
    const bad = listingProblems({ ...e, verifiedAt: today }, taxonomy);
    if (bad.length) { console.error(`not signed: ${bad.join('; ')}`); process.exit(1); }
    Object.assign(e, { reviewedBy: value('by'), verifiedAt: today });
    delete e.status;
  }
  writeFileSync(PATH, `${JSON.stringify(file, null, 2)}\n`);
  console.log(`${key}: ${value('close') ? 'closed' : `signed ${today}`}. Commit the file to publish it.`);
} else {
  const show = (title, list) => { console.log(`\n${title}: ${list.length}`); for (const e of list) console.log(`  ${e.key}\n    ${e.role}, ${e.firm}, ${e.location}${e.recruiter ? ` (via ${e.recruiter})` : ''}\n    ${e.applicationUrl}${e.note ? `\n    ${e.note}` : ''}`); };
  show('Awaiting review', file.listings.filter(awaitingReview));
  show('Open again: lapsing within three days', dueForCheck(file.listings, today));
  const bad = file.listings.map((e) => [e.key, listingProblems(e, taxonomy)]).filter(([, p]) => p.length);
  console.log(`\nWith a problem: ${bad.length}`);
  for (const [k, p] of bad) console.log(`  ${k}: ${p.join('; ')}`);
}
