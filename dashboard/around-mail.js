// Neighborhood apps by email: Nextdoor and Ring Neighbors have no public feed, but both send
// email (Nextdoor: urgent alerts and, if chosen, each new post; Ring Neighbors: a weekly digest).
// The home computer reads those emails from a mailbox (IMAP over TLS, read-only: nothing is marked
// read, moved or deleted) and shows each one in Around you, tagged with the app it came from.
//  - Settings only in ~/homecam/around-mail.json (mailbox, app password, senders). The password
//    is never sent back to any page.
//  - Only messages from the listed senders are fetched, from the last 14 days, at most every 2 min.
//  - What was found is kept in ~/homecam/around-mail-items.json (14 days).
// A dedicated mailbox that the neighborhood emails are forwarded to is the safer choice: then this
// computer never holds the password to anyone's personal email.
const fs = require('fs');
const os = require('os');
const path = require('path');
const tls = require('tls');

const DIR = process.env.HOMECAM_DIR || path.join(os.homedir(), 'homecam');
const CFG = path.join(DIR, 'around-mail.json');
const ITEMS = path.join(DIR, 'around-mail-items.json');
const EVERY = 2 * 60e3, KEEP = 14 * 864e5;
const APPS = [   // sender match -> label shown on the post
  { re: /nextdoor/i, tag: 'Nextdoor' },
  { re: /ring\.com|neighbors/i, tag: 'Ring Neighbors' },
];
const DEFAULT_SENDERS = ['nextdoor.com', 'ring.com'];
let lastCheck = 0, lastError = null, busy = false, onNew = null;

const folderFor = cfg => cfg.folder || (/(^|\.)gmail\.com$|googlemail/i.test(cfg.host || '') ? '[Gmail]/All Mail' : 'INBOX');
function readCfg() { try { return JSON.parse(fs.readFileSync(CFG, 'utf8')); } catch { return null; } }
function readItems() { try { return JSON.parse(fs.readFileSync(ITEMS, 'utf8')); } catch { return []; } }
function save(file, data) { fs.writeFileSync(file + '.tmp', JSON.stringify(data), { mode: 0o600 }); fs.renameSync(file + '.tmp', file); }

function setConfig(input) {
  const cur = readCfg() || {};
  const user = String(input.user || '').trim().slice(0, 120);
  if (input.off) { fs.rmSync(CFG, { force: true }); lastError = null; return status(); }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(user)) throw new Error('enter the mailbox address');
  const host = String(input.host || (cur.user === user && cur.host) || guessHost(user))   // a different mailbox gets its own server.trim().toLowerCase().slice(0, 100);
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) throw new Error('bad mail server name');
  const pass = String(input.pass || '').replace(/\s+/g, '') || (cur.user === user ? cur.pass : '');
  if (!pass) throw new Error('enter the app password');
  const senders = (Array.isArray(input.senders) && input.senders.length ? input.senders : cur.senders || DEFAULT_SENDERS)
    .map(s => String(s || '').trim().toLowerCase().replace(/[^a-z0-9.@_-]/g, '')).filter(s => s.length > 2).slice(0, 8);
  save(CFG, { user, pass, host, port: 993, senders });
  lastError = null; lastCheck = 0;
  return status();
}
const guessHost = u => /@(gmail|googlemail)\.com$/i.test(u) ? 'imap.gmail.com' : /@(icloud|me|mac)\.com$/i.test(u) ? 'imap.mail.me.com'
  : /@(outlook|hotmail|live)\.com$/i.test(u) ? 'outlook.office365.com' : /@yahoo\.com$/i.test(u) ? 'imap.mail.yahoo.com' : 'imap.' + u.split('@')[1];

function status() {
  const c = readCfg();
  return { configured: !!c, user: c ? c.user : null, host: c ? c.host : null, senders: c ? c.senders : DEFAULT_SENDERS,
    lastCheck: lastCheck || null, lastError, found: readItems().length };
}

// ---- a minimal IMAP client: one command at a time, literals collected as raw bytes ----
function imap(cfg) {
  return new Promise((resolve, reject) => {
    const sock = tls.connect({ host: cfg.host, port: cfg.port || 993, servername: cfg.host, timeout: 30e3 });
    let buf = Buffer.alloc(0), waiting = null, n = 0, greeted = false;
    const fail = e => { try { sock.destroy(); } catch {} reject(e); };
    sock.on('timeout', () => fail(new Error('mail server did not answer')));
    const WHY = { ENOTFOUND: 'mail server not found (check the address)', ECONNREFUSED: 'mail server refused the connection', ETIMEDOUT: 'mail server did not answer', ECONNRESET: 'mail server hung up' };
    sock.on('error', e => fail(new Error(WHY[e.code] || 'mail server: ' + (e.code || e.message))));
    sock.on('data', d => {
      buf = Buffer.concat([buf, d]);
      if (buf.length > 20e6) return fail(new Error('mail answer too large'));
      if (!greeted) { const i = buf.indexOf('\r\n'); if (i < 0) return; greeted = true; buf = buf.subarray(i + 2); return resolve(api); }
      if (!waiting) return;
      // complete when a line starting with our tag has arrived (outside any literal)
      let p = 0;
      while (p < buf.length) {
        const e = buf.indexOf('\r\n', p); if (e < 0) return;
        const line = buf.toString('latin1', p, e);
        const lit = /\{(\d+)\}$/.exec(line);
        if (lit) { p = e + 2 + +lit[1]; continue; }
        if (line.startsWith(waiting.tag + ' ')) {
          const all = buf.subarray(0, e + 2); buf = buf.subarray(e + 2);
          const w = waiting; waiting = null;
          return /^\S+ OK/i.test(line) ? w.ok(all) : w.no(new Error(line.slice(w.tag.length + 1).replace(/^(NO|BAD)\s*/i, '').slice(0, 120) || 'mail server refused'));
        }
        p = e + 2;
      }
    });
    const api = {
      cmd: text => new Promise((ok, no) => { const tag = 'h' + (++n); waiting = { tag, ok, no }; sock.write(`${tag} ${text}\r\n`); }),
      close: () => { try { sock.write('z LOGOUT\r\n'); sock.end(); } catch {} },
    };
  });
}
const q = s => '"' + String(s).replace(/["\\]/g, '\\$&') + '"';
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// ---- just enough MIME to get the subject, sender, date and readable text of an email ----
function decodeWords(s) {
  return String(s || '').replace(/=\?([^?]+)\?([bq])\?([^?]*)\?=/gi, (_, cs, enc, t) => {
    const b = enc.toLowerCase() === 'b' ? Buffer.from(t, 'base64') : Buffer.from(t.replace(/_/g, ' ').replace(/=([0-9a-f]{2})/gi, (m, h) => String.fromCharCode(parseInt(h, 16))), 'latin1');
    return /utf-?8/i.test(cs) ? b.toString('utf8') : b.toString('latin1');
  }).replace(/\?=\s+=\?/g, '');
}
function splitPart(raw) {
  const i = raw.indexOf('\r\n\r\n'), head = i < 0 ? raw : raw.slice(0, i), body = i < 0 ? '' : raw.slice(i + 4);
  const h = {};
  for (const l of head.replace(/\r\n[ \t]+/g, ' ').split('\r\n')) { const m = /^([\w-]+):\s*(.*)$/.exec(l); if (m && !h[m[1].toLowerCase()]) h[m[1].toLowerCase()] = m[2]; }
  return { h, body };
}
function decodeBody(body, h) {
  const enc = (h['content-transfer-encoding'] || '').toLowerCase(), cs = /charset="?([\w-]+)/i.exec(h['content-type'] || '');
  let b;
  if (enc === 'base64') b = Buffer.from(body.replace(/\s+/g, ''), 'base64');
  else if (enc === 'quoted-printable') b = Buffer.from(body.replace(/=\r?\n/g, '').replace(/=([0-9A-Fa-f]{2})/g, (m, x) => String.fromCharCode(parseInt(x, 16))), 'latin1');
  else b = Buffer.from(body, 'latin1');
  return cs && !/utf-?8/i.test(cs[1]) ? b.toString('latin1') : b.toString('utf8');
}
// The best readable text: plain text if there is one, otherwise the HTML with its tags removed.
function textOf(raw, depth) {
  const { h, body } = splitPart(raw), ct = (h['content-type'] || 'text/plain').toLowerCase();
  if (ct.startsWith('multipart/') && (depth || 0) < 5) {
    const b = /boundary="?([^";]+)"?/i.exec(h['content-type'] || ''); if (!b) return { text: '' };
    const parts = body.split('--' + b[1]).slice(1).filter(p => !p.startsWith('--')).map(p => textOf(p.replace(/^\r\n/, ''), (depth || 0) + 1));
    return parts.find(p => p.plain && p.text) || parts.find(p => p.text) || { text: '' };
  }
  if (ct.startsWith('text/plain')) return { text: decodeBody(body, h), plain: true };
  if (ct.startsWith('text/html')) {
    const html = decodeBody(body, h);
    const links = [...html.matchAll(/<a\b[^>]*href="(https:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)].map(m => ({ url: m[1].replace(/&amp;/g, '&'), text: m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() }));
    return { text: html.replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/(p|div|tr|h\d|li)>/gi, '\n').replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)), links };
  }
  return { text: '' };
}
// Footer and boilerplate lines that say nothing about the post.
const BOILER = /unsubscribe|notification settings|email preferences|privacy policy|terms of (use|service)|view in (your )?browser|download the app|get the app|©|all rights reserved|this (message|email) was (sent|intended)|you('re| are) receiving|manage (your )?(alerts|emails)|^\s*(reply|thank|share|like)\s*$/i;
function parseMail(raw) {
  const { h } = splitPart(raw);
  const from = decodeWords(h.from || ''), subject = decodeWords(h.subject || '').replace(/\s+/g, ' ').trim();
  const app = APPS.find(a => a.re.test(from));
  const t = textOf(raw);
  const lines = String(t.text || '').split(/\n/).map(l => l.replace(/\s+/g, ' ').trim()).filter(l => l.length > 2 && !BOILER.test(l) && !/^https?:\/\/\S+$/.test(l));
  const body = lines.filter(l => l.toLowerCase() !== subject.toLowerCase()).join(' · ').slice(0, 400);
  // The link to the post itself, so a tap opens that exact post in its app (or website): a post
  // address first, then a "view post / reply" button, then any link to the app's site. Logo,
  // settings and unsubscribe links are never used.
  const cands = [...(t.links || []), ...(String(t.text || '').match(/https:\/\/[^\s<>"')\]]+/g) || []).map(url => ({ url, text: '' }))]
    .filter(l => /nextdoor\.com|ring\.com/i.test(l.url) && !/unsub|settings|preferences|privacy|terms|help|download|app-?store|play\.google/i.test(l.url + ' ' + l.text));
  const score = l => (/nextdoor\.com\/(p|post|news_feed\/\?post)[\/=]|neighbors\.ring\.com\/(n|post|event|alert)s?\//i.test(l.url) ? 4 : 0)
    + (/view( the)? (post|alert)|read (more|the post)|see (the )?(post|more)|reply|comment|open in/i.test(l.text) ? 2 : 0) + (subject && l.text && subject.toLowerCase().includes(l.text.toLowerCase().slice(0, 30)) && l.text.length > 8 ? 2 : 0);
  const best = cands.map((l, i) => ({ ...l, s: score(l), i })).sort((a, b) => b.s - a.s || a.i - b.i)[0];
  const link = best ? best.url : null;
  return { tag: app ? app.tag : (from.replace(/<.*>/, '').replace(/"/g, '').trim().slice(0, 30) || 'Email'), title: subject.slice(0, 200) || body.slice(0, 120) || 'Neighborhood post',
    detail: body, link, time: Date.parse(h.date) || Date.now(), id: (h['message-id'] || '').slice(0, 200),
    // a weekly or daily round-up is reading, not news: it never buzzes phones
    quiet: /digest|weekly|daily|round-?up|recap|this week|top posts|trending/i.test(subject) || undefined };
}

async function check(force) {
  const cfg = readCfg();
  if (!cfg || busy || (!force && Date.now() - lastCheck < EVERY)) return;
  busy = true;
  try {
    const have = readItems().filter(i => i.time > Date.now() - KEEP), seen = new Set(have.map(i => i.uid));
    const c = await imap(cfg);
    try {
      await c.cmd(`LOGIN ${q(cfg.user)} ${q(cfg.pass)}`);
      // Gmail: All Mail, so filters may label the emails and keep them out of the inbox.
      await c.cmd(`EXAMINE ${q(folderFor(cfg))}`);   // read-only: nothing is marked read
      const d = new Date(Date.now() - KEEP), since = `${d.getUTCDate()}-${MON[d.getUTCMonth()]}-${d.getUTCFullYear()}`;
      const fr = cfg.senders.map(s => `FROM ${q(s)}`);
      const who = fr.length === 1 ? fr[0] : fr.slice(1).reduce((acc, f) => `OR ${acc} ${f}`, fr[0]);
      const r = (await c.cmd(`UID SEARCH SINCE ${since} ${who}`)).toString('latin1');
      const uids = (/\* SEARCH([\d ]*)/.exec(r) || [, ''])[1].trim().split(/\s+/).filter(Boolean).map(Number).filter(u => !seen.has(u)).slice(-30);
      const fresh = [];
      for (const uid of uids) {
        const res = await c.cmd(`UID FETCH ${uid} (BODY.PEEK[]<0.400000>)`);
        const s = res.toString('latin1'), m = /\{(\d+)\}\r\n/.exec(s); if (!m) continue;
        const start = Buffer.byteLength(s.slice(0, m.index + m[0].length), 'latin1');
        const item = parseMail(res.subarray(start, start + +m[1]).toString('latin1'));
        fresh.push({ ...item, uid });
      }
      const all = have.concat(fresh).sort((a, b) => b.time - a.time).slice(0, 300);
      save(ITEMS, all);
      if (fresh.length && onNew) { try { onNew(fresh); } catch {} }
    } finally { c.close(); }
    lastError = null;
  } catch (e) { lastError = String(e.message || e).replace(/LOGIN.*/i, 'sign-in refused').slice(0, 160); }
  finally { lastCheck = Date.now(); busy = false; }
}

// Posts for the Around you feed.
function items() {
  return readItems().filter(i => i.time > Date.now() - KEEP).map(i => ({ kind: 'neighbors', tag: i.tag, title: i.title, detail: i.detail,
    link: i.link, source: i.tag + ' email', time: i.time, quiet: i.quiet }));
}

function start(cb) { onNew = cb || null; setTimeout(() => check(), 20e3); setInterval(() => check(), 30e3); }

module.exports = { start, check, status, setConfig, items, parseMail };
