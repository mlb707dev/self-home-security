#!/usr/bin/env node
// Opens the cloud backup (see dashboard/cloud.js) on any computer with Node, without the app.
//
// With the recovery kit (the one line saved in your password manager, starting HCKIT1-):
//   node scripts/cloud-restore.js <kit> --all <folder>
//     downloads every recording as <folder>/<camera> <date time>.mp4 and the settings
//     backup into <folder>/settings/ (nothing is written anywhere else)
//
// With only the older recovery key and files you downloaded from the provider's web console:
//   node scripts/cloud-restore.js <recovery key> <file.hce> [more.hce ...]
//
// To bring a whole home computer back, use the app instead: Recordings and backups → Restore from backup.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const [keyArg, ...rest] = process.argv.slice(2);
if (!keyArg || !rest.length) { console.log('usage: node scripts/cloud-restore.js <kit> --all <folder>\n       node scripts/cloud-restore.js <recovery key> <file.hce> [...]'); process.exit(1); }

if (/^HCKIT1-/.test(keyArg.trim())) {
  if (rest[0] !== '--all' || !rest[1]) { console.log('usage: node scripts/cloud-restore.js <kit> --all <folder>'); process.exit(1); }
  const cloud = require('../dashboard/cloud');
  (async () => {
    cloud.useKit(keyArg);
    const out = path.resolve(rest[1]); fs.mkdirSync(path.join(out, 'settings'), { recursive: true });
    const objs = await cloud.list('');
    let clips = {};
    if (objs.some(o => o.key === 'settings/latest.hcs')) {
      const zip = await cloud.decrypt(await cloud.get('settings/latest.hcs'), 'settings');
      const data = JSON.parse(require('zlib').gunzipSync(zip).toString());
      for (const [rel, b64] of Object.entries(data.files || {})) {
        if (rel.split('/').some(p => p === '..' || p === '')) continue;
        const dst = path.join(out, 'settings', rel); fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.writeFileSync(dst, Buffer.from(b64, 'base64'), { mode: 0o600 });
      }
      try { clips = JSON.parse(Buffer.from(data.files['clips.json'] || '', 'base64').toString() || '{}'); } catch {}
      console.log('settings backup from', new Date(data.at).toLocaleString(), '→', path.join(out, 'settings'));
    }
    const seen = new Set(); let n = 0, failed = 0;
    for (const o of objs.filter(o => /^(star|keep|recent)\/.+\.hce$/.test(o.key)).sort((a, b) => a.key.startsWith('keep') ? -1 : 1)) {
      const id = o.key.replace(/^\w+\/|\.hce$/g, ''); if (seen.has(id)) continue; seen.add(id);
      const r = clips[id] || {}, t = new Date(r.start || o.at);
      const stamp = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')} ${String(t.getHours()).padStart(2, '0')}-${String(t.getMinutes()).padStart(2, '0')}-${String(t.getSeconds()).padStart(2, '0')}`;
      const name = `${String(r.camera || 'camera').replace(/[\/\\:]/g, '-')} ${stamp} ${id.slice(-6)}.mp4`, dst = path.join(out, name);
      if (fs.existsSync(dst)) continue;
      try { fs.writeFileSync(dst, await cloud.decrypt(await cloud.get(o.key), id)); n++; if (n % 25 === 0) console.log(n, 'recordings so far'); }
      catch (e) { failed++; console.log('could not open', id + ':', e.message); }
    }
    console.log(`done: ${n} recordings in ${out}${failed ? `, ${failed} could not be opened` : ''}`);
    process.exit(failed ? 1 : 0);
  })().catch(e => { console.log('stopped:', e.message); process.exit(1); });
} else {
  const key = Buffer.from(fs.existsSync(keyArg) ? fs.readFileSync(keyArg, 'utf8').trim() : keyArg.trim(), 'base64');
  if (key.length !== 32) { console.log('That recovery key is not the right length.'); process.exit(1); }
  let failed = 0;
  for (const f of rest) {
    try {
      const buf = fs.readFileSync(f);
      if (buf.subarray(0, 4).toString() !== 'HCE1') throw new Error('not a backup file');
      const id = path.basename(f).replace(/\.hce$/, '');
      const d = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(4, 16));
      d.setAAD(Buffer.from(id));
      d.setAuthTag(buf.subarray(buf.length - 16));
      const out = f.replace(/\.hce$/, '') + '.mp4';
      fs.writeFileSync(out, Buffer.concat([d.update(buf.subarray(16, buf.length - 16)), d.final()]));
      console.log('opened', path.basename(out));
    } catch (e) { failed++; console.log('could not open', path.basename(f) + ':', e.message.includes('authenticate') ? 'wrong key, or the file was renamed or damaged' : e.message); }
  }
  process.exit(failed ? 1 : 0);
}
