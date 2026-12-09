// Monthly health recap by email: how the past month went (downtime by kind, the longest outages,
// anything still open) and how things are right now (cameras, batteries, backup, drive).
//  - Recipient only in ~/homecam/recap.json ({ "to": "you@example.com" }); nothing is sent without it.
//  - Sent through the neighborhood mailbox's account (~/homecam/around-mail.json: address and app
//    password) over SMTP with TLS, so no other password is kept on this computer.
//  - watchdog.js sends it on the 1st of each month after 9 am, once. `node recap.js --now` sends a
//    recap of the last 30 days straight away (a test).
const fs = require('fs');
const os = require('os');
const path = require('path');
const tls = require('tls');
const http = require('http');

const DIR = process.env.HOMECAM_DIR || path.join(os.homedir(), 'homecam');
const read = f => { try { return JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')); } catch { return null; } };

const dur = ms => { const m = Math.round(ms / 60e3); return m < 1 ? 'under a minute' : m < 60 ? m + ' min' : m < 1440 ? Math.floor(m / 60) + ' h' + (m % 60 ? ' ' + m % 60 + ' min' : '') : Math.round(m / 144) / 10 + ' days'; };
const day = t => new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const kindOf = k => k === 'dash' ? 'App' : k === 'hub' ? 'Camera hub' : k === 'cloud' ? 'Offsite backup' : k === 'drive' ? 'Recording drive'
  : k === 'power' || k === 'powerlow' ? 'Home power' : k === 'net' ? 'Internet at home' : k === 'offline' ? 'Home computer off' : k === 'quiet' ? 'Camera link' : k === 'disk' ? 'Computer disk' : k === 'powerlow' ? 'Home power'
  : k.startsWith('off|') ? 'Camera down: ' + k.slice(4) : k.startsWith('batt|') ? 'Low battery: ' + k.slice(5) : k.startsWith('miss|') ? 'Missed recordings: ' + k.slice(5) : k;

function health() {
  return new Promise(r => {
    const q = http.get({ host: '127.0.0.1', port: +(process.env.HOMECAM_DASH_PORT || 8090), path: '/health/detail', timeout: 8000 }, res => {
      let b = ''; res.on('data', d => b += d); res.on('end', () => { try { r(JSON.parse(b)); } catch { r(null); } });
    });
    q.on('timeout', () => q.destroy()); q.on('error', () => r(null));
  });
}

// The recap text for [from, to).
async function build(from, to, label) {
  const L = (read('outages.json') || []).filter(o => o.start < to && (!o.end || o.end > from));
  const span = to - from, by = new Map();
  for (const o of L) {
    const ms = Math.min(o.end || Date.now(), to) - Math.max(o.start, from), k = kindOf(o.key);
    const g = by.get(k) || { n: 0, ms: 0 }; g.n++; g.ms += ms; by.set(k, g);
  }
  const core = ['dash', 'hub', 'power', 'quiet', 'net', 'offline'];
  const coreMs = L.filter(o => core.includes(o.key)).reduce((s, o) => s + Math.min(o.end || Date.now(), to) - Math.max(o.start, from), 0);
  const up = Math.max(0, 100 - coreMs / span * 100);
  const h = await health();
  const lines = [`Home security health recap: ${label}`, '',
    `System up: ${up.toFixed(up >= 99.95 ? 2 : 1)}% (home computer, app, camera hub, power, internet and camera link).`,
    L.length ? `${L.length} problem${L.length === 1 ? '' : 's'} noticed, ${L.filter(o => !o.end).length} still open.` : 'No problems noticed. ✅', ''];
  if (by.size) {
    lines.push('By kind:');
    for (const [k, g] of [...by].sort((a, b) => b[1].ms - a[1].ms)) lines.push(`  • ${k}: ${g.n}×, ${dur(g.ms)} in all`);
    lines.push('', 'Longest:');
    for (const o of [...L].sort((a, b) => ((b.end || Date.now()) - b.start) - ((a.end || Date.now()) - a.start)).slice(0, 5))
      lines.push(`  • ${day(o.start)}: ${o.title.replace(/^\S+\s/, '')} (${o.end ? dur(o.end - o.start) : 'still open'})`);
    lines.push('');
  }
  if (h) {
    lines.push('Right now:');
    for (const c of h.cameras || []) lines.push(`  • ${c.name}: ${c.online === false ? 'offline' : 'online'}${c.battery != null ? `, battery ${c.battery}%` : ''}`);
    if (h.drive && h.drive.configured) lines.push(`  • Recording drive: ${h.drive.connected ? 'connected' : 'NOT connected'}`);
    if (h.cloud && h.cloud.configured) lines.push(`  • Offsite backup: ${h.cloud.lastError ? 'having trouble (' + String(h.cloud.lastError).slice(0, 80) + ')' : 'working'}`);
    if (h.diskFreeGB != null) lines.push(`  • Computer disk: ${h.diskFreeGB} GB free`);
  } else lines.push('Right now: the app did not answer while this was written; the watchdog restarts it automatically.');
  lines.push('', 'Full history: open the app → Menu → System health.');
  return lines.join('\n');
}

// Minimal SMTP over TLS (port 465): EHLO, AUTH PLAIN, one message.
function smtp({ host, user, pass }, to, subject, text) {
  return new Promise((resolve, reject) => {
    const s = tls.connect({ host, port: 465, servername: host, timeout: 30e3 });
    let buf = '', step = 0;
    const msg = [`From: Home Security <${user}>`, `To: <${to}>`, `Subject: =?UTF-8?B?${Buffer.from(subject).toString('base64')}?=`,
      `Date: ${new Date().toUTCString()}`, `Message-ID: <${Date.now()}.${Math.random().toString(36).slice(2)}@homecam>`,
      'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '',
      Buffer.from(text).toString('base64').replace(/.{76}/g, '$&\r\n'), '.'].join('\r\n');
    const send = [`EHLO homecam`, `AUTH PLAIN ${Buffer.from(`\0${user}\0${pass}`).toString('base64')}`, `MAIL FROM:<${user}>`, `RCPT TO:<${to}>`, 'DATA', msg, 'QUIT'];
    const want = [220, 250, 235, 250, 250, 354, 250, 221];
    s.on('timeout', () => { s.destroy(); reject(new Error('mail server timed out')); });
    s.on('error', reject);
    s.on('data', d => {
      buf += d;
      const lines = buf.split('\r\n'); buf = lines.pop();
      for (const l of lines) {
        if (/^\d{3}-/.test(l)) continue;   // more lines of the same reply
        const code = +l.slice(0, 3);
        if (code !== want[step]) { s.destroy(); return reject(new Error(`mail server said ${l.slice(0, 120).replace(/[A-Za-z0-9+/=]{30,}/g, '…')}`)); }
        if (step === send.length) { s.end(); return resolve(); }
        s.write(send[step++] + '\r\n');
      }
    });
  });
}

async function send(from, to, label) {
  const r = read('recap.json'), m = read('around-mail.json');
  if (!r || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.to || '')) throw new Error('no recipient in recap.json');
  if (!m || !m.user || !m.pass) throw new Error('no sending mailbox set up (Around you → Nextdoor and Ring Neighbors)');
  const host = r.smtp || (/gmail|googlemail/i.test(m.host || m.user) ? 'smtp.gmail.com' : String(m.host || '').replace(/^imap\./, 'smtp.'));
  await smtp({ host, user: m.user, pass: m.pass }, r.to, `🏠 Home security recap: ${label}`, await build(from, to, label));
}

// The previous calendar month, e.g. called on Dec 1 -> November.
function lastMonth(now = new Date()) {
  const to = new Date(now.getFullYear(), now.getMonth(), 1).getTime(), from = new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime();
  return { from, to, label: new Date(from).toLocaleDateString('en-US', { month: 'long', year: 'numeric' }), key: new Date(from).toISOString().slice(0, 7) };
}

module.exports = { build, send, lastMonth };

if (require.main === module && process.argv.includes('--now')) {
  const to = Date.now(), from = to - 30 * 864e5;
  send(from, to, `last 30 days (to ${day(to)})`).then(() => console.log('recap sent'), e => { console.error('recap failed: ' + e.message); process.exit(1); });
}
