#!/usr/bin/env node
/**
 * The Research Index collector: the newest public research, as titles and
 * links, from the publishers in data/research-sources.json.
 *
 *   node scripts/sync-research-index.mjs            # read every feed, write data/research-index.auto.json
 *   node scripts/sync-research-index.mjs --dry-run  # read and report, write nothing
 *   node scripts/sync-research-index.mjs --only damodaran,petition
 *
 * One request to each feed and one to each host's robots.txt, a second apart,
 * under a User-Agent that names the collector. For a publisher with no feed,
 * its sitemap or a dated listing page stands in for one (method `sitemap` or
 * `listing`); a sitemap page not examined before is requested once, for its
 * title and publication date, at most six a source a run, and the ids of the
 * pages examined are kept in data/research-discovery.auto.json so none is
 * read twice. A Substack publication is read from its own archive endpoint
 * (method `substack`), which says which posts are free, and a Beehiiv one from
 * its sitemap with each post page checked for the free mark (method
 * `beehiiv`): only free posts are listed. No PDF or image is ever requested. Only the title, link and date
 * of each item are kept (the rules and the reasons are in lib/research-index.mjs).
 *
 * A source is skipped, and the skip printed, when its registry entry breaks a
 * rule, when lib/restricted-hosts.mjs does not call its host `allowed`, or when
 * the host's robots.txt disallows the feed's path for every agent. A failing
 * feed costs only itself. A run where fewer than half the feeds answered, or
 * that ends with under 40 items, writes nothing and exits 1, so a network
 * outage never replaces a good file with an empty one.
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { substackItems, substackShapeOk, bootstrapSeen, itemFromPage, listingItems, sitemapCandidates, sitemapEntries, heldTickers, investorDayItems, investorDaySearchUrl, INVESTOR_DAY_QUERIES, itemsFromFeed, mergeItems, publicSource, registryProblems, robotsAllows, runVerdict, settlePage, PAGE_TRIES } from '../lib/research-index.mjs';
import { verdictFor } from '../lib/restricted-hosts.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'data', 'research-index.auto.json');
const DISCOVERY = join(ROOT, 'data', 'research-discovery.auto.json');
const UA = 'L3VLUP-research-index/1.0 (+https://www.l3vlup.com/research; titles and links only)';
// The SEC asks automated clients to name a contact; the same convention as the
// letters scripts, overridable from the environment.
const SEC_UA = process.env.SEC_USER_AGENT || 'L3VLUP Research (contact: suro@l3vlup.com)';
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const onlyArg = args.find((a) => a.startsWith('--only'));
const only = onlyArg ? new Set((onlyArg.includes('=') ? onlyArg.split('=')[1] : args[args.indexOf(onlyArg) + 1] ?? '').split(',').filter(Boolean)) : null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(url, ua = UA) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 20000);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': ua, Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5' }, signal: ctl.signal, redirect: 'follow' });
    return { status: res.status, text: res.ok ? await res.text() : '' };
  } finally {
    clearTimeout(timer);
  }
}

const registry = JSON.parse(readFileSync(join(ROOT, 'data', 'research-sources.json'), 'utf8')).sources;
let previous = { items: [] };
try {
  previous = JSON.parse(readFileSync(OUT, 'utf8'));
} catch {
  /* first run */
}

let discovery = { seen: {} };
try {
  discovery = JSON.parse(readFileSync(DISCOVERY, 'utf8'));
} catch {
  /* first run */
}
let discoveryChanged = false;

const now = new Date();
const robotsCache = new Map();
const fresh = [];
const usable = [];
// Sources whose read this run is the whole truth about them (a Substack archive).
const readWhole = new Set();
let attempted = 0;
let answered = 0;

for (const source of registry) {
  if (only && !only.has(source.id)) continue;
  const problems = registryProblems(source);
  if (problems.length) {
    console.log(`[${source.id}] SKIPPED: ${problems.join('; ')}`);
    continue;
  }
  const verdict = verdictFor(source.feed);
  if (verdict !== 'allowed') {
    console.log(`[${source.id}] SKIPPED: host is '${verdict}' in lib/restricted-hosts.mjs`);
    continue;
  }
  usable.push(source);
  const feed = new URL(source.feed);
  if (!robotsCache.has(feed.host)) {
    try {
      const r = await get(`${feed.protocol}//${feed.host}/robots.txt`);
      robotsCache.set(feed.host, r.status === 200 ? r.text : '');
    } catch {
      robotsCache.set(feed.host, '');
    }
    await sleep(1000);
  }
  if (!robotsAllows(robotsCache.get(feed.host), feed.pathname + feed.search)) {
    console.log(`[${source.id}] SKIPPED: robots.txt disallows ${feed.pathname}`);
    continue;
  }
  attempted += 1;
  process.stdout.write(`[${source.id}] `);
  if (source.method === 'edgar-investor-days') {
    // EDGAR full-text search, three phrases, up to three pages of 100 each.
    // See investorDayItems in lib/research-index.mjs for what is kept.
    try {
      let funds = null;
      try {
        funds = JSON.parse(readFileSync(join(ROOT, 'data', 'funds.auto.json'), 'utf8'));
      } catch {
        /* no holdings, no investor days */
      }
      const held = heldTickers(funds);
      if (!held.size) throw new Error('no fund holdings to filter by');
      const responses = [];
      for (const q of INVESTOR_DAY_QUERIES) {
        for (let from = 0; from < 300; from += 100) {
          const r = await get(investorDaySearchUrl(q, now, from), SEC_UA);
          await sleep(1000);
          if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
          const json = JSON.parse(r.text);
          responses.push(json);
          if ((json?.hits?.hits ?? []).length < 100) break;
        }
      }
      const items = investorDayItems(source, responses, held, now);
      if (!items.length) throw new Error('0 items');
      answered += 1;
      fresh.push(...items);
      console.log(`${items.length} items`);
    } catch (err) {
      console.log(`FAILED: ${err.message}`);
    }
    continue;
  }
  if (source.method === 'substack') {
    // The archive says which posts are free, so a publication whose recent
    // posts are all paid has answered: it simply has nothing to list today.
    try {
      const r = await get(source.feed);
      if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
      const json = JSON.parse(r.text);
      if (!substackShapeOk(json)) throw new Error('archive response not understood (no audience on its posts)');
      const items = substackItems(source, json, now);
      answered += 1;
      readWhole.add(source.id);
      fresh.push(...items);
      console.log(`${items.length} free items`);
    } catch (err) {
      console.log(`FAILED: ${err.message}`);
    }
    await sleep(1000);
    continue;
  }
  if (source.method === 'sitemap' || source.method === 'beehiiv') {
    try {
      const r = await get(source.feed);
      if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
      const entries = sitemapEntries(r.text);
      if (!entries.length) throw new Error('0 sitemap entries');
      const known = discovery.seen[source.id];
      const seen = known ? new Set(known) : bootstrapSeen(source, entries);
      for (const p of previous.items ?? []) if (p.sourceId === source.id) seen.add(p.id);
      const items = [];
      // A page that failed for a reason that says nothing about it is asked
      // again next run, a bounded number of times (settlePage).
      const unresolved = { ...(discovery.unresolved?.[source.id] ?? {}) };
      for (const c of sitemapCandidates(source, entries, seen)) {
        await sleep(1000);
        if (!robotsAllows(robotsCache.get(feed.host), new URL(c.url).pathname)) {
          seen.add(c.id);
          continue;
        }
        let status = 0;
        try {
          const page = await get(c.url);
          status = page.status;
          if (page.status === 200) {
            const item = itemFromPage(source, c.url, page.text, now);
            if (item) items.push(item);
          }
        } catch {
          /* no answer: status 0, asked again next run */
        }
        if (settlePage({ seen, unresolved, id: c.id, status }) === 'given-up') console.log(`  gave up on ${c.url} after ${PAGE_TRIES} runs without an answer`);
      }
      discovery.unresolved = { ...(discovery.unresolved ?? {}), [source.id]: unresolved };
      if (!Object.keys(unresolved).length) delete discovery.unresolved[source.id];
      discovery.seen[source.id] = [...seen].sort();
      discoveryChanged = true;
      answered += 1;
      fresh.push(...items);
      console.log(`${items.length} new of ${entries.length} in the sitemap`);
    } catch (err) {
      console.log(`FAILED: ${err.message}`);
    }
    await sleep(1000);
    continue;
  }
  try {
    const r = await get(source.feed);
    if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
    const items = source.method === 'listing' ? listingItems(source, r.text, now) : itemsFromFeed(source, r.text, now);
    if (!items.length) throw new Error('0 items');
    answered += 1;
    fresh.push(...items);
    console.log(`${items.length} items`);
  } catch (err) {
    console.log(`FAILED: ${err.message}`);
  }
  await sleep(1000);
}

// A source not read this run (--only, a skip) keeps its published items.
const sourceIds = new Set(registry.filter((s) => !registryProblems(s).length).map((s) => s.id));
const items = mergeItems(previous.items, fresh, sourceIds, now, readWhole);
const verdict = runVerdict({ attempted, answered, items });
console.log(`\n${answered} of ${attempted} feeds answered; ${fresh.length} items read; ${items.length} after merging and the window.`);

if (!verdict.ok && !only) {
  console.error(`Not written: ${verdict.problems.join('; ')}`);
  process.exit(1);
}
if (dryRun) {
  console.log('Dry run: nothing written.');
  process.exit(0);
}
const sources = registry.filter((s) => sourceIds.has(s.id)).map(publicSource);
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify({ generatedAt: now.toISOString(), sources, items }, null, 2) + '\n');
if (discoveryChanged) {
  const unresolved = Object.keys(discovery.unresolved ?? {}).length ? { unresolved: discovery.unresolved } : {};
  writeFileSync(DISCOVERY, JSON.stringify({ generatedAt: now.toISOString(), seen: discovery.seen, ...unresolved }) + '\n');
}
console.log(`Wrote ${OUT}`);
