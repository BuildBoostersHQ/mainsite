// /api/client-logo — the logo a client adds on their setup page (/start/<code>).
//
// GET  /api/client-logo?code=...                  → the logo image itself, or 404 when there is none
// POST /api/client-logo  { code, logo: <base64> } → saves it, replacing any earlier one
// POST /api/client-logo  { code, remove: true }   → takes it off
//
// Like /api/onboarding, the client is looked up by the private code in their link. PNG, JPG and WebP
// only, up to 2 MB, and the file is kept exactly as sent so a see-through PNG stays see-through.
// It is saved in the private client-photos bucket (see ./_logo.js for where it goes from there).
//
// When the client's site is already built, the logo is also put on the site right away: the file
// goes into their repo and brand.logo in their client.json is changed, nothing else. A site that is
// not built yet picks the logo up when /api/build-site runs.
//
// Needs the two Supabase variables. Putting the logo on a built site also needs GITHUB_TOKEN.
const { sb, configured } = require('./_sb');
const { readUpload, downloadLogo, storeLogo, removeLogo, updateBuiltSite, REPO } = require('./_logo');
const { sendAlert } = require('./alert');

const CODE = /^[A-Za-z0-9_-]{12,64}$/;
const HOOK = /^https:\/\/api\.vercel\.com\/v1\/integrations\/deploy\/[A-Za-z0-9_\/-]+$/;

const ghHeaders = () => ({
  Authorization: `token ${process.env.GITHUB_TOKEN}`,
  Accept: 'application/vnd.github.v3+json',
  'Content-Type': 'application/json',
  'X-GitHub-Api-Version': '2022-11-28',
});

// Returns 'updated', 'unchanged', 'failed', or 'not_built' when there is no finished site yet.
async function updateSite(row, logo) {
  if (!row.site_created_at || !REPO.test(String(row.site_repo || '')) || !process.env.GITHUB_TOKEN) return 'not_built';
  const business = String({ ...(row.prefill || {}), ...(row.answers || {}) }.business_name || row.code.slice(0, 8));
  try {
    const result = await updateBuiltSite(row.site_repo, logo, ghHeaders());
    if (!result.changed) return 'unchanged';
    if (HOOK.test(String(row.site_deploy_hook || ''))) await fetch(row.site_deploy_hook, { method: 'POST', body: '{}' }).catch(() => {});
    await sendAlert(logo ? 'Logo added' : 'Logo removed', logo
      ? `${business} added a logo on their setup page. It is on their site now, so take a look at how it sits in the header.`
      : `${business} took their logo off on their setup page. Their site is back to their name in the header.`).catch(() => {});
    return 'updated';
  } catch (e) {
    console.error('client-logo: site update failed:', e.message);
    await sendAlert('Logo not on site', `${business} changed their logo on their setup page, and it did not reach their site. Rebuild the site or add it by hand.`).catch(() => {});
    return 'failed';
  }
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  if (!configured()) return res.status(500).json({ error: 'not_configured' });
  try {
    if (req.method === 'GET') {
      const code = String((req.query && req.query.code) || '');
      if (!CODE.test(code)) return res.status(404).json({ error: 'not_found' });
      const rows = await sb(`client_onboarding?code=eq.${encodeURIComponent(code)}&select=id&limit=1`);
      if (!rows.length) return res.status(404).json({ error: 'not_found' });
      const logo = await downloadLogo(rows[0].id);
      if (!logo) return res.status(404).json({ error: 'no_logo' });
      res.setHeader('Content-Type', logo.mime);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Disposition', `inline; filename="logo.${logo.ext}"`);
      return res.status(200).send(logo.bytes);
    }
    if (req.method === 'POST') {
      let body = req.body;
      if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = null; } }
      if (!body || !CODE.test(String(body.code || ''))) return res.status(404).json({ error: 'not_found' });
      const rows = await sb(`client_onboarding?code=eq.${encodeURIComponent(body.code)}&select=id,code,prefill,answers,site_repo,site_created_at,site_deploy_hook&limit=1`);
      const row = rows[0];
      if (!row) return res.status(404).json({ error: 'not_found' });

      if (body.remove === true) {
        await removeLogo(row.id);
        return res.status(200).json({ ok: true, logo: false, site: await updateSite(row, null) });
      }
      const logo = readUpload(body.logo);
      await storeLogo(row.id, logo);
      return res.status(200).json({ ok: true, logo: true, type: logo.ext, site: await updateSite(row, logo) });
    }
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ error: 'method_not_allowed' });
  } catch (err) {
    if (err.status === 400) return res.status(400).json({ error: err.code });
    console.error('client-logo', err.message);
    return res.status(500).json({ error: 'server_error', reason: err.hint || 'unknown' });
  }
};
