/** 仅供用户确认后将所选原件复制到当前本机工作区。调用方负责主机、会话和工作区归属。 */
import { util } from '@kit.ArkTS';
import { fileIo as fs } from '@kit.CoreFileKit';
import fileIO from '@ohos.fileio';
import { MAX_ATTACHMENT_BYTES, PickOutcome } from 'platform';
import type { PickedFile } from 'platform';

// 兼容接口 fileIO.openSync 的公开 flags 契约支持 0o100 | 0o200 排他创建。
// 新 fileIo.OpenMode 没有 EXCL，不能用 access() 加 CREATE 模拟这个原子操作。
const CREATE_EXCLUSIVE: number = fs.OpenMode.WRITE_ONLY | fs.OpenMode.CREATE | 0o200 | fs.OpenMode.NOFOLLOW;

export function importableDocument(name: string): boolean {
  return !/[\\/\x00-\x1f\x7f]/.test(name) && /^.+\.(pdf|xlsx|docx?|pptx?|csv|tsv)$/i.test(name);
}

/** 逐段检查目录本身，不枚举目录内容。拒绝相对路径、URI 和任何层级的链接。 */
function workspaceIdentity(path: string): string {
  if (!path.startsWith('/') || path === '/' || /[\\%\x00-\x1f\x7f]/.test(path)) {
    return '';
  }
  let prefix: string = '';
  for (const segment of path.substring(1).split('/')) {
    if (!segment || segment === '.' || segment === '..') {
      return '';
    }
    prefix += '/' + segment;
    const stat: fs.Stat = fs.lstatSync(prefix);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      return '';
    }
  }
  // 目录身份在解码前记录，排他创建前后、写入后和清理时均须一致。
  return String(fileIO.lstatSync(path).dev) + ':' + String(fs.lstatSync(path).ino);
}

/** 回滚前保持原描述符打开，以免删除同名替换文件。 */
function ownsImport(path: string, workspace: string, target: string, fd: number): boolean {
  if (workspaceIdentity(path) !== workspace) {
    return false;
  }
  const entry: fs.Stat = fs.lstatSync(target);
  const opened: fs.Stat = fs.statSync(fd);
  if (entry.isSymbolicLink() || !entry.isFile() || !opened.isFile() || entry.ino !== opened.ino) {
    return false;
  }
  const origin: fileIO.Stat = fileIO.fstatSync(fd);
  const named: fileIO.Stat = fileIO.lstatSync(target);
  return origin.dev === named.dev && origin.ino === named.ino && origin.nlink === 1 && named.nlink === 1;
}

export async function importDocumentCopy(path: string, file: PickedFile, current: () => boolean): Promise<string> {
  let workspace: string = '';
  let target: string = '';
  let fd: number = -1;
  let owned: boolean = false;
  let committed: boolean = false;
  try {
    if (!current() || !importableDocument(file.name) || file.outcome !== PickOutcome.PICKED ||
      !Number.isSafeInteger(file.bytes) || file.bytes <= 0 || file.bytes > MAX_ATTACHMENT_BYTES ||
      (!file.snapshot && file.base64.length !== 4 * Math.ceil(file.bytes / 3))) {
      return '';
    }
    const extension: string = file.name.substring(file.name.lastIndexOf('.')).toLowerCase();
    workspace = workspaceIdentity(path);
    if (!workspace) {
      return '';
    }
    const bytes = file.snapshot ? await file.snapshot.read() : await new util.Base64Helper().decode(file.base64);
    if (!bytes || !current() || bytes.byteLength !== file.bytes || workspaceIdentity(path) !== workspace) {
      return '';
    }
    const name: string = 'DSHM-' + util.generateRandomUUID() + extension;
    target = path + '/' + name;
    fd = fileIO.openSync(target, CREATE_EXCLUSIVE, 0o600);
    if (fd < 0 || !ownsImport(path, workspace, target, fd) || fs.statSync(fd).size !== 0) {
      return '';
    }
    owned = true;
    const backing = bytes.buffer;
    let buffer: ArrayBuffer;
    if (backing instanceof ArrayBuffer && bytes.byteOffset === 0 && backing.byteLength === bytes.byteLength) {
      buffer = backing;
    } else {
      buffer = new ArrayBuffer(bytes.byteLength);
      new Uint8Array(buffer).set(bytes);
    }
    const written: number = await fs.write(fd, buffer);
    if (written !== bytes.byteLength || !current()) {
      return '';
    }
    await fs.fsync(fd);
    if (!current() || !ownsImport(path, workspace, target, fd) || fs.statSync(fd).size !== written) {
      return '';
    }
    committed = true;
    return name;
  } catch (err) {
    return '';
  } finally {
    if (fd >= 0) {
      try {
        if (owned && !committed && ownsImport(path, workspace, target, fd)) {
          fs.unlinkSync(target);
        }
      } catch (err) { /* 工作区或目录项已失效时停止清理 */ }
      try {
        fs.closeSync(fd);
      } catch (err) { /* 不重试关闭可能已被系统回收的描述符 */ }
    }
  }
}
