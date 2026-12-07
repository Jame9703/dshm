/**
 * 桌面壳外观（深浅色）的唯一共享通道。
 *
 * 【为什么需要这份文件】
 *  桌面工作台的配色有两个来源：
 *   1. `desktopThemeFrom()` 解析出的 `appearance`（Host `ui-theme.preference`），
 *      它决定 `WithTheme` 与各画布组件取哪一档色板；
 *   2. 应用级 `setColorMode()`，它决定 `$r('app.color.*')`（base / dark 限定词）
 *      与系统弹窗（AlertDialog / 菜单 / 弹窗材质）读哪一档资源。
 *  过去只同步了第 1 条：Host 里选“浅色”时工作台的重绘是浅色，但应用仍停在
 *  系统色（常见是深色），于是 `app.color.*` 与系统弹窗还是深色 —— 真机表现为
 *  “浅色模式下弹窗、面板颜色不对”。这里把两条合成一条：外观一变，先 publish，
 *  再 apply 到 `setColorMode`。
 *
 * 【为什么用订阅表而不是 AppStorage 监听】
 *  `DesktopWorkspace` 的 `appearance` 是 `@State`，改它本身就会重绘整页；
 *  再挂一个 `@StorageProp` 只会多一条重绘入口。订阅表是纯 JS 回调，页面只
 *  收到一次显式通知，不参与 ArkUI 的状态观察。
 *  Markdown 渲染器/推理标题仍走 `AppStorage('dshAppearanceMode')`，所以
 *  publish 里依然要写这个键。
 */

import { common } from '@kit.AbilityKit';
import { image } from '@kit.ImageKit';
import { applyThemeMode, themeModeOf } from 'platform';
import { desktopAppearance } from './DesktopTheme';

/** 应用级外观共享键：Markdown 公式、推理头等子组件订阅它。 */
export const DESKTOP_APPEARANCE_KEY: string = 'dshAppearanceMode';

/**
 * 外观变化回调。
 *
 * `snapshot` 只有“在设置面板里点外观”这一条路会给：面板是 bindSheet，
 * 它盖住主页面且主页面在面板打开期间不重绘，主页面自己的窗口快照被面板
 * 挡住、看不见；只有面板自己的截图能让这次切换有过渡动画。
 */
export type DesktopAppearanceListener = (appearance: string, snapshot?: image.PixelMap) => void;

const listeners: DesktopAppearanceListener[] = [];

/** 订阅外观变化；返回取消订阅函数（页面销毁时必须调用）。 */
export function subscribeDesktopAppearance(listener: DesktopAppearanceListener): () => void {
  if (listeners.indexOf(listener) < 0) {
    listeners.push(listener);
  }
  return (): void => {
    const at: number = listeners.indexOf(listener);
    if (at >= 0) {
      listeners.splice(at, 1);
    }
  };
}

/**
 * 发布外观（`light` / `dark` / `system`，未知值收敛到 `system`）。
 *
 * 只写变化的 AppStorage 键，避免 Host 每次设置回包都触发公式重排；
 * 订阅者每次都会收到回调，由订阅方自己判重。
 */
export function publishDesktopAppearance(raw: string, snapshot?: image.PixelMap): void {
  const value: string = desktopAppearance(raw);
  const current: string | undefined = AppStorage.get<string>(DESKTOP_APPEARANCE_KEY);
  if (current !== value) {
    AppStorage.setOrCreate<string>(DESKTOP_APPEARANCE_KEY, value);
  }
  const listenersSnapshot: DesktopAppearanceListener[] = listeners.slice();
  for (let index = 0; index < listenersSnapshot.length; index++) {
    listenersSnapshot[index](value, snapshot);
  }
}

/**
 * 把外观真正应用到应用级颜色模式。
 *
 * `system` → `COLOR_MODE_NOT_SET`（继续跟随系统，系统切换仍会回调）；
 * `light` / `dark` → 固定色模式，系统立即切换时不再漂移。
 */
export function applyDesktopColorMode(context: common.UIAbilityContext, raw: string): boolean {
  return applyThemeMode(context, themeModeOf(desktopAppearance(raw)));
}
