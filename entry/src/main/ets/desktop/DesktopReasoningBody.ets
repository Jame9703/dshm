import { LengthMetrics } from '@kit.ArkUI';
import { hilog } from '@kit.PerformanceAnalysisKit';
import type { RpcCancellation } from 'connection';
import { MarkdownRenderer } from '../view/MarkdownRenderer';
import { desktopCotTranslationLanguage, readDesktopCotTranslationLimits } from './DesktopCotTranslationSettingsModel';
import type { DesktopCotTranslationSnapshot } from './DesktopCotTranslationSettingsModel';
import type { DesktopHostActions } from './DesktopHostActions';
import { DesktopLoadingOutline } from './DesktopLoadingOutline';
import { DesktopReasoningTranslation } from './DesktopReasoningTranslation';
import type { DesktopReasoningTranslationView } from './DesktopReasoningTranslation';
import type { DesktopTypography } from './DesktopTheme';

@Component
export struct DesktopReasoningBody {
  host?: DesktopHostActions;
  @Prop @Watch('ownerChanged') sessionId: string = '';
  @Prop @Watch('sourceChanged') text: string = '';
  @Prop @Watch('sourceChanged') running: boolean = false;
  @Prop directory: string = '';
  @Prop typography: DesktopTypography | undefined = undefined;
  @Prop quoteOwner: string = '';
  @Prop quoteSourceKey: string = '';
  onLink?: (href: string) => void;
  canQuote?: (owner: string) => boolean;
  onQuote?: (owner: string, excerpt: string) => boolean;
  @State private view: DesktopReasoningTranslationView | undefined = undefined;
  @State private original: boolean = false;
  private active: boolean = false;
  private generation: number = 0;
  private stopWatching?: () => void;
  private translation?: DesktopReasoningTranslation;
  private selection: string = '';

  aboutToAppear(): void {
    this.active = true;
    this.stopWatching = this.host?.watchReasoningTranslation((): void => { this.refresh(); });
    this.refresh();
  }

  aboutToDisappear(): void {
    this.active = false;
    this.generation++;
    this.stopWatching?.();
    this.clear();
  }

  private ownerChanged(): void {
    this.original = false;
    this.clear();
    this.refresh();
  }

  private sourceChanged(): void { this.translation?.update(this.text, this.running); }

  private clear(): void {
    this.translation?.stop();
    this.translation = undefined;
    this.selection = '';
    this.view = undefined;
  }

  private selectionKey(limits: DesktopCotTranslationSnapshot, language: string): string {
    return JSON.stringify([limits.provider, language, limits.maxTextChars]);
  }

  private async refresh(): Promise<void> {
    const generation = ++this.generation;
    const host = this.host;
    const owner = this.sessionId;
    const settings = host?.reasoningTranslationSetting();
    if (!this.active || host === undefined || settings === undefined || !owner) {
      /*
       * 这里以前是静默 clear()：插件已启用但宿主设置里没有 cotTranslation 行时，
       * 用户看不出任何东西（既没有译文，也没有失败提示）。至少要留一条可诊断日志。
       */
      if (host !== undefined && settings === undefined && owner) {
        hilog.info(0x0000, 'DSHM-COT', 'translation unavailable: host setting missing');
      }
      this.clear();
      return;
    }
    const result = await host.readReasoningTranslationLimits();
    if (!this.active || generation !== this.generation || owner !== this.sessionId || host !== this.host) { return; }
    const limits = result.ok ? readDesktopCotTranslationLimits(result.value) : undefined;
    if (limits === undefined) {
      /* 限额读不到时给出"失败 + 重试"，而不是静默什么都不显示。 */
      hilog.info(0x0000, 'DSHM-COT', 'translation limits unavailable ok=%{public}s', String(result.ok));
      this.clear();
      this.view = { text: this.text, pending: false, failed: true };
      return;
    }
    const language = limits.targetLanguage === 'auto' ? settings.locale : limits.targetLanguage;
    /* 诊断：把 provider / 目标语言 / 可用 provider 打出来，用于定位"不发 translate"的原因。 */
    hilog.info(0x0000, 'DSHM-COT', 'limits provider=%{public}s target=%{public}s lang=%{public}s available=%{public}s',
      limits.provider, limits.targetLanguage, language, limits.availableProviders.join(','));
    if (!desktopCotTranslationLanguage(language) || !limits.availableProviders.includes(limits.provider)) {
      this.clear();
      this.view = { text: this.text, pending: false, failed: true };
      return;
    }
    const select = this.selectionKey(limits, language);
    if (select === this.selection && this.translation !== undefined) { return; }
    this.clear();
    this.selection = select;
    const translation = new DesktopReasoningTranslation(limits.maxTextChars,
      async (text: string, cancellation: RpcCancellation): Promise<string | undefined> => {
        const verified = await host.readReasoningTranslationLimits();
        const accepted = verified.ok ? readDesktopCotTranslationLimits(verified.value) : undefined;
        const locale = host.reasoningTranslationSetting()?.locale;
        if (cancellation.cancelled || locale === undefined || accepted === undefined ||
          !accepted.availableProviders.includes(accepted.provider) ||
          this.selectionKey(accepted, accepted.targetLanguage === 'auto' ? locale : accepted.targetLanguage) !== select) {
          return undefined;
        }
        const reply = await host.call('cotTranslation/translate', {
          'sessionId': owner, 'provider': limits.provider, 'targetLanguage': language, 'text': text
        }, 30000, 1024 * 1024, true, cancellation);
        return reply.ok && typeof reply.value === 'string' ? reply.value : undefined;
      }, (view: DesktopReasoningTranslationView): void => {
        if (this.active && this.translation === translation && this.sessionId === owner) { this.view = view; }
      });
    this.translation = translation;
    this.sourceChanged();
  }

  private retry(): void {
    if (this.translation !== undefined) { this.translation.retry(); }
    else { this.host?.invalidateReasoningTranslation(); }
  }

  build() {
    Column() {
      if (this.view !== undefined) {
        Flex({ alignItems: ItemAlign.Center, wrap: FlexWrap.Wrap,
          space: { main: LengthMetrics.vp(4), cross: LengthMetrics.vp(4) } }) {
          Button(this.original || this.view?.failed ? $r('app.string.desktop_reasoning_show_translation') :
            $r('app.string.desktop_reasoning_show_original'), { buttonStyle: ButtonStyleMode.TEXTUAL })
            .key('desktopReasoningTranslationToggle').height(28).fontSize(13).padding({ left: 0, right: 8 })
            .fontColor($r('sys.color.font_tertiary')).enabled(this.view?.failed !== true)
            .onClick((): void => { this.original = !this.original; })
          if (this.view?.pending) {
            Row() {
              DesktopLoadingOutline({ iconEdge: 14, tint: $r('sys.color.font_primary') })
            }.key('desktopReasoningTranslationLoading').accessibilityText($r('app.string.desktop_reasoning_translating'))
          }
          if (this.view?.failed) {
            Text($r('app.string.desktop_reasoning_translation_failed')).key('desktopReasoningTranslationFailed')
              .fontSize(13).fontColor($r('sys.color.font_primary'))
            Button($r('app.string.desktop_reasoning_translation_retry'), { buttonStyle: ButtonStyleMode.TEXTUAL })
              .key('desktopReasoningTranslationRetry').height(28).fontSize(13)
              .onClick((): void => { this.retry(); })
          }
        }.width('100%').constraintSize({ minHeight: 28 }).margin({ bottom: 4 })
      }
      MarkdownRenderer({ text: this.original || this.view?.failed ? this.text : this.view?.text ?? this.text,
        // 推理正文用 compact 变体：13/20 + label-tertiary（chat/ReasoningContent.tsx:16 variant="compact"；MarkdownText.module.css:354-359）。
        streaming: this.running, muted: true, compact: true, typography: this.typography,
        assetHost: this.host, assetSessionId: this.sessionId, assetDirectory: this.directory, onLink: this.onLink,
        quoteOwner: this.quoteOwner, quoteSourceKey: this.quoteSourceKey, canQuote: this.canQuote, onQuote: this.onQuote })
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
}
