@Component
export struct DesktopWorkspaceRenameDialog {
  initialTitle: string = '';
  storedTitle: string = '';
  @Prop takenTitles: string[] = [];
  @Prop pending: boolean = false;
  @Prop problem: ResourceStr = '';
  onCancel: () => void = (): void => {};
  onChangeTitle: () => void = (): void => {};
  onConfirm: (title: string) => void = (_title: string): void => {};
  @State private draft: string = '';
  @State private composing: boolean = false;
  private controller: TextInputController = new TextInputController();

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

  build() {
    Column({ space: 13 }) {
      Row({ space: 8 }) {
        Text($r('app.string.desktop_workspace_rename_title')).key('desktopWorkspaceRenameTitle')
          .fontSize(18).fontWeight(FontWeight.Medium).layoutWeight(1)
        Button({ type: ButtonType.Circle, buttonStyle: ButtonStyleMode.TEXTUAL }) {
          Image($r('app.media.dsh_dock_close')).width(14).height(14).supportSvg2(true).accessibilityLevel('no')
        }.width(30).height(30).padding(0).enabled(!this.pending)
          .accessibilityText($r('app.string.desktop_workspace_rename_close')).onClick(this.onCancel)
      }.width('100%')
      TextInput({ text: this.draft, controller: this.controller })
        .key('desktopWorkspaceRenameInput').defaultFocus(true).enabled(!this.pending)
        .accessibilityText($r('app.string.desktop_workspace_rename_name')).enterKeyType(EnterKeyType.Done)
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
        .onSubmit((_enter: EnterKeyType, event: SubmitEvent): void => {
          if (this.ready()) { this.submit(); }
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
