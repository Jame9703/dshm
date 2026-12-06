// 间距收敛到 4 的倍数：padding / margin / space 统一取 4/8/12/16/20/24
import type { DesktopReferenceCrumb } from './DesktopReferences';

export interface DesktopPaletteRow {
  id: string;
  title: ResourceStr;
  detail: ResourceStr;
  token: string;
  section: string;
  icon?: Resource;
  drill?: boolean;
  userOnly?: boolean;
}

@Component
export struct DesktopCommandPalette {
  @Prop rows: DesktopPaletteRow[] = [];
  @Prop highlight: number = 0;
  @Prop viewMode: string = '';
  @Prop crumbs: DesktopReferenceCrumb[] = [];
  @Prop filter: string = '';
  @Prop loading: boolean = false;
  @Prop error: string = '';
  @Prop skillError: boolean = false;
  @Prop riskPreset: string = '';
  @Prop agreed: boolean = false;
  scroller: Scroller = new Scroller();
  onPick: (id: string) => void = (_id: string): void => {};
  onDrill: (id: string) => void = (_id: string): void => {};
  onCrumb: (text: string) => void = (_text: string): void => {};
  onFilter: (value: string) => void = (_value: string): void => {};
  onRetry: () => void = (): void => {};
  onModelsSettings: () => void = (): void => {};
  onBack: () => void = (): void => {};
  onAgree: (value: boolean) => void = (_value: boolean): void => {};
  onKey: (event: KeyEvent) => boolean = (_event: KeyEvent): boolean => false;

  /** ResourceStr 不能拼接，也不能直接判真；拼 key / 传 $r 参数前先收窄成 string。 */
  private textValue(value: ResourceStr): string {
    return typeof value === 'string' ? value : '';
  }

  /** detail 可能是 Resource（本地化说明）或 string（模型、权限、引用行）。 */
  private detailVisible(row: DesktopPaletteRow): boolean {
    const detail = row.detail;
    return typeof detail === 'string' ? detail.length > 0 : true;
  }

  /** section 只作为分组键，展示时按应用语言出词。 */
  private sectionText(section: string): ResourceStr {
    switch (section) {
      case 'session': return $r('app.string.desktop_palette_section_session');
      case 'file': return $r('app.string.desktop_palette_section_file');
      case 'add': return $r('app.string.desktop_palette_section_add');
      case 'command': return $r('app.string.desktop_palette_section_command');
      default: return $r('app.string.desktop_skills_label');
    }
  }

  @Builder
  private ReferenceRow(row: DesktopPaletteRow, index: number) {
    Column() {
      if (index === 0 || this.rows[index - 1].section !== row.section) {
        Text(this.sectionText(row.section)).height(24).fontSize(11).width('100%')
          .fontColor($r('sys.color.font_secondary')).padding({ left: 7 })
      }
      Row({ space: 2 }) {
        Button({ buttonStyle: ButtonStyleMode.TEXTUAL }) {
          Row({ space: 6 }) {
            Image(row.icon).width(14).height(14).supportSvg2(true).accessibilityLevel('no')
            Text(row.title).fontSize(12).fontColor($r('sys.color.font_primary')).maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
            if (this.detailVisible(row)) {
              Text(row.detail).fontSize(11).fontColor($r('sys.color.font_secondary')).maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis }).constraintSize({ maxWidth: '31%' })
            }
          }.width('100%')
        }.key('desktopPaletteChoice-' + index).layoutWeight(1).height(34)
          .padding({ left: 7, right: 5, top: 5, bottom: 5 }).borderRadius(12).focusOnTouch(false)
          .onClick((): void => { this.onPick(row.id); })
        if (row.drill === true) {
          Button({ buttonStyle: ButtonStyleMode.TEXTUAL }) {
            SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(12)
              .fontColor([$r('sys.color.font_secondary')]).accessibilityLevel('no')
          }.key('desktopReferenceDrill-' + index).width(28).height(28).padding(0).focusOnTouch(false)
            .accessibilityText($r('app.string.desktop_palette_open_folder', this.textValue(row.title))).onClick((): void => { this.onDrill(row.id); })
        }
      }.width('100%').borderRadius(12)
        .backgroundColor(this.highlight === index ? $r('app.color.workspace_selection') : Color.Transparent)
    }.width('100%')
  }

  build() {
    Column({ space: 4 }) {
      if (this.riskPreset) {
        Text(this.riskPreset === 'auto' ? $r('app.string.desktop_permission_auto_title') :
          $r('app.string.desktop_permission_full_title')).fontSize(14).fontWeight(FontWeight.Medium)
        Text(this.riskPreset === 'auto' ? $r('app.string.desktop_permission_auto_risk') :
          $r('app.string.desktop_permission_full_risk')).fontSize(13)
          .fontColor($r('sys.color.font_secondary')).width('100%')
        Row({ space: 4 }) {
          Checkbox().key('desktopPermissionRiskAck').select(this.agreed).onChange(this.onAgree)
          Text($r('app.string.desktop_permission_risk_ack')).fontSize(13)
        }.width('100%')
        Row({ space: 6 }) {
          Blank()
          Button($r('app.string.desktop_permission_risk_cancel'), { buttonStyle: ButtonStyleMode.TEXTUAL })
            .key('desktopPermissionRiskCancel').onClick(this.onBack)
          Button(this.riskPreset === 'auto' ? $r('app.string.desktop_permission_auto_enable') :
            $r('app.string.desktop_permission_full_enable')).key('desktopPermissionRiskConfirm').enabled(this.agreed)
            .onClick((): void => { this.onPick('confirm'); })
        }.width('100%')
      } else {
        if (this.viewMode === 'reference' && this.crumbs.length > 0) {
          Scroll() {
            Row({ space: 2 }) {
              ForEach(this.crumbs, (crumb: DesktopReferenceCrumb, index: number): void => {
                if (index > 0) {
                  SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(10).accessibilityLevel('no')
                }
                Button(crumb.label, { buttonStyle: ButtonStyleMode.TEXTUAL }).height(26).fontSize(11).padding(4)
                  .focusOnTouch(false).enabled(index < this.crumbs.length - 1)
                  .onClick((): void => { this.onCrumb(crumb.text); })
              }, (crumb: DesktopReferenceCrumb): string => crumb.text)
            }
          }.width('100%').scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off)
        }
        if (this.viewMode === 'model' || this.viewMode === 'permission') {
          TextInput({ text: this.filter, placeholder: this.viewMode === 'model' ? $r('app.string.desktop_palette_search_model') : $r('app.string.desktop_palette_search_permission') })
            .height(35).width('100%').fontSize(13).key('desktopSlashSearch')
            .onChange(this.onFilter).onKeyPreIme(this.onKey)
        }
        if (this.loading) {
          LoadingProgress().key(this.viewMode === 'permission' ? 'desktopPermissionCatalogLoading' : 'desktopSlashLoading')
            .width(20).height(20).margin(4)
        }
        if (this.error || this.skillError) {
          Row({ space: 4 }) {
            Text(this.error || $r('app.string.desktop_skills_failed'))
              .key(this.viewMode === 'permission' ? 'desktopPermissionCatalogError' : 'desktopSlashLoadError')
              .fontSize(12).fontColor($r('sys.color.warning')).layoutWeight(1)
            Button($r('app.string.desktop_common_retry'), { buttonStyle: ButtonStyleMode.TEXTUAL })
              .key(this.viewMode === 'permission' ? 'desktopPermissionCatalogRetry' : 'desktopSlashRetry')
              .onClick(this.onRetry)
          }.width('100%')
        } else if (!this.loading && this.rows.length === 0) {
          if (this.viewMode === 'model' && !this.filter.trim()) {
            Button($r('app.string.desktop_chat_model_settings'), { buttonStyle: ButtonStyleMode.TEXTUAL })
              .onClick(this.onModelsSettings)
          } else {
            Text(this.viewMode === 'reference' ? $r('app.string.desktop_palette_no_reference') : $r('app.string.desktop_palette_no_option')).fontSize(13).fontColor($r('sys.color.font_secondary')).padding(8)
          }
        }
        if (this.rows.length > 0 && this.viewMode === 'reference') {
          Scroll(this.scroller) {
            Column() {
              ForEach(this.rows, (row: DesktopPaletteRow, index: number): void => {
                this.ReferenceRow(row, index)
              }, (row: DesktopPaletteRow): string => row.id + ':' + this.textValue(row.detail))
            }.width('100%')
          }.width('100%').constraintSize({ maxHeight: 320 }).scrollBar(BarState.Auto)
          .align(Alignment.TopStart)
        } else if (this.rows.length > 0) {
          List({ scroller: this.scroller }) {
            ForEach(this.rows, (row: DesktopPaletteRow, index: number): void => {
              ListItem() {
                Column({ space: 2 }) {
                  if (row.section && (index === 0 || this.rows[index - 1].section !== row.section)) {
                    Text(this.sectionText(row.section))
                      .fontSize(11).width('100%').fontColor($r('sys.color.font_secondary')).padding({ left: 7, right: 7, top: 4, bottom: 4 })
                  }
                  Button({ buttonStyle: ButtonStyleMode.TEXTUAL }) {
                    Row({ space: 6 }) {
                      if (row.section !== 'skill') {
                        SymbolGlyph(this.viewMode === 'commands' ? $r('sys.symbol.chevron_right') : $r('sys.symbol.circle'))
                          .fontSize(11).fontColor([$r('sys.color.font_secondary')])
                      }
                      Column({ space: 2 }) {
                        Text(row.title).fontSize(12).fontColor($r('sys.color.font_primary')).maxLines(1)
                          .textOverflow({ overflow: TextOverflow.Ellipsis })
                        if (this.detailVisible(row) || row.userOnly === true) {
                          Text() {
                            if (row.userOnly === true) {
                              Span($r('app.string.desktop_skills_user_only'))
                            }
                            if (row.userOnly === true && this.detailVisible(row)) { Span(' · ') }
                            if (this.detailVisible(row)) { Span(row.detail) }
                          }.fontSize(11).fontColor($r('sys.color.font_secondary')).maxLines(1)
                            .textOverflow({ overflow: TextOverflow.Ellipsis })
                        }
                      }.alignItems(HorizontalAlign.Start).layoutWeight(1)
                      if (row.token) {
                        Text(row.token).fontSize(11).fontColor($r('sys.color.font_secondary')).maxLines(1)
                      }
                    }.width('100%')
                  }.key('desktopSlashOption-' + row.id).width('100%').height(this.detailVisible(row) || row.userOnly ? 41 : 34)
                  .padding({ left: 7, right: 5, top: 5, bottom: 5 }).borderRadius(12)
                  .backgroundColor(this.highlight === index ? $r('app.color.workspace_selection') : Color.Transparent)
                  .onClick((): void => { this.onPick(row.id); })
                }.width('100%')
              }
            }, (row: DesktopPaletteRow): string => row.id + ':' + row.section + ':' + this.textValue(row.detail) + ':' + row.userOnly)
          }.width('100%').constraintSize({ maxHeight: 320 }).scrollBar(BarState.Auto)
        }
      }
    }.alignItems(HorizontalAlign.Start).width(316)
    // WebUI 卡片 padding:4px、min-width:min(220px,100%)、max-width:100%：宽度仍由固定 316 对齐
    // 输入框栏宽，只补 220 下限与不越过父容器的上限。
    .constraintSize({ minWidth: 220, maxWidth: '100%' }).padding(4)
  }
}
