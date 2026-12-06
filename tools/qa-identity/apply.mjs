// Swaps the app identity to the QA bundle so a debug build can be installed
// over com.dshm.dshmstartupqa on this machine. Run restore.mjs afterwards.
// The signing block must live in qa-signing.json (see README.md); it is
// machine specific and deliberately not committed.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const BACKUP = path.join(HERE, 'backup');
const SIGNING = process.env.QA_SIGNING ?? path.join(HERE, 'qa-signing.json');
const FILES = ['AppScope/app.json5', 'build-profile.json5',
  'entry/src/main/resources/base/profile/agent_config.json',
  'entry/src/main/resources/base/profile/shortcuts_config.json'];
const FROM = 'com.dshm.dshclient';
const TO = 'com.dshm.dshmstartupqa';
const KEYS = ['certpath', 'keyPassword', 'profile', 'storeFile', 'storePassword'];
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
fs.rmSync(BACKUP, { recursive: true, force: true });
fs.mkdirSync(BACKUP, { recursive: true });
const manifest = [];
for (const rel of FILES) {
  const src = path.join(ROOT, rel);
  const text = fs.readFileSync(src, 'utf8');
  const target = path.join(BACKUP, rel.replace(/[\\/]/g, '__'));
  fs.writeFileSync(target, text);
  manifest.push({ rel, backup: path.relative(ROOT, target), sha: sha(text) });
  if (text.includes(FROM)) { fs.writeFileSync(src, text.split(FROM).join(TO)); }
}
fs.writeFileSync(path.join(BACKUP, 'manifest.json'), JSON.stringify(manifest, null, 2));
const signing = JSON.parse(fs.readFileSync(SIGNING, 'utf8'));
const profilePath = path.join(ROOT, 'build-profile.json5');
let profileText = fs.readFileSync(profilePath, 'utf8');
for (const key of KEYS) {
  const value = signing[key];
  if (typeof value !== 'string') { continue; }
  const re = new RegExp('(' + key + "\\s*:\\s*)'[^']*'", 'g');
  if ((profileText.match(re) ?? []).length < 1) { throw new Error('signing key missing: ' + key); }
  profileText = profileText.replace(re, (whole, head) => head + "'" + value + "'");
}
fs.writeFileSync(profilePath, profileText);
console.log(JSON.stringify({ ok: true, patched: manifest.map((row) => row.rel) }));