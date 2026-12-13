// Build Boosters static site build. No dependencies: `node build.js` writes the finished site to dist/.
// Each page in src/pages is page content plus a small front-matter block. The shared header, footer,
// head tags and tracking live once in src/partials and are stamped into every page here.
const fs = require('fs');
const path = require('path');
const { pageMarkdown } = require('./lib/agent-markdown');

const ROOT = __dirname;
const SRC = path.join(ROOT, 'src');
const OUT = path.join(ROOT, 'dist');
const SITE = 'https://buildboosters.com';
const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8');
const partial = {
  head: read('partials/head.html'),
  header: read('partials/header.html'),
  footer: read('partials/footer.html'),
  tracking: read('partials/tracking.html'),
};
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
// Fonts are self-hosted (assets/fonts, declared at the top of site.css). The body font is preloaded so the first text paints in it.
const FONTS = '<link rel="preload" as="font" type="font/woff2" href="/assets/fonts/plus-jakarta-sans.woff2" crossorigin>';
const HOME_HERO = 'https://files.leadconnectorhq.com/file/6af51a70bd36322ae245d5a1/bb-hero.webp'; // same file as .hero-img in site.css
const GHL_TRACKING = '<script src="https://api.buildboosters.com/js/external-tracking.js" data-tracking-id="tk_53b0e0def7d74d778248b3245d390098" defer></script>';
// GHL chat widget. It pulls about 360 KB, so it waits until the page has painted: it loads on the visitor's first
// scroll, tap or key, or about 3 seconds after the page finishes loading (when the browser is idle), whichever comes
// first. It fades in (see the chat-widget rule below) instead of popping in. Only DNS lookups are done up front.
const CHAT = '<link rel="dns-prefetch" href="https://widgets.leadconnectorhq.com">\n' +
  '<style>chat-widget{animation:bb-chat-in .35s ease-out both}@keyframes bb-chat-in{from{opacity:0}to{opacity:1}}</style>\n';
// The loader goes first thing in <body>. It adds the widget's script to the body once one of the triggers fires.
const CHAT_SCRIPT = '<script>(function(){var done=0,ev=["scroll","pointerdown","keydown","touchstart"],o={passive:true,capture:true};' +
  'function go(){if(done)return;done=1;ev.forEach(function(e){removeEventListener(e,go,o)});' +
  'var s=document.createElement("script");s.src="https://widgets.leadconnectorhq.com/loader.js";s.async=true;' +
  's.setAttribute("data-resources-url","https://widgets.leadconnectorhq.com/chat-widget/loader.js");s.setAttribute("data-widget-id","6af5385f12ff64e1d08966f2");' +
  'document.body.appendChild(s)}' +
  'ev.forEach(function(e){addEventListener(e,go,o)});' +
  'function later(){setTimeout(function(){window.requestIdleCallback?requestIdleCallback(go,{timeout:2000}):go()},3000)}' +
  'if(document.readyState==="complete")later();else addEventListener("load",later)})();</script>\n';

// Inner page heroes: pages write <section class="phero" style="--pimg:url('...')">, which CSS paints as a faded
// background. The browser only finds a background late, so at build time the photo becomes a real <img> (first child
// of the section, preloaded in the head) with the same faded look (.phero-img in site.css). Unsplash and Pexels photos
// get smaller sizes for phones through srcset.
const HERO_WIDTHS = [640, 960, 1280];
function heroImage(body) {
  const m = body.match(/<section class="phero" style="--pimg:url\('([^']+)'\)">/);
  if (!m) return null;
  const url = m[1].replace(/&amp;/g, '&');
  const file = (url.match(/\/([^\/?]+)(?:\?|$)/) || [])[1] || '';
  let size = IMG_SIZE[file] || null, srcset = '';
  if (/^https:\/\/images\.unsplash\.com\//.test(url)) {
    const w = +((url.match(/[?&]w=(\d+)/) || [])[1] || 1280), h = +((url.match(/[?&]h=(\d+)/) || [])[1] || 0);
    size = [w, h || Math.round(w * 9 / 16)];
    const at = (nw) => url.replace(/([?&])w=\d+/, `$1w=${nw}`).replace(/([?&])h=\d+/, `$1h=${Math.round(size[1] * nw / size[0])}`);
    srcset = HERO_WIDTHS.filter((x) => x <= w).map((x) => `${at(x)} ${x}w`).join(', ');
  } else if (/^https:\/\/images\.pexels\.com\//.test(url)) {
    const w = +((url.match(/[?&]w=(\d+)/) || [])[1] || 1920);
    if (/pexels-photo-7108785\./.test(url)) size = [w, Math.round(w * 2 / 3)];
    const at = (nw) => url.replace(/([?&])w=\d+/, `$1w=${nw}`);
    srcset = [...HERO_WIDTHS, w].filter((x, i, a) => x <= w && a.indexOf(x) === i).map((x) => `${at(x)} ${x}w`).join(', ');
  }
  const e = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  const set = srcset ? ` srcset="${e(srcset)}" sizes="100vw"` : '';
  const img = `<img class="phero-img" src="${e(url)}"${set} alt="" aria-hidden="true"${size ? ` width="${size[0]}" height="${size[1]}"` : ''} fetchpriority="high" decoding="async">`;
  const preload = `<link rel="preload" as="image" href="${e(url)}"${srcset ? ` imagesrcset="${e(srcset)}" imagesizes="100vw"` : ''} fetchpriority="high">\n`;
  return { tag: m[0], img, preload };
}

// Photos in public/images have a smaller WebP copy next to each JPG (same name, sized to about twice how wide it is
// shown). Pages keep linking the .jpg, and the built page points at the .webp. The JPGs stay in place.
const WEBP_COPIES = new Set(['madeleine-jolie-portrait-miami-brickell', 'madeleine-jolie-fifa-best-intern-award-gianni-infantino',
  'madeleine-jolie-speaking-scale-with-stability-summit', 'old-school-carpet-wall-ad-brooklyn', 'team-dan', 'team-madeleine-floral', 'team-maya']);
const useWebp = (html) => html.replace(/(<img\b[^>]*\ssrc=")\/images\/([a-z0-9-]+)\.jpg"/g, (m, pre, n) => (WEBP_COPIES.has(n) ? `${pre}/images/${n}.webp"` : m));

// City pages (contractor-website-design-<city>) are service pages for an area, not blog posts. The page files keep
// the "Blog · Marketing" crumb so they still list on /blog, and the visible crumb is rewritten here.
const CITY_COUNTY = { miami: 'Miami-Dade County', 'fort-lauderdale': 'Broward County', 'west-palm-beach': 'Palm Beach County',
  naples: 'Collier County', sarasota: 'Sarasota County', tampa: 'Hillsborough County', orlando: 'Orange County', jacksonville: 'Duval County' };
const cityName = (slug) => slug.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
function cityCrumb(name, html) {
  const c = name.match(/^contractor-website-design-(.+)$/);
  if (!c) return html;
  return html.replace(/<span class="crumb"><a href="\/blog"[^>]*>Blog<\/a>\s*(?:&#xb7;|·)\s*[^<]*<\/span>/,
    `<span class="crumb"><a href="/" style="color:inherit">Home</a> &#xb7; <a href="/blog#areas" style="color:inherit">Areas we serve</a> &#xb7; ${cityName(c[1])}</span>`);
}

function parse(file) {
  const raw = fs.readFileSync(file, 'utf8');
  const m = raw.match(/^---\n([\s\S]*?)\n---\n/);
  const fm = {};
  if (m) m[1].split('\n').forEach((l) => { const i = l.indexOf(':'); if (i > 0) fm[l.slice(0, i).trim()] = l.slice(i + 1).trim(); });
  return { fm, body: m ? raw.slice(m[0].length) : raw };
}


// Structured data (JSON-LD) added at build time, so every page gets it without hand-writing it.
// It all goes out as one @graph per page: the business, the person, the site, the page itself, and
// whatever else that page earns (a service, an article, an FAQ, breadcrumbs). The nodes point at each
// other with @id instead of repeating the whole business inside every node, which is what Google asks
// for and what keeps the block small enough to read.
const ORG_ID = SITE + '/#org';
const SITE_ID = SITE + '/#website';
const PERSON_ID = SITE + '/#madeleine';
// Posts default to Madeleine. A page can set "author: maya" in its front matter to be bylined to Maya instead.
const MAYA = { '@type': 'Person', '@id': SITE + '/#maya', name: 'Maya', jobTitle: 'Local SEO and Reputation Management, Build Boosters', url: SITE + '/about#team', worksFor: { '@id': ORG_ID } };
const authorRef = (fm) => (fm && fm.author === 'maya' ? MAYA : { '@type': 'Person', '@id': PERSON_ID, name: FULL_NAME, alternateName: 'Madeleine Jolie', url: SITE + '/madeleine-jolie' });
const SHARE_IMAGE = 'https://files.leadconnectorhq.com/file/6af6120de2f577d4a30a6670/bb-share-image.png';

// Profiles that prove this is the same business everywhere it appears. Only live, confirmed URLs go
// here, because a wrong or dead one is worse than a missing one. Add the Google Business Profile
// share link and the YouTube channel to this list once each has been confirmed.
const SAME_AS = [
  'https://chromewebstore.google.com/detail/contractor-website-checke/aodlincjjmjjnbcgeedalofjbnhmefmp',
  'https://github.com/BuildBoostersHQ',
  'https://share.google/522tsdPSO8uQWn11D',
  'https://www.youtube.com/@buildboosters',
  'https://www.linkedin.com/company/buildboosters/',
  'https://maps.app.goo.gl/xj8XWPaFrbnkiai79',
];

// Kept in step with the service area set on the Google Business Profile, plus every city with its own page.
const CITIES = ['Miami', 'Miami Beach', 'Coral Gables', 'Coconut Grove', 'Hialeah', 'Homestead', 'Key Largo',
  'Fort Lauderdale', 'West Palm Beach', 'Palm Beach', 'Naples', 'Sarasota', 'Tampa', 'Orlando', 'Jacksonville'];
const COUNTIES = ['Miami-Dade County', 'Broward County', 'Palm Beach County'];
const AREA_SERVED = [
  ...CITIES.map((c) => ({ '@type': 'City', name: c + ', FL' })),
  ...COUNTIES.map((c) => ({ '@type': 'AdministrativeArea', name: c + ', FL' })),
];

const KNOWS_ABOUT = ['Websites for contractors', 'Texts to missed calls', 'Review requests', 'Google Business Profile', 'Google Maps and local search'];

const PLANS = [['Essentials', 147], ['All In One', 279], ['Dominance', 497]];

// The same services listed on the Google Business Profile, so the two never drift apart.
const SERVICES = ['Contractor Website Design', 'Website Design and Hosting', 'Local SEO for Contractors',
  'Google Business Profile Optimization', 'Reputation Management', 'Missed Call Text Back',
  'Automatic Review Requests', 'Blog Writing for Contractors', 'Website Maintenance'];

// Page text says "Madeleine Jolie". The data behind it carries the full legal name, so search engines can tell her apart
// from other people called Madeleine Jolie.
const FULL_NAME = 'Madeleine Jolie Stonbely';
const PERSON = { '@type': 'Person', '@id': PERSON_ID, name: FULL_NAME, alternateName: ['Madeleine Jolie'],
  givenName: 'Madeleine', additionalName: 'Jolie', familyName: 'Stonbely', url: SITE + '/madeleine-jolie',
  jobTitle: 'Founder and CEO', worksFor: { '@id': ORG_ID }, sameAs: ['https://www.linkedin.com/in/madeleinejolie/'] };

const ORG = { '@type': ['Organization', 'ProfessionalService'], '@id': ORG_ID, name: 'Build Boosters', alternateName: ['BuildBoosters', 'buildboosters.com'], url: SITE + '/',
  slogan: 'Website Design & Marketing Systems For Contractors',
  description: 'Build Boosters builds websites and follow-up systems for contractors and home service businesses, with missed-call text back and automatic review requests.',
  // The main product terms, most important first. Agents and search tools read these to tell what the brand
  // is (a search for "Build Boosters websites for contractors"), so every term must also appear in the
  // home page's own text. tests/agent-markdown.test.js checks that.
  knowsAbout: KNOWS_ABOUT,
  founder: { '@id': PERSON_ID },
  image: SHARE_IMAGE,
  logo: { '@type': 'ImageObject', url: 'https://files.leadconnectorhq.com/file/6af6120d4a2360a4d7beffc8/bb-icon.png' },
  priceRange: '$147-$497 per month',
  telephone: '+1-786-933-8832',
  contactPoint: { '@type': 'ContactPoint', telephone: '+1-786-933-8832', contactType: 'customer service', areaServed: 'US', availableLanguage: 'English' },
  sameAs: SAME_AS,
  hasMap: 'https://maps.app.goo.gl/xj8XWPaFrbnkiai79',
  address: { '@type': 'PostalAddress', streetAddress: '82 NE 191st St, PMB 383218', addressLocality: 'Miami', addressRegion: 'FL', postalCode: '33179', addressCountry: 'US' },
  // From the US Census geocoder for 82 NE 191st St, Miami, FL 33179.
  geo: { '@type': 'GeoCoordinates', latitude: 25.9500, longitude: -80.2007 },
  areaServed: AREA_SERVED,
  openingHoursSpecification: [{ '@type': 'OpeningHoursSpecification',
    dayOfWeek: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'], opens: '08:00', closes: '20:00' }],
  hasOfferCatalog: { '@type': 'OfferCatalog', name: 'Websites and marketing systems for contractors',
    itemListElement: SERVICES.map((s) => ({ '@type': 'Offer', itemOffered: { '@type': 'Service', name: s, provider: { '@id': ORG_ID } } })) },
};

const WEBSITE = { '@type': 'WebSite', '@id': SITE_ID, name: 'Build Boosters', alternateName: ['BuildBoosters', 'buildboosters.com'], url: SITE + '/',
  publisher: { '@id': ORG_ID }, inLanguage: 'en-US' };

const MONTH_NAMES = 'January February March April May June July August September October November December'.split(' ');
const textOf = (h) => h.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
// "November 12, 2026" in the byline becomes 2026-11-12, which is the form Article data needs.
function isoDate(s) {
  const m = s && s.match(/([A-Z][a-z]+) (\d{1,2}), (\d{4})/);
  if (!m) return '';
  const mi = MONTH_NAMES.indexOf(m[1]);
  return mi < 0 ? '' : `${m[3]}-${String(mi + 1).padStart(2, '0')}-${String(m[2]).padStart(2, '0')}`;
}


// Some pages write their own JSON-LD inline. Those blocks are lifted out here and folded into that
// page's single @graph, so the page ends up with one block whose nodes all point at each other,
// instead of several blocks that each repeat the business as a loose, unconnected copy of itself.
function extractInline(body) {
  const nodes = [];
  const stripped = body.replace(/<script type="application\/ld\+json">([\s\S]*?)<\/script>\s*/g, (full, json) => {
    try {
      const o = JSON.parse(json);
      delete o['@context'];
      (Array.isArray(o['@graph']) ? o['@graph'] : [o]).forEach((n) => nodes.push(n));
      return '';
    } catch (e) { return full; }
  });
  return { nodes, body: stripped };
}

// Point an adopted node at the business and the person by @id, rather than letting it carry its own
// half-filled copy of either, and give it an @id of its own so other nodes can reference it.
function wire(node, pageUrl, pageId, fm) {
  const t = [].concat(node['@type']);
  if (!node['@id']) node['@id'] = pageUrl + '#' + String(t[0]).toLowerCase();
  if (t.some((x) => x === 'BlogPosting' || x === 'Article' || x === 'Blog')) {
    node.author = authorRef(fm);
    node.publisher = { '@id': ORG_ID };
    node.isPartOf = { '@id': pageId };
    if (!node.inLanguage) node.inLanguage = 'en-US';
  }
  if (t.includes('Service') || t.includes('WebApplication')) node.provider = { '@id': ORG_ID };
  node.mainEntityOfPage = { '@id': pageId };
  return node;
}

function schema(name, fm, body, urlPath, inline) {
  // Client demo sites and private pages carry no Build Boosters data at all.
  if ((fm.layout || 'site') === 'demo' || /noindex/.test(fm.robots || '')) return '';
  const pageUrl = SITE + urlPath;
  const pageId = pageUrl + '#webpage';
  const pick = (re) => { const m = body.match(re); return m ? m[1].trim() : ''; };
  const heroImage = pick(/--pimg:url\('([^']+)'\)/) || SHARE_IMAGE;
  const isCity = /^contractor-website-design-/.test(name);
  // City pages are services, not articles, so any article data written into the page is dropped.
  const adopted = (inline || []).filter((n) => !(isCity && [].concat(n['@type']).some((t) => t === 'BlogPosting' || t === 'Article')))
    .map((n) => wire(n, pageUrl, pageId, fm));
  const already = new Set(adopted.flatMap((n) => [].concat(n["@type"])));
  const nodes = [ORG, PERSON, WEBSITE];

  const page = { '@type': 'WebPage', '@id': pageId, url: pageUrl, name: textOf(fm.title || 'Build Boosters'),
    isPartOf: { '@id': SITE_ID }, about: { '@id': ORG_ID }, primaryImageOfPage: { '@type': 'ImageObject', url: heroImage }, inLanguage: 'en-US' };
  if (fm.description) page.description = fm.description;
  if (name === 'about' || name === 'contact' || name === 'index') page['@type'] = ['WebPage', name === 'contact' ? 'ContactPage' : name === 'about' ? 'AboutPage' : 'CollectionPage'];
  nodes.push(page);

  if (name === 'pricing' && !already.has('Service')) {
    nodes.push({ '@type': 'Service', '@id': pageUrl + '#service', serviceType: 'Websites and marketing systems for contractors',
      provider: { '@id': ORG_ID }, areaServed: AREA_SERVED, mainEntityOfPage: { '@id': pageId },
      offers: PLANS.map(([n, p]) => ({ '@type': 'Offer', name: n, price: String(p), priceCurrency: 'USD',
        availability: 'https://schema.org/InStock', url: SITE + '/pricing' })) });
  }

  // One page per city we serve.
  const city = name.match(/^contractor-website-design-(.+)$/);
  if (city && !already.has('Service')) {
    const c = cityName(city[1]);
    const area = [{ '@type': 'City', name: `${c}, FL` }];
    if (CITY_COUNTY[city[1]]) area.push({ '@type': 'AdministrativeArea', name: `${CITY_COUNTY[city[1]]}, FL` });
    nodes.push({ '@type': 'Service', '@id': pageUrl + '#service', serviceType: 'Contractor website design',
      name: `Contractor websites in ${c}`, description: fm.description || undefined, image: heroImage,
      provider: { '@id': ORG_ID }, mainEntityOfPage: { '@id': pageId }, areaServed: area,
      offers: PLANS.map(([n, p]) => ({ '@type': 'Offer', name: n, price: String(p), priceCurrency: 'USD',
        priceSpecification: { '@type': 'UnitPriceSpecification', price: String(p), priceCurrency: 'USD', unitText: 'MONTH', referenceQuantity: { '@type': 'QuantitativeValue', value: 1, unitCode: 'MON' } },
        availability: 'https://schema.org/InStock', url: SITE + '/pricing' })) });
  }

  // One page per trade. These had no data of their own before.
  const trade = name.match(/^websites-for-(.+)$/);
  if (trade && !already.has('Service')) {
    const label = textOf(pick(/<span class="crumb">([^<]+)<\/span>/)) || fm.title.replace(/\s*\|\s*Build Boosters\s*$/, '');
    nodes.push({ '@type': 'Service', '@id': pageUrl + '#service', serviceType: 'Contractor website design and marketing',
      name: label, description: fm.description || '', provider: { '@id': ORG_ID }, mainEntityOfPage: { '@id': pageId },
      areaServed: AREA_SERVED, image: heroImage });
  }

  // Blog posts: the byline already carries the author and the dates, so the article data is read from it.
  if (!isCity && !already.has('BlogPosting') && /<span class="crumb"><a href="\/blog"/.test(body) && /class="bb-meta"/.test(body)) {
    const meta = pick(/<div class="bb-meta">([\s\S]*?)<\/div>/);
    const updated = isoDate((meta.match(/Updated ([A-Z][a-z]+ \d{1,2}, \d{4})/) || [])[1] || '');
    const published = isoDate(meta.replace(/Updated [A-Z][a-z]+ \d{1,2}, \d{4}/, ''));
    const article = { '@type': 'BlogPosting', '@id': pageUrl + '#article',
      headline: textOf(pick(/<h1>([\s\S]*?)<\/h1>/)).slice(0, 110),
      description: fm.description || '', image: heroImage, author: authorRef(fm),
      publisher: { '@id': ORG_ID }, mainEntityOfPage: { '@id': pageId }, isPartOf: { '@id': pageId }, inLanguage: 'en-US' };
    if (published) article.datePublished = published;
    if (updated || published) article.dateModified = updated || published;
    const section = textOf(pick(/<span class="crumb"><a href="\/blog"[^>]*>Blog<\/a>\s*(?:&#xb7;|·)\s*([^<]*)</));
    if (section) article.articleSection = section;
    nodes.push(article);
    page.datePublished = published || undefined;
  }

  // Breadcrumbs: Home > Blog > Post, Home > Trades > Trade, Home > Areas > City, Home > Page.
  if (name !== 'index') {
    const label = (fm.title || name).replace(/\s*\|\s*Build Boosters\s*$/, '').trim();
    const h1 = textOf(pick(/<h1[^>]*>([\s\S]*?)<\/h1>/));
    const trail = [['Home', SITE + '/']];
    if (/^contractor-website-design-/.test(name)) trail.push(['Areas we serve', SITE + '/blog#areas']);
    else if (/^websites-for-/.test(name)) trail.push(['Trades', SITE + '/#trades']);
    else if (/<span class="crumb"><a href="\/blog"/.test(body)) trail.push(['Blog', SITE + '/blog']);
    trail.push([city ? cityName(city[1]) : label || h1, pageUrl]);
    nodes.push({ '@type': 'BreadcrumbList', '@id': pageUrl + '#breadcrumb',
      itemListElement: trail.map(([n, u], i) => ({ '@type': 'ListItem', position: i + 1, name: textOf(n), item: u })) });
    page.breadcrumb = { '@id': pageUrl + '#breadcrumb' };
  }

  // FAQ blocks become FAQPage data, unless the page already has its own.
  if (!already.has('FAQPage')) {
    const f = body.match(/<div class="faqs">([\s\S]*?)<\/div>\s*<\/div>\s*<\/section>/);
    const qa = f ? [...f[1].matchAll(/<h3[^>]*>([\s\S]*?)<\/h3>\s*<p>([\s\S]*?)<\/p>/g)] : [];
    if (qa.length) nodes.push({ '@type': 'FAQPage', '@id': pageUrl + '#faq', mainEntity: qa.map((m) => ({
      '@type': 'Question', name: textOf(m[1]), acceptedAnswer: { '@type': 'Answer', text: textOf(m[2]) } })) });
  }

  nodes.push(...adopted);
  return `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@graph': nodes })}</script>\n`;
}

// Each question in a FAQ block becomes a row the visitor taps to open. The pages keep their plain
// <div><h3>question</h3><p>answer</p></div> markup, and the FAQ data for Google is read from that.
function collapseFaqs(body) {
  return body.replace(/<div class="faqs">([\s\S]*?)<\/div>\s*<\/div>\s*<\/section>/g, (block) =>
    block.replace(/<div>\s*(<h3[^>]*>[\s\S]*?<\/h3>)([\s\S]*?)<\/div>/g, '<details><summary>$1</summary>$2</details>'));
}

// Every indexable page is also written as Markdown (dist/<page>.md) for AI agents. middleware.js serves it at the
// page's own address to requests that send Accept: text/markdown. Client demos and noindex pages are left out.
const hasMarkdown = (fm) => (fm.layout || 'site') !== 'demo' && !/noindex/.test(fm.robots || '');

function render(name, fm, body) {
  const urlPath = name === 'index' ? '/' : '/' + name;
  const layout = fm.layout || 'site';
  const inlineLd = extractInline(body);
  body = inlineLd.body;
  const usesCheckout = /buy\.stripe\.com\//.test(body) && !/^payment-links$/.test(name || '');
  let head = partial.head
    .replace(/{{title}}/g, esc(fm.title || 'Build Boosters'))
    .replace('{{description_tag}}', fm.description ? `<meta name="description" content="${esc(fm.description)}">\n` : '')
    .replace('{{og_description_tag}}', fm.description ? `<meta property="og:description" content="${esc(fm.description)}">\n` : '')
    .replace('{{robots_tag}}', fm.robots ? `<meta name="robots" content="${esc(fm.robots)}">\n` : '')
    .replace(/{{path}}/g, urlPath);
  // Pages that get a Markdown copy (see hasMarkdown) say where it is, for AI agents.
  if (hasMarkdown(fm)) head += `<link rel="alternate" type="text/markdown" href="${SITE}${name === 'index' ? '/index' : urlPath}.md">\n`;
  const year = String(new Date().getFullYear());
  let html = '<!doctype html>\n<html lang="en">\n<head>\n' + head;
  // Demo sites: apply the visitor's saved light/dark choice before paint (toggle lives in demo.js).
  if (layout === 'demo') html += '<script>try{var bbT=localStorage.getItem("bbTheme");if(bbT)document.documentElement.setAttribute("data-theme",bbT)}catch(e){}</script>\n';
  if (layout === 'site') html += FONTS + '\n<link rel="stylesheet" href="/assets/css/site.css">\n';
  // The hero photo is a CSS background, which the browser finds late. Preloading it gets the biggest thing on screen painted sooner.
  if (name === 'index') html += `<link rel="preload" as="image" href="${HOME_HERO}" fetchpriority="high">\n`;
  // Inner page heroes become a real, preloaded <img> (see heroImage above).
  const hero = layout === 'site' ? heroImage(body) : null;
  if (hero) html += hero.preload;
  // Chat widget on every page except the client demo sites (and any page that sets chat: false).
  // A2P texting rules: the chat widget may not sit on a page that also has a form collecting a phone number
  // or SMS consent (contact, lead, landing or booking forms), so those pages are skipped automatically.
  const phoneForm = /type="tel"|name="phone"|\/widget\/(bookings?|form|survey)\b/i.test(body);
  const chat = layout !== 'demo' && fm.chat !== 'false' && !phoneForm;
  if (chat) html += CHAT;
  html += schema(name, fm, body, urlPath, inlineLd.nodes);
  // Pages that handle private client details (onboarding) set tracking: false, so no analytics, pixel or
  // session recording runs on them and their private links are never sent to those tools.
  const track = fm.tracking !== 'false';
  // Blog posts name their author in a meta tag too.
  const isPost = /<span class="crumb"><a href="\/blog"/.test(body) && /class="bb-meta"/.test(body);
  if (isPost) html += `<meta name="author" content="${fm.author === 'maya' ? 'Maya' : FULL_NAME}">\n`;
  html += (track ? partial.tracking : '') + '</head>\n<body>\n';
  if (chat) html += CHAT_SCRIPT;

  if (layout === 'site') {
    let header = partial.header;
    if (fm.nav) header = header.replace(`data-nav="${fm.nav}"`, `data-nav="${fm.nav}" class="on" aria-current="page"`);
    header = header.replace(`<a href="${urlPath}">`, `<a href="${urlPath}" aria-current="page">`);
    let footer = partial.footer.replace('{{year}}', year);
  if (name === 'index') { header = header.replace(/href="\/#build"/g, 'href="#build"'); footer = footer.replace(/href="\/#build"/g, 'href="#build"'); }
    let main = collapseFaqs(body);
    if (hero) main = main.replace(hero.tag, '<section class="phero">' + hero.img);
    html += header + '\n' + cityCrumb(name, main) + '\n' + footer + '\n';
  } else {
    html += body + '\n';
  }

  if (layout !== 'demo' && track) html += GHL_TRACKING + '\n';
  if (layout === 'site') html += '<script src="/assets/js/site.js" defer></script>\n';
  else if (layout === 'bare') html += '<script src="/assets/js/site.js" defer></script>\n';
  if (layout === 'demo') html += '<script src="/assets/js/demo.js" defer></script>\n';
  if (usesCheckout) html += '<script src="/assets/js/checkout.js" defer></script>\n';
  html += '</body>\n</html>\n';
  return { html, urlPath, noindex: /noindex/.test(fm.robots || '') };
}

// Make the business phone number tap-to-call everywhere it appears as plain text
// (skips text already inside a link, and anything inside <head>, <script>, <style> or <title>).
const PHONE = '(786) 933-8832';
function linkPhone(html) {
  const out = []; let skip = 0; const SKIP = /^<(\/?)(a|script|style|title|head|textarea)\b/i;
  for (const part of html.split(/(<[^>]+>)/)) {
    if (part.startsWith('<')) { const m = part.match(SKIP); if (m) skip += m[1] ? -1 : 1; out.push(part); continue; }
    out.push(skip > 0 ? part : part.split(PHONE).join(`<a class="tel" href="tel:+17869338832">${PHONE}</a>`));
  }
  return out.join('');
}

// Image sizes: every <img> gets its real width and height, so the browser holds the right space for it before it
// loads and the page doesn't jump. Sizes are the files' actual pixels. Add a line here when a new image is uploaded.
const IMG_SIZE = { 'bb-t-roofing.webp': [1280, 720], 'bb-t-remodeling.webp': [640, 480], 'bb-t-remodel2.webp': [480, 360], 'bb-t-hvac.webp': [800, 1000],
  'bb-t-landscaping.webp': [1280, 720], 'bb-t-painting.webp': [800, 1000], 'bb-t-plumbing.webp': [640, 480], 'bb-t-handyman.webp': [1280, 720],
  'bb-client-mockup.webp': [792, 397], 'bb-hero.webp': [1280, 720],
  'madeleine-jolie-portrait-miami-brickell.jpg': [1000, 1333], 'team-dan.jpg': [720, 960], 'team-maya.jpg': [720, 960], 'bb-t-pressure.webp': [1280, 720], 'bb-t-electrical.webp': [1280, 720] };
function sizeImages(html) {
  return html.replace(/<img\b[^>]*>/g, (tag) => {
    if (/\swidth=/.test(tag)) return tag;
    const size = IMG_SIZE[((tag.match(/\ssrc="[^"]*\/([^"\/?]+)"/) || [])[1])] || (/\ssrc="https:\/\/images\.unsplash\.com\//.test(tag) ? [1280, 720] : null);
    return size ? tag.replace(/^<img/, `<img width="${size[0]}" height="${size[1]}"`) : tag;
  });
}

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const f of fs.readdirSync(from)) {
    const a = path.join(from, f), b = path.join(to, f);
    if (fs.statSync(a).isDirectory()) copyDir(a, b); else fs.copyFileSync(a, b);
  }
}

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
copyDir(path.join(ROOT, 'assets'), path.join(OUT, 'assets'));
if (fs.existsSync(path.join(ROOT, 'public'))) copyDir(path.join(ROOT, 'public'), OUT);

// Blog index: every page with a "Blog ·" breadcrumb and a byline is listed on /blog automatically,
// newest first. City pages (contractor-website-design-*) and client guides get their own rows.
const MONTHS = 'January February March April May June July August September October November December'.split(' ');
function postInfo(name, body) {
  if (!/<span class="crumb"><a href="\/blog"/.test(body) || !/class="bb-meta"/.test(body)) return null;
  const pick = (re) => { const m = body.match(re); return m ? m[1].trim() : ''; };
  const meta = pick(/<div class="bb-meta">([\s\S]*?)<\/div>/).replace(/<[^>]+>/g, '|');
  const dm = meta.match(/([A-Z][a-z]+) (\d{1,2}, )?(\d{4})/);
  const date = dm ? new Date(+dm[3], MONTHS.indexOf(dm[1]), dm[2] ? parseInt(dm[2]) : 1) : new Date(0);
  const category = pick(/<span class="crumb"><a href="\/blog"[^>]*>Blog<\/a>\s*(?:&#xb7;|·)\s*([^<]*)</);
  const cat = category.replace('Follow-Up', 'follow-up');
  return {
    href: "/" + name, date, category, cat,
    kind: name.startsWith('contractor-website-design-') ? 'city' : /client guide/i.test(category) ? 'guide' : 'post',
    title: pick(/<h1>([\s\S]*?)<\/h1>/).replace(/<[^>]+>/g, ''),
    desc: pick(/<section class="phero"[\s\S]*?<\/h1>\s*<p>([\s\S]*?)<\/p>/),
    image: pick(/--pimg:url\('([^']+)'\)/),
    read: pick(/(\d+ min read)/),
  };
}
const ALT = { remodeling: 'Kitchen remodeling contractor at work', roofing: 'Roofing contractor installing shingles', plumbing: 'Plumber repairing pipes under a sink', hvac: 'HVAC technician servicing an AC unit', electrical: 'Electrician working on an electrical panel', handyman: 'Handyman doing home repairs', landscaping: 'Landscaper maintaining a lawn and garden', painting: 'House painter painting a wall', pressure: 'Pressure washing a driveway' };
const card = (p) => {
  const k = (p.image.match(/bb-t-([a-z0-9]+)\./) || [])[1];
  return `<a class="bb-card" href="${p.href}"><img src="${p.image}" alt="${ALT[k] || p.title.replace(/"/g, '&quot;')}" loading="lazy"><div><small>${p.kind === 'city' ? 'Local' : p.cat}</small><h3>${p.title}</h3><p>${p.desc}</p><span class="rd">${p.read} &#x2192;</span></div></a>`;
};
const CATS = [
  ['Websites', /^websites?$/i], ['Reviews', /^reviews?$/i], ['Lead follow-up', /follow-up|follow up/i], ['Local SEO', /local seo/i],
  ['Getting more work', /^(leads|getting leads|getting work|marketing)$/i], ['Comparisons', /comparison/i], ['Guides and tools', /guide|tool/i],
];
function blogIndex(body, posts) {
  const by = (k) => posts.filter((p) => p.kind === k).sort((a, b) => b.date - a.date || a.title.localeCompare(b.title));
  const list = by('post'), cities = by('city').sort((a, b) => a.title.localeCompare(b.title)), guides = by('guide');
  const rest = list.slice(1), used = new Set();
  let cats = '';
  for (const [name, re] of CATS) {
    const items = rest.filter((p) => !used.has(p) && re.test(p.category));
    if (!items.length) continue;
    items.forEach((p) => used.add(p));
    const id = name.toLowerCase().replace(/[^a-z]+/g, '-');
    cats += `<div style="margin-top:56px" id="${id}"><span class="eyebrow">${name}</span><div class="bb-cards">${items.map(card).join('')}</div></div>`;
  }
  const other = rest.filter((p) => !used.has(p));
  if (other.length) cats += `<div style="margin-top:56px"><span class="eyebrow">More articles</span><div class="bb-cards">${other.map(card).join('')}</div></div>`;
  const jsonld = { '@context': 'https://schema.org', '@type': 'Blog', name: 'Build Boosters Blog', url: SITE + '/blog',
    blogPost: list.map((p) => ({ '@type': 'BlogPosting', headline: p.title, url: SITE + p.href, datePublished: p.date.toISOString().slice(0, 10) })) };
  return body
    .replace('{{blog:featured}}', list.length ? `<div class="bb-cards feat">${card(list[0])}</div>` : '')
    .replace('{{blog:categories}}', cats)
    .replace('{{blog:cities}}', `<div class="bb-cards">${cities.map(card).join('')}</div>`)
    .replace('{{blog:guides}}', `<div class="bb-cards two">${guides.map(card).join('')}</div>`)
    .replace('{{blog:jsonld}}', `<script type="application/ld+json">${JSON.stringify(jsonld)}</script>`);
}

// Author box under every blog post, and a link from the byline to the author page.
const AUTHOR_URL = '/madeleine-jolie';
const AUTHOR_BOX = '<aside class="bb-author" aria-label="About the author"><span class="av"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 20h18"/><path d="M5 20V10l7-6 7 6v10"/><path d="M9 15l3-3 3 3"/><path d="M12 12v8"/></svg></span><div><h3>Written by <a href="' + AUTHOR_URL + '">Madeleine Jolie</a></h3><p>Maddie is the founder of Build Boosters, which builds websites and follow-up systems for contractors. Before starting it, she worked at GoHighLevel with the agency owners who set up these systems for small businesses. You can <a href="/about">meet the rest of the Build Boosters team</a> on our About page.</p></div></aside>';
const MAYA_BOX = '<aside class="bb-author" aria-label="About the author"><span class="av"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 20h18"/><path d="M5 20V10l7-6 7 6v10"/><path d="M9 15l3-3 3 3"/><path d="M12 12v8"/></svg></span><div><h3>Written by <a href="/about#team">Maya</a></h3><p>Maya handles local SEO and reputation management at Build Boosters. <a href="/about#team">Meet the team</a>.</p></div></aside>';
function addAuthor(body, fm) {
  if (!/<span class="crumb"><a href="\/blog"/.test(body) || !/class="bb-meta"/.test(body)) return body;
  if (fm && fm.author === 'maya') {
    body = body.replace('<span>By <b>Madeleine Jolie</b></span>', '<span>By <a href="/about#team" style="color:inherit"><b>Maya</b></a></span>');
    return body.replace('</article>', '</article>' + MAYA_BOX);
  }
  body = body.replace('<span>By <b>Madeleine Jolie</b></span>', `<span>By <a href="${AUTHOR_URL}" style="color:inherit"><b>Madeleine Jolie</b></a></span>`);
  body = body.replace('</article>', '</article>' + AUTHOR_BOX);
  return body.replace(/"author": \{"@type": "Person", "name": "Madeleine Jolie"\}/, `"author": {"@type": "Person", "name": "${FULL_NAME}", "alternateName": "Madeleine Jolie", "url": "${SITE}${AUTHOR_URL}", "jobTitle": "Founder and CEO, Build Boosters"}`);
}


// Article tables: label each cell with its column name, so on phones each row can stack as a card.
function labelTables(html) {
  return html.replace(/<table>([\s\S]*?)<\/table>/g, (t, inner) => {
    const head = (inner.match(/<thead>([\s\S]*?)<\/thead>/) || [])[1] || '';
    const cols = [...head.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/g)].map((m) => m[1].replace(/<[^>]+>/g, '').replace(/"/g, '&quot;'));
    const body = inner.replace(/<tr>([\s\S]*?)<\/tr>/g, (r, cells) => {
      if (/<thead>/.test(r)) return r;
      let i = 0;
      return '<tr>' + cells.replace(/<(td|th)( scope="row")?>/g, (m, tag, sc) => { const lab = cols[i++] || ''; return `<${tag}${sc || ''}${lab ? ` data-label="${lab}"` : ''}>`; }) + '</tr>';
    });
    return '<table>' + body.replace(/(<thead>[\s\S]*?<\/thead>)/, (h) => h.replace(/ data-label="[^"]*"/g, '')) + '</table>';
  });
}

const pages = fs.readdirSync(path.join(SRC, 'pages')).filter((f) => f.endsWith('.html')).sort()
  .map((f) => ({ name: f.slice(0, -5), ...parse(path.join(SRC, 'pages', f)) }));
const posts = pages.map((p) => postInfo(p.name, p.body)).filter(Boolean);

// Sitemap lastmod: the page's own dateModified if it has one, otherwise the last git commit that touched it.
const { execSync } = require('child_process');
function lastmod(name, body) {
  const m = body.match(/"dateModified":\s*"(\d{4}-\d{2}-\d{2})/);
  if (m) return m[1];
  try { return execSync(`git log -1 --format=%cs -- src/pages/${name}.html`, { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || ''; } catch (e) { return ''; }
}
const urls = [];
let mdCount = 0;
for (const { name, fm, body } of pages) {
  const content = name === 'blog' ? blogIndex(body, posts) : addAuthor(body, fm);
  const { html, urlPath, noindex } = render(name, fm, content);
  fs.writeFileSync(path.join(OUT, name + '.html'), useWebp(sizeImages(linkPhone(labelTables(html)))));
  if (!noindex && fm.sitemap !== 'false') urls.push([urlPath, lastmod(name, body)]);
  if (hasMarkdown(fm)) {
    fs.writeFileSync(path.join(OUT, name + '.md'), pageMarkdown({ title: fm.title || 'Build Boosters', description: fm.description,
      body: collapseFaqs(extractInline(content).body), pageUrl: SITE + urlPath }));
    mdCount++;
  }
}
// Prospect previews: prospects/<slug>.json becomes buildboosters.com/preview/<slug> (their default style)
// plus /preview/<slug>/<style> for each look. The data is baked into the page, so the links carry no parameters.
const STYLE_PAGES = { classic: 'demo', fresh: 'demo-fresh', bold: 'demo-bold', freeze: 'demo-luxe', edge: 'demo-edge', earthy: 'demo-earthy', anchor: 'demo-anchor' };
const PDIR = path.join(ROOT, 'prospects');
const previews = fs.existsSync(PDIR) ? fs.readdirSync(PDIR).filter((f) => f.endsWith('.json') && !f.startsWith('_')) : [];
for (const file of previews) {
  const P = JSON.parse(fs.readFileSync(path.join(PDIR, file), 'utf8'));
  const slug = (P.slug || file.slice(0, -5)).toLowerCase().replace(/[^a-z0-9-]/g, '');
  P.slug = slug;
  const qs = new URLSearchParams(Object.entries(P.basics || {}).filter(([, v]) => v != null && v !== '').map(([k, v]) => [k, String(v)])).toString();
  const hrefMap = Object.fromEntries(Object.entries(STYLE_PAGES).map(([k, v]) => ['/' + v, `/preview/${slug}/${k}`]));
  const def = STYLE_PAGES[P.style] ? P.style : 'fresh';
  for (const [key, pageName] of Object.entries(STYLE_PAGES)) {
    const page = pages.find((x) => x.name === pageName);
    if (!page) continue;
    const shim = '<script>' +
      `window.BB_PROSPECT=${JSON.stringify(P).replace(/</g, '\\u003c')};window.BB_QS=${JSON.stringify(qs)};` +
      `window.BB_HREF=${JSON.stringify(hrefMap)};window.bbHref=function(f){return window.BB_HREF[f]||f};` +
      'window.bbT=function(t){var P=window.BB_PROSPECT;if(!P)return t;var o=Object.assign({},t);if(P.headline&&P.headline.length===2)o.h=P.headline;if(P.services&&P.services.length)o.s=P.services;return o};' +
      'window.bbRev=function(){var r=window.BB_PROSPECT.reviews;return r&&r.length?r:null};' +
      'document.addEventListener("DOMContentLoaded",function(){var P=window.BB_PROSPECT,T=P.text||{};' +
      'Object.keys(T).forEach(function(k){document.querySelectorAll("[data-f=\\""+k+"\\"]").forEach(function(el){el.textContent=T[k]})});' +
      'if(P.reviews&&P.reviews.length){var w=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);var n;while(n=w.nextNode()){if(/Sample Google reviews/.test(n.nodeValue))n.nodeValue="Real reviews from Google."}}' +
      '});</script>\n';
    let body = shim + page.body
      .replace(/new URLSearchParams\(location\.search\)/g, 'new URLSearchParams(window.BB_QS)')
      .replace(/\$\{f\}\$\{location\.search\}/g, '${bbHref(f)}')
      .replace(/t=T\[tk\],city=S\.city/g, 't=bbT(T[tk]),city=S.city')
      .replace(/const reviews=\[\[/g, 'const reviews=bbRev()||[[')
      .replace(/const faq=\[\[/g, 'const faq=(window.BB_PROSPECT.faq&&window.BB_PROSPECT.faq.length?window.BB_PROSPECT.faq:null)||[[')
      .replace(/const im=\(t,k\)=>/, 'const im=(t,k)=>(window.BB_PROSPECT.photos&&window.BB_PROSPECT.photos[k])||')
      .replace(/\$\("#revs"\)\.innerHTML=\[\[([\s\S]*?)\]\]\n(\s*)\.map\(/, (m, inner, sp) => `$("#revs").innerHTML=(bbRev()||[[${inner}]])\n${sp}.map(`)
      .replace(/const custom=list\(S\.svcs\);/, 'const custom=window.BB_PROSPECT.services&&window.BB_PROSPECT.services.length?[]:list(S.svcs);');
    const fm = { ...page.fm, robots: 'noindex, nofollow', title: (P.basics && P.basics.biz) || 'Your New Website' };
    const { html } = render(pageName, fm, body);
    const out = linkPhone(html).replace(/<script>window\.BB_PROSPECT/, '<script>window.BB_STYLE="/' + pageName + '";window.BB_PROSPECT');
    const dir = path.join(OUT, 'preview', slug);
    fs.mkdirSync(path.join(dir, key), { recursive: true });
    fs.writeFileSync(path.join(dir, key, 'index.html'), out);
    if (key === def) fs.writeFileSync(path.join(dir, 'index.html'), out);
  }
}
if (previews.length) console.log(`Built ${previews.length} prospect preview${previews.length === 1 ? '' : 's'}.`);

// Any address that doesn't exist sends the visitor to the homepage. Vercel serves dist/404.html for unknown
// paths with a 404 status, so Google drops dead links instead of indexing them as copies of the homepage.
fs.writeFileSync(path.join(OUT, '404.html'), '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n' +
  '<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>Page not found | Build Boosters</title>\n<meta name="robots" content="noindex">\n' +
  '<link rel="icon" href="/favicon.ico" sizes="any">\n<meta http-equiv="refresh" content="0; url=/">\n<script>location.replace("/")</script>\n' +
  '</head>\n<body style="font-family:system-ui,sans-serif;background:#0b2440;color:#fff;display:grid;place-items:center;min-height:100vh;margin:0">\n' +
  '<p>Taking you to the <a href="/" style="color:#f2a20c">Build Boosters homepage</a>.</p>\n</body>\n</html>\n');
fs.writeFileSync(path.join(OUT, 'sitemap.xml'),
  '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
  urls.map(([u, d]) => `  <url><loc>${SITE}${u}</loc>${d ? `<lastmod>${d}</lastmod>` : ''}</url>`).join('\n') + '\n</urlset>\n');
fs.writeFileSync(path.join(OUT, 'robots.txt'), fs.readFileSync(path.join(SRC, 'robots.txt'), 'utf8'));
console.log(`Built ${fs.readdirSync(OUT).filter((f) => f.endsWith('.html')).length} pages, ${urls.length} in the sitemap, ${posts.length} on the blog, ${mdCount} as Markdown.`);
