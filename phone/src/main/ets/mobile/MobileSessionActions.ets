import type { SessionListItem } from 'appstate';
import { sessionTitle } from './MobileHelpers';
import { Light } from './MobileTheme';

@Component
export struct MobileSessionActions {
  @Prop item: SessionListItem;
  @Prop pinned: boolean = false;
  @Prop pinReady: boolean = false;
  @Prop initialRename: boolean = false;
  perform: (action: string, title: string) => Promise<boolean> = (_action: string, _title: string) => Promise.resolve(false);
  @State private editing: boolean = false;
  @State private title: string = '';
  @State private busy: boolean = false;
  @State private failed: boolean = false;
  private mounted: boolean = false;

  aboutToAppear(): void {
    this.mounted = true;
    this.editing = this.initialRename;
    this.title = this.item.title ?? '';
  }

  aboutToDisappear(): void { this.mounted = false; }

  private async submit(action: string): Promise<void> {
    if (this.busy || !this.mounted || (action === 'rename' ? !this.title.trim() : !this.pinReady)) {
      return;
    }
    this.busy = true;
    this.failed = false;
    try {
      if (!await this.perform(action, this.title.trim()) && this.mounted) {
        this.failed = true;
      }
    } catch (err) {
      if (this.mounted) { this.failed = true; }
    } finally {
      if (this.mounted) { this.busy = false; }
    }
  }

  @Builder
  Option(label: Resource, icon: Resource, action: () => void) {
    Row({ space: 12 }) {
      SymbolGlyph(icon).fontSize(18).fontColor([Light.ACCENT])
      Text(label).fontSize(15).fontColor(Light.TEXT).layoutWeight(1)
      SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(11).fontColor([Light.TEXT_TERTIARY])
    }
    .height(52)
    .width('100%')
    .padding({ left: 13, right: 13 })
    .borderRadius(16)
    .backgroundColor(Light.PRESS_BG)
    .accessibilityGroup(true)
    .stateStyles({ pressed: { .opacity(0.7) } })
    .onClick(action)
  }

  build() {
    Column({ space: 14 }) {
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
        Row({ space: 10 }) {
          Button($r('app.string.mobile_session_back'))
            .fontSize(15)
            .height(46)
            .layoutWeight(1)
            .fontColor(Light.TEXT)
            .backgroundColor(Light.PRESS_BG)
            .onClick((): void => { this.editing = false; this.failed = false; })
          Button($r('app.string.mobile_session_save'))
            .fontSize(15)
            .height(46)
            .layoutWeight(1)
            .fontColor(Light.ON_ACCENT)
            .backgroundColor(Light.ACCENT)
            .enabled(this.title.trim().length > 0 && this.title.trim() !== this.item.title)
            .onClick((): void => { this.submit('rename'); })
        }
        .width('100%')
      } else {
        Text(sessionTitle(this.item))
          .width('100%')
          .maxLines(2)
          .fontSize(16)
          .lineHeight(22)
          .fontWeight(500)
          .fontColor(Light.TEXT)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        this.Option($r('app.string.mobile_session_rename'), $r('sys.symbol.square_and_pencil'), (): void => {
          this.editing = true;
          this.failed = false;
        })
        if (this.pinReady) {
          this.Option(this.pinned ? $r('app.string.mobile_session_unpin') : $r('app.string.mobile_session_pin'),
            $r('sys.symbol.pin'), (): void => { this.submit(this.pinned ? 'unpin' : 'pin'); })
        }
      }
      if (this.busy) {
        LoadingProgress().height(21).width(21).color(Light.ACCENT)
      } else if (this.failed) {
        Text($r('app.string.mobile_session_action_failed'))
          .fontSize(13)
          .lineHeight(18)
          .width('100%')
          .fontColor(Light.DANGER)
      }
    }
    .width('100%')
    .enabled(!this.busy)
    .padding({ left: 18, right: 18, top: 6, bottom: 14 })
  }
}
