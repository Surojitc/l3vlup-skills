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
 * - gone: twice, some seconds apart, the page itself answered in full without
 *   the mark, or said it does not exist (404 or 410). The role is left out
 *   today. The file is not edited, so a role that returns to the page returns
 *   here the next day.
 * - unknown: anything else. robots.txt says no, a timeout, a refusal, a rate
 *   limit, a server error, a challenge, a maintenance or error page served as
 *   a normal one, a redirect to another page (firms often send a missing page
 *   home), or a page that names the role but says it is filled. Nothing
 *   changes, and the 14 days run on: a role nobody can confirm still lapses.
 *
 * One request for a page and one for its robots.txt a day, and a second look
 * only where the first said gone. It never signs a role, and never adds one.
 */
import { robotsAllows } from './research-index.mjs';
import { awaitingReview } from './employer-listings.mjs';

export const TERMS_DAYS = 90;
/** How long after a "gone" the page is read once more. */
export const CONFIRM_MS = 20_000;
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

/**
 * A page that answers 200 and is not the page: a challenge, a login, a fault or
 * maintenance. Read on short pages only, because a careers page may use any of
 * these words in a sentence of its own.
 */
const NOT_THE_PAGE = /\b(one moment|just a moment|checking your browser|verify (that )?you are (a )?human|are you a robot|captcha|access denied|request blocked|enable javascript|javascript is (required|disabled)|too many requests|rate limit\w*|temporarily unavailable|service unavailable|under maintenance|scheduled maintenance|maintenance mode|be (right )?back (soon|shortly)|technical difficulties|something went wrong|(internal )?server error|bad gateway|gateway time-?out|try again later|an error (has )?occurred|error establishing)\b/;
const SHORT_PAGE = 2500;
const FILLED = /\b(position|role|vacancy|job|posting) (?:(?:has|is|was|now|already|since|been) ){1,4}(filled|closed|expired)\b|\bno longer (accepting applications|available|open)\b|\bapplications? (?:are |is |have |now ){1,3}closed\b/;

/** Did the request end on the page we asked for? A different path is another page. */
function samePage(asked, ended) {
  if (!ended) return true;
  try {
    const a = new URL(asked); const b = new URL(ended);
    const host = (u) => u.hostname.replace(/^www\./, '');
    const path = (u) => decodeURIComponent(u.pathname).replace(/\/+$/, '').toLowerCase();
    return host(a) === host(b) && path(a) === path(b);
  } catch { return false; }
}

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
  // Named, but something on the page is filled: not proof that this one is open.
  if (text.includes(plain(e.recheck.mark))) return FILLED.test(text) ? 'unknown' : 'live';
  // Absence counts only on the page we asked for, answering as itself.
  if (!samePage(e.recheck.page, page.url)) return 'unknown';
  if (text.length < SHORT_PAGE && NOT_THE_PAGE.test(text)) return 'unknown';
  return 'gone';
}

/**
 * The entries as they stand after today's checks. The input is not changed.
 * @param get (url) => Promise<{ status, text, url? }>, and may throw. `url` is where it ended.
 * @param pause () => Promise, the wait before a second look
 */
export async function recheckListings(entries, today, get, pause = () => new Promise((r) => { setTimeout(r, CONFIRM_MS); })) {
  const log = [];
  const read = async (url) => { try { return await get(url); } catch { return { status: 0, text: '' }; } };
  const seen = new Map();
  const second = new Map();
  const again = (url) => { if (!second.has(url)) second.set(url, pause().then(() => read(url))); return second.get(url); };
  const once = (url) => { if (!seen.has(url)) seen.set(url, read(url)); return seen.get(url); };
  const out = await Promise.all((Array.isArray(entries) ? entries : []).map(async (e) => {
    if (!mayRecheck(e, today)) return e;
    const robots = await once(new URL('/robots.txt', e.recheck.page).href);
    const barred = robots.status === 200 ? !robotsAllows(robots.text, new URL(e.recheck.page).pathname) : robots.status !== 404 && robots.status !== 410;
    let verdict = barred ? 'unknown' : judge(e, robots, await once(e.recheck.page));
    // One reading never closes a role. Two that disagree prove nothing.
    if (verdict === 'gone') {
      const confirmed = judge(e, robots, await again(e.recheck.page));
      if (confirmed !== 'gone') verdict = confirmed;
    }
    log.push({ key: e.key, verdict });
    if (verdict === 'live') return { ...e, verifiedAt: today };
    if (verdict === 'gone') return { ...e, status: 'closed' };
    return e;
  }));
  return { entries: out, log };
}
