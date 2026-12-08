import { KeyCode } from '@kit.InputKit';
import { controlMaterial, dialogMaterial } from 'platform';
import { DesktopHostActions } from './DesktopHostActions';
import { DesktopTerminalShellPreference, desktopTerminalLaunchShell, readDesktopTerminalShells } from './DesktopTerminalShells';
import type { DesktopShell } from './DesktopTerminalShells';

@Component
export struct DesktopTerminalTitle {
  @Prop title: string = '';
  @Prop agentControlled: boolean = false;
  @Prop sandboxMode: string = '';
  @Prop keyPrefix: string = 'desktopTerminal';
  @Prop compact: boolean = false;
  @Prop editVersion: number = -1;
  onRenameFinished: (version: number, value: string, save: boolean) => void =
    (_version: number, _value: string, _save: boolean): void => {};

  private sandboxed(): boolean {
    return this.sandboxMode === 'read-only' || this.sandboxMode === 'workspace-write';
  }

  private badgeHint(): Resource {
    if (this.agentControlled) { return $r('app.string.desktop_terminal_chrome_agent_hint'); }
    return this.sandboxMode === 'read-only' ? $r('app.string.desktop_terminal_chrome_read_only_hint') :
      $r('app.string.desktop_terminal_chrome_workspace_hint');
  }

  build() {
    Row({ space: 4 }) {
      Image($r('app.media.dsh_compaction_api_outline')).width(16).height(16)
        .supportSvg2(true).draggable(false).accessibilityLevel('no')
      if (this.agentControlled || this.sandboxed()) {
        Text(this.agentControlled ? $r('app.string.desktop_terminal_chrome_agent') :
          $r('app.string.desktop_terminal_chrome_sandbox')).key(this.keyPrefix + 'TitleBadge')
          .fontSize(12).lineHeight(18)
          .fontColor(this.agentControlled ? $r('app.color.desktop_chat_running_label') : $r('sys.color.font_secondary'))
          .height(24).padding({ left: 8, right: 8 }).borderRadius(999)
          .backgroundColor(this.agentControlled ? $r('app.color.desktop_terminal_agent_fill') : $r('app.color.workspace_selection'))
          .accessibilityDescription(this.badgeHint())
      }
      if (this.editVersion >= 0) {
        DesktopTerminalNameInput({ initialTitle: this.title, version: this.editVersion,
          compact: this.compact, onFinished: this.onRenameFinished })
      } else if (this.title === '终端') {
        // 终端页签的默认标题是持久化的中文常量（DesktopRightDockPreference），按应用语言换成资源文案。
        Text($r('app.string.desktop_terminal_title'))
          .key(this.keyPrefix + 'TitleLabel').fontSize(this.compact ? 12 : 13).fontColor($r('sys.color.font_primary'))
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(1)
      } else {
        Text(this.title.length > 0 ? this.title : $r('app.string.desktop_terminal_chrome_title'))
          .key(this.keyPrefix + 'TitleLabel').fontSize(this.compact ? 12 : 13).fontColor($r('sys.color.font_primary'))
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(1)
      }
    }.key(this.keyPrefix + 'Title').width('100%')
  }
}

@Component
struct DesktopTerminalNameInput {
  @Prop initialTitle: string = '';
  @Prop version: number = -1;
  @Prop compact: boolean = false;
  onFinished: (version: number, value: string, save: boolean) => void =
    (_version: number, _value: string, _save: boolean): void => {};
  private draft: string = '';
  private composing: boolean = false;
  private controller = new TextInputController();
  private hasFocused: boolean = false;
  private finished: boolean = false;
  private ownedVersion: number = -1;
  private focusTimer: number = -1;

  aboutToAppear(): void {
    this.draft = this.initialTitle;
    this.ownedVersion = this.version;
    this.focusTimer = setTimeout((): void => {
      if (!this.finished && !this.hasFocused) {
        try { this.getUIContext().getFocusController().requestFocus('desktopTerminalRenameInput'); } catch (_) {}
      }
    }, 30);
  }

  aboutToDisappear(): void {
    clearTimeout(this.focusTimer);
    this.finished = true;
  }

  private finish(save: boolean, value: string): void {
    if (this.finished) { return; }
    this.finished = true;
    this.onFinished(this.ownedVersion, value, save);
  }

  build() {
    TextInput({ text: this.initialTitle, controller: this.controller })
      .key('desktopTerminalRenameInput').accessibilityText($r('app.string.desktop_terminal_chrome_name'))
      .width(120).constraintSize({ minWidth: 48 }).flexShrink(1).height(23).borderRadius(8)
      .padding({ left: 4, right: 4, top: 0, bottom: 0 }).fontSize(this.compact ? 12 : 13)
      .backgroundColor($r('app.color.workspace_canvas')).border({ width: 0.5, color: $r('app.color.workspace_border') })
      .maxLength(120).enterKeyType(EnterKeyType.Done)
      .onChange((value: string, preview?: PreviewText): void => {
        this.composing = (preview?.value.length ?? 0) > 0;
        if (!this.composing) { this.draft = value; }
      })
      .onFocus((): void => {
        if (this.hasFocused || this.finished) { return; }
        this.hasFocused = true;
        this.controller.setTextSelection(0, this.draft.length, { menuPolicy: MenuPolicy.HIDE });
      })
      .onBlur((): void => { if (this.hasFocused) { this.finish(true, this.draft); } })
      .onSubmit((_enter: EnterKeyType, event: SubmitEvent): void => {
        if (this.composing) { event.keepEditableState(); }
        else { this.finish(true, event.text); }
      })
      .onKeyEvent((event: KeyEvent): boolean => {
        if (this.composing || event.type !== KeyType.Down || event.keyCode !== KeyCode.KEYCODE_ESCAPE) { return false; }
        this.finish(false, this.draft);
        return true;
      })
  }
}

@Component
export struct DesktopTerminalShellPicker {
  host?: DesktopHostActions;
  @Prop @Watch('reset') sessionId: string = '';
  @Prop @Watch('reset') origin: string = '';
  @Prop @Watch('checkEnabled') pickerEnabled: boolean = true;
  @Prop controlKey: string = '';
  @Prop buttonWidth: number = 24;
  @Prop buttonHeight: number = 24;
  onLaunch: (shellPath: string) => void = (_shellPath: string): void => {};

  @State private loading: boolean = false;
  @State private choices: DesktopShell[] = [];
  @State private preferred: string = '';
  @State private problem: string = '';
  private generation: number = 0;
  private active: boolean = false;
  private loaded: boolean = false;

  aboutToAppear(): void {
    this.active = true;
    this.reload();
  }

  aboutToDisappear(): void {
    this.active = false;
    this.cancel();
  }

  private usable(): boolean {
    return this.pickerEnabled && this.host !== undefined && this.sessionId.length > 0;
  }

  /** Select 没有菜单打开 / 关闭回调，只能在可用时预取，选项数组先空再填。 */
  private reload(): void {
    if (this.active && this.usable() && !this.loaded) { this.load(); }
  }

  private cancel(): void {
    this.generation++;
    this.loading = false;
  }

  private clear(): void {
    this.cancel();
    this.loaded = false;
    this.choices = [];
    this.preferred = '';
    this.problem = '';
  }

  private reset(): void {
    this.clear();
    this.reload();
  }

  private checkEnabled(): void {
    if (!this.pickerEnabled) { this.clear(); return; }
    this.reload();
  }

  private async load(): Promise<void> {
    const host = this.host;
    if (host === undefined) { return; }
    const generation = ++this.generation;
    const session = this.sessionId;
    this.loading = true;
    this.problem = '';
    this.choices = [];
    try {
      const catalog = await readDesktopTerminalShells(host, session);
      if (!this.active || this.generation !== generation || this.host !== host) { return; }
      const preference = new DesktopTerminalShellPreference(this.getUIContext().getHostContext(), this.origin);
      this.choices = catalog.choices;
      this.problem = catalog.problem;
      this.preferred = desktopTerminalLaunchShell(catalog.choices, preference.read());
      this.loaded = true;
    } catch (_) {
      if (this.active && this.generation === generation && this.host === host) {
        this.problem = 'terminal/shells';
        this.loaded = true;
      }
    } finally {
      if (this.generation === generation) { this.loading = false; }
    }
  }

  private launch(path: string): void {
    if (!this.active || this.loading || this.problem ||
      !this.choices.some((choice: DesktopShell): boolean => choice.path === path)) { return; }
    const preference = new DesktopTerminalShellPreference(this.getUIContext().getHostContext(), this.origin);
    preference.remember(path);
    this.onLaunch(path);
  }

  /** 加载中 / 失败 / 空态是「不可选行」，只有重试行与真实 shell 行可点（onSelect 里按 index 拦截）。 */
  private shellOptions(): SelectOption[] {
    if (this.loading) {
      const loading: SelectOption = { value: $r('app.string.desktop_terminal_chrome_shell_loading') };
      return [loading];
    }
    if (this.problem) {
      const failed: SelectOption = { value: $r('app.string.desktop_terminal_chrome_failed', this.problem) };
      const retry: SelectOption = { value: $r('app.string.desktop_terminal_chrome_retry') };
      return [failed, retry];
    }
    if (this.choices.length === 0) {
      const empty: SelectOption = { value: $r('app.string.desktop_terminal_chrome_shell_empty') };
      return [empty];
    }
    return this.choices.map((choice: DesktopShell): SelectOption => {
      return { value: choice.name, icon: this.preferred === choice.path ? $r('app.media.dsh_dock_check') : undefined };
    });
  }

  private shellIndex(): number {
    if (this.loading || this.problem || this.choices.length === 0) { return 0; }
    const index = this.choices.findIndex((choice: DesktopShell): boolean => choice.path === this.preferred);
    return index < 0 ? 0 : index;
  }

  private choose(index: number): void {
    if (this.loading) { return; }
    if (this.problem) {
      if (index === 1) { this.load(); }
      return;
    }
    if (index >= 0 && index < this.choices.length) { this.launch(this.choices[index].path); }
  }

  build() {
    Select(this.shellOptions())
      .key(this.controlKey)
      .selected(this.shellIndex()).value('')
      .font({ size: 12 })
      .width(this.buttonWidth).height(this.buttonHeight).padding(0).borderRadius(4)
      .enabled(this.pickerEnabled && this.host !== undefined && this.sessionId.length > 0)
      .accessibilityText($r('app.string.desktop_terminal_chrome_shell'))
      .hitTestBehavior(HitTestMode.Block)
      .systemMaterial(controlMaterial()).menuSystemMaterial(dialogMaterial())
      .onSelect((index: number, _value: string): void => { this.choose(index); })
  }
}

@Component
export struct DesktopTerminalGuide {
  host?: DesktopHostActions;
  @Prop sessionId: string = '';
  @Prop origin: string = '';
  @Prop createKey: string = 'desktopTerminalGuideCreate';
  @Prop shellKey: string = 'desktopTerminalGuideShell';
  @Prop canCreate: boolean = true;
  @Prop loading: boolean = false;
  @Prop busy: boolean = false;
  @Prop problem: string = '';
  @Prop shortcutText: string = '';
  @Prop compact: boolean = false;
  onCreate: () => void = () => {};
  onRetry: () => void = () => {};
  onShellCreate: (shellPath: string) => void = (_shellPath: string): void => {};

  build() {
    Column({ space: 8 }) {
      Stack({ alignContent: Alignment.Center }) {
        Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL })
          .key(this.createKey).width('100%').height(this.compact ? 56 : 66).padding(0).borderRadius(20)
          .focusOnTouch(false)
          .enabled(this.canCreate && !this.loading && !this.busy && this.problem.length === 0)
          .accessibilityText($r('app.string.desktop_terminal_chrome_new'))
          .accessibilityDescription($r('app.string.desktop_terminal_chrome_description'))
          .onClick(this.onCreate)
        Row({ space: 14 }) {
          Stack() {
            Image($r('app.media.dsh_terminal_guide_artwork')).width(this.compact ? 22 : 26)
              .height(this.compact ? 22 : 26).supportSvg2(true).draggable(false).accessibilityLevel('no')
          }.width(26).height(26).hitTestBehavior(HitTestMode.None)
          Column({ space: 3 }) {
            Row({ space: 4 }) {
              Text($r('app.string.desktop_terminal_chrome_new')).key(this.createKey + '-title').fontSize(14).lineHeight(20)
                .fontColor($r('sys.color.font_primary')).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                .flexShrink(1).hitTestBehavior(HitTestMode.None)
              DesktopTerminalShellPicker({ host: this.host, sessionId: this.sessionId, origin: this.origin,
                pickerEnabled: this.canCreate && !this.busy, controlKey: this.shellKey,
                buttonWidth: 20, buttonHeight: 20, onLaunch: this.onShellCreate })
                .flexShrink(0)
            }.width('100%').hitTestBehavior(HitTestMode.Transparent)
            if (!this.compact) {
              Text($r('app.string.desktop_terminal_chrome_description')).width('100%').fontSize(11).lineHeight(15)
                .fontColor($r('sys.color.font_tertiary')).maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis }).hitTestBehavior(HitTestMode.None)
            }
          }.alignItems(HorizontalAlign.Start).layoutWeight(1).hitTestBehavior(HitTestMode.Transparent)
          if (this.shortcutText.length > 0) {
            Text(this.shortcutText).key('desktopTerminalGuideShortcut').fontSize(11)
              .fontColor($r('sys.color.font_tertiary')).maxLines(1).hitTestBehavior(HitTestMode.None)
          }
        }.width('100%').padding({ left: 20, right: 20 }).hitTestBehavior(HitTestMode.Transparent)
      }.width('100%')
        .border({ width: 0.5, radius: 20, color: $r('app.color.desktop_dock_guide_border') })
        .backgroundColor($r('app.color.desktop_dock_guide_fill'))
      if (this.loading || this.busy) {
        Row({ space: 8 }) {
          LoadingProgress().width(14).height(14).color($r('sys.color.brand')).accessibilityLevel('no')
          Text(this.loading ? $r('app.string.desktop_terminal_chrome_loading') :
            $r('app.string.desktop_terminal_chrome_creating')).fontSize(12).fontColor($r('sys.color.font_tertiary'))
        }.key('desktopTerminalGuideLoading').width('100%').padding({ left: 6, right: 6 })
      } else if (this.problem.length > 0) {
        Row({ space: 8 }) {
          Text($r('app.string.desktop_terminal_chrome_failed', this.problem)).key('desktopTerminalGuideFailure')
            .fontSize(12).fontColor($r('app.color.workspace_status_error')).layoutWeight(1)
          Button($r('app.string.desktop_terminal_chrome_retry'), { type: ButtonType.Normal })
            .key('desktopTerminalGuideRetry').height(28).padding({ left: 10, right: 10 }).fontSize(12)
            .fontColor($r('sys.color.font_primary')).focusOnTouch(false)
            .backgroundColor(Color.Transparent).border({ width: 0.5, radius: 6, color: $r('app.color.workspace_border') })
            .onClick(this.onRetry)
        }.width('100%').padding({ left: 6, right: 6 })
      }
    }.key('desktopTerminalGuide').width('100%').alignItems(HorizontalAlign.Start)
  }
}

@Component
export struct DesktopTerminalCloseConfirmation {
  @Prop terminalName: string = '';
  onCancel: () => void = () => {};
  onConfirm: () => void = () => {};

  private dismissFromKeyboard(event: KeyEvent): boolean {
    if (event.type !== KeyType.Down || event.keyCode !== KeyCode.KEYCODE_ESCAPE) { return false; }
    this.onCancel();
    return true;
  }

  build() {
    Column() {
      Row({ space: 8 }) {
        Text($r('app.string.desktop_terminal_chrome_close')).key('desktopTerminalCloseTitle')
          .fontSize(16).lineHeight(24).fontWeight(FontWeight.Medium).layoutWeight(1)
          .fontColor($r('sys.color.font_primary'))
        Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL }) {
          Image($r('app.media.dsh_dock_close')).width(14).height(14)
            .supportSvg2(true).draggable(false).accessibilityLevel('no')
        }.key('desktopTerminalCloseDismiss').width(28).height(28).padding(0).borderRadius(8)
          .focusOnTouch(false).accessibilityText($r('app.string.desktop_terminal_chrome_dismiss'))
          .onClick(this.onCancel).onKeyEvent((event: KeyEvent): boolean => this.dismissFromKeyboard(event))
      }.width('100%').padding({ top: 22 })
      Text(this.terminalName).key('desktopTerminalCloseDescription').margin({ top: 20 }).width('100%')
        .fontSize(14).lineHeight(22).fontColor($r('sys.color.font_primary')).wordBreak(WordBreak.BREAK_ALL)
      Row({ space: 8 }) {
        Button($r('app.string.desktop_terminal_chrome_cancel'), { type: ButtonType.Normal })
          .key('desktopTerminalCloseCancel').height(36).padding({ left: 14, right: 14 })
          .fontSize(14).fontColor($r('sys.color.font_primary')).focusOnTouch(false).defaultFocus(true)
          .backgroundColor(Color.Transparent).border({ width: 0.5, radius: 8, color: $r('app.color.workspace_border') })
          .onClick(this.onCancel).onKeyEvent((event: KeyEvent): boolean => this.dismissFromKeyboard(event))
        Button($r('app.string.desktop_terminal_chrome_close'), {
          type: ButtonType.Normal, buttonStyle: ButtonStyleMode.EMPHASIZED
        }).key('desktopTerminalCloseConfirm').height(36).padding({ left: 14, right: 14 })
          .fontSize(14).borderRadius(8).fontColor(Color.White).backgroundColor($r('app.color.workspace_status_error'))
          .focusOnTouch(false).onClick(this.onConfirm)
          .onKeyEvent((event: KeyEvent): boolean => this.dismissFromKeyboard(event))
      }.width('100%').justifyContent(FlexAlign.End).margin({ top: 20 })
    }.key('desktopTerminalCloseConfirmation').width('100%').padding({ left: 24, right: 24, bottom: 24 })
      .alignItems(HorizontalAlign.Start).accessibilityRole(AccessibilityRoleType.ALERT_DIALOG)
  }
}
