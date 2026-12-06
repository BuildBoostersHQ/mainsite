// /api/photo — serves one approved photo to a client's website.
//
// GET /api/photo?c=<client id>&n=<file name>
//
// The client-photos bucket is private, so a client's site cannot link to it directly. This hands out
// one photo at a time, and only a photo that has been through /api/process-photos and passed its
// screening. A Google photo must also still be on the client's current list. Anything else is a 404,
// so pulling a photo off a site is as simple as marking it unsuitable.
//
// Public, because a website visitor's browser is what asks for it. The address of a photo comes from
// client.json (see /api/client-json).
const { sb, configured } = require('./_sb');
const { isGoogleName } = require('./_google-photos');

const BUCKET = 'client-photos';
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.jpe?g$/i;

const baseUrl = () => String(process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '').replace(/\/rest\/v1$/, '');
const secret = () => String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

// May this photo be shown to the public?
function approved(row, name) {
  const p = (Array.isArray(row.processed_photos) ? row.processed_photos : []).find((x) => x && x.name === name);
  if (!p || p.suitable === false || p.error) return false;
  if (!isGoogleName(name)) return true;
  const listed = ((row.google_photos && row.google_photos.photos) || []).some((g) => g.name === name);
  return listed && !p.analysis_error;
}

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'method_not_allowed' });
  const id = String((req.query && req.query.c) || '');
  const name = String((req.query && req.query.n) || '');
  const notFound = () => { res.setHeader('Cache-Control', 'no-store'); return res.status(404).json({ error: 'not_found' }); };
  if (!configured() || !ID.test(id) || !NAME.test(name)) return notFound();
  try {
    const rows = await sb(`client_onboarding?id=eq.${id}&select=processed_photos,google_photos&limit=1`);
    if (!rows.length || !approved(rows[0], name)) return notFound();
    const file = await fetch(`${baseUrl()}/storage/v1/object/${BUCKET}/${id}/processed/${name}`, {
      headers: { apikey: secret(), Authorization: `Bearer ${secret()}` },
    });
    if (!file.ok) return notFound();
    const bytes = Buffer.from(await file.arrayBuffer());
    res.setHeader('Content-Type', 'image/jpeg');
    // An hour, so a photo taken off a site is gone from every visitor within the hour.
    res.setHeader('Cache-Control', 'public, max-age=3600, s-maxage=3600');
    return res.status(200).end(bytes);
  } catch (e) {
    console.error('photo', e.hint || e.message);
    return notFound();
  }
};
module.exports.approved = approved;
