// Outscraper client: where business and photo data from Google Maps comes from.
// Files that start with an underscore are not routes.
//
// Outscraper reads Google Maps for us, so there is no Google key. It is the same service and the same
// OUTSCRAPER_API_KEY the maddiejolie.com dashboard uses for prospect pulls.
//
//   searchPlaces(query, limit)   Maps search, one call. Used for "find my business" and phone lookups.
//   fetchPhotos(place, opts)     Photo links for one place (a place id works as the query).
//
// Without OUTSCRAPER_API_KEY every caller skips quietly and the forms fall back to typing by hand.
//
// Cost: Outscraper counts one record per business returned and one per photo, and gives the first 500 of
// each free every month. A search asks for at most 5 businesses.
const BASE = 'https://api.app.outscraper.com';
const POLL_MS = 1500;

const outscraperKey = () => String(process.env.OUTSCRAPER_API_KEY || '').trim();

const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
// Outscraper answers with one list per query. We only ever send one query, but flatten anyway.
const flatten = (d) => (Array.isArray(d) ? d.flat(2) : []).filter(isObj);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One request. Waits for an answer: when Outscraper takes the job in the background it hands back an id
// instead of data, and this polls that id until the time limit. Throws on any failure.
async function call(path, params, opts = {}) {
  const key = outscraperKey();
  if (!key) throw new Error('Outscraper key not set');
  const signal = opts.signal || AbortSignal.timeout(opts.timeoutMs || 25000);
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    qs.set(k, String(v));
  }
  const headers = { 'X-API-KEY': key };
  const res = await fetch(`${BASE}${path}?${qs}`, { headers, signal });
  if (!res.ok) throw new Error(`Outscraper ${res.status}`);
  let body = await res.json();
  if (body && body.id && !body.data) {
    for (;;) {
      if (signal.aborted) throw new Error('Outscraper took too long');
      await sleep(POLL_MS);
      const poll = await fetch(`${BASE}/requests/${encodeURIComponent(body.id)}`, { headers, signal });
      if (!poll.ok) throw new Error(`Outscraper ${poll.status}`);
      body = await poll.json();
      if (body.status === 'Error') throw new Error('Outscraper job failed');
      if (body.status === 'Success' && body.data) break;
    }
  }
  return (body && body.data) || [];
}

// Hours come back as { Monday: '9AM-5PM', ... }. The rest of the code expects Google's lines
// ("Monday: 9AM-5PM"), so turn them into that.
function hoursLines(wh) {
  if (!wh) return [];
  if (typeof wh === 'string') return wh.split('|').map((s) => s.trim()).filter(Boolean);
  if (Array.isArray(wh)) return wh.map(String);
  if (isObj(wh)) {
    return Object.entries(wh).map(([day, t]) => `${day}: ${Array.isArray(t) ? t.join(', ') : String(t)}`);
  }
  return [];
}

// Shapes one Outscraper place like a Google Places result, so the rest of the code did not have to change.
function normalizePlace(p) {
  const reviews = (Array.isArray(p.reviews_data) ? p.reviews_data : []).map((r) => ({
    author_name: r.author_title || '', rating: Number(r.review_rating) || 0, text: r.review_text || '',
  }));
  return {
    name: p.name || '',
    place_id: p.place_id || '',
    formatted_address: String(p.full_address || '').replace(/,\s*(USA|United States)$/i, ''),
    city_hint: p.city || '',
    formatted_phone_number: p.phone || '',
    opening_hours: { weekday_text: hoursLines(p.working_hours) },
    website: p.site || '',
    rating: Number(p.rating) || 0,
    user_ratings_total: Number(p.reviews) || 0,
    business_status: p.business_status || '',
    reviews,
  };
}

async function searchPlaces(query, limit = 5, opts = {}) {
  const data = await call('/maps/search-v3', {
    query, limit, async: 'false', language: 'en', region: 'us', dropDuplicates: 'true',
  }, opts);
  return flatten(data).map(normalizePlace).filter((p) => p.place_id || p.name);
}

// Photo links for one place. Returns { found, name, photos: [{ id, url }] }.
// opts.tag narrows the photos (for example the ones the business posted itself).
async function fetchPhotos(place, opts = {}) {
  const data = await call('/maps/photos-v3', {
    query: place, photosLimit: opts.limit || 20, limit: 1, tag: opts.tag, async: 'false', language: 'en', region: 'us',
  }, opts);
  const hit = flatten(data)[0];
  if (!hit) return { found: false, name: '', photos: [] };
  const photos = (Array.isArray(hit.photos_data) ? hit.photos_data : [])
    .map((p) => ({ id: String(p.photo_id || p.photo_url_big || p.photo_url || ''), url: String(p.photo_url_big || p.photo_url || '') }))
    .filter((p) => p.url);
  return { found: true, name: hit.name || '', photos };
}

// The newest Google reviews for one place, kept in the database only. Returns { found, rating, count, reviews }.
// Field names follow Outscraper's reviews service; anything missing comes back empty rather than failing.
async function fetchReviews(place, opts = {}) {
  const data = await call('/maps/reviews-v3', {
    query: place, reviewsLimit: opts.limit || 30, limit: 1, sort: 'newest', async: 'false', language: 'en', region: 'us',
  }, opts);
  const hit = flatten(data)[0];
  if (!hit) return { found: false, rating: 0, count: 0, reviews: [] };
  const reviews = (Array.isArray(hit.reviews_data) ? hit.reviews_data : []).map((r) => ({
    id: String(r.review_id || ''),
    author: String(r.author_title || '').slice(0, 120),
    rating: Number(r.review_rating) || 0,
    text: String(r.review_text || '').slice(0, 2000),
    at: String(r.review_datetime_utc || ''),
    reply: String(r.owner_answer || '').slice(0, 2000),
  })).filter((r) => r.rating || r.text);
  return { found: true, rating: Number(hit.rating) || 0, count: Number(hit.reviews) || 0, reviews };
}

module.exports = { outscraperKey, searchPlaces, fetchPhotos, fetchReviews, normalizePlace, hoursLines };
