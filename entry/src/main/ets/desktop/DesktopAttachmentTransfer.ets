import { common } from '@kit.AbilityKit';
import { unifiedDataChannel, uniformTypeDescriptor } from '@kit.ArkData';
import { util } from '@kit.ArkTS';
import { fileIo } from '@kit.CoreFileKit';
import { getString, randomUuid } from 'connection';
import { SESSION_ATTACHMENT_ENDPOINT } from 'dshcompat';
import { mimeTypeForName, safeDownloadName, saveCachedDownload, uriFromPath } from 'platform';
import type { DesktopMediaAttachment } from './DesktopAttachments';
import type { DesktopHostActions } from './DesktopHostActions';
import { copyDesktopImageBytes } from './DesktopReferenceActions';

const DRAG_FILE_LIFETIME: number = 5 * 60 * 1000;
const DRAG_ROOT: string = '/assistant-image-drag';
const DRAG_DIRECTORY_ID: RegExp = new RegExp('^[0-9a-f-]{36}$', 'i');

export enum DesktopAttachmentAction {
  COPY = 'copy',
  DOWNLOAD = 'download'
}

export interface DesktopAttachmentOwner {
  host: DesktopHostActions;
  sessionId: string;
  row: DesktopMediaAttachment;
  current: () => boolean;
}

export async function readDesktopAttachmentBytes(host: DesktopHostActions | undefined, sessionId: string,
  row: DesktopMediaAttachment): Promise<ArrayBuffer | undefined> {
  if (host === undefined || !sessionId || row.reference === undefined) { return undefined; }
  const responseLimit = row.bytes > 0 ? Math.min(100 * 1024 * 1024, Math.ceil(row.bytes / 3) * 4 + 4096) : undefined;
  const result = await host.call(SESSION_ATTACHMENT_ENDPOINT, { 'sessionId': sessionId, 'attachment': row.reference },
    30000, responseLimit);
  const data = result.ok ? getString(result.value, 'data') : undefined;
  if (!data) { return undefined; }
  const bytes = await new util.Base64Helper().decode(data);
  if (!bytes.byteLength || (row.bytes > 0 && bytes.byteLength !== row.bytes)) { return undefined; }
  const array = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(array).set(bytes);
  return array;
}

async function writeAttachment(path: string, bytes: ArrayBuffer): Promise<void> {
  const file = await fileIo.open(path, fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
  try {
    if (await fileIo.write(file.fd, bytes) !== bytes.byteLength) { throw new Error('Image snapshot incomplete'); }
  } finally {
    await fileIo.close(file);
  }
}

export async function runDesktopAttachmentAction(context: common.Context, source: DesktopAttachmentOwner,
  action: DesktopAttachmentAction): Promise<boolean> {
  const bytes = await readDesktopAttachmentBytes(source.host, source.sessionId, source.row);
  if (!source.current()) { return false; }
  if (bytes === undefined) { throw new Error('Original image unavailable'); }
  if (action === DesktopAttachmentAction.COPY) {
    await copyDesktopImageBytes(bytes, source.current);
    return source.current();
  }
  const cache = context.cacheDir + '/assistant-image-' + randomUuid();
  try {
    await writeAttachment(cache, bytes);
    if (!source.current()) { return false; }
    return (await saveCachedDownload(context, cache, source.row.name)).length > 0;
  } finally {
    await fileIo.unlink(cache).catch((): void => {});
  }
}

async function removeDragFile(directory: string, file: string): Promise<void> {
  if (file) { await fileIo.unlink(file).catch((): void => {}); }
  await fileIo.rmdir(directory).catch((): void => {});
}

async function pruneDragFiles(root: string): Promise<void> {
  try {
    const directories = await fileIo.listFile(root);
    const before = Math.floor((Date.now() - DRAG_FILE_LIFETIME) / 1000);
    for (const name of directories) {
      if (!DRAG_DIRECTORY_ID.test(name)) { continue; }
      const path = root + '/' + name;
      const stat = await fileIo.stat(path).catch((): undefined => undefined);
      if (stat?.isDirectory() && stat.mtime < before) { await fileIo.rmdir(path).catch((): void => {}); }
    }
  } catch (_) {}
}

async function loadAttachmentDrag(context: common.Context, source: DesktopAttachmentOwner):
  Promise<unifiedDataChannel.UnifiedData | null> {
  if (!source.current()) { return null; }
  let directory = '';
  let path = '';
  let exposed = false;
  try {
    const bytes = await readDesktopAttachmentBytes(source.host, source.sessionId, source.row);
    if (bytes === undefined || !source.current()) { return null; }
    const root = context.cacheDir + DRAG_ROOT;
    await fileIo.mkdir(root, true).catch(async (): Promise<void> => {
      if (!(await fileIo.stat(root)).isDirectory()) { throw new Error('Image drag directory unavailable'); }
    });
    pruneDragFiles(root);
    directory = root + '/' + randomUuid();
    await fileIo.mkdir(directory);
    const name = safeDownloadName(source.row.name);
    path = directory + '/' + name;
    await writeAttachment(path, bytes);
    const uri = source.current() ? uriFromPath(path) : '';
    if (!uri) { return null; }
    const item = new unifiedDataChannel.File();
    item.uri = uri;
    item.details = { 'name': name, 'type': getString(source.row.reference, 'mediaType') ?? mimeTypeForName(name) };
    const data = new unifiedDataChannel.UnifiedData(item);
    setTimeout((): void => { removeDragFile(directory, path); }, DRAG_FILE_LIFETIME);
    exposed = true;
    return data;
  } catch (_) {
    return null;
  } finally {
    if (!exposed && directory) { await removeDragFile(directory, path); }
  }
}

export function startDesktopAttachmentDrag(event: DragEvent, context: common.Context,
  source: DesktopAttachmentOwner): void {
  const types = new Set<string>([uniformTypeDescriptor.UniformDataType.FILE, uniformTypeDescriptor.UniformDataType.FILE_URI]);
  let pending: Promise<unifiedDataChannel.UnifiedData | null> | undefined;
  const options: unifiedDataChannel.DataLoadParams = {
    dataLoadInfo: { types: types, recordCount: 1 },
    loadHandler: (): null => null,
    delayedDataLoadHandler: (): Promise<unifiedDataChannel.UnifiedData | null> => {
      if (!source.current()) { return Promise.resolve(null); }
      pending ??= loadAttachmentDrag(context, source);
      return pending;
    }
  };
  event.setDataLoadParams(options);
}
