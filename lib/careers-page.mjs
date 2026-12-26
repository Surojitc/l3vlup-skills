/**
 * Firms whose own careers page lists their vacancies, with no hiring system
 * behind it: most private equity firms, boutiques and smaller funds.
 *
 * WHY THIS READER
 * A survey of 5,019 finance firms' own sites (docs/employer-coverage-2026-12.md)
 * found that the firms still missing from the tracker are mostly not on a
 * hiring system at all. Their vacancies are links on one page. This reads that
 * page: one request for robots.txt and one for the page, a day, per firm.
 *
 * WHAT A REGISTRY ROW SAYS
 *   listUrl          the page
 *   jobPath          a pattern a vacancy's address matches and nothing else does
 *   defaultLocation  where a vacancy is when the page does not say. Required:
 *                    an unknown place would otherwise be published as American
 *   pageMark         text in the page's own markup that is there whether or not
 *                    anything is open. Without it an address that now shows a
 *                    cookie wall or a new design would read as "nothing open"
 *                    and take every listing down
 *
 *   placeNear        'after' or 'before', where the page prints each vacancy's
 *                    place on that side of its link. Absent by default: on a
 *                    page that prints none, the words nearby name some other
 *                    office
 *   titles           { id: name } for a link whose words say nothing ("Graduates")
 *   titleCut         a pattern to remove from a title ("R2378 | London")
 *
 * A vacancy leaves the tracker when its link leaves the page. Closing dates
 * come from the collector's later pass over posting pages, as for every board.
 *
 * Pure: the fetch is the caller's.
 */

const ENTITY = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', middot: '·', rsquo: '’', lsquo: '‘' };
const decode = (s) =>
  String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITY[n.toLowerCase()] ?? m);
const text = (s) => decode(String(s).replace(/<[^>]+>/g, ' ')).replace(/[\u200b\u00ad]/g, '').replace(/\s+/g, ' ').trim();

/** A button's words, or a bare date: never a role's name. */
const NOT_A_TITLE = /^(?:\W*(?:apply|view|read|learn|find|see|show|more|details?|download|open|click|discover|job description|pdf|link|here|en savoir|mehr|weiter|zur)\b.*|[\d\s./:,-]*)$/i;
const isTitle = (s) => s.length >= 5 && s.length <= 140 && !NOT_A_TITLE.test(s);

const lastSegment = (u) => {
  const last = u.pathname.split('/').filter(Boolean).pop() ?? '';
  try { return decodeURIComponent(last); } catch { return last; }
};
export const slugTitle = (u) => {
  const s = lastSegment(u).replace(/\.(?:pdf|html?|aspx|php)$/i, '').replace(/[-_+]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/**
 * A role's name, from the likeliest place to the least: a heading inside the
 * link, the link's own words, the nearest heading above it (a card whose link
 * says only "Apply"), then the address.
 */
function titleOf(inner, before, u) {
  const inside = inner.match(/<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/i);
  if (inside && isTitle(text(inside[1]))) return text(inside[1]);
  const words = text(inner);
  if (isTitle(words)) return words;
  const above = [...before.matchAll(/<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/gi)].pop();
  if (above && isTitle(text(above[1]))) return text(above[1]);
  return slugTitle(u);
}

/**
 * @param {string} html
 * @param {{ listUrl: string, jobPath: string, defaultLocation: string, pageMark: string }} f
 * @param {(text: string) => string} placeIn  the first place named in a text, or ''
 */
export function parseCareersPage(html, f, placeIn = () => '') {
  if (!f.defaultLocation || !f.pageMark || !f.jobPath) throw new Error('a careers page needs jobPath, defaultLocation and pageMark');
  if (!String(html || '').includes(f.pageMark)) throw new Error('the careers page has changed shape');
  const src = String(html).replace(/<!--[\s\S]*?-->|<(script|style|svg|noscript|template)\b[\s\S]*?<\/\1>/gi, ' ');
  const path = new RegExp(f.jobPath, 'i');
  const links = [];
  for (const m of src.matchAll(/<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>/gi)) {
    let u;
    try { u = new URL(decode(m[1] ?? m[2]).trim(), f.listUrl); } catch { continue; }
    u.hash = '';
    if (!/^https?:$/.test(u.protocol) || !path.test(u.href)) continue;
    links.push({ u, inner: m[3], start: m.index, end: m.index + m[0].length });
  }
  const jobs = new Map();
  links.forEach((l, i) => {
    // A row may link twice, the role and then its place (Heitman): the row ends
    // at the first link to somewhere else.
    const from = links[i - 1]?.end ?? Math.max(0, l.start - 1500);
    const until = links.slice(i + 1).find((n) => n.u.href !== l.u.href)?.start ?? l.end + 600;
    const id = lastSegment(l.u).toLowerCase().replace(/\.(?:pdf|html?|aspx|php)$/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 90);
    const full = titleOf(l.inner, src.slice(Math.max(from, l.start - 1500), l.start), l.u);
    const title = f.titles?.[id] ?? (f.titleCut ? full.replace(new RegExp(f.titleCut, 'i'), '').trim() : full);
    if (!id || !title || jobs.has(id)) return;
    const near = f.placeNear === 'before'
      ? text(src.slice(Math.max(from, l.start - 1500), l.start))
      : `${text(l.inner)} | ${text(src.slice(l.end, Math.min(until, l.end + 600)))}`;
    jobs.set(id, { id, title, url: l.u.href, location: placeIn(full) || (f.placeNear && placeIn(near)) || f.defaultLocation, description: '' });
  });
  return [...jobs.values()];
}
