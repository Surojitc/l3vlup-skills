/**
 * Phenom career sites: BCG (careers.bcg.com) and any employer whose careers
 * domain runs on Phenom.
 *
 * WHY THIS READER
 * Phenom has no public job API, but every tenant publishes what search
 * engines are meant to read: a job sitemap declared in robots.txt
 * (`{host}/{locale}/sitemap_index.xml`, then `sitemap1.xml` …), one URL per
 * posting with the title in its slug, and on each posting page a schema.org
 * JobPosting block (title, datePosted, place, sometimes validThrough) beside
 * the page's own data object (`phApp.ddo`, the apply link and the location).
 * robots.txt on careers.bcg.com disallows the apply, job cart, chatbot and
 * tracking paths and not `/job/` (read 20 December 2026), so the sitemap and
 * the posting pages are read and nothing under apply ever is.
 *
 * Reading every posting would be ~1,000 page loads a day at BCG. The title in
 * the slug is enough to tell which could be early career, so only those pages
 * are fetched; the collector's own rules then decide on the full title.
 *
 * Pure: the fetch is the caller's. Tested against markup saved from a live page.
 */

const decode = (s) =>
  String(s)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#(\d{2,6});/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ');
// Descriptions arrive escaped (`&lt;p&gt;`), so entities are decoded before tags are stripped, then once more for what the tags held.
const text = (s) => decode(decode(String(s ?? '')).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

/** Every <loc> in a sitemap or sitemap index. */
export function sitemapLocs(xml) {
  return [...String(xml || '').matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => decode(m[1]).replace(/\u200b/g, ''));
}

/** A posting URL's id and the title its slug spells: `/job/58047/Associate-2027-Belgium`. */
export function phenomJobRef(url, postingPath = null) {
  // An employer's own site that is not Phenom's but publishes the same two
  // things, a job sitemap and JobPosting markup (G-Research): its registry row
  // names the path its postings sit under, and the slug is the reference.
  const own = postingPath && !postingPath.includes('(?<') && new RegExp(`${postingPath}([^/?#]+)/?$`).exec(String(url || ''));
  // A path that names its own groups (`(?<slug>..)`, `(?<id>..)`) is matched as
  // written: Barclays puts the city first and the id last, Wells Fargo the id first.
  const named = postingPath?.includes('(?<') ? new RegExp(postingPath).exec(String(url || ''))?.groups : null;
  const m = named ? [url, named.id, named.slug] : postingPath?.includes('(?<') ? null : own ? [own[0], own[1], own[1]] : postingPath ? null : /\/job\/([^/?#]+)\/([^/?#]*)/.exec(String(url || ''));
  if (!m) return null;
  let slug = m[2];
  try {
    slug = decodeURIComponent(slug);
  } catch {
    /* keep it as published */
  }
  return { id: m[1], url: String(url).replace(/\u200b/g, ''), slugTitle: slug.replace(/\u200b/g, '').replace(/[-_]+/g, ' ').trim() };
}

/**
 * The requisition id Workday gives a posting, read off the apply link the
 * employer prints on its own page (never requested). A firm whose board moved
 * from Workday to its own careers site keeps its rows' ids, and so the tracker
 * URLs pinned to them, when its registry row says `idAts: "workday"`.
 */
export function workdayIdFromApply(html) {
  const m = /https:\/\/[a-z0-9.-]+\.myworkday(?:jobs|site)\.com\/[^"'\\\s<]*_([A-Za-z0-9-]+)(?:\/apply|["'\\?])/.exec(String(html || ''));
  return m ? m[1] : null;
}

/**
 * Titles worth a page load. Wider than the collector's early-career test on
 * purpose: "Associate 2027, Belgium" is BCG's graduate seat and only the full
 * rules, with the firm's context, can say so.
 */
/** Seniority the collector would refuse anyway: never worth a page load. */
export const PHENOM_SLUG_SKIP = /\b(senior|sr|manager|managers|director|lead|principal|head|partner|vice president|vp|expert|specialist|leader)\b/i;

/** Whether a posting's slug could be early career: it names a campus word and no senior one. */
export const phenomSlugWanted = (ref) => PHENOM_SLUG_FILTER.test(ref.slugTitle) && !PHENOM_SLUG_SKIP.test(ref.slugTitle);

export const PHENOM_SLUG_FILTER = /\b(intern|interns|internship|internships|graduate|graduates|grad|associate|associates|analyst|student|students|campus|summer|junior|trainee|apprentice|praktik\w*|stagiaire|stage|becari\w*|estagi\w*|新卒|20(2[6-9]|3\d))\b/i;

/**
 * One posting page: the JobPosting block for title, dates and place, the
 * page's data object for the apply link and the city. Null when the page holds
 * neither, which the caller counts as a failed read rather than an empty board.
 */
export function parsePhenomJob(html, url = '') {
  const h = String(html || '');
  let posting = null;
  for (const m of h.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/g)) {
    try {
      const j = JSON.parse(m[1]);
      for (const x of Array.isArray(j) ? j : [j]) if (x && x['@type'] === 'JobPosting') posting = x;
    } catch {
      /* another block, or a malformed one */
    }
  }
  let ddo = null;
  const d = /phApp\.ddo\s*=\s*(\{[\s\S]*?\});\s*phApp\./.exec(h);
  if (d) {
    try {
      ddo = JSON.parse(d[1])?.jobDetail?.data?.job ?? null;
    } catch {
      ddo = null;
    }
  }
  if (!posting && !ddo) return null;
  const ref = phenomJobRef(url);
  const addresses = posting?.jobLocation && (Array.isArray(posting.jobLocation) ? posting.jobLocation[0] : posting.jobLocation)?.address;
  const address = Array.isArray(addresses) ? addresses[0] : addresses;
  // Some boards shout the city ("NEW YORK"): the reader sees a place name.
  const locality = address?.addressLocality;
  const city = locality && locality.length > 3 && locality === locality.toUpperCase() ? locality.toLowerCase().replace(/(^|[\s-])\p{L}/gu, (c) => c.toUpperCase()) : locality;
  const place = [ddo?.city || city, ddo?.country || address?.addressCountry].filter(Boolean).join(', ');
  const id = String(ddo?.jobId ?? posting?.identifier?.value ?? (typeof posting?.identifier === 'string' ? posting.identifier : undefined) ?? ref?.id ?? '');
  const title = text(posting?.title ?? ddo?.title ?? '');
  if (!id || !title) return null;
  return {
    id,
    workdayId: workdayIdFromApply(h) ?? undefined,
    title,
    location: place || (ddo?.multi_location?.[0] ?? ''),
    // The posting page is the link: it is the employer's own, stable, and its
    // button leads to the application, where the apply URL carries tracking.
    url: ref?.url ?? url,
    department: text(ddo?.category ?? posting?.occupationalCategory ?? '') || undefined,
    description: text(posting?.description ?? ddo?.description ?? ''),
    deadline: posting?.validThrough || undefined,
    postedAt: posting?.datePosted || ddo?.postedDate || undefined,
  };
}
