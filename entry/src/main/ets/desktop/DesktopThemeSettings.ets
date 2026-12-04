import { SessionHub, SettingsWriteOutcome } from 'appstate';
import type { SettingItem } from 'appstate';
import { DESKTOP_CODE_SIZE, DESKTOP_TERMINAL_SIZE, DESKTOP_TEXT_SIZE, DESKTOP_THEME_NS,
  desktopAppearance, desktopFontDocumentValue, desktopFontSize } from './DesktopTheme';
import type { DesktopFontSizeSpec } from './DesktopTheme';
import { desktopThemeCopy } from './DesktopThemeCopy';
import type { DesktopThemeCopy } from './DesktopThemeCopy';

@Component
struct DesktopFontFamilyRow {
  @Prop @Watch('syncDraft') current: string = '';
  @Prop locked: boolean = false;
  @Prop field: string = '';
  /*
   * 文案是**字符串**而不是 `Resource`：外观 / 字体段的语言跟 `locale.preference`
   * 实时解析，`$r(...)` 只认系统语言配置，切语言不会变。
   * 它们由**父组件 build() 作用域**直接算好再传进来（不走带文案参数的 `@Builder`，
   * 那种值参数会被 ArkUI 冻结在首次调用上），所以语言一变就是普通的 @Prop 更新：
   * 只重绘这三段文字，`TextInput` 仍是同一个节点（草稿、焦点、IME 会话都不重建）。
   */
  @Prop label: string = '';
  @Prop hint: string = '';
  @Prop placeholder: string = '';
  onCommit: (value: string) => void = (_value: string): void => {};
  @State private draft: string = '';
  private composing: boolean = false;

  aboutToAppear(): void { this.syncDraft(); }

  private syncDraft(): void {
    this.composing = false;
    this.draft = this.current;
  }

  private changeDraft(value: string, preview?: PreviewText): void {
    this.composing = (preview?.value.length ?? 0) > 0;
    if (!this.composing) { this.draft = value; }
  }

  private commit(): void {
    if (this.locked || this.composing || this.draft === this.current) { return; }
    this.draft = desktopFontDocumentValue(this.draft);
    if (this.draft !== this.current) { this.onCommit(this.draft); }
  }

  private submit(event: SubmitEvent): void {
    if (this.composing) { event.keepEditableState(); return; }
    if (this.locked) { return; }
    this.draft = event.text;
    this.commit();
  }

  build() {
    Column({ space: 5 }) {
      Text(this.label).fontSize(14)
      Text(this.hint).fontSize(12).fontColor($r('sys.color.font_secondary'))
      TextInput({ text: this.draft, placeholder: this.placeholder })
        .key('desktopThemeField-' + this.field).width('100%').height(36).borderRadius(8).maxLength(200)
        .fontSize(14).enabled(!this.locked).accessibilityText(this.label)
        .onChange((value: string, preview?: PreviewText): void => { this.changeDraft(value, preview); })
        .onBlur((): void => { this.commit(); })
        .onSubmit((_enter: EnterKeyType, event: SubmitEvent): void => { this.submit(event); })
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
}

@Component
export struct DesktopThemeSettings {
  @Prop items: SettingItem[] = [];
  /**
   * 界面语言（已解析的八语 id）：由 `SettingsGeneral` 用与语言行同一份实时
   * `locale.preference` 解析结果传入。值一变这里重新取字典，不关设置也能刷新文案。
   */
  @Prop locale: string = 'en';
  @State private expanded: boolean = false;
  @State private writing: string = '';
  @State private problem: string = '';

  private copy(): DesktopThemeCopy {
    return desktopThemeCopy(this.locale);
  }

  /*
   * 文案一律在**更新时**从 `this.copy()` 现算，绝不经过 `@Builder` 的值参数。
   *
   * 【为什么】ArkUI 的 `@Builder` 值参数在**首次调用**时就被闭包捕获：之后重建时，
   * builder 内已经创建的节点只拿旧参数重算，不会取到新值。真机就是这样：同一帧里
   * `build()` 直接读的标题变成了 Appearance，而 `AppearanceOption(label)` 里的
   * "浅色" 仍是中文。所以 builder 只接**稳定标识**（value / spec / delta / icon），
   * 文案由下面这些读 `this.copy()` 的私有方法在节点更新时算出——`this.locale`
   * 的读取在更新作用域里发生，和同文件里 `this.appearanceValue()` 的选中高亮是同一套机制。
   */
  private appearanceLabel(value: string): string {
    const copy: DesktopThemeCopy = this.copy();
    if (value === 'light') { return copy.appearanceLight; }
    if (value === 'dark') { return copy.appearanceDark; }
    return copy.appearanceSystem;
  }

  private sizeTitle(spec: DesktopFontSizeSpec): string {
    const copy: DesktopThemeCopy = this.copy();
    if (spec.field === DESKTOP_TEXT_SIZE.field) { return copy.textSizeTitle; }
    if (spec.field === DESKTOP_CODE_SIZE.field) { return copy.codeSizeTitle; }
    return copy.terminalSizeTitle;
  }

  private sizeHint(spec: DesktopFontSizeSpec): string {
    const copy: DesktopThemeCopy = this.copy();
    if (spec.field === DESKTOP_TEXT_SIZE.field) { return copy.textSizeDescription; }
    if (spec.field === DESKTOP_CODE_SIZE.field) { return copy.codeSizeDescription; }
    return copy.terminalSizeDescription;
  }

  private sizeStepLabel(spec: DesktopFontSizeSpec, delta: number): string {
    const copy: DesktopThemeCopy = this.copy();
    if (spec.field === DESKTOP_TEXT_SIZE.field) {
      return delta > 0 ? copy.textSizeIncrease : copy.textSizeDecrease;
    }
    if (spec.field === DESKTOP_CODE_SIZE.field) {
      return delta > 0 ? copy.codeSizeIncrease : copy.codeSizeDecrease;
    }
    return delta > 0 ? copy.terminalSizeIncrease : copy.terminalSizeDecrease;
  }

  private item(field: string): SettingItem | undefined {
    return this.items.find((item: SettingItem): boolean => item.key === `${DESKTOP_THEME_NS}.${field}`);
  }

  private canWrite(field: string): boolean {
    const item = this.item(field);
    return item !== undefined && item.hostWritable && !item.readOnly && !this.writing;
  }

  private currentSize(spec: DesktopFontSizeSpec): number {
    return desktopFontSize(Number(this.item(spec.field)?.textValue), spec);
  }

  private async write(field: string, value: string | number): Promise<void> {
    if (!this.canWrite(field) || this.item(field)?.textValue === String(value)) { return; }
    this.writing = field;
    this.problem = '';
    try {
      const result = await SessionHub.shared().writeSettingPath(DESKTOP_THEME_NS, [field], value);
      if (result.outcome !== SettingsWriteOutcome.OK) { this.problem = result.message; }
    } finally {
      this.writing = '';
    }
  }

  private step(spec: DesktopFontSizeSpec, delta: number): void {
    const size = this.currentSize(spec) + delta;
    if (size >= spec.minimum && size <= spec.maximum) { this.write(spec.field, size); }
  }

  private appearanceValue(): string { return desktopAppearance(this.item('preference')?.textValue); }

  @Builder
  private AppearanceOption(value: string, icon: Resource) {
    Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL }) {
      Column({ space: 4 }) {
        Image(icon).width(16).height(16).supportSvg2(true).draggable(false).accessibilityLevel('no')
        Text(this.appearanceLabel(value)).fontSize(14).fontColor($r('sys.color.font_primary')).maxLines(1)
      }
    }
    .key('desktopThemeAppearance-' + value).layoutWeight(1).height(82).padding(6).borderRadius(12)
    .borderWidth(0.5).borderColor(this.appearanceValue() === value ? $r('sys.color.brand') : $r('app.color.workspace_border'))
    .backgroundColor(this.appearanceValue() === value ? $r('app.color.workspace_selection') : Color.Transparent)
    .accessibilityText(this.appearanceLabel(value)).accessibilitySelected(this.appearanceValue() === value)
    .enabled(this.canWrite('preference') && this.item('preference')?.options.includes(value) === true)
    .onClick((): void => { this.write('preference', value); })
  }

  @Builder
  private FontStep(spec: DesktopFontSizeSpec, delta: number) {
    Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL }) {
      Image(delta > 0 ? $r('app.media.dsh_queue_chevron_up_outline') :
        $r('app.media.dsh_queue_chevron_down_outline')).width(12).height(12).supportSvg2(true).draggable(false)
        .accessibilityLevel('no')
    }.key('desktopThemeStep-' + spec.field + (delta > 0 ? '-increase' : '-decrease'))
    .width(27).height(21).padding(0).borderRadius(5).accessibilityText(this.sizeStepLabel(spec, delta))
    .enabled(this.canWrite(spec.field) && (delta > 0 ? this.currentSize(spec) < spec.maximum :
      this.currentSize(spec) > spec.minimum))
    .onClick((): void => { this.step(spec, delta); })
  }

  @Builder
  private SizeRow(spec: DesktopFontSizeSpec) {
    Row({ space: 8 }) {
      Column({ space: 3 }) {
        Text(this.sizeTitle(spec)).fontSize(14)
        Text(this.sizeHint(spec)).fontSize(12).fontColor($r('sys.color.font_secondary'))
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      Row({ space: 4 }) {
        Text(String(this.currentSize(spec))).key('desktopThemeSize-' + spec.field).fontSize(14).textAlign(TextAlign.Center)
          .width(26)
        Column() {
          this.FontStep(spec, 1)
          this.FontStep(spec, -1)
        }
      }.borderRadius(8).backgroundColor($r('app.color.workspace_selection'))
      Text(this.copy().sizeUnit).fontSize(12).fontColor($r('sys.color.font_secondary'))
      if (spec.field === DESKTOP_TEXT_SIZE.field) {
        Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL }) {
          Image(this.expanded ? $r('app.media.dsh_queue_chevron_up_outline') :
            $r('app.media.dsh_queue_chevron_down_outline')).width(16).height(16).supportSvg2(true).draggable(false)
            .accessibilityLevel('no')
        }.width(32).height(32).padding(0).borderRadius(7).key('desktopThemeMoreFonts')
        .accessibilityText(this.copy().moreFonts).accessibilitySelected(this.expanded)
        .onClick((): void => { this.expanded = !this.expanded; })
      }
    }.width('100%')
  }

  build() {
    Column({ space: 10 }) {
      if (this.item('preference') !== undefined) {
        Column({ space: 8 }) {
          Text(this.copy().appearanceTitle).fontSize(14)
          Row({ space: 8 }) {
            this.AppearanceOption('light', $r('app.media.dsh_theme_light_outline'))
            this.AppearanceOption('dark', $r('app.media.dsh_theme_dark_outline'))
            this.AppearanceOption('system', $r('app.media.dsh_theme_followsystem_outline'))
          }.width('100%').key('desktopThemeAppearance')
        }.width('100%').alignItems(HorizontalAlign.Start)
      }
      if (this.item(DESKTOP_TEXT_SIZE.field) !== undefined) {
        this.SizeRow(DESKTOP_TEXT_SIZE)
      }
      if (this.expanded) {
        /*
         * 字体行直接在这里构造（不再过 `FamilyRow(field)` 那个 builder）：
         * 文案在 build() 作用域里现取，语言一变就是普通的 @Prop 更新；
         * 组件位置 / 分支都不变，所以不会重新挂载，输入框草稿与 IME 会话保留。
         */
        if (this.item('textFontFamily') !== undefined) {
          DesktopFontFamilyRow({ current: this.item('textFontFamily')?.textValue ?? '',
            locked: !this.canWrite('textFontFamily'), field: 'textFontFamily',
            label: this.copy().textFamilyTitle, hint: this.copy().textFamilyDescription,
            placeholder: this.copy().familyPlaceholder,
            onCommit: (value: string): void => { this.write('textFontFamily', value); } })
        }
        if (this.item('codeFontFamily') !== undefined) {
          DesktopFontFamilyRow({ current: this.item('codeFontFamily')?.textValue ?? '',
            locked: !this.canWrite('codeFontFamily'), field: 'codeFontFamily',
            label: this.copy().codeFamilyTitle, hint: this.copy().codeFamilyDescription,
            placeholder: this.copy().familyPlaceholder,
            onCommit: (value: string): void => { this.write('codeFontFamily', value); } })
        }
        if (this.item(DESKTOP_CODE_SIZE.field) !== undefined) {
          this.SizeRow(DESKTOP_CODE_SIZE)
        }
        if (this.item('terminalFontFamily') !== undefined) {
          DesktopFontFamilyRow({ current: this.item('terminalFontFamily')?.textValue ?? '',
            locked: !this.canWrite('terminalFontFamily'), field: 'terminalFontFamily',
            label: this.copy().terminalFamilyTitle, hint: this.copy().terminalFamilyDescription,
            placeholder: this.copy().familyPlaceholder,
            onCommit: (value: string): void => { this.write('terminalFontFamily', value); } })
        }
        if (this.item(DESKTOP_TERMINAL_SIZE.field) !== undefined) {
          this.SizeRow(DESKTOP_TERMINAL_SIZE)
        }
      }
      if (this.problem) {
        Text(this.problem).fontSize(12).fontColor($r('app.color.workspace_status_error'))
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding(12).borderRadius(12)
    .backgroundColor($r('app.color.workspace_panel'))
  }
}
