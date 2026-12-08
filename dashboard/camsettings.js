// Per-camera settings, kept on the home computer in ~/homecam/camera-settings.json:
//  - zones: areas to watch, and areas to ignore (a street, a neighbour's yard), drawn on the
//    camera picture. A detection counts where its box touches the ground (bottom centre).
//  - sensitivity: how sure and how big a detection must be (low = fewer, high = more).
//  - show: which kinds of event appear in the timeline.
//  - before / after: seconds kept around each event for clips this computer records.
//  - record: whether this computer records the camera itself (recorder.js).
//  - warm: keep a wired camera's stream on all the time, so its recordings include the "before"
//    seconds from before the motion (the camera hub's prebuffer). Ignored for battery cameras.
//  - also: other cameras to record at the same time ("linked" cameras, e.g. a doorbell and the
//    driveway camera that sees the same visitor arrive).
// These filter what the dashboard shows. The camera's own motion settings stay in the maker's app.
const fs = require('fs');
const os = require('os');
const path = require('path');

const FILE = path.join(process.env.HOMECAM_DIR || path.join(os.homedir(), 'homecam'), 'camera-settings.json');
const DEFAULT = { sensitivity: 'medium', zones: [], show: { person: true, vehicle: true, animal: true, motion: true }, before: 5, after: 30, record: true, warm: false, also: [] };
const LEVELS = {
  low:    { min: 0.6, strong: 0.85, vmin: 0.7, area: 0.004 },
  medium: { min: 0.5, strong: 0.75, vmin: 0.6, area: 0 },
  high:   { min: 0.4, strong: 0.65, vmin: 0.5, area: 0 },
};
const BEFORE = [0, 5, 10, 15, 30], AFTER = [5, 10, 15, 30, 60, 120];

let cache = null, cacheAt = 0;
function readAll() {
  if (cache && Date.now() - cacheAt < 2000) return cache;
  try { cache = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { cache = {}; }
  cacheAt = Date.now();
  return cache;
}
const withDefaults = s => ({ ...DEFAULT, ...(s || {}), show: { ...DEFAULT.show, ...((s || {}).show || {}) }, zones: (s || {}).zones || [], also: (s || {}).also || [] });
const get = name => withDefaults(readAll()[name]);
function all(names) { const raw = readAll(), out = {}; for (const n of new Set([...(names || []), ...Object.keys(raw)])) out[n] = withDefaults(raw[n]); return out; }

const num = v => Math.round(Math.min(1, Math.max(0, +v || 0)) * 1000) / 1000;
function clean(s) {
  s = s && typeof s === 'object' ? s : {};
  const zones = (Array.isArray(s.zones) ? s.zones : []).slice(0, 8).map((z, i) => ({
    name: String(z && z.name || '').replace(/[^\p{L}\p{N} .'-]/gu, '').trim().slice(0, 30) || `Zone ${i + 1}`,
    type: z && z.type === 'ignore' ? 'ignore' : 'watch',
    pts: (Array.isArray(z && z.pts) ? z.pts : []).slice(0, 20).filter(p => Array.isArray(p) && p.length === 2).map(p => [num(p[0]), num(p[1])]),
  })).filter(z => z.pts.length >= 3);
  const show = {};
  for (const k of Object.keys(DEFAULT.show)) show[k] = !(s.show && s.show[k] === false);
  return {
    sensitivity: LEVELS[s.sensitivity] ? s.sensitivity : DEFAULT.sensitivity,
    zones, show,
    before: BEFORE.includes(+s.before) ? +s.before : DEFAULT.before,
    after: AFTER.includes(+s.after) ? +s.after : DEFAULT.after,
    record: s.record !== false,
    warm: s.warm === true,
    also: [...new Set((Array.isArray(s.also) ? s.also : []).filter(n => typeof n === 'string' && n.trim()).map(n => n.slice(0, 60)))].slice(0, 8),
  };
}
function set(name, s) {
  const raw = { ...readAll() };
  raw[name] = clean(s);
  fs.writeFileSync(FILE + '.tmp', JSON.stringify(raw, null, 1), { mode: 0o600 });
  fs.renameSync(FILE + '.tmp', FILE);
  cache = raw; cacheAt = Date.now();
  return withDefaults(raw[name]);
}

function inPoly([x, y], pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
// Detection filter for labelling: d = { c, s, b: [x, y, w, h] } with b as fractions of the picture.
function options(s) {
  const L = LEVELS[s.sensitivity] || LEVELS.medium;
  const watch = s.zones.filter(z => z.type === 'watch'), ignore = s.zones.filter(z => z.type === 'ignore');
  return { ...L, keep: d => {
    const [x, y, w, h] = d.b;
    if (w * h < L.area) return false;
    const foot = [x + w / 2, Math.min(1, y + h)];
    if (ignore.some(z => inPoly(foot, z.pts))) return false;
    return !watch.length || watch.some(z => inPoly(foot, z.pts));
  } };
}

module.exports = { get, all, set, options, clean, LEVELS, BEFORE, AFTER, DEFAULT };
