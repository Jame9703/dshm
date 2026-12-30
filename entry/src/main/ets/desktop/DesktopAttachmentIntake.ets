import { unifiedDataChannel, uniformTypeDescriptor } from '@kit.ArkData';
import { pasteboard } from '@kit.BasicServicesKit';
import { image } from '@kit.ImageKit';
import { getString } from 'connection';
import { uriFromPath } from 'platform';

/** WebUI DropOverlay 限制说明（InputBar.tsx:482-485）：张数上限 + 单张图片字节上限。 */
export interface DesktopDropLimits {
  count: number;
  imageBytes: number;
}

interface DesktopAttachmentTarget {
  pane: number;
  session: string;
  editor: boolean;
  surface: string;
  external: boolean;
  disabled: boolean;
  limits?: DesktopDropLimits;
}

/** 会话正文投放面：只接收外部文件拖动，应用内文件拖动仍限输入卡与编辑器。 */
export const DESKTOP_ATTACHMENT_DROP_SURFACE_BODY: string = 'body';

/** 每个工作台一份。编辑器和外卡共享一次投递，旧目标的 leave 不得清除新目标。 */
export class DesktopAttachmentDrag {
  active?: DesktopAttachmentTarget;
  readonly visible: () => boolean;

  constructor(visible: () => boolean) {
    this.visible = visible;
  }

  over(pane: number, session: string, editor: boolean, external: boolean, disabled: boolean,
    limits?: DesktopDropLimits, surface?: string): void {
    const resolved = surface ?? (editor ? 'editor' : 'card');
    const target = this.active;
    if (target?.pane === pane && target.session === session && target.editor === editor &&
      target.surface === resolved && target.external === external && target.disabled === disabled &&
      target.limits === limits) { return; }
    this.active = { pane: pane, session: session, editor: editor, surface: resolved, external: external,
      disabled: disabled, limits: limits };
  }

  leave(pane: number, editor?: boolean, surface?: string): void {
    const target = this.active;
    if (target?.pane !== pane) { return; }
    if (surface !== undefined) {
      if (target.surface === surface) { this.active = undefined; }
      return;
    }
    if (editor !== undefined) {
      if (target.editor === editor && target.surface === (editor ? 'editor' : 'card')) {
        this.active = undefined;
      }
      return;
    }
    this.active = undefined;
  }

  take(pane: number, session: string): boolean | undefined {
    const target = this.active;
    if (target?.pane !== pane) { return undefined; }
    this.active = undefined;
    return target.session === session && !target.disabled;
  }
}

export interface DesktopDroppedFiles {
  uris: string[];
  hasFolder: boolean;
}

export const DESKTOP_ATTACHMENT_DROP_TYPES: uniformTypeDescriptor.UniformDataType[] = [
  uniformTypeDescriptor.UniformDataType.FILE_URI, uniformTypeDescriptor.UniformDataType.IMAGE,
  uniformTypeDescriptor.UniformDataType.FILE, uniformTypeDescriptor.UniformDataType.FOLDER,
  uniformTypeDescriptor.UniformDataType.DIRECTORY
];

function isFolder(type?: string): boolean {
  return type === uniformTypeDescriptor.UniformDataType.FOLDER ||
    type === uniformTypeDescriptor.UniformDataType.DIRECTORY;
}

export function desktopAttachmentUri(value?: string): string {
  if (value?.startsWith('file://')) { return value; }
  return value?.startsWith('/') ? uriFromPath(value) : '';
}

/** WebUI imageSizeText（dsh-client-ui-conversation/src/client/image-labels.ts）：整 MB 省小数，其余保留一位。 */
export function desktopDropImageSizeText(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return `${Number.isInteger(mb) ? String(mb) : mb.toFixed(1)}MB`;
}

/** 拖动期间仅查类型摘要，不读取文件。原生外卡与编辑器沿用同一 allowDrop 类型集。 */
export function desktopAttachmentDragMatches(event: DragEvent): boolean {
  try {
    const types = Object.keys(event.getSummary().summary);
    return types.some((type: string): boolean => {
      try {
        const descriptor = uniformTypeDescriptor.getTypeDescriptor(type);
        return DESKTOP_ATTACHMENT_DROP_TYPES.some((allowed: uniformTypeDescriptor.UniformDataType): boolean =>
          type === allowed || descriptor?.belongsTo(allowed) === true);
      } catch (_) { return false; }
    });
  } catch (_) { return false; }
}

/** WebUI dropOverlayLabels（labels.ts）：张数与单张上限都有效时才显示限制说明。 */
export function desktopDropLimits(count: number | undefined, imageBytes: number | undefined): DesktopDropLimits | undefined {
  if (count === undefined || imageBytes === undefined || !Number.isInteger(count) || count <= 0 ||
    !Number.isFinite(imageBytes) || imageBytes <= 0) { return undefined; }
  return { count: count, imageBytes: imageBytes };
}

export function desktopDroppedFiles(data: unifiedDataChannel.UnifiedData): DesktopDroppedFiles {
  const uris = new Set<string>();
  let hasFolder = false;
  for (const record of data.getRecords()) {
    if (isFolder(record.getType())) {
      hasFolder = true;
      continue;
    }
    if (record instanceof unifiedDataChannel.File) {
      const uri = desktopAttachmentUri(record.uri);
      if (uri) { uris.add(uri); }
      continue;
    }
    const value = record.getEntry(uniformTypeDescriptor.UniformDataType.FILE_URI);
    if (typeof value === 'string') {
      const uri = desktopAttachmentUri(value);
      if (uri) { uris.add(uri); }
    } else if (typeof value === 'object' && value !== null) {
      if (isFolder(getString(value, 'fileType'))) {
        hasFolder = true;
      } else {
        const uri = desktopAttachmentUri(getString(value, 'oriUri'));
        if (uri) { uris.add(uri); }
      }
    }
  }
  return { uris: Array.from(uris), hasFolder: hasFolder };
}

export function desktopClipboardHasAttachments(): boolean {
  try {
    const board = pasteboard.getSystemPasteboard();
    return board.hasDataType(pasteboard.MIMETYPE_PIXELMAP) || board.hasDataType(pasteboard.MIMETYPE_TEXT_URI) ||
      board.hasDataType(uniformTypeDescriptor.UniformDataType.FILE_URI);
  } catch (_) {
    return false;
  }
}

export function desktopClipboardHasText(): boolean {
  try {
    const board = pasteboard.getSystemPasteboard();
    return board.hasDataType(pasteboard.MIMETYPE_TEXT_PLAIN) || board.hasDataType(pasteboard.MIMETYPE_TEXT_HTML);
  } catch (_) {
    return true;
  }
}

export async function packDesktopClipboardPicture(picture: image.PixelMap): Promise<ArrayBuffer> {
  const packer = image.createImagePacker();
  try {
    return await packer.packToData(picture, { format: 'image/png', quality: 100 });
  } finally {
    await packer.release();
  }
}
