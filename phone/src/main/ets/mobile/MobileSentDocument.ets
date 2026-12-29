import { util } from '@kit.ArkTS';
import { PreviewKind, isTextAttachment } from 'appstate';
import type { FilePreview } from 'appstate';
import { Light } from './MobileTheme';
import { MobileHistoryImage } from './MobileHistoryImage';
import { runImageAction } from './MobileImageActions';
import { MobileFileReader } from './MobileWorkspace';

const TEXT_PREVIEW_LIMIT_BYTES: number = 524288;
const MARKDOWN_NAME: RegExp = /\.(md|markdown)$/i;
// Reject binary control characters (C0 except tab/LF/CR, DEL and C1) hidden in text.
const BINARY_CONTROL_CHARS: RegExp = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/;

function decodePlainText(data: Uint8Array): string | undefined {
  try {
    let text = util.TextDecoder.create('utf-8', { fatal: true }).decodeToString(data);
    if (text.startsWith('\uFEFF')) { text = text.substring(1); }
    if (BINARY_CONTROL_CHARS.test(text)) { return undefined; }
    return text;
  } catch (_err) {
    return undefined;
  }
}

export interface SentDocument {
  draft?: boolean;
  image?: boolean;
  imageResult?: (result: string) => void;
  home?: boolean;
  name: string;
  size: number;
  current: () => boolean;
  read: () => Promise<Uint8Array | undefined>;
  insert: (text: string) => boolean;
  save: (data: Uint8Array) => Promise<void>;
  reuse: (data: Uint8Array) => Promise<void>;
}

// A reader owns one verified copy for its lifetime. Every background parser
// receives a separate buffer because taskpool transfers its input.
@Component
export struct MobileSentDocument {
  document: SentDocument = {
    name: '', size: 0, current: (): boolean => false,
    read: (): Promise<Uint8Array | undefined> => Promise.resolve(undefined),
    insert: (_text: string): boolean => false,
    save: (_data: Uint8Array): Promise<void> => Promise.resolve(),
    reuse: (_data: Uint8Array): Promise<void> => Promise.resolve()
  };
  @Prop busy: boolean = false;
  @Prop readOnly: boolean = false;
  @Prop bodyFamily: string = '';
  @Prop codeFamily: string = 'monospace';
  @State private phase: string = 'loading';
  @State private imageSource: string = '';
  @State private imageBusy: boolean = false;
  private page?: FilePreview;
  private bytes?: Uint8Array;
  private alive: boolean = false;

  aboutToAppear(): void {
    this.alive = true;
    this.load();
  }

  aboutToDisappear(): void {
    this.alive = false;
    this.imageSource = '';
    this.bytes = undefined;
    this.page = undefined;
  }

  private async load(): Promise<void> {
    const doc = this.document;
    this.phase = 'loading';
    try {
      const data = await doc.read();
      if (!this.alive) { return; }
      if (!doc.current() || !data || data.byteLength !== doc.size) { this.phase = 'failed'; return; }
      if (doc.draft && doc.image) {
        const encoded = await new util.Base64Helper().encodeToString(data);
        if (!this.alive || !doc.current()) { return; }
        const mime = encoded.startsWith('iVBORw0KGgo') ? 'image/png' : encoded.startsWith('/9j/') ? 'image/jpeg' :
          /^R0lGOD[dl]h/.test(encoded) ? 'image/gif' : /^UklGR[g-v].{4}[BFJNRVZdhlptx159]XRUJQ/.test(encoded) ? 'image/webp' : '';
        if (!mime) { this.phase = 'failed'; return; }
        this.imageSource = 'data:' + mime + ';base64,' + encoded;
        this.phase = 'image';
        return;
      }
      const page: FilePreview = {
        name: doc.name, path: doc.name, kind: PreviewKind.BINARY, size: doc.size,
        text: '', language: '', truncated: false, note: ''
      };
      if (isTextAttachment(doc.name) && doc.size <= TEXT_PREVIEW_LIMIT_BYTES) {
        const text = decodePlainText(data);
        if (text !== undefined) {
          page.kind = MARKDOWN_NAME.test(doc.name) ? PreviewKind.MARKDOWN : PreviewKind.TEXT;
          page.text = text;
        }
        // Invalid text stays BINARY: only original bytes can be saved or reused.
      }
      this.page = page;
      this.bytes = data;
      this.phase = 'ready';
    } catch (_err) {
      if (this.alive) { this.phase = 'failed'; }
    }
  }

  private readCopy(path: string): Promise<Uint8Array | undefined> {
    if (!this.alive || !this.document.current() || path !== this.document.name) { return Promise.resolve(undefined); }
    return Promise.resolve(this.bytes?.slice());
  }

  private async action(save: boolean): Promise<void> {
    const bytes = this.bytes;
    if (!this.alive || this.busy || !bytes || !this.document.current()) { return; }
    if (save) { await this.document.save(bytes); }
    else if (!this.readOnly && !this.document.draft) { await this.document.reuse(bytes); }
  }

  private async imageAction(action: string): Promise<void> {
    const doc = this.document;
    const source = this.imageSource;
    const context = this.getUIContext().getHostContext();
    const current = (): boolean => this.alive && this.document === doc && doc.current() && this.imageSource === source;
    if (!context || this.busy || this.imageBusy || !source || !current()) { return; }
    this.imageBusy = true;
    try {
      const outcome = await runImageAction(action, source, doc.name, context, current);
      if (current() && doc.imageResult) { doc.imageResult(outcome); }
    } finally {
      if (this.alive) { this.imageBusy = false; }
    }
  }

  build() {
    Column({ space: 10 }) {
      if (this.phase === 'image') {
        MobileHistoryImage({
          source: this.imageSource,
          actionBusy: this.busy || this.imageBusy,
          onDecodeFailed: (): void => { this.imageSource = ''; this.phase = 'failed'; },
          onInsertText: (text: string): boolean => this.alive && !this.readOnly && !this.busy &&
            this.document.current() && this.document.insert(text),
          onImageAction: (action: string): void => { this.imageAction(action).catch((_err: Object) => {}); }
        }).width('100%').layoutWeight(1)
      } else if (this.phase === 'ready' && this.page) {
        MobileFileReader({
          page: this.page, sent: true, readOnly: this.readOnly || this.document.draft === true, attaching: this.busy,
          bodyFamily: this.bodyFamily, codeFamily: this.codeFamily,
          readDocument: (path: string): Promise<Uint8Array | undefined> => this.readCopy(path),
          bindDocument: (): ((path: string, text: string) => boolean) =>
            (path: string, text: string): boolean => this.alive && !this.readOnly && !this.busy &&
              this.document.name === path && this.document.insert(text),
          onSaveFile: (): void => { this.action(true); },
          onAttachFile: (): void => { this.action(false); }
        }).layoutWeight(1)
      } else if (this.phase === 'failed') {
        Text($r('app.string.mobile_sent_doc_missing')).fontSize(14).fontColor(Light.TEXT_SECONDARY)
          .textAlign(TextAlign.Center).padding(18)
        Button($r('app.string.mobile_table_retry')).fontSize(14).fontColor(Light.ACCENT)
          .backgroundColor(Light.PRESS_BG).onClick((): void => { this.load(); })
      } else {
        LoadingProgress().width(32).height(32).color(Light.ACCENT)
      }
    }.width('100%').height('100%').justifyContent(FlexAlign.Center)
  }
}
