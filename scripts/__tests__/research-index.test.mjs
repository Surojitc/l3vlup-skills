/**
 * The Research Index collector: what it reads out of a feed, what it refuses,
 * and the shape of what it publishes.
 *
 *   node scripts/__tests__/research-index.test.mjs
 *
 * Offline. The feeds are written inline in the three shapes publishers use
 * (RSS 2.0, RSS 1.0 as the BIS writes it, Atom as Blogger writes it), each
 * carrying a description the collector must never keep.
 */

import { readFileSync, existsSync } from 'node:fs';
import {
  substackItems,
  substackShapeOk,
  substackArchiveUrl,
  beehiivAudience,
  SUBSTACK_LIMIT,
  dateFromUrl,
  decodeText,
  feedDate,
  fnv1a,
  itemsFromFeed,
  mergeItems,
  normaliseUrl,
  onSourceHost,
  parseFeed,
  PER_SOURCE,
  publicSource,
  registryProblems,
  robotsAllows,
  runVerdict,
  WINDOW_DAYS,
  filingIndexUrl,
  heldTickers,
  investorDayItems,
  investorDaySearchUrl,
  tidyCompanyName,
  sitemapEntries,
  sitemapCandidates,
  bootstrapSeen,
  pageMeta,
  itemFromPage,
  listingItems,
  listingDate,
  SITEMAP_PAGES_PER_RUN,
} from '../../lib/research-index.mjs';
import { verdictFor } from '../../lib/restricted-hosts.mjs';
import { PAGE_TRIES, settlePage } from '../../lib/research-index.mjs';
import { CONTRACTS, contractProblems } from '../publication-contracts.mjs';

let pass = 0;
let fail = 0;
const check = (name, cond, detail) => {
  if (cond) { pass += 1; console.log(`PASS  ${name}`); }
  else { fail += 1; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
};
const eq = (name, got, want) => check(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

const NOW = new Date('2026-12-20T07:00:00Z');

const SOURCE = {
  id: 'example', name: 'Example Research', kind: 'firm', type: 'white-paper',
  home: 'https://www.example.org/research', feed: 'https://www.example.org/feed', hosts: ['example.org'],
  audiences: ['investing'], assetClasses: ['credit'], sectors: [], regions: ['global'], seats: [], atlas: ['credit'],
  basis: 'The publisher\'s own feed.', checkedOn: '2026-12-20',
};

const RSS = `<?xml version="1.0"?><rss version="2.0"><channel><title>Example</title><link>https://www.example.org</link>
<item><title><![CDATA[Private credit &amp; the banks]]></title><link>https://www.example.org/p/private-credit?utm_source=rss&amp;utm_medium=feed#top</link>
<pubDate>Fri, 18 Dec 2026 14:02:00 GMT</pubDate><description><![CDATA[<p>SECRET BODY TEXT that must never be kept.</p>]]></description><content:encoded>FULL TEXT</content:encoded></item>
<item><title>Off-site link</title><link>https://elsewhere.com/x</link><pubDate>Fri, 18 Dec 2026 14:02:00 GMT</pubDate></item>
<item><title>Plain http link</title><link>http://research.example.org/notes/the-curve-20261215.html</link></item>
<item><title>No link at all</title></item>
<item><title>Private credit &amp; the banks</title><link>https://www.example.org/p/private-credit</link></item>
</channel></rss>`;

const RDF = `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/">
<item rdf:about="https://www.example.org/publ/work1302.htm"><title>Working paper 1302: dollar funding</title><dc:date>2026-12-15T00:00:00Z</dc:date><description>abstract text</description></item>
</rdf:RDF>`;

const ATOM = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><title type="text">Valuation in 2027</title>
<link rel="replies" href="https://www.example.org/comments"/><link rel="alternate" type="text/html" href="https://blog.example.org/2026/12/valuation.html"/>
<updated>2026-12-20T06:41:29.729-05:00</updated><summary>summary text</summary><content type="html">post body</content></entry></feed>`;

// --- parsing -----------------------------------------------------------------
const rss = parseFeed(RSS);
eq('RSS: every item with a title and a link is read, none without', rss.map((i) => i.title), ['Private credit & the banks', 'Off-site link', 'Plain http link', 'Private credit & the banks']);
eq('RSS: only title, link and date are extracted', Object.keys(rss[0]).sort(), ['link', 'rawDate', 'title']);
check('RSS: no description or body text survives parsing', !JSON.stringify(rss).includes('SECRET') && !JSON.stringify(rss).includes('FULL TEXT'));
eq('RDF: the link comes from rdf:about and the date from dc:date', parseFeed(RDF), [{ title: 'Working paper 1302: dollar funding', link: 'https://www.example.org/publ/work1302.htm', rawDate: '2026-12-15T00:00:00Z' }]);
eq('Atom: the alternate link, not the replies link', parseFeed(ATOM)[0].link, 'https://blog.example.org/2026/12/valuation.html');
check('Atom: no summary or content kept', !JSON.stringify(parseFeed(ATOM)).includes('post body') && !JSON.stringify(parseFeed(ATOM)).includes('summary text'));
eq('entities and tags are decoded in titles', decodeText('<b>A &amp;amp; B &#8217;s &#x2013; C</b>'), 'A & B ’s – C');

// --- dates ---------------------------------------------------------------------
eq('an RFC 822 date reads', feedDate('Fri, 18 Dec 2026 14:02:00 GMT', NOW), '2026-12-18T14:02:00.000Z');
eq('the Bank of England "Z" suffix reads', feedDate('Fri, 18 Dec 2026 14:02:00 Z', NOW), '2026-12-18T14:02:00.000Z');
eq('a date more than a day and a half ahead is a typo, not a date', feedDate('Fri, 18 Dec 2027 14:02:00 GMT', NOW), null);
eq('a date written into the URL as yyyymmdd', dateFromUrl('https://www.federalreserve.gov/econres/notes/feds-notes/x-20261215.html'), '2026-12-15T00:00:00.000Z');
eq('a date written into the path as /yyyy/mm/dd/', dateFromUrl('https://example.org/2026/12/03/post'), '2026-12-03T00:00:00.000Z');
eq('a working paper number is not a date', dateFromUrl('https://www.bis.org/publ/work1302.htm'), null);

// --- links ---------------------------------------------------------------------
eq('tracking parameters and fragments are dropped', normaliseUrl('https://www.example.org/p/a?utm_source=x&id=3#top'), 'https://www.example.org/p/a?id=3');
eq('http is upgraded to https', normaliseUrl('http://example.org/a'), 'https://example.org/a');
eq('a non-web scheme is refused', normaliseUrl('javascript:alert(1)'), null);
check('a subdomain of a source host belongs to it', onSourceHost('https://research.example.org/x', ['example.org']));
check('a look-alike host does not', !onSourceHost('https://notexample.org/x', ['example.org']));

// --- items from one feed -----------------------------------------------------------
const items = itemsFromFeed(SOURCE, RSS, NOW);
eq('off-site links are refused and duplicates kept once', items.map((i) => i.title), ['Private credit & the banks', 'Plain http link']);
eq('an item carries exactly the published fields', Object.keys(items[0]).sort(), ['date', 'firstSeen', 'host', 'id', 'sourceId', 'title', 'url']);
eq('the id is the hash of the normalised URL', items[0].id, fnv1a('https://www.example.org/p/private-credit'));
eq('a feed with no date falls back to the date in the URL', items[1].date, '2026-12-15T00:00:00.000Z');
eq('the include pattern filters by title', itemsFromFeed({ ...SOURCE, include: 'dollar|yen' }, RSS, NOW).length, 0);

// --- merging and the window ---------------------------------------------------------
const day = (n) => new Date(NOW.getTime() - n * 86400e3).toISOString();
const prev = [
  { ...items[0], firstSeen: day(5), date: day(5) },
  { id: 'old', sourceId: 'example', title: 'Old', url: 'https://example.org/old', host: 'example.org', date: day(WINDOW_DAYS + 1), firstSeen: day(WINDOW_DAYS + 1) },
  { id: 'gone', sourceId: 'retired', title: 'Retired source', url: 'https://retired.org/x', host: 'retired.org', date: day(1), firstSeen: day(1) },
];
const merged = mergeItems(prev, items, new Set(['example']), NOW);
eq('a known item keeps its first sighting', merged.find((i) => i.id === items[0].id).firstSeen, day(5));
check('an item past the window falls out', !merged.some((i) => i.id === 'old'));
check('an item from a source no longer registered falls out', !merged.some((i) => i.id === 'gone'));
const many = Array.from({ length: PER_SOURCE + 5 }, (_, i) => ({ id: `n${i}`, sourceId: 'example', title: `n${i}`, url: `https://example.org/${i}`, host: 'example.org', date: day(i), firstSeen: day(i) }));
const capped = mergeItems([], many, new Set(['example']), NOW);
eq('each source keeps only its newest', [capped.length, capped[0].id], [PER_SOURCE, 'n0']);

// --- robots.txt ------------------------------------------------------------------------
const ROBOTS = 'User-agent: Googlebot\nDisallow:\n\nUser-agent: *\nDisallow: /private/\nDisallow: /feed\nAllow: /feed/public\n';
check('robots: an unlisted path is allowed', robotsAllows(ROBOTS, '/research/x'));
check('robots: a disallowed prefix is refused', !robotsAllows(ROBOTS, '/feed'));
check('robots: the longer Allow wins', robotsAllows(ROBOTS, '/feed/public'));
check('robots: no file means allowed', robotsAllows('', '/feed'));
check('robots: Disallow: / for everyone refuses everything', !robotsAllows('User-agent: *\nDisallow: /', '/rss.xml'));

// --- the run's verdict -------------------------------------------------------------------
check('a run where most feeds failed is not published', !runVerdict({ attempted: 40, answered: 10, items: Array(400) }).ok);
check('a thin run is not published', !runVerdict({ attempted: 40, answered: 40, items: Array(12) }).ok);
check('a normal run is', runVerdict({ attempted: 40, answered: 38, items: Array(500) }).ok);

// --- the committed registry -------------------------------------------------------------------
const registry = JSON.parse(readFileSync('data/research-sources.json', 'utf8')).sources;
const ids = registry.map((s) => s.id);
check('registry: ids are unique', new Set(ids).size === ids.length);
for (const s of registry) {
  const problems = registryProblems(s);
  check(`registry: ${s.id} meets every rule`, problems.length === 0, problems.join('; '));
  check(`registry: ${s.id} is on an allowed host`, verdictFor(s.feed) === 'allowed', verdictFor(s.feed));
}
check('registry: McKinsey, on the do-not-request list, is not read', !registry.some((s) => s.hosts.some((h) => h.includes('mckinsey'))));
eq('the published source carries no feed URL, hosts or basis', Object.keys(publicSource(registry[0])).filter((k) => ['feed', 'hosts', 'basis', 'include'].includes(k)), []);
eq('the investor-day source publishes no method, feed or hosts', Object.keys(publicSource(registry.find((x) => x.method === 'edgar-investor-days'))).filter((k) => ['feed', 'hosts', 'basis', 'method'].includes(k)), []);
check('an unknown method is refused', registryProblems({ ...registry[0], method: 'scrape' }).includes('unknown method'));

// --- investor days from EDGAR ----------------------------------------------------------------
check('the window keeps a six-month archive and more', WINDOW_DAYS >= 365);
eq('EDGAR names read as people write them', ['ALASKA AIR GROUP, INC.', 'KBR, INC.', 'SLB LIMITED/NV', 'AT&T INC.', 'PROCTER & GAMBLE CO', 'MongoDB, Inc.'].map(tidyCompanyName), ['Alaska Air Group, Inc.', 'KBR, Inc.', 'SLB Limited', 'AT&T Inc.', 'Procter & Gamble Co', 'MongoDB, Inc.']);
eq('the filing index URL', filingIndexUrl('0001357615', '0001357615-26-000205'), 'https://www.sec.gov/Archives/edgar/data/1357615/000135761526000205/0001357615-26-000205-index.htm');
const searchUrl = new URL(investorDaySearchUrl('"investor day presentation"', new Date('2026-12-21T00:00:00Z'), 100));
eq('the search asks for 8-Ks over the window, paged', [searchUrl.host, searchUrl.searchParams.get('forms'), searchUrl.searchParams.get('startdt'), searchUrl.searchParams.get('enddt'), searchUrl.searchParams.get('from')], ['efts.sec.gov', '8-K', new Date(Date.parse('2026-12-21') - WINDOW_DAYS * 86400e3).toISOString().slice(0, 10), '2026-12-21', '100']);
const held = heldTickers({ managers: [{ latest: { holdings: [{ ticker: 'KBR' }, { ticker: 'hsy' }] } }, { latest: null }] });
eq('held tickers come from every manager, upper-cased', [...held].sort(), ['HSY', 'KBR']);
const hit = (o) => ({ _source: { file_type: '8-K', items: ['7.01', '9.01'], adsh: '0001357615-26-000205', ciks: ['0001357615'], file_date: '2026-11-12', display_names: ['KBR, INC.  (KBR)  (CIK 0001357615)'], ...o } });
const src = { id: 'sec-investor-days' };
const got = investorDayItems(src, [{ hits: { hits: [
  hit({}),
  hit({ adsh: '0001357615-26-000207', file_date: '2026-11-10' }),
  hit({ adsh: '0000047111-26-000001', ciks: ['0000047111'], display_names: ['HERSHEY CO  (HSY)  (CIK 0000047111)'], file_type: 'EX-99.1' }),
  hit({ adsh: '0000047111-26-000002', ciks: ['0000047111'], display_names: ['HERSHEY CO  (HSY)  (CIK 0000047111)'], items: ['8.01'] }),
  hit({ adsh: '0000000001-26-000003', ciks: ['0000000001'], display_names: ['TINY CO  (TNY)  (CIK 0000000001)'] }),
  hit({ adsh: '0000047111-26-000004', ciks: ['0000047111'], display_names: ['HERSHEY CO  (HSY)  (CIK 0000047111)'], file_date: '2026-03-31' }),
] } }], held, new Date('2026-12-21T00:00:00Z'));
eq('only an Item 7.01 cover document of a held company, one per company in 30 days', got.map((i) => [i.title, i.date]), [['KBR, Inc. investor day presentation', '2026-11-12'], ['Hershey Co investor day presentation', '2026-03-31']]);
check('an investor day carries only the allowed fields and links to sec.gov', got.every((i) => Object.keys(i).sort().join() === 'date,firstSeen,host,id,sourceId,title,url' && i.url.startsWith('https://www.sec.gov/Archives/edgar/data/')));

// --- what was published --------------------------------------------------------------------
const OUT = 'data/research-index.auto.json';
if (existsSync(OUT)) {
  const file = JSON.parse(readFileSync(OUT, 'utf8'));
  const fields = new Set(['id', 'sourceId', 'title', 'url', 'host', 'date', 'firstSeen']);
  check('published: every item carries only the allowed fields', file.items.every((i) => Object.keys(i).every((k) => fields.has(k))));
  check('published: every item belongs to a published source', file.items.every((i) => file.sources.some((s) => s.id === i.sourceId)));
  check('published: every link is https', file.items.every((i) => i.url.startsWith('https://')));
  const contract = CONTRACTS['open-data'].files.find((f) => f.path === OUT);
  check('the open-data contract publishes the index', !!contract);
  const at = new Date(Date.parse(file.generatedAt) + 3600e3);
  const verdict = contractProblems('open-data', { staged: [OUT], read: (p) => (p === OUT ? file : undefined), readPrev: () => null }, at);
  eq('the committed file passes the open-data gate', verdict.problems, []);
  const stale = contractProblems('open-data', { staged: [OUT], read: () => ({ ...file, generatedAt: '2026-01-01T00:00:00Z' }), readPrev: () => null }, at);
  check('a leftover file is refused', stale.problems.length > 0);
}

// ── Publishers with no feed: sitemap and listing ───────────────────────────
{
  const src = { id: 'eqt-thinq', name: 'EQT', kind: 'firm', home: 'https://eqtgroup.com/thinq', feed: 'https://eqtgroup.com/api/sitemap.xml', method: 'sitemap', path: '^/thinq/[^/]+/[^/]+/?$', hosts: ['eqtgroup.com'], titleStrip: '\\s*\\|\\s*ThinQ by EQT\\s*$', audiences: ['investing'], regions: ['global'], atlas: ['investing'], assetClasses: [], sectors: [], seats: [], basis: 'x', checkedOn: '2026-12-21' };
  eq('a sitemap source passes the registry rules', registryProblems(src), []);
  check('a sitemap source needs a path anchored at ^/', registryProblems({ ...src, path: 'thinq/' }).some((p) => /anchored/.test(p)));
  check('an unknown method is refused', registryProblems({ ...src, method: 'scrape' }).includes('unknown method'));
  const xml = `<?xml version="1.0"?><urlset>
    <url><loc>https://eqtgroup.com/thinq/equity/new-piece</loc><lastmod>2026-12-17T15:07:00Z</lastmod></url>
    <url><loc>https://eqtgroup.com/thinq/equity/older-piece</loc><lastmod>2026-11-01T00:00:00Z</lastmod></url>
    <url><loc>https://eqtgroup.com/thinq/equity/seen-piece</loc><lastmod>2026-12-18T00:00:00Z</lastmod></url>
    <url><loc>https://eqtgroup.com/about-us</loc><lastmod>2026-12-19T00:00:00Z</lastmod></url>
    <url><loc>https://elsewhere.example/thinq/equity/x</loc><lastmod>2026-12-19T00:00:00Z</lastmod></url>
  </urlset>`;
  const entries = sitemapEntries(xml);
  eq('every <url> is read with its lastmod', entries.length, 5);
  const seen = new Set([fnv1a(normaliseUrl('https://eqtgroup.com/thinq/equity/seen-piece'))]);
  eq('candidates: under the path, on the host, unseen, newest lastmod first', sitemapCandidates(src, entries, seen).map((c) => c.url), ['https://eqtgroup.com/thinq/equity/new-piece', 'https://eqtgroup.com/thinq/equity/older-piece']);
  eq('candidates are capped per run', sitemapCandidates(src, entries, new Set(), 1).length, 1);
  check('the cap is small', SITEMAP_PAGES_PER_RUN <= 10);
  const boot = bootstrapSeen(src, entries, 1);
  eq('a first read marks the archive seen and leaves the newest to read', sitemapCandidates(src, entries, boot).map((c) => c.url), ['https://eqtgroup.com/thinq/equity/seen-piece']);

  const now = new Date('2026-12-21T12:00:00Z');
  const page = `<html><head><title>Fallback</title><meta property="og:title" content="2026&#39;s Surprises May Linger | ThinQ by EQT">
    <script type="application/ld+json">{"@type":"Article","datePublished":"2026-12-17T15:00:00Z","description":"never kept"}</script>
    <meta name="description" content="A summary the collector must never keep"></head><body><p>Body text never read</p></body></html>`;
  eq('a page gives its title and publication date', pageMeta(page, now), { title: "2026's Surprises May Linger | ThinQ by EQT", date: '2026-12-17T15:00:00.000Z' });
  const item = itemFromPage(src, 'https://eqtgroup.com/thinq/equity/new-piece', page, now);
  eq('a sitemap item keeps the three fields a feed would', [item.title, item.url, item.date], ["2026's Surprises May Linger", 'https://eqtgroup.com/thinq/equity/new-piece', '2026-12-17T15:00:00.000Z']);
  check('a sitemap item never carries the description or body', !JSON.stringify(item).includes('never'));
  eq('a page with no publication date is not kept', itemFromPage(src, 'https://eqtgroup.com/thinq/a/b', '<title>Undated</title>', now), null);
  eq('article:published_time is read first', pageMeta('<meta property="article:published_time" content="2026-12-10T08:00:00Z"><title>T</title>', now).date, '2026-12-10T08:00:00.000Z');

  const oak = { id: 'oaktree-memos', feed: 'https://www.oaktreecapital.com/insights/memos', method: 'listing', path: '^/insights/memo/[^/]+/?$', hosts: ['oaktreecapital.com'] };
  const listing = `<div><time class="embedded-date" datetime=">2026-11-11T08:00:00.0000000Z">Nov 11, 2026</time>
    <a class="oc-title-link" href="/insights/memo/a-layman-thinks-about-ai">A Layman Thinks About AI</a></div>
    <div><time datetime=">2026-09-22T07:00:00.0000000Z"></time><a href="/insights/memo/part-iii">Part III</a></div>
    <div><a href="/docs/default-source/memos/collection.pdf">The Complete Collection</a></div>
    <div><a href="/insights/memo/undated">No date anywhere near</a></div>`;
  const got = listingItems(oak, listing, now);
  eq('a listing gives each memo under the path with the date above it', got.map((i) => [i.title, i.date.slice(0, 10)]), [['A Layman Thinks About AI', '2026-11-11'], ['Part III', '2026-09-22']]);
  check('a listing link is made absolute on the publisher', got.every((i) => i.url.startsWith('https://www.oaktreecapital.com/insights/memo/') || i.url.startsWith('https://oaktreecapital.com/insights/memo/')));
  eq('a stray character and a seven-digit fraction are read', listingDate('<time datetime=">2026-04-09T07:00:00.0000000Z"></time><a>', 54, now), '2026-04-09T07:00:00.000Z');

  const registry = JSON.parse(readFileSync(new URL('../../data/research-sources.json', import.meta.url), 'utf8')).sources;
  for (const id of ['eqt-thinq', 'hamilton-lane-insights', 'bessemer-atlas', 'ares-perspectives', 'first-round-review', 'oaktree-memos']) {
    const s = registry.find((x) => x.id === id);
    check(`${id} is registered and passes the rules`, !!s && registryProblems(s).length === 0);
  }
  check('the discovery state is a published bookkeeping file', CONTRACTS['open-data'].files.some((f) => f.path === 'data/research-discovery.auto.json' && f.shapeOnly));
}

{
  // Free posts only: a Substack archive and a Beehiiv post page.
  const now = new Date('2026-12-26T12:00:00Z');
  const src = { id: 'net-interest', method: 'substack', home: 'https://www.netinterest.co/', hosts: ['netinterest.co'] };
  eq('the archive URL is the publication\'s own endpoint at the most it serves', substackArchiveUrl(src.home), 'https://www.netinterest.co/api/v1/archive?sort=new&limit=25');
  check('the endpoint refuses more than 25, so the limit is 25', SUBSTACK_LIMIT === 25);
  const archive = { posts: [
    { audience: 'everyone', type: 'newsletter', title: 'Bye Bye Buffett', canonical_url: 'https://www.netinterest.co/p/bye-bye-buffett?utm_source=x', post_date: '2026-12-02T11:34:54.868Z', body_html: '<p>never kept</p>', description: 'never kept' },
    { audience: 'only_paid', type: 'newsletter', title: 'Paid post', canonical_url: 'https://www.netinterest.co/p/paid', post_date: '2026-12-12T17:16:04Z' },
    { audience: 'only_subscribers', type: 'newsletter', title: 'Subscribers only', canonical_url: 'https://www.netinterest.co/p/subs', post_date: '2026-12-25T15:57:58Z' },
    { audience: 'everyone', type: 'podcast', title: 'A podcast', canonical_url: 'https://www.netinterest.co/p/pod', post_date: '2026-12-20T10:00:00Z' },
    { audience: 'everyone', type: 'newsletter', title: 'Off host', canonical_url: 'https://elsewhere.example/p/x', post_date: '2026-12-20T10:00:00Z' },
    { audience: 'everyone', type: 'newsletter', title: 'Undated', canonical_url: 'https://www.netinterest.co/p/undated' },
  ] };
  const got = substackItems(src, archive, now);
  eq('only a post open to everyone, on the publisher, dated, is kept', got.map((i) => i.title), ['Bye Bye Buffett']);
  check('a Substack item carries only the fields a feed item does', got.every((i) => Object.keys(i).sort().join() === 'date,firstSeen,host,id,sourceId,title,url'));
  check('a Substack item never carries the body or description', !JSON.stringify(got).includes('never kept'));
  eq('tracking parameters are stripped from the link', got[0].url, 'https://www.netinterest.co/p/bye-bye-buffett');
  eq('a bare array response reads the same', substackItems(src, archive.posts, now).length, 1);
  eq('a malformed response is empty, not an error', substackItems(src, { nope: 1 }, now), []);
  check('an archive whose posts say their audience is understood', substackShapeOk(archive) && substackShapeOk({ posts: [] }));
  check('a response with no posts list is not understood, so it is a failed read', !substackShapeOk({ nope: 1 }));
  check('posts that no longer say their audience are not understood', !substackShapeOk({ posts: [{ title: 'x', post_date: '2026-12-20T00:00:00Z' }] }));

  eq('a Beehiiv page marked free reads free', beehiivAudience('<script>{"post":{"audience":"free"}}</script>'), 'free');
  eq('a Beehiiv page marked premium reads premium', beehiivAudience('{"audience":"premium"}'), 'premium');
  eq('a page that says nothing reads null', beehiivAudience('<html></html>'), null);
  const bee = { id: 'zest-equity', method: 'beehiiv', path: '^/p/', hosts: ['zestequity.beehiiv.com'] };
  const head = '<meta property="og:title" content="Private equity 101"><meta property="article:published_time" content="2026-06-24T08:00:00Z">';
  check('a free Beehiiv post is kept', itemFromPage(bee, 'https://zestequity.beehiiv.com/p/pe-101', `${head}<script>{"audience":"free"}</script>`, now)?.title === 'Private equity 101');
  eq('a premium Beehiiv post is dropped', itemFromPage(bee, 'https://zestequity.beehiiv.com/p/pe-101', `${head}<script>{"audience":"premium"}</script>`, now), null);
  eq('a Beehiiv post with no free mark is dropped', itemFromPage(bee, 'https://zestequity.beehiiv.com/p/pe-101', head, now), null);

  // An authoritative read replaces the source's own published items.
  const prev = [
    { id: 'a', sourceId: 'net-interest', title: 'Was collected from the feed while paid', url: 'https://www.netinterest.co/p/a', date: '2026-12-12T00:00:00Z', firstSeen: '2026-12-12T00:00:00Z' },
    { id: 'b', sourceId: 'net-interest', title: 'Still free', url: 'https://www.netinterest.co/p/b', date: '2026-12-02T00:00:00Z', firstSeen: '2026-12-03T00:00:00Z' },
    { id: 'c', sourceId: 'damodaran', title: 'Another source', url: 'https://aswathdamodaran.blogspot.com/c', date: '2026-12-01T00:00:00Z', firstSeen: '2026-12-01T00:00:00Z' },
  ];
  const freshB = [{ ...prev[1], firstSeen: now.toISOString() }];
  const ids = new Set(['net-interest', 'damodaran']);
  const merged = mergeItems(prev, freshB, ids, now, new Set(['net-interest']));
  eq('a paid item collected earlier drops out after a free-only read', merged.map((i) => i.id).sort(), ['b', 'c']);
  eq('a kept item keeps its first sighting', merged.find((i) => i.id === 'b').firstSeen, '2026-12-03T00:00:00Z');
  eq('without the authoritative flag nothing is dropped', mergeItems(prev, freshB, ids, now).length, 3);

  const registry = JSON.parse(readFileSync(new URL('../../data/research-sources.json', import.meta.url), 'utf8')).sources;
  const subs = registry.filter((s) => s.method === 'substack');
  check('at least thirty Substack publications are read free-only', subs.length >= 30, `${subs.length}`);
  for (const s of subs) check(`${s.id} reads its archive endpoint and passes the rules`, registryProblems(s).length === 0 && new URL(s.feed).pathname === '/api/v1/archive' && /limit=25$/.test(s.feed), registryProblems(s).join('; '));
  for (const s of registry.filter((x) => x.method === 'beehiiv')) check(`${s.id} is a Beehiiv sitemap under /p/ and passes the rules`, registryProblems(s).length === 0 && s.path === '^/p/');
  check('no Substack-hosted feed is read as plain RSS, which lists paid posts', !registry.some((s) => !s.method && /substack\.com\/feed$/.test(s.feed)));
  check('a substack source must name the archive endpoint', registryProblems({ ...subs[0], feed: 'https://www.netinterest.co/feed' }).some((p) => p.includes('/api/v1/archive')));
}

/* a sitemap page that did not answer is asked again (January 2027) */
{
  const seen = new Set();
  const unresolved = {};
  check('a 200 settles the page', settlePage({ seen, unresolved, id: 'a', status: 200 }) === 'settled' && seen.has('a'));
  check('a 404 settles it too: the answer is about the page', settlePage({ seen, unresolved, id: 'b', status: 404 }) === 'settled' && seen.has('b'));
  check('a timeout is kept to ask again, not marked seen', settlePage({ seen, unresolved, id: 'c', status: 0 }) === 'retry' && !seen.has('c') && unresolved.c === 1);
  check('so are a 429 and a 503', settlePage({ seen, unresolved, id: 'd', status: 429 }) === 'retry' && settlePage({ seen, unresolved, id: 'e', status: 503 }) === 'retry' && !seen.has('d') && !seen.has('e'));
  check('an answer on a later run settles it and clears the count', settlePage({ seen, unresolved, id: 'c', status: 200 }) === 'settled' && seen.has('c') && !('c' in unresolved));
  for (let i = 1; i < PAGE_TRIES; i += 1) settlePage({ seen, unresolved, id: 'f', status: 0 });
  check(`...and after ${PAGE_TRIES} runs without one it is given up, so it cannot hold a slot for ever`, settlePage({ seen, unresolved, id: 'f', status: 0 }) === 'given-up' && seen.has('f') && !('f' in unresolved));
  const src = readFileSync(new URL('../sync-research-index.mjs', import.meta.url), 'utf8');
  const loop = src.slice(src.indexOf('for (const c of sitemapCandidates('), src.indexOf('discovery.seen[source.id] = '));
  check('the collector no longer marks a page seen before asking for it', !/await sleep\(1000\);\s*seen\.add\(c\.id\);/.test(loop) && loop.includes('settlePage('));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
