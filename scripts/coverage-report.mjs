#!/usr/bin/env node
/**
 * Print the tracker's coverage from the committed files: employers, sources,
 * roles by sector and place, and the last week's board reliability. Run by a
 * person; it fetches nothing and writes nothing.
 *
 *   node scripts/coverage-report.mjs [--json]
 */
import { readFileSync, readdirSync } from 'node:fs';
import { coverageMarkdown, coverageReport } from '../lib/coverage-report.mjs';

const read = (p) => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));
const feed = read('data/opportunities.auto.json');
const days = readdirSync(new URL('../data/board-checks/', import.meta.url)).filter((f) => /^\d{4}-\d\d-\d\d\.json$/.test(f)).sort().slice(-7);
const report = coverageReport({
  registry: read('lib/sources/ats-registry.json').firms,
  roles: Array.isArray(feed) ? feed : feed.opportunities,
  checks: days.map((f) => read(`data/board-checks/${f}`)),
});
console.log(process.argv.includes('--json') ? JSON.stringify(report, null, 1) : coverageMarkdown(report));
