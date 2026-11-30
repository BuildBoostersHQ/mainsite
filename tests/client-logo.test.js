// Tests for the client logo: what is accepted, where it is stored, and how it reaches the client's
// website (client.json and their repo) and their printed review cards. Nothing here leaves the machine:
// Supabase and GitHub are stood in for by a fake fetch.
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

process.env.SUPABASE_URL = 'https://fake.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'sb_secret_test';
process.env.BB_INTERNAL_SECRET = 'abcdefghijklmnopqrstuvwxyz123456';
process.env.GITHUB_TOKEN = 'ghp_test';
process.env.VERCEL_TOKEN = 'test_token';
delete process.env.GHL_API_KEY; // so no alert text is ever attempted

const logoLib = require('../api/_logo.js');
const { sniff, readUpload, repoFileName, sitePath, dataUri, MAX_LOGO_BYTES } = logoLib;
const { buildClientJson } = require('../api/client-json.js');
const { cardHtml } = require('../api/review-card.js');

let failed = 0;
const ok = (name, cond) => { console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}`); if (!cond) failed++; };
const throwsCode = (fn, code) => { try { fn(); return false; } catch (e) { return e.status === 400 && e.code === code; } };

// The smallest believable files of each kind: the right first bytes, padded out.
const pad = (head, n = 64) => Buffer.concat([Buffer.from(head), Buffer.alloc(n, 7)]);
const PNG = pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPG = pad([0xff, 0xd8, 0xff, 0xe0]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x40, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.alloc(48, 7)]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
const GIF = pad(Buffer.from('GIF89a'));
const b64 = (b) => b.toString('base64');

// ---- What is accepted ----
ok('a PNG is a PNG', sniff(PNG).ext === 'png' && sniff(PNG).mime === 'image/png');
ok('a JPG is a JPG', sniff(JPG).ext === 'jpg' && sniff(JPG).mime === 'image/jpeg');
ok('a WebP is a WebP', sniff(WEBP).ext === 'webp' && sniff(WEBP).mime === 'image/webp');
ok('an SVG is turned away', sniff(SVG) === null && throwsCode(() => readUpload(b64(SVG)), 'logo_invalid'));
ok('a GIF is turned away', throwsCode(() => readUpload(b64(GIF)), 'logo_invalid'));
ok('nothing at all is turned away', throwsCode(() => readUpload(''), 'logo_invalid') && throwsCode(() => readUpload(undefined), 'logo_invalid'));
ok('a file over 2 MB is too big', throwsCode(() => readUpload(b64(pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], MAX_LOGO_BYTES))), 'logo_too_big'));
ok('a file at 2 MB is fine', readUpload(b64(pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], MAX_LOGO_BYTES - 8))).ext === 'png');
ok('a PNG is kept byte for byte, never converted', readUpload(b64(PNG)).bytes.equals(PNG) && readUpload(b64(PNG)).mime === 'image/png');

// ---- The name it has on the site ----
const png = readUpload(b64(PNG));
const hash8 = crypto.createHash('sha256').update(PNG).digest('hex').slice(0, 8);
ok('the site file is named for its contents', repoFileName(png) === `logo-${hash8}.png` && sitePath(png) === `/client/logo-${hash8}.png`);
ok('a different picture gets a different name', repoFileName(readUpload(b64(JPG))) !== repoFileName(png) && /\.jpg$/.test(repoFileName(readUpload(b64(JPG)))));

// ---- client.json ----
const ROW = { id: '11111111-1111-1111-1111-111111111111', code: 'abcdef1234567890', prefill: { business_name: 'Smith Plumbing' }, answers: { trade: 'plumbing', areas: ['Tampa'] } };
ok('no logo leaves brand.logo empty', buildClientJson(ROW).client_json.brand.logo === '');
ok('the placed logo goes in brand.logo', buildClientJson(ROW, { logo: sitePath(png) }).client_json.brand.logo === `/client/logo-${hash8}.png`);
ok('only a path this code makes is accepted', buildClientJson(ROW, { logo: '/client/../x.svg' }).client_json.brand.logo === ''
  && buildClientJson(ROW, { logo: 'javascript:alert(1)' }).client_json.brand.logo === '');
const linked = { ...ROW, answers: { ...ROW.answers, logo_url: 'https://example.com/smith.png' } };
ok('a link set by hand is used when there is no file', buildClientJson(linked).client_json.brand.logo === 'https://example.com/smith.png');
ok('the file wins over a link', buildClientJson(linked, { logo: sitePath(png) }).client_json.brand.logo === sitePath(png));
ok('a link that is not https is dropped', buildClientJson({ ...ROW, answers: { logo_url: 'http://example.com/a.png' } }).client_json.brand.logo === '');

// ---- Review cards ----
const card = { business: 'Smith Plumbing', reviewUrl: 'https://a.co', style: 'classic', phone: '8135550142', trade: 'plumbing' };
const withLogo = cardHtml({ ...card, logo: dataUri(png) });
ok('the card carries the picture once, not sixteen times', withLogo.split(b64(PNG)).length - 1 === 1);
ok('every card shows it', withLogo.split('class="pic"').length - 1 === 16 && !withLogo.includes('class="mark"'));
ok('no logo still prints the emblem and name', cardHtml(card).includes('class="mark"') && !cardHtml(card).includes('--logo'));
ok('a link still prints as a picture', cardHtml({ ...card, logo: 'https://example.com/smith.png' }).includes('<img src="https://example.com/smith.png"'));
ok('an SVG data address is never embedded', !cardHtml({ ...card, logo: 'data:image/svg+xml;base64,PHN2Zz4=' }).includes('--logo'));

// ---- The form ----
const page = fs.readFileSync(path.join(__dirname, '..', 'src', 'pages', 'start.html'), 'utf8');
const block = page.slice(page.indexOf('ob-logo-up'), page.indexOf('ob-brand_color'));
ok('the form has the logo upload beside the color', block.includes('id="ob-logo-input"') && block.includes('id="ob-logo-remove"'));
ok('the picker offers PNG, JPG and WebP only', /accept="image\/png,image\/jpeg,image\/webp"/.test(block) && !/svg/i.test(block));
const script = fs.readFileSync(path.join(__dirname, '..', 'assets', 'js', 'start.js'), 'utf8');
const words = block + script.slice(script.indexOf('/* Logo:'), script.indexOf("var rem = $('ob-photo_reminders')"));
ok('the wording has no em dash, no "leads" and no AI label', !words.includes('—') && !/\bleads?\b/i.test(words) && !/\bAI\b/.test(words));

// ---- The endpoint, the site build and the review card, against a fake Supabase and GitHub ----
const store = new Map();   // storage path -> { bytes, updated_at }
const repo = new Map();    // repo file path -> Buffer
const calls = [];
let rows = [];
let tick = 0;
const reply = (status, body, bytes) => ({
  ok: status >= 200 && status < 300, status,
  json: async () => body, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
});
const sha = (b) => crypto.createHash('sha1').update(b).digest('hex');

async function fakeFetch(url, opts = {}) {
  const method = (opts.method || 'GET').toUpperCase();
  calls.push({ url, method });
  const u = String(url);
  if (u.includes('/rest/v1/client_onboarding')) return reply(200, method === 'GET' ? rows : []);
  if (u.includes('/storage/v1/object/list/client-photos')) {
    const prefix = JSON.parse(opts.body).prefix;
    return reply(200, [...store.keys()].filter((k) => k.startsWith(prefix)).map((k) => ({ name: k.slice(prefix.length), updated_at: store.get(k).updated_at })));
  }
  if (u.endsWith('/storage/v1/object/client-photos') && method === 'DELETE') {
    for (const p of JSON.parse(opts.body).prefixes) store.delete(p);
    return reply(200, []);
  }
  if (u.includes('/storage/v1/object/client-photos/')) {
    const key = u.split('/storage/v1/object/client-photos/')[1];
    if (method === 'POST') { store.set(key, { bytes: Buffer.from(opts.body), updated_at: `2026-12-01T00:00:${String(++tick).padStart(2, '0')}Z`, type: opts.headers['Content-Type'] }); return reply(200, {}); }
    return store.has(key) ? reply(200, '', store.get(key).bytes) : reply(404, 'not found');
  }
  const gh = u.match(/^https:\/\/api\.github\.com\/repos\/BuildBoostersHQ\/([^/]+)\/contents\/(.+)$/);
  if (gh) {
    const file = gh[2];
    if (method === 'GET' && file === 'public/client') {
      const list = [...repo.keys()].filter((k) => k.startsWith('public/client/')).map((k) => ({ name: k.slice(14), type: 'file', sha: sha(repo.get(k)) }));
      return list.length ? reply(200, list) : reply(404, {});
    }
    if (method === 'GET') return repo.has(file) ? reply(200, { sha: sha(repo.get(file)), content: repo.get(file).toString('base64') }) : reply(404, {});
    if (method === 'PUT') { repo.set(file, Buffer.from(JSON.parse(opts.body).content, 'base64')); return reply(200, {}); }
    if (method === 'DELETE') { repo.delete(file); return reply(200, {}); }
  }
  if (u.includes('/generate')) return reply(201, {});
  if (/api\.github\.com\/repos\/BuildBoostersHQ\/[^/]+$/.test(u)) return reply(200, { size: 100, is_template: false });
  if (u.includes('api.vercel.com') && u.includes('/deploy-hooks')) return reply(200, { url: 'https://api.vercel.com/v1/integrations/deploy/hook_test' });
  if (u.includes('api.vercel.com')) return reply(200, { id: 'prj_test' });
  return reply(200, []);
}

function call(handler, req) {
  return new Promise((resolve) => {
    const out = { headers: {} };
    const res = {
      setHeader(k, v) { out.headers[k.toLowerCase()] = v; },
      status(c) { out.status = c; return this; },
      json(d) { out.body = d; resolve(out); return this; },
      send(d) { out.body = d; resolve(out); return this; },
      end(d) { out.body = d; resolve(out); return this; },
    };
    handler({ query: {}, headers: {}, ...req }, res);
  });
}

async function run() {
  const realFetch = global.fetch;
  global.fetch = fakeFetch;
  const logoApi = require('../api/client-logo.js');
  const buildSite = require('../api/build-site.js');
  const reviewCard = require('../api/review-card.js');
  const ID = ROW.id, CODE = ROW.code;
  const secret = { 'x-bb-secret': process.env.BB_INTERNAL_SECRET };
  const clientJson = () => JSON.parse(repo.get('client.json').toString('utf8'));
  const siteLogos = () => [...repo.keys()].filter((k) => k.startsWith('public/client/'));
  rows = [{ ...ROW, answers: { ...ROW.answers, address: '1 Main St, Tampa, FL 33601', style: 'classic', domain_choice: 'smithplumbingtampa.com' } }];

  // Before any logo
  let r = await call(logoApi, { method: 'GET', query: { code: CODE } });
  ok('no logo yet answers 404', r.status === 404 && r.body.error === 'no_logo');
  r = await call(logoApi, { method: 'GET', query: { code: 'short' } });
  ok('a bad code answers 404', r.status === 404);
  r = await call(logoApi, { method: 'PUT' });
  ok('other methods are refused', r.status === 405);

  // Turned away
  r = await call(logoApi, { method: 'POST', body: { code: CODE, logo: b64(SVG) } });
  ok('an SVG upload is refused and nothing is stored', r.status === 400 && r.body.error === 'logo_invalid' && store.size === 0);
  r = await call(logoApi, { method: 'POST', body: { code: CODE, logo: b64(pad([0xff, 0xd8, 0xff], MAX_LOGO_BYTES)) } });
  ok('an oversized upload is refused and nothing is stored', r.status === 400 && r.body.error === 'logo_too_big' && store.size === 0);
  rows = []; r = await call(logoApi, { method: 'POST', body: { code: 'zzzzzzzzzzzzzzzz', logo: b64(PNG) } });
  ok('an unknown code stores nothing', r.status === 404 && store.size === 0);
  rows = [{ ...ROW, answers: { ...ROW.answers, address: '1 Main St, Tampa, FL 33601', style: 'classic', domain_choice: 'smithplumbingtampa.com' } }];

  // Saved, in the private bucket, in its own folder so it is never mistaken for a job photo
  r = await call(logoApi, { method: 'POST', body: { code: CODE, logo: b64(PNG) } });
  ok('a PNG is saved', r.status === 200 && r.body.ok && r.body.type === 'png' && r.body.site === 'not_built');
  ok('it is stored as a PNG in the logo folder', store.has(`${ID}/logo/logo.png`) && store.get(`${ID}/logo/logo.png`).bytes.equals(PNG) && store.get(`${ID}/logo/logo.png`).type === 'image/png');
  r = await call(logoApi, { method: 'GET', query: { code: CODE } });
  ok('the form can show it again', r.status === 200 && r.headers['content-type'] === 'image/png' && Buffer.from(r.body).equals(PNG) && r.headers['x-content-type-options'] === 'nosniff');

  // Replaced by another type: one logo at a time
  r = await call(logoApi, { method: 'POST', body: { code: CODE, logo: b64(JPG) } });
  ok('a new logo replaces the old one', r.status === 200 && store.has(`${ID}/logo/logo.jpg`) && !store.has(`${ID}/logo/logo.png`));
  await call(logoApi, { method: 'POST', body: { code: CODE, logo: b64(PNG) } });

  // The first site build carries it into the repo and client.json
  r = await call(buildSite, { method: 'POST', body: { code: CODE }, headers: secret });
  ok('the site builds', r.status === 200 && r.body.ok === true);
  const first = `public/client/logo-${hash8}.png`;
  ok('the build puts the file in the repo', repo.has(first) && repo.get(first).equals(PNG));
  ok('the build sets brand.logo', clientJson().brand.logo === `/client/logo-${hash8}.png`);
  const order = calls.filter((c) => c.method === 'PUT').map((c) => c.url.split('/contents/')[1]);
  ok('the logo file goes in before client.json', order.indexOf(first) > -1 && order.indexOf(first) < order.indexOf('client.json'));

  // Review cards
  r = await call(reviewCard, { method: 'GET', query: { code: CODE, format: 'html' }, headers: secret });
  ok('the review card prints their logo', r.status === 200 && String(r.body).includes(`url("data:image/png;base64,${b64(PNG)}")`) && !String(r.body).includes('class="mark"'));

  // A logo changed after the site is built: only brand.logo changes, the written copy stays
  rows[0] = { ...rows[0], site_repo: 'BuildBoostersHQ/smith-plumbing-tampa', site_created_at: '2026-12-01T00:00:00Z', site_deploy_hook: 'https://api.vercel.com/v1/integrations/deploy/hook_test' };
  const written = clientJson(); written.content.about = ['Written after the build.']; written.photos.hero = '/client/hero.jpg';
  repo.set('client.json', Buffer.from(JSON.stringify(written, null, 2) + '\n'));
  calls.length = 0;
  r = await call(logoApi, { method: 'POST', body: { code: CODE, logo: b64(WEBP) } });
  const second = `public/client/${repoFileName(readUpload(b64(WEBP)))}`;
  ok('a later logo goes onto the built site', r.status === 200 && r.body.site === 'updated' && repo.has(second) && clientJson().brand.logo === `/${second.slice(7)}`);
  ok('the old logo file is cleared out', !repo.has(first) && siteLogos().length === 1);
  ok('nothing else in client.json is touched', clientJson().content.about[0] === 'Written after the build.' && clientJson().photos.hero === '/client/hero.jpg');
  ok('the site is told to deploy', calls.some((c) => c.method === 'POST' && c.url === 'https://api.vercel.com/v1/integrations/deploy/hook_test'));
  r = await call(logoApi, { method: 'POST', body: { code: CODE, logo: b64(WEBP) } });
  ok('the same logo again changes nothing', r.status === 200 && r.body.site === 'unchanged');

  // A rebuild picks up whatever logo is there now
  repo.delete(second); repo.set('client.json', Buffer.from('{}'));
  r = await call(buildSite, { method: 'POST', body: { code: CODE, rebuild: true }, headers: secret });
  ok('a rebuild picks the logo up', r.status === 200 && r.body.rebuilt === true && repo.has(second) && clientJson().brand.logo === `/${second.slice(7)}`);

  // Removed
  r = await call(logoApi, { method: 'POST', body: { code: CODE, remove: true } });
  ok('the logo can be removed', r.status === 200 && r.body.logo === false && r.body.site === 'updated' && ![...store.keys()].some((k) => k.includes('/logo/')));
  ok('removing it takes it off the site', clientJson().brand.logo === '' && siteLogos().length === 0);
  r = await call(reviewCard, { method: 'GET', query: { code: CODE, format: 'html' }, headers: secret });
  ok('the review card goes back to the emblem', r.status === 200 && String(r.body).includes('class="mark"') && !String(r.body).includes('--logo'));
  r = await call(buildSite, { method: 'POST', body: { code: CODE, rebuild: true }, headers: secret });
  ok('a rebuild with no logo leaves brand.logo empty', r.status === 200 && clientJson().brand.logo === '' && siteLogos().length === 0);

  global.fetch = realFetch;
  console.log(failed ? `\n${failed} failed` : '\nclient-logo: all checks passed');
  if (failed) process.exit(1);
}

run().catch((e) => { console.error('TEST FAILED:', e); process.exit(1); });
