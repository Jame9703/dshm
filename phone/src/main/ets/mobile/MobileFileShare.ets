import { fileIo as fs, fileUri } from '@kit.CoreFileKit';
import { filePreview } from '@kit.PreviewKit';
import { mimeTypeForName } from 'platform';
import { systemShare } from '@kit.ShareKit';
import { uniformTypeDescriptor as utd } from '@kit.ArkData';
import type { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';

const CACHE_LIFE: number = 60 * 60 * 1000;
const SHARE_PREFIX: string = 'dshm-share-';

// The receiver can still be reading after the chooser has closed. Never
// replace an earlier transfer with a later file that has the same name.
async function removeTransfer(dir: string): Promise<void> {
  try { await fs.rmdir(dir); } catch (_err) { /* Cache evicted, or retry at next launch. */ }
}

export async function pruneFileShares(cache: string): Promise<void> {
  if (!cache) return;
  try {
    const cutoff = Date.now() - CACHE_LIFE;
    for (const leaf of await fs.listFile(cache)) {
      if (!/^dshm-share-[0-9]{13}-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(leaf)) continue;
      if (Number(leaf.slice(SHARE_PREFIX.length, SHARE_PREFIX.length + 13)) <= cutoff) {
        await removeTransfer(cache + '/' + leaf);
      }
    }
  } catch (_err) { /* Cache cleanup is best effort. */ }
}

export async function shareOriginal(context: common.UIAbilityContext, name: string, bytes: ArrayBuffer,
  current: () => boolean, image: boolean = false, preview: boolean = false): Promise<boolean> {
  if (!context.cacheDir || !name.trim() || name === '.' || name === '..' ||
    /[\/\\\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(name) || !current()) return false;
  const dir = context.cacheDir + '/' + SHARE_PREFIX + Date.now().toString() + '-' + util.generateRandomUUID(true);
  const path = dir + '/' + name;
  await fs.mkdir(dir);
  let shown = false;
  try {
    if (!current()) return false;
    const file = await fs.open(path, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY);
    try {
      if (!current()) return false;
      if (bytes.byteLength && await fs.write(file.fd, bytes) !== bytes.byteLength) return false;
      if ((await fs.stat(file.fd)).size !== bytes.byteLength) return false;
    } finally {
      await fs.close(file);
    }
    if (!current()) return false;
    if (preview) {
      const uri = fileUri.getUriFromPath(path);
      if (!(await filePreview.canPreview(context, uri)) || !current()) { return false; }
      await filePreview.openPreview(context, { uri: uri, title: name, mimeType: mimeTypeForName(name) });
      shown = true;
      setTimeout((): void => { removeTransfer(dir); }, CACHE_LIFE);
      return true;
    }
    const record: systemShare.SharedRecord = {
      utd: image ? utd.UniformDataType.IMAGE : utd.UniformDataType.FILE,
      uri: fileUri.getUriFromPath(path), title: name
    };
    const controller = new systemShare.ShareController(new systemShare.SharedData(record));
    await controller.show(context, {
      selectionMode: systemShare.SelectionMode.SINGLE,
      previewMode: systemShare.SharePreviewMode.DEFAULT
    });
    shown = true;
    setTimeout((): void => { removeTransfer(dir); }, CACHE_LIFE);
    return true;
  } finally {
    if (!shown) await removeTransfer(dir);
  }
}
