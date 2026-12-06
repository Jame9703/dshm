import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const BACKUP = path.join(HERE, 'backup');
const manifest = JSON.parse(fs.readFileSync(path.join(BACKUP, 'manifest.json'), 'utf8'));
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
let restored = 0;
for (const row of manifest) {
  const text = fs.readFileSync(path.join(ROOT, row.backup), 'utf8');
  if (sha(text) !== row.sha) { throw new Error('backup drift: ' + row.rel); }
  fs.writeFileSync(path.join(ROOT, row.rel), text);
  restored += 1;
}
fs.rmSync(BACKUP, { recursive: true, force: true });
console.log(JSON.stringify({ restored, ok: true }));