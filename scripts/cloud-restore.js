#!/usr/bin/env node
// Opens clips from the cloud backup (see dashboard/cloud.js).
//   node scripts/cloud-restore.js <recovery key> <file.hce> [more.hce ...]
// Each file is written next to itself as .mp4. The recovery key is the one shown under
// Recordings and backups → Show recovery key (or the contents of ~/homecam/cloud-key).
// Download the .hce files first from your storage provider's web console (recent/ or keep/).
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const [keyArg, ...files] = process.argv.slice(2);
if (!keyArg || !files.length) { console.log('usage: node scripts/cloud-restore.js <recovery key> <file.hce> [...]'); process.exit(1); }
const key = Buffer.from(fs.existsSync(keyArg) ? fs.readFileSync(keyArg, 'utf8').trim() : keyArg.trim(), 'base64');
if (key.length !== 32) { console.log('That recovery key is not the right length.'); process.exit(1); }

let failed = 0;
for (const f of files) {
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
