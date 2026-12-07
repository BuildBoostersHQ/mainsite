// Tests for the photo gallery on the setup page (list with links, delete for good) and for saving a
// client's Google reviews in the database only. Every network call is stubbed.
let failed = 0, finished = false;
process.on('exit', (c) => { if (!finished && c === 0) { console.error('The tests stopped before the end.'); process.exitCode = 1; } });
const ok = (name, cond) => { console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}`); if (!cond) failed++; };
process.env.SUPABASE_URL = 'https://fake.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'sb_secret_testkey_1234567890123456';
process.env.OUTSCRAPER_API_KEY = 'test-key';
const json = (data, status = 200) => ({ ok: status < 400, status, json: async () => data, text: async () => JSON.stringify(data) });
const ID = '11111111-2222-3333-4444-555555555555';
const CODE = 'a'.repeat(32);
const makeRes = () => { const r = { code: null, data: null }; r.setHeader = () => {}; r.status = (c) => { r.code = c; return r; }; r.json = (d) => { r.data = d; return r; }; return r; };

function world(row, opts = {}) {
  const seen = { deleted: [], patches: [], signed: null, reviewsCalls: 0 };
  global.fetch = async (url, o = {}) => {
    url = String(url); const method = (o.method || 'GET').toUpperCase();
    if (url.includes('/storage/v1/object/list/')) return json([{ name: '170-ab.jpg' }, { name: 'google-abc123-01.jpg' }, { name: 'processed' }, { name: 'notes.txt' }]);
    if (url.includes('/storage/v1/object/sign/')) { seen.signed = JSON.parse(o.body).paths; return json(seen.signed.map((p) => ({ path: p, signedURL: `/object/sign/client-photos/${p}?token=t` }))); }
    if (url.includes('/storage/v1/object/') && method === 'DELETE') { seen.deleted.push(url.split('/client-photos/')[1]); return json({}); }
    if (url.includes('/maps/reviews-v3')) {
      seen.reviewsCalls++;
      if (opts.reviewsDown) return json({}, 500);
      return json({ data: [[{ rating: 4.8, reviews: 52, reviews_data: [{ review_id: 'r1', author_title: 'Pat', review_rating: 5, review_text: 'Great work', review_datetime_utc: '2026-11-01 10:00:00', owner_answer: 'Thanks!' }, { review_rating: 0, review_text: '' }] }]] });
    }
    if (url.includes('/rest/v1/client_onboarding')) {
      if (method === 'PATCH') { if (opts.noColumn) return { ok: false, status: 400, text: async () => 'PGRST204 google_reviews' }; seen.patches.push(JSON.parse(o.body)); return json([row]); }
      return json([row]);
    }
    return json({});
  };
  return seen;
}

(async () => {
  const onboarding = require('../api/onboarding');
  const gp = require('../api/_google-photos');
  const mk = () => ({
    id: ID, code: CODE, tier: 'all_in_one', photo_count: 3, prefill: { place_id: 'ChIJabc' }, answers: {},
    google_photos: { place_id: 'ChIJabc', photos: [{ name: 'google-abc123-01.jpg', by_owner: true }, { name: 'google-abc123-02.jpg' }] },
    processed_photos: [{ name: '170-ab.jpg' }, { name: 'google-abc123-01.jpg' }], google_photos_pulled_at: null,
  });

  let row = mk(); let seen = world(row); let res = makeRes();
  await onboarding({ method: 'GET', query: { code: CODE, view: 'photos' }, headers: {} }, res);
  ok('the gallery lists photo files only, not folders or other files', res.code === 200 && res.data.photos.length === 2 && seen.signed.length === 2);
  ok('every photo carries a short-lived link on the storage host', res.data.photos.every((p) => p.url.startsWith('https://fake.supabase.co/storage/v1/object/sign/client-photos/') && p.url.includes(ID)));
  ok('Google photos are marked, with the ones the business posted', res.data.photos.find((p) => p.google).by_owner === true && res.data.photos.find((p) => !p.google).google === false);
  ok('pulling is true while the Google pull has not finished', res.data.pulling === true);
  row = { ...mk(), google_photos_pulled_at: '2026-12-07T10:00:00Z' }; seen = world(row); res = makeRes();
  await onboarding({ method: 'GET', query: { code: CODE, view: 'photos' }, headers: {} }, res);
  ok('pulling is false once the pull is done', res.data.pulling === false);
  ok('the page data never carries the reviews', !JSON.stringify((await (async () => { const r = makeRes(); await onboarding({ method: 'GET', query: { code: CODE }, headers: {} }, r); return r.data; })())).includes('google_reviews'));

  // Deleting an own photo
  row = mk(); seen = world(row); res = makeRes();
  await onboarding({ method: 'POST', body: { code: CODE, delete_photo: '170-ab.jpg' }, headers: {} }, res);
  ok('deleting removes the file and its screened copy', res.code === 200 && seen.deleted.includes(`${ID}/170-ab.jpg`) && seen.deleted.includes(`${ID}/processed/170-ab.jpg`));
  const p1 = Object.assign({}, ...seen.patches);
  ok('an own photo lowers the count and leaves the screening list without it', p1.photo_count === 2 && !p1.processed_photos.some((p) => p.name === '170-ab.jpg'));

  // Deleting a Google photo
  row = mk(); seen = world(row); res = makeRes();
  await onboarding({ method: 'POST', body: { code: CODE, delete_photo: 'google-abc123-01.jpg' }, headers: {} }, res);
  const p2 = Object.assign({}, ...seen.patches);
  ok('a Google photo leaves the pulled list and the screening list', !p2.google_photos.photos.some((p) => p.name === 'google-abc123-01.jpg') && p2.google_photos.photos.length === 1 && !p2.processed_photos.some((p) => p.name === 'google-abc123-01.jpg'));
  ok('a Google photo never changes the photo count', !('photo_count' in p2));

  // A bad name
  row = mk(); seen = world(row); res = makeRes();
  await onboarding({ method: 'POST', body: { code: CODE, delete_photo: '../other/secret.jpg' }, headers: {} }, res);
  ok('a path-like name is refused and nothing is deleted', res.code === 400 && seen.deleted.length === 0);

  // Reviews
  seen = world(mk()); let r = await gp.saveReviews(ID, 'ChIJabc', AbortSignal.timeout(5000));
  const rv = seen.patches[0] && seen.patches[0].google_reviews;
  ok('reviews are saved on the client row', r === true && rv.place_id === 'ChIJabc' && rv.rating === 4.8 && rv.count === 52);
  ok('empty reviews are dropped and the text is kept', rv.reviews.length === 1 && rv.reviews[0].text === 'Great work' && rv.reviews[0].reply === 'Thanks!');
  seen = world(mk(), { reviewsDown: true }); r = await gp.saveReviews(ID, 'ChIJabc', AbortSignal.timeout(5000));
  ok('a failed reviews lookup is quiet and saves nothing', r === false && seen.patches.length === 0);
  seen = world(mk(), { noColumn: true }); r = await gp.saveReviews(ID, 'ChIJabc', AbortSignal.timeout(5000));
  ok('a missing google_reviews column is quiet too', r === false);

  finished = true;
  if (failed) { console.error(`${failed} check(s) failed`); process.exitCode = 1; } else console.log('All checks passed.');
})();
