/**
 * The tracker's coverage as counts: employers, sources, roles, sectors, places
 * and how reliably the boards answered. Pure; scripts/coverage-report.mjs reads
 * the committed files and prints it.
 */
export const COVERAGE_CITIES = {
  London: /\blondon\b/i, 'New York': /\bnew york\b|\bnyc\b/i, Boston: /\bboston\b/i, 'San Francisco': /\bsan francisco\b/i, Chicago: /\bchicago\b/i,
  Singapore: /\bsingapore\b/i, 'Hong Kong': /\bhong kong\b/i, Dubai: /\bdubai\b/i, 'Abu Dhabi': /\babu dhabi\b/i, Mumbai: /\bmumbai\b/i,
  Paris: /\bparis\b/i, Frankfurt: /\bfrankfurt\b/i, Zurich: /\bz(?:u|ü|ue)rich\b/i, Geneva: /\bgen(?:eva|ève)\b/i, Amsterdam: /\bamsterdam\b/i,
  Luxembourg: /\bluxembourg\b/i, Madrid: /\bmadrid\b/i, Milan: /\bmilan(?:o)?\b/i, Stockholm: /\bstockholm\b/i, Dublin: /\bdublin\b/i, Munich: /\bm(?:unich|ünchen)\b/i,
};
const EXPERIENCED = new Set(['Lateral / Experienced', 'MBA Hire']);
const tally = (rows, keyOf) => {
  const m = new Map();
  for (const o of rows) {
    const k = keyOf(o) || 'none';
    const c = m.get(k) ?? { roles: 0, early: 0, experienced: 0, firms: new Set() };
    c.roles++; EXPERIENCED.has(o.programmeType) ? c.experienced++ : c.early++; c.firms.add(o.firm);
    m.set(k, c);
  }
  return [...m].map(([name, c]) => ({ name, ...c, firms: c.firms.size })).sort((a, b) => b.roles - a.roles);
};

/** @param checks one or more days' board-check records, newest last */
export function coverageReport({ registry, roles, checks = [] }) {
  const sources = registry.filter((f) => !f.parked);
  const days = checks.map((c) => {
    const all = Object.values(c.boards);
    const asked = all.filter((b) => !b.deferred);
    return { date: c.date, boards: all.length, asked: asked.length, ok: asked.filter((b) => b.s === 'ok').length, deferred: all.length - asked.length };
  });
  return {
    employersRead: new Set(sources.map((f) => f.firm)).size,
    sources: sources.length,
    parked: registry.length - sources.length,
    systems: Object.entries(sources.reduce((n, f) => ({ ...n, [f.ats]: (n[f.ats] ?? 0) + 1 }), {})).sort((a, b) => b[1] - a[1]),
    employersHiring: new Set(roles.map((o) => o.firm)).size,
    roles: roles.length,
    early: roles.filter((o) => !EXPERIENCED.has(o.programmeType)).length,
    dated: roles.filter((o) => o.closingDate).length,
    sectors: tally(roles, (o) => o.vertical),
    regions: tally(roles, (o) => o.region),
    cities: Object.entries(COVERAGE_CITIES).map(([name, re]) => {
      const hit = roles.filter((o) => re.test(o.location));
      return { name, roles: hit.length, firms: new Set(hit.map((o) => o.firm)).size };
    }),
    days,
  };
}

export function coverageMarkdown(r) {
  const table = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((x) => `| ${x.join(' | ')} |`)].join('\n');
  const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : 'n.a.');
  return [
    `Employers read ${r.employersRead} over ${r.sources} sources (${r.parked} parked). ${r.employersHiring} have a role listed today.`,
    `Roles ${r.roles}: ${r.early} early career, ${r.roles - r.early} experienced. ${r.dated} carry a closing date.`,
    table(['Sector', 'Roles', 'Early', 'Experienced', 'Employers'], r.sectors.map((s) => [s.name, s.roles, s.early, s.experienced, s.firms])),
    table(['Region', 'Roles', 'Early', 'Experienced', 'Employers'], r.regions.map((s) => [s.name, s.roles, s.early, s.experienced, s.firms])),
    table(['City', 'Roles', 'Employers'], r.cities.map((c) => [c.name, c.roles, c.firms])),
    table(['Day', 'Boards', 'Asked', 'Answered in full', 'Deferred'], r.days.map((d) => [d.date, d.boards, d.asked, `${d.ok} (${pct(d.ok, d.asked)})`, d.deferred])),
    table(['System', 'Sources'], r.systems),
  ].join('\n\n');
}
