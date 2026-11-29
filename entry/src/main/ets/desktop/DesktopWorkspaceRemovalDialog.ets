@Component
export struct DesktopWorkspaceRemovalDialog {
  @Prop title: string = '';
  @Prop pending: boolean = false;
  @Prop problem: ResourceStr = '';
  onCancel: () => void = (): void => {};
  onConfirm: () => void = (): void => {};

  build() {
    Column({ space: 13 }) {
      Row({ space: 8 }) {
        Text($r('app.string.desktop_workspace_removal_title')).key('desktopWorkspaceRemovalTitle')
          .fontSize(18).fontWeight(FontWeight.Medium).layoutWeight(1)
        Button({ type: ButtonType.Circle, buttonStyle: ButtonStyleMode.TEXTUAL }) {
          Image($r('app.media.dsh_dock_close')).width(14).height(14).supportSvg2(true)
            .accessibilityLevel('no')
        }.width(30).height(30).padding(0).enabled(!this.pending)
          .accessibilityText($r('app.string.desktop_workspace_removal_close')).onClick(this.onCancel)
      }.width('100%')
      Text($r('app.string.desktop_workspace_removal_description', this.title))
        .key('desktopWorkspaceRemovalDescription').fontSize(14).lineHeight(21)
        .fontColor($r('sys.color.font_secondary')).width('100%')
      if (this.pending) {
        Row({ space: 8 }) {
          LoadingProgress().width(16).height(16).accessibilityLevel('no')
          Text($r('app.string.desktop_workspace_removal_pending')).key('desktopWorkspaceRemovalPending')
            .fontSize(13).fontColor($r('sys.color.font_secondary'))
        }.width('100%')
      } else if (this.problem) {
        Text(this.problem).key('desktopWorkspaceRemovalProblem')
          .fontSize(13).fontColor($r('sys.color.warning')).width('100%')
      }
      Row({ space: 8 }) {
        Button($r('app.string.desktop_workspace_removal_cancel'), { buttonStyle: ButtonStyleMode.TEXTUAL })
          .key('desktopWorkspaceRemovalCancel').enabled(!this.pending).onClick(this.onCancel)
        Button($r('app.string.desktop_workspace_removal_title'),
          { buttonStyle: ButtonStyleMode.NORMAL, role: ButtonRole.ERROR })
          .key('desktopWorkspaceRemovalConfirm').enabled(!this.pending).onClick(this.onConfirm)
      }.width('100%').justifyContent(FlexAlign.End)
    }.padding(22).width('100%').alignItems(HorizontalAlign.Start)
  }
}
