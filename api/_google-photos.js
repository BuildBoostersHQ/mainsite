// Pulls a client's own Google profile photos, so a new site has real photos before the client sends any.
// Files that start with an underscore are not routes. The route for this is /api/google-photos.
//
// How it fits the photo pipeline:
//   - Photos are saved in the private client-photos bucket, in the client's own folder, beside the ones
//     they upload. /api/process-photos picks them up from there and screens them like any other photo.
//   - A Google photo's file name starts with "google-". That prefix is how every other part of the
//     system tells a Google photo from one the client sent.
//   - Who posted each photo (Google's attribution) and the order they were ranked in are saved on the
//     client's row in google_photos. Photos the business posted itself come first, and customer photos
//     only fill the gap.
//   - photo_count and photos_last_at are never touched, so the photo reminders keep asking for job photos.
//   - It runs once per client and Google place. google_photos_pulled_at marks it done, and
//     google_photos_started_at stops two runs at once.
//
// Needs OUTSCRAPER_API_KEY. The photo links come from Outscraper (see _outscraper.js), which reads Google
// Maps for us, so there is no Google key. Without it, every entry point skips with the reason
// no_outscraper_key.
const crypto = require('crypto');
const { sb } = require('./_sb');
const { outscraperKey, fetchPhotos, fetchReviews } = require('./_outscraper');

const TABLE = 'client_onboarding';
const BUCKET = 'client-photos';
const PREFIX = 'google-';
const MAX_GOOGLE_PHOTOS = 10;
const MAX_PHOTO_BYTES = 3000000;  // the same limit as a photo the client uploads
const MIN_WIDTH = 600;            // anything narrower is too small to put on a website
const MAX_ATTEMPTS = 3;           // after this many failed tries the client is left alone
const STALE_MS = 15 * 60000;      // a run that started this long ago and never finished is treated as dead
// The site shows a client's own photos first. Google photos only top it up to this many, so every photo
// the client sends pushes one Google photo off, and at this many of their own there are none left.
const SITE_PHOTO_TARGET = 8;

const baseUrl = () => String(process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '').replace(/\/rest\/v1$/, '');
const secret = () => String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
const storageHeaders = () => ({ apikey: secret(), Authorization: `Bearer ${secret()}` });

const isGoogleName = (name) => String(name || '').startsWith(PREFIX);
const answersOf = (row) => ({ ...((row && row.prefill) || {}), ...((row && row.answers) || {}) });
const placeIdOf = (row) => String(answersOf(row).place_id || '').trim();

// The place id inside a Google Maps link, when the link carries one. Prospect records keep the link.
function placeIdFromUrl(url) {
  const m = /(?:place_id[:=]|query_place_id=|placeid=)([A-Za-z0-9_-]{20,255})/.exec(String(url || ''));
  return m ? m[1] : '';
}

// The name of whoever posted a photo, from Google's attribution link.
function uploaderName(photo) {
  const html = String(((photo && photo.html_attributions) || [])[0] || '');
  return html.replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .trim().slice(0, 120);
}

// A name boiled down for comparing: "Smith Plumbing, LLC" and "smith plumbing" are the same business.
function plainName(s) {
  return String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(llc|inc|incorporated|corp|corporation|co|company|ltd|the)\b/g, ' ')
    .replace(/\s+/g, '');
}

function postedByBusiness(uploader, businessNames) {
  const u = plainName(uploader);
  if (u.length < 4) return false;
  return businessNames.some((n) => {
    const b = plainName(n);
    if (b.length < 4) return false;
    return u === b || (Math.min(u.length, b.length) >= 6 && (u.includes(b) || b.includes(u)));
  });
}

// Puts the photos the business posted itself first and keeps Google's order inside each group.
// Returns at most 10, each with who posted it.
function rankPhotos(photos, businessNames) {
  const names = (Array.isArray(businessNames) ? businessNames : [businessNames]).filter(Boolean);
  const usable = (Array.isArray(photos) ? photos : [])
    .filter((p) => p && p.photo_reference && !(p.width && p.width < MIN_WIDTH))
    .map((p) => {
      const attribution = uploaderName(p);
      // Outscraper can tell us a photo is the business's own; Google's attribution name is the fallback.
      return { reference: p.photo_reference, width: p.width || 0, height: p.height || 0, attribution, by_owner: p.by_owner === true || postedByBusiness(attribution, names) };
    });
  return [...usable.filter((p) => p.by_owner), ...usable.filter((p) => !p.by_owner)].slice(0, MAX_GOOGLE_PHOTOS);
}

const isJpeg = (bytes) => bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;

// The place's name and its photo links, from Outscraper. Two requests run side by side: all the photos, and
// only the ones the business posted itself, so those can go first. The second is a bonus: if it fails, the
// photos are still used and just are not marked. A failure of the first throws, so the hourly check retries.
// Each photo comes back in the shape rankPhotos reads; the link stands in for Google's photo reference.
async function fetchPlace(placeId, signal) {
  const [all, owner] = await Promise.all([
    fetchPhotos(placeId, { limit: 30, signal }),
    fetchPhotos(placeId, { limit: 12, tag: 'by owner', signal }).catch(() => null),
  ]);
  if (!all.found) return { name: '', photos: [], gone: true };
  const ownerIds = new Set(((owner && owner.photos) || []).map((p) => p.id));
  const seen = new Set();
  const photos = [...((owner && owner.photos) || []), ...all.photos]
    .filter((p) => p.url && !seen.has(p.id) && seen.add(p.id))
    .map((p) => ({ photo_reference: p.url, by_owner: ownerIds.has(p.id), html_attributions: [] }));
  return { name: all.name || '', photos };
}

// Photo links must point at Google's own image hosts and nowhere else, since they come from a third party.
function isGoogleImageUrl(ref) {
  try {
    const u = new URL(String(ref));
    return u.protocol === 'https:' && /(^|\.)(googleusercontent\.com|ggpht\.com)$/i.test(u.hostname);
  } catch (e) { return false; }
}

// Downloads one photo from Google. Returns null for anything that is not a JPEG of a sensible size.
async function downloadGooglePhoto(reference, signal) {
  if (!isGoogleImageUrl(reference)) return null;
  const res = await fetch(String(reference), { signal });
  if (!res.ok) return null;
  const bytes = Buffer.from(await res.arrayBuffer());
  return isJpeg(bytes) && bytes.length <= MAX_PHOTO_BYTES ? bytes : null;
}

async function storeGooglePhoto(clientId, name, bytes, signal) {
  const res = await fetch(`${baseUrl()}/storage/v1/object/${BUCKET}/${clientId}/${name}`, {
    method: 'POST', body: bytes, signal,
    // Writing over the same name means a second try never leaves two copies of a photo.
    headers: { ...storageHeaders(), 'Content-Type': 'image/jpeg', 'x-upsert': 'true' },
  });
  return res.ok;
}

async function removeStored(clientId, names) {
  for (const name of names) {
    for (const path of [`${clientId}/${name}`, `${clientId}/processed/${name}`]) {
      try { await fetch(`${baseUrl()}/storage/v1/object/${BUCKET}/${path}`, { method: 'DELETE', headers: storageHeaders() }); } catch (e) { /* a leftover file is never shown */ }
    }
  }
}

const patchRow = (id, fields) => sb(`${TABLE}?id=eq.${id}`, { method: 'PATCH', body: JSON.stringify(fields) });

// Does this client still need a pull? True when a place is known and its photos have not been pulled.
function needsPull(row) {
  const placeId = placeIdOf(row);
  if (!placeId) return false;
  if (!row.google_photos_pulled_at) return true;
  return String((row.google_photos || {}).place_id || '') !== placeId;
}

// Pulls the photos for one client. Never throws: returns { ok, stored } or { ok: false, reason }.
//   budgetMs      how long it may take. A run that goes over is dropped and tried again by the hourly check.
//   findByPhone   when no place is known, look the business up by its phone number first.
async function pullGooglePhotos(row, opts = {}) {
  if (!outscraperKey()) return { ok: false, skipped: true, reason: 'no_outscraper_key' };
  if (!row || !row.id) return { ok: false, skipped: true, reason: 'no_client' };
  const signal = AbortSignal.timeout(opts.budgetMs || 60000);
  const a = answersOf(row);
  let placeId = placeIdOf(row);
  const prev = row.google_photos || {};
  const pulledPlace = row.google_photos_pulled_at ? String(prev.place_id || '') : null;
  if (pulledPlace !== null && (pulledPlace === placeId || !placeId)) return { ok: true, skipped: true, reason: 'already_pulled' };
  if (!placeId && !(opts.findByPhone && String(a.business_phone || '').replace(/\D/g, '').length >= 10)) {
    return { ok: false, skipped: true, reason: 'no_place_id' };
  }

  // Claim the work first, so two calls at the same moment cannot both pull. The filter only matches
  // while the row is still in the state this call read it in.
  const now = Date.now();
  let claimed = false;
  try {
    const state = pulledPlace === null ? 'google_photos_pulled_at=is.null' : `google_photos->>place_id=eq.${encodeURIComponent(pulledPlace)}`;
    const stale = encodeURIComponent(new Date(now - STALE_MS).toISOString());
    const got = await sb(`${TABLE}?id=eq.${row.id}&${state}&or=(google_photos_started_at.is.null,google_photos_started_at.lt.${stale})`, {
      method: 'PATCH', body: JSON.stringify({ google_photos_started_at: new Date(now).toISOString() }),
    });
    if (!got.length) return { ok: false, skipped: true, reason: 'already_running_or_done' };
    claimed = true;

    let prefillPatch = null;
    if (!placeId) {
      const { lookupByPhone } = require('./business-lookup');
      const biz = await lookupByPhone(a.business_phone);
      placeId = (biz && biz.place_id) || '';
      if (!placeId) {
        await patchRow(row.id, { google_photos_started_at: null, google_photos_pulled_at: new Date().toISOString(), google_photos: { place_id: '', reason: 'no_place_found', photos: [] } });
        return { ok: true, stored: 0, reason: 'no_place_found' };
      }
      prefillPatch = { ...(row.prefill || {}), place_id: placeId };
    }

    const place = await fetchPlace(placeId, signal);
    const ranked = rankPhotos(place.photos, [a.business_name, place.name]);
    const tag = crypto.createHash('sha1').update(placeId).digest('hex').slice(0, 6);
    const saved = (await Promise.all(ranked.map(async (p, i) => {
      const name = `${PREFIX}${tag}-${String(i + 1).padStart(2, '0')}.jpg`;
      try {
        const bytes = await downloadGooglePhoto(p.reference, signal);
        if (!bytes || !(await storeGooglePhoto(row.id, name, bytes, signal))) return null;
        return { name, attribution: p.attribution, by_owner: p.by_owner, width: p.width, height: p.height };
      } catch (e) { return null; }
    }))).filter(Boolean);
    if (signal.aborted) throw new Error('ran out of time');
    if (ranked.length && !saved.length) throw new Error('none of the photos could be saved');

    const done = new Date().toISOString();
    const manifest = {
      place_id: placeId, pulled_at: done, photos: saved,
      from_business: saved.filter((p) => p.by_owner).length,
      from_customers: saved.filter((p) => !p.by_owner).length,
      ...(saved.length ? {} : { reason: place.gone ? 'place_not_found' : 'no_photos' }),
    };
    const fields = { google_photos: manifest, google_photos_pulled_at: done, google_photos_started_at: null };
    if (prefillPatch) fields.prefill = prefillPatch;
    // The client picked a different business than the one pulled before: drop the old place's photos.
    const old = (prev.photos || []).map((p) => p.name).filter((n) => isGoogleName(n) && !saved.some((s) => s.name === n));
    if (old.length && Array.isArray(row.processed_photos)) fields.processed_photos = row.processed_photos.filter((p) => !old.includes(p.name));
    await patchRow(row.id, fields);
    if (old.length) await removeStored(row.id, old);
    await saveReviews(row.id, placeId, signal);
    return { ok: true, stored: saved.length, from_business: manifest.from_business, from_customers: manifest.from_customers, reason: manifest.reason };
  } catch (e) {
    console.error('google-photos:', e.hint || e.message);
    if (!claimed) return { ok: false, reason: e.hint || e.message };
    // Let go of the claim so the hourly check can try again, and give up after a few tries.
    try {
      const attempts = (prev.attempt_place === placeId ? Number(prev.attempts || 0) : 0) + 1;
      const note = { attempts, attempt_place: placeId, last_error: String(e.message || '').slice(0, 200) };
      if (attempts >= MAX_ATTEMPTS) {
        await patchRow(row.id, { google_photos_started_at: null, google_photos_pulled_at: new Date().toISOString(), google_photos: { place_id: placeId, photos: [], reason: 'gave_up', ...note } });
      } else {
        await patchRow(row.id, { google_photos_started_at: null, google_photos: { ...prev, ...note } });
      }
    } catch (e2) { console.error('google-photos: could not release:', e2.message); }
    return { ok: false, reason: e.message };
  }
}

// Saves the place's newest reviews on the client's row. They are kept for us and never shown to the client.
// Never throws: a missing google_reviews column or a failed lookup must not undo the photos.
async function saveReviews(clientId, placeId, signal) {
  try {
    const r = await fetchReviews(placeId, { limit: 30, signal });
    if (!r.found) return false;
    await patchRow(clientId, { google_reviews: { place_id: placeId, pulled_at: new Date().toISOString(), rating: r.rating, count: r.count, reviews: r.reviews } });
    return true;
  } catch (e) {
    console.error('google-photos: reviews not saved:', e.hint || e.message);
    return false;
  }
}

const originOf = (req) => {
  const host = (req && req.headers && req.headers.host) || 'buildboosters.com';
  return `${host.includes('localhost') ? 'http' : 'https'}://${host}`;
};

// Asks /api/google-photos to pull for one client and waits only a moment for it. Used where the caller
// must not be held up (the payment webhook, the setup form). The pull runs in its own function, and
// whatever does not get done is picked up by the hourly check. Never throws.
async function kickGooglePhotos(req, code, waitMs = 2500) {
  if (!outscraperKey()) return { kicked: false, reason: 'no_outscraper_key' };
  const key = String(process.env.BB_INTERNAL_SECRET || '').trim();
  if (!key) return { kicked: false, reason: 'no_internal_secret' };
  try {
    const res = await fetch(`${originOf(req)}/api/google-photos`, {
      method: 'POST',
      headers: { 'x-bb-secret': key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
      signal: AbortSignal.timeout(waitMs),
    });
    const data = await res.json().catch(() => ({}));
    return { kicked: true, finished: true, stored: data.stored || 0, reason: data.reason };
  } catch (e) {
    return { kicked: true, finished: false };
  }
}

// Sends a client's unscreened photos through /api/process-photos and waits up to waitMs for it.
async function runScreening(req, code, waitMs) {
  const key = String(process.env.BB_INTERNAL_SECRET || '').trim();
  if (!key) return false;
  try {
    const res = await fetch(`${originOf(req)}/api/process-photos`, {
      method: 'POST',
      headers: { 'x-bb-secret': key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
      signal: AbortSignal.timeout(waitMs),
    });
    return res.ok;
  } catch (e) { return false; }
}

// Run by /api/build-site just before it writes client.json: pull the Google photos if that has not
// happened yet, screen whatever is waiting, and hand back the freshest copy of the client's row.
// Never throws and never stops a build: on any trouble the row comes back as it was.
async function preparePhotos(req, row, opts = {}) {
  try {
    const pull = await pullGooglePhotos(row, { budgetMs: opts.pullMs || 25000, findByPhone: true });
    const screen = !!String(process.env.ANTHROPIC_API_KEY || '').trim();
    if (!screen && pull.skipped) return row;  // nothing was pulled and nothing can be screened
    if (screen) await runScreening(req, row.code, opts.screenMs || 120000);
    const fresh = await sb(`${TABLE}?code=eq.${encodeURIComponent(row.code)}&select=*&limit=1`);
    return (fresh[0] && fresh[0].id === row.id) ? fresh[0] : row;
  } catch (e) {
    console.error('google-photos: prepare failed:', e.hint || e.message);
    return row;
  }
}

// The hourly catch-up, run from /api/form-check: any client with a known place and no pull yet.
// A few per run, so one slow hour never holds up the reminders.
async function catchUpGooglePhotos(rows, opts = {}) {
  const out = [];
  if (!outscraperKey()) return { skipped: 'no_outscraper_key', pulled: out };
  const due = (rows || []).filter(needsPull).slice(0, opts.limit || 5);
  for (const r of due) {
    const result = await pullGooglePhotos(r, { budgetMs: opts.budgetMs || 40000 });
    out.push({ client: answersOf(r).business_name || String(r.code || '').slice(0, 8), ok: !!result.ok, stored: result.stored || 0, reason: result.reason });
    if (result.ok && result.stored && opts.req) await runScreening(opts.req, r.code, 1500);
  }
  return { pulled: out };
}

// Which photos go on the site, in order. The client's own always come first. Google photos fill in
// only while the client has fewer than SITE_PHOTO_TARGET of their own, in the order they were ranked,
// and only once the screening has really looked at them. Returns [{ name, alt, google }].
function sitePhotos(row) {
  const processed = (Array.isArray(row && row.processed_photos) ? row.processed_photos : [])
    .filter((p) => p && p.name && p.suitable !== false && !p.error);
  const own = processed.filter((p) => !isGoogleName(p.name));
  const manifest = (row && row.google_photos && Array.isArray(row.google_photos.photos)) ? row.google_photos.photos : [];
  const byName = new Map(processed.filter((p) => isGoogleName(p.name) && !p.analysis_error).map((p) => [p.name, p]));
  const google = manifest.map((m) => byName.get(m.name)).filter(Boolean).slice(0, Math.max(0, SITE_PHOTO_TARGET - own.length));
  return [...own, ...google].map((p) => ({ name: p.name, alt: p.alt || '', google: isGoogleName(p.name) }));
}

module.exports = {
  PREFIX, MAX_GOOGLE_PHOTOS, SITE_PHOTO_TARGET,
  isGoogleName, placeIdOf, placeIdFromUrl, uploaderName, postedByBusiness, rankPhotos, needsPull,
  pullGooglePhotos, saveReviews, kickGooglePhotos, preparePhotos, catchUpGooglePhotos, sitePhotos,
};
