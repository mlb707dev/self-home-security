// Starred recordings: the household's own "keep this" list, shared by everyone who opens the app.
// A starred recording is never tidied away: the labeler keeps its record (so it stays in the
// list and plays), the cloud backup keeps it in `keep/` and never expires it, and the drive tidy
// skips it. Stored in ~/homecam/starred.json as { "<clip id>": { at, by } }.
const fs = require('fs'), os = require('os'), path = require('path');
const DIR = process.env.HOMECAM_DIR || path.join(os.homedir(), 'homecam');
const FILE = path.join(DIR, 'starred.json');
let cache = null, cacheAt = 0;

function all() {
  let m = 0; try { m = fs.statSync(FILE).mtimeMs; } catch {}
  if (!cache || m !== cacheAt) { try { cache = JSON.parse(fs.readFileSync(FILE, 'utf8')) || {}; } catch { cache = {}; } cacheAt = m; }
  return cache;
}
const has = id => Object.prototype.hasOwnProperty.call(all(), String(id));
const list = () => Object.keys(all());
function set(id, on, by) {
  const s = { ...all() }; id = String(id);
  if (on) s[id] = s[id] || { at: Date.now(), by: by || null }; else delete s[id];
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s)); fs.renameSync(tmp, FILE);
  cache = s; try { cacheAt = fs.statSync(FILE).mtimeMs; } catch {}
  return !!on;
}
module.exports = { all, has, list, set };
