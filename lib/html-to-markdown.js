// Turns a page's HTML into Markdown for agents that ask for it (Accept: text/markdown).
// No dependencies. It handles the markup this site actually uses: headings, paragraphs, lists, links,
// tables, FAQ blocks, cards, quotes. Scripts, styles, icons, buttons and form controls are left out.
// Run by build.js, which writes one file per page into dist/md/.

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '-', mdash: '-', hellip: '...',
  rarr: '->', larr: '<-', middot: '·', bull: '·', copy: '©', reg: '®', trade: '™', lsquo: "'", rsquo: "'", ldquo: '"',
  rdquo: '"', times: 'x', check: '✓' };

function decode(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(code).replace(/ /g, ' '); } catch (err) { return ''; }
    }
    const v = NAMED[e.toLowerCase()];
    return v === undefined ? m : v;
  });
}

const VOID = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'source', 'wbr', 'col']);
// Never rendered, together with everything inside them.
const DROP = new Set(['script', 'style', 'noscript', 'svg', 'template', 'iframe', 'button', 'select', 'textarea', 'input',
  'canvas', 'video', 'audio', 'picture', 'head', 'dialog']);
const BLOCK = new Set(['div', 'section', 'article', 'header', 'footer', 'main', 'aside', 'nav', 'figure', 'figcaption', 'address',
  'p', 'ul', 'ol', 'li', 'table', 'blockquote', 'pre', 'hr', 'details', 'summary', 'dl', 'dt', 'dd', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'form']);

function parse(html) {
  html = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1\s*>/gi, '');
  const root = { tag: '#root', attrs: {}, children: [] };
  const stack = [root];
  const re = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>|([^<]+|<)/g;
  let m;
  while ((m = re.exec(html))) {
    const top = stack[stack.length - 1];
    if (m[4] !== undefined) { top.children.push({ text: m[4] }); continue; }
    const closing = m[1] === '/', tag = m[2].toLowerCase();
    if (closing) {
      for (let i = stack.length - 1; i > 0; i--) if (stack[i].tag === tag) { stack.length = i; break; }
      continue;
    }
    const attrs = {};
    m[3].replace(/([^\s=\/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g, (x, k, a, b, c) => {
      attrs[k.toLowerCase()] = decode(a !== undefined ? a : b !== undefined ? b : c !== undefined ? c : '');
    });
    // A new <li> or <p> closes the previous one when it was left open.
    if (tag === 'li' && top.tag === 'li') stack.pop();
    if (tag === 'p' && top.tag === 'p') stack.pop();
    const node = { tag, attrs, children: [] };
    stack[stack.length - 1].children.push(node);
    if (!VOID.has(tag) && !/\/\s*$/.test(m[3])) stack.push(node);
  }
  return root;
}

const cls = (n) => ' ' + (n.attrs.class || '') + ' ';
const hasClass = (n, c) => cls(n).includes(' ' + c + ' ');

function hidden(n) {
  return DROP.has(n.tag) || n.attrs['aria-hidden'] === 'true' || 'hidden' in n.attrs || hasClass(n, 'crumb');
}

function plain(nodes) { // all the text under some nodes, as one line
  let s = '';
  for (const n of nodes) {
    if (n.text !== undefined) s += decode(n.text);
    else if (!hidden(n)) s += (n.tag === 'br' ? ' ' : '') + plain(n.children) + (BLOCK.has(n.tag) ? ' ' : '');
  }
  return s.replace(/\s+/g, ' ').trim();
}

function hasBlock(nodes) {
  return nodes.some((n) => n.text === undefined && !hidden(n) && (BLOCK.has(n.tag) || hasBlock(n.children)));
}

function makeContext(site, pageUrl) {
  const abs = (href) => {
    href = (href || '').trim();
    if (!href || /^javascript:/i.test(href)) return '';
    if (href[0] === '#') return pageUrl + href;
    if (href.startsWith('//')) return 'https:' + href;
    if (href[0] === '/') return site + href;
    return /^(https?:|mailto:|tel:)/i.test(href) ? href : '';
  };
  return { abs, sawForm: false };
}

const clean = (s) => s.replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n').replace(/[ \t]{2,}/g, ' ').replace(/^\s+|\s+$/g, '');

// Elements that sit side by side with no space in the HTML, such as <b>Title</b><span>detail</span>, are laid out on
// separate lines by the page's styles. In Markdown they need a space between them or the words run together.
const RUN = new Set(['span', 'small', 'b', 'strong', 'em', 'i', 'a', 'code']);

function inline(nodes, ctx) {
  let s = '';
  let prev = null;
  for (const n of nodes) {
    if (n.text !== undefined) { s += decode(n.text).replace(/\s+/g, ' '); prev = null; continue; }
    if (hidden(n)) continue;
    if (prev && RUN.has(prev.tag) && RUN.has(n.tag) && s && !/\s$/.test(s)) s += ' ';
    prev = n;
    if (n.tag === 'br') { s += '\n'; continue; }
    if (n.tag === 'img') { const alt = (n.attrs.alt || '').trim(), src = ctx.abs(n.attrs.src); if (alt && src) s += `![${alt}](${src})`; continue; }
    const inner = inline(n.children, ctx);
    if (!inner.trim()) continue;
    if (n.tag === 'a') { const href = ctx.abs(n.attrs.href); s += href ? `[${inner.trim()}](${href})` : inner; }
    else if (n.tag === 'strong' || n.tag === 'b') s += `**${inner.trim()}**`;
    else if (n.tag === 'em' || n.tag === 'i') s += `*${inner.trim()}*`;
    else if (n.tag === 'code') s += '`' + inner.trim().replace(/`/g, "'") + '`';
    else s += inner + (BLOCK.has(n.tag) ? ' ' : '');
  }
  return s;
}

function cell(n, ctx) { return clean(blocks(n.children, ctx).join(' ').replace(/\s*\n\s*/g, ' ')).replace(/\|/g, '\\|'); }

function table(n, ctx) {
  const rows = [];
  (function walk(nodes) {
    for (const c of nodes) {
      if (c.text !== undefined || hidden(c)) continue;
      if (c.tag === 'tr') {
        const cells = c.children.filter((x) => x.text === undefined && (x.tag === 'td' || x.tag === 'th'));
        const row = [];
        cells.forEach((x) => { row.push(cell(x, ctx)); for (let i = 1; i < (parseInt(x.attrs.colspan, 10) || 1); i++) row.push(''); });
        if (row.some(Boolean)) rows.push(row);
      } else walk(c.children);
    }
  })(n.children);
  if (!rows.length) return '';
  const width = Math.max(...rows.map((r) => r.length));
  const line = (r) => '| ' + Array.from({ length: width }, (x, i) => r[i] || ' ').join(' | ') + ' |';
  return [line(rows[0]), '|' + Array(width).fill(' --- ').join('|') + '|', ...rows.slice(1).map(line)].join('\n');
}

function list(n, ctx, depth) {
  const ordered = n.tag === 'ol';
  let i = 0;
  const items = [];
  for (const li of n.children) {
    if (li.text !== undefined || li.tag !== 'li' || hidden(li)) continue;
    const parts = blocks(li.children, ctx, depth + 1);
    if (!parts.length) continue;
    const mark = ordered ? `${++i}. ` : '- ';
    const pad = ' '.repeat(mark.length);
    const [first, ...rest] = parts;
    items.push(mark + first.replace(/\n/g, '\n' + pad) + rest.map((p) => '\n' + p.split('\n').map((l) => pad + l).join('\n')).join(''));
  }
  return items.join('\n');
}

// Returns an array of Markdown blocks for a run of nodes.
function blocks(nodes, ctx, depth = 0) {
  const out = [];
  let buf = [];
  const flush = () => { const t = clean(inline(buf, ctx)); if (t) out.push(t); buf = []; };
  for (const n of nodes) {
    if (n.text !== undefined) { buf.push(n); continue; }
    if (hidden(n)) continue;
    const t = n.tag;
    if (t === 'form') { flush(); ctx.sawForm = true; continue; }
    if (/^h[1-6]$/.test(t)) { flush(); const s = clean(inline(n.children, ctx)).replace(/\n/g, ' '); if (s) out.push('#'.repeat(+t[1]) + ' ' + s); continue; }
    if (t === 'ul' || t === 'ol') { flush(); const s = list(n, ctx, depth); if (s) out.push(s); continue; }
    if (t === 'table') { flush(); const s = table(n, ctx); if (s) out.push(s); continue; }
    if (t === 'hr') { flush(); out.push('---'); continue; }
    if (t === 'pre') { flush(); const s = plain(n.children); if (s) out.push('```\n' + s + '\n```'); continue; }
    if (t === 'blockquote') { flush(); const s = blocks(n.children, ctx, depth).join('\n\n'); if (s) out.push(s.split('\n').map((l) => '> ' + l).join('\n')); continue; }
    if (t === 'details') {
      flush();
      const sum = n.children.find((c) => c.tag === 'summary');
      const q = sum ? clean(inline(sum.children, ctx)) : '';
      if (q) out.push('### ' + q.replace(/^#+\s*/, ''));
      out.push(...blocks(n.children.filter((c) => c !== sum), ctx, depth));
      continue;
    }
    if (t === 'a' && hasBlock(n.children)) { // a card: the whole block is one link
      flush();
      const href = ctx.abs(n.attrs.href), inner = blocks(n.children, ctx, depth);
      if (href && inner.length) {
        const h = inner.findIndex((b) => /^#{1,6} /.test(b));
        const k = h >= 0 ? h : 0;
        inner[k] = h >= 0 ? inner[k].replace(/^(#{1,6}) (.*)$/, `$1 [$2](${href})`) : `[${inner[k].replace(/\n/g, ' ')}](${href})`;
      }
      out.push(...inner);
      continue;
    }
    if (t === 'p' || t === 'li' || t === 'dt' || t === 'dd' || t === 'summary' || t === 'figcaption') {
      flush();
      if (hasBlock(n.children)) out.push(...blocks(n.children, ctx, depth)); else { const s = clean(inline(n.children, ctx)); if (s) out.push(s); }
      continue;
    }
    if (BLOCK.has(t) || hasBlock(n.children)) { flush(); out.push(...blocks(n.children, ctx, depth)); continue; }
    buf.push(n); // inline element
  }
  flush();
  return out;
}

// html: a page body. Returns { title, markdown }, where title is the text of the first <h1> (or '').
function htmlToMarkdown(html, { site = '', pageUrl = '' } = {}) {
  const ctx = makeContext(site, pageUrl);
  const tree = parse(html);
  const parts = blocks(tree.children, ctx);
  let title = '';
  const i = parts.findIndex((p) => /^# /.test(p));
  if (i >= 0) title = parts[i].replace(/^# /, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
  const body = parts.filter((p, k) => k !== i);
  if (ctx.sawForm) body.push('_This page has an interactive form. Open it in a browser to use it: ' + pageUrl + '_');
  return { title, markdown: body.join('\n\n').replace(/\n{3,}/g, '\n\n').trim() };
}

module.exports = { htmlToMarkdown, decode };
