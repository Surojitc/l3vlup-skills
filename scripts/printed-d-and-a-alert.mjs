#!/usr/bin/env node
/** Turns the run red when too many companies wait for a person. Run after the file is published, so a long list never holds back the rows that were read. */
import { readFileSync } from 'node:fs';
import { BLANK_LIMIT } from '../lib/printed-d-and-a.mjs';

const blank = Object.values(JSON.parse(readFileSync(process.argv[2] ?? 'data/printed-d-and-a.auto.json', 'utf8')).blank);
for (const b of blank) console.log(`${b.name}: ${b.form} to ${b.period}: ${b.why}`);
if (blank.length > BLANK_LIMIT) { console.error(`::error title=Printed D&A::${blank.length} companies show no EBITDA until somebody reads their new report (limit ${BLANK_LIMIT})`); process.exit(1); }
