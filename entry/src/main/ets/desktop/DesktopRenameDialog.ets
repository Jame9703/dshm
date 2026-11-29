import { KeyCode } from '@kit.InputKit';

@Component
export struct DesktopRenameDialog {
  title: ResourceStr = '';
  nameLabel: Resource = $r('app.string.desktop_session_rename_name');
  titleKey: string = '';
  initialTitle: string = '';
  storedTitle?: string;
  @Prop takenTitles: string[] = [];
  @Prop pending: boolean = false;
  @Prop problem: ResourceStr = '';
  onCancel: () => void = (): void => {};
  onChangeTitle: () => void = (): void => {};
  onConfirm: (title: string) => void = (_title: string): void => {};
  @State private draft: string = '';
  @State private composing: boolean = false;
  private controller: TextInputController = new TextInputController();
  private compositionEnter: number = 0;

  aboutToAppear(): void {
    this.draft = this.initialTitle;
  }

  private duplicate(): boolean {
    const title = this.draft.trim();
    return !!title && this.takenTitles.includes(title);
  }

  private ready(): boolean {
    const title = this.draft.trim();
    return !this.pending && !this.composing && !!title && title !== this.storedTitle && !this.duplicate();
  }

  private submit(): void {
    if (this.ready()) { this.onConfirm(this.draft.trim()); }
  }

  private beforeInputMethod(event: KeyEvent): boolean {
    const key = event.keyCode;
    if (key !== KeyCode.KEYCODE_ENTER && key !== KeyCode.KEYCODE_NUMPAD_ENTER) { return false; }
    if (event.type === KeyType.Up && key === this.compositionEnter) { this.compositionEnter = 0; }
    if (event.type !== KeyType.Down) { return false; }
    if (this.composing) { this.compositionEnter = key; }
    if (this.compositionEnter !== 0 || !this.ready()) { return false; }
    this.submit();
    return true;
  }

  build() {
    Column({ space: 13 }) {
      Row({ space: 8 }) {
        Text(this.title).key(this.titleKey)
          .fontSize(18).fontWeight(FontWeight.Medium).layoutWeight(1)
        Button({ type: ButtonType.Circle, buttonStyle: ButtonStyleMode.TEXTUAL }) {
          Image($r('app.media.dsh_dock_close')).width(14).height(14).supportSvg2(true).accessibilityLevel('no')
        }.width(30).height(30).padding(0).enabled(!this.pending)
          .accessibilityText($r('app.string.desktop_workspace_rename_close')).onClick(this.onCancel)
      }.width('100%')
      TextInput({ text: this.draft, controller: this.controller })
        .key('desktopWorkspaceRenameInput').defaultFocus(true).enabled(!this.pending)
        .accessibilityText(this.nameLabel).enterKeyType(EnterKeyType.Done)
        .onFocus((): void => {
          this.controller.setTextSelection(0, this.draft.length, { menuPolicy: MenuPolicy.HIDE });
        })
        .onChange((value: string, preview?: PreviewText): void => {
          this.composing = (preview?.value.length ?? 0) > 0;
          if (!this.composing && this.draft !== value) {
            this.draft = value;
            this.onChangeTitle();
          }
        })
        .onKeyPreIme((event: KeyEvent): boolean => this.beforeInputMethod(event))
        .onSubmit((_enter: EnterKeyType, event: SubmitEvent): void => {
          if (this.compositionEnter === 0 && this.ready()) { this.submit(); }
          else { event.keepEditableState(); }
        })
      if (this.duplicate()) {
        Text($r('app.string.desktop_workspace_rename_duplicate', this.draft.trim()))
          .key('desktopWorkspaceRenameDuplicate').fontSize(13).width('100%')
          .fontColor($r('app.color.workspace_status_error'))
      }
      if (this.problem) {
        Text(this.problem).key('desktopWorkspaceRenameProblem').fontSize(13).width('100%')
          .fontColor($r('app.color.workspace_status_error'))
      }
      Row({ space: 8 }) {
        Button($r('app.string.desktop_workspace_rename_cancel'), { buttonStyle: ButtonStyleMode.TEXTUAL })
          .key('desktopWorkspaceRenameCancel').enabled(!this.pending).onClick(this.onCancel)
        Button($r('app.string.desktop_workspace_rename_confirm')).key('desktopWorkspaceRenameConfirm')
          .enabled(this.ready()).onClick((): void => { this.submit(); })
      }.width('100%').justifyContent(FlexAlign.End)
    }.padding(22).width('100%').alignItems(HorizontalAlign.Start)
  }
}
