/**
 * 已有沉浸光感 sheet 内的一次性 Agent 预设选择器。
 * 只把结果交给 onPick，不修改全局默认预设；空串表示沿用默认。
 */
import { presetIsBundled } from 'appstate';
import type { AgentPresetRow } from 'appstate';
import { Light, RADIUS_CARD } from './MobileTheme';

@Component
export struct MobilePresetPicker {
  @Prop presets: AgentPresetRow[] = [];
  @Prop selectedId: string = '';
  onPick: (id: string) => void = (_id: string): void => {};

  private presetTitle(preset: AgentPresetRow): ResourceStr {
    if (presetIsBundled(preset) && !preset.name) {
      if (preset.id === 'standard') { return $r('app.string.agent_mode_standard'); }
      if (preset.id === 'chat') { return $r('app.string.agent_mode_chat'); }
      if (preset.id === 'minimal') { return $r('app.string.agent_mode_minimal'); }
      if (preset.id === 'ptc') { return $r('app.string.agent_mode_ptc'); }
      if (preset.id === 'cordis') { return $r('app.string.agent_mode_cordis'); }
    }
    return preset.name || preset.id;
  }

  private presetDescription(preset: AgentPresetRow): ResourceStr {
    if (presetIsBundled(preset) && !preset.name) {
      if (preset.id === 'standard') { return $r('app.string.mobile_preset_picker_desc_standard'); }
      if (preset.id === 'chat') { return $r('app.string.mobile_preset_picker_desc_chat'); }
      if (preset.id === 'minimal') { return $r('app.string.mobile_preset_picker_desc_minimal'); }
      if (preset.id === 'ptc') { return $r('app.string.mobile_preset_picker_desc_ptc'); }
      if (preset.id === 'cordis') { return $r('app.string.mobile_preset_picker_desc_cordis'); }
    }
    return preset.description.length > 0 ? preset.description
      : $r('app.string.mobile_preset_picker_no_description');
  }

  private defaultTitle(): ResourceStr {
    const preset: AgentPresetRow | undefined = this.presets.find((row: AgentPresetRow): boolean => row.isDefault);
    if (preset === undefined) { return $r('app.string.mobile_preset_picker_default_fallback'); }
    return this.presetTitle(preset);
  }

  @Builder
  DefaultRow(last: boolean) {
    Column() {
      Row({ space: 8 }) {
        Column({ space: 3 }) {
          Text($r('app.string.mobile_preset_picker_default_title'))
            .fontSize(15)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.selectedId.length === 0 ? Light.ACCENT : Light.TEXT)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(this.defaultTitle())
            .fontSize(12)
            .lineHeight(17)
            .fontColor(Light.TEXT_SECONDARY)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)

        if (this.selectedId.length === 0) {
          SymbolGlyph($r('sys.symbol.checkmark'))
            .fontSize(17)
            .fontColor([Light.ACCENT])
        }
      }
      .width('100%')
      .constraintSize({ minHeight: 58 })
      .padding({ left: 16, right: 14, top: 11, bottom: 11 })
      .alignItems(VerticalAlign.Center)
      .backgroundColor(this.selectedId.length === 0 ? Light.ACCENT_SOFT : Color.Transparent)
      .stateStyles({ pressed: { .opacity(0.65) } })
      .accessibilityGroup(true)
      .accessibilitySelected(this.selectedId.length === 0)
      .onClick((): void => { this.onPick(''); })

      if (!last) {
        Divider()
          .color(Light.HAIRLINE)
          .strokeWidth(0.8)
          .margin({ left: 16, right: 16 })
      }
    }
    .width('100%')
  }

  @Builder
  PresetRow(preset: AgentPresetRow, last: boolean) {
    Column() {
      Row({ space: 8 }) {
        Column({ space: 3 }) {
          Text(this.presetTitle(preset))
            .fontSize(15)
            .fontWeight(FontWeight.Medium)
            .fontColor(preset.broken ? Light.TEXT_TERTIARY
              : (this.selectedId === preset.id ? Light.ACCENT : Light.TEXT))
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(this.presetDescription(preset))
            .fontSize(12)
            .lineHeight(17)
            .fontColor(Light.TEXT_SECONDARY)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)

        if (preset.broken) {
          Text($r('app.string.agent_mode_broken'))
            .fontSize(12)
            .fontColor(Light.DANGER)
        } else if (this.selectedId === preset.id) {
          SymbolGlyph($r('sys.symbol.checkmark'))
            .fontSize(17)
            .fontColor([Light.ACCENT])
        }
      }
      .width('100%')
      .constraintSize({ minHeight: 58 })
      .padding({ left: 16, right: 14, top: 11, bottom: 11 })
      .alignItems(VerticalAlign.Center)
      .backgroundColor(!preset.broken && this.selectedId === preset.id ? Light.ACCENT_SOFT : Color.Transparent)
      .opacity(preset.broken ? 0.45 : 1)
      .enabled(!preset.broken)
      .stateStyles({ pressed: { .opacity(0.65) } })
      .accessibilityGroup(true)
      .accessibilitySelected(!preset.broken && this.selectedId === preset.id)
      .onClick((): void => {
        if (!preset.broken) { this.onPick(preset.id); }
      })

      if (!last) {
        Divider()
          .color(Light.HAIRLINE)
          .strokeWidth(0.8)
          .margin({ left: 16, right: 16 })
      }
    }
    .width('100%')
  }

  build() {
    Scroll() {
      Column() {
        Column() {
          this.DefaultRow(this.presets.length === 0)
          ForEach(this.presets, (preset: AgentPresetRow, index: number) => {
            this.PresetRow(preset, index === this.presets.length - 1)
          }, (preset: AgentPresetRow) => `${preset.id}:${preset.isDefault}:${preset.broken}:${preset.name}:${preset.description}`)
        }
        .width('100%')
        .borderRadius(RADIUS_CARD)
        .clip(true)
        .backgroundColor(Light.SURFACE_ELEVATED)
        .border({ width: 0.8, color: Light.BORDER })
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 2, bottom: 16 })
    }
    .width('100%')
    .layoutWeight(1)
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
  }
}