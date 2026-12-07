// Tests for the Google photo pull: ranking, storing, running once, the site rule, and that it never
// counts as the client's own photos. Every network call is stubbed.
const gp = require('../api/_google-photos.js');
const { buildClientJson } = require('../api/client-json.js');
const { dueClients } = require('../api/photo-reminders.js');
const { launchChecklist } = require('../api/form-check.js');
const { approved } = require('../api/photo.js');

let failed = 0;
let finished = false;
// A test that stops early must fail, never pass by going quiet.
process.on('exit', (c) => { if (!finished && c === 0) { console.error('The tests stopped before the end.'); process.exitCode = 1; } });
const ok = (name, cond) => { console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}`); if (!cond) failed++; };
const realFetch = global.fetch;
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const attr = (name) => [`<a href="https://maps.google.com/maps/contrib/1">${name}</a>`];
const photoUrl = (id) => `https://lh3.googleusercontent.com/p/${id}`;
const ID = '11111111-2222-3333-4444-555555555555';

// A stand-in for Supabase and Google. `db` is the one client row.
function world(db, placePhotos, opts = {}) {
  const calls = { details: 0, photo: 0, stored: [], deleted: [], patches: [], kicked: [], screened: 0, lookups: 0 };
  const json = (data, status = 200) => ({ ok: status < 400, status, json: async () => data, text: async () => JSON.stringify(data) });
  global.fetch = async (url, o = {}) => {
    url = String(url);
    const method = (o.method || 'GET').toUpperCase();
    // Outscraper photo links: the whole list, or (with tag=by+owner) only the business's own photos.
    if (url.includes('/maps/photos-v3')) {
      calls.details++;
      if (opts.googleDown) return json({}, 500);
      if (opts.gone) return json({ data: [[]] });
      const ownerOnly = /tag=by\+owner/.test(url);
      if (ownerOnly && opts.ownerCallFails) return json({}, 500);
      const list = placePhotos.filter((p) => !ownerOnly || p.owner);
      return json({ data: [[{ name: opts.placeName || 'Smith Plumbing', place_id: 'x', photos_data: list.map((p) => ({ photo_id: p.id, photo_url: p.id + '-small', photo_url_big: p.url || photoUrl(p.id) })) }]] });
    }
    // Outscraper search, used for the phone lookup.
    if (url.includes('/maps/search-v3')) { calls.lookups++; return json({ data: [opts.phoneMatch ? [{ place_id: opts.phoneMatch, name: 'Smith Plumbing', phone: '(305) 555-0199' }] : []] }); }
    // The photo itself, from Google's image host.
    if (url.includes('googleusercontent.com')) { calls.photo++; const bad = /\/p\/bad/.test(url); return { ok: true, status: 200, arrayBuffer: async () => (bad ? Buffer.from('<html>') : JPEG) }; }
    if (url.includes('/storage/v1/object/')) {
      const path = url.split('/client-photos/')[1];
      if (method === 'DELETE') { calls.deleted.push(path); return json({}); }
      if (method === 'POST') { calls.stored.push({ path, upsert: o.headers['x-upsert'] }); return json({}); }
      return { ok: true, status: 200, arrayBuffer: async () => JPEG };
    }
    if (url.includes('/rest/v1/client_onboarding')) {
      if (method === 'PATCH') {
        if (opts.noColumns) return { ok: false, status: 400, text: async () => 'PGRST204 column google_photos_started_at not found' };
        const body = JSON.parse(o.body);
        // The claim: only matches while nothing is pulled and nothing is running.
        if (url.includes('google_photos_started_at.is.null')) {
          const firstPull = url.includes('google_photos_pulled_at=is.null');
          const free = !db.google_photos_started_at && (firstPull ? !db.google_photos_pulled_at : !!db.google_photos_pulled_at);
          if (!free) return json([]);
        }
        Object.assign(db, body); calls.patches.push(body);
        return json([db]);
      }
      return json([db]);
    }
    if (url.includes('/api/google-photos')) { calls.kicked.push(JSON.parse(o.body).code); return json({ ok: true, stored: 3 }); }
    if (url.includes('/api/process-photos')) { calls.screened++; return json({ ok: true }); }
    return json({});
  };
  return calls;
}

const fresh = (extra = {}) => ({ id: ID, code: 'abcdef1234567890', prefill: { business_name: 'Smith Plumbing LLC', place_id: 'ChIJplace000000000000001' }, answers: {}, photo_count: 0, ...extra });
// What Outscraper returns for a place: a list of photos, some of them the business's own.
const PLACE = [{ id: 'cust1' }, { id: 'own1', owner: true }, { id: 'cust2' }, { id: 'own2', owner: true }];
// The same kind of list in the shape rankPhotos reads (used for the ranking rules on their own).
const RANK_INPUT = [
  { photo_reference: 'cust1', width: 1600, height: 1200, html_attributions: attr('Jane Doe') },
  { photo_reference: 'own1', width: 1600, height: 1200, html_attributions: attr('Smith Plumbing') },
  { photo_reference: 'tiny', width: 300, height: 200, html_attributions: attr('Smith Plumbing') },
  { photo_reference: 'cust2', width: 1200, height: 900, html_attributions: attr('Bob &amp; Sue') },
  { photo_reference: 'own2', width: 2000, height: 1500, html_attributions: attr('Smith Plumbing, LLC') },
];

(async () => {
  process.env.SUPABASE_URL = 'https://fake.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'sb_secret_test';
  process.env.BB_INTERNAL_SECRET = 'abcdefghijklmnopqrstuvwxyz123456';
  delete process.env.ANTHROPIC_API_KEY;

  console.log('ranking:');
  const ranked = gp.rankPhotos(RANK_INPUT, ['Smith Plumbing LLC']);
  ok('photos the business posted come first', ranked.map((p) => p.reference).join() === 'own1,own2,cust1,cust2');
  ok('the uploader is recorded, with the HTML taken off', ranked[0].attribution === 'Smith Plumbing' && ranked[3].attribution === 'Bob & Sue');
  ok('a photo too small for a website is left out', !ranked.some((p) => p.reference === 'tiny'));
  ok('never more than 10', gp.rankPhotos(Array.from({ length: 25 }, (_, i) => ({ photo_reference: `r${i}`, width: 1600, html_attributions: attr('X') })), ['Smith']).length === 10);
  ok('a customer with a similar short name is not the business', !gp.postedByBusiness('Smith', ['Smith Plumbing']) && gp.postedByBusiness('Smith Plumbing Inc.', ['Smith Plumbing LLC']));
  ok('a photo Outscraper marks as the business\'s own is ranked first without any attribution', gp.rankPhotos([{ photo_reference: 'a' }, { photo_reference: 'b', by_owner: true }], ['Smith']).map((p) => p.reference).join() === 'b,a');
  ok('place id is read out of a Maps link', gp.placeIdFromUrl('https://www.google.com/maps/place/?q=place_id:ChIJN1t_tDeuEmsRUsoyG83frY4') === 'ChIJN1t_tDeuEmsRUsoyG83frY4'
    && gp.placeIdFromUrl('https://www.google.com/maps/search/?api=1&query=x&query_place_id=ChIJN1t_tDeuEmsRUsoyG83frY4') === 'ChIJN1t_tDeuEmsRUsoyG83frY4'
    && gp.placeIdFromUrl('https://maps.google.com/?cid=123') === '');

  console.log('no key:');
  delete process.env.OUTSCRAPER_API_KEY;
  let db = fresh(); let calls = world(db, PLACE);
  let r = await gp.pullGooglePhotos(db);
  ok('skips quietly with a clear reason', r.ok === false && r.skipped && r.reason === 'no_outscraper_key' && calls.details === 0 && calls.patches.length === 0);
  ok('the kick skips too, without calling anything', (await gp.kickGooglePhotos({ headers: {} }, db.code)).reason === 'no_outscraper_key' && calls.kicked.length === 0);
  ok('the hourly catch-up skips too', (await gp.catchUpGooglePhotos([db])).skipped === 'no_outscraper_key');

  console.log('the pull:');
  process.env.OUTSCRAPER_API_KEY = 'test-key';
  db = fresh({ photo_count: 2, photos_last_at: '2026-11-01T00:00:00Z' }); calls = world(db, PLACE);
  r = await gp.pullGooglePhotos(db);
  ok('stores the four usable photos', r.ok && r.stored === 4 && calls.stored.length === 4);
  ok('in the client\'s own folder, named google-', calls.stored.every((s) => s.path.startsWith(`${ID}/google-`) && /\.jpg$/.test(s.path) && !s.path.includes('processed')));
  ok('a second try writes over the same names', calls.stored.every((s) => s.upsert === 'true'));
  ok('who posted each photo is saved as owner or not, business first', db.google_photos.photos.map((p) => p.by_owner).join() === 'true,true,false,false'
    && db.google_photos.from_business === 2 && db.google_photos.from_customers === 2);
  ok('marked as pulled', !!db.google_photos_pulled_at && db.google_photos_started_at === null && db.google_photos.place_id === 'ChIJplace000000000000001');
  ok('photo_count and photos_last_at are never touched', db.photo_count === 2 && db.photos_last_at === '2026-11-01T00:00:00Z'
    && calls.patches.every((p) => !('photo_count' in p) && !('photos_last_at' in p)));

  const before = calls.details;
  r = await gp.pullGooglePhotos(db);
  ok('does not run a second time', r.skipped && r.reason === 'already_pulled' && calls.details === before && calls.stored.length === 4);
  ok('the catch-up leaves a pulled client alone', !gp.needsPull(db) && (await gp.catchUpGooglePhotos([db])).pulled.length === 0);

  db = fresh({ google_photos_started_at: new Date().toISOString() }); calls = world(db, PLACE);
  r = await gp.pullGooglePhotos(db);
  ok('two at once: the second one backs off', r.skipped && r.reason === 'already_running_or_done' && calls.details === 0);

  db = fresh(); calls = world(db, [{ id: 'bad1', owner: true }, PLACE[0]]);
  r = await gp.pullGooglePhotos(db);
  ok('a download that is not a JPEG is dropped, the rest are kept', r.ok && r.stored === 1 && db.google_photos.photos[0].by_owner === false);

  db = fresh(); calls = world(db, [{ id: 'evil', url: 'https://evil.example.com/p/evil' }, PLACE[0]]);
  r = await gp.pullGooglePhotos(db);
  ok('a photo link that is not on Google\'s image hosts is never fetched', r.ok && r.stored === 1 && calls.photo === 1);

  db = fresh(); calls = world(db, PLACE, { ownerCallFails: true });
  r = await gp.pullGooglePhotos(db);
  ok('if the business-posted request fails the photos are still pulled, just not marked', r.ok && r.stored === 4 && db.google_photos.from_business === 0);

  db = fresh(); calls = world(db, [], { gone: true });
  r = await gp.pullGooglePhotos(db);
  ok('a place Outscraper cannot find is marked done, so it is not asked every hour', r.ok && r.stored === 0 && db.google_photos.reason === 'place_not_found' && !gp.needsPull(db));

  db = fresh(); calls = world(db, []);
  r = await gp.pullGooglePhotos(db);
  ok('a profile with no photos is marked done, so it is not asked every hour', r.ok && r.stored === 0 && db.google_photos.reason === 'no_photos' && !gp.needsPull(db));

  db = fresh({ prefill: { business_name: 'Smith Plumbing' } }); calls = world(db, PLACE);
  r = await gp.pullGooglePhotos(db);
  ok('no place id: skipped, nothing called', r.skipped && r.reason === 'no_place_id' && calls.details === 0 && !gp.needsPull(db));

  console.log('failures:');
  db = fresh(); calls = world(db, PLACE, { googleDown: true });
  r = await gp.pullGooglePhotos(db);
  ok('Google down: no throw, left for the hourly check', r.ok === false && !db.google_photos_pulled_at && db.google_photos_started_at === null && db.google_photos.attempts === 1 && gp.needsPull(db));
  await gp.pullGooglePhotos(db); r = await gp.pullGooglePhotos(db);
  ok('gives up after three tries', !!db.google_photos_pulled_at && db.google_photos.reason === 'gave_up' && !gp.needsPull(db));

  db = fresh(); calls = world(db, PLACE, { noColumns: true });
  r = await gp.pullGooglePhotos(db);
  ok('SQL not run yet: no throw, and Google is never called', r.ok === false && calls.details === 0 && calls.stored.length === 0);

  global.fetch = async () => { throw new Error('network down'); };
  r = await gp.kickGooglePhotos({ headers: { host: 'buildboosters.com' } }, 'abcdef1234567890');
  ok('the kick never throws', r.kicked === true && r.finished === false);
  // A call that never answers, and gives up only when its time limit says so, the way the real fetch does.
  global.fetch = (url, o = {}) => new Promise((_, reject) => o.signal.addEventListener('abort', () => reject(new Error('aborted'))));
  const t0 = Date.now();
  const awake = setTimeout(() => {}, 5000);  // the time limit's own timer does not keep Node running
  r = await gp.kickGooglePhotos({ headers: { host: 'buildboosters.com' } }, 'abcdef1234567890', 200);
  ok('the kick stops waiting when its time is up', r.finished === false && Date.now() - t0 < 1500);
  clearTimeout(awake);

  console.log('a different business is picked later:');
  db = fresh(); calls = world(db, PLACE);
  await gp.pullGooglePhotos(db);
  const oldNames = db.google_photos.photos.map((p) => p.name);
  db.processed_photos = [{ name: oldNames[0], suitable: true }, { name: 'mine.jpg', suitable: true }];
  db.answers = { place_id: 'ChIJplace000000000000002' };
  ok('it is due again', gp.needsPull(db));
  r = await gp.pullGooglePhotos(db);
  ok('the new place is pulled and the old place\'s photos are dropped', r.ok && db.google_photos.place_id === 'ChIJplace000000000000002'
    && !db.google_photos.photos.some((p) => oldNames.includes(p.name)) && calls.deleted.length === oldNames.length * 2
    && db.processed_photos.length === 1 && db.processed_photos[0].name === 'mine.jpg');

  console.log('hourly catch-up and the build:');
  db = fresh(); calls = world(db, PLACE);
  const other = { id: 'x', code: 'zzzzzzzzzzzzzzzz', prefill: { business_name: 'No Place Co' }, answers: {} };
  let cu = await gp.catchUpGooglePhotos([other, db]);
  ok('pulls for the client with a place id and skips the one without', cu.pulled.length === 1 && cu.pulled[0].stored === 4 && cu.pulled[0].client === 'Smith Plumbing LLC');

  db = fresh({ prefill: { business_name: 'Smith Plumbing', business_phone: '(305) 555-0199' } }); calls = world(db, PLACE, { phoneMatch: 'ChIJplace000000000000009' });
  const rowAfter = await gp.preparePhotos({ headers: {} }, db);
  ok('the build finds the place by phone when none is known, and pulls', calls.lookups === 1 && rowAfter.google_photos.photos.length === 4 && db.prefill.place_id === 'ChIJplace000000000000009');
  global.fetch = async () => { throw new Error('everything is down'); };
  ok('the build step never throws', (await gp.preparePhotos({ headers: {} }, fresh())).id === ID);

  console.log('what goes on the site:');
  const manifest = { place_id: 'p', photos: ['google-aa-01.jpg', 'google-aa-02.jpg', 'google-aa-03.jpg', 'google-aa-04.jpg'].map((name, i) => ({ name, attribution: 'x', by_owner: i < 2 })) };
  const G = (name, extra = {}) => ({ name, alt: 'Google ' + name, suitable: true, ...extra });
  const own = (n) => Array.from({ length: n }, (_, i) => ({ name: `own-${i}.jpg`, alt: `Own ${i}`, suitable: true }));
  const names = (row) => gp.sitePhotos(row).map((p) => p.name);
  let row = { id: ID, google_photos: manifest, processed_photos: [G('google-aa-02.jpg'), G('google-aa-01.jpg'), G('google-aa-03.jpg', { suitable: false, reason: 'face' }), G('google-aa-04.jpg', { analysis_error: 'no_api_key' })] };
  ok('no photos of their own: screened Google photos, in ranked order', names(row).join() === 'google-aa-01.jpg,google-aa-02.jpg');
  ok('a flagged Google photo and an unscreened one never show', !names(row).includes('google-aa-03.jpg') && !names(row).includes('google-aa-04.jpg'));
  ok('before screening, nothing from Google shows', gp.sitePhotos({ id: ID, google_photos: manifest, processed_photos: [] }).length === 0);
  row.processed_photos = [...row.processed_photos, ...own(7)];
  ok('their own come first and Google only fills up to 8', names(row).slice(0, 7).every((n) => n.startsWith('own-')) && names(row).length === 8 && names(row)[7] === 'google-aa-01.jpg');
  row.processed_photos = [...row.processed_photos, { name: 'own-7.jpg', suitable: true }];
  ok('at 8 of their own, Google photos are gone', names(row).length === 8 && names(row).every((n) => n.startsWith('own-')));
  row.processed_photos = [G('google-zz-01.jpg')];
  ok('a Google photo that is not on the current list never shows', names(row).length === 0);

  row = { id: ID, code: 'abcdef1234567890', prefill: { business_name: 'Smith Plumbing' }, answers: {}, google_photos: manifest, processed_photos: [G('google-aa-01.jpg'), { name: 'own-0.jpg', alt: 'A new water heater', suitable: true }] };
  const cj = buildClientJson(row).client_json;
  ok('client.json lists the client\'s own photo first, then the Google one', cj.photos.work.length === 2 && cj.photos.work[0].alt === 'A new water heater'
    && cj.photos.work[0].src === `https://buildboosters.com/api/photo?c=${ID}&n=own-0.jpg` && /n=google-aa-01\.jpg$/.test(cj.photos.work[1].src) && cj.photos.gallery.length === 2);
  ok('no stock photo host anywhere in it', !/unsplash|pexels|pixabay|shutterstock|istockphoto|gettyimages|adobestock|depositphotos/i.test(JSON.stringify(cj)));
  ok('a client with nothing still gets an empty gallery, never a stand-in', buildClientJson({ id: ID, code: 'abcdef1234567890', prefill: {}, answers: {} }).client_json.photos.work.length === 0);

  console.log('the public photo address:');
  ok('serves a screened photo', approved(row, 'own-0.jpg') && approved(row, 'google-aa-01.jpg'));
  ok('refuses an unknown, flagged or unlisted photo', !approved(row, 'nope.jpg') && !approved({ ...row, processed_photos: [G('google-aa-01.jpg', { suitable: false })] }, 'google-aa-01.jpg')
    && !approved({ ...row, google_photos: { photos: [] } }, 'google-aa-01.jpg'));
  {
    const handler = require('../api/photo.js');
    world(row, []);
    const send = async (query) => { const out = { headers: {} }; const res = { setHeader(k, v) { out.headers[k] = v; }, status(c) { out.code = c; return res; }, json(d) { out.data = d; return res; }, end(b) { out.body = b; return res; } }; await handler({ method: 'GET', query }, res); return out; };
    let out = await send({ c: ID, n: 'own-0.jpg' });
    ok('GET returns the JPEG', out.code === 200 && out.headers['Content-Type'] === 'image/jpeg' && Buffer.isBuffer(out.body));
    out = await send({ c: ID, n: '../secret.jpg' });
    ok('a made-up path is a 404', out.code === 404);
    out = await send({ c: ID, n: 'not-approved.jpg' });
    ok('a photo that was never approved is a 404', out.code === 404);
  }

  console.log('reminders keep asking:');
  const now = Date.UTC(2026, 11, 1, 17);
  const reminded = dueClients([{ id: ID, code: 'c', submitted_at: new Date(now - 10 * 86400000).toISOString(), photo_count: 0, prefill: { business_phone: '3055550199' }, answers: {}, google_photos: manifest, google_photos_pulled_at: 'x', processed_photos: [G('google-aa-01.jpg')] }], now);
  ok('a client with only Google photos is still asked for job photos', reminded.length === 1 && reminded[0].photo_count === 0);
  ok('the launch checklist still asks for job photos', launchChecklist({ tier: 'all_in_one', photo_count: 0, google_photos: manifest }, {}).some((x) => /Get job photos \(they have 0\)/.test(x)));

  console.log('the route:');
  {
    const handler = require('../api/google-photos.js');
    db = fresh(); calls = world(db, PLACE);
    const send = async (req) => { const out = {}; const res = { setHeader() {}, status(c) { out.code = c; return res; }, json(d) { out.data = d; return res; } }; await handler(req, res); return out; };
    let out = await send({ method: 'POST', headers: {}, body: { code: db.code } });
    ok('refuses a caller without the secret', out.code === 401 && calls.details === 0);
    out = await send({ method: 'POST', headers: { 'x-bb-secret': process.env.BB_INTERNAL_SECRET }, body: { code: db.code } });
    ok('pulls for the client', out.code === 200 && out.data.ok && out.data.stored === 4);
    delete process.env.OUTSCRAPER_API_KEY;
    out = await send({ method: 'POST', headers: { 'x-bb-secret': process.env.BB_INTERNAL_SECRET }, body: { code: db.code } });
    ok('with no key it answers with the reason', out.code === 200 && out.data.reason === 'no_outscraper_key');
  }

  global.fetch = realFetch;
  finished = true;
  if (failed) { console.error(`${failed} failed`); process.exit(1); }
  console.log('All google-photos tests passed.');
})().catch((e) => { console.error(e); process.exit(1); });
