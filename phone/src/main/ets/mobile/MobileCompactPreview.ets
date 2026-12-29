/**
 * 手机原生壁 · 上下文压缩标记与只读压缩摘要预览。
 * 标记对齐 WebUI CompactionItem：单行极简展示状态、压缩条目数与 Token 数（非节省量），
 * 仅在压缩成功且摘要序号可用时点按打开。
 * 预览嵌入现有大浮窗，按需加载摘要、失败重试、只读 Markdown 与原文切换及复制；
 * 关闭后丢弃迟到回包与内容，复用 MarkdownView 且不访问外部资源。
 */
import { MobileSheetActions } from './MobileSheetActions';
import type { CompactionInfo } from 'appstate';
import { actionButtonMaterial, immersiveMaterialSupported } from 'platform';
import { Light, accentTint, neutralText, neutralTint } from './MobileTheme';
import { copyMobileText, MarkdownView } from './MarkdownView';
import { WebUiGlyph, WebUiIcon } from './WebUiIcon';

function formatCount(value: number): string {
  return value.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

@Component
export struct MobileCompactMarker {
  @Prop info: CompactionInfo;
  onOpen: () => void = (): void => {};

  private canOpen(): boolean {
    return this.info.status === 'complete' && this.info.summarySeq >= 0;
  }

  private statusColor(): string {
    const status: string = this.info.status;
    if (status === 'complete') { return Light.SUCCESS; }
    if (status === 'running') { return Light.ACCENT; }
    if (status === 'failed') { return Light.DANGER; }
    if (status === 'interrupted') { return Light.WARNING; }
    return Light.TEXT_TERTIARY;
  }

  private label(): Resource {
    const status: string = this.info.status;
    if (status === 'complete') { return $r('app.string.mobile_compact_title'); }
    if (status === 'running') { return $r('app.string.mobile_compact_running'); }
    if (status === 'failed') { return $r('app.string.mobile_compact_failed'); }
    if (status === 'interrupted') { return $r('app.string.mobile_compact_interrupted'); }
    return $r('app.string.mobile_compact_unknown');
  }

  private hasDetail(): boolean {
    return this.info.status === 'complete' && (this.info.itemCount >= 0 || this.info.tokenCount >= 0);
  }

  private detail(): Resource {
    const items: number = this.info.itemCount;
    const tokens: number = this.info.tokenCount;
    if (items >= 0 && tokens >= 0) {
      return $r('app.string.mobile_compact_detail', formatCount(items), formatCount(tokens));
    }
    if (items >= 0) {
      return $r('app.string.mobile_compact_items_only', formatCount(items));
    }
    return $r('app.string.mobile_compact_tokens_only', formatCount(tokens));
  }

  private ariaText(): Resource {
    const status: string = this.info.status;
    if (status === 'complete') {
      const items: number = this.info.itemCount;
      const tokens: number = this.info.tokenCount;
      if (this.canOpen()) {
        if (items >= 0 && tokens >= 0) {
          return $r('app.string.mobile_compact_open_aria', formatCount(items), formatCount(tokens));
        }
        if (items >= 0) {
          return $r('app.string.mobile_compact_open_items_aria', formatCount(items));
        }
        if (tokens >= 0) {
          return $r('app.string.mobile_compact_open_tokens_aria', formatCount(tokens));
        }
        return $r('app.string.mobile_compact_open_only_aria');
      }
      if (items >= 0 && tokens >= 0) {
        return $r('app.string.mobile_compact_aria_counts', formatCount(items), formatCount(tokens));
      }
      if (items >= 0) {
        return $r('app.string.mobile_compact_aria_items', formatCount(items));
      }
      if (tokens >= 0) {
        return $r('app.string.mobile_compact_aria_tokens', formatCount(tokens));
      }
      return $r('app.string.mobile_compact_aria_title');
    }
    if (status === 'running') { return $r('app.string.mobile_compact_running_aria'); }
    if (status === 'failed') { return $r('app.string.mobile_compact_failed_aria'); }
    if (status === 'interrupted') { return $r('app.string.mobile_compact_interrupted_aria'); }
    return $r('app.string.mobile_compact_unknown_aria');
  }

  build() {
    Row({ space: 6 }) {
      WebUiIcon({ glyph: WebUiGlyph.API_OUTLINE, iconSize: 16, color: this.statusColor() })
      Text(this.label())
        .fontSize(12)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.statusColor())
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
      if (this.hasDetail()) {
        Circle().width(2).height(2).fill(Light.TEXT_TERTIARY)
        Text(this.detail())
          .fontSize(12)
          .fontColor(Light.TEXT_SECONDARY)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
      } else {
        Blank()
      }
      if (this.canOpen()) {
        SymbolGlyph($r('sys.symbol.chevron_right'))
          .fontSize(11)
          .fontColor([Light.TEXT_TERTIARY])
      }
    }
    .width('100%')
    .constraintSize({ minHeight: 36 })
    .padding({ left: 4, right: 4, top: 4, bottom: 4 })
    .borderRadius(10)
    .alignItems(VerticalAlign.Center)
    .backgroundColor(Color.Transparent)
    .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
    .clickEffect(null)
    .enabled(this.canOpen())
    .accessibilityGroup(true)
    .accessibilityText(this.ariaText())
    .onClick((): void => {
      if (this.canOpen()) {
        this.onOpen();
      }
    })
  }
}

@Component
export struct MobileCompactPreview {
  load: () => Promise<string> = (): Promise<string> => Promise.resolve('');
  @Prop bodyFamily: string = '';
  @Prop codeFamily: string = 'monospace';
  @Prop bodySize: number = 15;
  @Prop codeSize: number = 13;
  @State private phase: string = 'loading';
  @State private markdown: string = '';
  @State private raw: boolean = false;
  private active: boolean = false;
  private token: number = 0;

  aboutToAppear(): void {
    this.active = true;
    this.reload();
  }

  aboutToDisappear(): void {
    this.active = false;
    this.token++;
    this.markdown = '';
    this.raw = false;
    this.phase = 'loading';
  }

  private hasContent(): boolean {
    return this.phase === 'ready' && this.markdown.trim().length > 0;
  }

  private reload(): void {
    if (!this.active) {
      return;
    }
    const ticket: number = ++this.token;
    this.phase = 'loading';
    this.markdown = '';
    this.raw = false;
    this.fetch(ticket).catch((_err: Object): void => {});
  }

  private async fetch(ticket: number): Promise<void> {
    let text: string = '';
    let failed: boolean = false;
    try {
      text = await this.load();
    } catch (_err) {
      failed = true;
    }
    if (!this.active || ticket !== this.token) {
      return;
    }
    if (failed || typeof text !== 'string') {
      this.markdown = '';
      this.phase = 'failed';
      return;
    }
    this.markdown = text;
    this.phase = 'ready';
  }

  private toggleRaw(): void {
    if (this.hasContent()) {
      this.raw = !this.raw;
    }
  }

  private copy(): void {
    if (this.hasContent()) {
      copyMobileText(this.getUIContext(), this.markdown);
    }
  }

  @Builder
  LoadingState() {
    Column({ space: 10 }) {
      LoadingProgress()
        .width(24)
        .height(24)
        .color(Light.ACCENT)
      Text($r('app.string.mobile_compact_preview_loading'))
        .fontSize(14)
        .fontColor(Light.TEXT_SECONDARY)
    }
    .width('100%')
    .layoutWeight(1)
    .justifyContent(FlexAlign.Center)
    .alignItems(HorizontalAlign.Center)
    .accessibilityGroup(true)
    .accessibilityText($r('app.string.mobile_compact_preview_loading'))
  }

  @Builder
  FailedState() {
    Column({ space: 12 }) {
      Text($r('app.string.mobile_compact_preview_failed'))
        .fontSize(14)
        .fontColor(Light.DANGER)
        .textAlign(TextAlign.Center)
      MobileSheetActions({ actionHeight: 44 }) {
        Button() {
          Text($r('app.string.mobile_compact_preview_retry'))
            .fontSize(15)
            .fontWeight(600)
            .fontColor(Color.White)
        }
        .height(44)
        .padding({ left: 22, right: 22 })
        .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
        .systemMaterial(actionButtonMaterial(accentTint()))
        .accessibilityText($r('app.string.mobile_compact_preview_retry_aria'))
        .onClick((): void => { this.reload(); })
      }
    }
    .width('100%')
    .layoutWeight(1)
    .justifyContent(FlexAlign.Center)
    .alignItems(HorizontalAlign.Center)
  }

  @Builder
  EmptyState() {
    Column() {
      Text($r('app.string.mobile_compact_preview_empty'))
        .fontSize(14)
        .fontColor(Light.TEXT_SECONDARY)
    }
    .width('100%')
    .layoutWeight(1)
    .justifyContent(FlexAlign.Center)
    .alignItems(HorizontalAlign.Center)
  }

  @Builder
  MarkdownBody() {
    Scroll() {
      MarkdownView({
        text: this.markdown,
        textColor: Light.TEXT,
        secondaryColor: Light.TEXT_SECONDARY,
        accentColor: Light.ACCENT,
        codeBackground: Light.SURFACE_ALT,
        dividerColor: Light.DIVIDER,
        bodyFamily: this.bodyFamily,
        codeFamily: this.codeFamily,
        bodySize: this.bodySize,
        codeSize: this.codeSize
      })
    }
    .width('100%')
    .layoutWeight(1)
    .align(Alignment.TopStart)
    .scrollBar(BarState.Auto)
    .padding({ left: 6, right: 6, top: 4, bottom: 8 })
  }

  @Builder
  RawBody() {
    Scroll() {
      Text(this.markdown)
        .fontFamily(this.codeFamily)
        .fontSize(this.codeSize)
        .lineHeight(this.codeSize * 1.7)
        .fontColor(Light.TEXT)
        .width('100%')
        .textAlign(TextAlign.Start)
        .wordBreak(WordBreak.BREAK_ALL)
        .copyOption(CopyOptions.LocalDevice)
    }
    .width('100%')
    .layoutWeight(1)
    .align(Alignment.TopStart)
    .scrollBar(BarState.Auto)
    .padding({ left: 6, right: 6, top: 4, bottom: 8 })
  }

  build() {
    Column({ space: 10 }) {
      if (this.phase === 'loading') {
        this.LoadingState()
      } else if (this.phase === 'failed') {
        this.FailedState()
      } else if (!this.hasContent()) {
        this.EmptyState()
      } else if (this.raw) {
        this.RawBody()
      } else {
        this.MarkdownBody()
      }
      MobileSheetActions({ actionHeight: 44 }) {
        Row({ space: 10 }) {
          Button() {
            Text(this.raw ? $r('app.string.mobile_compact_preview_formatted')
              : $r('app.string.mobile_compact_preview_raw'))
              .fontSize(15)
              .fontWeight(600)
              .fontColor(neutralText())
          }
          .height(44)
          .layoutWeight(1)
          .padding(0)
          .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
          .systemMaterial(actionButtonMaterial(neutralTint()))
          .enabled(this.hasContent())
          .accessibilityText(this.raw ? $r('app.string.mobile_compact_preview_show_formatted_aria')
            : $r('app.string.mobile_compact_preview_show_raw_aria'))
          .onClick((): void => { this.toggleRaw(); })
          Button() {
            Text($r('app.string.mobile_compact_preview_copy'))
              .fontSize(15)
              .fontWeight(600)
              .fontColor(Color.White)
          }
          .height(44)
          .layoutWeight(1)
          .padding(0)
          .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
          .systemMaterial(actionButtonMaterial(accentTint()))
          .enabled(this.hasContent())
          .accessibilityText($r('app.string.mobile_compact_preview_copy_aria'))
          .onClick((): void => { this.copy(); })
        }
        .width('100%')
      }
    }
    .width('100%')
    .height('100%')
    .padding({ left: 14, right: 14, bottom: 12 })
  }
}