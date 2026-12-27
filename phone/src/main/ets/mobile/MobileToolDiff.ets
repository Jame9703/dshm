/** .52 返回的是局部片段。只在展开时计算当前片段，行号不冒充文件中的位置。 */
import { diffLines, DiffLineKind, intendedDiffOf, ToolState, TrajectoryKind } from 'appstate';
import type { DiffLine, ToolDiff, TrajectoryItem } from 'appstate';
import { Light } from './MobileTheme';

const PAGE_ROWS: number = 20;
const MAX_LINE: number = 320;

interface MobileDiffLine {
  before: string;
  after: string;
  sign: string;
  text: string;
}

class MobileDiffView {
  status: string = 'empty';
  path: string = '';
  index: number = 0;
  count: number = 0;
  added: number = 0;
  removed: number = 0;
  clipped: boolean = false;
  rows: MobileDiffLine[] = [];
}

export function hasMobileToolDiff(item: TrajectoryItem): boolean {
  if (item.kind !== TrajectoryKind.TOOL || item.toolDiffStatus === 'nested') { return false; }
  return !!item.toolDiffStatus || item.toolName === 'write' || item.toolName === 'edit' ||
    item.toolName === 'apply_patch' || (item.toolName === 'str_replace_editor' &&
      item.toolArgs.length <= 65536 && intendedDiffOf(item.toolName, item.toolArgs) !== null);
}

/** 在纯文本中显式呈现方向控制符，裁剪长行时保留完整 UTF-16 代理对。 */
function visibleLine(text: string, view: MobileDiffView): string {
  const safe = text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g,
    (ch: string): string => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
  if (safe.length <= MAX_LINE) { return safe; }
  view.clipped = true;
  const last = safe.charCodeAt(MAX_LINE - 1);
  return safe.substring(0, last >= 0xd800 && last <= 0xdbff ? MAX_LINE - 1 : MAX_LINE) + '…';
}

function buildDiff(item: TrajectoryItem, index: number): MobileDiffView {
  const view = new MobileDiffView();
  if (!hasMobileToolDiff(item)) { return view; }
  let diff: ToolDiff | null = null;
  if (item.toolState === ToolState.RUNNING) {
    if (item.toolArgs.length > 65536) { view.status = 'large'; return view; }
    diff = intendedDiffOf(item.toolName, item.toolArgs);
    view.status = 'preview';
  } else if (item.toolState === ToolState.SUCCESS) {
    view.status = item.toolDiffStatus ?? 'empty';
    if (view.status !== 'applied' && view.status !== 'partial') { return view; }
    const parts = item.toolDiffs;
    if (parts === undefined || !parts.length || index < 0 || index >= parts.length) {
      view.status = 'invalid';
      return view;
    }
    view.count = parts.length;
    view.index = index;
    diff = parts[index];
  } else {
    view.status = item.toolState === ToolState.PENDING ? 'empty' : 'failed';
    return view;
  }
  if (diff === null || !diff.path.trim() || diff.path.length > 1024 ||
    /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(diff.path)) {
    view.status = 'invalid';
    return view;
  }
  view.path = diff.path;
  const oldText = diff.oldText ?? '';
  const newText = diff.newText;
  if (oldText.includes('\u0000') || newText.includes('\u0000')) { view.status = 'binary'; return view; }
  if (oldText === newText) { view.status = 'empty'; return view; }
  // 超过共享 LCS 的开销上限时不使用“全删全增”的估算计数。
  const oldLines = oldText ? oldText.split('\n', 601).length : 0;
  const newLines = newText ? newText.split('\n', 601).length : 0;
  if (oldLines + newLines > 600 || oldLines * newLines > 250 * 250) {
    view.status = 'large';
    return view;
  }
  const lines: DiffLine[] = diffLines(diff.oldText, newText);
  let before: number = 0;
  let after: number = 0;
  for (const line of lines) {
    const add = line.kind === DiffLineKind.ADDED;
    const remove = line.kind === DiffLineKind.REMOVED;
    if (add) { view.added++; } else { before++; }
    if (remove) { view.removed++; } else { after++; }
    view.rows.push({
      before: add ? '' : before.toString(),
      after: remove ? '' : after.toString(),
      sign: add ? '+' : (remove ? '−' : ''),
      text: visibleLine(line.text, view)
    });
  }
  return view;
}

@Component
export struct MobileToolDiff {
  @Prop @Watch('reset') item: TrajectoryItem;
  @Prop codeFamily: string = 'monospace';
  @Prop codeSize: number = 13;
  @State private view: MobileDiffView = new MobileDiffView();
  @State private page: number = 0;

  aboutToAppear(): void {
    this.reset();
  }

  private reset(): void {
    this.openHunk(0);
  }

  private openHunk(index: number): void {
    this.page = 0;
    this.view = buildDiff(this.item, index);
  }

  private caption(): Resource {
    switch (this.view.status) {
      case 'preview': return $r('app.string.mobile_diff_preview');
      case 'applied': return $r('app.string.mobile_diff_applied');
      case 'partial': return $r('app.string.mobile_diff_partial');
      case 'failed': return $r('app.string.mobile_diff_failed');
      case 'truncated': return $r('app.string.mobile_diff_truncated');
      case 'binary': return $r('app.string.mobile_diff_binary');
      case 'large': return $r('app.string.mobile_diff_large');
      case 'empty': return $r('app.string.mobile_diff_empty');
      case 'stopped': return $r('app.string.mobile_diff_stopped');
      default: return $r('app.string.mobile_diff_invalid');
    }
  }

  private move(hunk: boolean, step: number): void {
    if (hunk) { this.openHunk(this.view.index + step); }
    else { this.page += step; }
  }

  @Builder
  Pager(hunk: boolean, index: number, total: number) {
    Row({ space: 8 }) {
      Button(hunk ? $r('app.string.mobile_diff_prev_hunk') : $r('app.string.mobile_diff_prev_page'))
        .fontSize(12)
        .fontColor(Light.ACCENT)
        .backgroundColor(Light.ACCENT_SOFT)
        .height(40)
        .layoutWeight(1)
        .enabled(index > 0)
        .onClick((): void => { this.move(hunk, -1); })
      Text((index + 1) + ' / ' + total)
        .fontSize(12)
        .fontColor(Light.TEXT_SECONDARY)
      Button(hunk ? $r('app.string.mobile_diff_next_hunk') : $r('app.string.mobile_diff_next_page'))
        .fontSize(12)
        .fontColor(Light.ACCENT)
        .backgroundColor(Light.ACCENT_SOFT)
        .height(40)
        .layoutWeight(1)
        .enabled(index + 1 < total)
        .onClick((): void => { this.move(hunk, 1); })
    }
    .width('100%')
    .padding({ left: 8, right: 8 })
  }

  @Builder
  Gutter(value: ResourceStr) {
    Text(value)
      .fontSize(11)
      .fontFamily(this.codeFamily)
      .fontColor(Light.TEXT_SECONDARY)
      .textAlign(TextAlign.End)
      .width(30)
  }

  @Builder
  CodeRow(line: MobileDiffLine) {
    Row({ space: 4 }) {
      this.Gutter(line.before)
      this.Gutter(line.after)
      Text(line.sign)
        .width(14)
        .textAlign(TextAlign.Center)
        .fontSize(this.codeSize)
        .fontColor(line.sign === '+' ? Light.SUCCESS : Light.DANGER)
      Text(line.text)
        .fontSize(this.codeSize)
        .fontFamily(this.codeFamily)
        .fontColor(Light.TEXT)
        .wordBreak(WordBreak.BREAK_ALL)
        .layoutWeight(1)
    }
    .alignItems(VerticalAlign.Top)
    .width('100%')
    .padding({ top: 3, bottom: 3, right: 8 })
    .backgroundColor(line.sign === '+' ? Light.SUCCESS_SOFT : line.sign === '−' ? Light.DANGER_SOFT : Light.SURFACE_ALT)
  }

  build() {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        Text(this.caption())
          .layoutWeight(1)
          .fontSize(13)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.view.status === 'applied' ? Light.TEXT : Light.WARNING)
        if (this.view.rows.length > 0) {
          Text('+' + this.view.added)
            .fontColor(Light.SUCCESS)
            .fontSize(13)
          Text('−' + this.view.removed)
            .fontColor(Light.DANGER)
            .fontSize(13)
        }
      }
      .padding({ left: 12, right: 12 })
      .width('100%')
      if (this.view.path) {
        Text(this.view.path)
          .fontFamily(this.codeFamily)
          .fontSize(12)
          .fontColor(Light.TEXT_SECONDARY)
          .wordBreak(WordBreak.BREAK_ALL)
          .padding({ left: 12, right: 12 })
          .width('100%')
      }
      if (this.view.count > 1) {
        this.Pager(true, this.view.index, this.view.count)
      }
      if (this.view.rows.length > 0) {
        Row({ space: 4 }) {
          this.Gutter($r('app.string.mobile_diff_before'))
          this.Gutter($r('app.string.mobile_diff_after'))
          Text($r('app.string.mobile_diff_lines'))
            .margin({ left: 14 })
            .fontColor(Light.TEXT_SECONDARY)
            .fontSize(11)
        }
        .width('100%')
        Column() {
          ForEach(this.view.rows.slice(this.page * PAGE_ROWS, (this.page + 1) * PAGE_ROWS), (line: MobileDiffLine) => {
            this.CodeRow(line)
          }, (line: MobileDiffLine) => this.view.index + ':' + line.before + ':' + line.after + ':' + line.text)
        }
        .width('100%')
        if (this.view.clipped) {
          Text($r('app.string.mobile_diff_clipped'))
            .fontSize(12)
            .fontColor(Light.WARNING)
            .padding({ left: 12, right: 12 })
        }
        if (this.view.rows.length > PAGE_ROWS) {
          this.Pager(false, this.page, Math.ceil(this.view.rows.length / PAGE_ROWS))
        }
      }
    }
    .padding({ top: 11, bottom: 11 })
    .width('100%')
    .borderRadius(13)
    .alignItems(HorizontalAlign.Start)
    .backgroundColor(Light.SURFACE_ALT)
    .clip(true)
  }
}
