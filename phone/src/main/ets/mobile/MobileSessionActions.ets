import { WebUiGlyph, WebUiIcon } from './WebUiIcon';
import { MobileSheetActions } from './MobileSheetActions';
import { MobileExecHostOption } from './MobileExecHostOption';
import type { SessionListItem } from 'appstate';
import { sessionTitle } from './MobileHelpers';
import { actionButtonMaterial, copyText, immersiveMaterialSupported } from 'platform';
import { Light, accentTint, neutralTint, neutralText } from './MobileTheme';

@Component
export struct MobileSessionActions {
  @Prop item: SessionListItem;
  @Prop pinned: boolean = false;
  @Prop pinReady: boolean = false;
  @Prop unread: boolean = false;
  @Prop readingReady: boolean = false;
  fork?: () => Promise<string>;
  @State private forkError: string = '';
  @Prop initialRename: boolean = false;
  fit: (height: number) => void = (_height: number): void => {};
  perform: (action: string, title: string) => Promise<boolean> = (_action: string, _title: string) => Promise.resolve(false);
  @State private editing: boolean = false;
  @State private title: string = '';
  @State private busy: boolean = false;
  @State private failed: boolean = false;
  @State private copyState: string = '';
  private mounted: boolean = false;

  aboutToAppear(): void {
    this.mounted = true;
    this.editing = this.initialRename;
    this.title = this.item.title ?? '';
  }

  aboutToDisappear(): void { this.mounted = false; }

  private actionReady(action: string): boolean {
    if (action === 'fork') { return !!this.fork && !this.item.blank; }
    if (action === 'rename') {
      return this.title.trim().length > 0;
    }
    if (action === 'read' || action === 'unread') {
      return this.readingReady;
    }
    return this.pinReady;
  }

  /** 复制当前会话 ID（含远端主机返回的原始 id），不改动会话状态。 */
  private async copySessionId(): Promise<void> {
    const id: string = this.item.id ?? '';
    if (this.busy || !this.mounted || id.length === 0) {
      return;
    }
    this.busy = true;
    this.copyState = '';
    try {
      const ok: boolean = await copyText(id);
      if (this.mounted) {
        this.copyState = ok ? 'copied' : 'failed';
      }
    } catch (err) {
      if (this.mounted) {
        this.copyState = 'failed';
      }
    } finally {
      if (this.mounted) {
        this.busy = false;
      }
    }
  }

  private async submit(action: string): Promise<void> {
    if (this.busy || !this.mounted || !this.actionReady(action)) {
      return;
    }
    this.busy = true;
    this.forkError = '';
    this.failed = false;
    this.copyState = '';
    const title: string = action === 'read' || action === 'unread' ? '' : this.title.trim();
    try {
      if (action === 'fork' && this.fork) {
        const code = await this.fork();
        if (this.mounted) { this.forkError = code; }
        return;
      }
      if (!await this.perform(action, title) && this.mounted) {
        this.failed = true;
      }
    } catch (err) {
      if (this.mounted) { this.failed = true; }
    } finally {
      if (this.mounted) { this.busy = false; }
    }
  }

  @Builder
  Option(label: Resource, icon: Resource | undefined, action: () => void) {
    Row({ space: 12 }) {
      if (icon) {
        SymbolGlyph(icon).fontSize(18).fontColor([Light.ACCENT])
      } else {
        WebUiIcon({ glyph: WebUiGlyph.FORK, iconSize: 18, color: Light.ACCENT })
      }
      Text(label).fontSize(15).fontColor(Light.TEXT).layoutWeight(1)
      SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(11).fontColor([Light.TEXT_TERTIARY])
    }
    .height(52)
    .width('100%')
    .padding({ left: 13, right: 13 })
    .backgroundColor(Color.Transparent)
    .accessibilityGroup(true)
    .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
    .onClick(action)
  }

  @Builder
  OptionDivider() {
    Divider().strokeWidth(0.5).color(Light.DIVIDER).margin({ left: 43, right: 13 })
  }

  @Builder
  ActionFeedback() {
    if (this.busy) {
      LoadingProgress().height(21).width(21).color(Light.ACCENT)
    } else if (this.failed || this.forkError) {
      Text(this.forkError === 'session.fork-empty' ? $r('app.string.mobile_fork_empty') :
        this.forkError === 'session.fork-open' ? $r('app.string.mobile_fork_open') :
        this.forkError ? $r('app.string.mobile_fork_failed') : $r('app.string.mobile_session_action_failed'))
        .fontSize(13)
        .lineHeight(18)
        .width('100%')
        .fontColor(Light.DANGER)
    } else if (this.copyState === 'copied') {
      Text($r('app.string.mobile_session_id_copied'))
        .fontSize(13)
        .lineHeight(18)
        .width('100%')
        .fontColor(Light.ACCENT)
    } else if (this.copyState === 'failed') {
      Text($r('app.string.mobile_session_id_copy_failed'))
        .fontSize(13)
        .lineHeight(18)
        .width('100%')
        .fontColor(Light.DANGER)
    }
  }

  @Builder
  ActionContent() {
    Column({ space: 10 }) {
      if (this.editing) {
        TextInput({ text: this.title, placeholder: $r('app.string.mobile_session_new_title') })
          .id('native-rename-session-field')
          .height(50)
          .width('100%')
          .fontSize(16)
          .fontColor(Light.TEXT)
          .placeholderColor(Light.TEXT_TERTIARY)
          .backgroundColor(Light.PRESS_BG)
          .enterKeyType(EnterKeyType.Done)
          .onChange((text: string): void => { this.title = text; this.failed = false; })
          .onSubmit((): void => { this.submit('rename'); })
        this.ActionFeedback()
        MobileSheetActions({ actionHeight: 46 }) {
          Row({ space: 10 }) {
            Button() {
              Text($r('app.string.mobile_session_back'))
                .fontSize(15)
                .fontWeight(600)
                .fontColor(neutralText())
            }
            .height(46)
            .layoutWeight(1)
            .padding(0)
            .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
            .systemMaterial(actionButtonMaterial(neutralTint()))
            .onClick((): void => { this.editing = false; this.failed = false; })
            Button() {
              Text($r('app.string.mobile_session_save'))
                .fontSize(15)
                .fontWeight(600)
                .fontColor(Color.White)
            }
            .height(46)
            .layoutWeight(1)
            .padding(0)
            .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
            .systemMaterial(actionButtonMaterial(accentTint()))
            .enabled(this.title.trim().length > 0 && this.title.trim() !== this.item.title)
            .onClick((): void => { this.submit('rename'); })
          }
          .width('100%')
        }
      } else {
        Text(sessionTitle(this.item))
          .width('100%')
          .maxLines(2)
          .fontSize(16)
          .lineHeight(22)
          .fontWeight(500)
          .fontColor(Light.TEXT)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        this.ActionFeedback()
        Column() {
          this.Option($r('app.string.mobile_session_rename'), $r('sys.symbol.square_and_pencil'), (): void => {
            this.editing = true;
            this.forkError = '';
            this.failed = false;
          })
          if (this.fork && !this.item.blank) {
            this.OptionDivider()
            this.Option($r('app.string.mobile_fork_latest'), undefined, (): void => { this.submit('fork'); })
          }
          if (this.pinReady) {
            this.OptionDivider()
            this.Option(this.pinned ? $r('app.string.mobile_session_unpin') : $r('app.string.mobile_session_pin'),
              $r('sys.symbol.pin'), (): void => { this.submit(this.pinned ? 'unpin' : 'pin'); })
          }
          if (this.readingReady) {
            this.OptionDivider()
            this.Option(this.unread ? $r('app.string.mobile_session_mark_read') : $r('app.string.mobile_session_mark_unread'),
              this.unread ? $r('sys.symbol.envelope_open') : $r('sys.symbol.envelope'),
              (): void => { this.submit(this.unread ? 'read' : 'unread'); })
          }
          this.OptionDivider()
          this.Option($r('app.string.mobile_session_copy_id'), $r('sys.symbol.text_clipboard'), (): void => {
            this.copySessionId().catch((_err: Object): void => {});
          })
        }
        .width('100%').borderRadius(16).clip(true).backgroundColor(Light.PRESS_BG)
        MobileExecHostOption({ sessionId: this.item.id })
      }
    }
    .width('100%')
    .enabled(!this.busy)
    .padding({ left: 18, right: 18, top: 6, bottom: 14 })
    .onAreaChange((_old: Area, area: Area): void => {
      const height: number = Math.ceil(Number(area.height));
      if (this.mounted && Number.isFinite(height) && height > 0) { this.fit(height); }
    })
  }

  build() {
    Scroll() {
      this.ActionContent()
    }
    .width('100%')
    .layoutWeight(1)
    .align(Alignment.TopStart)
    .scrollBar(BarState.Auto)
  }
}
