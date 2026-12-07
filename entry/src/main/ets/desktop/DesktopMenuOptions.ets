import { deviceInfo } from '@kit.BasicServicesKit';
import { uiMaterial } from '@kit.ArkUI';
import { immersiveMaterialOf } from 'platform';

/** WebUI 菜单外框圆角：`--dsw-radius-md` = 12（MenuView.module.css 的 .menu）。 */
export const DESKTOP_MENU_RADIUS: number = 12;

/** 使用量/上下文等统计弹层的圆角：WebUI stat-dialog 的 --dsw-radius-lg = 16。 */
export const DESKTOP_PANEL_RADIUS: number = 16;

export function desktopPluginEntryItems(browse: (() => void) | undefined, create: () => void): MenuElement[] {
  const items: MenuElement[] = [];
  if (browse !== undefined) {
    items.push({ value: $r('app.string.desktop_plugin_entry_browse'), icon: $r('app.media.dsh_plugin_pinwheel_outline'),
      action: browse });
  }
  items.push({ value: $r('app.string.desktop_plugin_entry_create'), icon: $r('app.media.dsh_reference_menu_plus'),
    action: create });
  return items;
}

export function desktopMenuOptions(placement: Placement): MenuOptions {
  if (deviceInfo.sdkApiVersion >= 26) {
    try {
      return { placement: placement, borderRadius: DESKTOP_MENU_RADIUS,
        systemMaterial: immersiveMaterialOf(uiMaterial.ImmersiveStyle.THICK, false) };
    } catch (_) {
      return { placement: placement, borderRadius: DESKTOP_MENU_RADIUS };
    }
  }
  return { placement: placement, borderRadius: DESKTOP_MENU_RADIUS };
}
