/**
 * Opening a researched role's page again, so that a person need not.
 *
 * A role found by research (lib/employer-listings.mjs) lasts 14 days after it
 * was last checked. For most firms that check is a glance: is the job title
 * still on the firm's careers page? Where the site allows it, the daily
 * collection does that glance itself.
 *
 * WHICH ROLES
 * Only an `employer-page` role that has been signed and carries a `recheck`:
 *
 *   "recheck": { "page": "https://firm.com/careers", "mark": "Tax Analyst", "termsReadAt": "2026-12-27" }
 *
 * `termsReadAt` is the day somebody read the site's terms and found nothing
 * against this use. It is good for TERMS_DAYS; then the role waits for a person
 * again. A role with no `recheck`, and every recruiter's role, still needs one.
 *
 * WHAT IT DECIDES
 * - live: robots.txt allows the page, it answered, and the mark is on it. The
 *   role counts as checked today.
 * - gone: the page answered without the mark, or says it does not exist. The
 *   role is left out today. The file is not edited, so a page that had a bad
 *   morning brings the role back the next day.
 * - unknown: robots.txt says no, the site refused us or did not answer. Nothing
 *   changes, and the 14 days run on.
 *
 * One request for a page and one for its robots.txt a day. It never retries,
 * never signs a role, and never adds one.
 */
import { robotsAllows } from './research-index.mjs';
import { awaitingReview } from './employer-listings.mjs';

export const TERMS_DAYS = 90;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const day = (s) => Date.parse(`${s}T00:00:00Z`);

const ENTITIES = { amp: '&', nbsp: ' ', quot: '"', apos: "'", ndash: '-', mdash: '-', rsquo: "'" };
/** A page or a mark as plain lower-case words, so markup and typography never decide. */
export const plain = (s) => String(s ?? '')
  .replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ').replace(/<[^>]*>/g, ' ')
  .replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (m, d, x, n) => {
    const code = d ? Number(d) : x ? parseInt(x, 16) : null;
    if (code !== null) return code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
    return ENTITIES[n.toLowerCase()] ?? ' ';
  })
  .normalize('NFKC').replace(/[\u2010-\u2015]/g, '-').replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();

/** May this entry be checked without a person today? */
export function mayRecheck(e, today) {
  const r = e?.recheck;
  if (!r || e.basis !== 'employer-page' || e.status === 'closed' || awaitingReview(e)) return false;
  if (!/^https:\/\//.test(r.page ?? '') || plain(r.mark).length < 6 || !ISO.test(r.termsReadAt ?? '')) return false;
  const age = (day(today) - day(r.termsReadAt)) / 86_400_000;
  return age >= 0 && age <= TERMS_DAYS;
}

/** The decision, from what the two requests gave back. */
export function judge(e, robots, page) {
  if (robots.status === 200) { if (!robotsAllows(robots.text, new URL(e.recheck.page).pathname)) return 'unknown'; }
  else if (robots.status !== 404 && robots.status !== 410) return 'unknown';
  if (page.status === 404 || page.status === 410) return 'gone';
  if (page.status !== 200) return 'unknown';
  const text = plain(page.text);
  // A challenge, a consent wall or an empty shell is not an answer about the role.
  if (text.length < 200) return 'unknown';
  return text.includes(plain(e.recheck.mark)) ? 'live' : 'gone';
}

/**
 * The entries as they stand after today's checks. The input is not changed.
 * @param get (url) => Promise<{ status, text }>, and may throw
 */
export async function recheckListings(entries, today, get) {
  const log = [];
  const read = async (url) => { try { return await get(url); } catch { return { status: 0, text: '' }; } };
  const seen = new Map();
  const once = (url) => { if (!seen.has(url)) seen.set(url, read(url)); return seen.get(url); };
  const out = await Promise.all((Array.isArray(entries) ? entries : []).map(async (e) => {
    if (!mayRecheck(e, today)) return e;
    const robots = await once(new URL('/robots.txt', e.recheck.page).href);
    const barred = robots.status === 200 ? !robotsAllows(robots.text, new URL(e.recheck.page).pathname) : robots.status !== 404 && robots.status !== 410;
    const verdict = barred ? 'unknown' : judge(e, robots, await once(e.recheck.page));
    log.push({ key: e.key, verdict });
    if (verdict === 'live') return { ...e, verifiedAt: today };
    if (verdict === 'gone') return { ...e, status: 'closed' };
    return e;
  }));
  return { entries: out, log };
}
