// Markdown for AI agents: Accept negotiation, the middleware's responses, the HTML to Markdown conversion,
// the built .md files, and the agent instruction files. Run with `node --test tests/`.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const md = require('../lib/agent-markdown.js');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

test('Accept negotiation follows the acceptmarkdown.com test vectors', () => {
  const cases = [
    ['text/markdown', 'markdown'],
    ['text/markdown, text/html, */*', 'markdown'],   // what Claude Code and Copilot send
    ['text/markdown, */*', 'markdown'],
    ['*/*, text/markdown', 'markdown'],
    ['text/html, text/markdown', 'html'],
    ['text/html;q=1.0, text/markdown;q=0.5', 'html'],
    ['text/markdown;q=0.9, text/html;q=0.8', 'markdown'],
    ['text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8', 'html'], // a browser
    ['text/markdown;q=0, text/html', 'html'],
    ['text/markdown;q=0', null],
    ['application/json', null],
    ['*/*', 'html'],
    ['text/*', 'html'],
    ['', 'html'],
    [null, 'html'],
    ['garbage', 'html'],
  ];
  for (const [accept, want] of cases) assert.strictEqual(md.negotiate(accept), want, `Accept: ${accept}`);
});

test('page addresses map to their Markdown files', () => {
  assert.strictEqual(md.mdPathFor('/'), '/index.md');
  assert.strictEqual(md.mdPathFor('/pricing'), '/pricing.md');
  assert.strictEqual(md.mdPathFor('/pricing/'), '/pricing.md');
  assert.strictEqual(md.mdPathFor('/preview/acme'), null);
  assert.strictEqual(md.mdPathFor('/../etc'), null);
});

// A stand-in for the deployment: the .md files and HTML pages it can serve.
function fakeSite(files) {
  const calls = [];
  const fetchFn = async (url, opts = {}) => {
    const u = new URL(url);
    calls.push({ path: u.pathname, method: opts.method || 'GET' });
    calls[calls.length - 1].headers = opts.headers || {};
    const body = files[u.pathname];
    if (body == null) return new Response('not found', { status: 404 });
    return new Response(body, { status: 200, headers: { 'content-type': u.pathname.endsWith('.md') ? 'text/markdown; charset=utf-8' : 'text/html; charset=utf-8' } });
  };
  return { fetchFn, calls };
}
const req = (p, accept, method = 'GET') => new Request('https://buildboosters.com' + p, { method, headers: accept == null ? {} : { accept } });

test('a Markdown request for a page gets its Markdown with the right headers', async () => {
  const { fetchFn } = fakeSite({ '/index.md': '# Home\n\nHello\n', '/pricing.md': '# Pricing\n' });
  const res = await md.handle(req('/', 'text/markdown'), fetchFn);
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.headers.get('content-type'), 'text/markdown; charset=utf-8');
  assert.strictEqual(res.headers.get('vary'), 'Accept');
  assert.match(res.headers.get('link'), /<https:\/\/buildboosters\.com\/>; rel="canonical"/);
  assert.strictEqual(await res.text(), '# Home\n\nHello\n');
  const p = await md.handle(req('/pricing', 'text/markdown, text/html, */*'), fetchFn);
  assert.strictEqual(await p.text(), '# Pricing\n');
});

test('browsers and plain requests pass straight through to the HTML', async () => {
  const { fetchFn, calls } = fakeSite({ '/index.md': '# Home\n' });
  for (const accept of ['text/html,application/xhtml+xml,*/*;q=0.8', '*/*', null]) {
    const res = await md.handle(req('/', accept), fetchFn);
    assert.strictEqual(res.headers.get('x-middleware-next'), '1', `Accept: ${accept}`);
  }
  const post = await md.handle(req('/', 'text/markdown', 'POST'), fetchFn);
  assert.strictEqual(post.headers.get('x-middleware-next'), '1');
  assert.strictEqual(calls.length, 0, 'no extra fetches for normal visitors');
});

test('a Markdown request for a missing page gets a 404 with a Markdown body', async () => {
  const { fetchFn } = fakeSite({});
  const res = await md.handle(req('/no-such-page', 'text/markdown'), fetchFn);
  assert.strictEqual(res.status, 404);
  assert.strictEqual(res.headers.get('content-type'), 'text/markdown; charset=utf-8');
  assert.strictEqual(res.headers.get('vary'), 'Accept');
  const body = await res.text();
  assert.ok(body.length >= 20);
  assert.match(body, /^# Page not found/);
  assert.match(body, /\/no-such-page/);
  assert.match(body, /https:\/\/buildboosters\.com\/llms\.txt/);
  assert.match(body, /https:\/\/buildboosters\.com\/sitemap\.xml/);
  const nested = await md.handle(req('/a/b/c', 'text/markdown'), fetchFn);
  assert.strictEqual(nested.status, 404);
});

test('a page with no Markdown copy still serves HTML to agents that take HTML, and 406 to those that do not', async () => {
  const { fetchFn } = fakeSite({ '/welcome/abc': '<html></html>', '/help': '<html></html>' });
  const both = await md.handle(req('/welcome/abc', 'text/markdown, text/html'), fetchFn);
  assert.strictEqual(both.headers.get('x-middleware-next'), '1');
  const only = await md.handle(req('/help', 'text/markdown'), fetchFn);
  assert.strictEqual(only.status, 406);
  assert.strictEqual(only.headers.get('vary'), 'Accept');
});

test('unsupported types get 406 listing what is available', async () => {
  const { fetchFn } = fakeSite({ '/index.md': '# Home\n' });
  const res = await md.handle(req('/', 'application/json'), fetchFn);
  assert.strictEqual(res.status, 406);
  assert.match(await res.text(), /text\/html[\s\S]*text\/markdown/);
});

test('HEAD requests get the Markdown headers and no body', async () => {
  const { fetchFn } = fakeSite({ '/index.md': '# Home\n' });
  const res = await md.handle(req('/', 'text/markdown', 'HEAD'), fetchFn);
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.headers.get('content-type'), 'text/markdown; charset=utf-8');
  assert.strictEqual(await res.text(), '');
});

test('HTML converts to readable Markdown', () => {
  const html = `<section><span class="eyebrow">Plans</span><h2 class="h2">Pick a plan</h2>
<p>See <a href="/pricing">pricing</a> or call <a href="tel:+17869338832">(786) 933-8832</a>. Price &amp; terms.</p>
<ul class="ticks"><li><svg viewBox="0 0 1 1"><path d="M0"/></svg>A website</li><li>Texts</li></ul>
<ol><li>One</li><li>Two</li></ol>
<table><caption>Plans</caption><thead><tr><th>Plan</th><th>Price</th></tr></thead><tbody><tr><td>Essentials</td><td>$147</td></tr></tbody></table>
<form><label>Name<input></label><button>Send</button></form>
<script>var x = "<p>no</p>";</script><style>p{}</style>
<div aria-hidden="true">decoration</div><div hidden>later</div>
<h3>Every gap is a mi<span data-md="ss">$$</span>ed job</h3>
<p><b>Essentials</b><i>$147/month</i></p>
<img src="/images/a.webp" alt="A roof in Miami"><img src="/x.png" alt="">
<blockquote>Great work</blockquote></section>`;
  const out = md.htmlToMarkdown(html, { pageUrl: 'https://buildboosters.com/x' });
  assert.match(out, /^Plans\n\n## Pick a plan$/m);
  assert.match(out, /\[pricing\]\(https:\/\/buildboosters\.com\/pricing\)/);
  assert.match(out, /\[\(786\) 933-8832\]\(tel:\+17869338832\)/);
  assert.match(out, /Price & terms\./);
  assert.match(out, /^- A website\n- Texts$/m);
  assert.match(out, /^1\. One\n2\. Two$/m);
  assert.match(out, /\*\*Plans\*\*\n\n\| Plan \| Price \|\n\| --- \| --- \|\n\| Essentials \| \$147 \|/);
  assert.match(out, /### Every gap is a missed job/);
  assert.match(out, /\*\*Essentials\*\* _\$147\/month_/);
  assert.match(out, /!\[A roof in Miami\]\(https:\/\/buildboosters\.com\/images\/a\.webp\)/);
  assert.match(out, /^> Great work$/m);
  for (const gone of ['Send', 'var x', 'decoration', 'later', 'p{}', 'x.png', '<']) assert.ok(!out.includes(gone), `should drop ${gone}`);
});

test('the build writes a Markdown copy of every indexable page and links to it', () => {
  execSync('node build.js', { cwd: ROOT, stdio: 'ignore' });
  const sitemap = fs.readFileSync(path.join(DIST, 'sitemap.xml'), 'utf8');
  const locs = [...sitemap.matchAll(/<loc>https:\/\/buildboosters\.com([^<]*)<\/loc>/g)].map((m) => m[1]);
  assert.ok(locs.length > 40);
  for (const loc of locs) {
    const mdPath = md.mdPathFor(loc);
    const file = path.join(DIST, mdPath);
    assert.ok(fs.existsSync(file), `${mdPath} exists`);
    const text = fs.readFileSync(file, 'utf8');
    assert.match(text, /^# \S/, `${mdPath} starts with its H1`);
    assert.strictEqual((text.match(/^# /gm) || []).length, 1, `${mdPath} has one H1`);
    assert.ok(!/<[a-z][^>]*>/i.test(text.replace(/`[^`]*`/g, '')), `${mdPath} has no HTML tags left`);
    const html = fs.readFileSync(path.join(DIST, (loc === '/' ? 'index' : loc.slice(1)) + '.html'), 'utf8');
    assert.ok(html.includes(`<link rel="alternate" type="text/markdown" href="https://buildboosters.com${mdPath}">`), `${loc} advertises ${mdPath}`);
  }
  // noindex pages have no Markdown copy and advertise none.
  assert.ok(!fs.existsSync(path.join(DIST, 'help.md')));
  assert.ok(!fs.readFileSync(path.join(DIST, 'help.html'), 'utf8').includes('text/markdown'));
  const home = fs.readFileSync(path.join(DIST, 'index.md'), 'utf8');
  assert.match(home, /^# Get found\. Get picked\. Get more jobs\./);
  assert.match(home, /\$147/);
  assert.ok(!home.includes('$$'));
});

test('every knowsAbout product term in the home page data appears in the home page text', () => {
  const html = fs.readFileSync(path.join(DIST, 'index.html'), 'utf8');
  const ld = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  const org = ld['@graph'].find((n) => n['@id'] === 'https://buildboosters.com/#org');
  assert.ok(Array.isArray(org.knowsAbout) && org.knowsAbout.length >= 3);
  assert.strictEqual(org.knowsAbout[0], 'Websites for contractors');
  const text = fs.readFileSync(path.join(DIST, 'index.md'), 'utf8').toLowerCase();
  for (const term of org.knowsAbout) assert.ok(text.includes(term.toLowerCase()), `"${term}" is on the home page`);
});

test('llms.txt and agents.md tell agents when and how to use Build Boosters', () => {
  const llms = fs.readFileSync(path.join(ROOT, 'public/llms.txt'), 'utf8');
  const agents = fs.readFileSync(path.join(ROOT, 'public/agents.md'), 'utf8');
  assert.strictEqual(llms, agents, 'the two files stay identical');
  assert.match(llms, /^# Build Boosters\n\n> /);
  assert.match(llms, /^## When to use this$/m);
  assert.match(llms, /^## How an agent should use Build Boosters$/m);
  assert.match(llms, /https:\/\/buildboosters\.com\/demo\?biz=[^&\s]+&trade=roofing&city=Miami/);
  assert.match(llms, /Accept: text\/markdown/);
  assert.ok(!llms.includes('—'), 'no em dashes');
  // Every trade the demo link names is a real option in the home page's demo form.
  const form = fs.readFileSync(path.join(ROOT, 'src/pages/index.html'), 'utf8');
  const listed = llms.match(/`trade` is one of (.+?), and `city`/)[1].replace(/ or /, ', ').split(/,\s*/);
  for (const t of listed) assert.ok(form.includes(`<option value="${t.trim()}">`), `trade ${t} is in the form`);
});

test('vercel.json sends Vary: Accept on pages and the Markdown type on .md files', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  const vary = cfg.headers.find((h) => h.headers.some((x) => x.key === 'Vary' && x.value === 'Accept'));
  assert.ok(vary);
  const varyRe = new RegExp('^' + vary.source + '$');
  for (const p of ['/', '/pricing', '/no-such-page']) assert.ok(varyRe.test(p), `Vary on ${p}`);
  assert.ok(!varyRe.test('/api/form-check'));
  const mdRule = cfg.headers.find((h) => h.source.includes('\\.md'));
  assert.ok(mdRule.headers.some((x) => x.key === 'Content-Type' && x.value === 'text/markdown; charset=utf-8'));
});

test('the middleware runs on page addresses only', async () => {
  const mw = await import(path.join(ROOT, 'middleware.js'));
  assert.strictEqual(typeof mw.default, 'function');
  const re = new RegExp('^' + mw.config.matcher[0] + '$');
  for (const p of ['/', '/pricing', '/no-such-page', '/welcome/abc']) assert.ok(re.test(p), `runs on ${p}`);
  for (const p of ['/api/form-check', '/pricing.md', '/llms.txt', '/sitemap.xml', '/assets/css/site.css', '/images/a.webp', '/favicon.ico'])
    assert.ok(!re.test(p), `skips ${p}`);
});

test('a lookup that does not come back as Markdown is not served as Markdown', async () => {
  // A protected preview answers every lookup with its HTML login page and a 200.
  const fetchFn = async () => new Response('<html>Log in</html>', { status: 200, headers: { 'content-type': 'text/html' } });
  const res = await md.handle(req('/help', 'text/markdown, text/html'), fetchFn);
  assert.strictEqual(res.headers.get('x-middleware-next'), '1');
});

test('lookups carry the preview bypass header and cookie when the request has them', async () => {
  const { fetchFn, calls } = fakeSite({ '/index.md': '# Home\n' });
  const r = new Request('https://x.vercel.app/', { headers: { accept: 'text/markdown', cookie: '_vercel_jwt=abc', 'x-vercel-protection-bypass': 's3cret' } });
  await md.handle(r, fetchFn);
  assert.strictEqual(calls[0].headers.cookie, '_vercel_jwt=abc');
  assert.strictEqual(calls[0].headers['x-vercel-protection-bypass'], 's3cret');
});
