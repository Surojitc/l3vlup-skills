/**
 * The Teamtailor and Personio feeds (lib/job-feeds.mjs), offline. Fixtures cut
 * down from Nordic Capital's and Clearwater International's feeds, 26 December
 * 2026.
 *
 *   node scripts/__tests__/job-feeds.test.mjs
 */
import { personioToJobs, refusesSearch, teamtailorToJobs } from '../../lib/job-feeds.mjs';

let pass = 0, fail = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `\n        got  ${JSON.stringify(got)}\n        want ${JSON.stringify(want)}`}`);
  ok ? pass++ : fail++;
};
const throws = (name, fn, re) => { let m = "no error"; try { fn(); } catch (e) { m = e.message; } eq(name, re.test(m) || m, true); };

const tt = `<?xml version="1.0"?><rss version="2.0" xmlns:tt="https://teamtailor.com/locations"><channel><title>Nordic Capital Advisors</title>
<item><title>Internship Frankfurt &amp; Munich - H1 2027</title><description>&lt;p&gt;Apply by 31 January 2027&lt;/p&gt;</description><pubDate>Tue, 27 Oct 2026 15:22:35 +0100</pubDate>
<link>https://career.nordiccapital.com/jobs/8625381-internship-frankfurt-h1-2027</link><tt:locations><tt:location><tt:name>Frankfurt</tt:name><tt:city>Frankfurt am Main</tt:city><tt:country>Germany</tt:country></tt:location></tt:locations><tt:department/></item></channel></rss>`;
eq('a Teamtailor posting', teamtailorToJobs(tt), [{ id: '8625381', title: 'Internship Frankfurt & Munich - H1 2027', url: 'https://career.nordiccapital.com/jobs/8625381-internship-frankfurt-h1-2027', location: 'Frankfurt am Main, Germany', postedAt: '2026-10-27', description: '<p>Apply by 31 January 2027</p>' }]);
eq('an empty Teamtailor feed is no roles', teamtailorToJobs('<rss xmlns:tt="https://teamtailor.com/locations"><channel></channel></rss>'), []);
throws('a web page is not a feed', () => teamtailorToJobs('<html>Sign in</html>'), /not a Teamtailor feed/);

const p = `<?xml version="1.0"?><workzag-jobs><position><id>2776422</id><office>Frankfurt am Main</office><additionalOffices><office>München</office></additionalOffices><department>Debt Advisory</department>
<name>Analyst Debt Advisory (m/w/d)</name><jobDescriptions><jobDescription><name>Your tasks</name><value><![CDATA[Model debt & more]]></value></jobDescription></jobDescriptions><createdAt>2026-09-01T12:45:28+00:00</createdAt></position></workzag-jobs>`;
eq('a Personio posting, its name and not a section\'s', personioToJobs(p, 'clearwater.jobs.personio.de'), [{ id: '2776422', title: 'Analyst Debt Advisory (m/w/d)', url: 'https://clearwater.jobs.personio.de/job/2776422', location: 'Frankfurt am Main; München', department: 'Debt Advisory', postedAt: '2026-09-01', description: 'Model debt & more' }]);
throws('a Personio error page is not a feed', () => personioToJobs('<html></html>', 'x'), /not a Personio feed/);

eq('Content-Signal', ['Content-Signal: search=no, ai-train=no', 'Content-Signal: search=yes, ai-train=no', 'User-agent: *'].map(refusesSearch), [true, false, false]);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
