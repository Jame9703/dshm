/**
 * 手机原生壳 · .52 workspace/changes 本轮文件变化摘要与只读差异审阅。
 * 摘要首次出现时加载，防旧回包；主机不可用或响应无效时整体隐藏，不影响历史行。
 * 差异在既有系统全高沉浸浮窗内部只读呈现：仅渲染纯文本，不执行、不加载任何外部内容，
 * 不展示绝对路径；文件行由 List + LazyForEach 按需构建，避免长 diff 整表重排。
 */
import { copyMobileText } from './MarkdownView';
import { RowListDataSource } from './MobileModels';
import { MobileSheetActions } from './MobileSheetActions';
import type { TurnChangeDiff, TurnChangeFile, TurnChangeHunk, TurnChangeSummary } from 'appstate';
import { actionButtonMaterial, immersiveMaterialSupported, localizedOr } from 'platform';
import { taskpool } from '@kit.ArkTS';
import { codeHint, longCodeRuns } from './MobileCodeSyntax';
import type { CodeRun } from './MobileCodeSyntax';
import { codeColor } from './MobileLongCodeText';
import { isNativeDark, Light, accentTint, neutralText, neutralTint } from './MobileTheme';
import { WebUiGlyph, WebUiIcon } from './WebUiIcon';

const COLLAPSED_LIMIT: number = 3;
const MAX_RENDERED_LINES: number = 5000;
const MAX_LINE_CHARS: number = 2048;
const MAX_LABEL_CHARS: number = 200;
const UNSAFE_CHARS: RegExp =
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

interface FilePosition {
  unified: number;
  horizontal: number;
  widest: number;
  preferNew: boolean;
}

export interface ChangeReading {
  positions?: Map<string, FilePosition>;
  split: boolean;
  wrap: boolean;
  first: number;
  horizontal: number;
  preferNew: boolean;
}

interface ReviewRow {
  key: string;
  kind: string;
  oldNo: string;
  newNo: string;
  sign: string;
  text: string;
  hunkNo: number;
  beforeColors?: CodeRun[];
  afterColors?: CodeRun[];
  beforeKey?: string;
  afterKey?: string;
  beforeText?: string;
  afterText?: string;
}

class ReviewView {
  status: string = 'loading';
  kind: string = '';
  display: string = '';
  note: string = '';
  coarse: boolean = false;
  truncated: boolean = false;
  clipped: boolean = false;
  index: number = 0;
  total: number = 0;
  rows: ReviewRow[] = [];
  loadedAfter: boolean = false;
  canSplit: boolean = false;
  previewLine: number = 1;
}

function escapeControl(text: string): string {
  return text.replace(UNSAFE_CHARS, (ch: string): string => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
}

function baseNameOf(value: string): string {
  let end: number = value.length;
  while (end > 0 && value.charAt(end - 1) === '/') {
    end--;
  }
  const trimmed: string = value.substring(0, end);
  const at: number = trimmed.lastIndexOf('/');
  return at < 0 ? trimmed : trimmed.substring(at + 1);
}

function clipText(value: string, limit: number, mark: boolean, view: ReviewView | undefined): string {
  if (value.length <= limit) {
    return value;
  }
  if (mark && view !== undefined) {
    view.clipped = true;
  }
  const last: number = value.charCodeAt(limit - 1);
  return value.substring(0, last >= 0xd800 && last <= 0xdbff ? limit - 1 : limit) + '…';
}

/** 仅展示相对显示名；绝对路径、家目录与盘符路径降级为文件名。 */
function safeLabel(display: string, path: string): string {
  let value: string = display.trim().length > 0 ? display.trim() : path.trim();
  value = value.replace(/\\/g, '/');
  if (value.startsWith('/') || value.startsWith('~') || /^[A-Za-z]:\//.test(value)) {
    value = baseNameOf(value);
  }
  return clipText(escapeControl(value), MAX_LABEL_CHARS, false, undefined);
}

function visibleDiffLine(text: string, view: ReviewView): string {
  const safe = escapeControl(text);
  if (safe.length > MAX_LINE_CHARS) { view.clipped = true; }
  return safe;
}

function validSummary(summary: TurnChangeSummary, turn: number): boolean {
  if (summary.turn !== turn || summary.total < 1 || summary.files.length === 0) {
    return false;
  }
  return summary.total >= summary.files.length;
}

function diffMatches(diff: TurnChangeDiff, file: TurnChangeFile): boolean {
  if (diff.path !== file.path || diff.display !== file.display) {
    return false;
  }
  if (diff.kind === 'binary') {
    return file.binary;
  }
  if (diff.kind === 'oversized') {
    return file.oversized;
  }
  return diff.kind === 'text' && !file.binary && !file.oversized;
}

// Pair adjacent removal/addition runs only within a hunk. Context stays aligned.
function sideBySide(rows: ReviewRow[]): ReviewRow[] {
  const result: ReviewRow[] = [];
  let i = 0;
  while (i < rows.length) {
    const first = rows[i];
    if (first.kind !== 'add' && first.kind !== 'del') {
      result.push(first);
      i++;
      continue;
    }
    const start = i;
    while (i < rows.length && rows[i].kind === 'del') { i++; }
    const middle = i;
    while (i < rows.length && rows[i].kind === 'add') { i++; }
    const count = Math.max(middle - start, i - middle);
    for (let n = 0; n < count; n++) {
      const left = start + n < middle ? rows[start + n] : undefined;
      const right = middle + n < i ? rows[middle + n] : undefined;
      result.push({ key: 'pair-' + first.key + '-' + n, kind: 'pair', sign: '', text: '', hunkNo: 0,
        beforeKey: left?.key, afterKey: right?.key,
        beforeColors: left?.beforeColors, afterColors: right?.afterColors,
        oldNo: left?.oldNo ?? '', newNo: right?.newNo ?? '', beforeText: left?.text, afterText: right?.text });
    }
  }
  return result;
}

// Keys include the file, read generation and hunk. Displayed line numbers alone
// are ambiguous for tool fragments, whose counters restart at each hunk.
function reviewAnchorIndex(source: ReviewRow, target: ReviewRow[], preferNew: boolean): number {
  const key = source.kind === 'pair'
    ? (preferNew ? source.afterKey ?? source.beforeKey : source.beforeKey ?? source.afterKey)
    : source.key;
  if (!key) { return 0; }
  return Math.max(0, target.findIndex((row: ReviewRow): boolean =>
    row.key === key || row.beforeKey === key || row.afterKey === key));
}

function buildReview(diff: TurnChangeDiff, file: TurnChangeFile, index: number,
  total: number, toolOnly: boolean, revision: number = 0): ReviewView | undefined {
  if (!diffMatches(diff, file)) {
    return undefined;
  }
  const view = new ReviewView();
  view.status = 'ready';
  view.index = index;
  view.total = total;
  view.display = safeLabel(diff.display, diff.path);
  view.loadedAfter = diff.after === true;
  if (diff.kind === 'binary') {
    view.kind = 'binary';
    return view;
  }
  if (diff.kind === 'oversized') {
    view.kind = 'oversized';
    return view;
  }
  view.kind = 'text';
  view.coarse = diff.coarse;
  if (!diff.before) {
    view.note = 'created';
  } else if (!diff.after) {
    view.note = 'deleted';
  } else if (diff.hunks.length === 0) {
    view.note = 'unchanged';
  }
  const hasOld: boolean = diff.before;
  const hasNew: boolean = diff.after;
  // LazyForEach can reuse rows across two cached diffs with identical hunk offsets.
  const prefix = index.toString() + ':' + revision.toString() + ':';
  let emitted: number = 0;
  let firstChange: number = 0;
  let additions = false;
  let deletions = false;
  for (let h: number = 0; h < diff.hunks.length; h++) {
    if (emitted >= MAX_RENDERED_LINES) {
      view.truncated = true;
      break;
    }
    const hunk: TurnChangeHunk = diff.hunks[h];
    view.rows.push({
      key: prefix + 'h' + h + ':' + hunk.oldStart + ':' + hunk.newStart,
      kind: toolOnly ? 'toolhunk' : 'hunk',
      oldNo: '',
      newNo: '',
      sign: '',
      text: toolOnly ? ''
        : '@@ -' + hunk.oldStart + ',' + hunk.oldLines + ' +' + hunk.newStart + ',' + hunk.newLines + ' @@',
      hunkNo: h + 1
    });
    // 工具回执只有局部片段且无绝对行号：行号按片段从 1 起算，避免冒充文件位置。
    let oldNo: number = toolOnly ? 1 : hunk.oldStart;
    let newNo: number = toolOnly ? 1 : hunk.newStart;
    for (let i: number = 0; i < hunk.lines.length; i++) {
      if (emitted >= MAX_RENDERED_LINES) {
        view.truncated = true;
        break;
      }
      const raw: string = hunk.lines[i];
      const head: string = raw.charAt(0);
      let kind: string = 'context';
      let oldText: string = '';
      let newText: string = '';
      let sign: string = ' ';
      if (head === '+') {
        additions = true;
        kind = 'add';
        if (firstChange === 0 && newNo > 0) {
          firstChange = newNo;
        }
        newText = hasNew ? String(newNo) : '';
        newNo++;
        sign = '+';
      } else if (head === '-') {
        deletions = true;
        kind = 'del';
        if (firstChange === 0 && newNo > 0) {
          firstChange = newNo;
        }
        oldText = hasOld ? String(oldNo) : '';
        oldNo++;
        sign = '−';
      } else {
        oldText = hasOld ? String(oldNo) : '';
        newText = hasNew ? String(newNo) : '';
        oldNo++;
        newNo++;
      }
      view.rows.push({
        key: prefix + 'l' + h + ':' + i,
        kind: kind,
        oldNo: oldText,
        newNo: newText,
        sign: sign,
        text: visibleDiffLine(raw.substring(1), view),
        hunkNo: 0
      });
      emitted++;
    }
    if (view.truncated) {
      break;
    }
  }
  // The file may exist on both sides even if the entire patch only adds
  // or only removes lines. Keep the user's split preference for other files.
  view.canSplit = hasOld && hasNew && additions && deletions;
  view.previewLine = toolOnly || diff.coarse ? 1 : firstChange > 0 ? firstChange : 1;
  return view;
}

/** 历史行尾的变化摘要卡：默认展示 3 件可展开，点按标题或文件行进入差异审阅。 */
@Component
export struct MobileChangeSummary {
  @Prop @Watch('sync') seq: number = 0;
  @Prop @Watch('sync') turn: number = 0;
  load: (seq: number, turn: number) => Promise<TurnChangeSummary | undefined> =
    (_seq: number, _turn: number): Promise<TurnChangeSummary | undefined> => Promise.resolve(undefined);
  onOpen: (summary: TurnChangeSummary, index: number) => void = (_summary: TurnChangeSummary, _index: number): void => {};
  @State private summary: TurnChangeSummary | undefined = undefined;
  @State private expanded: boolean = false;
  private active: boolean = false;
  private token: number = 0;
  private requestedKey: string = '';

  aboutToAppear(): void {
    this.active = true;
    this.sync();
  }

  aboutToDisappear(): void {
    this.active = false;
    this.token++;
    if (this.summary === undefined && this.requestedKey === this.requestKey()) {
      this.requestedKey = '';
    }
  }

  private requestKey(): string {
    return this.seq + ':' + this.turn;
  }

  private sync(): void {
    if (!this.active) {
      return;
    }
    if (this.seq <= 0 || this.turn <= 0) {
      this.token++;
      this.requestedKey = '';
      this.summary = undefined;
      this.expanded = false;
      return;
    }
    const key: string = this.requestKey();
    if (this.requestedKey === key) {
      return;
    }
    this.requestedKey = key;
    this.summary = undefined;
    this.expanded = false;
    this.fetch(key).catch((_err: Object): void => {});
  }

  private async fetch(key: string): Promise<void> {
    const token: number = ++this.token;
    const seq: number = this.seq;
    const turn: number = this.turn;
    let result: TurnChangeSummary | undefined = undefined;
    try {
      result = await this.load(seq, turn);
    } catch (err) {
      result = undefined;
    }
    if (!this.active || token !== this.token || key !== this.requestKey()) {
      return;
    }
    if (result === undefined || !validSummary(result, turn)) {
      this.summary = undefined;
      return;
    }
    this.summary = result;
  }

  private visibleFiles(summary: TurnChangeSummary): TurnChangeFile[] {
    if (this.expanded || summary.files.length <= COLLAPSED_LIMIT) {
      return summary.files;
    }
    return summary.files.slice(0, COLLAPSED_LIMIT);
  }

  private toggleExpanded(): void {
    this.expanded = !this.expanded;
  }

  private fileLabel(file: TurnChangeFile): string {
    const label: string = safeLabel(file.display, file.path);
    if (label.length > 0) {
      return label;
    }
    return localizedOr(getContext(this), $r('app.string.mobile_changes_file'), '');
  }

  @Builder
  SummaryHeader(summary: TurnChangeSummary) {
    Row({ space: 10 }) {
      Stack({ alignContent: Alignment.Center }) {
        WebUiIcon({ glyph: WebUiGlyph.DOCUMENT_SCAN, iconSize: 20, color: Light.ACCENT })
      }
      .width(36)
      .height(36)
      .borderRadius(10)
      .backgroundColor(Light.TILE_BG)
      .border({ width: 0.5, color: Light.TILE_BORDER })

      Column({ space: 2 }) {
        Text(summary.total === 1 ? this.fileLabel(summary.files[0]) : summary.toolOnly === true
          ? $r('app.string.mobile_changes_tool_title', summary.total)
          : $r('app.string.mobile_changes_title', summary.total))
          .fontSize(14)
          .fontWeight(FontWeight.Medium)
          .fontColor(Light.TEXT)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%')
        Row({ space: 8 }) {
          if (summary.total === 1) {
            Text(summary.toolOnly === true ? $r('app.string.mobile_changes_single_tool')
              : $r('app.string.mobile_changes_single_change'))
              .fontSize(12)
              .fontColor(Light.TEXT_SECONDARY)
          }
          if (summary.total === 1 && summary.files.length === 1 && summary.files[0].binary) {
            Text($r('app.string.mobile_changes_binary'))
              .fontSize(12)
              .fontColor(Light.TEXT_SECONDARY)
          } else if (summary.total === 1 && summary.files.length === 1 && summary.files[0].oversized) {
            Text($r('app.string.mobile_changes_oversized'))
              .fontSize(12)
              .fontColor(Light.TEXT_SECONDARY)
          } else {
            Text('+' + summary.added)
              .fontSize(12)
              .fontColor(Light.SUCCESS)
            Text('-' + summary.deleted)
              .fontSize(12)
              .fontColor(Light.DANGER)
          }
        }
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)

      SymbolGlyph($r('sys.symbol.chevron_right'))
        .fontSize(11)
        .fontColor([Light.TEXT_TERTIARY])
    }
    .width('100%')
    .constraintSize({ minHeight: 56 })
    .padding({ left: 8, right: 8, top: 8, bottom: 8 })
    .borderRadius(12)
    .alignItems(VerticalAlign.Center)
    .backgroundColor(Color.Transparent)
    .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
    .clickEffect(null)
    .accessibilityGroup(true)
    .accessibilityText(summary.toolOnly === true
      ? $r('app.string.mobile_changes_tool_open_aria', summary.total)
      : $r('app.string.mobile_changes_open_aria', summary.total))
    .onClick((): void => {
      this.onOpen(summary, 0);
    })
  }

  @Builder
  FileRow(summary: TurnChangeSummary, file: TurnChangeFile, index: number) {
    if (index > 0) {
      Divider()
        .strokeWidth(0.5)
        .color(Light.DIVIDER)
        .margin({ left: 16, right: 8 })
    }
    Row({ space: 8 }) {
      Text(this.fileLabel(file))
        .fontSize(13)
        .fontColor(Light.TEXT)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1)
      if (file.binary) {
        Text($r('app.string.mobile_changes_binary'))
          .fontSize(12)
          .fontColor(Light.TEXT_SECONDARY)
      } else if (file.oversized) {
        Text($r('app.string.mobile_changes_oversized'))
          .fontSize(12)
          .fontColor(Light.TEXT_SECONDARY)
      } else {
        Text('+' + file.added)
          .fontSize(12)
          .fontColor(Light.SUCCESS)
        Text('-' + file.deleted)
          .fontSize(12)
          .fontColor(Light.DANGER)
      }
    }
    .width('100%')
    .constraintSize({ minHeight: 44 })
    .padding({ left: 10, right: 8, top: 8, bottom: 8 })
    .borderRadius(12)
    .alignItems(VerticalAlign.Center)
    .backgroundColor(Color.Transparent)
    .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
    .clickEffect(null)
    .accessibilityGroup(true)
    .accessibilityText($r('app.string.mobile_changes_view_aria', this.fileLabel(file)))
    .onClick((): void => {
      this.onOpen(summary, index);
    })
  }

  @Builder
  ToggleRow(count: number) {
    Row({ space: 6 }) {
      Text(this.expanded ? $r('app.string.mobile_changes_collapse') : $r('app.string.mobile_changes_all', count))
        .fontSize(13)
        .fontWeight(FontWeight.Medium)
        .fontColor(Light.ACCENT)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
      SymbolGlyph(this.expanded ? $r('sys.symbol.chevron_up') : $r('sys.symbol.chevron_down'))
        .fontSize(11)
        .fontColor([Light.ACCENT])
    }
    .width('100%')
    .constraintSize({ minHeight: 44 })
    .justifyContent(FlexAlign.Center)
    .alignItems(VerticalAlign.Center)
    .borderRadius(12)
    .backgroundColor(Color.Transparent)
    .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
    .clickEffect(null)
    .accessibilityText(this.expanded ? $r('app.string.mobile_changes_collapse_aria')
      : $r('app.string.mobile_changes_expand', count))
    .onClick((): void => {
      this.toggleExpanded();
    })
  }

  @Builder
  SummaryCard(summary: TurnChangeSummary) {
    Column() {
      this.SummaryHeader(summary)
      if (summary.total > 1) {
        ForEach(this.visibleFiles(summary), (file: TurnChangeFile, index: number) => {
          this.FileRow(summary, file, index)
        }, (file: TurnChangeFile, index: number): string =>
          index + '|' + file.path + '|' + file.display + '|' + file.added + '|' + file.deleted +
          (file.binary ? '|b' : '') + (file.oversized ? '|o' : ''))
      }
      if (summary.files.length > COLLAPSED_LIMIT) {
        Divider()
          .strokeWidth(0.5)
          .color(Light.DIVIDER)
          .margin({ left: 16, right: 8 })
        this.ToggleRow(summary.files.length)
      }
    }
    .width('100%')
    .padding({ left: 4, right: 4, top: 4, bottom: 4 })
    .borderRadius(16)
    .backgroundColor(Light.SURFACE)
    .border({ width: 0.5, color: Light.TILE_BORDER })
  }

  build() {
    Column() {
      if (this.summary !== undefined) {
        this.SummaryCard(this.summary)
      }
    }
    .width('100%')
  }
}

/** 全高沉浸浮窗内的单轮差异审阅：支持切换文件、增删行号、空态与失败重试。 */
@Component
export struct MobileChangeReview {
  @Prop @Watch('syncTarget') summary: TurnChangeSummary;
  @Prop @Watch('syncTarget') index: number = 0;
  loadDiff: (index: number, path: string) => Promise<TurnChangeDiff | undefined> =
    (_index: number, _path: string): Promise<TurnChangeDiff | undefined> => Promise.resolve(undefined);
  canPreview: (index: number, path: string) => boolean = (_index: number, _path: string): boolean => false;
  reading?: ChangeReading;
  onPreview: (index: number, path: string, line: number, position: ChangeReading) => void =
    (_index: number, _path: string, _line: number, _position: ChangeReading): void => {};
  @Prop codeFamily: string = 'monospace';
  @Prop codeSize: number = 13;
  @State private view: ReviewView = new ReviewView();
  @State private showList: boolean = false;
  @State private split: boolean = false;
  @State private wrap: boolean = true;
  private rows: RowListDataSource<ReviewRow> = new RowListDataSource<ReviewRow>();
  private choices: RowListDataSource<TurnChangeFile> = new RowListDataSource<TurnChangeFile>();
  private firstRow: number = 0;
  private preferNew: boolean = false;
  @State private layoutVersion: number = 0;
  @State private horizontal: number = 0;
  private panOrigin: number = 0;
  @State private widest: number = 0;
  @State private columnWidth: number = 0;
  private currentIndex: number = 0;
  private active: boolean = false;
  private token: number = 0;
  private lastTargetKey: string = '';
  private loadedKey: string = '';
  private positions: Map<string, FilePosition> = new Map<string, FilePosition>();

  aboutToAppear(): void {
    this.active = true;
    this.split = this.reading?.split ?? false;
    this.wrap = this.reading?.wrap ?? true;
    this.currentIndex = this.clampIndex(this.index);
    this.positions = this.reading?.positions ?? new Map<string, FilePosition>();
    this.firstRow = this.reading?.first ?? 0;
    this.preferNew = this.reading?.preferNew ?? false;
    this.horizontal = this.reading?.horizontal ?? 0;
    const next: number = this.currentIndex;
    this.lastTargetKey = this.targetKey(next);
    this.openFile(next);
  }

  aboutToDisappear(): void {
    this.active = false;
    this.token++;
  }

  private clampIndex(value: number): number {
    const total: number = this.summary.files.length;
    if (total <= 0 || value < 0) {
      return 0;
    }
    return value >= total ? total - 1 : value;
  }

  private targetKey(value: number): string {
    const file = this.summary.files[value];
    return JSON.stringify([this.summary.cwd, this.summary.turn, this.summary.toolOnly === true,
      this.summary.total, this.summary.added, this.summary.deleted, this.summary.files.length,
      value, file?.path, file?.display, file?.added, file?.deleted]);
  }

  private syncTarget(): void {
    if (!this.active) {
      return;
    }
    const next: number = this.clampIndex(this.index);
    const key: string = this.targetKey(next);
    if (key === this.lastTargetKey) {
      return;
    }
    this.lastTargetKey = key;
    this.openFile(next);
  }

  private currentFile(): TurnChangeFile | undefined {
    const files: TurnChangeFile[] = this.summary.files;
    if (this.view.index < 0 || this.view.index >= files.length) {
      return undefined;
    }
    return files[this.view.index];
  }

  private displayLabel(): string {
    if (this.view.display.length > 0) {
      return this.view.display;
    }
    const file: TurnChangeFile | undefined = this.currentFile();
    if (file !== undefined) {
      const label: string = safeLabel(file.display, file.path);
      if (label.length > 0) {
        return label;
      }
    }
    return localizedOr(getContext(this), $r('app.string.mobile_changes_file'), '');
  }

  private fileLabel(file: TurnChangeFile): string {
    const label: string = safeLabel(file.display, file.path);
    if (label.length > 0) {
      return label;
    }
    return localizedOr(getContext(this), $r('app.string.mobile_changes_file'), '');
  }

  // Save only a source row offset and geometry, never the diff contents.
  // Reloaded rows have fresh render keys. Map through the unified order so a
  // layout change made in another file cannot shift this file's reading point.
  private rememberFile(): void {
    if (!this.loadedKey || this.view.status !== 'ready' || !this.view.rows.length) { return; }
    const anchor = this.rows.getData(this.firstRow);
    if (!anchor) { return; }
    const preferNew = anchor.kind === 'pair' ? this.preferNew : anchor.kind === 'add';
    const unified = anchor.kind === 'pair' ? reviewAnchorIndex(anchor, this.view.rows, preferNew) : this.firstRow;
    this.positions.set(this.loadedKey, {
      unified: unified, horizontal: this.horizontal, widest: this.widest, preferNew: preferNew
    });
  }

  private openFile(index: number): void {
    this.rememberFile();
    this.token++;
    this.showList = false;
    const total: number = this.summary.files.length;
    const next: number = this.clampIndex(index);
    const nextKey = this.targetKey(next);
    if (this.currentIndex !== next || (this.loadedKey && this.loadedKey !== nextKey)) {
      this.firstRow = 0;
      this.preferNew = false;
      this.horizontal = 0;
      this.widest = 0;
    }
    this.loadedKey = nextKey;
    this.layoutVersion++;
    this.currentIndex = next;
    const view = new ReviewView();
    view.index = next;
    view.total = total;
    if (total <= 0) {
      view.status = 'missing';
      this.rows.setData([]);
      this.view = view;
      return;
    }
    const file: TurnChangeFile = this.summary.files[next];
    const token: number = this.token;
    view.status = 'loading';
    view.display = safeLabel(file.display, file.path);
    this.rows.setData([]);
    this.view = view;
    this.fetchDiff(next, file, token).catch((_err: Object): void => {});
  }

  private async colorRows(rows: ReviewRow[], path: string): Promise<void> {
    if (!rows.length || rows.length > 1500) { return; }
    const name = path.substring(path.lastIndexOf('/') + 1);
    const dot = name.lastIndexOf('.');
    if (dot < 0) { return; }
    const language = codeHint(name.substring(dot + 1));
    if (!language) { return; }
    const lines: string[] = [];
    const kinds: string[] = [];
    let size = 0;
    for (const row of rows) {
      size += row.text.length + 1;
      if (size > 65536) { return; }
      lines.push(row.text);
      kinds.push(row.kind);
    }
    try {
      const task = new taskpool.Task(diffSyntax, lines, kinds, language);
      const result = await taskpool.execute(task);
      if (!Array.isArray(result) || result.length !== rows.length) { return; }
      const colors: LineSyntax[] = result;
      for (let i = 0; i < rows.length; i++) {
        rows[i].beforeColors = colors[i].before;
        rows[i].afterColors = colors[i].after;
      }
    } catch (_err) { /* Keep the original, selectable text if coloring is unavailable. */ }
  }

  private async fetchDiff(index: number, file: TurnChangeFile, token: number): Promise<void> {
    let result: TurnChangeDiff | undefined = undefined;
    let failed: boolean = false;
    try {
      result = await this.loadDiff(index, file.path);
    } catch (err) {
      failed = true;
    }
    if (!this.active || token !== this.token || this.currentIndex !== index) {
      return;
    }
    if (failed || result === undefined) {
      this.showFailed(index, file);
      return;
    }
    const built: ReviewView | undefined = buildReview(result, file, index, this.summary.files.length,
      this.summary.toolOnly === true, token);
    if (built === undefined) {
      this.showFailed(index, file);
      return;
    }
    await this.colorRows(built.rows, file.path);
    if (!this.active || token !== this.token || this.currentIndex !== index) { return; }
    const paired = this.split && built.canSplit;
    const target = paired ? sideBySide(built.rows) : built.rows;
    const saved = this.positions.get(this.loadedKey);
    if (saved && built.rows.length > 0) {
      const indexInFile = Math.min(saved.unified, built.rows.length - 1);
      this.firstRow = paired ? reviewAnchorIndex(built.rows[indexInFile], target, saved.preferNew) : indexInFile;
      this.preferNew = saved.preferNew;
      this.horizontal = saved.horizontal;
      this.widest = saved.widest;
    }
    this.rows.setData(target);
    this.view = built;
  }

  private showFailed(index: number, file: TurnChangeFile): void {
    const view = new ReviewView();
    view.status = 'failed';
    view.index = index;
    view.total = this.summary.files.length;
    view.display = safeLabel(file.display, file.path);
    this.rows.setData([]);
    this.view = view;
  }

  private step(delta: number): void {
    const next: number = this.currentIndex + delta;
    if (next < 0 || next >= this.summary.files.length) {
      return;
    }
    this.openFile(next);
  }

  private retry(): void {
    this.openFile(this.view.index);
  }

  private toggleList(): void {
    if (this.summary.files.length > 1) {
      if (!this.showList) { this.choices.setData(this.summary.files); }
      this.showList = !this.showList;
    }
  }

  private canPreviewNow(): boolean {
    if (this.view.status !== 'ready' || !this.view.loadedAfter) {
      return false;
    }
    const file: TurnChangeFile | undefined = this.currentFile();
    if (file === undefined) {
      return false;
    }
    return this.canPreview(this.view.index, file.path);
  }

  private previewCurrent(): void {
    if (!this.canPreviewNow()) {
      return;
    }
    const file: TurnChangeFile | undefined = this.currentFile();
    if (file === undefined) {
      return;
    }
    this.rememberFile();
    this.onPreview(this.view.index, file.path, this.view.previewLine, {
      positions: this.positions,
      split: this.split, wrap: this.wrap, first: this.firstRow,
      horizontal: this.horizontal, preferNew: this.preferNew
    });
  }

  private noteLabel(): Resource {
    if (this.view.note === 'created') {
      return this.summary.toolOnly === true
        ? $r('app.string.mobile_changes_review_tool_created')
        : $r('app.string.mobile_changes_review_created');
    }
    if (this.view.note === 'deleted') {
      return this.summary.toolOnly === true
        ? $r('app.string.mobile_changes_review_tool_deleted')
        : $r('app.string.mobile_changes_review_deleted');
    }
    if (this.view.note === 'unchanged') {
      return $r('app.string.mobile_changes_review_unchanged');
    }
    return $r('app.string.mobile_changes_review_empty');
  }

  private hunkLabel(row: ReviewRow): ResourceStr {
    if (row.kind === 'toolhunk') {
      return $r('app.string.mobile_changes_review_tool_hunk', row.hunkNo);
    }
    return row.text;
  }

  @Builder
  HeaderCounts(file: TurnChangeFile | undefined) {
    if (file !== undefined) {
      if (file.binary) {
        Text($r('app.string.mobile_changes_binary'))
          .fontSize(12)
          .fontColor(Light.TEXT_SECONDARY)
      } else if (file.oversized) {
        Text($r('app.string.mobile_changes_oversized'))
          .fontSize(12)
          .fontColor(Light.TEXT_SECONDARY)
      } else {
        Text('+' + file.added)
          .fontSize(12)
          .fontColor(Light.SUCCESS)
        Text('-' + file.deleted)
          .fontSize(12)
          .fontColor(Light.DANGER)
      }
    }
  }

  @Builder
  ReviewHeader() {
    Row({ space: 8 }) {
      Row({ space: 6 }) {
        Text(this.displayLabel())
          .fontSize(15)
          .fontWeight(FontWeight.Medium)
          .fontColor(Light.TEXT)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
        if (this.view.total > 1) {
          Text((this.view.index + 1) + '/' + this.view.total)
            .fontSize(12)
            .fontColor(Light.TEXT_SECONDARY)
          SymbolGlyph(this.showList ? $r('sys.symbol.chevron_up') : $r('sys.symbol.chevron_down'))
            .fontSize(11)
            .fontColor([Light.TEXT_SECONDARY])
        }
      }
      .layoutWeight(1)
      .padding({ left: 8, right: 6, top: 8, bottom: 8 })
      .borderRadius(12)
      .stateStyles({ pressed: { .backgroundColor(this.view.total > 1 ? Light.PRESS_BG : Color.Transparent) } })
      .clickEffect(null)
      .accessibilityGroup(true)
      .accessibilityText(this.view.total > 1
        ? localizedOr(getContext(this), $r('app.string.mobile_changes_pick_file_aria', this.displayLabel()), this.displayLabel())
        : this.displayLabel())
      .onClick((): void => {
        this.toggleList();
      })
      if (this.view.total > 1) {
        Row({ space: 8 }) {
          this.HeaderCounts(this.currentFile())
        }
        .padding({ right: 4 })
      }
    }
    .width('100%')
    .padding({ left: 8, right: 16, top: 4, bottom: 4 })
    .alignItems(VerticalAlign.Center)
  }

  @Builder
  FileListRow(file: TurnChangeFile, index: number) {
    Row({ space: 10 }) {
      Text(this.fileLabel(file))
        .fontSize(14)
        .fontWeight(index === this.view.index ? FontWeight.Medium : FontWeight.Normal)
        .fontColor(index === this.view.index ? Light.ACCENT : Light.TEXT)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1)
      Row({ space: 8 }) {
        this.HeaderCounts(file)
      }
      if (index === this.view.index) {
        SymbolGlyph($r('sys.symbol.checkmark'))
          .fontSize(14)
          .fontColor([Light.ACCENT])
      }
    }
    .width('100%')
    .constraintSize({ minHeight: 48 })
    .padding({ left: 12, right: 10, top: 8, bottom: 8 })
    .borderRadius(12)
    .backgroundColor(index === this.view.index ? Light.ACCENT_SOFT : Color.Transparent)
    .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
    .clickEffect(null)
    .alignItems(VerticalAlign.Center)
    .accessibilityGroup(true)
    .accessibilityText($r('app.string.mobile_changes_view_aria', this.fileLabel(file)))
    .onClick((): void => {
      this.openFile(index);
    })
  }

  @Builder
  FileList() {
    List({ space: 2 }) {
      LazyForEach(this.choices, (file: TurnChangeFile, index: number) => {
        ListItem() {
          this.FileListRow(file, index)
        }
      }, (file: TurnChangeFile, index: number): string =>
        index + '|' + file.path + '|' + file.display + '|' + file.added + '|' + file.deleted +
        (file.binary ? '|b' : '') + (file.oversized ? '|o' : '') + '|' + (index === this.view.index ? 'c' : ''))
    }
    .width('100%')
    .layoutWeight(1)
    .cachedCount(8)
    .scrollBar(BarState.Auto)
    .padding({ left: 12, right: 12, top: 4, bottom: 8 })
  }

  @Builder
  StatusText(label: Resource) {
    Column() {
      Text(label)
        .fontSize(14)
        .fontColor(Light.TEXT_SECONDARY)
        .textAlign(TextAlign.Center)
    }
    .width('100%')
    .layoutWeight(1)
    .padding({ left: 24, right: 24 })
    .justifyContent(FlexAlign.Center)
    .alignItems(HorizontalAlign.Center)
  }

  @Builder
  LoadingView() {
    Row({ space: 10 }) {
      LoadingProgress()
        .width(18)
        .height(18)
        .color(Light.ACCENT)
      Text($r('app.string.mobile_changes_review_loading'))
        .fontSize(14)
        .fontColor(Light.TEXT_SECONDARY)
    }
    .width('100%')
    .layoutWeight(1)
    .justifyContent(FlexAlign.Center)
    .alignItems(VerticalAlign.Center)
  }

  @Builder
  FailedView() {
    Column({ space: 12 }) {
      Text($r('app.string.mobile_changes_review_error'))
        .fontSize(14)
        .fontColor(Light.TEXT_SECONDARY)
      Button() {
        Text($r('app.string.mobile_changes_review_retry'))
          .fontSize(14)
          .fontWeight(FontWeight.Medium)
          .fontColor(Light.ACCENT)
      }
      .height(40)
      .padding({ left: 20, right: 20 })
      .backgroundColor(Light.ACCENT_SOFT)
      .accessibilityText($r('app.string.mobile_changes_review_retry_aria'))
      .onClick((): void => {
        this.retry();
      })
    }
    .width('100%')
    .layoutWeight(1)
    .justifyContent(FlexAlign.Center)
    .alignItems(HorizontalAlign.Center)
  }

  @Builder
  NoteBanner(label: Resource, warning: boolean) {
    Text(label)
      .fontSize(12)
      .fontColor(warning ? Light.WARNING : Light.TEXT_SECONDARY)
      .width('100%')
      .padding({ left: 12, right: 12, top: 4, bottom: 4 })
  }

  @Builder
  RowGutter(value: string) {
    Text(value)
      .fontSize(11)
      .fontFamily(this.codeFamily)
      .fontColor(Light.TEXT_SECONDARY)
      .textAlign(TextAlign.End)
      .width(32)
  }

  private changeLayout(split: boolean, wrap: boolean): void {
    const anchor = this.rows.getData(this.firstRow);
    if (this.view.canSplit && split !== this.split) {
      const target = split ? sideBySide(this.view.rows) : this.view.rows;
      if (anchor) {
        if (split) { this.preferNew = anchor.kind === 'add'; }
        this.firstRow = reviewAnchorIndex(anchor, target, this.preferNew);
      }
      this.rows.setData(target);
    }
    this.split = split;
    this.wrap = wrap;
    this.layoutVersion++;
  }

  private panCode(offset: number): void {
    if (this.wrap || this.columnWidth <= 0) { return; }
    const limit = Math.max(0, this.widest - this.columnWidth);
    this.horizontal = Math.max(0, Math.min(limit, this.panOrigin - offset));
  }

  // Keep the native selection actions intact. The full line is the text from
  // this side of the diff, before wrapping/clipping and without the gutter.
  private lineMenu(value: string): EditMenuOptions {
    const version = this.layoutVersion;
    const token = this.token;
    const id = TextMenuItemId.of('dshm.diff.copyLine');
    const current = (): boolean => this.active && !this.showList && this.view.status === 'ready' &&
      version === this.layoutVersion && token === this.token && value.length > 0;
    const prepare = (items: TextMenuItem[]): TextMenuItem[] => {
      const menu = items.filter((item: TextMenuItem): boolean => !item.id.equals(id));
      const copy = menu.findIndex((item: TextMenuItem): boolean => item.id.equals(TextMenuItemId.COPY));
      if (copy >= 0 && current()) {
        const action: TextMenuItem = { id: id, content: $r('app.string.mobile_changes_copy_line') };
        menu.splice(copy + 1, 0, action);
      }
      return menu;
    };
    const options: EditMenuOptions = {
      onCreateMenu: prepare,
      onPrepareMenu: prepare,
      onMenuItemClick: (item: TextMenuItem, _range: TextRange): boolean => {
        if (!item.id.equals(id)) { return false; }
        if (current()) { copyMobileText(this.getUIContext(), value); }
        return true;
      }
    };
    return options;
  }

  @Builder
  SyntaxSpans(value: string, runs?: CodeRun[]) {
    if (runs && runs.length > 0) {
      ForEach(runs, (run: CodeRun) => {
        Span(run.text).fontColor(codeColor(run.kind, isNativeDark(), Light.TEXT))
      }, (_run: CodeRun, index: number): string => index.toString())
    } else {
      Span(value).fontColor(Light.TEXT)
    }
  }

  @Builder
  CodeText(value: string, runs?: CodeRun[]) {
    if (this.wrap) {
      Text() {
        this.SyntaxSpans(clipText(value, MAX_LINE_CHARS, false, undefined), runs)
      }
        .fontSize(this.codeSize).fontFamily(this.codeFamily).fontColor(Light.TEXT)
        .wordBreak(WordBreak.BREAK_ALL).layoutWeight(1).copyOption(CopyOptions.LocalDevice)
        .editMenuOptions(this.lineMenu(value))
    } else {
      Scroll() {
        Text() {
          this.SyntaxSpans(value, runs)
        }.fontSize(this.codeSize).fontFamily(this.codeFamily).fontColor(Light.TEXT)
          .maxLines(1).copyOption(CopyOptions.LocalDevice)
          .editMenuOptions(this.lineMenu(value))
          .onAreaChange((_old: Area, area: Area): void => {
            this.widest = Math.max(this.widest, Number(area.width));
          })
          .translate({ x: -this.horizontal })
      }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).align(Alignment.Start)
        .layoutWeight(1).clip(true).enableScrollInteraction(false)
        .onAreaChange((_old: Area, area: Area): void => {
          const width = Number(area.width);
          if (width > 0) { this.columnWidth = width; }
        })
    }
  }

  @Builder
  DiffCell(number: string, value: string, changed: boolean, added: boolean, runs?: CodeRun[]) {
    Row({ space: 5 }) {
      this.RowGutter(number)
      this.CodeText(value, runs)
    }.padding({ top: 4, bottom: 4, right: 5 }).layoutWeight(1).alignItems(VerticalAlign.Top)
      .backgroundColor(changed ? (added ? Light.SUCCESS_SOFT : Light.DANGER_SOFT) : Light.SURFACE_ALT)
  }

  @Builder
  LineRow(row: ReviewRow) {
    if (row.kind === 'hunk' || row.kind === 'toolhunk') {
      Text(this.hunkLabel(row))
        .width('100%')
        .fontSize(12)
        .fontFamily(this.codeFamily)
        .fontColor(Light.ACCENT)
        .backgroundColor(Light.ACCENT_SOFT)
        .padding({ left: 10, right: 8, top: 5, bottom: 5 })
        .wordBreak(WordBreak.BREAK_ALL)
    } else if (this.split && this.view.canSplit) {
      Row({ space: 1 }) {
        this.DiffCell(row.oldNo, row.beforeText ?? row.text, row.beforeText !== undefined, false, row.beforeColors)
        this.DiffCell(row.newNo, row.afterText ?? row.text, row.afterText !== undefined, true, row.afterColors)
      }.width('100%').alignItems(VerticalAlign.Top)
    } else {
      Row({ space: 4 }) {
        this.RowGutter(row.oldNo)
        this.RowGutter(row.newNo)
        Text(row.sign)
          .width(14)
          .textAlign(TextAlign.Center)
          .fontSize(this.codeSize)
          .fontColor(row.kind === 'add' ? Light.SUCCESS : row.kind === 'del' ? Light.DANGER : Light.TEXT_SECONDARY)
        this.CodeText(row.text, row.kind === 'del' ? row.beforeColors : row.afterColors)
      }
      .alignItems(VerticalAlign.Top)
      .width('100%')
      .padding({ left: 8, right: 8, top: 3, bottom: 3 })
      .backgroundColor(row.kind === 'add' ? Light.SUCCESS_SOFT
        : row.kind === 'del' ? Light.DANGER_SOFT : Light.SURFACE_ALT)
    }
  }

  @Builder
  TextBody() {
    if (this.view.rows.length === 0) {
      this.StatusText(this.noteLabel())
    } else {
      Row({ space: 6 }) {
        if (this.view.canSplit) {
          Button(this.split ? $r('app.string.mobile_changes_unified') : $r('app.string.mobile_changes_split'))
            .fontSize(13).fontColor(Light.ACCENT).height(34).backgroundColor(Light.PRESS_BG)
            .onClick((): void => { this.changeLayout(!this.split, this.wrap); })
        }
        Button(this.wrap ? $r('app.string.chat_code_scroll') : $r('app.string.chat_code_wrap'))
          .fontSize(13).fontColor(Light.ACCENT).height(34).backgroundColor(Light.PRESS_BG)
          .onClick((): void => { this.changeLayout(this.split, !this.wrap); })
        if (!this.wrap && (this.horizontal > 0 || (this.columnWidth > 0 && this.widest > this.columnWidth + 1))) {
          Button(this.horizontal > 0 ? $r('app.string.mobile_changes_start') : $r('app.string.mobile_changes_end'))
            .height(34).fontSize(13).fontColor(Light.ACCENT).backgroundColor(Color.Transparent)
            .padding({ left: 6, right: 6 })
            .onClick((): void => {
              this.horizontal = this.horizontal > 0 ? 0 : Math.max(0, this.widest - this.columnWidth);
            })
        }
      }.width('100%').padding({ left: 16, right: 16, top: 4, bottom: 6 })
      if (this.view.note.length > 0) {
        this.NoteBanner(this.noteLabel(), false)
      }
      if (this.view.coarse) {
        this.NoteBanner($r('app.string.mobile_changes_review_coarse'), true)
      }
      if (this.view.truncated) {
        this.NoteBanner($r('app.string.mobile_changes_review_truncated', MAX_RENDERED_LINES), true)
      }
      if (this.wrap && this.view.clipped) {
        this.NoteBanner($r('app.string.mobile_changes_review_clipped'), true)
      }
      ForEach([this.layoutVersion], (version: number) => {
        List({ initialIndex: Math.min(this.firstRow, Math.max(0, this.rows.totalCount() - 1)) }) {
          LazyForEach(this.rows, (row: ReviewRow) => {
            ListItem() {
              this.LineRow(row)
            }
          }, (row: ReviewRow): string => row.key)
        }
        .width('100%')
        .layoutWeight(1)
        .cachedCount(6)
        .onScrollIndex((first: number): void => { if (version === this.layoutVersion && first >= 0) { this.firstRow = first; } })
        .scrollBar(BarState.Auto)
        .padding({ bottom: 8 })
        .parallelGesture(PanGesture({ fingers: 1, direction: PanDirection.Horizontal, distance: 6 })
          .onActionStart((): void => { this.panOrigin = this.horizontal; })
          .onActionUpdate((event: GestureEvent): void => { this.panCode(event.offsetX); }))
      }, (version: number): string => String(version))
    }
  }

  @Builder
  Pager() {
    MobileSheetActions({ actionHeight: 64 }) {
      Row({ space: 8 }) {
        if (this.view.total > 1) {
          Button() {
            Text($r('app.string.mobile_changes_review_prev'))
              .fontSize(14)
              .fontWeight(600)
              .fontColor(neutralText())
              .maxLines(1)
          }
          .height(44)
          .layoutWeight(1)
          .padding(0)
          .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
          .systemMaterial(actionButtonMaterial(neutralTint()))
          .enabled(this.view.index > 0)
          .opacity(this.view.index > 0 ? 1 : 0.4)
          .accessibilityText($r('app.string.mobile_changes_review_prev_aria'))
          .onClick((): void => {
            this.step(-1);
          })
        }
        Button() {
          Text($r('app.string.mobile_changes_review_preview'))
            .fontSize(14)
            .fontWeight(600)
            .fontColor(Color.White)
            .maxLines(1)
        }
        .height(44)
        .layoutWeight(1.4)
        .padding(0)
        .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
        .systemMaterial(actionButtonMaterial(accentTint()))
        .enabled(this.canPreviewNow())
        .opacity(this.canPreviewNow() ? 1 : 0.4)
        .accessibilityText($r('app.string.mobile_changes_review_preview_aria'))
        .onClick((): void => {
          this.previewCurrent();
        })
        if (this.view.total > 1) {
          Button() {
            Text($r('app.string.mobile_changes_review_next'))
              .fontSize(14)
              .fontWeight(600)
              .fontColor(neutralText())
              .maxLines(1)
          }
          .height(44)
          .layoutWeight(1)
          .padding(0)
          .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
          .systemMaterial(actionButtonMaterial(neutralTint()))
          .enabled(this.view.index + 1 < this.view.total)
          .opacity(this.view.index + 1 < this.view.total ? 1 : 0.4)
          .accessibilityText($r('app.string.mobile_changes_review_next_aria'))
          .onClick((): void => {
            this.step(1);
          })
        }
      }
      .width('100%')
      .padding({ left: 12, right: 12, top: 8, bottom: 12 })
    }
  }

  build() {
    Column() {
      this.ReviewHeader()
      Divider()
        .strokeWidth(0.5)
        .color(Light.DIVIDER)
      if (!this.showList && this.summary.toolOnly === true) {
        this.NoteBanner($r('app.string.mobile_changes_tool_note'), false)
      }
      if (this.showList) {
        this.FileList()
      } else if (this.view.status === 'loading') {
        this.LoadingView()
      } else if (this.view.status === 'failed') {
        this.FailedView()
      } else if (this.view.status === 'missing') {
        this.StatusText($r('app.string.mobile_changes_review_missing'))
      } else if (this.view.kind === 'binary') {
        this.StatusText($r('app.string.mobile_changes_review_binary'))
      } else if (this.view.kind === 'oversized') {
        this.StatusText($r('app.string.mobile_changes_review_oversized'))
      } else if (this.view.kind === 'text') {
        this.TextBody()
      } else {
        this.StatusText($r('app.string.mobile_changes_review_missing'))
      }
      if (!this.showList && (this.view.total > 1 || this.canPreviewNow())) { this.Pager() }
    }
    .width('100%')
    .height('100%')
    .alignItems(HorizontalAlign.Start)
  }
}
// Each hunk is a separate fragment. Run the lexer on each side so removed
// strings and comments cannot change the lexical state of inserted lines.
interface LineSyntax {
  before: CodeRun[];
  after: CodeRun[];
}

@Concurrent
function diffSyntax(lines: string[], kinds: string[], language: string): LineSyntax[] {
  const colors: LineSyntax[] = [];
  for (let i = 0; i < lines.length; i++) { colors.push({ before: [], after: [] }); }
  for (let side = 0; side < 2; side++) {
    const before = side === 0;
    const indices: number[] = [];
    const text: string[] = [];
    for (let i = 0; i <= lines.length; i++) {
      if (i < lines.length && kinds[i] !== 'hunk' && kinds[i] !== 'toolhunk') {
        if (kinds[i] !== (before ? 'add' : 'del')) {
          indices.push(i);
          text.push(lines[i]);
        }
        continue;
      }
      if (!indices.length) { continue; }
      const runs = longCodeRuns(text.join('\n'), language);
      let line = 0;
      for (const run of runs) {
        const parts: string[] = run.text.split('\n');
        for (let j = 0; j < parts.length; j++) {
          if (j > 0) { line++; }
          if (!parts[j]) { continue; }
          const index = indices[line];
          const target = before ? colors[index].before : colors[index].after;
          target.push({ text: parts[j], kind: run.kind });
        }
      }
      for (const index of indices) {
        const row = colors[index];
        const spans = before ? row.before : row.after;
        if (spans.length > 48 || lines[index].length > 1000 ||
          spans.map((span: CodeRun): string => span.text).join('') !== lines[index]) {
          spans.length = 0;
        }
      }
      indices.length = 0;
      text.length = 0;
    }
  }
  return colors;
}
