@Component
export struct DesktopWorkspaceFolderDialog {
  message: ResourceStr = '';
  @Prop retryEnabled: boolean = true;
  onClose: () => void = (): void => {};
  onRetry: () => void = (): void => {};

  build() {
    Column({ space: 13 }) {
      Row({ space: 8 }) {
        Text($r('app.string.desktop_workspace_picker_folder_error')).key('desktopWorkspaceFolderErrorTitle')
          .fontSize(18).fontWeight(FontWeight.Medium).layoutWeight(1)
        Button({ type: ButtonType.Circle, buttonStyle: ButtonStyleMode.TEXTUAL }) {
          Image($r('app.media.dsh_dock_close')).width(14).height(14).supportSvg2(true).accessibilityLevel('no')
        }.width(30).height(30).padding(0).accessibilityText($r('app.string.desktop_workspace_rename_close'))
          .onClick(this.onClose)
      }.width('100%')
      Text(this.message).key('desktopWorkspaceFolderErrorMessage').fontSize(14).lineHeight(21)
        .fontColor($r('app.color.workspace_status_error')).width('100%')
      Row({ space: 8 }) {
        Button($r('app.string.desktop_workspace_picker_cancel'), { buttonStyle: ButtonStyleMode.TEXTUAL })
          .key('desktopWorkspaceFolderErrorCancel').onClick(this.onClose)
        Button($r('app.string.desktop_workspace_picker_retry')).key('desktopWorkspaceFolderErrorRetry')
          .enabled(this.retryEnabled).onClick(this.onRetry)
      }.width('100%').justifyContent(FlexAlign.End)
    }.padding(22).width('100%').alignItems(HorizontalAlign.Start)
  }
}
