/**
 * The Research Index collector's rules, as pure functions.
 *
 * WHAT IT DOES
 * Reads the RSS or Atom feed each approved publisher offers
 * (data/research-sources.json) and keeps, for each item, three things the
 * publisher put in its own feed for exactly this use: the title, the link and
 * the date. Nothing else is read out of an item. A description, a summary, an
 * image, an enclosure, the author's text: none of it is parsed, so none of it
 * can be kept, published or shown. l3vlup.com renders the titles as links to
 * the publisher's own page (lib/research-index.ts there).
 *
 * WHAT IT REFUSES
 * - A source whose host lib/restricted-hosts.mjs does not call `allowed`.
 * - A feed path the host's robots.txt disallows for every agent.
 * - An item whose link leaves the source's own hosts: a feed that starts
 *   pointing somewhere else is not that publisher's research.
 * - Anything but https.
 *
 * HOW THE WINDOW WORKS
 * Each run is merged with the last published file, so a quiet feed does not
 * empty the shelf. An item keeps the date its first sighting gave it. Items
 * older than WINDOW_DAYS by their own date (or, with none, by first sighting)
 * fall out; each source keeps at most PER_SOURCE of its newest.
 */

// A year and a month, so the index keeps a six-month archive that everyone
// can read (the site opens a dated record to every reader at six months old,
// docs/research-index-2026-12.md in the site repo) and a year of history behind it.
export const WINDOW_DAYS = 400;
export const PER_SOURCE = 60;
export const MAX_TITLE_CHARS = 280;

/** FNV-1a, 32-bit, hex: a stable id with no dependency. */
export function fnv1a(input) {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', hellip: '…' };

export function decodeText(s) {
  if (s == null) return '';
  let out = String(s).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  for (let pass = 0; pass < 2; pass++) {
    out = out
      .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
      .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
      .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);
  }
  return out.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
}

/** The first element of a tag in a block, or null. Namespaced tags (dc:date) work as written. */
function pick(block, tag) {
  const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'i').exec(block);
  return m ? m[1] : null;
}

/** An Atom entry's link: rel="alternate" or no rel, the href attribute. */
function atomLink(block) {
  const links = [...block.matchAll(/<link\b([^>]*?)\/?>/gi)].map((m) => m[1]);
  const attr = (a, name) => (new RegExp(`${name}\\s*=\\s*["']([^"']+)["']`, 'i').exec(a) ?? [])[1];
  const alt = links.find((a) => !attr(a, 'rel') || attr(a, 'rel') === 'alternate');
  return alt ? attr(alt, 'href') : null;
}

/**
 * Title, link and date from each item or entry. RSS 2.0, RSS 1.0 (RDF) and
 * Atom. Nothing else is extracted.
 */
export function parseFeed(xml) {
  const text = String(xml ?? '');
  const out = [];
  const blocks = [...text.matchAll(/<item\b([^>]*)>([\s\S]*?)<\/item>/gi)].map((m) => ({ kind: 'rss', attrs: m[1], body: m[2] }));
  if (!blocks.length) for (const m of text.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)) blocks.push({ kind: 'atom', body: m[1] });
  for (const { kind, attrs = '', body } of blocks) {
    const title = decodeText(pick(body, 'title'));
    let link = kind === 'atom' ? atomLink(body) : decodeText(pick(body, 'link'));
    if (!link && kind === 'rss') {
      const about = /rdf:about\s*=\s*["']([^"']+)["']/i.exec(attrs);
      if (about) link = about[1];
    }
    if (!link) {
      const guid = decodeText(pick(body, 'guid'));
      if (/^https?:\/\//.test(guid)) link = guid;
    }
    const rawDate = decodeText(pick(body, 'pubDate') ?? pick(body, 'dc:date') ?? pick(body, 'published') ?? pick(body, 'updated'));
    if (!title || !link) continue;
    out.push({ title, link: decodeText(link), rawDate: rawDate || null });
  }
  return out;
}

/** A feed's date as ISO, or null. Not after `now`: a future date is a typo. */
export function feedDate(raw, now = new Date()) {
  if (!raw) return null;
  const t = Date.parse(raw.replace(/\s+Z$/, ' GMT'));
  if (Number.isNaN(t)) return null;
  if (t > now.getTime() + 36 * 3600e3) return null;
  return new Date(t).toISOString();
}

/** A date the publisher wrote into the URL (…-20261215.html, /2026/12/15/), or null. */
export function dateFromUrl(url) {
  const a = /(?:^|[^0-9])(20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?:\.html?|\/|$)/.exec(url);
  const b = /\/(20\d{2})\/(0[1-9]|1[0-2])\/(0[1-9]|[12]\d|3[01])\//.exec(url);
  const m = a ?? b;
  return m ? `${m[1]}-${m[2]}-${m[3]}T00:00:00.000Z` : null;
}

const TRACKING = /^(utm_[a-z]+|ref|ref_src|source|publication_id|post_id|isFreemail|r|triedRedirect|s)$/i;

/** https, no fragment, no tracking parameters. Null when it is not a URL we may link. */
export function normaliseUrl(link) {
  let u;
  try {
    u = new URL(link.trim());
  } catch {
    return null;
  }
  if (u.protocol === 'http:') u.protocol = 'https:';
  if (u.protocol !== 'https:') return null;
  u.hash = '';
  for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
  return u.toString();
}

export const hostOf = (url) => new URL(url).hostname.toLowerCase().replace(/^www\./, '');

/** Whether a link belongs to one of the source's own hosts (or a subdomain of one). */
export function onSourceHost(url, hosts) {
  const h = hostOf(url);
  return hosts.some((x) => {
    const host = x.toLowerCase().replace(/^www\./, '');
    return h === host || h.endsWith(`.${host}`);
  });
}

/** The fields of a source the site may publish: its identity and lenses, never its feed URL. */
export const PUBLIC_SOURCE_FIELDS = ['id', 'name', 'kind', 'type', 'home', 'audiences', 'assetClasses', 'sectors', 'regions', 'seats', 'atlas', 'primer'];
export const publicSource = (s) => Object.fromEntries(PUBLIC_SOURCE_FIELDS.filter((k) => s[k] !== undefined).map((k) => [k, s[k]]));

/** Every rule a registry entry must meet before it is read. */
export function registryProblems(s) {
  const out = [];
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s.id ?? '')) out.push('id is not kebab-case');
  if (!s.name) out.push('name missing');
  for (const k of ['home', 'feed']) {
    try {
      if (new URL(s[k]).protocol !== 'https:') out.push(`${k} is not https`);
    } catch {
      out.push(`${k} is not a URL`);
    }
  }
  if (!Array.isArray(s.hosts) || !s.hosts.length) out.push('hosts missing');
  else {
    try {
      if (!onSourceHost(s.home, s.hosts)) out.push('home is not on its own hosts');
    } catch {
      /* reported above */
    }
  }
  if (!['institution', 'independent', 'firm'].includes(s.kind)) out.push('unknown kind');
  if (s.method !== undefined && !METHODS.includes(s.method)) out.push('unknown method');
  if (s.method === 'substack') {
    try {
      if (new URL(s.feed).pathname !== '/api/v1/archive') out.push('a substack feed is the publication\'s /api/v1/archive');
    } catch {
      /* reported above */
    }
  }
  if ((s.method === 'sitemap' || s.method === 'listing' || s.method === 'beehiiv')) {
    try {
      new RegExp(s.path ?? '');
      if (!String(s.path ?? '').startsWith('^/')) out.push('path must be a pattern anchored at ^/');
    } catch {
      out.push('path is not a valid pattern');
    }
  }
  if (!s.basis) out.push('basis missing: say why reading this feed is permitted');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s.checkedOn ?? '')) out.push('checkedOn missing');
  if (s.titleStrip) {
    try {
      new RegExp(s.titleStrip);
    } catch {
      out.push('titleStrip is not a valid pattern');
    }
  }
  if (s.include) {
    try {
      new RegExp(s.include, 'i');
    } catch {
      out.push('include is not a valid pattern');
    }
  }
  for (const k of ['audiences', 'regions', 'atlas']) if (!Array.isArray(s[k]) || !s[k].length) out.push(`${k} missing`);
  for (const k of ['assetClasses', 'sectors', 'seats']) if (!Array.isArray(s[k])) out.push(`${k} missing`);
  return out;
}

/**
 * One feed's items, ready to merge: on the source's hosts, https, within the
 * source's topic filter, each with an id from its normalised URL.
 */
export function itemsFromFeed(source, xml, now = new Date()) {
  const include = source.include ? new RegExp(source.include, 'i') : null;
  const seen = new Set();
  const out = [];
  for (const raw of parseFeed(xml)) {
    const url = normaliseUrl(raw.link);
    if (!url || !onSourceHost(url, source.hosts)) continue;
    if (seen.has(url)) continue;
    seen.add(url);
    const title = raw.title.length > MAX_TITLE_CHARS ? `${raw.title.slice(0, MAX_TITLE_CHARS - 1).trimEnd()}…` : raw.title;
    if (include && !include.test(title)) continue;
    out.push({
      id: fnv1a(url),
      sourceId: source.id,
      title,
      url,
      host: hostOf(url),
      date: feedDate(raw.rawDate, now) ?? dateFromUrl(url),
      firstSeen: now.toISOString(),
    });
  }
  return out;
}

/**
 * Today's items merged with the last published ones. A known item keeps its
 * first sighting (and its date, if today's feed lost it). Sources no longer
 * in the registry drop out. The window and the per-source cap apply last.
 */
export function mergeItems(previous, fresh, sourceIds, now = new Date(), authoritative = new Set()) {
  const byId = new Map();
  // An authoritative source (a Substack archive, which says which posts are
  // free) replaces its own published items: one that has gone behind the
  // paywall, or that an older feed-based run collected while paid, drops out.
  const freshIds = new Set(fresh.map((f) => f.id));
  for (const p of previous ?? []) {
    if (!sourceIds.has(p.sourceId)) continue;
    if (authoritative.has(p.sourceId) && !freshIds.has(p.id)) continue;
    byId.set(p.id, p);
  }
  for (const f of fresh) {
    const p = byId.get(f.id);
    byId.set(f.id, p ? { ...f, firstSeen: p.firstSeen, date: f.date ?? p.date ?? null } : f);
  }
  const cutoff = now.getTime() - WINDOW_DAYS * 86400e3;
  const when = (i) => Date.parse(i.date ?? i.firstSeen);
  const kept = [...byId.values()].filter((i) => when(i) >= cutoff).sort((a, b) => when(b) - when(a) || a.id.localeCompare(b.id));
  const perSource = new Map();
  return kept.filter((i) => {
    const n = (perSource.get(i.sourceId) ?? 0) + 1;
    perSource.set(i.sourceId, n);
    return n <= PER_SOURCE;
  });
}

/**
 * Whether robots.txt lets any agent fetch this path. Reads the `*` group only
 * (the collector names itself, but a publisher that bars everyone bars us too):
 * the longest matching Allow or Disallow wins, as Google and RFC 9309 read it.
 */
export function robotsAllows(robotsTxt, path) {
  if (!robotsTxt) return true;
  const groups = [];
  let current = null;
  let lastWasAgent = false;
  for (const line of robotsTxt.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z-]+)\s*:\s*(.*?)\s*(?:#.*)?$/.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const val = m[2];
    if (key === 'user-agent') {
      if (!lastWasAgent) groups.push((current = { agents: [], rules: [] }));
      current.agents.push(val.toLowerCase());
      lastWasAgent = true;
    } else {
      lastWasAgent = false;
      if (current && (key === 'allow' || key === 'disallow')) current.rules.push({ allow: key === 'allow', path: val });
    }
  }
  const star = groups.filter((g) => g.agents.includes('*')).flatMap((g) => g.rules);
  let best = null;
  for (const r of star) {
    if (!r.path) continue;
    const pattern = new RegExp('^' + r.path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$'));
    if (pattern.test(path) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
  }
  return best ? best.allow : true;
}

/**
 * Whether a run is fit to replace the published file. A run where most feeds
 * failed is a network problem, not a quiet week, and publishing it would empty
 * shelves the site shows.
 */
export function runVerdict({ attempted, answered, items }) {
  const problems = [];
  if (attempted === 0) problems.push('no source was attempted');
  if (answered < Math.ceil(attempted / 2)) problems.push(`only ${answered} of ${attempted} feeds answered`);
  if (items.length < 40) problems.push(`only ${items.length} items`);
  return { ok: problems.length === 0, problems };
}

/* ------------------------------------------------------ investor days -- */

/**
 * Investor days, from SEC EDGAR full-text search.
 *
 * A company holding an investor day, analyst day or capital markets day
 * usually files the presentation under Item 7.01 of an 8-K. The search is run
 * for the phrase in the 8-K's own cover document, which says what it attaches
 * ("a copy of the investor day presentation is furnished as Exhibit 99.1"),
 * because the exhibits themselves are too often a press release that merely
 * mentions one. Precision over recall: a filing that does not say so in its
 * cover is missed rather than guessed at.
 *
 * Only companies held by a manager in data/funds.auto.json count, about
 * thirteen hundred tickers, so the shelf is the companies professional
 * investors actually own rather than every filer. The item links to the
 * filing's index on sec.gov, where the exhibits are; nothing is downloaded.
 */
export const INVESTOR_DAY_QUERIES = ['"investor day presentation"', '"analyst day presentation"', '"capital markets day"'];

/** Tickers held by any tracked manager in its latest 13F. */
export function heldTickers(funds) {
  const out = new Set();
  for (const m of funds?.managers ?? []) for (const h of m.latest?.holdings ?? []) if (h.ticker) out.add(String(h.ticker).toUpperCase());
  return out;
}

const KEEP_UPPER = new Set(['US', 'USA', 'UK', 'AI', 'NV', 'SA', 'AG', 'SE', 'LP', 'II', 'III', 'IV']);
const SUFFIX = { INC: 'Inc.', 'INC.': 'Inc.', CO: 'Co', 'CO.': 'Co.', CORP: 'Corp', 'CORP.': 'Corp.', LTD: 'Ltd', 'LTD.': 'Ltd.', PLC: 'plc', LLC: 'LLC', HOLDINGS: 'Holdings', GROUP: 'Group' };

/** EDGAR's upper-case conformed name, as a reader writes it: "ALASKA AIR GROUP, INC." to "Alaska Air Group, Inc.". */
export function tidyCompanyName(raw) {
  const name = String(raw).replace(/\s*\/[A-Z]{2}\/?$/, '').replace(/\s+/g, ' ').trim();
  return name
    .split(' ')
    .map((w, i) => {
      const bare = w.replace(/[,]$/, '');
      const comma = w.endsWith(',') ? ',' : '';
      if (SUFFIX[bare]) return SUFFIX[bare] + comma;
      if (bare !== bare.toUpperCase()) return w;
      // A short initialism stays: the first word (KBR, AAR) or one with no vowel (SLB).
      if (KEEP_UPPER.has(bare) || /^[A-Z]+&[A-Z]+$/.test(bare) || (bare.length <= 3 && /^[A-Z&]+$/.test(bare) && (i === 0 || !/[AEIOU]/.test(bare)))) return w;
      return bare.charAt(0) + bare.slice(1).toLowerCase().replace(/([-&.'])([a-z])/g, (_, p, c) => p + c.toUpperCase()) + comma;
    })
    .join(' ');
}

/** The filing index on sec.gov for an accession number and a CIK. */
export function filingIndexUrl(cik, adsh) {
  return `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${adsh.replace(/-/g, '')}/${adsh}-index.htm`;
}

/**
 * Items from one or more EDGAR full-text search responses: the 8-K cover
 * documents filed under Item 7.01 by a held company, one per filing, titled
 * "<Company> investor day presentation" and dated by the filing date.
 */
export function investorDayItems(source, responses, held, now = new Date()) {
  const seen = new Set();
  const out = [];
  // Newest first, so the one filing a company keeps in any 30 days is its latest
  // (a company often files the deck and a revised deck the same week).
  const hits = responses.flatMap((r) => r?.hits?.hits ?? []).sort((a, b) => String(b._source?.file_date).localeCompare(String(a._source?.file_date)));
  const lastByCik = new Map();
  {
    for (const hit of hits) {
      const s = hit._source ?? {};
      if (s.file_type !== '8-K' || !(s.items ?? []).includes('7.01')) continue;
      if (!/^\d{10}-\d{2}-\d{6}$/.test(s.adsh ?? '') || seen.has(s.adsh)) continue;
      const display = s.display_names?.[0] ?? '';
      const m = display.match(/^(.*?)\s+\(([A-Z0-9.\-, ]+)\)\s+\(CIK/);
      if (!m) continue;
      const tickers = m[2].split(/,\s*/).map((t) => t.trim().toUpperCase());
      if (!tickers.some((t) => held.has(t))) continue;
      const cik = s.ciks?.[0];
      if (!cik || !/^\d{4}-\d{2}-\d{2}$/.test(s.file_date ?? '')) continue;
      seen.add(s.adsh);
      const last = lastByCik.get(cik);
      if (last && Date.parse(last) - Date.parse(s.file_date) < 30 * 86400e3) continue;
      lastByCik.set(cik, s.file_date);
      const url = filingIndexUrl(cik, s.adsh);
      out.push({
        id: fnv1a(url),
        sourceId: source.id,
        title: `${tidyCompanyName(m[1])} investor day presentation`,
        url,
        host: hostOf(url),
        date: s.file_date,
        firstSeen: now.toISOString(),
      });
    }
  }
  return out;
}

/** The search URL for one query over a window ending today. */
export function investorDaySearchUrl(query, now, from = 0, days = WINDOW_DAYS) {
  const end = now.toISOString().slice(0, 10);
  const start = new Date(now.getTime() - days * 86400e3).toISOString().slice(0, 10);
  const q = new URLSearchParams({ q: query, forms: '8-K', dateRange: 'custom', startdt: start, enddt: end });
  if (from) q.set('from', String(from));
  return `https://efts.sec.gov/LATEST/search-index?${q}`;
}


// ── Publishers with no feed: a sitemap or a dated listing ──────────────────
//
// Several of the largest private-markets houses publish research steadily and
// offer no RSS (EQT, Hamilton Lane, Bessemer, Ares, First Round's Review), and
// Oaktree publishes its memos on one dated listing page. Two readers cover them
// without anyone adding links by hand.
//
// `sitemap`: the sitemap the publisher serves for search engines is read, URLs
// under the source's research path (`path`, anchored at ^/) are kept, and a URL
// the collector has not examined before is new. Each new page is requested
// once, for two things in its head: its title (og:title, else <title>) and its
// publication date (article:published_time, JSON-LD datePublished, else the
// first <time datetime>). A sitemap's lastmod says when a page last changed,
// not when it was published (two of these publishers restamp it in bulk), so
// it only orders which new pages are read first and is never a date. A page
// with no publication date is not kept: an undated page would read as new
// every time. At most SITEMAP_PAGES_PER_RUN pages a source a run, a second
// apart, each path checked against robots.txt.
//
// `listing`: one page carrying links under `path`, each followed within a
// short distance by a <time datetime>. The link text is the title and the
// time is the date. No item page is requested.
//
// Either way the item kept is the same three things a feed gives: title, link
// and date.

//
// `substack`: the publication's own archive endpoint (`/api/v1/archive`), the
// one its archive page reads. Each post says who may read it; only posts open
// to everyone (`audience: "everyone"`) are kept, so the index never lists a
// post a reader would meet behind a paywall. The feed is the archive URL.
//
// `beehiiv`: the publication's sitemap, read like `sitemap` (new `/p/` pages
// only, six a run), and each post page kept only when the page itself marks
// the post free (`"audience":"free"`); a premium post is dropped, and so is a
// page that says nothing either way.

export const METHODS = ['edgar-investor-days', 'sitemap', 'listing', 'substack', 'beehiiv'];
// The endpoint refuses more than 25 a request (HTTP 400 at 50).
export const SUBSTACK_LIMIT = 25;

/** The archive endpoint for a Substack publication's home page. */
export function substackArchiveUrl(home, limit = SUBSTACK_LIMIT) {
  return `${new URL(home).origin}/api/v1/archive?sort=new&limit=${limit}`;
}

/**
 * Whether a Substack archive response is one we understand: a list of posts
 * (bare, or under `posts`) each of which says its audience. Anything else is a
 * failed read, never an authoritative "nothing free", so a change to the
 * endpoint keeps a source's published items instead of emptying it.
 */
export function substackShapeOk(json) {
  const posts = Array.isArray(json) ? json : Array.isArray(json?.posts) ? json.posts : null;
  return Array.isArray(posts) && posts.every((p) => typeof p?.audience === 'string');
}

/** A Substack archive response's free posts as items: open to everyone, on the source's hosts, dated. */
export function substackItems(source, json, now = new Date()) {
  const posts = Array.isArray(json) ? json : Array.isArray(json?.posts) ? json.posts : [];
  const include = source.include ? new RegExp(source.include, 'i') : null;
  const out = [];
  const seen = new Set();
  for (const p of posts) {
    if (p?.audience !== 'everyone') continue;
    if (p.type && !['newsletter', 'thread'].includes(p.type)) continue;
    const url = normaliseUrl(p.canonical_url ?? '');
    if (!url || !onSourceHost(url, source.hosts) || seen.has(url)) continue;
    let title = decodeText(String(p.title ?? '')).replace(/\s+/g, ' ').trim();
    if (source.titleStrip) title = title.replace(new RegExp(source.titleStrip), '').trim();
    if (!title || (include && !include.test(title))) continue;
    const date = p.post_date ? feedDate(p.post_date, now) : null;
    if (!date) continue;
    seen.add(url);
    out.push({
      id: fnv1a(url),
      sourceId: source.id,
      title: title.length > MAX_TITLE_CHARS ? `${title.slice(0, MAX_TITLE_CHARS - 1).trimEnd()}…` : title,
      url,
      host: hostOf(url),
      date,
      firstSeen: now.toISOString(),
    });
  }
  return out;
}

/** What a Beehiiv post page says about who may read it: 'free', 'premium' or another word, or null. */
export function beehiivAudience(html) {
  return /"audience"\s*:\s*"([a-z_]+)"/i.exec(html ?? '')?.[1]?.toLowerCase() ?? null;
}
export const SITEMAP_PAGES_PER_RUN = 6;

/** Every <url> in a sitemap urlset: its location and lastmod, nothing else. */
export function sitemapEntries(xml) {
  const out = [];
  const re = /<url>([\s\S]*?)<\/url>/gi;
  let m;
  while ((m = re.exec(xml ?? ''))) {
    const loc = /<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]]+?)\s*(?:\]\]>)?\s*<\/loc>/i.exec(m[1])?.[1];
    if (!loc) continue;
    const lastmod = /<lastmod>\s*([^<]+?)\s*<\/lastmod>/i.exec(m[1])?.[1] ?? null;
    out.push({ loc: decodeText(loc), lastmod });
  }
  return out;
}

/**
 * The new pages to read this run: on the source's hosts, under its research
 * path, not seen before, most recently modified first, at most `limit`.
 */
export function sitemapCandidates(source, entries, seen, limit = SITEMAP_PAGES_PER_RUN) {
  const path = new RegExp(source.path);
  const out = [];
  const taken = new Set();
  for (const e of entries) {
    const url = normaliseUrl(e.loc);
    if (!url || !onSourceHost(url, source.hosts)) continue;
    const id = fnv1a(url);
    if (seen.has(id) || taken.has(id)) continue;
    if (!path.test(new URL(url).pathname)) continue;
    taken.add(id);
    out.push({ url, id, lastmod: e.lastmod ? Date.parse(e.lastmod) || 0 : 0 });
  }
  return out.sort((a, b) => b.lastmod - a.lastmod || a.url.localeCompare(b.url)).slice(0, limit);
}

/**
 * Whether a sitemap page that was asked for is done with, or worth asking
 * again next run. Until January 2027 a page was marked seen before it was
 * requested, so a timeout, a 429 or a 5xx on the one request a new research
 * title ever gets lost that title for good ("not asked for again"). Now an
 * answer that says something about the page (a 200, whether or not it reads
 * as an item, or a 4xx other than 429) settles it; a failure that says
 * nothing about it is kept in `unresolved` with a count and asked again on
 * the next run, the board-book collector's pattern, until PAGE_TRIES runs
 * have failed, when it is settled so a page that never answers does not take
 * one of SITEMAP_PAGES_PER_RUN's slots forever. Mutates `seen` and
 * `unresolved`; returns 'settled', 'retry' or 'given-up'.
 */
export const PAGE_TRIES = 3;
export const transientStatus = (status) => !status || status === 429 || status >= 500;
export function settlePage({ seen, unresolved, id, status, tries = PAGE_TRIES }) {
  if (!transientStatus(status)) {
    seen.add(id);
    delete unresolved[id];
    return 'settled';
  }
  const n = (unresolved[id] ?? 0) + 1;
  if (n >= tries) {
    seen.add(id);
    delete unresolved[id];
    return 'given-up';
  }
  unresolved[id] = n;
  return 'retry';
}

/**
 * The first time a source is read, every URL under its path except the newest
 * `limit` is marked seen without being requested: the archive is not news, and
 * reading it would be thousands of requests for items mostly outside the window.
 */
export function bootstrapSeen(source, entries, limit = SITEMAP_PAGES_PER_RUN) {
  const all = sitemapCandidates(source, entries, new Set(), Infinity);
  return new Set(all.slice(limit).map((c) => c.id));
}

function metaContent(html, attr, name) {
  const re = new RegExp(`<meta[^>]+${attr}=["']${name}["'][^>]*>`, 'i');
  const tag = re.exec(html)?.[0];
  if (!tag) return null;
  return /content=["']([^"']*)["']/i.exec(tag)?.[1] ?? null;
}

/** A page's title and publication date, read from its head and nowhere else. */
export function pageMeta(html, now = new Date()) {
  const head = (html ?? '').slice(0, 400_000);
  const rawTitle = metaContent(head, 'property', 'og:title') ?? /<title[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1] ?? '';
  let title = decodeText(rawTitle.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
  if (title.length > MAX_TITLE_CHARS) title = `${title.slice(0, MAX_TITLE_CHARS - 1).trimEnd()}…`;
  const rawDate = metaContent(head, 'property', 'article:published_time')
    ?? /"datePublished"\s*:\s*"([^"]+)"/.exec(head)?.[1]
    ?? /<time[^>]+datetime=["']([^"']+)["']/i.exec(head)?.[1]
    ?? null;
  return { title, date: rawDate ? feedDate(rawDate, now) : null };
}

/** One sitemap page as an item, or null when it carries no title or no date. */
export function itemFromPage(source, url, html, now = new Date()) {
  if (source.method === 'beehiiv' && beehiivAudience(html) !== 'free') return null;
  const meta = pageMeta(html, now);
  const date = meta.date;
  // A site name the publisher appends to every title (" | ThinQ by EQT") says
  // nothing the source line does not; `titleStrip` names it.
  const title = source.titleStrip ? meta.title.replace(new RegExp(source.titleStrip), '').trim() : meta.title;
  if (!title || !date) return null;
  if (source.include && !new RegExp(source.include, 'i').test(title)) return null;
  return { id: fnv1a(url), sourceId: source.id, title, url, host: hostOf(url), date, firstSeen: now.toISOString() };
}

/**
 * The date that goes with the link at `at`: the nearest <time datetime> in the
 * 600 characters before it with no other link between (Oaktree puts the date
 * above the title), else the first in the 2,000 after. The attribute is read leniently, as publishers
 * write it: a stray character before the year and a seven-digit fraction are
 * both tolerated.
 */
export function listingDate(html, at, now = new Date()) {
  const TIME = /<time[^>]+datetime=["']([^"']+)["']/gi;
  const before = html.slice(Math.max(0, at - 600), at);
  let last = null;
  let lastAt = -1;
  let t;
  while ((t = TIME.exec(before))) {
    last = t[1];
    lastAt = t.index;
  }
  // A date that already sits above another link belongs to that link.
  if (last && /<a\b/i.test(before.slice(lastAt + 5))) last = null;
  const raw = last ?? /<time[^>]+datetime=["']([^"']+)["']/i.exec(html.slice(at, at + 2000))?.[1];
  if (!raw) return null;
  const clean = raw.replace(/^[^0-9]+/, '').replace(/(\.\d{3})\d+/, '$1');
  return feedDate(clean, now);
}

/** A dated listing page's items: each link under `path` with the date beside it (listingDate). */
export function listingItems(source, html, now = new Date()) {
  const path = new RegExp(source.path);
  const base = new URL(source.feed);
  const out = [];
  const seen = new Set();
  const re = /<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html ?? ''))) {
    let url;
    try {
      url = normaliseUrl(new URL(decodeText(m[1]), base).toString());
    } catch {
      continue;
    }
    if (!url || !onSourceHost(url, source.hosts) || !path.test(new URL(url).pathname)) continue;
    const title = decodeText(m[2].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    if (!title || seen.has(url)) continue;
    const date = listingDate(html, m.index, now);
    if (!date) continue;
    seen.add(url);
    out.push({ id: fnv1a(url), sourceId: source.id, title: title.length > MAX_TITLE_CHARS ? `${title.slice(0, MAX_TITLE_CHARS - 1).trimEnd()}…` : title, url, host: hostOf(url), date, firstSeen: now.toISOString() });
  }
  return out;
}
