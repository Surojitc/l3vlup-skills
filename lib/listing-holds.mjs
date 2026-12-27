/**
 * Listings we have been asked to take down.
 *
 * WHY HERE
 * The collector is the one place every role passes through. A role held here
 * leaves the feed and the archive in the same run, so the site's own daily
 * change detection takes the page out of the board, the sitemap and search
 * submissions, with no deployment and no extra reads. Deleting a row from the
 * published feed by hand does not work: the next run reads the employer's
 * board and puts it back.
 *
 * AN ENTRY IN lib/sources/listing-holds.json
 *   { "ref": "LR-1A2B3C4D", "scope": "listing", "slug": "acme-analyst", "from": "2026-12-28", "until": null }
 *   { "ref": "LR-1A2B3C4D", "scope": "employer", "firm": "Acme Capital", "from": "2026-12-28", "until": null }
 *
 * `slug` is the end of the role's own address on the site. A role keeps its
 * slug for life, so a hold on it survives a retitled posting. `firm` is the
 * registry's name for the employer, matched exactly but for case. `until` is
 * the last day of the hold, or null for no end. A held slug stays reserved, so
 * nothing else is ever published at that address.
 *
 * A malformed entry fails the run rather than being skipped: a hold that does
 * nothing would leave up a page we told someone was gone.
 */
import { readFileSync } from 'node:fs';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const REF = /^LR-[0-9A-F]{8}$/;
const KEYS = new Set(['ref', 'scope', 'slug', 'firm', 'from', 'until']);
const fold = (s) => String(s ?? '').trim().toLowerCase();

/** Every problem with the file, in words. Empty when it is sound. */
export function holdProblems(file) {
  if (!Array.isArray(file?.holds)) return ['"holds" is not a list'];
  const out = [];
  file.holds.forEach((h, i) => {
    const at = `hold ${i + 1}`;
    for (const k of Object.keys(h ?? {})) if (!KEYS.has(k)) out.push(`${at}: "${k}" does not belong in a public file`);
    if (!REF.test(h?.ref ?? '')) out.push(`${at}: ref is not a request reference`);
    if (h?.scope === 'listing') {
      if (!/^[a-z0-9-]+$/.test(h.slug ?? '') || h.firm !== undefined) out.push(`${at}: a listing hold names one slug and no firm`);
    } else if (h?.scope === 'employer') {
      if (!fold(h.firm) || h.slug !== undefined) out.push(`${at}: an employer hold names one firm and no slug`);
    } else out.push(`${at}: scope is neither "listing" nor "employer"`);
    if (!DAY.test(h?.from ?? '')) out.push(`${at}: from is not a date`);
    if (h?.until !== null && !DAY.test(h?.until ?? '')) out.push(`${at}: until is neither a date nor null`);
  });
  return out;
}

/** The holds in force on `day`, as one question: is this role held? */
export function holdsOn(file, day) {
  const problems = holdProblems(file);
  if (problems.length) throw new Error(`listing-holds.json: ${problems.join('; ')}`);
  const live = file.holds.filter((h) => h.from <= day && (h.until === null || day <= h.until));
  const slugs = new Set(live.filter((h) => h.scope === 'listing').map((h) => h.slug));
  const firms = new Set(live.filter((h) => h.scope === 'employer').map((h) => fold(h.firm)));
  return { count: live.length, held: (slug, firm) => slugs.has(slug) || firms.has(fold(firm)) };
}

/** Take held rows out of `rows`, in place, and held entries out of `archive`. */
export function applyHolds(rows, archive, holds) {
  const kept = rows.filter((r) => !holds.held(r.slug, r.firm));
  const roles = rows.length - kept.length;
  rows.splice(0, rows.length, ...kept);
  let archived = 0;
  for (const [slug, entry] of Object.entries(archive)) {
    if (holds.held(slug, entry?.firm)) {
      delete archive[slug];
      archived += 1;
    }
  }
  return { roles, archived };
}

export const readHolds = (path) => JSON.parse(readFileSync(path, 'utf8'));
