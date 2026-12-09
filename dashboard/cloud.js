// Offsite backup to an S3-compatible bucket (Cloudflare R2, Backblaze B2, AWS S3...), first in line:
// every clip is sent the moment it lands on this computer, before labelling and before the
// archive drive, so a stolen or burnt computer never takes unsent clips with it.
//  - recent/<id>.hce : every clip, removed after RECENT_DAYS
//  - keep/<id>.hce   : person / vehicle / doorbell clips, removed after KEEP_DAYS
// Clips are encrypted here (AES-256-GCM) before they leave; the bucket only ever holds
// ciphertext. The key is ~/homecam/cloud-key: save a copy somewhere safe (the app shows it to
// admins once asked), or the backups can't be opened. scripts/cloud-restore.js decrypts.
// Settings: ~/homecam/cloud.json = { endpoint, bucket, accessKeyId, secretAccessKey, region? }
// (owner-only file, entered from the app's Cloud backup screen; never in this repository).
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = process.env.HOMECAM_DIR || path.join(os.homedir(), 'homecam');
const CONF = path.join(DIR, 'cloud.json');
const KEYFILE = path.join(DIR, 'cloud-key');
const LEDGER = path.join(DIR, 'cloud-ledger.json');
const RECENT_DAYS = +(process.env.HOMECAM_CLOUD_RECENT_DAYS || 30);
const KEEP_DAYS = +(process.env.HOMECAM_CLOUD_KEEP_DAYS || 365);
const CAP_GB = +(process.env.HOMECAM_CLOUD_CAP_GB || 100);
const IMPORTANT = ['person', 'vehicle'];

const writeSecret = (f, data) => { fs.writeFileSync(f + '.tmp', typeof data === 'string' ? data : JSON.stringify(data), { mode: 0o600 }); fs.renameSync(f + '.tmp', f); };
function conf() { try { const c = JSON.parse(fs.readFileSync(CONF, 'utf8')); return c.endpoint && c.bucket && c.accessKeyId && c.secretAccessKey ? c : null; } catch { return null; } }
function key() {
  try { const k = Buffer.from(fs.readFileSync(KEYFILE, 'utf8').trim(), 'base64'); if (k.length === 32) return k; } catch {}
  const k = crypto.randomBytes(32); writeSecret(KEYFILE, k.toString('base64') + '\n'); return k;
}

// ---- ledger: what is in the bucket, so the cap and the clean-up work without listing it ----
let ledger = {};
try { ledger = JSON.parse(fs.readFileSync(LEDGER, 'utf8')); } catch {}
const saveLedger = () => writeSecret(LEDGER, ledger);
const usedBytes = () => Object.values(ledger).reduce((a, e) => a + e.size, 0);

// ---- S3 signature v4 ----
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
// Big recordings (150 MB+) are hashed and encrypted a few MB at a time, giving the rest of the app a
// turn in between: done in one go it froze the whole server for seconds (missed health checks).
const CHUNK = 4 << 20, yieldNow = () => new Promise(r => setImmediate(r));
async function shaBig(b) { const h = crypto.createHash('sha256'); for (let i = 0; i < b.length; i += CHUNK) { h.update(b.subarray(i, i + CHUNK)); await yieldNow(); } return h.digest('hex'); }
const hmac = (k, s) => crypto.createHmac('sha256', k).update(s).digest();
async function s3(method, objKey, body, ms) {
  const c = conf(); if (!c) throw new Error('cloud backup not set up');
  const region = c.region || 'auto';
  const u = new URL(c.endpoint.replace(/\/+$/, '') + '/' + encodeURIComponent(c.bucket) + '/' + objKey.split('/').map(encodeURIComponent).join('/'));
  const now = new Date(), amzDate = now.toISOString().replace(/[-:]|\.\d{3}/g, ''), day = amzDate.slice(0, 8);
  const payload = body && body.length > CHUNK ? await shaBig(body) : sha(body || '');
  const headers = { host: u.host, 'x-amz-content-sha256': payload, 'x-amz-date': amzDate };
  const signed = Object.keys(headers).sort();
  const canon = [method, u.pathname, '', ...signed.map(h => `${h}:${headers[h]}`), '', signed.join(';'), payload].join('\n');
  const scope = `${day}/${region}/s3/aws4_request`;
  const sts = ['AWS4-HMAC-SHA256', amzDate, scope, sha(canon)].join('\n');
  const kSig = hmac(hmac(hmac(hmac('AWS4' + c.secretAccessKey, day), region), 's3'), 'aws4_request');
  headers.authorization = `AWS4-HMAC-SHA256 Credential=${c.accessKeyId}/${scope}, SignedHeaders=${signed.join(';')}, Signature=${hmac(kSig, sts).toString('hex')}`;
  delete headers.host;
  const r = await fetch(u, { method, headers, body: body || undefined, signal: AbortSignal.timeout(Math.round(ms || 120e3)) });
  if (!r.ok && !(method === 'DELETE' && r.status === 404)) throw new Error(`${method} ${r.status} ${(await r.text().catch(() => '')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)}`);
  return r;
}

// A link anyone can open, for one object, until it expires (S3 query-string signature, at most
// 7 days). The bucket stays private: only this signed address reaches this one file.
const enc = s => encodeURIComponent(s).replace(/[!'()*]/g, ch => '%' + ch.charCodeAt(0).toString(16).toUpperCase());
function presign(objKey, secs) {
  const c = conf(); if (!c) throw new Error('cloud backup not set up');
  const region = c.region || 'auto';
  const u = new URL(c.endpoint.replace(/\/+$/, '') + '/' + encodeURIComponent(c.bucket) + '/' + objKey.split('/').map(encodeURIComponent).join('/'));
  const amzDate = new Date().toISOString().replace(/[-:]|\.\d{3}/g, ''), day = amzDate.slice(0, 8), scope = `${day}/${region}/s3/aws4_request`;
  const q = { 'X-Amz-Algorithm': 'AWS4-HMAC-SHA256', 'X-Amz-Credential': `${c.accessKeyId}/${scope}`, 'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(Math.max(60, Math.min(604800, Math.floor(secs)))), 'X-Amz-SignedHeaders': 'host',
    'response-content-type': 'video/mp4', 'response-content-disposition': 'inline' };
  const qs = Object.keys(q).sort().map(k => enc(k) + '=' + enc(q[k])).join('&');
  const canon = ['GET', u.pathname, qs, 'host:' + u.host, '', 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const sts = ['AWS4-HMAC-SHA256', amzDate, scope, sha(canon)].join('\n');
  const kSig = hmac(hmac(hmac(hmac('AWS4' + c.secretAccessKey, day), region), 's3'), 'aws4_request');
  return `${u.origin}${u.pathname}?${qs}&X-Amz-Signature=${hmac(kSig, sts).toString('hex')}`;
}
// Shared recordings: a plain (viewable) copy under share/ with a random 128-bit name, removed
// when the link expires or when sharing is stopped. Only clips someone chose to share.
async function share(id, file, days, meta) {
  if (!conf()) throw new Error('Set up cloud backup first: shared links are served from it.');
  const size = fs.statSync(file).size;
  if ((usedBytes() + size) / 1e9 > CAP_GB) throw new Error('Cloud backup is full.');
  const objKey = 'share/' + crypto.randomBytes(16).toString('hex') + '.mp4', exp = Date.now() + days * 864e5;
  await s3('PUT', objKey, await fs.promises.readFile(file), 600e3);
  ledger[objKey] = { size, at: Date.now(), cls: 'share', exp, clip: String(id), camera: meta.camera || null, start: meta.start || null, by: meta.by || null };
  saveLedger();
  return { key: objKey, exp, url: presign(objKey, (exp - Date.now()) / 1e3) };
}
function shares() {
  return Object.entries(ledger).filter(([, e]) => e.cls === 'share' && e.exp > Date.now())
    .map(([key, e]) => ({ key, clip: e.clip, camera: e.camera, start: e.start, exp: e.exp, at: e.at, url: presign(key, (e.exp - Date.now()) / 1e3) }))
    .sort((a, b) => b.at - a.at);
}
async function unshare(objKey) {
  const e = ledger[objKey]; if (!e || e.cls !== 'share') return false;
  await s3('DELETE', objKey); delete ledger[objKey]; saveLedger(); return true;
}

// File format: "HCE1" + 12-byte IV + ciphertext + 16-byte GCM tag. The clip id is bound in as
// associated data, so a file can't be swapped for another clip's.
async function encrypt(buf, id) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  c.setAAD(Buffer.from(String(id)));
  const out = [Buffer.from('HCE1'), iv];
  for (let i = 0; i < buf.length; i += CHUNK) { out.push(c.update(buf.subarray(i, i + CHUNK))); await yieldNow(); }
  out.push(c.final(), c.getAuthTag());
  return Buffer.concat(out);
}

// ---- queue ----
let deps = null, busy = false, lastError = null, lastUpload = null, sent = 0, capWarned = false, onCap = null;
const important = r => r.kind === 'ding' || Object.keys(r.labels || {}).some(k => IMPORTANT.includes(k));

async function put(id, r, cls) {
  const objKey = `${cls}/${id}.hce`;
  if (ledger[objKey]) return;
  const file = deps.cachedPath(id); if (!fs.existsSync(file)) return;
  const body = await encrypt(await fs.promises.readFile(file), id);
  if ((usedBytes() + body.length) / 1e9 > CAP_GB) {
    if (!capWarned) { capWarned = true; if (onCap) onCap(); }
    throw new Error(`cloud backup is at its ${CAP_GB} GB ceiling: new clips are not being sent`);
  }
  // Long recordings run past 150 MB: allow time for the size (at least ~1.2 Mbit/s), not a flat 2 minutes.
  await s3('PUT', objKey, body, Math.round(Math.min(30 * 60e3, Math.max(120e3, body.length / 150))));
  ledger[objKey] = { size: body.length, at: Date.now(), camera: r.camera, start: r.start, cls };
  saveLedger(); sent++; lastUpload = Date.now();
}

// Removes what has outlived its class (recent after RECENT_DAYS, keep after KEEP_DAYS).
async function expire() {
  const now = Date.now();
  for (const [k, e] of Object.entries(ledger)) {
    if (e.cls === 'share') { if (now < e.exp) continue; }
    else { const days = e.cls === 'keep' ? KEEP_DAYS : RECENT_DAYS; if (now - e.at < days * 864e5) continue; }
    await s3('DELETE', k); delete ledger[k]; saveLedger();
  }
  if (usedBytes() / 1e9 < CAP_GB * 0.95) capWarned = false;
}

let lastExpire = 0, stuckSince = null;
const fails = {};   // objKey -> { n, first, next, err }: clips waiting to be tried again
async function pump() {
  if (busy || !deps || !conf()) return;
  busy = true;
  try {
    const store = deps.clips();
    // newest first: the clip that matters most is usually the latest
    const ids = Object.keys(store).sort((a, b) => store[b].start - store[a].start);
    const since = Date.now() - RECENT_DAYS * 864e5;
    // One clip that fails (a dropped connection, a slow moment) no longer holds up the rest: it is
    // retried later (1, 2, 4 ... up to 30 minutes apart) while the others carry on.
    const one = async (id, r, cls) => {
      const k = `${cls}/${id}.hce`, f = fails[k];
      if (f && Date.now() < f.next) return;
      try { await put(id, r, cls); delete fails[k]; }
      catch (e) {
        if (/ceiling|not set up/.test(e.message)) throw e;
        const n = f ? f.n + 1 : 1;
        fails[k] = { n, first: f ? f.first : Date.now(), next: Date.now() + Math.min(30, 2 ** (n - 1)) * 60e3, err: String(e.message || e).slice(0, 160) };
      }
    };
    for (const id of ids) { const r = store[id]; if (r.start > since && !r.live) await one(id, r, 'recent'); }
    for (const id of ids) { const r = store[id]; if (r.labeled && important(r) && r.start > Date.now() - KEEP_DAYS * 864e5) await one(id, r, 'keep'); }
    for (const k of Object.keys(fails)) if (!ledger[k] && !store[k.replace(/^\w+\/|\.hce$/g, '')]) delete fails[k];   // gone from this computer
    if (Date.now() - lastExpire > 36e5) { await expire(); lastExpire = Date.now(); }
    const worst = Object.values(fails).sort((a, b) => a.first - b.first)[0];
    lastError = worst ? worst.err : null; stuckSince = worst ? worst.first : null;
  } catch (e) { lastError = String(e.message || e).slice(0, 200); stuckSince = stuckSince || Date.now(); }
  finally { busy = false; }
}
// Called the moment a clip lands (and again once labelled).
let kickTimer = null;
function kick() { clearTimeout(kickTimer); kickTimer = setTimeout(pump, 500); }

function start(d, capAlert) { deps = d; onCap = capAlert; setTimeout(pump, 10e3); setInterval(pump, 60e3); }

// Settings from the app (admins). Values are checked by sending a small test object.
async function configure(c) {
  const clean = {
    endpoint: String(c.endpoint || '').trim(), bucket: String(c.bucket || '').trim(),
    accessKeyId: String(c.accessKeyId || '').trim(), secretAccessKey: String(c.secretAccessKey || '').trim(),
    region: String(c.region || 'auto').trim() || 'auto',
  };
  let u; try { u = new URL(clean.endpoint); } catch { throw new Error('the endpoint should be a web address starting with https://'); }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname))) throw new Error('the endpoint must start with https://');
  clean.endpoint = u.origin;
  if (!/^[a-z0-9][a-z0-9.-]{1,62}$/.test(clean.bucket)) throw new Error('that bucket name does not look right');
  if (!clean.accessKeyId || !clean.secretAccessKey) throw new Error('both parts of the access key are needed');
  const prev = (() => { try { return fs.readFileSync(CONF, 'utf8'); } catch { return null; } })();
  writeSecret(CONF, clean);
  try { await s3('PUT', 'check/hello.txt', Buffer.from('ok ' + new Date().toISOString())); await s3('DELETE', 'check/hello.txt'); }
  catch (e) { if (prev) writeSecret(CONF, prev); else fs.rmSync(CONF, { force: true }); throw new Error('the bucket did not accept a test file: ' + e.message); }
  key(); kick();
  return status();
}

function status() {
  const c = conf();
  return { configured: !!c, bucket: c ? c.bucket : null, host: c ? new URL(c.endpoint).host.replace(/^[^.]+\./, '…') : null,
    objects: Object.keys(ledger).length, usedGB: +(usedBytes() / 1e9).toFixed(2), capGB: CAP_GB, sent,
    lastUpload: lastUpload || Object.values(ledger).reduce((m, e) => Math.max(m, e.at || 0), 0) || null, lastError, stuckSince, retrying: Object.keys(fails).length, busy };
}
const recoveryKey = () => key().toString('base64');

// True when the cloud already holds every copy of this clip that pump() would ever send (always
// true when no cloud backup is set up). The internal disk may only drop a clip once this holds,
// because uploads read from it.
function backedUp(id, r) {
  if (!conf()) return true;
  if (!r || r.live) return true;
  if (r.start > Date.now() - RECENT_DAYS * 864e5 && !ledger['recent/' + id + '.hce']) return false;
  if (!r.labeled) return false;   // labelling may still mark it important, which adds a long-term copy
  if (important(r) && r.start > Date.now() - KEEP_DAYS * 864e5 && !ledger['keep/' + id + '.hce']) return false;
  return true;
}

module.exports = { start, kick, status, configure, recoveryKey, encrypt, s3, backedUp, share, shares, unshare };
