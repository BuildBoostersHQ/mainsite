// Tests that the Google photo pull is started at each moment a client's Google place becomes known
// (payment, a linked prospect record, the "find my business" step), and that it can never break or
// hold up the payment webhook. Every network call is stubbed.
const crypto = require('crypto');

let failed = 0;
let finished = false;
process.on('exit', (c) => { if (!finished && c === 0) { console.error('The tests stopped before the end.'); process.exitCode = 1; } });
const ok = (name, cond) => { console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}`); if (!cond) failed++; };
const realFetch = global.fetch;

const whsec = 'whsec_test_secret_1234567890';
process.env.SUPABASE_URL = 'https://fake.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'sb_secret_testkey_1234567890123456';
process.env.STRIPE_WEBHOOK_SECRET = whsec;
process.env.BB_INTERNAL_SECRET = 'abcdefghijklmnopqrstuvwxyz123456';
process.env.GOOGLE_PLACES_KEY = 'test-key';
delete process.env.GHL_API_KEY;

const json = (data, status = 200) => ({ ok: status < 400, status, json: async () => data, text: async () => JSON.stringify(data) });
const PLACE = 'ChIJN1t_tDeuEmsRUsoyG83frY4';

// mode.photos: 'ok', 'throws' or 'hangs'. mode.prospect: a place id when the prospect record has one.
function world(mode = {}) {
  const seen = { kicks: [], inserted: null, patches: [] };
  global.fetch = async (url, o = {}) => {
    url = String(url);
    const method = (o.method || 'GET').toUpperCase();
    if (url.includes('/api/google-photos')) {
      seen.kicks.push({ code: JSON.parse(o.body).code, secret: o.headers['x-bb-secret'] });
      if (mode.photos === 'throws') throw new Error('boom');
      if (mode.photos === 'hangs') return new Promise((_, reject) => o.signal.addEventListener('abort', () => reject(new Error('aborted'))));
      return json({ ok: true, stored: 6 });
    }
    if (url.includes('/api/prospect-link')) return json(mode.prospect ? { ok: true, linked: true, place_id: mode.prospect } : { ok: true, linked: false });
    if (url.includes('/place/findplacefromtext/')) return json({ candidates: mode.noMatch ? [] : [{ place_id: PLACE }] });
    if (url.includes('/place/details/')) return json({ status: 'OK', result: { name: 'Smith Plumbing', place_id: PLACE, formatted_address: '1 Main St, Miami, FL 33101, USA' } });
    if (url.includes('/rest/v1/client_onboarding')) {
      if (method === 'POST') { seen.inserted = JSON.parse(o.body); return json([seen.inserted], 201); }
      if (method === 'PATCH') { seen.patches.push(JSON.parse(o.body)); return json([]); }
      return json(mode.row ? [mode.row] : []);
    }
    return json({});
  };
  return seen;
}

function pay(email) {
  const body = JSON.stringify({ type: 'checkout.session.completed', data: { object: {
    id: 'cs_test_1', customer: 'cus_1', amount_total: 57600,
    customer_details: { name: 'Dave Smith', email, phone: '+13055550199' }, metadata: { tier: 'all_in_one' },
  } } });
  const ts = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac('sha256', whsec).update(`${ts}.${body}`).digest('hex');
  return { method: 'POST', body, headers: { 'stripe-signature': `t=${ts},v1=${sig}`, host: 'buildboosters.com' } };
}
const makeRes = () => { const r = { code: null, data: null }; r.setHeader = () => {}; r.status = (c) => { r.code = c; return r; }; r.json = (d) => { r.data = d; return r; }; return r; };

(async () => {
  const webhook = require('../api/stripe-webhook');
  const awake = setTimeout(() => {}, 20000);

  console.log('at payment:');
  let seen = world(); let res = makeRes();
  await webhook(pay('a@example.com'), res);
  ok('found by phone: the pull is started for the new client', res.code === 200 && seen.kicks.length === 1 && seen.kicks[0].code === seen.inserted.code && seen.kicks[0].secret === process.env.BB_INTERNAL_SECRET);
  ok('the answer to Stripe says so', res.data.ok === true && res.data.google_prefilled === true && res.data.google_photos === 'pulled');

  seen = world({ prospect: PLACE }); res = makeRes();
  await webhook(pay('b@example.com'), res);
  ok('linked prospect record with a place id: the pull is started', res.code === 200 && res.data.prospect_linked === true && seen.kicks.length === 1);

  seen = world({ noMatch: true }); res = makeRes();
  await webhook(pay('c@example.com'), res);
  ok('no place known: nothing is started', res.code === 200 && seen.kicks.length === 0 && res.data.google_photos === 'no_place');

  seen = world({ photos: 'throws' }); res = makeRes();
  await webhook(pay('d@example.com'), res);
  ok('the pull failing never fails the payment', res.code === 200 && res.data.ok === true && !!seen.inserted);

  seen = world({ photos: 'hangs' }); res = makeRes();
  const t0 = Date.now();
  await webhook(pay('e@example.com'), res);
  const took = Date.now() - t0;
  ok(`a slow pull is left behind after a moment (${took} ms)`, res.code === 200 && res.data.google_photos === 'started' && took < 4000);

  delete process.env.GOOGLE_PLACES_KEY;
  seen = world({ prospect: PLACE }); res = makeRes();
  await webhook(pay('f@example.com'), res);
  ok('no Google key: skipped with the reason, payment fine', res.code === 200 && seen.kicks.length === 0 && res.data.google_photos === 'no_google_key');
  process.env.GOOGLE_PLACES_KEY = 'test-key';

  console.log('a linked prospect record:');
  {
    process.env.MJ_SUPABASE_URL = 'https://mj.supabase.co'; process.env.MJ_SUPABASE_KEY = 'sb_secret_mj';
    const link = require('../api/prospect-link');
    const patches = [];
    global.fetch = async (url, o = {}) => {
      url = String(url);
      if (url.startsWith('https://mj.supabase.co')) return json([{ name: 'Smith Plumbing', trade: 'plumbing', city: 'Miami', state: 'FL', google_place_url: `https://www.google.com/maps/place/?q=place_id:${PLACE}` }]);
      if ((o.method || 'GET') === 'PATCH') { patches.push(JSON.parse(o.body)); return json([]); }
      return json([{ id: 'row-1', prefill: { email: 'a@example.com' }, options: {} }]);
    };
    res = makeRes();
    await link({ method: 'POST', headers: { 'x-bb-secret': process.env.BB_INTERNAL_SECRET }, body: { code: 'abcdef1234567890abcdef1234567890', prospect_phone: '3055550199' } }, res);
    ok('the place id is taken from the Google link and saved', res.code === 200 && res.data.place_id === PLACE && patches[0].prefill.place_id === PLACE);
  }

  console.log('the "find my business" step:');
  {
    const onboarding = require('../api/onboarding');
    const row = { id: 'row-1', code: 'abcdef1234567890abcdef1234567890', tier: 'all_in_one', prefill: {}, answers: {}, photo_count: 0 };
    seen = world({ row }); res = makeRes();
    await onboarding({ method: 'POST', headers: { host: 'buildboosters.com' }, body: { code: row.code, answers: { business_name: 'Smith Plumbing', place_id: PLACE } } }, res);
    ok('picking the business starts the pull', res.code === 200 && res.data.ok && seen.kicks.length === 1 && seen.kicks[0].code === row.code);
    ok('saving it does not change photo_count', seen.patches.every((p) => !('photo_count' in p)));

    seen = world({ row: { ...row, answers: { place_id: PLACE } } }); res = makeRes();
    await onboarding({ method: 'POST', headers: { host: 'buildboosters.com' }, body: { code: row.code, answers: { business_name: 'Smith Plumbing', place_id: PLACE } } }, res);
    ok('saving the same business again starts nothing', res.code === 200 && seen.kicks.length === 0);

    seen = world({ row }); res = makeRes();
    await onboarding({ method: 'POST', headers: { host: 'buildboosters.com' }, body: { code: row.code, answers: { business_name: 'Smith Plumbing' } } }, res);
    ok('an ordinary save starts nothing', res.code === 200 && seen.kicks.length === 0);

    seen = world({ row, photos: 'throws' }); res = makeRes();
    await onboarding({ method: 'POST', headers: { host: 'buildboosters.com' }, body: { code: row.code, answers: { place_id: PLACE } } }, res);
    ok('the pull failing never fails the save', res.code === 200 && res.data.ok === true);
  }

  clearTimeout(awake);
  global.fetch = realFetch;
  finished = true;
  if (failed) { console.error(`${failed} failed`); process.exit(1); }
  console.log('All google-photos signup tests passed.');
})().catch((e) => { console.error(e); process.exit(1); });
