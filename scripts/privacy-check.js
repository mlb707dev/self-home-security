#!/usr/bin/env node
// Privacy check for this public repository. Fails (exit 1) if a file, file name or commit
// message contains something personal: keys, tokens, home or private IPs, tailnet names,
// personal email addresses, home folder paths, prices or plan names, or statements of what
// someone personally owns.
//
// Usage:
//   node scripts/privacy-check.js                 scan HEAD's files and every commit message in HEAD
//   node scripts/privacy-check.js <commit> [<range>]   scan that commit's files and messages in <range>
//
// Extra private patterns (one regular expression per line, case-insensitive, # for comments)
// are read from $PRIVACY_PATTERNS or ~/.config/self-home-security/private-patterns.txt when
// present. Keep that file out of this repository: it names the things that must never appear.
'use strict';
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const git = (...a) => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

const RULES = [
  ['private key block', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['GitHub token', /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}/],
  ['AWS key', /\bAKIA[0-9A-Z]{16}\b/],
  ['API key', /\bsk-[A-Za-z0-9_-]{20,}|\bxox[abprs]-[A-Za-z0-9-]{10,}|\btskey-[A-Za-z0-9-]{10,}/],
  ['hard-coded secret', /\b(password|passwd|secret|token|api[_-]?key)\s*[:=]\s*["'][^"'\s]{12,}["']/i],
  ['private IP address', /\b(192\.168|10\.\d{1,3}|172\.(1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/],
  ['Tailscale address', /\b100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b/],
  ['tailnet name', /\b[a-z0-9-]+\.tail[0-9a-f]{4,}\.ts\.net\b|\btail[0-9a-f]{4,}\.ts\.net\b/i],
  ['home folder path', /\/(Users|home)\/(?!<|\$|__)[A-Za-z0-9._-]+/],
  ['email address', /\b[A-Za-z0-9._%+-]+@(?!(users\.noreply\.github\.com|anthropic\.com|example\.(com|org|net))\b)[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/],
  ['Mac model identifier', /\b(MacBookPro|MacBookAir|Macmini|iMac)\d{1,2},\d\b/],
  ['price', /\$\d+\.\d\d\b/],
  ['camera plan name', /\b(Ring\s+(Protect|Multi|Home)\s*(Plan|Basic|Plus|Pro|Premium)?|Arlo\s+Secure|Nest\s+Aware|Eufy\s+Security\s+Plan|Cam\s+Plus|Blink\s+(Basic|Plus))\b/i],
  ['personal ownership', /\b(my|our)\s+(own\s+)?(ring|arlo|eufy|nest|wyze|reolink|blink|amcrest)\b/i],
  ['renewal date', /\brenew(s|al)?\b[^\n]{0,40}\b20\d\d\b/i],
];

function privateRules() {
  const f = process.env.PRIVACY_PATTERNS || path.join(os.homedir(), '.config', 'self-home-security', 'private-patterns.txt');
  let text; try { text = fs.readFileSync(f, 'utf8'); } catch { return []; }
  return text.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'))
    .map((l, i) => ['private pattern #' + (i + 1), new RegExp(l, 'i')]);
}

const rules = RULES.concat(privateRules());
const commit = process.argv[2] || 'HEAD';
const range = process.argv[3] || commit;
const hits = [];
const check = (where, text) => {
  text.split('\n').forEach((line, i) => {
    for (const [name, re] of rules) if (re.test(line)) hits.push(`${where}:${i + 1}: ${name}`);
  });
};

for (const file of git('ls-tree', '-r', '--name-only', commit).split('\n').filter(Boolean)) {
  check('file name ' + file, file);
  const buf = execFileSync('git', ['cat-file', 'blob', `${commit}:${file}`], { maxBuffer: 256 * 1024 * 1024 });
  if (buf.includes(0)) continue;                     // binary (icons)
  check(file, buf.toString('utf8'));
}
const msgs = git('log', '--format=%H%x00%B%x01', range).split('\x01');
for (const m of msgs) {
  const [sha, body] = m.split('\x00'); if (!body) continue;
  check('commit ' + sha.trim().slice(0, 7) + ' message', body);
}

if (hits.length) {
  // Print only where and which rule, never the matched text, so the check itself leaks nothing.
  console.error('Privacy check FAILED (' + hits.length + '):\n  ' + hits.join('\n  '));
  console.error('Remove the personal detail, or move it to the private repository.');
  process.exit(1);
}
console.log(`Privacy check passed (${rules.length} rules, ${rules.length - RULES.length} private).`);
