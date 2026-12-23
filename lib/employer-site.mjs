/**
 * Employers' own careers sites, for firms whose applications run on Workday.
 *
 * WHY THIS READER
 * Since 2 December 2026 Workday has answered automated reads of its shared
 * shards with a challenge, and that is its decision to make: nothing here
 * tries to pass it (docs/collector-operations-2026-12.md). But several of the
 * same employers run a careers site of their own in front of Workday, publish
 * a sitemap of every posting for search engines to read, and allow the posting
 * paths in robots.txt. This reads those pages, on the employer's own domain,
 * and never requests a Workday host.
 *
 * WHY THE ROWS KEEP THEIR IDS
 * Each posting page's Apply button links to the Workday posting, and the end
 * of that link is the id the Workday reader gave the row
 * (`…/Analyst_JR-0000143534-1/apply`). Read off the page as text, it makes this
 * the same row it always was: same id, same tracker URL, confirmed again. A page
 * with no such link is not published, because a second id would give one role
 * two tracker URLs.
 *
 * WHAT A REGISTRY ROW STATES
 *   sitemap      the job sitemap (or index) on the employer's own domain
 *   jobPath      a regular expression a posting URL matches; group 1 is the title
 *   sitemapPath  optional: which sitemaps of an index hold postings
 *   tenant       the Workday tenant, which the Apply link must name
 *   idAts        "workday", so the ids above are kept
 *   markup       "microdata" for a SAP SuccessFactors site whose search page is
 *                drawn in the browser (HSBC): the posting page states its facts
 *                as schema.org microdata, there is no Workday posting behind
 *                it, and the number ending its address is the site's own job id
 *
 * Pure: the fetch is the caller's.
 */
import { sitemapLocs, phenomSlugWanted, parsePhenomJob } from './phenom.mjs';

const decodeEntities = (s) =>
  String(s ?? '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
const text = (s) => decodeEntities(decodeEntities(s).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

const WORKDAY_HOST = /(^|\.)(myworkdayjobs|myworkdaysite)\.com$/i;

/** True for a host this reader must never request. */
export function isWorkdayUrl(url) {
  try {
    return WORKDAY_HOST.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** Postings in a sitemap's URLs, one per URL, with the title each slug spells. */
export function employerJobRefs(locs, jobPath) {
  const re = new RegExp(jobPath, 'i');
  const refs = new Map();
  for (const url of locs) {
    const m = re.exec(url);
    if (!m || refs.has(url) || isWorkdayUrl(url)) continue;
    let slug = m[1] ?? '';
    try {
      slug = decodeURIComponent(slug);
    } catch {
      /* keep it as published */
    }
    refs.set(url, { url, slugTitle: slug.replace(/[-_]+/g, ' ').trim() });
  }
  return [...refs.values()];
}

/** Which of a sitemap index's sitemaps to read: those named by `sitemapPath`, or all. */
export function employerSitemaps(locs, sitemapPath) {
  const maps = locs.filter((u) => /\.xml(\.gz)?(\?|$)/i.test(u) && !isWorkdayUrl(u));
  return sitemapPath ? maps.filter((u) => new RegExp(sitemapPath, 'i').test(u)) : maps;
}

/**
 * Slugs worth a page load: the Phenom reader's filter, plus the words UK
 * programmes use for a campus seat. "2027 Placement", "Spring Week" and
 * "Apprenticeship" name no intern, analyst or graduate.
 */
const UK_CAMPUS = /\b(placement|apprenticeships?|spring (?:week|insight|programme|intern\w*)|insight (?:week|day|programme)|off cycle|industrial)\b/i;
const SENIOR_SLUG = /\b(senior|sr|manager|director|lead|principal|head|vice president|vp|avp)\b/i;
export const employerSlugWanted = (ref) =>
  phenomSlugWanted(ref) || (UK_CAMPUS.test(ref.slugTitle) && !SENIOR_SLUG.test(ref.slugTitle));

/**
 * The id the Workday reader gave this posting, and the place its address names,
 * read from the page's own link to it, or null. `expect` is the requisition number the page states; where a
 * page links to several postings only the one it is about counts.
 */
export function workdayRefFromPage(html, tenant, expect) {
  const page = decodeEntities(html).replace(/\\\//g, '/');
  const found = [];
  for (const m of page.matchAll(/https?:\/\/([\w.-]*(?:myworkdayjobs|myworkdaysite)\.com)(\/[^\s"'<>\\]*)/gi)) {
    const [, host, rest] = m;
    const path = rest.split(/[?#]/)[0];
    if (!/\/job\//.test(path)) continue;
    const t = String(tenant).toLowerCase();
    const named = host.toLowerCase().startsWith(`${t}.`) || path.toLowerCase().includes(`/recruiting/${t}/`);
    if (!named) continue;
    const applies = /\/apply\/?$/.test(path);
    const last = path.replace(/\/apply\/?$/, '').replace(/\/$/, '').split('/').pop();
    if (!last.includes('_')) continue;
    found.push({ id: last.split('_').pop(), applies, place: path.split('/job/')[1].split('/')[0] });
  }
  if (!found.length) return null;
  // A site may state the number with the title after it ("R2269 Quantitative Researcher").
  const base = expect ? String(expect).trim().split(/\s+/)[0].toLowerCase() : null;
  if (base) return found.find((f) => f.id.toLowerCase() === base || f.id.toLowerCase().startsWith(`${base}-`)) ?? null;
  const pool = found.some((f) => f.applies) ? found.filter((f) => f.applies) : found;
  // Two different postings and no number to choose by: publish neither.
  return new Set(pool.map((f) => f.id)).size === 1 ? pool[0] : null;
}

/** "Westlake-TX" in a Workday address, as a place: the last resort where the page states none. */
function placeFromPath(segment) {
  const words = String(segment ?? '').replace(/-+/g, ' ').trim();
  return words.replace(/ ([A-Z]{2})$/, ', $1');
}

function jobPostingOf(html) {
  for (const m of String(html).matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const j = JSON.parse(m[1]);
      const list = Array.isArray(j) ? j : Array.isArray(j?.['@graph']) ? j['@graph'] : [j];
      const posting = list.find((x) => x?.['@type'] === 'JobPosting');
      if (posting) return posting;
    } catch {
      /* another block, or a malformed one: the page's own heading is read instead */
    }
  }
  return null;
}

const REGION_NAMES = new Intl.DisplayNames(['en'], { type: 'region' });
/** A country as a name: "HK" read as a US state code would put a Hong Kong seat on the US board. */
function countryName(value) {
  const c = text(typeof value === 'object' ? value?.name : value);
  if (!/^[A-Z]{2}$/.test(c)) return c;
  try {
    return REGION_NAMES.of(c) ?? c;
  } catch {
    return c;
  }
}
/** A region as published, unless it is a bare number (ING states Milan's as "09"). */
const regionPart = (value) => (/^\d+$/.test(text(value)) ? '' : text(value));

/**
 * A SuccessFactors posting page, read from its microdata. The id is the job
 * number ending the address, the one lib/successfactors.mjs would give it.
 */
export function parseMicrodataJob(html, url) {
  const h = String(html || '');
  const id = /\/job\/[^?#]*?\/(\d+)\/?(?:[?#]|$)/.exec(url)?.[1];
  const meta = (name) => text(new RegExp(`<meta[^>]*\\bitemprop="${name}"[^>]*\\bcontent="([^"]*)"`, 'i').exec(h)?.[1] ?? '');
  const title = text(/<(\w+)[^>]*\bitemprop="title"[^>]*>([\s\S]*?)<\/\1>/i.exec(h)?.[2] ?? '');
  if (!id || !title) return null;
  // The parts are cut to four letters outside North America ("Hong", "Duba"),
  // so a region is kept only for a US or Canadian state. "Any" is a seat open
  // to several places. Some pages state one line instead: "Singapore, SG, 018983".
  const country = meta('addressCountry');
  const line = meta('streetAddress').split(',').map((x) => x.trim()).filter((x) => x && !/^[\d-]+$/.test(x)).map((x, i) => (i ? countryName(x) : x));
  const parts = country
    ? [/^any$/i.test(meta('addressLocality')) ? '' : meta('addressLocality'), /^(US|CA)$/.test(country) ? regionPart(meta('addressRegion')) : '', countryName(country)]
    : line;
  const described = /\bitemprop="description"[^>]*>([\s\S]*?)<div[^>]*class="[^"]*(?:applylink|jobmarkets|job-location)/i.exec(h)?.[1] ?? '';
  return {
    id,
    title,
    location: [...new Set(parts.filter(Boolean))].join(', '),
    url,
    department: undefined,
    description: text(described),
    deadline: meta('validThrough') || undefined,
    postedAt: meta('datePosted') || undefined,
  };
}

/** One posting page as the collector's job, or null where it cannot be identified. */
export function parseEmployerJob(html, url, { tenant, markup }) {
  if (markup === 'microdata') return parseMicrodataJob(html, url);
  const h = String(html || '');
  const posting = jobPostingOf(h);
  // A Phenom page without JobPosting markup (State Street) carries a data object.
  const phenom = posting ? null : parsePhenomJob(h, url);
  // Markup that will not parse as JSON (an unescaped quote in a description) still states these plainly.
  const field = (name) => (posting ? undefined : new RegExp(`"@type"\\s*:\\s*"JobPosting"[\\s\\S]*?"${name}"\\s*:\\s*"([^"]*)"`).exec(h)?.[1]);
  const stated = posting?.identifier?.value ?? (typeof posting?.identifier === 'string' ? posting.identifier : undefined);
  const ref = workdayRefFromPage(h, tenant, stated);
  if (!ref) return null;
  const title = text(posting?.title ?? phenom?.title ?? field('title') ?? /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(h)?.[1] ?? '');
  if (!title) return null;
  // `address` is an object on most sites and a list of one on others.
  const places = [posting?.jobLocation ?? []].flat().flatMap((l) => [l?.address ?? []].flat()).filter(Boolean);
  const place = places.length
    ? [...new Set([places[0].addressLocality ?? places[0].name, regionPart(places[0].addressRegion), countryName(places[0].addressCountry)].map(text).filter(Boolean))].join(', ')
    : phenom?.location || [field('addressLocality'), countryName(field('addressCountry'))].filter(Boolean).join(', ');
  return {
    id: ref.id,
    title,
    location: place || placeFromPath(ref.place),
    url,
    department: text(posting?.occupationalCategory ?? phenom?.department ?? '') || undefined,
    description: text(posting?.description ?? phenom?.description ?? ''),
    deadline: posting?.validThrough || undefined,
    postedAt: posting?.datePosted || phenom?.postedAt || field('datePosted') || undefined,
  };
}

export { sitemapLocs };
