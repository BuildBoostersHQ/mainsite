// /api/business-lookup — searches Google Maps for a business and returns its profile data.
//
// Used by the onboarding form for organic signups who found Build Boosters through the website.
// When the form has no prefill data, it shows a "find my business" step that calls this endpoint.
//
// GET /api/business-lookup?q=Smith+Plumbing+Miami
//   Returns up to 5 matching businesses with name, address, phone, hours, rating, reviews.
// GET /api/business-lookup?address=1420+SW+8th+St+Miami+FL
//   Checks that a texting registration address is a real street address and not a mailbox.
//
// No auth required (public form calls this). Rate-limited by keeping it simple.
// Needs: OUTSCRAPER_API_KEY in Vercel for the business search. Google Maps is read through Outscraper
// (see _outscraper.js), so there is no Google key. The address check needs no key at all: it asks the
// US Census geocoder.

const { outscraperKey, searchPlaces } = require('./_outscraper');

function formatHours(periods, weekdayText) {
  if (!weekdayText || !weekdayText.length) return { weekday_hours: '', weekends: '' };

  const weekdays = weekdayText.filter(d =>
    /^(Monday|Tuesday|Wednesday|Thursday|Friday)/i.test(d)
  );
  const weekends = weekdayText.filter(d =>
    /^(Saturday|Sunday)/i.test(d)
  );

  // Try to summarize weekday hours if they're all the same
  const weekdayTimes = weekdays.map(d => d.replace(/^[A-Za-z]+:\s*/, ''));
  const uniqueWeekday = [...new Set(weekdayTimes)];
  let weekdayStr = '';
  if (uniqueWeekday.length === 1 && weekdays.length === 5) {
    weekdayStr = `Mon-Fri ${uniqueWeekday[0]}`;
  } else if (weekdays.length > 0) {
    weekdayStr = weekdays.join(', ');
  }

  const weekendTimes = weekends.map(d => d.replace(/^[A-Za-z]+:\s*/, ''));
  const uniqueWeekend = [...new Set(weekendTimes)];
  let weekendStr = '';
  if (uniqueWeekend.length === 1 && weekends.length === 2) {
    weekendStr = uniqueWeekend[0] === 'Closed' ? 'Closed' : `Sat-Sun ${uniqueWeekend[0]}`;
  } else if (weekends.length > 0) {
    weekendStr = weekends.join(', ');
  }

  return { weekday_hours: weekdayStr, weekends: weekendStr };
}

function cleanPhone(phone) {
  if (!phone) return '';
  // Keep the formatted version for display
  return phone.trim();
}

function extractCity(address) {
  if (!address) return '';
  // US addresses: "1420 SW 8th St, Miami, FL 33135, USA"
  const parts = address.split(',').map(s => s.trim());
  if (parts.length >= 3) return parts[parts.length - 3];
  if (parts.length >= 2) return parts[parts.length - 2];
  return '';
}

function cleanResult(place) {
  const hours = formatHours(
    place.opening_hours?.periods,
    place.opening_hours?.weekday_text
  );
  const topReviews = (place.reviews || [])
    .filter(r => r.rating >= 4)
    .slice(0, 5)
    .map(r => ({
      author: r.author_name || '',
      rating: r.rating,
      text: (r.text || '').slice(0, 300),
    }));

  return {
    business_name: place.name || '',
    business_phone: cleanPhone(place.formatted_phone_number),
    address: place.formatted_address || '',
    city: place.city_hint || extractCity(place.formatted_address),
    weekday_hours: hours.weekday_hours,
    weekends: hours.weekends,
    website: (place.website || '').replace(/^https?:\/\//, '').replace(/\/+$/, ''),
    rating: place.rating || 0,
    review_count: place.user_ratings_total || 0,
    place_id: place.place_id || '',
    top_reviews: topReviews,
    business_status: place.business_status || '',
  };
}

// Finds one business by its phone number. Used when someone pays without a prospect record, so
// their setup form still opens filled in. Returns null unless exactly one business on Google Maps has
// that number. Never throws: any trouble is a null, and the form is then filled in by hand.
const digits10 = (s) => String(s || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');

async function lookupByPhone(phone) {
  const d = digits10(phone);
  if (!outscraperKey() || d.length !== 10) return null;
  try {
    const places = await searchPlaces(`(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`, 3);
    // A search for a number can also return nearby businesses, so only count the ones that have it.
    const mine = [];
    for (const p of places) {
      if (digits10(p.formatted_phone_number) === d && !mine.some((m) => m.place_id === p.place_id)) mine.push(p);
    }
    if (mine.length !== 1) return null;
    return cleanResult(mine[0]);
  } catch (e) {
    console.error('business-lookup: phone lookup failed:', e.message);
    return null;
  }
}

// Checks that a texting registration address is a real street address. The carriers turn down P.O. boxes
// and rented mailboxes, so those are refused by pattern first. Then the US Census geocoder, which is
// free and needs no key, is asked whether the street address exists.
// Returns { ok, formatted, checked, reason }. When the geocoder is slow, down or has never heard of the
// address (new streets are missing from it), the address passes unchecked so a client is never stuck on
// this step.
const MAILBOX = /\b(p\.?\s*o\.?\s*box|post\s+office\s+box|pmb|private\s+mail\s*box|mail\s*stop)\b/i;

async function checkAddress(address) {
  const text = String(address || '').trim().slice(0, 300);
  if (text.length < 8 || !/\d/.test(text)) return { ok: false, reason: 'too_short' };
  if (MAILBOX.test(text)) return { ok: false, reason: 'mailbox' };
  try {
    const url = 'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress'
      + `?address=${encodeURIComponent(text)}&benchmark=Public_AR_Current&format=json`;
    const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
    const data = res.ok ? await res.json() : null;
    const hit = data && data.result && Array.isArray(data.result.addressMatches) ? data.result.addressMatches[0] : null;
    if (!hit || !hit.matchedAddress) return { ok: true, checked: false, formatted: text };
    return { ok: true, checked: true, formatted: text, matched: String(hit.matchedAddress) };
  } catch (e) {
    return { ok: true, checked: false, formatted: text };
  }
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  // CORS for the form page
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'method_not_allowed' });

  // GET /api/business-lookup?address=... checks a texting registration address.
  if (req.query && req.query.address !== undefined) {
    return res.status(200).json(await checkAddress(req.query.address));
  }

  if (!outscraperKey()) {
    return res.status(200).json({ found: false, results: [], reason: 'not_configured' });
  }

  const q = String(req.query?.q || '').trim().slice(0, 150);
  if (!q || q.length < 3) {
    return res.status(400).json({ error: 'bad_request', reason: 'q must be at least 3 characters' });
  }

  try {
    // One search returns everything the form needs: name, address, phone, hours, website, rating.
    const places = await searchPlaces(q, 5);
    if (places.length === 0) {
      return res.status(200).json({ found: false, results: [] });
    }
    return res.status(200).json({ found: true, results: places.map(cleanResult) });
  } catch (e) {
    console.error('business-lookup', e.message);
    // The form treats this like "not found" and lets the client type their details in.
    return res.status(500).json({ error: 'server_error', reason: e.message || 'unknown' });
  }
};
module.exports.lookupByPhone = lookupByPhone;
module.exports.checkAddress = checkAddress;
