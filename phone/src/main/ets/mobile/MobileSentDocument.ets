import { taskpool, util } from '@kit.ArkTS';
import { findTextPages, matchingPageLines } from './MobileTextSearch';
import type { FileMatch } from './MobileTextSearch';
import { indexTextPages } from './MobileTextPages';
import type { TextPageSpan } from './MobileTextPages';
import { PreviewKind, isTextAttachment } from 'appstate';
import type { FilePreview } from 'appstate';
import { Light } from './MobileTheme';
import { MobileHistoryImage } from './MobileHistoryImage';
import { runImageAction } from './MobileImageActions';
import { MobileFileReader } from './MobileWorkspace';

@Concurrent
function searchTextPages(bytes: ArrayBuffer, spans: string, term: string, matchCase: boolean, whole: boolean, pattern: boolean = false): string {
  return findTextPages(bytes, spans, term, matchCase, whole, pattern);
}

@Concurrent
function matchTextPageLines(bytes: ArrayBuffer, spans: string, matches: string): string {
  return matchingPageLines(bytes, spans, matches);
}

const TEXT_PREVIEW_LIMIT_BYTES: number = 524288;
const FULL_MATCH_LIMIT_BYTES: number = 16777216;
const MAX_MATCH_COUNT: number = 2000;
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
  pdfOwner?: string;
  draft?: boolean;
  image?: boolean;
  imageResult?: (result: string) => void;
  imageShare?: (source: string, text: string, current: () => boolean) => Promise<boolean>;
  home?: boolean;
  name: string;
  size: number;
  current: () => boolean;
  read: () => Promise<Uint8Array | undefined>;
  insert: (text: string) => boolean;
  save: (data: Uint8Array) => Promise<void>;
  reuse: (data: Uint8Array) => Promise<void>;
  share?: (data: Uint8Array) => Promise<void>;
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
  @Prop ocrOpen: boolean = false;
  @Prop picturePage: string = '';
  onPicturePage?: (page: string) => void;
  onOcrChange: (open: boolean) => void = (_open: boolean): void => {};
  @Prop bodyFamily: string = '';
  @Prop codeFamily: string = 'monospace';
  @State private phase: string = 'loading';
  @State private imageSource: string = '';
  @State private imageBusy: boolean = false;
  @State private page: FilePreview | undefined = undefined;
  @State private largeNotice: string = '';
  private indexTask?: taskpool.Task;
  private searchTask?: taskpool.Task;
  private matchTask?: taskpool.Task;
  private searchEpoch: number = 0;
  private matchEpoch: number = 0;
  private loadEpoch: number = 0;
  private ranges: TextPageSpan[] = [];
  private pageIndex: number = 0;
  private bytes?: Uint8Array;
  private loadedDoc?: SentDocument;
  private alive: boolean = false;

  aboutToAppear(): void {
    this.alive = true;
    this.load();
  }

  aboutToDisappear(): void {
    this.alive = false;
    this.loadEpoch++;
    this.cancelSearch();
    if (this.indexTask) {
      try { taskpool.cancel(this.indexTask); } catch (_err) { /* It may have completed already. */ }
      this.indexTask = undefined;
    }
    this.ranges = [];
    this.imageSource = '';
    this.bytes = undefined;
    this.loadedDoc = undefined;
    this.page = undefined;
  }

  private showTextPage(index: number): boolean {
    const data = this.bytes;
    const doc = this.document;
    if (!this.alive || !data || !doc.current() || index < 0 || index >= this.ranges.length) return false;
    const span = this.ranges[index];
    if (span.start < 0 || span.end > data.byteLength || span.end <= span.start) return false;
    const text = decodePlainText(data.subarray(span.start, span.end));
    if (text === undefined) return false;
    const page: FilePreview = {
      path: doc.name, name: doc.name, size: doc.size, kind: PreviewKind.TEXT,
      text: text, language: '', note: '', truncated: true, startLine: span.line
    };
    if (index > 0) page.previousLine = this.ranges[index - 1].line;
    if (index + 1 < this.ranges.length) page.nextLine = this.ranges[index + 1].line;
    this.pageIndex = index;
    this.page = page;
    return true;
  }

  private turnPage(line: number): void {
    const page = this.page;
    if (!page || this.phase !== 'ready' || !this.ranges.length) return;
    if (line === page.previousLine) this.showTextPage(this.pageIndex - 1);
    else if (line === page.nextLine) this.showTextPage(this.pageIndex + 1);
  }

  private cancelMatchRead(): void {
    this.matchEpoch++;
    const task = this.matchTask;
    this.matchTask = undefined;
    if (task) {
      try { taskpool.cancel(task); } catch (_err) { /* A completed task may still have a queued callback. */ }
    }
  }

  private cancelSearch(): void {
    this.searchEpoch++;
    this.cancelMatchRead();
    const task = this.searchTask;
    this.searchTask = undefined;
    if (task) {
      try { taskpool.cancel(task); } catch (_err) { /* A completed task may still have a queued callback. */ }
    }
  }

  private async readMatchLines(matches: FileMatch[]): Promise<string> {
    this.cancelMatchRead();
    const data = this.bytes;
    const doc = this.document;
    const ranges = this.ranges;
    const loadEpoch = this.loadEpoch;
    const searchEpoch = this.searchEpoch;
    const matchEpoch = this.matchEpoch;
    if (!this.alive || !doc.current() || doc !== this.document || this.loadedDoc !== doc || !data ||
      this.phase !== 'ready' || !ranges.length || data.byteLength !== doc.size || doc.size <= 0 ||
      doc.size > FULL_MATCH_LIMIT_BYTES ||
      !isTextAttachment(doc.name) || !Array.isArray(matches) || !matches.length || matches.length > MAX_MATCH_COUNT) {
      return '';
    }
    let spansJson: string = '';
    let matchesJson: string = '';
    try {
      for (let i: number = 0; i < matches.length; i++) {
        const hit: FileMatch = matches[i];
        if (typeof hit.row !== 'number' || typeof hit.start !== 'number' || typeof hit.end !== 'number' ||
          !Number.isSafeInteger(hit.row) || !Number.isSafeInteger(hit.start) || !Number.isSafeInteger(hit.end) ||
          hit.row < 0 || hit.start < 0 || hit.end <= hit.start) {
          return '';
        }
      }
      spansJson = JSON.stringify(ranges);
      matchesJson = JSON.stringify(matches);
    } catch (_err) {
      return '';
    }
    if (!spansJson || !matchesJson) { return ''; }
    // A separate copy is sent because taskpool transfers its input; the original file bytes stay untouched.
    const task = new taskpool.Task(matchTextPageLines, data.slice().buffer, spansJson, matchesJson);
    this.matchTask = task;
    try {
      const result = await taskpool.execute(task);
      if (!this.alive || this.matchTask !== task || this.matchEpoch !== matchEpoch ||
        this.searchEpoch !== searchEpoch || this.loadEpoch !== loadEpoch || this.document !== doc ||
        !doc.current() || this.bytes !== data || this.ranges !== ranges || this.phase !== 'ready' ||
        typeof result !== 'string' || !result) {
        return '';
      }
      return result;
    } catch (_err) {
      return '';
    } finally {
      if (this.matchTask === task) { this.matchTask = undefined; }
    }
  }

  private async searchDocument(term: string, matchCase: boolean, whole: boolean, pattern: boolean = false): Promise<FileMatch[] | undefined> {
    this.cancelSearch();
    const data = this.bytes;
    const doc = this.document;
    if (!this.alive || !doc.current() || !data || this.phase !== 'ready' || !this.ranges.length || !term) return undefined;
    const task = new taskpool.Task(searchTextPages, data.slice().buffer, JSON.stringify(this.ranges), term, matchCase, whole, pattern);
    this.searchTask = task;
    try {
      const result = await taskpool.execute(task);
      if (!this.alive || this.searchTask !== task || doc !== this.document || !doc.current() ||
        typeof result !== 'string' || !result) return undefined;
      const matches: FileMatch[] = JSON.parse(result);
      return Array.isArray(matches) ? matches : undefined;
    } catch (_err) {
      return undefined;
    } finally {
      if (this.searchTask === task) this.searchTask = undefined;
    }
  }

  private revealMatch(row: number): boolean {
    if (!this.alive || this.phase !== 'ready' || !this.document.current() ||
      !Number.isSafeInteger(row) || row < 0 || !this.ranges.length) return false;
    // Match rows are zero-based. Page starts are the original one-based line numbers.
    let low = 0;
    let high = this.ranges.length;
    while (low + 1 < high) {
      const mid = Math.floor((low + high) / 2);
      if (this.ranges[mid].line <= row + 1) low = mid;
      else high = mid;
    }
    return this.showTextPage(low);
  }

  private async load(): Promise<void> {
    const doc = this.document;
    const epoch = ++this.loadEpoch;
    this.cancelMatchRead();
    this.loadedDoc = undefined;
    this.largeNotice = '';
    this.ranges = [];
    this.phase = 'loading';
    try {
      const data = await doc.read();
      if (!this.alive || epoch !== this.loadEpoch || this.document !== doc) { return; }
      if (!doc.current() || !data || data.byteLength !== doc.size) { this.phase = 'failed'; return; }
      if (doc.draft && doc.image) {
        const encoded = await new util.Base64Helper().encodeToString(data);
        if (!this.alive || epoch !== this.loadEpoch || this.document !== doc || !doc.current()) { return; }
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
      this.bytes = data;
      if (doc.size > TEXT_PREVIEW_LIMIT_BYTES && doc.size <= 16777216 && isTextAttachment(doc.name)) {
        // Send a separate buffer: Save and Reuse must retain the original bytes.
        this.largeNotice = 'invalid';
        try {
          const task = new taskpool.Task(indexTextPages, data.slice().buffer);
          this.indexTask = task;
          const result = await taskpool.execute(task);
          if (this.indexTask !== task || !this.alive || this.document !== doc || epoch !== this.loadEpoch) return;
          if (!doc.current()) { this.phase = 'failed'; return; }
          if (result === 'long') {
            this.largeNotice = 'long';
          } else if (typeof result === 'string' && result) {
            const spans: TextPageSpan[] = JSON.parse(result);
            if (Array.isArray(spans) && spans.length && spans[0].start === 0 &&
              spans[spans.length - 1].end === data.byteLength) {
              this.ranges = spans;
              if (this.showTextPage(0)) {
                this.largeNotice = '';
                this.loadedDoc = doc;
                this.phase = 'ready';
                return;
              }
            }
          }
        } catch (_err) { /* Keep the original file accessible if indexing failed. */ }
        finally { if (epoch === this.loadEpoch) this.indexTask = undefined; }
        if (!this.alive || this.document !== doc || epoch !== this.loadEpoch) return;
        if (!doc.current()) { this.phase = 'failed'; return; }
        this.ranges = [];
      }
      this.loadedDoc = doc;
      this.page = page;
      this.phase = 'ready';
    } catch (_err) {
      if (this.alive && this.document === doc && epoch === this.loadEpoch) { this.phase = 'failed'; }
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

  private async shareDocument(): Promise<void> {
    const doc = this.document;
    const bytes = this.bytes;
    const share = doc.share;
    if (!this.alive || this.busy || !share || !bytes || this.phase !== 'ready' || this.document !== doc ||
      this.loadedDoc !== doc || !doc.current() || bytes.byteLength !== doc.size || doc.size <= 0) { return; }
    try {
      await share(bytes);
    } catch (_err) {
      // Sharing failed; the verified original bytes stay available to preview, save and reuse.
    }
  }

  private async shareImage(text: string): Promise<boolean> {
    const doc = this.document;
    const source = this.imageSource;
    const share = doc.imageShare;
    const current = (): boolean => this.alive && this.phase === 'image' && this.document === doc &&
      doc.current() && this.imageSource === source;
    if (!share || !source || this.busy || this.imageBusy || !current()) { return false; }
    this.imageBusy = true;
    try {
      const shared = await share(source, text, current);
      return current() && shared === true;
    } catch (_err) {
      return false;
    } finally {
      if (this.alive) { this.imageBusy = false; }
    }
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
          readOnly: this.readOnly,
          ocrOpen: this.ocrOpen,
          onOcrChange: this.onOcrChange,
          onDecodeFailed: (): void => { this.imageSource = ''; this.phase = 'failed'; },
          onInsertText: (text: string): boolean => this.alive && !this.readOnly && !this.busy &&
            this.document.current() && this.document.insert(text),
          onImageAction: (action: string): void => { this.imageAction(action).catch((_err: Object) => {}); },
          onShare: this.document.imageShare ? (text: string): Promise<boolean> => this.shareImage(text) : undefined
        }).width('100%').layoutWeight(1)
      } else if (this.phase === 'ready' && this.page) {
        if (this.largeNotice) {
          Text(this.largeNotice === 'long' ? $r('app.string.mobile_text_long_line') : $r('app.string.mobile_text_unavailable'))
            .fontSize(13).fontColor(Light.TEXT_SECONDARY).width('100%').padding({ left: 14, right: 14 })
        }
        MobileFileReader({
          picturePage: this.picturePage, onPicturePage: this.onPicturePage,
          allowDraftOcr: this.document.draft === true && !this.readOnly,
          pdfOwner: this.document.pdfOwner ?? '',
          onPageRequest: (line: number): void => { this.turnPage(line); },
          fullSearchAvailable: this.ranges.length > 0,
          findAll: (term: string, matchCase: boolean, whole: boolean, pattern: boolean = false): Promise<FileMatch[] | undefined> =>
            this.searchDocument(term, matchCase, whole, pattern),
          cancelAll: (): void => { this.cancelSearch(); },
          revealMatch: (row: number): boolean => this.revealMatch(row),
          readMatchLines: (matches: FileMatch[]): Promise<string> => this.readMatchLines(matches),
          page: this.page, sent: true, readOnly: this.readOnly || this.document.draft === true, attaching: this.busy,
          bodyFamily: this.bodyFamily, codeFamily: this.codeFamily,
          readDocument: (path: string): Promise<Uint8Array | undefined> => this.readCopy(path),
          bindDocument: (): ((path: string, text: string) => boolean) =>
            (path: string, text: string): boolean => this.alive && !this.readOnly && !this.busy &&
              this.document.name === path && this.document.insert(text),
          onSaveFile: (): void => { this.action(true); },
          onAttachFile: (): void => { this.action(false); },
          onShareFile: this.document.share
            ? (): void => { this.shareDocument().catch((_err: Object): void => {}); }
            : undefined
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
