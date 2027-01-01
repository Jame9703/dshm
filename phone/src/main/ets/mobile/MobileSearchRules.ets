/**
 * 手机工作区搜索排除规则子页（对齐 .52 search-rules.ts）。
 * 仅编辑规则列表本身：恢复默认只回传规则，不改动隐藏项与 .gitignore 选项。
 */
import { MAX_RULE_PATH, MAX_RULES, searchMetadataPath } from './MobileSearchOptions';
import type { SearchRule } from './MobileSearchOptions';
import { defaultWorkspaceExclusions, normalizeWorkspaceExclusion } from 'appstate';
import { actionButtonMaterial, immersiveMaterialSupported, toggleSystemMaterial } from 'platform';
import { MobileSheetActions } from './MobileSheetActions';
import { maskedDisplay } from './MobileSecretDisplay';
import { Light, RADIUS_TILE, neutralText, neutralTint } from './MobileTheme';

@Component
export struct MobileSearchRules {
  @Prop rules: SearchRule[] = [];
  onChange: (rules: SearchRule[]) => void = (_rules: SearchRule[]): void => {};

  @State private draft: string = '';
  @State private invalid: boolean = false;

  private editableRules(): SearchRule[] {
    return this.rules.filter((rule: SearchRule): boolean => !searchMetadataPath(rule.path));
  }

  private addRule(): void {
    const normalized: string = normalizeWorkspaceExclusion(this.draft);
    if (!normalized || searchMetadataPath(normalized) || normalized.length > MAX_RULE_PATH ||
      (this.rules.length >= MAX_RULES && !this.rules.some((rule: SearchRule): boolean => rule.path === normalized))) {
      this.invalid = true;
      return;
    }
    this.invalid = false;
    this.draft = '';
    const next: SearchRule[] = [{ path: normalized, enabled: true }];
    for (let i: number = 0; i < this.rules.length; i++) {
      const rule: SearchRule = this.rules[i];
      if (rule.path !== normalized) {
        next.push({ path: rule.path, enabled: rule.enabled });
      }
    }
    this.onChange(next);
  }

  private setEnabled(path: string, enabled: boolean): void {
    const next: SearchRule[] = [];
    for (let i: number = 0; i < this.rules.length; i++) {
      const rule: SearchRule = this.rules[i];
      if (rule.path === path) {
        if (rule.enabled === enabled) {
          return;
        }
        next.push({ path: rule.path, enabled: enabled });
      } else {
        next.push({ path: rule.path, enabled: rule.enabled });
      }
    }
    this.onChange(next);
  }

  private removeRule(path: string): void {
    const next: SearchRule[] = [];
    for (let i: number = 0; i < this.rules.length; i++) {
      const rule: SearchRule = this.rules[i];
      if (rule.path !== path) {
        next.push({ path: rule.path, enabled: rule.enabled });
      }
    }
    if (next.length !== this.rules.length) {
      this.onChange(next);
    }
  }

  private restoreDefaults(): void {
    const defaults: string[] = defaultWorkspaceExclusions();
    const next: SearchRule[] = [];
    for (let i: number = 0; i < defaults.length; i++) {
      next.push({ path: defaults[i], enabled: true });
    }
    this.invalid = false;
    this.draft = '';
    this.onChange(next);
  }

  private isDefaultRules(): boolean {
    const defaults: string[] = defaultWorkspaceExclusions();
    if (this.rules.length !== defaults.length) {
      return false;
    }
    for (let i: number = 0; i < defaults.length; i++) {
      const rule: SearchRule = this.rules[i];
      if (rule.path !== defaults[i] || !rule.enabled) {
        return false;
      }
    }
    return true;
  }

  @Builder
  RuleRow(rule: SearchRule) {
    Row({ space: 6 }) {
      Row() {
        Text(maskedDisplay(rule.path))
          .fontSize(14)
          .lineHeight(20)
          .fontColor(rule.enabled ? Light.TEXT : Light.TEXT_TERTIARY)
          .wordBreak(WordBreak.BREAK_ALL)
          .width('100%')
      }
      .layoutWeight(1)
      .constraintSize({ minHeight: 44 })
      .alignItems(VerticalAlign.Center)
      .padding({ left: 8, right: 8, top: 4, bottom: 4 })
      .borderRadius(RADIUS_TILE)
      .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
      .clickEffect(null)
      .accessibilityGroup(true)
      .accessibilityText(maskedDisplay(rule.path))
      .accessibilityChecked(rule.enabled)
      .onClick((): void => {
        this.setEnabled(rule.path, !rule.enabled);
      })

      Toggle({ type: ToggleType.Switch, isOn: rule.enabled })
        .selectedColor(Light.ACCENT)
        .systemMaterial(toggleSystemMaterial())
        .accessibilityText($r('app.string.mobile_search_rules_toggle_aria', maskedDisplay(rule.path)))
        .onChange((isOn: boolean): void => {
          if (isOn !== rule.enabled) {
            this.setEnabled(rule.path, isOn);
          }
        })

      Button($r('app.string.mobile_search_rules_remove'))
        .height(36)
        .fontSize(13)
        .fontColor(Light.TEXT_SECONDARY)
        .padding({ left: 8, right: 8 })
        .backgroundColor(Color.Transparent)
        .focusOnTouch(false)
        .accessibilityText($r('app.string.mobile_search_rules_remove_aria', maskedDisplay(rule.path)))
        .onClick((): void => {
          this.removeRule(rule.path);
        })
    }
    .width('100%')
    .padding({ left: 6, right: 4, top: 4, bottom: 4 })
    .borderRadius(RADIUS_TILE)
    .backgroundColor(Light.SURFACE_ALT)
    .border({ width: 0.5, color: Light.TILE_BORDER })
    .alignItems(VerticalAlign.Center)
  }

  @Builder
  InputRow() {
    Row({ space: 8 }) {
      TextInput({
        text: this.draft,
        placeholder: $r('app.string.mobile_search_rules_placeholder')
      })
        .height(44)
        .maxLength(MAX_RULE_PATH)
        .layoutWeight(1)
        .fontSize(15)
        .fontColor(Light.TEXT)
        .placeholderColor(Light.TEXT_TERTIARY)
        .backgroundColor(Light.FIELD_BG)
        .enterKeyType(EnterKeyType.Done)
        .onChange((text: string): void => {
          this.draft = text;
          this.invalid = false;
        })
        .onSubmit((): void => {
          this.addRule();
        })

      Button($r('app.string.mobile_search_rules_add'))
        .height(44)
        .fontSize(15)
        .fontColor(Light.ACCENT)
        .padding({ left: 14, right: 14 })
        .backgroundColor(Light.ACCENT_SOFT)
        .enabled(this.draft.trim().length > 0)
        .opacity(this.draft.trim().length > 0 ? 1 : 0.4)
        .focusOnTouch(false)
        .onClick((): void => {
          this.addRule();
        })
    }
    .width('100%')
    .alignItems(VerticalAlign.Center)
  }

  build() {
    Column({ space: 10 }) {
      this.InputRow()
      if (!this.invalid) {
        Text($r('app.string.mobile_search_rules_help')).width('100%').fontSize(12)
          .lineHeight(17).fontColor(Light.TEXT_SECONDARY)
      }
      if (this.invalid) {
        Text($r('app.string.mobile_search_rules_invalid'))
          .width('100%')
          .fontSize(13)
          .lineHeight(18)
          .fontColor(Light.DANGER)
      }
      if (this.editableRules().length > 0) {
        List({ space: 8 }) {
          ForEach(this.editableRules(), (rule: SearchRule) => {
            ListItem() {
              this.RuleRow(rule)
            }
          }, (rule: SearchRule): string => rule.path + ':' + (rule.enabled ? '1' : '0'))
        }
        .width('100%')
        .layoutWeight(1)
        .cachedCount(6)
        .scrollBar(BarState.Auto)
      } else {
        Column() {
          Text($r('app.string.mobile_search_rules_empty'))
            .fontSize(14)
            .fontColor(Light.TEXT_SECONDARY)
        }
        .width('100%')
        .layoutWeight(1)
        .justifyContent(FlexAlign.Center)
        .alignItems(HorizontalAlign.Center)
      }
      MobileSheetActions({ actionHeight: 44 }) {
        Button() {
          Text($r('app.string.mobile_search_rules_restore'))
            .fontSize(15)
            .fontWeight(600)
            .fontColor(neutralText())
            .maxLines(1)
        }
        .height(44)
        .width('100%')
        .padding(0)
        .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
        .systemMaterial(actionButtonMaterial(neutralTint()))
        .enabled(!this.isDefaultRules())
        .opacity(this.isDefaultRules() ? 0.4 : 1)
        .onClick((): void => {
          this.restoreDefaults();
        })
      }
    }
    .width('100%')
    .height('100%')
    .padding({ left: 14, right: 14, top: 8, bottom: 4 })
  }
}
