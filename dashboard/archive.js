// Long-term recording archive on an external drive.
//  - Every clip the dashboard downloads is copied, with its thumbnail and labels, to
//    <drive>/clips/YYYY/MM/DD/<camera> HH-MM-SS <id>.mp4, so recordings are kept for years
//    instead of only the newest clips cached on the internal disk.
//  - Clips that have left the internal cache play straight from the drive.
//  - When the drive is nearly full, the oldest days are removed first.
//  - Once a night, the dashboard's settings are copied to <drive>/settings/<date>/ (last 14 kept).
//    Passwords, sign-in keys and the camera service's database are never copied: they stay only
//    on this computer.
// Setup: ~/homecam/archive.json = { "path": "/Volumes/<drive name>/homecam" }, and an empty file
// named .homecam-archive in that folder. Without the marker (drive unplugged) nothing is written,
// so recordings never fill the internal disk by accident.
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = process.env.HOMECAM_DIR || path.join(os.homedir(), 'homecam');
const CONF = path.join(DIR, 'archive.json');
const KEEP_FREE = 0.08;          // keep at least 8% of the drive free
const SETTINGS_KEEP = 14;
// Settings worth having after a disk failure. Secrets (sign-in keys, push keys, people's
// links) are deliberately left out.
const SETTINGS = ['cameras.json', 'camera-settings.json', 'around.json', 'dashboard-prefs.json', 'clips.json', 'events.log', 'brand'];

let busy = false, root = null, lastRun = null, lastError = null, copied = 0, settingsDay = null;
const index = new Map();         // clip id -> archived file path

function conf() { try { return JSON.parse(fs.readFileSync(CONF, 'utf8')); } catch { return null; } }
// The archive folder, or null when the drive is not mounted / not set up.
function ready() {
  const c = conf();
  if (!c || !c.path) return null;
  try { fs.accessSync(path.join(c.path, '.homecam-archive')); return c.path; } catch { return null; }
}
const pad = n => String(n).padStart(2, '0');
const safe = s => String(s || 'camera').replace(/[^\w .-]/g, '_').slice(0, 40);

function scan(r) {
  index.clear();
  const base = path.join(r, 'clips');
  const walk = d => { let names; try { names = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const n of names) {
      const p = path.join(d, n.name);
      if (n.isDirectory()) walk(p);
      else if (n.name.endsWith('.mp4')) { const m = /(\d+)\.mp4$/.exec(n.name); if (m) index.set(m[1], p); }
    } };
  walk(base);
}

// Copies run in the background (async) so the dashboard never stalls on a slow drive.
async function copyFile(src, dst) {
  await fs.promises.mkdir(path.dirname(dst), { recursive: true, mode: 0o700 });
  await fs.promises.copyFile(src, dst + '.part'); await fs.promises.rename(dst + '.part', dst);
}

// Remove the oldest day folders until enough space is free.
function makeRoom(r) {
  const base = path.join(r, 'clips');
  const free = () => { const s = fs.statfsSync(r); return s.bavail / s.blocks; };
  if (free() >= KEEP_FREE) return;
  const days = [];
  if (!fs.existsSync(base)) return;
  for (const y of fs.readdirSync(base).sort()) for (const m of fs.readdirSync(path.join(base, y)).sort())
    for (const d of fs.readdirSync(path.join(base, y, m)).sort()) days.push(path.join(base, y, m, d));
  for (const d of days.slice(0, -1)) {            // never remove today
    if (free() >= KEEP_FREE) break;
    fs.rmSync(d, { recursive: true, force: true });
  }
  scan(r);
}

function backupSettings(r) {
  const now = new Date(), day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  if (settingsDay === day || now.getHours() < 3) return;
  const dst = path.join(r, 'settings', day);
  if (!fs.existsSync(dst)) {
    for (const n of SETTINGS) {
      const src = path.join(DIR, n);
      try { fs.cpSync(src, path.join(dst, n), { recursive: true }); } catch {}
    }
    const all = fs.readdirSync(path.join(r, 'settings')).filter(n => /^\d{4}-\d\d-\d\d$/.test(n)).sort();
    for (const old of all.slice(0, -SETTINGS_KEEP)) fs.rmSync(path.join(r, 'settings', old), { recursive: true, force: true });
  }
  settingsDay = day;
}

// One pass: copy new clips, keep space free, nightly settings. `clips` = labeler's store,
// `cachedFile(id)` = path of the clip on the internal disk, `thumbFile(id)` = its thumbnail.
async function sweep(clips, cachedFile, thumbFile) {
  const r = ready();
  if (!r) { root = null; return; }
  if (busy) return; busy = true;
  try {
    if (root !== r) { root = r; scan(r); }
    for (const [id, c] of Object.entries(clips)) {
      if (index.has(id)) continue;
      if (!c.labeled && Date.now() - (c.at || 0) < 30 * 60e3) continue;   // wait for labels, briefly
      const src = cachedFile(id); if (!fs.existsSync(src)) continue;
      const t = new Date(c.start);
      const dir = path.join(r, 'clips', String(t.getFullYear()), pad(t.getMonth() + 1), pad(t.getDate()));
      const name = `${safe(c.camera)} ${pad(t.getHours())}-${pad(t.getMinutes())}-${pad(t.getSeconds())} ${id}`;
      makeRoom(r);
      await copyFile(src, path.join(dir, name + '.mp4'));
      const th = thumbFile(id); if (th && fs.existsSync(th)) await copyFile(th, path.join(dir, name + '.jpg'));
      const tags = Object.entries(c.labels || {}).map(([k, v]) => k + (typeof v === 'number' ? ' ' + Math.round(v * 100) + '%' : ''));
      fs.appendFileSync(path.join(r, 'index.log'), JSON.stringify({ id, camera: c.camera, start: c.start, file: path.relative(r, path.join(dir, name + '.mp4')), tags }) + '\n');
      index.set(id, path.join(dir, name + '.mp4')); copied++;
    }
    backupSettings(r);
    lastError = null;
  } catch (e) { lastError = String(e.message || e); }
  finally { busy = false; }
  lastRun = Date.now();
}

function find(id) { const p = root && index.get(String(id)); return p && fs.existsSync(p) ? p : null; }

function status() {
  const r = ready(), out = { configured: !!conf(), connected: !!r, lastRun, lastError, clips: index.size, copiedSinceStart: copied };
  if (r) { try { const s = fs.statfsSync(r); out.freeGB = Math.round(s.bavail * s.bsize / 1e9); out.sizeGB = Math.round(s.blocks * s.bsize / 1e9); } catch {} }
  return out;
}

module.exports = { sweep, find, status, ready };
