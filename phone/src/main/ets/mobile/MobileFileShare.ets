import { fileIo as fs, fileUri } from '@kit.CoreFileKit';
import { filePreview } from '@kit.PreviewKit';
import { mimeTypeForName, openFileWithApp } from 'platform';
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

/**
 * 把原件写入独立缓存目录并逐一校验写入长度；任何一步失败都由这里清理目录，
 * 成功返回缓存文件绝对路径，调用方负责在分享/预览/打开结束后延迟清理。
 */
async function stageTransfer(context: common.UIAbilityContext, name: string, bytes: ArrayBuffer,
  current: () => boolean): Promise<string> {
  if (!context.cacheDir || !name.trim() || name === '.' || name === '..' ||
    /[\/\\\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(name) || !current()) return '';
  const dir = context.cacheDir + '/' + SHARE_PREFIX + Date.now().toString() + '-' + util.generateRandomUUID(true);
  const path = dir + '/' + name;
  await fs.mkdir(dir);
  let written = false;
  try {
    if (!current()) return '';
    const file = await fs.open(path, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY);
    try {
      if (!current()) return '';
      if (bytes.byteLength && await fs.write(file.fd, bytes) !== bytes.byteLength) return '';
      if ((await fs.stat(file.fd)).size !== bytes.byteLength) return '';
    } finally {
      await fs.close(file);
    }
    if (!current()) return '';
    written = true;
    return path;
  } finally {
    if (!written) await removeTransfer(dir);
  }
}

export async function shareOriginal(context: common.UIAbilityContext, name: string, bytes: ArrayBuffer,
  current: () => boolean, image: boolean = false, preview: boolean = false): Promise<boolean> {
  const path = await stageTransfer(context, name, bytes, current);
  if (!path) return false;
  const dir = path.substring(0, path.lastIndexOf('/'));
  let shown = false;
  try {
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

/**
 * 「用其他应用打开」：与分享相同的缓存隔离与延迟清理；系统找不到匹配应用或拒绝时
 * 返回 false 并立刻清掉缓存，调用方保留原预览位置。
 */
export async function openOriginalWith(context: common.UIAbilityContext, name: string, bytes: ArrayBuffer,
  current: () => boolean): Promise<boolean> {
  const path = await stageTransfer(context, name, bytes, current);
  if (!path) return false;
  const dir = path.substring(0, path.lastIndexOf('/'));
  let opened = false;
  try {
    if (!current()) return false;
    opened = await openFileWithApp(context, path, mimeTypeForName(name));
    if (!opened) return false;
    setTimeout((): void => { removeTransfer(dir); }, CACHE_LIFE);
    return true;
  } finally {
    if (!opened) await removeTransfer(dir);
  }
}
