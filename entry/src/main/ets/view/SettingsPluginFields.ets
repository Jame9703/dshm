/**
 * 插件设置的原生字段投影。
 *
 * 数据只来自既有设置契约（`SettingGroup[]`）与既有插件清单（`PluginItem[]`）：
 *   · 作用域：**已启用**的原版插件，且分组标题必须**精确等于**它的 loader entryId，
 *     或等于其 `include:` 去掉前缀后的已知别名。不做任何模糊/前缀猜测。
 *   · 字段：保留可呈现的开关、选项、文本与结构化值。`SettingRow` 沿用字段的只读状态。
 *   · 空组、以及过滤后没有可呈现字段的组，整组不出现。
 * 写入仍走宿主既有的 5 个回调（带命名空间 revision），回执由设置页顶部显示。
 */

import { Fs, PluginItem, SettingGroup, SettingItem, SettingKind, SettingValueType, Sp } from 'appstate';
import { SettingRow } from './SettingRow';

/** 一个可原生呈现的插件设置分组 */
export interface DesktopPluginFieldGroup {
  /** 宿主的命名空间名（同时是与 entryId 匹配的键） */
  title: string;
  /** 匹配到的 loader entryId（诊断与展示用） */
  entryId: string;
  /** 插件模块名（展示用） */
  moduleName: string;
  firstParty: boolean;
  /** 过滤后的可呈现字段 */
  items: SettingItem[];
}

/**
 * loader entryId → 已知别名。
 *
 * 只承认一条规则：以 `include:` 开头时去掉该前缀。空别名、或去掉后仍与原值相同，
 * 一律返回空串（不参与匹配）——避免把 `include:` 本身当成某个插件的命名空间。
 */
export function desktopPluginEntryAlias(entryId: string): string {
  const prefix: string = 'include:';
  if (!entryId.startsWith(prefix)) {
    return '';
  }
  const alias: string = entryId.substring(prefix.length);
  return alias.length > 0 ? alias : '';
}

/** 该命名空间是否属于某个**已启用**的原版插件（精确 entryId 或 include: 别名） */
export function desktopPluginScopedEntry(ns: string, plugins: PluginItem[]): PluginItem | undefined {
  if (ns.length === 0) {
    return undefined;
  }
  for (let i = 0; i < plugins.length; i++) {
    const plugin: PluginItem = plugins[i];
    if (!plugin.enabled) {
      continue;
    }
    if (plugin.entryId === ns) {
      return plugin;
    }
    if (desktopPluginEntryAlias(plugin.entryId) === ns) {
      return plugin;
    }
  }
  return undefined;
}

/** 该字段能否由原生行呈现 */
export function desktopPluginFieldRepresentable(item: SettingItem): boolean {
  if (item.kind === SettingKind.INFO) {
    return false;
  }
  if (item.kind === SettingKind.CHOICE) {
    return item.choices.length > 0;
  }
  if (item.kind === SettingKind.TEXT) {
    return item.valueType !== SettingValueType.OTHER;
  }
  return true;
}

/**
 * 从全量设置分组里挑出属于「已启用原版插件」的分组，并只保留可呈现字段。
 * 输入里的重复命名空间只取第一次；没有可呈现字段的组不返回。
 */
export function desktopPluginFieldGroups(groups: SettingGroup[], plugins: PluginItem[]): DesktopPluginFieldGroup[] {
  const out: DesktopPluginFieldGroup[] = [];
  for (let i = 0; i < groups.length; i++) {
    const group: SettingGroup = groups[i];
    if (group.items.length === 0) {
      continue;
    }
    if (out.some((row: DesktopPluginFieldGroup): boolean => row.title === group.title)) {
      continue;
    }
    const plugin: PluginItem | undefined = desktopPluginScopedEntry(group.title, plugins);
    if (plugin === undefined) {
      continue;
    }
    const items: SettingItem[] = [];
    for (let j = 0; j < group.items.length; j++) {
      if (desktopPluginFieldRepresentable(group.items[j])) {
        items.push(group.items[j]);
      }
    }
    if (items.length === 0) {
      continue;
    }
    out.push({ title: group.title, entryId: plugin.entryId, moduleName: plugin.moduleName,
      firstParty: plugin.firstParty, items: items });
  }
  return out.sort((left: DesktopPluginFieldGroup, right: DesktopPluginFieldGroup): number =>
    Number(left.firstParty) - Number(right.firstParty));
}

@Component
export struct SettingsPluginFields {
  @Prop groups: SettingGroup[] = [];
  @Prop plugins: PluginItem[] = [];
  @State private selectedGroup: string = '';
  private fieldsScroller: Scroller = new Scroller();

  onToggleSetting: (key: string, value: boolean) => void = () => {
  };
  onPickChoice: (key: string, current: string, selection?: string) => void = () => {
  };
  onEditText: (item: SettingItem) => void = () => {
  };
  onEditStruct: (item: SettingItem) => void = () => {
  };
  onResetSetting: (key: string) => void = () => {
  };

  private groupsShown(): DesktopPluginFieldGroup[] {
    return desktopPluginFieldGroups(this.groups, this.plugins);
  }

  private selectedGroups(): DesktopPluginFieldGroup[] {
    return this.groupsShown().filter((group: DesktopPluginFieldGroup): boolean => group.title === this.selectedGroup);
  }

  private resText(res: Resource): string {
    return this.getUIContext().getHostContext()?.resourceManager.getStringSync(res.id) ?? '';
  }

  build() {
    Scroll(this.fieldsScroller) {
      Column({ space: Sp.L }) {
        if (this.selectedGroups().length > 0) {
          Button($r('app.string.desktop_plugin_fields_all'), { buttonStyle: ButtonStyleMode.TEXTUAL })
            .key('desktopPluginNativeGroupsBack')
            .onClick((): void => {
              this.fieldsScroller.scrollTo({ xOffset: 0, yOffset: 0, animation: false });
              this.selectedGroup = '';
            })
        } else {
          ForEach(this.groupsShown(), (group: DesktopPluginFieldGroup): void => {
            Button(group.moduleName.length > 0 ? group.moduleName : group.title,
              { buttonStyle: ButtonStyleMode.TEXTUAL })
              .key('desktopPluginNativeGroup-' + group.title)
              .width('100%').height(36).align(Alignment.Start)
              .padding({ left: 8, right: 8 })
              .onClick((): void => {
                this.fieldsScroller.scrollTo({ xOffset: 0, yOffset: 0, animation: false });
                this.selectedGroup = group.title;
              })
          }, (group: DesktopPluginFieldGroup): string => group.title)
        }
        ForEach(this.selectedGroups(), (group: DesktopPluginFieldGroup): void => {
          Column({ space: 0 }) {
            Text(group.title)
              .key('desktopPluginNativeGroupTitle-' + group.title)
              .fontSize(Fs.CAPTION)
              .fontColor($r('sys.color.font_tertiary'))
              .width('100%')
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
            Text(this.resText($r('app.string.desktop_plugin_fields_scope')) + ' ' +
              (group.moduleName.length > 0 ? group.moduleName : group.entryId))
              .fontSize(Fs.CAPTION)
              .fontColor($r('sys.color.font_tertiary'))
              .width('100%')
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
            ForEach(group.items, (item: SettingItem, index: number): void => {
              Column() {
                SettingRow({
                  item: item,
                  divider: index < group.items.length - 1,
                  desktopBusySend: false,
                  onToggleSetting: (key: string, value: boolean) => {
                    this.onToggleSetting(key, value);
                  },
                  onPickChoice: (key: string, current: string, selection?: string) => {
                    this.onPickChoice(key, current, selection);
                  },
                  onEditText: (it: SettingItem) => {
                    this.onEditText(it);
                  },
                  onEditStruct: (it: SettingItem) => {
                    this.onEditStruct(it);
                  },
                  onResetSetting: (key: string) => {
                    this.onResetSetting(key);
                  }
                })
              }
              .width('100%')
              .key('desktopPluginNativeField-' + item.key)
            }, (item: SettingItem): string => item.key)
          }
          .width('100%')
        }, (group: DesktopPluginFieldGroup): string => group.title)
      }
      .width('100%')
      .padding({ left: 20, right: 20, top: 12, bottom: 24 })
      .alignItems(HorizontalAlign.Start)
    }
    .width('100%')
    .height('100%')
    .align(Alignment.TopStart)
    .scrollBar(BarState.Auto)
    .fadingEdge(true)
  }
}
