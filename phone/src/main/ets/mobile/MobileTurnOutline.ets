/**
 * 手机原生 · 轮次导航（对齐 .52 WebUI chat TurnNavigator / turn-rail-items 与 turnOutline 投影）。
 * 仅在进入浮窗时按需读取大纲，不参与会话首帧；最新轮次在上，列表分批懒加载。
 * 支持按轮次数字与文本筛选；跳转始终携带原始顺序的下一条 seq，最后一轮传 -1。
 * turn=0 表示仅本地提问、没有确定轮号，界面单独标注并提示范围。
 */
import { MobileSheetActions } from './MobileSheetActions';
import type { MobileTurnMark } from 'appstate';
import { actionButtonMaterial, immersiveMaterialSupported, localizedOr } from 'platform';
import { maskedDisplay } from './MobileSecretDisplay';
import { Light, accentTint } from './MobileTheme';

const TURN_PAGE_SIZE: number = 20;
const PREVIEW_LIMIT: number = 240;

function cleanTurnPreview(value: string): string {
  if (typeof value !== 'string') {
    return '';
  }
  const flat: string = value.replace(/\s+/g, ' ').trim();
  if (flat.length <= PREVIEW_LIMIT) {
    return flat;
  }
  let end: number = PREVIEW_LIMIT;
  const code: number = flat.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) {
    end--;
  }
  return flat.substring(0, end).trim() + '…';
}

function normalizeTurnMarks(input: MobileTurnMark[]): MobileTurnMark[] {
  const out: MobileTurnMark[] = [];
  if (!Array.isArray(input)) {
    return out;
  }
  for (let i: number = 0; i < input.length; i++) {
    const raw: MobileTurnMark | undefined = input[i];
    if (raw === undefined || raw === null) {
      continue;
    }
    if (typeof raw.turn !== 'number' || !Number.isSafeInteger(raw.turn) || raw.turn < 0) {
      continue;
    }
    if (typeof raw.seq !== 'number' || !Number.isSafeInteger(raw.seq) || raw.seq < 0) {
      continue;
    }
    out.push({
      turn: raw.turn,
      seq: raw.seq,
      prompt: cleanTurnPreview(maskedDisplay(raw.prompt)),
      response: cleanTurnPreview(maskedDisplay(raw.response))
    });
  }
  return out;
}

function turnQueryNumber(query: string): number {
  const trimmed: string = query.trim();
  let digits: string = '';
  if (/^[0-9]+$/.test(trimmed)) {
    digits = trimmed;
  } else if (/^第[0-9]+轮$/.test(trimmed)) {
    digits = trimmed.substring(1, trimmed.length - 1);
  }
  if (digits.length === 0 || digits.length > 15) {
    return -1;
  }
  const value: number = Number(digits);
  return Number.isSafeInteger(value) && value >= 0 ? value : -1;
}

function turnMarkMatches(mark: MobileTurnMark, query: string): boolean {
  const normalized: string = query.trim().toLowerCase();
  if (normalized.length === 0) {
    return true;
  }
  const number: number = turnQueryNumber(normalized);
  if (number >= 0) {
    return mark.turn === number;
  }
  return mark.prompt.toLowerCase().includes(normalized) || mark.response.toLowerCase().includes(normalized);
}

/** 保持原始顺序（通常为升序）筛选，只复制匹配项。 */
function filterTurnMarks(marks: MobileTurnMark[], query: string): MobileTurnMark[] {
  const out: MobileTurnMark[] = [];
  for (let i: number = 0; i < marks.length; i++) {
    if (turnMarkMatches(marks[i], query)) {
      out.push(marks[i]);
    }
  }
  return out;
}

/** 最新轮次在上：只反转展示顺序，不改动原始数据集。 */
function displayTurnMarks(filtered: MobileTurnMark[]): MobileTurnMark[] {
  const out: MobileTurnMark[] = [];
  for (let i: number = filtered.length - 1; i >= 0; i--) {
    out.push(filtered[i]);
  }
  return out;
}

/** 原始顺序中紧邻的下一条 seq；已是最后一轮返回 -1。 */
function nextTurnSeq(original: MobileTurnMark[], mark: MobileTurnMark): number {
  for (let i: number = 0; i < original.length; i++) {
    const current: MobileTurnMark = original[i];
    if (current.turn === mark.turn && current.seq === mark.seq) {
      if (i + 1 < original.length) {
        return original[i + 1].seq;
      }
      return -1;
    }
  }
  return -1;
}

function turnMarkKey(mark: MobileTurnMark): string {
  return mark.turn + ':' + mark.seq;
}

@Component
export struct MobileTurnOutline {
  load: () => Promise<MobileTurnMark[]> = (): Promise<MobileTurnMark[]> => Promise.resolve([]);
  jump: (turn: MobileTurnMark, nextSeq: number) => Promise<boolean> =
    (_turn: MobileTurnMark, _nextSeq: number): Promise<boolean> => Promise.resolve(false);

  @State private phase: string = 'idle';
  @State private marks: MobileTurnMark[] = [];
  @State private query: string = '';
  @State private visibleCount: number = TURN_PAGE_SIZE;
  @State private jumpingKey: string = '';
  @State private jumpFailedKey: string = '';
  private active: boolean = false;
  private loadToken: number = 0;
  private jumpToken: number = 0;
  private pendingJump: MobileTurnMark | undefined = undefined;
  private pendingNextSeq: number = -1;

  aboutToAppear(): void {
    this.active = true;
    this.reload();
  }

  aboutToDisappear(): void {
    this.active = false;
    this.loadToken++;
    this.jumpToken++;
    this.phase = 'idle';
    this.filteredSource = undefined;
    this.filteredResult = [];
    this.marks = [];
    this.query = '';
    this.visibleCount = TURN_PAGE_SIZE;
    this.jumpingKey = '';
    this.jumpFailedKey = '';
    this.pendingJump = undefined;
    this.pendingNextSeq = -1;
  }

  private reload(): void {
    if (!this.active || this.phase === 'loading' || this.jumpingKey.length > 0) {
      return;
    }
    this.startLoad();
  }

  private startLoad(): void {
    if (!this.active) {
      return;
    }
    const token: number = ++this.loadToken;
    this.jumpToken++;
    this.phase = 'loading';
    this.marks = [];
    this.visibleCount = TURN_PAGE_SIZE;
    this.jumpingKey = '';
    this.jumpFailedKey = '';
    this.pendingJump = undefined;
    this.pendingNextSeq = -1;
    this.fetch(token).catch((): void => {});
  }

  private async fetch(token: number): Promise<void> {
    let next: MobileTurnMark[] | undefined = undefined;
    let failed: boolean = false;
    try {
      const loaded: MobileTurnMark[] = await this.load();
      if (!Array.isArray(loaded)) {
        failed = true;
      } else {
        next = normalizeTurnMarks(loaded);
      }
    } catch {
      failed = true;
    }
    if (!this.active || token !== this.loadToken) {
      return;
    }
    if (failed || next === undefined) {
      this.marks = [];
      this.phase = 'failed';
      return;
    }
    this.marks = next;
    this.visibleCount = TURN_PAGE_SIZE;
    this.phase = next.length > 0 ? 'ready' : 'empty';
  }

  private changeQuery(text: string): void {
    if (text === this.query) {
      return;
    }
    this.query = text;
    this.visibleCount = TURN_PAGE_SIZE;
    this.jumpFailedKey = '';
  }

  private clearQuery(): void {
    if (this.query.length === 0) {
      return;
    }
    this.query = '';
    this.visibleCount = TURN_PAGE_SIZE;
    this.jumpFailedKey = '';
  }

  private filteredSource: MobileTurnMark[] | undefined = undefined;
  private filteredQuery: string = '';
  private filteredResult: MobileTurnMark[] = [];

  private filteredMarks(): MobileTurnMark[] {
    if (this.query.trim().length === 0) { return this.marks; }
    if (this.filteredSource !== this.marks || this.filteredQuery !== this.query) {
      this.filteredSource = this.marks;
      this.filteredQuery = this.query;
      this.filteredResult = filterTurnMarks(this.marks, this.query);
    }
    return this.filteredResult;
  }

  private visibleMarks(): MobileTurnMark[] {
    const rows: MobileTurnMark[] = this.filteredMarks();
    return displayTurnMarks(rows.slice(Math.max(0, rows.length - this.visibleCount)));
  }

  private hasMore(): boolean {
    return this.filteredMarks().length > this.visibleCount;
  }

  private loadMore(): void {
    if (this.phase !== 'ready') {
      return;
    }
    const total: number = this.filteredMarks().length;
    if (this.visibleCount < total) {
      this.visibleCount = Math.min(total, this.visibleCount + TURN_PAGE_SIZE);
    }
  }

  private hasLocal(): boolean {
    for (let i: number = 0; i < this.marks.length; i++) {
      if (this.marks[i].turn === 0) {
        return true;
      }
    }
    return false;
  }

  private choose(mark: MobileTurnMark): void {
    if (!this.active || this.phase !== 'ready' || this.jumpingKey !== '') {
      return;
    }
    const nextSeq: number = nextTurnSeq(this.marks, mark);
    this.jumpTo(mark, nextSeq);
  }

  private retryJump(): void {
    const mark: MobileTurnMark | undefined = this.pendingJump;
    if (mark === undefined || !this.active || this.jumpingKey !== '') {
      return;
    }
    this.jumpTo(mark, this.pendingNextSeq);
  }

  private async jumpTo(mark: MobileTurnMark, nextSeq: number): Promise<void> {
    if (!this.active || this.phase !== 'ready' || this.jumpingKey !== '') {
      return;
    }
    const key: string = turnMarkKey(mark);
    this.jumpingKey = key;
    this.jumpFailedKey = '';
    this.pendingJump = mark;
    this.pendingNextSeq = nextSeq;
    const token: number = ++this.jumpToken;
    let ok: boolean = false;
    try {
      ok = (await this.jump(mark, nextSeq)) === true;
    } catch {
      ok = false;
    }
    if (!this.active || token !== this.jumpToken) {
      return;
    }
    this.jumpingKey = '';
    if (ok) {
      this.jumpFailedKey = '';
      this.pendingJump = undefined;
      this.pendingNextSeq = -1;
    } else {
      this.jumpFailedKey = key;
    }
  }

  private markLabel(mark: MobileTurnMark): Resource {
    if (mark.turn === 0) {
      return $r('app.string.mobile_turn_outline_local');
    }
    return $r('app.string.mobile_turn_outline_turn', mark.turn);
  }

  private promptText(mark: MobileTurnMark): ResourceStr {
    return mark.prompt.length > 0 ? mark.prompt : $r('app.string.mobile_turn_outline_prompt_empty');
  }

  private responseText(mark: MobileTurnMark): ResourceStr {
    return mark.response.length > 0 ? mark.response : $r('app.string.mobile_turn_outline_response_empty');
  }

  private scopeText(): ResourceStr {
    if (this.query.trim().length > 0) {
      return $r('app.string.mobile_turn_outline_scope_filtered', this.filteredMarks().length, this.marks.length);
    }
    return $r('app.string.mobile_turn_outline_scope', this.marks.length);
  }

  private bottomLabel(): Resource {
    if (this.phase === 'loading' || this.phase === 'idle') {
      return $r('app.string.mobile_turn_outline_refreshing');
    }
    if (this.phase === 'failed') {
      return $r('app.string.mobile_turn_outline_retry');
    }
    return $r('app.string.mobile_turn_outline_refresh');
  }

  private rowAria(mark: MobileTurnMark): Resource {
    const label: string = localizedOr(getContext(this), this.markLabel(mark), '');
    const prompt: string = mark.prompt.length > 0 ? mark.prompt
      : localizedOr(getContext(this), $r('app.string.mobile_turn_outline_prompt_empty'), '');
    const response: string = mark.response.length > 0 ? mark.response
      : localizedOr(getContext(this), $r('app.string.mobile_turn_outline_response_empty'), '');
    return $r('app.string.mobile_turn_outline_row_aria', label, prompt, response);
  }

  @Builder
  TurnRow(mark: MobileTurnMark) {
    Column({ space: 5 }) {
      Row({ space: 8 }) {
        Text(this.markLabel(mark))
          .fontSize(13)
          .fontWeight(FontWeight.Medium)
          .fontColor(mark.turn === 0 ? Light.WARNING : Light.ACCENT)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
        if (this.jumpingKey === turnMarkKey(mark)) {
          LoadingProgress()
            .width(16)
            .height(16)
            .color(Light.ACCENT)
            .accessibilityText($r('app.string.mobile_turn_outline_jumping'))
        } else {
          SymbolGlyph($r('sys.symbol.chevron_right'))
            .fontSize(12)
            .fontColor([Light.TEXT_TERTIARY])
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
      Text(this.promptText(mark))
        .fontSize(15)
        .lineHeight(21)
        .fontColor(mark.prompt.length > 0 ? Light.TEXT : Light.TEXT_TERTIARY)
        .maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .width('100%')
      Text(this.responseText(mark))
        .fontSize(13)
        .lineHeight(19)
        .fontColor(mark.response.length > 0 ? Light.TEXT_SECONDARY : Light.TEXT_TERTIARY)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .width('100%')
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding({ left: 14, right: 12, top: 11, bottom: 11 })
    .borderRadius(16)
    .backgroundColor(Light.SURFACE_ALT)
    .border({ width: 0.5, color: Light.TILE_BORDER })
    .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
    .clickEffect(null)
    .enabled(this.jumpingKey === '' && this.phase === 'ready')
    .accessibilityGroup(true)
    .accessibilityText(this.rowAria(mark))
    .onClick((): void => { this.choose(mark); })
  }

  build() {
    Column({ space: 10 }) {
      Search({ value: this.query, placeholder: $r('app.string.mobile_turn_outline_placeholder') })
        .id('turnOutlineFilter')
        .width('100%')
        .height(44)
        .backgroundColor(Light.FIELD_BG)
        .fontColor(Light.TEXT)
        .placeholderColor(Light.TEXT_TERTIARY)
        .accessibilityText($r('app.string.mobile_turn_outline_filter_aria'))
        .onChange((text: string): void => { this.changeQuery(text); })
      if (this.phase === 'ready' && this.marks.length > 0) {
        Text(this.scopeText())
          .fontSize(12)
          .lineHeight(17)
          .fontColor(Light.TEXT_SECONDARY)
          .width('100%')
        if (this.hasLocal()) {
          Text($r('app.string.mobile_turn_outline_local_scope'))
            .fontSize(12)
            .lineHeight(17)
            .fontColor(Light.WARNING)
            .width('100%')
        }
      }
      if (this.jumpFailedKey.length > 0) {
        Row({ space: 8 }) {
          Text($r('app.string.mobile_turn_outline_jump_failed'))
            .fontSize(13)
            .lineHeight(19)
            .fontColor(Light.DANGER)
            .layoutWeight(1)
          Button($r('app.string.mobile_turn_outline_retry'))
            .height(34)
            .fontSize(13)
            .fontColor(Light.ACCENT)
            .backgroundColor(Light.ACCENT_SOFT)
            .enabled(this.jumpingKey === '')
            .accessibilityText($r('app.string.mobile_turn_outline_jump_retry_aria'))
            .onClick((): void => { this.retryJump(); })
        }
        .width('100%')
        .padding({ left: 12, right: 8, top: 8, bottom: 8 })
        .borderRadius(12)
        .backgroundColor(Light.DANGER_SOFT)
        .alignItems(VerticalAlign.Center)
      }
      if (this.phase === 'loading' || this.phase === 'idle') {
        Column({ space: 10 }) {
          LoadingProgress()
            .width(24)
            .height(24)
            .color(Light.ACCENT)
          Text($r('app.string.mobile_turn_outline_loading'))
            .fontSize(14)
            .fontColor(Light.TEXT_SECONDARY)
        }
        .width('100%')
        .layoutWeight(1)
        .justifyContent(FlexAlign.Center)
        .alignItems(HorizontalAlign.Center)
      } else if (this.phase === 'failed') {
        Column({ space: 8 }) {
          Text($r('app.string.mobile_turn_outline_failed'))
            .fontSize(14)
            .lineHeight(21)
            .fontColor(Light.DANGER)
            .textAlign(TextAlign.Center)
        }
        .width('100%')
        .layoutWeight(1)
        .justifyContent(FlexAlign.Center)
        .alignItems(HorizontalAlign.Center)
        .padding(12)
      } else if (this.phase === 'empty') {
        Column({ space: 8 }) {
          Text($r('app.string.mobile_turn_outline_empty'))
            .fontSize(14)
            .lineHeight(21)
            .fontColor(Light.TEXT_SECONDARY)
            .textAlign(TextAlign.Center)
        }
        .width('100%')
        .layoutWeight(1)
        .justifyContent(FlexAlign.Center)
        .alignItems(HorizontalAlign.Center)
        .padding(12)
      } else if (this.filteredMarks().length === 0) {
        Column({ space: 12 }) {
          Text($r('app.string.mobile_turn_outline_filter_empty'))
            .fontSize(14)
            .lineHeight(21)
            .fontColor(Light.TEXT_SECONDARY)
            .textAlign(TextAlign.Center)
          Button($r('app.string.mobile_turn_outline_clear'))
            .height(38)
            .fontSize(14)
            .fontColor(Light.ACCENT)
            .backgroundColor(Light.ACCENT_SOFT)
            .onClick((): void => { this.clearQuery(); })
        }
        .width('100%')
        .layoutWeight(1)
        .justifyContent(FlexAlign.Center)
        .alignItems(HorizontalAlign.Center)
        .padding(12)
      } else {
        List({ space: 8 }) {
          ForEach(this.visibleMarks(), (mark: MobileTurnMark) => {
            ListItem() {
              this.TurnRow(mark)
            }
          }, (mark: MobileTurnMark): string => JSON.stringify([mark.turn, mark.seq, mark.prompt, mark.response]))
          if (this.hasMore()) {
            ListItem() {
              Text($r('app.string.mobile_turn_outline_loading_more'))
                .fontSize(12)
                .fontColor(Light.TEXT_TERTIARY)
                .width('100%')
                .textAlign(TextAlign.Center)
                .padding({ top: 8, bottom: 10 })
                .accessibilityText($r('app.string.mobile_turn_outline_loading_more'))
                .onClick((): void => { this.loadMore(); })
            }
          } else {
            ListItem() {
              Text($r('app.string.mobile_turn_outline_no_more', this.filteredMarks().length))
                .fontSize(12)
                .fontColor(Light.TEXT_TERTIARY)
                .width('100%')
                .textAlign(TextAlign.Center)
                .padding({ top: 8, bottom: 10 })
            }
          }
        }
        .width('100%')
        .layoutWeight(1)
        .scrollBar(BarState.Auto)
        .onReachEnd((): void => { this.loadMore(); })
      }
      MobileSheetActions({ actionHeight: 44 }) {
        Button() {
          Row({ space: 8 }) {
            if (this.phase === 'loading' || this.phase === 'idle') {
              LoadingProgress()
                .width(18)
                .height(18)
                .color(Color.White)
            }
            Text(this.bottomLabel())
              .fontSize(15)
              .fontWeight(600)
              .fontColor(Color.White)
          }
          .height('100%')
          .alignItems(VerticalAlign.Center)
          .justifyContent(FlexAlign.Center)
        }
        .width('100%')
        .height(44)
        .padding(0)
        .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
        .systemMaterial(actionButtonMaterial(accentTint()))
        .enabled(this.phase !== 'loading' && this.phase !== 'idle' && this.jumpingKey.length === 0)
        .opacity(this.phase === 'loading' || this.phase === 'idle' ? 0.72 : 1)
        .accessibilityText(this.bottomLabel())
        .onClick((): void => { this.reload(); })
      }
    }
    .width('100%')
    .layoutWeight(1)
    .padding({ left: 14, right: 14, top: 4, bottom: 12 })
  }
}