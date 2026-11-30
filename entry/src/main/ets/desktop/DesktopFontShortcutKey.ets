import { KeyCode } from '@kit.InputKit';
import type { DesktopShortcutKey } from './DesktopShortcuts';

/**
 * 桌面字号快捷键的唯一匹配来源。
 *
 * 固定组合（不可录制、不可被自定义占用）：
 *   Ctrl+= / Ctrl+Shift+= → 增大字号
 *   Ctrl+-                → 减小字号
 * 拒绝 Meta、Alt 以及 Shift+-（即 Ctrl+Shift+-）。
 */
export const DESKTOP_FONT_STEP_DOWN: number = -1;
export const DESKTOP_FONT_STEP_UP: number = 1;

export interface DesktopFontShortcutFixed {
  label: string;
  keys: string[];
}

export const DESKTOP_FONT_SHORTCUT_ROWS: DesktopFontShortcutFixed[] = [
  { label: '增大字号', keys: ['Ctrl', '='] },
  { label: '减小字号', keys: ['Ctrl', '-'] }
];

/** +1 增大、-1 减小、0 不匹配。纯函数，供工作区与终端复用。 */
export function desktopFontSizeStep(event: KeyEvent): number {
  if (event.metaKey === 1) { return 0; }
  if (event.getModifierKeyState?.(['Alt']) === true) { return 0; }
  if (event.getModifierKeyState?.(['Ctrl']) !== true) { return 0; }
  const shift: boolean = event.getModifierKeyState?.(['Shift']) === true;
  if (event.keyCode === KeyCode.KEYCODE_EQUALS) { return DESKTOP_FONT_STEP_UP; }
  if (event.keyCode === KeyCode.KEYCODE_MINUS && !shift) { return DESKTOP_FONT_STEP_DOWN; }
  return 0;
}

/** 录制/占用判断：该绑定是否属于字号固定键。固定键优先，自定义不得抢占。 */
export function desktopFontSizeReserved(key: DesktopShortcutKey): boolean {
  if (!key.ctrl || key.alt) { return false; }
  if (key.code === KeyCode.KEYCODE_EQUALS) { return true; }
  return key.code === KeyCode.KEYCODE_MINUS && !key.shift;
}
