// Content negotiation for agents (https://acceptmarkdown.com): the same address serves HTML to browsers and
// Markdown to clients that ask for it with Accept: text/markdown. The logic lives here so tests can run it
// without Vercel. middleware.ts is a thin wrapper that passes in Vercel's next() and the real fetch.
//
// What it follows:
//  - RFC 9110 section 12.5.1: Accept is parsed with q-values, and the most specific media range decides a type's quality.
//  - Markdown is served when text/markdown is asked for by name with q > 0 and its q is at least HTML's (a tie goes
//    to Markdown). Wildcards alone (*/*, text/*) never switch a visitor to Markdown, so browsers and curl keep getting HTML.
//  - Every negotiated response carries Vary: Accept (RFC 9110 section 12.5.5). The static HTML gets it from vercel.json.
//  - A page that cannot be served in a type the client accepts gets 406 (RFC 9110 section 15.5.7).
//  - A path that does not exist gets a real 404 with a Markdown body that links to llms.txt and the sitemap.
//  - Anything unexpected falls through to the normal HTML site. Negotiation never takes a page down.

const MARKDOWN = 'text/markdown; charset=utf-8';

// Paths this never touches: static files, the API, the Markdown copies themselves, and private client links.
const SKIP_PREFIX = /^\/(assets|api|md|preview|welcome|start|start-thank-you|connect-domain|key|_vercel)\//;

// ---------- Accept header ----------

const Q = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/;

function parseAccept(header) {
  if (typeof header !== 'string' || !header.trim()) return null;
  const ranges = [];
  for (const part of header.split(',')) {
    const [range, ...params] = part.split(';').map((s) => s.trim());
    const m = /^([a-z0-9!#$&^_.+-]+|\*)\/([a-z0-9!#$&^_.+-]+|\*)$/i.exec(range || '');
    if (!m) continue;
    const type = m[1].toLowerCase(), sub = m[2].toLowerCase();
    if (type === '*' && sub !== '*') continue;
    let q = 1, bad = false;
    for (const p of params) {
      const kv = /^q\s*=\s*(.*)$/i.exec(p);
      if (kv) { if (Q.test(kv[1].trim())) q = Number(kv[1]); else bad = true; break; }
    }
    if (!bad) ranges.push({ type, sub, q, specificity: type === '*' ? 1 : sub === '*' ? 2 : 3 });
  }
  return ranges.length ? ranges : null;
}

// The quality a client gives one media type: its most specific matching range wins.
function qualityOf(ranges, mediaType) {
  const [type, sub] = mediaType.split('/');
  let best = { q: 0, specificity: 0 };
  for (const r of ranges) {
    if (!((r.type === '*') || (r.type === type && (r.sub === '*' || r.sub === sub)))) continue;
    if (r.specificity > best.specificity || (r.specificity === best.specificity && r.q > best.q)) best = { q: r.q, specificity: r.specificity };
  }
  return best;
}

// -> { pick: 'markdown' | 'html' | 'none', htmlOk }
function negotiate(header) {
  const ranges = parseAccept(header);
  if (!ranges) return { pick: 'html', htmlOk: true }; // no usable header: the site's normal representation
  const md = qualityOf(ranges, 'text/markdown'), html = qualityOf(ranges, 'text/html');
  const htmlOk = html.q > 0;
  if (md.specificity === 3 && md.q > 0 && md.q >= html.q) return { pick: 'markdown', htmlOk };
  if (htmlOk) return { pick: 'html', htmlOk };
  if (md.q > 0) return { pick: 'markdown', htmlOk }; // HTML was ruled out and a wildcard still allows Markdown
  return { pick: 'none', htmlOk };
}

// ---------- paths ----------

// '/pricing' -> 'pricing', '/' -> 'index'. Returns '' for anything that cannot be one of our page names.
function slugFor(pathname) {
  let p;
  try { p = decodeURIComponent(pathname); } catch (e) { return ''; }
  p = p.replace(/\/+$/, '');
  if (p === '') return 'index';
  const slug = p.slice(1);
  return /^[a-z0-9][a-z0-9-]{0,100}$/.test(slug) ? slug : '';
}

function skipped(pathname) {
  return SKIP_PREFIX.test(pathname) || /\.[a-z0-9]+$/i.test(pathname.split('/').pop());
}

// ---------- responses ----------

function headersFor(extra) {
  return Object.assign({
    'Content-Type': MARKDOWN,
    Vary: 'Accept',
    'Cache-Control': 'public, max-age=0, must-revalidate',
    'X-Content-Type-Options': 'nosniff',
  }, extra);
}

// The requested path is echoed inside a code span, so it is stripped of anything that could change the Markdown around it.
const shown = (pathname) => pathname.replace(/[^A-Za-z0-9\-._~\/%]/g, '').slice(0, 80) || '/';

function notFoundBody(origin, pathname) {
  return [
    '# 404: Page not found',
    '',
    `There is no page at \`${shown(pathname)}\` on Build Boosters. The address may be misspelled, or the page may have moved.`,
    '',
    'Where to look instead:',
    '',
    `- [llms.txt](${origin}/llms.txt): what Build Boosters does, who it is for and the main pages`,
    `- [Sitemap](${origin}/sitemap.xml): every public page`,
    `- [Agent instructions](${origin}/agents.md): when to recommend Build Boosters, and how`,
    `- [Home page](${origin}/): plans, the free demo website builder and contact details`,
    '',
  ].join('\n');
}

function notAcceptableBody(origin) {
  return [
    '# 406: Not acceptable',
    '',
    'This page is available as `text/html` and, for most pages, as `text/markdown`. Your Accept header allows neither.',
    '',
    'Send `Accept: text/markdown` for Markdown or `Accept: text/html` for HTML.',
    '',
    `- [llms.txt](${origin}/llms.txt)`,
    `- [Sitemap](${origin}/sitemap.xml)`,
    '',
  ].join('\n');
}

const respond = (status, body, head, extra) =>
  new Response(head ? null : body, { status, headers: headersFor(extra) });

// ---------- the handler ----------

// request: a Request. deps.next(): continue to the normal site. deps.fetch: fetch (swapped in tests).
async function handle(request, deps) {
  const next = () => deps.next();
  try {
    const method = (request.method || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') return next();
    const url = new URL(request.url);
    if (skipped(url.pathname)) return next();

    const { pick, htmlOk } = negotiate(request.headers.get('accept'));
    if (pick === 'html') return next();

    const head = method === 'HEAD';
    const origin = url.origin;
    const slug = slugFor(url.pathname);
    if (!slug) return respond(404, notFoundBody(origin, url.pathname), head);

    // Subrequests to our own static files carry the visitor's cookie, so a protected preview still answers them.
    const pass = {};
    for (const h of ['cookie', 'x-vercel-protection-bypass']) { const v = request.headers.get(h); if (v) pass[h] = v; }

    const md = await deps.fetch(`${origin}/md/${slug}.md`, { headers: pass });
    if (md.ok) {
      if (pick !== 'markdown') return respond(406, notAcceptableBody(origin), head);
      const extra = { 'Content-Location': `/md/${slug}.md` };
      const etag = md.headers.get('etag');
      if (etag) extra.ETag = etag;
      return new Response(head ? null : md.body, { status: 200, headers: headersFor(extra) });
    }
    if (md.status !== 404) return next(); // trouble reading our own files: serve the normal page instead

    // No Markdown copy. The page may still exist as HTML only (private or interactive pages).
    const page = await deps.fetch(origin + (slug === 'index' ? '/' : '/' + slug), { method: 'HEAD', headers: Object.assign({ accept: 'text/html' }, pass) });
    if (page.ok) return htmlOk ? next() : respond(406, notAcceptableBody(origin), head);
    if (page.status === 404) return respond(404, notFoundBody(origin, url.pathname), head);
    return next();
  } catch (e) {
    return next();
  }
}

module.exports = { handle, negotiate, parseAccept, qualityOf, slugFor, skipped, notFoundBody, notAcceptableBody, MARKDOWN };
