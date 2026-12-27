#!/usr/bin/env node
/**
 * Read employers' own websites once and record, for each: whether the site
 * answers, which hiring system it links to, and which cities it names.
 *
 * Run by a person, never by a workflow. It asks each site for robots.txt, the
 * home page and up to three pages the home page links to (careers, contact),
 * one at a time per site, and honours robots.txt and lib/restricted-hosts.mjs.
 * A site that refuses is recorded as refusing and not asked again. No Workday
 * or other hiring system is asked anything: only the link to it is recorded.
 *
 *   node scripts/survey-employer-sites.mjs --in=firms.json --out=survey.jsonl
 *
 * `--in` is [{ name, site, centres?, fund? }]. A firm is taken to be a fund, whose
 * jobs. or careers. address is named under `confirm` and not followed, unless
 * `fund` is false. The output is one JSON line a firm;
 * a firm already in it is skipped, so an interrupted run carries on.
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { robotsAllows } from '../lib/research-index.mjs';
import { verdictFor } from '../lib/restricted-hosts.mjs';
import { citiesNamed, hiringSystems, isProfileHost, pagesToRead } from '../lib/employer-survey.mjs';

const arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=') ?? d;
const IN = arg('in'), OUT = arg('out'), CITIES = arg('cities');
const POOL = Number(arg('pool', '60'));
if (!IN || !OUT) { console.error('usage: --in=firms.json --out=survey.jsonl [--cities=cities.json] [--pool=60]'); process.exit(64); }
const UA = 'Mozilla/5.0 (compatible; careers-check/1.0)';
const cities = CITIES ? Object.fromEntries(Object.entries(JSON.parse(readFileSync(CITIES, 'utf8'))).map(([k, v]) => [k, new RegExp(v, 'i')])) : {};

async function get(url) {
  if (verdictFor(url) !== 'allowed') return { status: 'restricted' };
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'text/html,text/plain;q=0.9,*/*;q=0.5' }, signal: AbortSignal.timeout(15000) });
    const type = res.headers.get('content-type') || '';
    if (!/text|html|xml/.test(type)) { await res.body?.cancel(); return { status: res.status, url: res.url, html: '' }; }
    return { status: res.status, url: res.url, html: (await res.text()).slice(0, 1_500_000) };
  } catch (e) {
    return { status: 'error', note: String(e.cause?.code || e.name).slice(0, 40) };
  }
}

async function survey(firm) {
  const out = { name: firm.name, site: firm.site };
  let start;
  try { start = new URL(firm.site); } catch { return { ...out, status: 'bad-url' }; }
  if (isProfileHost(start.hostname)) return { ...out, status: 'profile-page' };
  const robots = await get(`${start.origin}/robots.txt`);
  if (robots.status === 'restricted') return { ...out, status: 'restricted' };
  if ([401, 403, 429, 503].includes(robots.status)) return { ...out, status: 'refused', code: robots.status };
  const rules = robots.status === 200 && !/<html/i.test(robots.html) ? robots.html : '';
  if (!robotsAllows(rules, start.pathname)) return { ...out, status: 'robots' };
  const home = await get(start.href);
  if (home.status !== 200) return { ...out, status: [401, 403, 429, 503].includes(home.status) ? 'refused' : home.status === 'restricted' ? 'restricted' : 'unreachable', code: home.note ?? home.status };
  const pages = [home];
  const next = pagesToRead(home.html, home.url, { fund: firm.fund !== false });
  // A page on another host of the same site (careers.firm.com) has robots.txt of its own.
  const hosts = new Map([[start.host, rules]]);
  for (const u of [...next.careers, ...next.contact]) {
    const p = new URL(u);
    if (!hosts.has(p.host)) {
      const r = await get(`${p.origin}/robots.txt`);
      hosts.set(p.host, [401, 403, 429, 503, 'restricted', 'error'].includes(r.status) ? null : r.status === 200 && !/<html/i.test(r.html) ? r.html : '');
    }
    const rr = hosts.get(p.host);
    if (rr === null || !robotsAllows(rr, p.pathname + p.search)) continue;
    const page = await get(u);
    if (page.status === 200) pages.push(page);
    else if ([401, 403, 429].includes(page.status)) break;
  }
  return {
    ...out, status: 'ok', finalUrl: home.url, careers: next.careers[0] ?? null, contact: next.contact[0] ?? null, ...(next.confirm ? { confirm: next.confirm } : {}),
    ...hiringSystems(firm.name, pages), cities: citiesNamed(pages, cities), textLength: pages.reduce((n, p) => n + p.html.length, 0),
  };
}

const done = new Set(existsSync(OUT) ? readFileSync(OUT, 'utf8').split('\n').filter(Boolean).map((l) => { const r = JSON.parse(l); return `${r.name}|${r.site}`; }) : []);
const queue = JSON.parse(readFileSync(IN, 'utf8')).filter((f) => f.site && !done.has(`${f.name}|${f.site}`));
console.log(`${queue.length} to read, ${done.size} already read`);
const tally = {};
await Promise.all(Array.from({ length: POOL }, async () => {
  for (let f; (f = queue.shift()); ) {
    const r = await survey(f).catch((e) => ({ name: f.name, site: f.site, status: 'unreachable', code: String(e.message).slice(0, 60) }));
    tally[r.status] = (tally[r.status] ?? 0) + 1;
    appendFileSync(OUT, JSON.stringify(r) + '\n');
  }
}));
console.log(JSON.stringify(tally));
