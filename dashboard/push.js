// Lock-screen notifications (standard Web Push, RFC 8030/8291/8292) with Node's own crypto: no
// outside packages. Works on iPhone/iPad (iOS 16.4+, app added to the home screen), Android and
// desktop browsers. Messages are encrypted for each device before they leave the home computer.
//  - VAPID signing key: ~/homecam/push-vapid.json (created once, owner-only)
//  - subscriptions and each device's choices: ~/homecam/push-subs.json
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = process.env.HOMECAM_DIR || path.join(os.homedir(), 'homecam');
const KEYFILE = path.join(DIR, 'push-vapid.json');
const SUBS = path.join(DIR, 'push-subs.json');
const KINDS = ['doorbell', 'person', 'vehicle', 'animal', 'motion', 'around'];
const DEFAULT_PREFS = { doorbell: true, person: true, vehicle: false, animal: false, motion: false, around: true };
// Only real push services: a subscription can never make this computer call anywhere else.
const PUSH_HOSTS = /(^|\.)(push\.apple\.com|fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/;

const b64u = b => Buffer.from(b).toString('base64url');
const writeSecret = (f, data) => { fs.writeFileSync(f + '.tmp', JSON.stringify(data, null, 1), { mode: 0o600 }); fs.renameSync(f + '.tmp', f); };

let vapid = null;
function keys() {
  if (vapid) return vapid;
  let jwk;
  try { jwk = JSON.parse(fs.readFileSync(KEYFILE, 'utf8')); }
  catch {
    jwk = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ format: 'jwk' });
    writeSecret(KEYFILE, jwk);
  }
  const priv = crypto.createPrivateKey({ key: jwk, format: 'jwk' });
  const pub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
  vapid = { priv, pub, pubB64: b64u(pub) };
  return vapid;
}

function readSubs() { try { return JSON.parse(fs.readFileSync(SUBS, 'utf8')); } catch { return []; } }
function cleanPrefs(p) { const out = {}; for (const k of KINDS) out[k] = p && typeof p[k] === 'boolean' ? p[k] : DEFAULT_PREFS[k]; return out; }
function validSub(s) {
  try {
    const u = new URL(s.endpoint);
    if (u.protocol !== 'https:' || !PUSH_HOSTS.test(u.hostname)) return null;
    const p256dh = Buffer.from(s.keys.p256dh, 'base64url'), auth = Buffer.from(s.keys.auth, 'base64url');
    if (p256dh.length !== 65 || auth.length < 16) return null;
    return { endpoint: u.href, p256dh: b64u(p256dh), auth: b64u(auth) };
  } catch { return null; }
}
function subscribe(sub, prefs, who, ua) {
  const s = validSub(sub || {}); if (!s) throw new Error('not a supported push subscription');
  const list = readSubs().filter(x => x.endpoint !== s.endpoint);
  list.unshift({ ...s, prefs: cleanPrefs(prefs), who: String(who || '').slice(0, 40), device: /iPhone|iPad/.test(ua || '') ? 'iPhone' : /Android/.test(ua || '') ? 'Android' : 'Browser', created: Date.now() });
  writeSecret(SUBS, list.slice(0, 40));
  return { ok: true, prefs: list[0].prefs };
}
function update(endpoint, prefs) {
  const list = readSubs(), s = list.find(x => x.endpoint === endpoint); if (!s) return null;
  s.prefs = cleanPrefs({ ...s.prefs, ...prefs }); writeSecret(SUBS, list); return s.prefs;
}
function remove(endpoint) { writeSecret(SUBS, readSubs().filter(x => x.endpoint !== endpoint)); }
function find(endpoint) { const s = readSubs().find(x => x.endpoint === endpoint); return s ? { prefs: s.prefs } : null; }

// RFC 8291 "aes128gcm" encryption of one message for one device.
function encrypt(sub, payload) {
  const uaPub = Buffer.from(sub.p256dh, 'base64url'), authSecret = Buffer.from(sub.auth, 'base64url');
  const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys();
  const asPub = ecdh.getPublicKey(), shared = ecdh.computeSecret(uaPub);
  const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
  const ikm = hmac(hmac(authSecret, shared), Buffer.concat([Buffer.from('WebPush: info\0'), uaPub, asPub, Buffer.from([1])]));
  const salt = crypto.randomBytes(16), prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12);
  const c = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([c.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const head = Buffer.alloc(21); salt.copy(head); head.writeUInt32BE(4096, 16); head[20] = asPub.length;
  return Buffer.concat([head, asPub, body]);
}
// RFC 8292 VAPID header. `sub` is this dashboard's own address (or a placeholder).
function vapidHeader(endpoint, contact) {
  const k = keys(), aud = new URL(endpoint).origin;
  const unsigned = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' })) + '.' + b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: contact || 'mailto:push@example.com' }));
  const sig = crypto.sign('sha256', Buffer.from(unsigned), { key: k.priv, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${unsigned}.${b64u(sig)}, k=${k.pubB64}`;
}

async function sendOne(sub, msg, contact) {
  const r = await fetch(sub.endpoint, {
    method: 'POST', signal: AbortSignal.timeout(15000),
    headers: { 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: String(msg.ttl || 3600),
      urgency: msg.urgency || 'high', ...(msg.tag ? { topic: String(msg.tag).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) } : {}),
      authorization: vapidHeader(sub.endpoint, contact) },
    body: encrypt(sub, JSON.stringify({ title: msg.title, body: msg.body, url: msg.url, tag: msg.tag })),
  });
  if (r.status === 404 || r.status === 410) return 'gone';
  if (!r.ok) throw new Error('push service ' + r.status + ' ' + (await r.text().catch(() => '')).slice(0, 120));
  return 'ok';
}

// Send to every device that wants this kind of message. Devices the push service says are gone are forgotten.
async function send(kind, msg, contact, onlyEndpoint) {
  const list = readSubs().filter(s => onlyEndpoint ? s.endpoint === onlyEndpoint : s.prefs && s.prefs[kind]);
  const gone = [], errors = [];
  await Promise.all(list.map(s => sendOne(s, msg, contact).then(r => { if (r === 'gone') gone.push(s.endpoint); }).catch(e => errors.push(e.message))));
  if (gone.length) writeSecret(SUBS, readSubs().filter(s => !gone.includes(s.endpoint)));
  return { sent: list.length - gone.length - errors.length, gone: gone.length, errors };
}

module.exports = { publicKey: () => keys().pubB64, subscribe, update, remove, find, send, count: () => readSubs().length, KINDS, DEFAULT_PREFS, encrypt, vapidHeader };
