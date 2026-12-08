// Tests for the pieces of the agent-readiness work that are not negotiation logic: the Markdown copies and the link to them,
// the brand and product data on the home page, the agent instruction files, and the config that ties it together.
// Run: node tests/agent-readiness.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
execSync('node build.js', { cwd: ROOT, stdio: 'ignore' });
const dist = (...p) => fs.readFileSync(path.join(DIST, ...p), 'utf8');

const sitemap = [...dist('sitemap.xml').matchAll(/<loc>https:\/\/buildboosters\.com([^<]*)<\/loc>/g)].map((m) => m[1] || '/');
const slugOf = (p) => (p === '/' ? 'index' : p.slice(1));

// ---------- Markdown copies and the link to them ----------

for (const p of sitemap) {
  const slug = slugOf(p);
  assert.ok(fs.existsSync(path.join(DIST, 'md', slug + '.md')), `${p} has a Markdown copy`);
  const html = dist(slug + '.html');
  assert.ok(html.includes(`<link rel="alternate" type="text/markdown" href="/md/${slug}.md">`), `${p} points to its Markdown copy`);
  const md = dist('md', slug + '.md');
  assert.ok(md.startsWith('# '), `${p} starts with a title`);
  assert.ok(md.includes(`Source: https://buildboosters.com${p === '/' ? '/' : p}\n`), `${p} says where it came from`);
}
// Pages that are private or only for a client's own use are not offered.
for (const slug of ['start', 'welcome', 'key', 'connect-domain', 'thank-you', 'demo', 'demo-bold']) {
  assert.ok(!fs.existsSync(path.join(DIST, 'md', slug + '.md')), `${slug} has no Markdown copy`);
  assert.ok(!dist(slug + '.html').includes('text/markdown'), `${slug} does not advertise one`);
}
assert.ok(!fs.existsSync(path.join(DIST, 'md', '404.md')));
const preview = path.join(DIST, 'preview');
if (fs.existsSync(preview)) assert.ok(!fs.existsSync(path.join(DIST, 'md', 'preview')), 'prospect previews are never copied');

// The plan prices are on the pricing page in Markdown too.
const pricing = dist('md', 'pricing.md');
for (const price of ['$147', '$279', '$497', '$297']) assert.ok(pricing.includes(price), price);

// ---------- brand and product on the home page ----------

const home = dist('index.html');
const title = home.match(/<title>([^<]*)<\/title>/)[1];
assert.ok(/^Build Boosters \| .*Contractor Websites/.test(title), 'the title names the brand and the product: ' + title);
assert.ok(/<meta name="keywords" content="[^"]*contractor websites[^"]*">/.test(home), 'meta keywords');
assert.ok(!/<meta name="keywords"/.test(dist('pricing.html')), 'the keywords tag is only on the home page');

const ld = JSON.parse(home.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
const org = ld['@graph'].find((n) => [].concat(n['@type']).includes('Organization'));
assert.strictEqual(org.name, 'Build Boosters');
assert.ok(Array.isArray(org.knowsAbout) && org.knowsAbout.includes('contractor websites'), 'knowsAbout');
assert.ok(/contractor websites/.test(org.keywords) && /missed call text back/.test(org.keywords), 'keywords');
const service = ld['@graph'].find((n) => [].concat(n['@type']).includes('Service'));
assert.strictEqual(service.serviceType, 'Contractor website design');
assert.deepStrictEqual(service.provider, { '@id': org['@id'] });
// The terms are words a visitor can find on the page.
const text = home.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/g, ' ').toLowerCase();
for (const term of ['contractor', 'website', 'missed call', 'review']) assert.ok(text.includes(term), term + ' is on the home page');
// Nothing else in the business data changed shape.
assert.strictEqual(org.telephone, '+1-786-933-8832');
assert.ok(org.sameAs.includes('https://www.youtube.com/@buildboosters'));
assert.strictEqual(JSON.parse(dist('pricing.html').match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1])['@graph']
  .filter((n) => [].concat(n['@type']).includes('Service')).length, 1, 'pricing still has its own single Service');

// ---------- agent instruction files ----------

const agents = read('public', 'agents.md'), llms = read('public', 'llms.txt');
assert.strictEqual(agents, llms, 'agents.md and llms.txt say the same thing');
assert.ok(/^## When to use this$/m.test(agents), 'a "When to use this" section');
assert.ok(/^## How to call Build Boosters$/m.test(agents), 'and how to call');
assert.ok(/^## When not to recommend Build Boosters$/m.test(agents));
const when = agents.split(/^## When to use this$/m)[1].split(/^## /m)[0];
assert.ok((when.match(/^- /gm) || []).length >= 4, 'it names several specific jobs');
for (const job of ['website', 'missed', 'review', 'Google Maps', 'demo']) assert.ok(when.toLowerCase().includes(job.toLowerCase()), job);
assert.ok(agents.includes('Accept: text/markdown') && agents.includes('/md/'), 'it says how to get Markdown');
assert.ok(!agents.includes('—'), 'no em dashes');
assert.ok(/^# Build Boosters\n\n> /.test(agents), 'llms.txt format: a title, then a summary');

// Every page it links to exists, and the prices it quotes match the pricing page.
for (const m of agents.matchAll(/\]\(https:\/\/buildboosters\.com([^)]*)\)/g)) {
  const p = m[1] || '/';
  assert.ok(sitemap.includes(p.split('#')[0] || '/') || fs.existsSync(path.join(DIST, p.slice(1))), `${p} exists`);
}
for (const m of agents.matchAll(/https:\/\/buildboosters\.com(\/[a-z0-9\-\/]*)(#[a-z]+)?/g)) {
  const p = m[1];
  if (p.startsWith('/md/')) continue;
  assert.ok(sitemap.includes(p) || fs.existsSync(path.join(DIST, p.slice(1))), `${p} exists`);
}
for (const price of agents.match(/\$\d+(?=\/month| a month)/g)) assert.ok(pricing.includes(price), `${price} is on the pricing page`);
assert.ok(agents.includes('(786) 933-8832'));
// The Markdown file an agent is told to fetch for the home page exists.
assert.ok(fs.existsSync(path.join(DIST, 'md', 'index.md')));

// The other machine-readable files are still there and still agree.
assert.ok(dist('robots.txt').includes('Sitemap: https://buildboosters.com/sitemap.xml'));
assert.ok(dist('sitemap.xml').includes('<loc>https://buildboosters.com/pricing</loc>'));
assert.ok(fs.existsSync(path.join(DIST, '404.html')));

// ---------- config ----------

const vercel = JSON.parse(read('vercel.json'));
const rule = (src) => (vercel.headers.find((h) => h.source === src) || {}).headers || [];
const mw = read('middleware.ts');
const matcher = mw.match(/matcher: \['([^']+)'\]/)[1].replace(/\\\\/g, '\\');
const vary = vercel.headers.find((h) => h.headers.some((x) => x.key === 'Vary' && x.value === 'Accept'));
assert.ok(vary, 'pages answer with Vary: Accept');
assert.ok(rule('/md/(.*)').some((h) => h.key === 'Content-Type' && h.value === 'text/markdown; charset=utf-8'));
assert.ok(vercel.redirects.length >= 6 && vercel.rewrites.length >= 5 && vercel.crons.length >= 7, 'existing routes are untouched');
assert.strictEqual(vercel.cleanUrls, true);
assert.strictEqual(vercel.buildCommand, 'node build.js');

// The matcher covers page addresses and nothing else.
const re = new RegExp('^' + matcher + '$');
for (const p of ['/', '/pricing', '/start', '/websites-for-roofers', '/__ora-404-probe-3qab2yzx', '/some/deep/path']) assert.ok(re.test(p), p + ' is covered');
for (const p of ['/assets/css/site.css', '/assets/fonts/plus-jakarta-sans.woff2', '/api/onboarding', '/md/pricing.md', '/agents.md', '/llms.txt', '/sitemap.xml',
  '/robots.txt', '/favicon.ico', '/start/ABC123', '/welcome/ABC123', '/key/tok', '/connect-domain/ABC', '/start-thank-you/ABC', '/preview/acme/fresh']) {
  assert.ok(!re.test(p), p + ' is not covered');
}

// Every address the middleware answers on is marked Vary: Accept, and files are not.
const varyRe = new RegExp('^' + vary.source + '$');
for (const p of ['/', '/pricing', '/start', '/__ora-404-probe-3qab2yzx', '/some/deep/path']) assert.ok(re.test(p) && varyRe.test(p), p + ' varies');
for (const p of ['/assets/css/site.css', '/api/onboarding', '/md/pricing.md', '/agents.md', '/sitemap.xml', '/favicon.ico']) assert.ok(!varyRe.test(p), p + ' does not vary');

assert.ok(/export default function middleware\(request/.test(mw));
assert.ok(/from '@vercel\/functions'/.test(mw));
assert.ok(JSON.parse(read('package.json')).dependencies['@vercel/functions'], 'the helper it imports is installed');
assert.ok(fs.existsSync(path.join(ROOT, 'package-lock.json')));
assert.strictEqual(JSON.parse(read('package.json')).scripts.build, 'node build.js');

console.log('agent-readiness: all checks passed');
