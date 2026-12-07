// Shared rules about plans and the setup credit. Files that start with an underscore are not routes.
//
// Plans (the tier saved on each client row):
//   essentials   $147 a month, up to 4 services and 5 towns
//   all_in_one   $279 a month, up to 8 services and 10 towns
//   dominance    $497 a month, up to 12 services and 14 towns
// Every one of them includes texting, so every one of them needs a texting registration.
// 'website' is the old $79 website-only plan. It is asked for the same registration details as the
// others, so a client on it can be moved to a texting plan without going back for them.
//
// Setup discount, taken off the client's second month (their next bill on a quarterly or yearly plan):
// $50 when setup is finished within 12 hours of the setup link going out, $30 within 25 hours.
// The link goes out in the Stripe payment webhook, so the clock starts at payment.
// The $30 window is told to clients as 24 hours, with one extra hour for everyone announced when it
// closes, so the page and the texts say 24 until then but the code applies the $30 until hour 25.
const TZ = 'America/New_York';
const CREDITS = { first: 50, second: 30 };
const HOURS = { first: 12, secondPublic: 24, second: 25 };

// 12 services and 14 towns is the most the client site template builds pages for.
const MOST = { services: 12, areas: 14 };
const CAPS = {
  essentials: { services: 4, areas: 5 },
  all_in_one: { services: 8, areas: 10 },
  dominance: { services: 12, areas: 14 },
};

const tierKey = (tier) => String(tier || '').trim().toLowerCase().replace(/[\s-]+/g, '_');

// How many services and towns this client's plan holds. A plan we do not recognize gets the template's limits.
function limitsFor(tier) {
  return { ...(CAPS[tierKey(tier)] || MOST) };
}

const isWebsiteOnly = (tier) => /^website/.test(tierKey(tier));

// The date and hour in Miami for a moment in time.
function easternParts(ms) {
  const parts = {};
  for (const p of new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', hourCycle: 'h23' }).formatToParts(new Date(ms))) {
    if (p.type !== 'literal') parts[p.type] = Number(p.value);
  }
  return { y: parts.year, m: parts.month, d: parts.day, h: parts.hour % 24 };
}

// When each discount runs out for a client whose setup link went out at `paidIso`.
function creditDeadlines(paidIso) {
  const paid = new Date(paidIso).getTime();
  if (!Number.isFinite(paid)) return null;
  const at = (hours) => paid + hours * 3600000;
  return { first: at(HOURS.first), secondPublic: at(HOURS.secondPublic), second: at(HOURS.second) };
}

// The discount earned by finishing setup at `doneIso`: 50, 30 or 0.
function creditFor(paidIso, doneIso) {
  const deadlines = creditDeadlines(paidIso);
  const done = new Date(doneIso).getTime();
  if (!deadlines || !Number.isFinite(done)) return 0;
  if (done <= deadlines.first) return CREDITS.first;
  if (done <= deadlines.second) return CREDITS.second;
  return 0;
}

// Every plan owes an EIN, the old website plan included. The one exception is a sole proprietor who has none.
const noEin = (answers) => /no EIN/i.test((answers || {}).a2p_entity_type || '');
const noEinNeeded = (row, answers) => noEin(answers);

// A sole proprietor with no EIN registers under his own name, so he owes his full legal name and a real
// street address in its place.
const PO_BOX = /\b(p\.?\s*o\.?\s*box|post\s+office\s+box|pmb\s*#?\s*\d)/i;
function soleDetailsDone(answers) {
  const a = answers || {};
  const name = String(a.a2p_legal_name || [a.a2p_first_name, a.a2p_last_name].filter(Boolean).join(' ')).trim();
  const addr = String(a.a2p_address || '').trim();
  return name.split(/\s+/).length >= 2 && /\d/.test(addr) && addr.length >= 8 && !PO_BOX.test(addr);
}

// When this client finished setup: the form, the Google step and the EIN are all in. Returns '' until then.
function setupDoneAt(row, answers) {
  const google = row.google_requested_at || row.google_approved_at;
  if (!row.submitted_at || !google) return '';
  const times = [row.submitted_at, google];
  if (!noEinNeeded(row, answers)) {
    if (!row.ein_provided_at) return '';
    times.push(row.ein_provided_at);
  }
  return new Date(Math.max(...times.map((t) => new Date(t).getTime()))).toISOString();
}

module.exports = { CREDITS, HOURS, MOST, limitsFor, isWebsiteOnly, easternParts, creditDeadlines, creditFor, noEin, noEinNeeded, soleDetailsDone, setupDoneAt };
