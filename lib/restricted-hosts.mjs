/**
 * Hosts an automated agent must not request, or must ask about first, BEFORE
 * the first request.
 *
 * WHY
 * On 27 November 2026 a research agent compiling VC boards made GET requests
 * to six Getro and Consider boards before it recognised them as Getro or
 * Consider boards, whose terms prohibit automated access without permission.
 * Nothing was kept, but the request had already been made. The collector's own
 * readers are governed by lib/sources/source-terms.json and the registry; this
 * list is for everything else that fetches: research agents, audits, one-off
 * scripts. Check a URL here first:
 *
 *   node lib/restricted-hosts.mjs https://jobs.sequoiacap.com/jobs
 *
 * prints the verdict and exits 0 for `allowed`, 2 for `ask` and 3 for `blocked`,
 * so a script can stop on a non-zero exit before it fetches.
 *
 * VERDICTS
 *   blocked  The site's terms or robots.txt exclude automated reading, or the
 *            site refuses automated requests. Do not request it at all,
 *            including robots.txt and the home page, until a recorded permission
 *            changes the entry.
 *   ask      Terms are unclear or a permission is pending. Do not request it from
 *            an agent; the collector's existing reader may continue as recorded in
 *            source-terms.json, and nothing else may be added without a decision.
 *   allowed  Nothing recorded against it. Normal care still applies: robots.txt,
 *            rate, and the employer's own page as the source of truth.
 *
 * A Getro or Consider board usually sits on the fund's own domain
 * (jobs.accel.com), so the host alone cannot catch every one. Each known board
 * is listed; an unknown `jobs.<fund>` or `careers.<fund>` host that is a talent
 * network should be treated as `ask` until checked by its terms page, not by
 * fetching its job list.
 *
 * Sources for every entry: L3vlup docs/tracker-coverage-consulting-vc-2026-11.md,
 * sections 2 and 3.
 */

/**
 * Talent boards on funds' own domains, found on 26 December 2026 by a survey
 * that followed a fund's careers link onto one before the host was known here:
 * about 110 boards were asked for one to three pages each. Nothing read from
 * them was kept. They hold portfolio companies' jobs, not the fund's own.
 */
const GETRO_BOARDS = [
  'careers.4dxventures.com', 'careers.antler.co', 'careers.creandum.com', 'careers.definevc.com',
  'careers.emeraldmanagers.com', 'careers.franciscopartners.com', 'careers.javelinvp.com', 'careers.mavenventures.com',
  'careers.nightdragon.com', 'careers.play.vc', 'careers.quiet.com', 'careers.redpoint.com',
  'careers.ritualcapital.com', 'careers.sierraventures.com', 'careers.ta.com', 'careers.wing.vc',
  'jobs.1011vc.com', 'jobs.25madison.com', 'jobs.645ventures.com', 'jobs.alleycorp.com',
  'jobs.alphapartners.com', 'jobs.bbgventures.com', 'jobs.blockchaincapital.com', 'jobs.bpc.com',
  'jobs.cleanenergyventures.com', 'jobs.clear.ventures', 'jobs.collidecap.com', 'jobs.dawncapital.com',
  'jobs.differential.vc', 'jobs.electriccapital.com', 'jobs.endicottgp.com', 'jobs.eniac.vc',
  'jobs.firstminute.capital', 'jobs.forgepointcap.com', 'jobs.framework.ventures', 'jobs.future.ventures',
  'jobs.g2vp.com', 'jobs.gfrfund.com', 'jobs.hydeparkvp.com', 'jobs.inspiredcapital.com',
  'jobs.khoslaventures.com', 'jobs.leadoutcapital.com', 'jobs.leedsilluminate.com', 'jobs.lererhippeau.com',
  'jobs.lightbank.com', 'jobs.lionheart.vc', 'jobs.mattervp.com', 'jobs.menlovc.com',
  'jobs.mevp.com', 'jobs.mmc.vc', 'jobs.nextlegacy.com', 'jobs.nfx.com',
  'jobs.ngpcap.com', 'jobs.notablecap.com', 'jobs.nyca.com', 'jobs.omegavp.com',
  'jobs.peak.capital', 'jobs.polychain.capital', 'jobs.primary.vc', 'jobs.reachcapital.com',
  'jobs.redseaventures.com', 'jobs.rho.com', 'jobs.rre.com', 'jobs.signalfire.com',
  'jobs.theoryvc.com', 'jobs.thirdpointventures.com', 'jobs.toyota.ventures', 'jobs.uluventures.com',
  'jobs.uncorkcapital.com', 'talent.daphni.com', 'talent.octopusventures.com',
];
const CONSIDER_BOARDS = [
  'careers.capitalg.com', 'careers.genoavc.com', 'careers.gigascale.com', 'careers.gradient.com',
  'careers.ivp.com', 'careers.lightrock.com', 'careers.owlvc.com', 'careers.peakxv.com',
  'careers.radiancapital.com', 'careers.serena.vc', 'careers.spidercapital.com', 'careers.visionfund.com',
  'careers.voyagervc.com', 'jobs.5amventures.com', 'jobs.baincapitalventures.com', 'jobs.contrary.com',
  'jobs.courtsidevc.com', 'jobs.datapower.vc', 'jobs.dfjgrowth.com', 'jobs.felicis.com',
  'jobs.fiftyyears.com', 'jobs.fin.capital', 'jobs.forerunnerventures.com', 'jobs.geek.vc',
  'jobs.hoxtonventures.com', 'jobs.iconventures.com', 'jobs.illuminatefinancial.com', 'jobs.makersfund.com',
  'jobs.newfundcap.com', 'jobs.onepeak.tech', 'jobs.parameter.vc', 'jobs.promusventures.com',
  'jobs.quantonation.com', 'jobs.scribble.vc', 'jobs.sprints.com', 'jobs.thecolumngroup.com',
  'jobs.threshold.vc', 'jobs.transition.vc', 'jobs.urban.vc', 'jobs.winfunding.com',
];

export const RESTRICTED_HOSTS = [
  ...GETRO_BOARDS.map((match) => ({ match, verdict: 'blocked', reason: 'Getro board on the fund\'s own domain; Getro terms prohibit crawling.' })),
  ...CONSIDER_BOARDS.map((match) => ({ match, verdict: 'blocked', reason: 'Consider board on the fund\'s own domain; Consider terms 1.4(l).' })),
  { match: 'bamboohr.com', verdict: 'blocked', reason: 'Terms prohibit any robot, spider or automated device (read 26 December 2026).' },
  { match: 'hibob.com', verdict: 'ask', reason: 'Terms not established; the job list is drawn in the browser. A firm\'s own page may link here, and the link is published without being asked.' },
  { match: 'breezy.hr', verdict: 'ask', reason: 'Terms allow only "publicly supported interfaces" (read 26 December 2026); whether its JSON feed is one is unconfirmed.' },

  // Aggregators: never a source for the tracker.
  { match: 'linkedin.com', verdict: 'blocked', reason: 'Aggregator; its terms prohibit automated access. Never a tracker source.' },
  { match: 'indeed.com', verdict: 'blocked', reason: 'Aggregator; never a tracker source.' },
  { match: 'glassdoor.com', verdict: 'blocked', reason: 'Aggregator; never a tracker source.' },
  { match: 'glassdoor.co.uk', verdict: 'blocked', reason: 'Aggregator; never a tracker source.' },
  { match: 'the-trackr.com', verdict: 'blocked', reason: 'Terms 11.3 prohibit automated or systematic extraction (read 23 December 2026).' },
  { match: 'careerhound.io', verdict: 'blocked', reason: 'Terms prohibit automated access and a competing database (read 23 December 2026).' },
  { match: 'simplify.jobs', verdict: 'blocked', reason: 'Terms prohibit automated means (read 23 December 2026).' },
  { match: 'jorb.ai', verdict: 'blocked', reason: 'Terms 12.2 prohibit scraping, crawling and building a competing dataset; 13.3 claims the database (read 23 December 2026).' },
  { match: 'blackrock.com', verdict: 'blocked', reason: 'Terms prohibit any robot or manual process to copy the site without permission (read 23 December 2026). Its applications site, blackrock.tal.net, is a separate host.' },
  { match: 'wellfound.com', verdict: 'blocked', reason: 'Terms forbid harvesting content and using it to compete (AngelList Talent; read 23 December 2026).' },
  { match: 'angel.co', verdict: 'blocked', reason: 'Wellfound; as wellfound.com.' },
  { match: 'weworkremotely.com', verdict: 'blocked', reason: 'Terms forbid scraping, copying or storing outside its API (read 23 December 2026).' },

  // Robots.txt excludes every crawler but LinkedInBot (checked 27 November 2026).
  { match: 'api.smartrecruiters.com', verdict: 'blocked', reason: 'robots.txt is Disallow: / for every agent but LinkedInBot. Reader suspended.' },
  { match: 'jobs.smartrecruiters.com', verdict: 'blocked', reason: 'SmartRecruiters host; link to it as the apply URL, never fetch it.' },
  { match: 'careers.smartrecruiters.com', verdict: 'blocked', reason: 'SmartRecruiters host; never fetch it.' },

  // Getro: terms cover "any job board operated by Getro" and prohibit crawling.
  { match: 'getro.com', verdict: 'blocked', reason: 'Getro terms prohibit crawling, scraping or spidering any board it operates. Permission pending.' },
  { match: 'jobs.accel.com', verdict: 'blocked', reason: 'Getro board (Accel). Permission request drafted, not sent.' },
  { match: 'jobs.insightpartners.com', verdict: 'blocked', reason: 'Getro board.' },
  { match: 'jobs.notioncapital.com', verdict: 'blocked', reason: 'Getro board.' },
  { match: 'jobs.phoenixcourt.vc', verdict: 'blocked', reason: 'Getro board.' },

  // Consider: terms 1.4(l), no automated means without written permission.
  { match: 'consider.com', verdict: 'blocked', reason: 'Consider terms 1.4(l): no automated access without written permission.' },
  { match: 'jobs.sequoiacap.com', verdict: 'blocked', reason: 'Consider board (Sequoia). Permission request drafted, not sent.' },
  { match: 'jobs.lsvp.com', verdict: 'blocked', reason: 'Consider board (Lightspeed). Permission request drafted, not sent.' },
  { match: 'careers.balderton.com', verdict: 'blocked', reason: 'Consider board (Balderton). Permission request drafted, not sent.' },

  // Employers whose own sites refuse automated requests.
  { match: 'mckinsey.com', verdict: 'blocked', reason: 'careers search answers 503 to an automated request. Not added; do not retry.' },
  { match: 'jobs.citi.com', verdict: 'blocked', reason: 'Citi terms prohibit data scraping (read 23 December 2026). Rows are kept by hand.' },
  { match: 'jobs.rbc.com', verdict: 'blocked', reason: 'RBC terms prohibit spiders and screen scraping without consent.' },
  { match: 'careers.manulife.com', verdict: 'blocked', reason: 'Answers 403 to automated requests, robots.txt included (23 December 2026).' },
  { match: 'alvarezandmarsal.com', verdict: 'blocked', reason: 'careers page answers 403 to an automated request. Not added; do not retry.' },

  // Read by the collector under recorded terms, owed a decision: no new use.
  { match: 'jobs.fidelity.com', verdict: 'ask', reason: 'Terms of use prohibit automated means (read 23 December 2026). The collector reads its job sitemap since #463; no other use.' },
  { match: 'careers.mastercard.com', verdict: 'ask', reason: 'Terms prohibit robots and spiders (read 23 December 2026). The collector reads its job sitemap since #463; no other use.' },
  { match: 'myworkdayjobs.com', verdict: 'ask', reason: 'Workday terms unclear; the collector reads listing metadata on registered boards only. No agent fetches, no new board, no description text, until the clarification is answered.' },
  { match: 'myworkdaysite.com', verdict: 'ask', reason: 'Workday host; as myworkdayjobs.com.' },
];

/** The entry for a URL or bare host, or null. A suffix match on a dot boundary. */
export function restrictionFor(urlOrHost) {
  let host;
  try {
    host = new URL(/^[a-z]+:\/\//i.test(urlOrHost) ? urlOrHost : `https://${urlOrHost}`).hostname.toLowerCase();
  } catch {
    return { match: String(urlOrHost), verdict: 'blocked', reason: 'Not a URL; refuse rather than guess.' };
  }
  for (const entry of RESTRICTED_HOSTS) {
    if (host === entry.match || host.endsWith(`.${entry.match}`)) return entry;
  }
  return null;
}

export function verdictFor(urlOrHost) {
  return restrictionFor(urlOrHost)?.verdict ?? 'allowed';
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const targets = process.argv.slice(2);
  if (!targets.length) {
    console.error('usage: node lib/restricted-hosts.mjs <url> [url...]');
    process.exit(64);
  }
  let worst = 0;
  for (const t of targets) {
    const e = restrictionFor(t);
    const v = e?.verdict ?? 'allowed';
    console.log(`${v.padEnd(7)} ${t}${e ? `  (${e.reason})` : ''}`);
    worst = Math.max(worst, v === 'blocked' ? 3 : v === 'ask' ? 2 : 0);
  }
  process.exit(worst);
}
