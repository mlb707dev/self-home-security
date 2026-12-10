// Long-term recording archive on an external drive.
//  - Every clip the dashboard downloads is copied, with its thumbnail and labels, to
//    <drive>/clips/YYYY/MM/DD/<camera> HH-MM-SS <id>.mp4, so recordings are kept for years
//    instead of only the newest clips cached on the internal disk.
//  - Clips that have left the internal cache play straight from the drive.
//  - Keeping (tidy): recordings where something happened are kept as long as the drive allows;
//    recordings where nothing did are removed after 30 days. "Nothing happened" has to pass three
//    checks first: (1) no person, vehicle or animal label and not a doorbell press, (2) no alert
//    and no labelled recording on any camera within 2 minutes of it, (3) a last look at one picture
//    every second with a lower bar than normal labelling. Anything found keeps the recording for
//    good (its new labels go into index.log). Every removal is written to removed.log.
//  - Space: the drive is never filled past 80%. Above that, nothing-happened recordings go first
//    (same checks, newest 7 days excepted), then the oldest event days, until it is back under 75%.
//    Only when recordings are at least half of what is on the drive. The 8%-free rule stays as a last resort.
//  - Once a night, the dashboard's settings are copied to <drive>/settings/<date>/ (last 14 kept).
//    Passwords, sign-in keys and the camera service's database are never copied: they stay only
//    on this computer.
// Setup: ~/homecam/archive.json = { "path": "/Volumes/<drive name>/homecam" }, and an empty file
// named .homecam-archive in that folder. Without the marker (drive unplugged) nothing is written,
// so recordings never fill the internal disk by accident.
const fs = require('fs');
const os = require('os');
const path = require('path');
const stars = require('./stars');

const DIR = process.env.HOMECAM_DIR || path.join(os.homedir(), 'homecam');
const CONF = path.join(DIR, 'archive.json');
const KEEP_FREE = 0.08;          // last resort: keep at least 8% of the drive free
const SOFT_FULL = 0.80, SOFT_BACK = 0.75;   // tidy keeps the drive under 80% used, back to 75%
const PLAIN_DAYS = +(process.env.HOMECAM_ARCHIVE_PLAIN_DAYS || 30);   // nothing-happened recordings kept this long
const NEAR = 2 * 60e3;           // an alert or labelled recording this close keeps a recording
const DEEP_PER_RUN = 300;        // last looks per night (about a second of work per second of video)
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
      fs.appendFileSync(path.join(r, 'index.log'), JSON.stringify({ id, camera: c.camera, start: c.start, dur: c.dur, kind: c.kind, file: path.relative(r, path.join(dir, name + '.mp4')), tags }) + '\n');
      index.set(id, path.join(dir, name + '.mp4')); copied++;
    }
    backupSettings(r);
    lastError = null;
  } catch (e) { lastError = String(e.message || e); }
  finally { busy = false; }
  lastRun = Date.now();
}

// ---- tidy: keep what matters as long as possible, drop recordings where nothing happened ----
let tidyBusy = false, tidyDay = null, tidyLast = null;
const used = r => { const s = fs.statfsSync(r); return 1 - s.bavail / s.blocks; };
function readIndex(r) {
  const by = new Map();
  let lines = []; try { lines = fs.readFileSync(path.join(r, 'index.log'), 'utf8').split('\n'); } catch {}
  for (const l of lines) { if (!l) continue; try { const e = JSON.parse(l); const cur = by.get(e.id); by.set(e.id, cur ? { ...cur, ...e, tags: [...new Set([...(cur.tags || []), ...(e.tags || [])])] } : e); } catch {} }
  return by;
}
function removeClip(r, e, reason) {
  const f = path.join(r, e.file);
  for (const p of [f, f.replace(/\.mp4$/, '.jpg')]) fs.rmSync(p, { force: true });
  try { const d = path.dirname(f); if (!fs.readdirSync(d).length) fs.rmdirSync(d); } catch {}
  fs.appendFileSync(path.join(r, 'removed.log'), JSON.stringify({ at: Date.now(), id: e.id, camera: e.camera, start: e.start, file: e.file, reason }) + '\n');
  index.delete(e.id);
}
// opts: { store: labeler's clips, alerts: alert history, recheck(file, dur) -> labels | null }
async function tidy(opts, force) {
  const r = ready(); if (!r || tidyBusy) return;
  const now = new Date(), day = now.toDateString();
  const full = used(r) > SOFT_FULL;
  if (!full && !force && (tidyDay === day || now.getHours() < 2 || now.getHours() >= 6)) return;   // nightly, 2-6 am
  tidyBusy = true;
  const out = { at: Date.now(), checked: 0, kept: 0, removed: 0, freedGB: 0, usedPct: 0 };
  try {
    if (root !== r) { root = r; scan(r); }
    const all = [...readIndex(r).values()].filter(e => index.has(e.id)).sort((a, b) => a.start - b.start);
    const store = opts.store || {}, alerts = opts.alerts || [];
    const kindOf = e => e.kind || (store[e.id] || {}).kind || '';
    const event = e => (e.tags || []).length > 0 || kindOf(e) === 'ding' || Object.keys((store[e.id] || {}).labels || {}).length > 0;
    // labels that came after the copy (the copy waits only 30 minutes for them) go into index.log,
    // nightly, while the labeler still has them (it keeps 30 days)
    for (const e of all) {
      const l = (store[e.id] || {}).labels || {};
      if ((e.tags || []).length || !Object.keys(l).length) continue;
      e.tags = Object.entries(l).map(([k, v]) => k + (typeof v === 'number' ? ' ' + Math.round(v * 100) + '%' : ''));
      fs.appendFileSync(path.join(r, 'index.log'), JSON.stringify({ id: e.id, tags: e.tags, late: true }) + '\n');
    }
    // times of events and alerts, sorted, for a quick "anything within 2 minutes?"
    const times = [...all.filter(event).map(e => e.start),
      ...alerts.filter(a => a.camera && ['doorbell', 'person', 'vehicle', 'animal'].includes(a.kind)).map(a => a.at)].sort((a, b) => a - b);
    const near = e => { let lo = 0, hi = times.length; while (lo < hi) { const m = (lo + hi) >> 1; if (times[m] < e.start - NEAR) lo = m + 1; else hi = m; }
      return lo < times.length && times[lo] <= e.start + NEAR; };
    const sizeOf = e => { try { return fs.statSync(path.join(r, e.file)).size; } catch { return 0; } };
    // the three checks; a recording passes only if nothing was found by any of them
    const nothingHappened = async e => {
      if (event(e) || near(e)) return false;
      if (out.checked >= DEEP_PER_RUN) return false;
      out.checked++;
      const labels = await opts.recheck(path.join(r, e.file), e.dur || (store[e.id] || {}).dur);
      if (labels === null) return false;
      const tags = Object.entries(labels).map(([k, v]) => k + ' ' + Math.round(v * 100) + '%');
      if (tags.length) { fs.appendFileSync(path.join(r, 'index.log'), JSON.stringify({ id: e.id, tags, rechecked: Date.now() }) + '\n'); e.tags = tags; out.kept++; return false; }
      return true;
    };
    const drop = (e, why) => { if (stars.has(e.id)) return; out.freedGB += sizeOf(e) / 1e9; removeClip(r, e, why); out.removed++; };
    // 1. nothing-happened recordings older than PLAIN_DAYS
    const cutoff = Date.now() - PLAIN_DAYS * 864e5;
    for (const e of all.filter(e => e.start < cutoff)) if (await nothingHappened(e)) drop(e, `nothing found after ${PLAIN_DAYS} days (labels, nearby alerts and events, second-by-second look)`);
    // 2. over 80%: younger nothing-happened ones (the last 7 days excepted), then the oldest event days
    // only when the recordings are what fills it (at least half the used space): a drive shared
    // with other files must never lose events to make room for them
    const st = fs.statfsSync(r), usedBytes = (st.blocks - st.bavail) * st.bsize;
    const ours = all.filter(e => index.has(e.id)).reduce((n, e) => n + sizeOf(e), 0);
    out.recordingsGB = Math.round(ours / 1e8) / 10;
    if (used(r) > SOFT_FULL && ours > usedBytes * 0.5) {
      for (const e of all.filter(e => index.has(e.id) && e.start < Date.now() - 7 * 864e5)) {
        if (used(r) <= SOFT_BACK) break;
        if (await nothingHappened(e)) drop(e, 'drive over 80%: nothing found (all three checks)');
      }
      for (const e of all.filter(e => index.has(e.id) && e.start < Date.now() - 864e5)) {
        if (used(r) <= SOFT_BACK) break;
        drop(e, 'drive over 80%: oldest recordings go first');
      }
    }
    out.usedPct = Math.round(used(r) * 100); out.freedGB = Math.round(out.freedGB * 10) / 10;
    tidyDay = day; tidyLast = out;
    if (out.removed || out.kept) console.log(new Date().toISOString(), 'archive tidy', JSON.stringify(out));
  } catch (e) { lastError = 'tidy: ' + String(e.message || e); }
  finally { tidyBusy = false; }
  return out;
}

function find(id) { const p = root && index.get(String(id)); return p && fs.existsSync(p) ? p : null; }

function status() {
  const r = ready(), out = { configured: !!conf(), connected: !!r, lastRun, lastError, clips: index.size, copiedSinceStart: copied, tidy: tidyLast, keepPlainDays: PLAIN_DAYS };
  if (r) { try { const s = fs.statfsSync(r); out.freeGB = Math.round(s.bavail * s.bsize / 1e9); out.sizeGB = Math.round(s.blocks * s.bsize / 1e9); } catch {} }
  return out;
}

module.exports = { sweep, tidy, find, status, ready };
