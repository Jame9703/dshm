import { fileIo as fs } from '@kit.CoreFileKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';

/**
 * Mirror dsh-attachment-local's immutable file aliases. Only the session hub
 * resolves references. Never search a workspace or use paths from messages.
 */
export async function readStoredDocument(filesDir: string, hash: string, name: string, size: number,
  current: () => boolean, imageObject: boolean = false): Promise<Uint8Array | undefined> {
  if (!current() || !filesDir.startsWith('/') || filesDir === '/' || !/^[0-9a-f]{64}$/.test(hash) ||
    !name || name === '.' || name === '..' || /[\\/:*?"<>|\x00-\x1f\x7f]/.test(name) ||
    !Number.isSafeInteger(size) || size <= 0 || size > 16 * 1024 * 1024) { return undefined; }
  let file: fs.File | undefined = undefined;
  try {
    let root: string = filesDir;
    // Image uploads point at normalized, immutable objects. Only the authenticated
    // upload receipt chooses that layout, never a filename or a user-supplied path.
    const segments: string[] = ['dsh', 'home', 'attachments', 'v1', imageObject ? 'objects' : 'files', hash.slice(0, 2)];
    if (!imageObject) { segments.push(hash); }
    for (const segment of segments) {
      root += '/' + segment;
      const dir = await fs.lstat(root);
      if (!current() || dir.isSymbolicLink() || !dir.isDirectory()) { return undefined; }
    }
    const path = root + '/' + (imageObject ? hash : name);
    const entry = await fs.lstat(path);
    if (!current() || !entry.isFile() || entry.isSymbolicLink() || entry.size !== size) { return undefined; }
    file = await fs.open(path, fs.OpenMode.READ_ONLY | fs.OpenMode.NOFOLLOW);
    const opened = await fs.stat(file.fd);
    if (!current() || !opened.isFile() || entry.ino !== opened.ino || opened.size !== size) { return undefined; }
    const bytes = new Uint8Array(size);
    const buffer = new ArrayBuffer(Math.min(size, 256 * 1024));
    let offset = 0;
    while (offset < size) {
      const length = Math.min(buffer.byteLength, size - offset);
      const count = await fs.read(file.fd, buffer, { offset: offset, length: length });
      if (!current() || count <= 0 || count > length) { return undefined; }
      bytes.set(new Uint8Array(buffer, 0, count), offset);
      offset += count;
    }
    if ((await fs.stat(file.fd)).size !== size || !current()) { return undefined; }
    const digest = cryptoFramework.createMd('SHA256');
    await digest.update({ data: bytes });
    const result = await digest.digest();
    let actual = '';
    for (let i = 0; i < result.data.length; i++) {
      actual += result.data[i].toString(16).padStart(2, '0');
    }
    return current() && actual === hash ? bytes : undefined;
  } catch (_err) {
    return undefined;
  } finally {
    if (file) {
      try { await fs.close(file); } catch (_err) { /* Never retry a recycled descriptor. */ }
    }
  }
}
