/**
 * Teamtailor and Personio: two hiring systems whose career sites each publish
 * the whole board as one feed, meant to be read by other sites.
 *
 *   Teamtailor  https://{host}/jobs.rss   (its robots.txt also carries a
 *               Content-Signal; a site that says search=no is not read)
 *   Personio    https://{host}/xml
 *
 * Both throw on an answer that is not the feed, so a login page or a new
 * format reads as a failed board and never as a firm with nothing open.
 *
 * Pure: the fetch is the caller's.
 */

const ENTITY = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s) =>
  String(s ?? '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&(amp|lt|gt|quot|apos);/g, (_, n) => ENTITY[n])
    .trim();
const tag = (xml, name) => decode(xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1]);
const day = (s) => { const d = new Date(s); return s && !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 10) : undefined; };

export const teamtailorUrl = (host) => `https://${host}/jobs.rss`;
export function teamtailorToJobs(xml) {
  if (!/<rss\b/.test(String(xml || '')) || !/teamtailor/i.test(xml)) throw new Error('not a Teamtailor feed');
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].flatMap(([, item]) => {
    const url = tag(item, 'link');
    const id = url.match(/\/jobs\/(\d+)/)?.[1];
    const title = tag(item, 'title');
    if (!id || !title) return [];
    const places = [...item.matchAll(/<tt:location>([\s\S]*?)<\/tt:location>/g)].map(([, l]) =>
      [tag(l, 'tt:city') || tag(l, 'tt:name'), tag(l, 'tt:country')].filter(Boolean).join(', '));
    return [{ id, title, url, location: [...new Set(places.filter(Boolean))].join('; '), department: tag(item, 'tt:department') || undefined, postedAt: day(tag(item, 'pubDate')), description: tag(item, 'description') }];
  });
}

export const personioUrl = (host) => `https://${host}/xml`;
export function personioToJobs(xml, host) {
  if (!/<workzag-jobs\b/.test(String(xml || ''))) throw new Error('not a Personio feed');
  return [...xml.matchAll(/<position>([\s\S]*?)<\/position>/g)].flatMap(([, p]) => {
    // The descriptions carry <name> elements of their own: read the fields outside them.
    const head = p.replace(/<jobDescriptions>[\s\S]*?<\/jobDescriptions>/g, '');
    const id = tag(head, 'id'), title = tag(head, 'name');
    if (!id || !title) return [];
    const offices = [...head.matchAll(/<office>([\s\S]*?)<\/office>/g)].map((m) => decode(m[1]));
    const body = [...p.matchAll(/<value>([\s\S]*?)<\/value>/g)].map((m) => decode(m[1])).join('\n');
    return [{ id, title, url: `https://${host}/job/${id}`, location: [...new Set(offices)].join('; '), department: tag(head, 'department') || undefined, postedAt: day(tag(head, 'createdAt')), description: body }];
  });
}

/** A robots.txt whose Content-Signal says the site is not to be indexed for search. */
export const refusesSearch = (robots) => /^\s*content-signal\s*:[^\n]*\bsearch\s*=\s*no\b/im.test(String(robots || ''));
