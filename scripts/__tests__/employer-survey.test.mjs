/**
 * What an employer's own site says about how it hires and where it is
 * (lib/employer-survey.mjs). Fixtures only; nothing is fetched.
 *
 *   node scripts/__tests__/employer-survey.test.mjs
 */
import { citiesNamed, hiringSystems, isProfileHost, pagesToRead, visibleText } from '../../lib/employer-survey.mjs';

let pass = 0, fail = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n        got  ${JSON.stringify(got)}\n        want ${JSON.stringify(want)}`}`);
  ok ? pass++ : fail++;
};

eq('a LinkedIn page is not the firm\'s site', [isProfileHost('www.linkedin.com'), isProfileHost('uk.linkedin.com'), isProfileHost('linkedin-capital.com'), isProfileHost('x.com'), isProfileHost('apex.com')], [true, true, false, true, false]);
eq('scripts are not words a reader sees', visibleText('<p>Office in London</p><script>var c="Dubai"</script>').trim(), 'Office in London');

const home = `<a href="/careers">Join us</a> <a href="/contact-us">Contact</a> <a href="/deck.pdf">Careers deck</a>
  <a href="https://careers.firm.co.uk/">Careers</a> <a href="https://other.co.uk/careers">Careers at our friend</a>`;
eq('careers and contact pages on the same site only', pagesToRead(home, 'https://www.firm.co.uk/'), {
  careers: ['https://careers.firm.co.uk/', 'https://www.firm.co.uk/careers'], contact: ['https://www.firm.co.uk/contact-us'],
});
eq('a fund\'s jobs. address is named for a person, never followed', pagesToRead('<a href="https://jobs.fund.com/jobs">Careers</a> <a href="/careers">Join</a>', 'https://www.fund.com/', { fund: true }), {
  careers: ['https://www.fund.com/careers'], contact: [], confirm: ['https://jobs.fund.com'],
});
eq('a bare home link is not a page to read', pagesToRead('<a href="/">Careers</a>', 'https://firm.com/'), { careers: [], contact: [] });

const sys = hiringSystems('Acme Capital', [{ url: 'https://acmecapital.com/careers', html: '<a href="https://boards.greenhouse.io/acmecapital">Roles</a> <a href="https://jobs.lever.co/portfolioco">Portfolio</a>' }]);
eq('its own board, and a portfolio company\'s told apart', sys.boards.map((b) => [b.ats, b.token, b.own]), [['greenhouse', 'acmecapital', true], ['lever', 'portfolioco', false]]);
eq('cities by the pages\' words', citiesNamed([{ html: '<p>London and Singapore</p><style>.dubai{}</style>' }], { london: /\blondon\b/i, dubai: /\bdubai\b/i, singapore: /\bsingapore\b/i }), ['london', 'singapore']);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
