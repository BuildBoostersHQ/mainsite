// Markdown for AI agents.
//
// Every page on the site also exists as Markdown: build.js writes dist/<page>.md next to dist/<page>.html
// using htmlToMarkdown below, and middleware.js answers a request for the normal page address with that
// Markdown when the request's Accept header prefers text/markdown (the acceptmarkdown.com rules). Browsers
// never ask for Markdown, so they keep getting the same HTML as before.
//
// This file is CommonJS with no dependencies so build.js, the middleware and the tests can all load it.

const SITE = 'https://buildboosters.com';
const MD_TYPE = 'text/markdown; charset=utf-8';

// ---------------------------------------------------------------------------------------------------
// Accept negotiation
// ---------------------------------------------------------------------------------------------------

// Parse an Accept header into [{ type, subtype, q, index }]. Bad entries are skipped, not guessed at.
function parseAccept(header) {
  if (!header || !String(header).trim()) return [];
  return String(header).split(',').map((part, index) => {
    const [range, ...params] = part.trim().split(';').map((s) => s.trim());
    const m = /^([a-z0-9!#$&^_.+-]+|\*)\/([a-z0-9!#$&^_.+-]+|\*)$/i.exec(range || '');
    if (!m) return null;
    let q = 1;
    for (const p of params) {
      const qm = /^q\s*=\s*([0-9](?:\.[0-9]{0,3})?)$/i.exec(p);
      if (qm) q = Math.min(1, Math.max(0, parseFloat(qm[1])));
    }
    return { type: m[1].toLowerCase(), subtype: m[2].toLowerCase(), q, index };
  }).filter(Boolean);
}

// How much the client wants one media type: the q of the most specific range that matches it
// (text/markdown beats text/* beats */*), plus that range's specificity and position for tie-breaks.
function preference(entries, type) {
  const [t, s] = type.split('/');
  let best = null;
  for (const e of entries) {
    let spec = -1;
    if (e.type === t && e.subtype === s) spec = 2;
    else if (e.type === t && e.subtype === '*') spec = 1;
    else if (e.type === '*' && e.subtype === '*') spec = 0;
    if (spec < 0) continue;
    if (!best || spec > best.spec || (spec === best.spec && e.index < best.index)) best = { q: e.q, spec, index: e.index };
  }
  return best;
}

// 'markdown', 'html', or null when the client accepts neither (the caller answers 406).
// No Accept header, or one we cannot read, means no constraint, so the page's normal HTML is served.
function negotiate(header) {
  const entries = parseAccept(header);
  if (!entries.length) return 'html';
  const md = preference(entries, 'text/markdown');
  // application/xhtml+xml is the same page as text/html as far as a client is concerned.
  const html = [preference(entries, 'text/html'), preference(entries, 'application/xhtml+xml')]
    .filter(Boolean).sort((a, b) => b.q - a.q || b.spec - a.spec || a.index - b.index)[0] || null;
  const mdQ = md ? md.q : 0;
  const htmlQ = html ? html.q : 0;
  if (mdQ <= 0 && htmlQ <= 0) return null;
  if (mdQ !== htmlQ) return mdQ > htmlQ ? 'markdown' : 'html';
  // Equal weight: the more specific range wins (so "*/*, text/markdown" is Markdown), then whichever
  // the client listed first (so "text/markdown, text/html" is Markdown and "text/html, text/markdown" is HTML).
  if (md.spec !== html.spec) return md.spec > html.spec ? 'markdown' : 'html';
  if (md.index !== html.index) return md.index < html.index ? 'markdown' : 'html';
  return 'html';
}

// ---------------------------------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------------------------------

// /  -> /index.md, /pricing -> /pricing.md, /pricing/ -> /pricing.md. Anything that is not a plain page
// address (nested paths, odd characters) has no Markdown file and gets null.
function mdPathFor(pathname) {
  let p = String(pathname || '/');
  if (p.length > 1) p = p.replace(/\/+$/, '');
  if (p === '/' || p === '' || p === '/index') return '/index.md';
  if (!/^\/[a-z0-9][a-z0-9-]*$/i.test(p)) return null;
  return p + '.md';
}

const pageUrlFor = (mdPath) => (mdPath === '/index.md' ? SITE + '/' : SITE + mdPath.replace(/\.md$/, ''));

// The body sent with a 404 to an agent that asked for Markdown.
function notFoundMarkdown(pathname) {
  const shown = String(pathname || '/').replace(/[\r\n`]/g, '').slice(0, 200);
  return [
    '# Page not found',
    '',
    `There is no page at \`${shown}\` on buildboosters.com. It may have moved, or the address may be mistyped.`,
    '',
    'Where to look instead:',
    '',
    `- [llms.txt](${SITE}/llms.txt): what Build Boosters is, its plans and prices, and links to every main page`,
    `- [Sitemap](${SITE}/sitemap.xml): every public page on the site`,
    `- [Home page](${SITE}/): websites and follow-up systems for contractors`,
    `- [Pricing](${SITE}/pricing): every plan and add-on with prices`,
    '',
    `Any page on this site can be read as Markdown by sending \`Accept: text/markdown\`, or by adding \`.md\` to its address (the home page is ${SITE}/index.md).`,
    '',
  ].join('\n');
}

const NOT_ACCEPTABLE = 'This page is available as:\n\n- text/html\n- text/markdown\n\nSend an Accept header that includes one of them.\n';

// ---------------------------------------------------------------------------------------------------
// The request handler middleware.js runs
// ---------------------------------------------------------------------------------------------------

// Tells Vercel to carry on serving the request as if the middleware were not there.
const passThrough = () => new Response(null, { headers: { 'x-middleware-next': '1' } });

async function handle(request, fetchFn) {
  const method = request.method || 'GET';
  if (method !== 'GET' && method !== 'HEAD') return passThrough();
  const choice = negotiate(request.headers.get('accept'));
  if (choice === 'html') return passThrough();

  const url = new URL(request.url);
  const vary = { Vary: 'Accept', 'Cache-Control': 'no-store' };
  if (choice === null) {
    return new Response(method === 'HEAD' ? null : NOT_ACCEPTABLE, { status: 406, headers: { 'Content-Type': 'text/plain; charset=utf-8', ...vary } });
  }

  // The lookups below go back to this same deployment. On a protected preview they carry the visitor's
  // bypass header and cookie so they are not stopped at Vercel's login page; on the live site there is none.
  const pass = {};
  for (const h of ['cookie', 'x-vercel-protection-bypass']) if (request.headers.get(h)) pass[h] = request.headers.get(h);

  // The client wants Markdown. Serve the page's .md file if it has one. Anything that comes back as
  // something other than Markdown (a login page, an error page) does not count as the file.
  const mdPath = mdPathFor(url.pathname);
  if (mdPath) {
    const res = await fetchFn(new URL(mdPath, url.origin), { redirect: 'manual', headers: { accept: 'text/markdown', ...pass } });
    if (res.status === 200 && /^text\/markdown\b/i.test(res.headers.get('content-type') || '')) {
      const body = method === 'HEAD' ? null : await res.text();
      return new Response(body, { status: 200, headers: {
        'Content-Type': MD_TYPE, Vary: 'Accept', 'Cache-Control': 'public, max-age=0, must-revalidate',
        Link: `<${pageUrlFor(mdPath)}>; rel="canonical"`,
      } });
    }
  }

  // No Markdown version. If the page itself exists (an app page, a prospect preview, a redirect), it
  // has no Markdown form: send its HTML when the client will take HTML, otherwise say so with 406.
  const page = await fetchFn(new URL(url.pathname + url.search, url.origin), { method: 'HEAD', redirect: 'manual', headers: { accept: 'text/html', ...pass } });
  if (page.status !== 404) {
    const htmlOk = (preference(parseAccept(request.headers.get('accept')), 'text/html') || { q: 0 }).q > 0 ||
      (preference(parseAccept(request.headers.get('accept')), 'application/xhtml+xml') || { q: 0 }).q > 0;
    if (htmlOk) return passThrough();
    return new Response(method === 'HEAD' ? null : NOT_ACCEPTABLE, { status: 406, headers: { 'Content-Type': 'text/plain; charset=utf-8', ...vary } });
  }

  return new Response(method === 'HEAD' ? null : notFoundMarkdown(url.pathname), { status: 404, headers: {
    'Content-Type': MD_TYPE, Vary: 'Accept', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex',
  } });
}

// ---------------------------------------------------------------------------------------------------
// HTML to Markdown, for build.js
// ---------------------------------------------------------------------------------------------------

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ldquo: '\u201c', rdquo: '\u201d',
  lsquo: '\u2018', rsquo: '\u2019', hellip: '\u2026', middot: '\u00b7', mdash: '\u2014', ndash: '\u2013', times: '\u00d7',
  rarr: '\u2192', larr: '\u2190', copy: '\u00a9', reg: '\u00ae', trade: '\u2122', bull: '\u2022', deg: '\u00b0', check: '\u2713', divide: '\u00f7', minus: '\u2212', frac12: '\u00bd', le: '\u2264', ge: '\u2265', laquo: '\u00ab', raquo: '\u00bb', shy: '' };
function decode(s) {
  return s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(n); } catch (err) { return m; }
    }
    return Object.prototype.hasOwnProperty.call(ENTITIES, e.toLowerCase()) ? ENTITIES[e.toLowerCase()] : m;
  });
}

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const BLOCK = new Set(['address', 'article', 'aside', 'blockquote', 'caption', 'dd', 'details', 'div', 'dl', 'dt', 'fieldset',
  'figcaption', 'figure', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'li', 'main', 'nav', 'ol', 'p',
  'section', 'summary', 'table', 'ul']);
// Interactive or decorative parts that mean nothing as text: forms, buttons, icons, pop-ups, phone mock-ups.
const DROP_TAGS = new Set(['form', 'button', 'select', 'textarea', 'label', 'input', 'dialog', 'iframe', 'canvas', 'video', 'audio', 'picture', 'output']);
const DROP_CLASS = /(?:^|\s)(?:ph|ph-wrap|ph-s|sheet|typing|bld|no-md)(?:\s|$)/;

function attr(attrs, name) {
  const m = new RegExp('\\s' + name + '\\s*=\\s*("([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i').exec(' ' + attrs);
  return m ? decode(m[2] != null ? m[2] : m[3] != null ? m[3] : m[4]) : null;
}
const hasAttr = (attrs, name) => new RegExp('(^|\\s)' + name + '(\\s|=|$)', 'i').test(attrs);

function absolute(href, pageUrl) {
  if (!href) return '';
  if (/^(mailto:|tel:|sms:)/i.test(href)) return href.replace(/\s/g, '');
  if (/^(javascript:|data:)/i.test(href)) return '';
  try { return new URL(href, pageUrl).toString(); } catch (e) { return ''; }
}

const escText = (s) => s.replace(/([\\`*_[\]])/g, '\\$1');

// Converts the body of one page (the part between the site header and footer) to Markdown.
function htmlToMarkdown(html, { pageUrl = SITE + '/' } = {}) {
  html = String(html)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|svg|noscript|template|textarea|select)\b[^>]*>[\s\S]*?<\/\1>/gi, '');

  const out = [];            // finished blocks
  let line = '';             // inline text being built
  let prefix = '';           // what the current block starts with ("## ", "- ", "> ")
  const lists = [];          // stack of { ordered, n }
  const links = [];          // stack of { href, start }
  const marks = [];          // stack of { tag, start } for bold and italics
  let quote = 0;
  let table = null;          // { rows: [[cell]], row: [], cell: null, head: bool }
  let skip = null;           // { tag, depth } while inside something dropped

  const flush = () => {
    const text = line.replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').trim();
    if (text) {
      let block = prefix === '**' ? '**' + text + '**' : prefix + text;
      if (quote) block = block.split('\n').map((l) => '> ' + l).join('\n');
      out.push(block);
    }
    line = '';
    prefix = '';
  };
  const write = (s) => { if (table && table.cell != null) table.cell += s; else line += s; };
  const current = () => (table && table.cell != null ? table.cell : line);
  const setCurrent = (s) => { if (table && table.cell != null) table.cell = s; else line = s; };

  const re = /<(\/?)([a-zA-Z][\w-]*)([^>]*)>|([^<]+)|</g;
  let m;
  while ((m = re.exec(html))) {
    const [, closing, rawTag, attrs = '', text] = m;
    if (text != null || (!rawTag && m[0] === '<')) {
      if (skip) continue;
      const t = decode(text != null ? text : '<').replace(/\s+/g, ' ');
      write(escText(t));
      continue;
    }
    const tag = rawTag.toLowerCase();
    const selfClosing = VOID.has(tag) || /\/\s*$/.test(attrs);

    if (skip) {
      if (tag === skip.tag && !selfClosing) skip.depth += closing ? -1 : 1;
      if (skip.depth === 0) skip = null;
      continue;
    }
    if (!closing) {
      const cls = attr(attrs, 'class') || '';
      const dropped = DROP_TAGS.has(tag) || hasAttr(attrs, 'hidden') || attr(attrs, 'aria-hidden') === 'true' || DROP_CLASS.test(cls);
      if (dropped) {
        if (!selfClosing) skip = { tag, depth: 1 };
        continue;
      }
      // data-md="text" swaps a visual-only flourish for plain words (the "$$" in "mi$$ed job" reads as "ss").
      const swap = attr(attrs, 'data-md');
      if (swap != null) {
        write(escText(swap));
        if (!selfClosing) skip = { tag, depth: 1 };
        continue;
      }
    }

    // Tables become Markdown tables.
    if (tag === 'table') {
      if (!closing) { flush(); table = { rows: [], row: null, cell: null, head: false, caption: '' }; }
      else if (table) {
        const rows = table.rows.filter((r) => r.some((c) => c));
        if (table.caption) out.push('**' + table.caption + '**');
        if (rows.length) {
          const width = Math.max(...rows.map((r) => r.length));
          const pad = (r) => r.concat(Array(width - r.length).fill(''));
          const fmt = (r) => '| ' + pad(r).map((c) => c.replace(/\|/g, '\\|')).join(' | ') + ' |';
          out.push([fmt(rows[0]), '| ' + Array(width).fill('---').join(' | ') + ' |', ...rows.slice(1).map(fmt)].join('\n'));
        }
        table = null;
      }
      continue;
    }
    if (table) {
      if (tag === 'tr') {
        if (!closing) table.row = [];
        else if (table.row) { table.rows.push(table.row); table.row = null; }
        continue;
      }
      if (tag === 'td' || tag === 'th') {
        if (!closing) table.cell = '';
        else if (table.cell != null) { (table.row || (table.row = [])).push(table.cell.replace(/\s+/g, ' ').trim()); table.cell = null; }
        continue;
      }
      if (tag === 'caption') {
        if (!closing) table.cell = '';
        else { table.caption = (table.cell || '').replace(/\s+/g, ' ').trim(); table.cell = null; }
        continue;
      }
      if (tag === 'br') { write(' '); continue; }
    }

    if (tag === 'br') { write('\n'); continue; }
    if (tag === 'img') {
      const alt = (attr(attrs, 'alt') || '').trim();
      const src = absolute(attr(attrs, 'src'), pageUrl);
      if (alt && src && !/^data:/.test(src)) write(`![${escText(alt)}](${src})`);
      continue;
    }
    if (tag === 'hr') { flush(); out.push('---'); continue; }
    if (tag === 'a') {
      if (!closing) { links.push({ href: absolute(attr(attrs, 'href'), pageUrl), start: current().length }); }
      else {
        const l = links.pop();
        if (l) {
          const s = current();
          const inner = s.slice(l.start).replace(/\s+/g, ' ').trim();
          if (inner && l.href) setCurrent(s.slice(0, l.start) + `[${inner}](${l.href})`);
        }
      }
      continue;
    }
    if (tag === 'strong' || tag === 'b' || tag === 'em' || tag === 'i') {
      if (!closing) {
        // Tags written edge to edge (<b>Essentials</b><i>$147</i>) need a space so the marks still read.
        if (/[^\s(\[]$/.test(current()) && html[m.index - 1] === '>') write(' ');
        marks.push({ tag, start: current().length });
      }
      else {
        const mk = marks.pop();
        if (mk) {
          const s = current();
          const inner = s.slice(mk.start).trim();
          const wrap = tag === 'em' || tag === 'i' ? '_' : '**';
          const after = /\s$/.test(s) || html[re.lastIndex] === '<' ? ' ' : '';
          if (inner) setCurrent(s.slice(0, mk.start) + (/^\s/.test(s.slice(mk.start)) ? ' ' : '') + wrap + inner + wrap + after);
        }
      }
      continue;
    }
    if (table) continue;

    if (/^h[1-6]$/.test(tag)) {
      flush();
      if (!closing) prefix = '#'.repeat(Number(tag[1])) + ' ';
      continue;
    }
    if (tag === 'ul' || tag === 'ol') {
      flush();
      if (!closing) lists.push({ ordered: tag === 'ol', n: 0 });
      else lists.pop();
      continue;
    }
    if (tag === 'li') {
      flush();
      if (!closing) {
        const l = lists[lists.length - 1];
        const indent = '  '.repeat(Math.max(0, lists.length - 1));
        prefix = indent + (l && l.ordered ? `${++l.n}. ` : '- ');
      }
      continue;
    }
    if (tag === 'blockquote') { flush(); quote += closing ? -1 : 1; if (quote < 0) quote = 0; continue; }
    if (tag === 'dt') { flush(); if (!closing) prefix = '**'; continue; }
    if (BLOCK.has(tag)) {
      // Keep a list item's prefix when a <p> or <div> opens inside it.
      if (prefix && !line.trim() && !closing) continue;
      flush();
      continue;
    }
    // Anything else (span, small, time, abbr, ...) is inline: its text stays, the tag goes.
    if (tag === 'small' || tag === 'span') write(' ');
  }
  flush();

  const blocks = out;
  // Lists read as one block, so consecutive list items are joined with single newlines.
  let md = '';
  blocks.forEach((b, i) => {
    const isItem = /^\s*(?:[-*]|\d+\.) /.test(b);
    const prevItem = i > 0 && /^\s*(?:[-*]|\d+\.) /.test(blocks[i - 1]);
    md += i === 0 ? b : (isItem && prevItem ? '\n' : '\n\n') + b;
  });
  return md.replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

// The Markdown file for one built page: its own content, then where to find the rest.
function pageMarkdown({ title, description, body, pageUrl }) {
  const md = htmlToMarkdown(body, { pageUrl });
  const intro = description ? `> ${description}\n\n` : '';
  // The page's own H1 goes first, then the one-line summary, then the rest of the page in order.
  const h1 = /^# .+$/m.exec(md);
  const rest = h1 ? (md.slice(0, h1.index) + md.slice(h1.index + h1[0].length)).replace(/^\n+/, '').replace(/\n{3,}/g, '\n\n') : md;
  const doc = `${h1 ? h1[0] : '# ' + title.replace(/\s*\|\s*Build Boosters\s*$/, '')}\n\n${intro}${rest}`;
  return `${doc}\n---\n\nSource: ${pageUrl}\n\nMore about Build Boosters for AI agents: ${SITE}/llms.txt\n`;
}

module.exports = { SITE, MD_TYPE, parseAccept, negotiate, mdPathFor, notFoundMarkdown, handle, htmlToMarkdown, pageMarkdown };
