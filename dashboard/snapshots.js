// Optional Scrypted link for camera snapshots. Needs a Scrypted user for the dashboard:
// username in HOMECAM_SCRYPTED_USER (default "dashboard"), password in ~/homecam/.dashboard-cred.
// Snapshots refresh every 15 seconds for wired cameras and every 30 for battery cameras, so the
// home screen stays close to live without wearing batteries down.
const fs = require('fs');
const os = require('os');
const path = require('path');

const USER = process.env.HOMECAM_SCRYPTED_USER || 'dashboard';
const CRED = process.env.HOMECAM_SCRYPTED_CRED || path.join(os.homedir(), 'homecam', '.dashboard-cred');
const BASE = process.env.HOMECAM_SCRYPTED_URL || 'https://127.0.0.1:10443';
const TTL = +(process.env.HOMECAM_SNAPSHOT_TTL || 15) * 1000;
const BATTERY_TTL = +(process.env.HOMECAM_SNAPSHOT_BATTERY_TTL || 30) * 1000;
const ttlFor = id => { try { const s = client && client.systemManager.getSystemState()[id]; return s && typeof s.batteryLevel?.value === 'number' ? BATTERY_TTL : TTL; } catch { return TTL; } };

let client = null, connecting = null, lastError = null;
const cache = new Map();   // id -> { at, buf, sig, changedAt }: changedAt = when the camera last sent a picture that differs from the one before
const crypto = require('crypto');
const inflight = new Map();

async function connect() {
  if (client) return client;
  if (connecting) return connecting;
  connecting = (async () => {
    let password;
    try { password = fs.readFileSync(CRED, 'utf8').trim(); } catch { throw new Error('no dashboard credential file'); }
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'; // local self-signed Scrypted cert on 127.0.0.1 only
    const { connectScryptedClient } = require('@scrypted/client');
    // The client library prints its sign-in result, session token included: keep that out of the logs.
    const quiet = ['log', 'info', 'warn'].map(k => [k, console[k]]);
    for (const [k] of quiet) console[k] = () => {};
    let c;
    try { c = await connectScryptedClient({ baseUrl: BASE, pluginId: '@scrypted/core', username: USER, password }); }
    finally { for (const [k, f] of quiet) console[k] = f; }
    c.onClose = () => { client = null; };
    client = c; lastError = null;
    return c;
  })();
  try { return await connecting; } catch (e) { lastError = String(e.message || e); throw e; } finally { connecting = null; }
}

async function cameras() {
  const c = await connect();
  const state = c.systemManager.getSystemState();
  return Object.entries(state)
    .filter(([, s]) => (s.interfaces?.value || []).includes('Camera'))
    .map(([id, s]) => ({ id, name: s.name?.value, online: s.online?.value !== false }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function devices() {
  const c = await connect();
  const state = c.systemManager.getSystemState();
  return Object.entries(state)
    .filter(([, s]) => (s.interfaces?.value || []).includes('Camera'))
    .map(([id, s]) => ({
      id, name: s.name?.value,
      type: s.type?.value || 'Camera',
      online: s.online?.value !== false,
      battery: typeof s.batteryLevel?.value === 'number' ? Math.round(s.batteryLevel.value) : null,
      model: s.info?.value?.model || null,
      doorbell: (s.interfaces?.value || []).includes('BinarySensor'),
      noWarm: /^@scrypted\/ring$/.test(s.pluginId?.value || ''),   // stops detecting motion while streaming (see recorder.js)
      talk: (s.interfaces?.value || []).includes('Intercom'),
      pictureAt: (cache.get(id) || fromDisk(id))?.changedAt || null,
      failingSince: trouble.get(id) || null,
    }));
}

const failed = new Map();   // id -> time of last failed picture
const trouble = new Map();  // id -> when the camera stopped answering (cleared by its next good picture)
// fresh: someone pulled down to refresh, so a picture older than 10 seconds is retaken.
// While a camera's video is streaming (live view, a recording), a still picture taken from it
// can come back half-drawn: grey smears where the frame wasn't complete. The last good picture
// stays up instead, and a new one is taken once the stream has ended.
// The picture then comes from this computer's own copy of the stream, decoded from its last
// keyframe: whole and current.
let busy = () => false, fromStream = async () => null;
const setBusy = (f, g) => { busy = f; if (g) fromStream = g; };
// The last good picture of each camera is also kept on disk, so a restart never leaves a tile
// blank while a sleepy camera is slow to answer (it shows the saved picture, with its age).
const SNAPDIR = path.join(os.homedir(), 'homecam', 'snaps');
const diskFile = id => path.join(SNAPDIR, String(id).replace(/[^\w-]/g, '') + '.jpg');
function fromDisk(id) {
  try { const f = diskFile(id), buf = fs.readFileSync(f), t = fs.statSync(f).mtimeMs; const e = { at: 0, buf, sig: crypto.createHash('md5').update(buf).digest('hex'), changedAt: t }; cache.set(id, e); return e; }
  catch { return null; }
}
const remember = (id, buf) => {
  const sig = crypto.createHash('md5').update(buf).digest('hex'), prev = cache.get(id);
  const changedAt = prev && prev.sig === sig ? prev.changedAt : Date.now();
  cache.set(id, { at: Date.now(), buf, sig, changedAt });
  if (!prev || prev.sig !== sig) { try { fs.mkdirSync(SNAPDIR, { recursive: true }); fs.writeFileSync(diskFile(id) + '.tmp', buf); fs.renameSync(diskFile(id) + '.tmp', diskFile(id)); } catch {} }
  return buf;
};
async function snapshot(id, fresh) {
  const hit = cache.get(id) || fromDisk(id);
  if (busy(id)) {
    if (hit && Date.now() - hit.at < 5e3) return hit.buf;
    const f = await fromStream(id).catch(() => null);
    if (f) return remember(id, f);
    if (hit) return hit.buf;
  }
  if (hit && Date.now() - hit.at < (fresh ? 10e3 : ttlFor(id))) return hit.buf;
  if (inflight.has(id)) return inflight.get(id);
  // A camera that just failed (flat battery, offline) is left alone for 10 minutes: otherwise
  // each failed picture makes the camera service try to wake it with a live view.
  const f = failed.get(id);
  if (f && Date.now() - f < 10 * 60e3) { if (hit) return hit.buf; throw new Error('camera not answering; will retry later'); }
  const p = (async () => {
    const c = await connect();
    const dev = c.systemManager.getDeviceById(id);
    if (!dev || !dev.takePicture) throw new Error('not a camera');
    if (dev.batteryLevel === 0) throw new Error('battery empty');   // a flat camera can't take a picture
    const t0 = Date.now();
    // Asked as an 'event', the camera hub reports a failure instead of handing back a drawn
    // placeholder ("Snapshot Timed Out"), so the last real picture stays up, with its age.
    const mo = await dev.takePicture({ reason: 'event' });
    // very slow = the camera did not answer and a placeholder came back: treat as a failure
    if (Date.now() - t0 > 12e3) { failed.set(id, Date.now()); }
    const buf = await c.mediaManager.convertMediaObjectToBuffer(mo, 'image/jpeg');
    // Some cameras answer with the same stored picture for a while. Remember when it last really changed,
    // so the page can say how old the picture is instead of implying it is live.
    return remember(id, buf);
  })();
  inflight.set(id, p);
  try { const b = await p; if (Date.now() - (failed.get(id) || 0) > 15e3) { failed.delete(id); trouble.delete(id); } return b; }
  catch (e) { failed.set(id, Date.now()); if (!trouble.has(id)) trouble.set(id, Date.now()); if (hit) return hit.buf; throw e; }
  finally { inflight.delete(id); }
}

// Camera sirens (plugins such as Ring expose one per siren-capable camera, named "<camera> Siren").
async function sirens() {
  const c = await connect();
  return Object.entries(c.systemManager.getSystemState())
    .filter(([, s]) => s.type?.value === 'Siren' && (s.interfaces?.value || []).includes('OnOff'))
    .map(([id, s]) => ({ id, name: s.name?.value, on: !!s.on?.value }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function setSiren(id, on) {
  if (!(await sirens()).some(s => s.id === id)) throw new Error('not a siren');
  const d = (await connect()).systemManager.getDeviceById(id);
  await (on ? d.turnOn() : d.turnOff());
}

module.exports = { setBusy, connect, cameras, devices, snapshot, sirens, setSiren, status: () => ({ connected: !!client, error: lastError }) };
