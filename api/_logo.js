// Shared by client-logo, build-site, client-json and review-card. Files that start with an underscore are not routes.
//
// A client's logo is one file in the private client-photos bucket, at {row id}/logo/logo.png (or .jpg, .webp).
// The bucket is private, so nothing links to it. The two places a logo shows get the file itself:
//   - the client's website: the file is committed into their repo at public/client/logo-<8 hex>.<ext>
//     and brand.logo in client.json is set to /client/logo-<8 hex>.<ext>
//   - the printed review cards: the file is written into the card page as a data: address
// The storage folder is the one record of whether a client has a logo. There is no database column.
const crypto = require('crypto');

const BUCKET = 'client-photos';
const MAX_LOGO_BYTES = 2 * 1024 * 1024;
const TYPES = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };
const STORED = /^logo\.(png|jpg|webp)$/;
const REPO_FILE = /^logo-[0-9a-f]{8}\.(png|jpg|webp)$/;
const SITE_PATH = /^\/client\/logo-[0-9a-f]{8}\.(png|jpg|webp)$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REPO = /^BuildBoostersHQ\/[A-Za-z0-9._-]{1,100}$/;

const baseUrl = () => String(process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '').replace(/\/rest\/v1$/, '');
const secret = () => String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
const storageHeaders = () => ({ apikey: secret(), Authorization: `Bearer ${secret()}` });

// What kind of image the bytes really are, whatever the file was called. PNG, JPEG and WebP only.
// An SVG matches none of these, which is the point: an SVG can carry a script.
function sniff(bytes) {
  if (!bytes || bytes.length < 16) return null;
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => bytes[i] === b);
  if (png) return { ext: 'png', mime: TYPES.png };
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { ext: 'jpg', mime: TYPES.jpg };
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return { ext: 'webp', mime: TYPES.webp };
  return null;
}

function bad(code) { const e = new Error(code); e.status = 400; e.code = code; return e; }

// Turns what the page sent into bytes, or throws logo_invalid or logo_too_big.
function readUpload(base64) {
  if (typeof base64 !== 'string' || !base64) throw bad('logo_invalid');
  // Four base64 characters hold three bytes, so this turns a far too large upload away before decoding it.
  if (base64.length > MAX_LOGO_BYTES * 1.4) throw bad('logo_too_big');
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length > MAX_LOGO_BYTES) throw bad('logo_too_big');
  const kind = sniff(bytes);
  if (!kind) throw bad('logo_invalid');
  return { bytes, ...kind };
}

async function listStored(clientId) {
  if (!UUID.test(String(clientId || ''))) return [];
  const res = await fetch(`${baseUrl()}/storage/v1/object/list/${BUCKET}`, {
    method: 'POST',
    headers: { ...storageHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ prefix: `${clientId}/logo/`, limit: 20 }),
  });
  // A storage error is not the same as "no logo", and must not get a logo taken off a site.
  if (!res.ok) throw new Error(`Supabase storage ${res.status} listing the logo folder`);
  const files = await res.json().catch(() => []);
  return (Array.isArray(files) ? files : []).filter((f) => f && STORED.test(String(f.name || '')))
    .sort((a, b) => String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || '')));
}

// The client's logo as { bytes, ext, mime }, or null when they have none.
async function downloadLogo(clientId) {
  const files = await listStored(clientId);
  if (!files.length) return null;
  const res = await fetch(`${baseUrl()}/storage/v1/object/${BUCKET}/${clientId}/logo/${files[0].name}`, { headers: storageHeaders() });
  if (!res.ok) throw new Error(`Supabase storage ${res.status} reading the logo`);
  const bytes = Buffer.from(await res.arrayBuffer());
  // Checked again on the way out, so nothing but a real image ever reaches a site or a card.
  const kind = sniff(bytes);
  if (!kind || bytes.length > MAX_LOGO_BYTES) return null;
  return { bytes, ...kind };
}

async function removeStored(clientId, names) {
  if (!names.length) return true;
  const res = await fetch(`${baseUrl()}/storage/v1/object/${BUCKET}`, {
    method: 'DELETE',
    headers: { ...storageHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ prefixes: names.map((n) => `${clientId}/logo/${n}`) }),
  });
  return res.ok;
}

// Saves the logo over any earlier one. A client has one logo at a time.
async function storeLogo(clientId, logo) {
  if (!UUID.test(String(clientId || ''))) throw new Error('bad client id');
  const name = `logo.${logo.ext}`;
  let res;
  try {
    res = await fetch(`${baseUrl()}/storage/v1/object/${BUCKET}/${clientId}/logo/${name}`, {
      method: 'POST', body: logo.bytes,
      headers: { ...storageHeaders(), 'Content-Type': logo.mime, 'x-upsert': 'true' },
    });
  } catch (e) { const err = new Error('cannot reach Supabase'); err.hint = 'cannot_reach_supabase'; throw err; }
  if (!res.ok) {
    const text = (await res.text()).slice(0, 300);
    const err = new Error(`Supabase storage ${res.status}: ${text}`);
    err.hint = /bucket.*not found/i.test(text) ? 'photo_bucket_missing' : (res.status === 401 || res.status === 403) ? 'key_rejected' : 'logo_store_failed';
    throw err;
  }
  // An earlier logo of another type (a .jpg replaced by a .png) is cleared out. If that fails, the newest file still wins.
  await removeStored(clientId, Object.keys(TYPES).filter((x) => x !== logo.ext).map((x) => `logo.${x}`)).catch(() => false);
  return name;
}

async function removeLogo(clientId) {
  if (!UUID.test(String(clientId || ''))) throw new Error('bad client id');
  const ok = await removeStored(clientId, Object.keys(TYPES).map((x) => `logo.${x}`));
  if (!ok) { const err = new Error('logo remove failed'); err.hint = 'logo_remove_failed'; throw err; }
}

const dataUri = (logo) => `data:${logo.mime};base64,${logo.bytes.toString('base64')}`;

// The file name a logo has in a client's site repo. The name changes when the picture does, so a
// browser never shows yesterday's logo from its cache.
const repoFileName = (logo) => `logo-${crypto.createHash('sha256').update(logo.bytes).digest('hex').slice(0, 8)}.${logo.ext}`;
const sitePath = (logo) => `/client/${repoFileName(logo)}`;

// Puts the logo file into the client's site repo under public/client/, where the site template serves it from.
// `logo` may be null (the client has none, or took theirs off). Returns the value for brand.logo ('' with no
// logo) and the earlier logo files that are now unused, for cleanRepo to delete once client.json no longer
// points at them.
async function putInRepo(fullRepo, logo, headers) {
  if (!REPO.test(String(fullRepo || ''))) throw new Error('bad repo name');
  const dir = `https://api.github.com/repos/${fullRepo}/contents/public/client`;
  const listRes = await fetch(dir, { headers });
  if (!listRes.ok && listRes.status !== 404) throw new Error(`GitHub ${listRes.status} reading public/client`);
  const listed = listRes.ok ? await listRes.json().catch(() => []) : [];
  const have = (Array.isArray(listed) ? listed : []).filter((f) => f && f.type !== 'dir' && REPO_FILE.test(String(f.name || '')));
  const name = logo ? repoFileName(logo) : '';
  if (logo && !have.some((f) => f.name === name)) {
    const putRes = await fetch(`${dir}/${name}`, {
      method: 'PUT', headers,
      body: JSON.stringify({ message: 'Add the client logo', content: logo.bytes.toString('base64') }),
    });
    if (!putRes.ok) throw new Error(`GitHub ${putRes.status} writing the logo`);
  }
  return { path: name ? `/client/${name}` : '', stale: have.filter((f) => f.name !== name).map((f) => ({ name: f.name, sha: f.sha })) };
}

// Deletes logo files the site no longer uses. A failure here leaves an unused file behind and nothing else.
async function cleanRepo(fullRepo, stale, headers) {
  for (const f of stale || []) {
    if (!REPO_FILE.test(String(f.name || '')) || !f.sha) continue;
    await fetch(`https://api.github.com/repos/${fullRepo}/contents/public/client/${f.name}`, {
      method: 'DELETE', headers,
      body: JSON.stringify({ message: 'Remove an old client logo', sha: f.sha }),
    }).catch(() => {});
  }
}

// For a site that is already built: puts the logo in the repo and changes only brand.logo in the
// client.json that is there, so the page copy and photos written since the build are left alone.
// Returns { changed, path }.
async function updateBuiltSite(fullRepo, logo, headers) {
  const placed = await putInRepo(fullRepo, logo, headers);
  const url = `https://api.github.com/repos/${fullRepo}/contents/client.json`;
  const getRes = await fetch(url, { headers });
  if (!getRes.ok) throw new Error(`GitHub ${getRes.status} reading client.json`);
  const current = await getRes.json();
  const json = JSON.parse(Buffer.from(String(current.content || ''), 'base64').toString('utf8'));
  const before = (json.brand && json.brand.logo) || '';
  // A logo address someone set by hand (a full https link) is not replaced by "no logo".
  const changed = before !== placed.path && !(placed.path === '' && !SITE_PATH.test(before));
  if (changed) {
    json.brand = { ...(json.brand || {}), logo: placed.path };
    const putRes = await fetch(url, {
      method: 'PUT', headers,
      body: JSON.stringify({
        message: placed.path ? 'Set the client logo' : 'Remove the client logo',
        content: Buffer.from(JSON.stringify(json, null, 2) + '\n').toString('base64'),
        sha: current.sha,
      }),
    });
    if (!putRes.ok) throw new Error(`GitHub ${putRes.status} writing client.json`);
  }
  await cleanRepo(fullRepo, placed.stale, headers);
  return { changed, path: placed.path };
}

module.exports = {
  MAX_LOGO_BYTES, TYPES, SITE_PATH, REPO,
  sniff, readUpload, downloadLogo, storeLogo, removeLogo, dataUri, repoFileName, sitePath,
  putInRepo, cleanRepo, updateBuiltSite,
};
