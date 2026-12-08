// Tests for the HTML to Markdown converter that makes the agent copies of each page. Run: node tests/html-to-markdown.test.js
const assert = require('assert');
const { htmlToMarkdown, decode } = require('../lib/html-to-markdown.js');

const SITE = 'https://buildboosters.com';
const conv = (html) => htmlToMarkdown(html, { site: SITE, pageUrl: SITE + '/page' });
const md = (html) => conv(html).markdown;

// Headings, paragraphs and the title (the first h1).
let r = conv('<section class="phero"><span class="crumb">Blog</span><h1>Big <em>idea</em></h1><p>Intro text.</p></section><h2 class="h2">Part one</h2><p>Body.</p>');
assert.strictEqual(r.title, 'Big *idea*');
assert.strictEqual(r.markdown, 'Intro text.\n\n## Part one\n\nBody.', 'the h1 moves out into the title and the breadcrumb is dropped');
assert.strictEqual(md('<h3>Q</h3><p>A</p>'), '### Q\n\nA');

// Inline formatting and links. Links become absolute.
assert.strictEqual(md('<p>Call <a href="tel:+17869338832">(786) 933-8832</a> or <a href="/contact">book</a> <b>now</b> <i>please</i>.</p>'),
  'Call [(786) 933-8832](tel:+17869338832) or [book](https://buildboosters.com/contact) **now** *please*.');
assert.strictEqual(md('<p><a href="#build">Build</a></p>'), '[Build](https://buildboosters.com/page#build)');
assert.strictEqual(md('<p><a href="https://example.com/x?a=1&amp;b=2">Out</a></p>'), '[Out](https://example.com/x?a=1&b=2)');
assert.strictEqual(md('<p><a href="javascript:alert(1)">bad</a></p>'), 'bad', 'script links are not kept');
assert.strictEqual(md('<p><a>no href</a></p>'), 'no href');
assert.strictEqual(md('<p>Use <code>Accept: text/markdown</code>.</p>'), 'Use `Accept: text/markdown`.');

// Elements side by side with no space between them, which the page styles put on separate lines.
assert.strictEqual(md('<p><b>Essentials: Win the job.</b><span>Melissa calls you.</span></p>'), '**Essentials: Win the job.** Melissa calls you.');
assert.strictEqual(md('<p>Dom<span>inance</span></p>'), 'Dominance', 'but not inside a word');

// Lists, including nested lists and unclosed items.
assert.strictEqual(md('<ul><li>One</li><li>Two <a href="/x">link</a></li></ul>'), '- One\n- Two [link](https://buildboosters.com/x)');
assert.strictEqual(md('<ol><li>First</li><li>Second</li></ol>'), '1. First\n2. Second');
assert.strictEqual(md('<ul><li>Top<ul><li>Inner</li></ul></li><li>Next</li></ul>'), '- Top\n  - Inner\n- Next');
assert.strictEqual(md('<ul><li>A<li>B</ul>'), '- A\n- B');

// Tables, including group rows with colspan and icon cells that carry hidden text for screen readers.
const table = md('<table><thead><tr><th>What</th><th>Basic</th><th>Pro</th></tr></thead><tbody>' +
  '<tr><th colspan="3">Group</th></tr>' +
  '<tr><th scope="row">Pages</th><td>4</td><td>8</td></tr>' +
  '<tr><th scope="row">Chat</th><td><span class="dash" aria-hidden="true">&ndash;</span><span class="sr">Not included</span></td>' +
  '<td><svg viewBox="0 0 1 1"><path d="M0 0"/></svg><span class="sr">Included</span></td></tr></tbody></table>');
assert.strictEqual(table, '| What | Basic | Pro |\n| --- | --- | --- |\n| Group |   |   |\n| Pages | 4 | 8 |\n| Chat | Not included | Included |');
assert.strictEqual(md('<table><tr><td>a|b</td></tr></table>'), '| a\\|b |\n| --- |', 'a pipe in a cell is escaped');

// FAQ rows that were turned into <details>.
assert.strictEqual(md('<details><summary><h3>Is it free?</h3></summary><p>The demo is.</p></details>'), '### Is it free?\n\nThe demo is.');

// Quotes, rules, line breaks, code blocks.
assert.strictEqual(md('<blockquote>"Work ON it."</blockquote>'), '> "Work ON it."');
assert.strictEqual(md('<p>A</p><hr><p>B</p>'), 'A\n\n---\n\nB');
assert.strictEqual(md('<p>Line one<br>Line two</p>'), 'Line one\nLine two');
assert.strictEqual(md('<pre>a  b\nc</pre>'), '```\na b c\n```');

// A card made of a link around a block: the heading becomes the link.
assert.strictEqual(md('<a class="card" href="/post"><img src="/x.webp" alt=""><div><small>Reviews</small><h3>Get reviews</h3><p>How to.</p></div></a>'),
  'Reviews\n\n### [Get reviews](https://buildboosters.com/post)\n\nHow to.');

// Images are kept only when they have a description.
assert.strictEqual(md('<p><img src="/a.webp" alt="A roofer on a roof"></p>'), '![A roofer on a roof](https://buildboosters.com/a.webp)');
assert.strictEqual(md('<p>Hi<img src="/a.webp" alt=""></p>'), 'Hi');

// Things that are not content never appear.
const junk = md('<style>.a{color:red}</style><script>var x = "<b>no</b>";</script><svg><title>icon</title></svg><button>Click</button>' +
  '<noscript>enable js</noscript><iframe src="/x"></iframe><div hidden>secret</div><p aria-hidden="true">decor</p><!-- comment --><p>Real.</p>');
assert.strictEqual(junk, 'Real.');

// Forms are left out, with one note that says so.
r = conv('<h1>Demo</h1><form><label>Name<input name="n"></label><select><option>x</option></select></form><p>After.</p>');
assert.strictEqual(r.markdown, 'After.\n\n_This page has an interactive form. Open it in a browser to use it: https://buildboosters.com/page_');

// Entities, and text with no markup at all.
assert.strictEqual(decode('Tom &amp; Jerry &#x27;s &#169; &nbsp;x &unknown;'), "Tom & Jerry 's ©  x &unknown;");
assert.strictEqual(md('<p>a&nbsp;&nbsp;b &ndash; c</p>'), 'a b - c', 'spaces are collapsed after decoding');
assert.strictEqual(md('Just text &amp; more'), 'Just text & more');
assert.strictEqual(md(''), '');
assert.strictEqual(conv('<p>No heading</p>').title, '');

// Broken markup does not throw, and unclosed tags do not swallow the rest of the page.
assert.strictEqual(md('<div><p>One<p>Two</div><p>Three'), 'One\n\nTwo\n\nThree');
assert.doesNotThrow(() => md('<div><span><b>unclosed'));
assert.doesNotThrow(() => md('<<<>>> <a href=">'));

console.log('html-to-markdown: all checks passed');
