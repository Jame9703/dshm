/** A saved credential is only a placeholder. Reveal applies to the current editable draft. */
@Component
export struct DesktopProviderSecret {
  @Prop @Watch('draftChanged') draft: string = '';
  @Prop placeholder: ResourceStr = '';
  @Prop accessibleLabel: Resource = $r('app.string.desktop_model_provider_editor_key');
  @Prop fieldKey: string = '';
  @Prop editable: boolean = true;
  @Prop fieldHeight: number = 40;
  @Prop fieldFontSize: number = 14;
  onEdit: (value: string) => void = (_value: string): void => {};
  onKey: (event: KeyEvent) => boolean = (_event: KeyEvent): boolean => false;
  @State private revealed: boolean = false;

  private draftChanged(): void { this.revealed = false; }

  private canReveal(): boolean { return this.editable && this.draft.length > 0; }

  private edit(value: string): void {
    if (!this.editable || value === this.draft) { return; }
    this.revealed = false;
    this.onEdit(value);
  }

  private toggleReveal(): void {
    if (this.canReveal()) { this.revealed = !this.revealed; }
  }

  build() {
    Stack({ alignContent: Alignment.End }) {
      TextInput({ text: this.draft, placeholder: this.placeholder })
        .key(this.fieldKey).width('100%').height(this.fieldHeight).fontSize(this.fieldFontSize)
        .type(InputType.Password).showPasswordIcon(false).showPassword(this.canReveal() && this.revealed)
        .enableAutoFill(false).copyOption(this.draft.length > 0 ? CopyOptions.LocalDevice : CopyOptions.None)
        .padding({ left: 10, right: this.canReveal() ? 40 : 10 })
        .accessibilityText(this.getUIContext().getHostContext()?.resourceManager.getStringSync(this.accessibleLabel.id) ?? '')
        .enabled(this.editable)
        .onChange((value: string): void => { this.edit(value); })
        .onKeyPreIme((event: KeyEvent): boolean => this.onKey(event))
      if (this.canReveal()) {
        Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL }) {
          Image(this.revealed ? $r('app.media.dsh_secret_eye_off') : $r('app.media.dsh_secret_eye'))
            .width(16).height(16).supportSvg2(true).draggable(false).accessibilityLevel('no')
        }.key(this.fieldKey + 'Reveal').width(32).height(30).padding(0).borderRadius(7)
          .accessibilityText(this.revealed ? $r('app.string.desktop_deepseek_setup_key_hide') :
            $r('app.string.desktop_deepseek_setup_key_reveal')).accessibilitySelected(this.revealed)
          .onClick((): void => { this.toggleReveal(); })
      }
    }.width('100%')
  }
}
