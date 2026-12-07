// /api/google-photos — pulls one client's Google profile photos into their photo folder.
//
// POST with { "code": "..." } and the x-bb-secret header. Internal only.
//
// Called by the payment webhook and the setup form the moment a client's Google place is known.
// Those callers do not wait for it, and the hourly /api/form-check picks up anyone it missed.
// It is safe to call again and again: a client whose photos are already pulled is skipped.
// All of the work is in _google-photos.js.
//
// Needs: BB_INTERNAL_SECRET, OUTSCRAPER_API_KEY, plus the two Supabase variables.
const { sb, allowed, configured } = require('./_sb');
const { pullGooglePhotos } = require('./_google-photos');
const { outscraperKey } = require('./_outscraper');

const CODE = /^[A-Za-z0-9_-]{12,64}$/;

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });
  if (!configured() || !process.env.BB_INTERNAL_SECRET) return res.status(500).json({ error: 'not_configured' });
  if (!allowed(req)) return res.status(401).json({ error: 'unauthorized' });
  if (!outscraperKey()) return res.status(200).json({ ok: false, skipped: true, reason: 'no_outscraper_key' });

  const code = String((req.body && req.body.code) || '').trim();
  if (!CODE.test(code)) return res.status(400).json({ error: 'code_required' });

  try {
    const rows = await sb(`client_onboarding?code=eq.${encodeURIComponent(code)}&select=*&limit=1`);
    if (!rows.length) return res.status(404).json({ error: 'not_found' });
    const result = await pullGooglePhotos(rows[0], { budgetMs: 50000 });

    // Start the screening now so the photos are ready by the time the site is built. Not waited on.
    if (result.ok && result.stored && String(process.env.ANTHROPIC_API_KEY || '').trim()) {
      const host = (req.headers && req.headers.host) || 'buildboosters.com';
      await fetch(`${host.includes('localhost') ? 'http' : 'https'}://${host}/api/process-photos`, {
        method: 'POST',
        headers: { 'x-bb-secret': process.env.BB_INTERNAL_SECRET, 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
        signal: AbortSignal.timeout(1500),
      }).catch(() => {});
    }
    return res.status(200).json(result);
  } catch (e) {
    console.error('google-photos', e.message);
    return res.status(500).json({ error: 'server_error', reason: e.hint || 'unknown' });
  }
};
