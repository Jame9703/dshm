import { util } from '@kit.ArkTS';
import { PreviewKind } from 'appstate';
import type { FilePreview } from 'appstate';
import { Light } from './MobileTheme';
import { MobileFileReader } from './MobileWorkspace';

export interface SentDocument {
  draft?: boolean;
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
  private page?: FilePreview;
  private bytes?: Uint8Array;
  private alive: boolean = false;

  aboutToAppear(): void {
    this.alive = true;
    this.load();
  }

  aboutToDisappear(): void {
    this.alive = false;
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
      const page: FilePreview = {
        name: doc.name, path: doc.name, kind: PreviewKind.BINARY, size: doc.size,
        text: '', language: '', truncated: false, note: ''
      };
      if (/\.(txt|md|log|json)$/i.test(doc.name) && doc.size <= 524288) {
        try {
          const text = util.TextDecoder.create('utf-8', { fatal: true }).decodeToString(data);
          if (!text.includes('\u0000')) {
            page.kind = PreviewKind.TEXT;
            page.text = text;
          }
        } catch (_err) { /* Still allow saving a non-UTF-8 attachment. */ }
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

  build() {
    Column({ space: 10 }) {
      if (this.phase === 'ready' && this.page) {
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
