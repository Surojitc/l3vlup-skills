#!/usr/bin/env node
/** Lists the companies waiting for a person, and turns the run red when one has waited too long. Run after the file is published, so a wait never holds back the rows that were read. */
import { readFileSync } from 'node:fs';
import { WAIT_DAYS, overdue } from '../lib/printed-d-and-a.mjs';

const blank = JSON.parse(readFileSync(process.argv[2] ?? 'data/printed-d-and-a.auto.json', 'utf8')).blank;
for (const b of Object.values(blank)) console.log(`${b.name}: ${b.form} to ${b.period}, waiting since ${b.since}: ${b.why}`);
const late = overdue(blank, process.argv[3] ?? new Date().toISOString().slice(0, 10));
if (late.length) { console.error(`::error title=Printed D&A::waiting more than ${WAIT_DAYS} days for somebody to read the new report, with no EBITDA shown: ${late.map((b) => b.name).join(', ')}`); process.exit(1); }
