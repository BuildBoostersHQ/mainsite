// Tests for Accept: text/markdown negotiation and the Markdown 404. Run: node tests/markdown-negotiation.test.js
// Part 1 checks the Accept rules. Part 2 checks the handler with a fake fetch. Part 3 builds the site and runs the handler
// against a small local server that serves dist/ the way Vercel does (clean URLs, a real 404 status).
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { execSync } = require('child_process');
const { handle, negotiate, parseAccept, slugFor, skipped } = require('../lib/markdown-negotiation.js');

const ROOT = path.join(__dirname, '..');
const pick = (h) => negotiate(h).pick;

// ---------- Part 1: the Accept header ----------

// Markdown is served only when it is asked for by name.
assert.strictEqual(pick('text/markdown'), 'markdown');
assert.strictEqual(pick('text/markdown, text/html, */*'), 'markdown', 'what Claude Code sends');
assert.strictEqual(pick('text/markdown;q=0.9, text/html;q=0.8'), 'markdown');
assert.strictEqual(pick('text/html, text/markdown'), 'markdown', 'a tie at q=1 goes to Markdown');
assert.strictEqual(pick('TEXT/Markdown'), 'markdown', 'media types are not case sensitive');
assert.strictEqual(pick('text/markdown; variant=GFM'), 'markdown', 'other parameters are ignored');

// q-values are honored.
assert.strictEqual(pick('text/markdown;q=0.5, text/html;q=0.9'), 'html');
assert.strictEqual(pick('text/markdown;q=0, text/html'), 'html', 'q=0 means not acceptable');
assert.strictEqual(pick('text/markdown;q=0'), 'none');
assert.strictEqual(pick('text/markdown;q=0.001'), 'markdown');

// Wildcards alone never switch anyone to Markdown, so browsers and curl keep getting HTML.
assert.strictEqual(pick('*/*'), 'html');
assert.strictEqual(pick('text/*'), 'html');
assert.strictEqual(pick('text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8'), 'html', 'a browser');
assert.strictEqual(pick('text/html'), 'html');

// No header, or one that cannot be read: the normal HTML page.
assert.strictEqual(pick(undefined), 'html');
assert.strictEqual(pick(null), 'html');
assert.strictEqual(pick(''), 'html');
assert.strictEqual(pick('garbage'), 'html');
assert.strictEqual(pick('text/markdown;q=abc'), 'html', 'a range with a broken q is ignored');

// Types the site cannot give: 406. A wildcard that still allows Markdown when HTML is ruled out gets Markdown.
assert.strictEqual(pick('application/json'), 'none');
assert.strictEqual(pick('image/png, application/pdf'), 'none');
assert.strictEqual(pick('text/html;q=0, */*'), 'markdown');
assert.strictEqual(pick('text/html;q=0, text/markdown'), 'markdown');
assert.strictEqual(negotiate('text/markdown').htmlOk, false);
assert.strictEqual(negotiate('text/markdown, text/html;q=0.1').htmlOk, true);
assert.strictEqual(negotiate('text/markdown, */*;q=0.1').htmlOk, true);

// The most specific range decides a type's quality.
const r = parseAccept('text/*;q=0.2, text/html;q=0.9, */*;q=0.1');
assert.strictEqual(r.length, 3);
assert.strictEqual(pick('text/*;q=0.2, text/markdown;q=0.3, text/html;q=0.1'), 'markdown');
assert.strictEqual(pick('*/*;q=0.1, text/markdown;q=0.2, text/html;q=0.9'), 'html');

// Page names.
assert.strictEqual(slugFor('/'), 'index');
assert.strictEqual(slugFor('/pricing'), 'pricing');
assert.strictEqual(slugFor('/pricing/'), 'pricing');
assert.strictEqual(slugFor('/websites-for-roofers'), 'websites-for-roofers');
assert.strictEqual(slugFor('/a/b'), '', 'only top-level pages');
assert.strictEqual(slugFor('/..%2Fetc'), '');
assert.strictEqual(slugFor('/%'), '', 'a broken escape');
assert.strictEqual(slugFor('/Pricing'), '', 'page names are lower case');
assert.strictEqual(slugFor('/' + 'a'.repeat(200)), '');
assert.strictEqual(skipped('/assets/css/site.css'), true);
assert.strictEqual(skipped('/api/onboarding'), true);
assert.strictEqual(skipped('/md/pricing.md'), true);
assert.strictEqual(skipped('/agents.md'), true);
assert.strictEqual(skipped('/sitemap.xml'), true);
assert.strictEqual(skipped('/start/ABC123'), true, 'private client links are never touched');
assert.strictEqual(skipped('/key/token'), true);
assert.strictEqual(skipped('/start'), false);
assert.strictEqual(skipped('/pricing'), false);
assert.strictEqual(skipped('/'), false);

// ---------- Part 2: the handler with a fake fetch ----------

const NEXT = Symbol('next');
const next = () => NEXT;
const req = (url, accept, method = 'GET', extra = {}) => new Request(url, { method, headers: Object.assign(accept === undefined ? {} : { accept }, extra) });

// A fake site: these pages have a Markdown copy, these exist only as HTML, anything else is a 404.
function fakeFetch(calls) {
  const md = { index: '# Home\n', pricing: '# Pricing\n\nEssentials $147\n' };
  const htmlOnly = new Set(['start', 'thank-you']);
  return async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', headers: init.headers || {} });
    const u = new URL(url);
    const m = u.pathname.match(/^\/md\/(.+)\.md$/);
    if (m) return md[m[1]] ? new Response(md[m[1]], { status: 200, headers: { etag: '"abc"' } }) : new Response('nope', { status: 404 });
    const slug = u.pathname === '/' ? 'index' : u.pathname.slice(1);
    return md[slug] || htmlOnly.has(slug) ? new Response('<html>', { status: 200 }) : new Response('nope', { status: 404 });
  };
}

(async () => {
  const calls = [];
  const deps = { next, fetch: fakeFetch(calls) };
  const h = (url, accept, method, extra) => handle(req(url, accept, method, extra), deps);
  const O = 'https://buildboosters.com';

  // Markdown for Accept: text/markdown, with the right headers.
  let res = await h(O + '/', 'text/markdown');
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.headers.get('content-type'), 'text/markdown; charset=utf-8');
  assert.strictEqual(res.headers.get('vary'), 'Accept');
  assert.strictEqual(res.headers.get('content-location'), '/md/index.md');
  assert.strictEqual(res.headers.get('x-content-type-options'), 'nosniff');
  assert.strictEqual(res.headers.get('etag'), '"abc"');
  assert.strictEqual(await res.text(), '# Home\n');
  res = await h(O + '/pricing?utm_source=x', 'text/markdown, text/html;q=0.9');
  assert.strictEqual(res.status, 200);
  assert.ok((await res.text()).includes('$147'));
  res = await h(O + '/pricing/', 'text/markdown');
  assert.strictEqual(res.status, 200, 'a trailing slash is the same page');

  // HEAD: the same headers and no body.
  res = await h(O + '/pricing', 'text/markdown', 'HEAD');
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.headers.get('content-type'), 'text/markdown; charset=utf-8');
  assert.strictEqual(res.headers.get('vary'), 'Accept');
  assert.strictEqual(await res.text(), '');

  // HTML requests go straight to the normal site and never touch the files.
  const before = calls.length;
  for (const accept of ['text/html', '*/*', undefined, 'text/html,application/xhtml+xml,*/*;q=0.8', 'text/markdown;q=0.1, text/html']) {
    assert.strictEqual(await h(O + '/pricing', accept), NEXT, `html for Accept: ${accept}`);
  }
  assert.strictEqual(calls.length, before, 'no subrequests for HTML visitors');

  // Static files, the API, the Markdown copies and private links are left alone, whatever the client asks for.
  for (const p of ['/assets/css/site.css', '/api/onboarding', '/md/pricing.md', '/agents.md', '/llms.txt', '/sitemap.xml', '/start/CODE', '/welcome/CODE', '/preview/x']) {
    assert.strictEqual(await h(O + p, 'text/markdown'), NEXT, p);
  }
  assert.strictEqual(await h(O + '/pricing', 'text/markdown', 'POST'), NEXT, 'only GET and HEAD');

  // 404: a real 404 status and a Markdown body with a link to llms.txt and the sitemap.
  res = await h(O + '/__ora-404-probe-3qab2yzx', 'text/markdown');
  assert.strictEqual(res.status, 404);
  assert.strictEqual(res.headers.get('content-type'), 'text/markdown; charset=utf-8');
  assert.strictEqual(res.headers.get('vary'), 'Accept');
  let body = await res.text();
  assert.ok(body.length > 20);
  assert.ok(body.includes('# 404'));
  assert.ok(body.includes('/llms.txt') && body.includes('/sitemap.xml'));
  assert.ok(body.includes('`/__ora-404-probe-3qab2yzx`'));
  res = await h(O + '/missing', 'text/markdown', 'HEAD');
  assert.strictEqual(res.status, 404);
  assert.strictEqual(await res.text(), '');
  res = await h(O + '/deep/missing/path', 'text/markdown');
  assert.strictEqual(res.status, 404, 'a path that can never be a page is a 404 without any lookup');

  // Whatever is in the address cannot change the Markdown around it.
  res = await h(O + '/' + encodeURIComponent('x`](http://evil.test)\n# hi'), 'text/markdown');
  body = await res.text();
  assert.strictEqual(res.status, 404);
  assert.ok(!body.includes('evil.test)') && !body.includes('\n# hi'), body);
  assert.ok(!/`[^`\n]*`[^`\n]*`/.test(body.split('\n')[2]), 'one code span');

  // A page that exists only as HTML: HTML if the client takes HTML, 406 if it asked for nothing else.
  assert.strictEqual(await h(O + '/start', 'text/markdown, text/html'), NEXT);
  assert.strictEqual(await h(O + '/start', 'text/markdown, */*;q=0.1'), NEXT);
  res = await h(O + '/start', 'text/markdown');
  assert.strictEqual(res.status, 406);
  assert.strictEqual(res.headers.get('vary'), 'Accept');
  assert.ok((await res.text()).includes('# 406'));

  // 406 when the client accepts neither type, and 404 still wins for pages that do not exist.
  res = await h(O + '/pricing', 'application/json');
  assert.strictEqual(res.status, 406);
  assert.strictEqual(res.headers.get('content-type'), 'text/markdown; charset=utf-8');
  assert.strictEqual((await h(O + '/missing', 'application/json')).status, 404);
  assert.strictEqual((await h(O + '/pricing', 'text/markdown;q=0')).status, 406);

  // Subrequests carry the visitor's cookie, so a protected preview still answers them.
  calls.length = 0;
  await h(O + '/pricing', 'text/markdown', 'GET', { cookie: '_vercel_jwt=abc' });
  assert.strictEqual(calls[0].headers.cookie, '_vercel_jwt=abc');
  assert.strictEqual(calls[0].url, O + '/md/pricing.md');

  // Trouble reading our own files never breaks the page: it falls back to the normal site.
  const broken = (status) => ({ next, fetch: async () => new Response('', { status }) });
  assert.strictEqual(await handle(req(O + '/pricing', 'text/markdown'), broken(500)), NEXT);
  assert.strictEqual(await handle(req(O + '/pricing', 'text/markdown'), broken(401)), NEXT);
  assert.strictEqual(await handle(req(O + '/pricing', 'text/markdown'), { next, fetch: async () => { throw new Error('offline'); } }), NEXT);
  // Our Markdown files fail to load but the page itself is fine: the page is served, even to a client that asked for Markdown only.
  const mdDown = { next, fetch: async (url) => new Response('', { status: /\/md\//.test(url) ? 503 : 200 }) };
  assert.strictEqual(await handle(req(O + '/pricing', 'text/markdown'), mdDown), NEXT);

  // ---------- Part 3: the real built site behind a small Vercel-like server ----------

  execSync('node build.js', { cwd: ROOT, stdio: 'ignore' });
  const DIST = path.join(ROOT, 'dist');
  const types = { '.html': 'text/html; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml' };
  const serve = (pathname) => { // clean URLs: /x is x.html, / is index.html
    const clean = pathname === '/' ? '/index.html' : /\.[a-z0-9]+$/i.test(pathname) ? pathname : pathname + '.html';
    const file = path.join(DIST, path.normalize(clean));
    if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return null;
    return { file, type: types[path.extname(file)] || 'application/octet-stream' };
  };
  const server = http.createServer((q, s) => {
    const f = serve(new URL(q.url, 'http://x').pathname);
    if (!f) { s.writeHead(404, { 'content-type': 'text/html; charset=utf-8' }); return s.end(fs.readFileSync(path.join(DIST, '404.html'))); }
    s.writeHead(200, { 'content-type': f.type }); s.end(q.method === 'HEAD' ? undefined : fs.readFileSync(f.file));
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const L = `http://127.0.0.1:${server.address().port}`;
  const live = { next, fetch };
  const g = (p, accept, method) => handle(req(L + p, accept, method), live);
  try {
    // The home page, as the readiness check asks for it.
    res = await g('/', 'text/markdown');
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers.get('content-type'), 'text/markdown; charset=utf-8');
    assert.strictEqual(res.headers.get('vary'), 'Accept');
    body = await res.text();
    assert.ok(body.trim().length > 500 && body.startsWith('# '), 'a real page');
    assert.ok(!/<(div|section|script|style|svg)\b/i.test(body), 'no HTML left in the Markdown');
    assert.ok(body.includes('(786) 933-8832'));
    // The same address still gives HTML to browsers.
    assert.strictEqual(await g('/', 'text/html'), NEXT);
    assert.strictEqual(await g('/', 'text/html,application/xhtml+xml,*/*;q=0.8'), NEXT);

    // Every public page in the sitemap answers in Markdown.
    const locs = [...fs.readFileSync(path.join(DIST, 'sitemap.xml'), 'utf8').matchAll(/<loc>https:\/\/buildboosters\.com([^<]*)<\/loc>/g)].map((m) => m[1] || '/');
    assert.ok(locs.length > 50);
    for (const p of locs) {
      const rr = await g(p, 'text/markdown');
      assert.strictEqual(rr.status, 200, `${p} in Markdown`);
      assert.strictEqual(rr.headers.get('content-type'), 'text/markdown; charset=utf-8', p);
      const t = await rr.text();
      assert.ok(t.startsWith('# ') && t.length > 200, `${p} has content`);
      assert.ok(!/<(div|section|script|style|svg|a)\b/i.test(t), `${p} has no HTML`);
    }

    // Pricing has the plan prices in it.
    const pricing = await (await g('/pricing', 'text/markdown')).text();
    for (const price of ['$147', '$279', '$497']) assert.ok(pricing.includes(price), price + ' on the pricing page');

    // A path that does not exist: 404 with a Markdown body.
    res = await g('/__ora-404-probe-3qab2yzx', 'text/markdown');
    assert.strictEqual(res.status, 404);
    assert.strictEqual(res.headers.get('content-type'), 'text/markdown; charset=utf-8');
    assert.ok((await res.text()).includes(`${L}/llms.txt`));
    // The same path for a browser is the existing HTML 404.
    assert.strictEqual(await g('/__ora-404-probe-3qab2yzx', 'text/html'), NEXT);

    // Private pages have no Markdown copy and are not offered as one.
    assert.ok(!fs.existsSync(path.join(DIST, 'md', 'start.md')));
    assert.ok(!fs.existsSync(path.join(DIST, 'md', 'demo.md')));
    assert.strictEqual((await g('/start', 'text/markdown')).status, 406);
    assert.strictEqual(await g('/start', 'text/markdown, text/html'), NEXT);
  } finally {
    server.close();
  }

  console.log('markdown-negotiation: all checks passed');
})().catch((e) => { console.error(e); process.exit(1); });
