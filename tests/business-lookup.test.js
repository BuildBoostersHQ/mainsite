// Tests for the business lookup that now reads Google Maps through Outscraper: the search the "find my
// business" step uses, the phone lookup used at payment, the Census address check, and the Outscraper
// helper itself (async jobs, errors, hours). Every network call is stubbed.
const { normalizePlace, hoursLines, searchPlaces, fetchPhotos } = require('../api/_outscraper.js');
const lookup = require('../api/business-lookup.js');

let failed = 0;
let finished = false;
process.on('exit', (c) => { if (!finished && c === 0) { console.error('The tests stopped before the end.'); process.exitCode = 1; } });
const ok = (name, cond) => { console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}`); if (!cond) failed++; };
const realFetch = global.fetch;
const json = (data, status = 200) => ({ ok: status < 400, status, json: async () => data, text: async () => JSON.stringify(data) });

const SMITH = {
  place_id: 'ChIJsmith', name: 'Smith Plumbing', phone: '+1 305-555-0199', site: 'https://www.smithplumbing.com/',
  rating: 4.8, reviews: 112, full_address: '1420 SW 8th St, Miami, FL 33135, United States', city: 'Miami', business_status: 'OPERATIONAL',
  working_hours: { Monday: '8AM-5PM', Tuesday: '8AM-5PM', Wednesday: '8AM-5PM', Thursday: '8AM-5PM', Friday: '8AM-5PM', Saturday: 'Closed', Sunday: 'Closed' },
  reviews_data: [{ author_title: 'Jane Doe', review_rating: 5, review_text: 'Fast and clean.' }, { author_title: 'Bob', review_rating: 2, review_text: 'Late.' }],
};

// seen.urls is every URL asked for. `script` decides the answer to each call.
function world(script) {
  const seen = { urls: [], headers: [] };
  global.fetch = async (url, o = {}) => { url = String(url); seen.urls.push(url); seen.headers.push(o.headers || {}); return script(url, o, seen); };
  return seen;
}
const makeRes = () => { const r = { code: null, data: null, headers: {} }; r.setHeader = (k, v) => { r.headers[k] = v; }; r.status = (c) => { r.code = c; return r; }; r.json = (d) => { r.data = d; return r; }; r.end = () => r; return r; };
const get = async (query) => { const res = makeRes(); await lookup({ method: 'GET', query }, res); return res; };

(async () => {
  console.log('shaping a place:');
  const n = normalizePlace(SMITH);
  ok('name, phone, website, counts and status carry over', n.name === 'Smith Plumbing' && n.formatted_phone_number === '+1 305-555-0199' && n.website === 'https://www.smithplumbing.com/'
    && n.rating === 4.8 && n.user_ratings_total === 112 && n.business_status === 'OPERATIONAL');
  ok('the country is taken off the address and the city is kept', n.formatted_address === '1420 SW 8th St, Miami, FL 33135' && n.city_hint === 'Miami');
  ok('hours become Google-style lines', n.opening_hours.weekday_text[0] === 'Monday: 8AM-5PM' && n.opening_hours.weekday_text.length === 7);
  ok('hours also read from a string or a list', hoursLines('Monday: 9AM-5PM|Tuesday: 9AM-5PM').length === 2 && hoursLines(['Monday: 1']).length === 1 && hoursLines(null).length === 0);
  ok('a place with almost nothing does not break', normalizePlace({ name: 'X' }).rating === 0 && normalizePlace({}).opening_hours.weekday_text.length === 0);

  console.log('the search:');
  delete process.env.OUTSCRAPER_API_KEY;
  let seen = world(() => json({}));
  let res = await get({ q: 'Smith Plumbing Miami' });
  ok('no key: answers not_configured and calls nothing', res.code === 200 && res.data.found === false && res.data.reason === 'not_configured' && seen.urls.length === 0);

  process.env.OUTSCRAPER_API_KEY = 'test-outscraper-key';
  seen = world(() => json({ data: [[SMITH, { place_id: 'ChIJother', name: 'Other Co', full_address: '9 Elm St, Miami, FL 33101, USA' }]] }));
  res = await get({ q: 'Smith Plumbing Miami' });
  ok('one request returns the cards the form needs', res.code === 200 && res.data.found === true && res.data.results.length === 2 && seen.urls.length === 1);
  const card = res.data.results[0];
  ok('name, phone, address, city, website, rating and place id', card.business_name === 'Smith Plumbing' && card.business_phone === '+1 305-555-0199' && card.address === '1420 SW 8th St, Miami, FL 33135'
    && card.city === 'Miami' && card.website === 'www.smithplumbing.com' && card.rating === 4.8 && card.review_count === 112 && card.place_id === 'ChIJsmith');
  ok('weekday and weekend hours are summarised', card.weekday_hours === 'Mon-Fri 8AM-5PM' && card.weekends === 'Closed');
  ok('only 4 and 5 star reviews are kept', card.top_reviews.length === 1 && card.top_reviews[0].author === 'Jane Doe');
  ok('a place missing its phone and hours still comes back', res.data.results[1].business_name === 'Other Co' && res.data.results[1].business_phone === '' && res.data.results[1].weekday_hours === '');
  ok('asks for at most 5, in English, US, with the key in the header', /limit=5/.test(seen.urls[0]) && /query=Smith\+Plumbing\+Miami/.test(seen.urls[0]) && /region=us/.test(seen.urls[0]) && seen.headers[0]['X-API-KEY'] === 'test-outscraper-key');
  ok('the key is never put in the address', !seen.urls[0].includes('test-outscraper-key'));

  seen = world(() => json({ data: [[]] }));
  res = await get({ q: 'Nothing Here Co' });
  ok('no match: found is false, not an error', res.code === 200 && res.data.found === false && res.data.results.length === 0);
  seen = world(() => json({}));
  res = await get({ q: 'ab' });
  ok('a too-short search is refused without calling Outscraper', res.code === 400 && seen.urls.length === 0);
  seen = world(() => json({ error: 'bad key' }, 401));
  res = await get({ q: 'Smith Plumbing Miami' });
  ok('Outscraper refusing us is a 500 the form treats as no match', res.code === 500 && res.data.error === 'server_error' && !res.data.found);
  global.fetch = async () => { throw new Error('network down'); };
  res = await get({ q: 'Smith Plumbing Miami' });
  ok('a network failure is a clean 500', res.code === 500);

  console.log('a slow job:');
  let polls = 0;
  seen = world((url) => {
    if (url.includes('/requests/job-1')) { polls++; return json(polls < 2 ? { status: 'Pending' } : { status: 'Success', data: [[SMITH]] }); }
    return json({ id: 'job-1', status: 'Pending' });
  });
  const slow = await searchPlaces('Smith Plumbing', 3, { timeoutMs: 15000 });
  ok('when Outscraper takes the job in the background it is polled until done', slow.length === 1 && slow[0].name === 'Smith Plumbing' && polls === 2);
  seen = world(() => json({ id: 'job-2', status: 'Pending' }));
  let threw = false;
  try { await searchPlaces('Smith Plumbing', 3, { timeoutMs: 400 }); } catch (e) { threw = /too long/.test(e.message); }
  ok('a job that never finishes gives up at the time limit', threw);
  seen = world((url) => (url.includes('/requests/') ? json({ status: 'Error' }) : json({ id: 'job-3' })));
  threw = false;
  try { await searchPlaces('Smith Plumbing', 3, { timeoutMs: 5000 }); } catch (e) { threw = /failed/.test(e.message); }
  ok('a job that fails is reported', threw);

  console.log('photo links:');
  seen = world(() => json({ data: [[{ name: 'Smith Plumbing', photos_data: [{ photo_id: 'a', photo_url: 'https://x/a-small', photo_url_big: 'https://x/a-big' }, { photo_id: 'b', photo_url: 'https://x/b' }, { photo_id: 'c' }] }]] }));
  let ph = await fetchPhotos('ChIJsmith', { limit: 7, tag: 'by owner' });
  ok('the big link is used when there is one, photos with no link are dropped', ph.found && ph.photos.length === 2 && ph.photos[0].url === 'https://x/a-big' && ph.photos[1].url === 'https://x/b');
  ok('asks for the place by id, the photo limit and the tag', /query=ChIJsmith/.test(seen.urls[0]) && /photosLimit=7/.test(seen.urls[0]) && /tag=by\+owner/.test(seen.urls[0]));
  seen = world(() => json({ data: [[]] }));
  ph = await fetchPhotos('ChIJnone');
  ok('a place that is not found says so', ph.found === false && ph.photos.length === 0);

  console.log('the phone lookup:');
  const call = async (phone, data) => { seen = world(() => (data instanceof Error ? json({}, 500) : json({ data: [data] }))); return { biz: await lookup.lookupByPhone(phone), seen }; };
  let r = await call('(305) 555-0199', [SMITH]);
  ok('one business with that number is found', r.biz && r.biz.business_name === 'Smith Plumbing' && r.biz.place_id === 'ChIJsmith');
  ok('the number is searched in a plain form', /query=%28305%29\+555-0199/.test(r.seen.urls[0]));
  r = await call('+13055550199', [SMITH]);
  ok('a number with +1 is read the same way', !!r.biz);
  r = await call('3055550199', [{ ...SMITH, phone: '(786) 555-0100' }]);
  ok('a nearby business with a different number is not a match', r.biz === null);
  r = await call('3055550199', [SMITH, { ...SMITH, place_id: 'ChIJsmith2', name: 'Smith Plumbing Two' }]);
  ok('two businesses with the number is not a safe match', r.biz === null);
  r = await call('3055550199', [SMITH, SMITH]);
  ok('the same business listed twice still counts as one', !!r.biz);
  r = await call('3055550199', []);
  ok('no results is null', r.biz === null);
  r = await call('3055550199', new Error('x'));
  ok('Outscraper failing is null, never a throw', r.biz === null);
  seen = world(() => json({}));
  ok('a short number is not even searched', (await lookup.lookupByPhone('555-0199')) === null && seen.urls.length === 0);
  delete process.env.OUTSCRAPER_API_KEY;
  ok('no key is null with nothing called', (await lookup.lookupByPhone('3055550199')) === null && seen.urls.length === 0);
  process.env.OUTSCRAPER_API_KEY = 'test-outscraper-key';

  console.log('the address check:');
  seen = world(() => json({}));
  ok('a P.O. box is refused without asking anyone', (await lookup.checkAddress('P.O. Box 12, Miami, FL 33101')).reason === 'mailbox' && seen.urls.length === 0);
  ok('a rented mailbox (PMB) is refused', (await lookup.checkAddress('82 NE 191st St, PMB 383218, Miami, FL')).reason === 'mailbox');
  ok('too short, or no number, is refused', (await lookup.checkAddress('Miami')).reason === 'too_short' && (await lookup.checkAddress('Main Street Miami FL')).reason === 'too_short');
  seen = world(() => json({ result: { addressMatches: [{ matchedAddress: '1420 SW 8TH ST, MIAMI, FL, 33135' }] } }));
  let a = await lookup.checkAddress('1420 SW 8th St, Miami, FL 33135');
  ok('an address the Census knows passes as checked', a.ok && a.checked === true && a.matched === '1420 SW 8TH ST, MIAMI, FL, 33135' && a.formatted === '1420 SW 8th St, Miami, FL 33135');
  ok('it asks the Census geocoder, with no key', /geocoding\.geo\.census\.gov/.test(seen.urls[0]) && !/key=/.test(seen.urls[0]));
  seen = world(() => json({ result: { addressMatches: [] } }));
  a = await lookup.checkAddress('9999 Newbuild Ln, Miami, FL 33135');
  ok('an address the Census has never heard of passes unchecked, so a client is never stuck', a.ok === true && a.checked === false);
  seen = world(() => json({}, 500));
  a = await lookup.checkAddress('1420 SW 8th St, Miami, FL 33135');
  ok('the Census being down passes unchecked', a.ok === true && a.checked === false);
  global.fetch = async () => { throw new Error('network down'); };
  a = await lookup.checkAddress('1420 SW 8th St, Miami, FL 33135');
  ok('no network passes unchecked', a.ok === true && a.checked === false);
  seen = world(() => json({ result: { addressMatches: [{ matchedAddress: 'X' }] } }));
  res = await get({ address: 'P.O. Box 12, Miami, FL 33101' });
  ok('the route checks an address when asked', res.code === 200 && res.data.reason === 'mailbox');

  global.fetch = realFetch;
  finished = true;
  if (failed) { console.error(`${failed} failed`); process.exit(1); }
  console.log('All business-lookup tests passed.');
})().catch((e) => { console.error(e); process.exit(1); });
