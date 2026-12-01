import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { KeyCode } from '@kit.InputKit';
import { getArray, getBoolean, getField, getNumber, getString } from 'connection';
import { desktopFontSizeReserved } from './DesktopFontShortcutKey';

export enum DesktopShortcut {
  REFERENCE = 'shortcuts.open', NEW_SESSION = 'session.new', LEFT_SIDEBAR = 'sidebar.left.toggle',
  SEARCH = 'session.search', ADD_WORKSPACE = 'workspace.add', RENAME = 'session.rename', FORK = 'session.fork',
  ARCHIVE = 'session.archive', SETTINGS = 'settings.open', FILES = 'workspace.files',
  OPEN_LOCAL = 'workspace.openLocal',
  NEW_TERMINAL = 'terminal.new', TOGGLE_READ = 'session.toggleRead', RIGHT_SIDEBAR = 'sidebar.right.toggle',
  SPLIT_DOCK = 'pane.split', DOCK_FULLSCREEN = 'pane.fullscreen.toggle',
  CLOSE_DOCK_TAB = 'page.close', REFRESH_DOCK_PAGE = 'page.refresh', NEW_BROWSER = 'browser.new'
}

export interface DesktopShortcutKey {
  code: number;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  // 双主键的第二主键；缺省或 0 表示单主键。与 code 相同的值非法。
  secondCode?: number;
}

interface ShortcutDefinition {
  id: DesktopShortcut;
  label: string;
  alias: string;
  binding: DesktopShortcutKey;
}

export interface DesktopShortcutOverride {
  id: string;
  binding: DesktopShortcutKey;
}

export interface DesktopShortcutRow {
  id: DesktopShortcut;
  label: string;
  alias: string;
  binding: DesktopShortcutKey;
  modified: boolean;
  occupiedBy: string;
}

export interface DesktopShortcutSettings {
  overrides: DesktopShortcutOverride[];
  raw: string;
  problem: string;
}

export const EMPTY_DESKTOP_SHORTCUT: DesktopShortcutKey = { code: 0, ctrl: false, alt: false, shift: false };
const PREFS = 'dshm_desktop_shortcuts';
const BINDINGS = 'bindings_v1';
let saving: boolean = false;

function command(id: DesktopShortcut, label: string, alias: string, code: number,
  alt: boolean = false, shift: boolean = false): ShortcutDefinition {
  return { id: id, label: label, alias: alias, binding: { code: code, ctrl: true, alt: alt, shift: shift } };
}

const COMMANDS: ShortcutDefinition[] = [
  command(DesktopShortcut.REFERENCE, '快捷键速查', 'keyboard shortcuts', KeyCode.KEYCODE_SLASH),
  command(DesktopShortcut.NEW_SESSION, '新会话', 'new session chat', KeyCode.KEYCODE_N),
  command(DesktopShortcut.LEFT_SIDEBAR, '切换左侧栏', 'left sidebar', KeyCode.KEYCODE_B),
  command(DesktopShortcut.SEARCH, '搜索会话', 'search sessions', KeyCode.KEYCODE_K),
  command(DesktopShortcut.ADD_WORKSPACE, '添加工作区', 'add workspace open folder', KeyCode.KEYCODE_O),
  command(DesktopShortcut.OPEN_LOCAL, '在本地打开', 'open workspace locally', KeyCode.KEYCODE_O, true),
  command(DesktopShortcut.RENAME, '重命名会话', 'rename session', KeyCode.KEYCODE_G, true),
  command(DesktopShortcut.FORK, '分叉会话', 'fork session', KeyCode.KEYCODE_F, true),
  command(DesktopShortcut.ARCHIVE, '归档会话', 'archive session', KeyCode.KEYCODE_A, false, true),
  command(DesktopShortcut.SETTINGS, '打开设置', 'settings preferences', KeyCode.KEYCODE_COMMA),
  command(DesktopShortcut.RIGHT_SIDEBAR, '展开／收起右侧栏', 'right sidebar', KeyCode.KEYCODE_B, true),
  command(DesktopShortcut.FILES, '工作区文件', 'workspace files', KeyCode.KEYCODE_P),
  command(DesktopShortcut.NEW_TERMINAL, '新建终端', 'new terminal shell', KeyCode.KEYCODE_GRAVE),
  command(DesktopShortcut.NEW_BROWSER, '浏览器', 'browser new browser tab', KeyCode.KEYCODE_T),
  command(DesktopShortcut.SPLIT_DOCK, '向右分屏', 'split pane', KeyCode.KEYCODE_BACKSLASH),
  command(DesktopShortcut.DOCK_FULLSCREEN, '切换右侧栏全屏', 'fullscreen panel', KeyCode.KEYCODE_ENTER, true),
  command(DesktopShortcut.CLOSE_DOCK_TAB, '关闭标签页', 'close page tab', KeyCode.KEYCODE_W),
  command(DesktopShortcut.REFRESH_DOCK_PAGE, '刷新当前页面', 'refresh page reload', KeyCode.KEYCODE_R),
  command(DesktopShortcut.TOGGLE_READ, '切换会话已读状态', 'toggle read unread', KeyCode.KEYCODE_U, false, true)
];
const COMMAND_IDS = new Set<string>(COMMANDS.map((row: ShortcutDefinition): string => row.id));

const FUNCTIONS: FunctionKey[] = [FunctionKey.F1, FunctionKey.F2, FunctionKey.F3, FunctionKey.F4, FunctionKey.F5,
  FunctionKey.F6, FunctionKey.F7, FunctionKey.F8, FunctionKey.F9, FunctionKey.F10, FunctionKey.F11, FunctionKey.F12];
const SYMBOLS = new Map<number, string>([
  [KeyCode.KEYCODE_SLASH, '/'], [KeyCode.KEYCODE_COMMA, ','], [KeyCode.KEYCODE_PERIOD, '.'],
  [KeyCode.KEYCODE_GRAVE, '`'], [KeyCode.KEYCODE_MINUS, '-'], [KeyCode.KEYCODE_EQUALS, '='],
  [KeyCode.KEYCODE_LEFT_BRACKET, '['], [KeyCode.KEYCODE_RIGHT_BRACKET, ']'], [KeyCode.KEYCODE_BACKSLASH, '\\'],
  [KeyCode.KEYCODE_SEMICOLON, ';'], [KeyCode.KEYCODE_APOSTROPHE, "'"]
]);

function keyLabel(code: number): string {
  if (code === KeyCode.KEYCODE_ENTER) { return 'Enter'; }
  if (code >= KeyCode.KEYCODE_A && code <= KeyCode.KEYCODE_Z) {
    return String.fromCharCode(65 + code - KeyCode.KEYCODE_A);
  }
  if (code >= KeyCode.KEYCODE_0 && code <= KeyCode.KEYCODE_9) { return String(code - KeyCode.KEYCODE_0); }
  if (code >= KeyCode.KEYCODE_F1 && code <= KeyCode.KEYCODE_F12) { return `F${1 + code - KeyCode.KEYCODE_F1}`; }
  return SYMBOLS.get(code) ?? '';
}

export function desktopShortcutValue(key: DesktopShortcutKey): string | FunctionKey {
  return key.code >= KeyCode.KEYCODE_F1 && key.code <= KeyCode.KEYCODE_F12 ?
    FUNCTIONS[key.code - KeyCode.KEYCODE_F1] : keyLabel(key.code);
}

export function desktopShortcutModifiers(key: DesktopShortcutKey): ModifierKey[] {
  const result: ModifierKey[] = [];
  if (key.ctrl) { result.push(ModifierKey.CTRL); }
  if (key.alt) { result.push(ModifierKey.ALT); }
  if (key.shift) { result.push(ModifierKey.SHIFT); }
  return result;
}

export function desktopShortcutLabels(key: DesktopShortcutKey): string[] {
  const main = keyLabel(key.code);
  if (!main) { return []; }
  const labels: string[] = [...(key.ctrl ? ['Ctrl'] : []), ...(key.alt ? ['Alt'] : []),
    ...(key.shift ? ['Shift'] : []), main];
  const second: number | undefined = key.secondCode;
  if (desktopShortcutIsChord(key) && second !== undefined) {
    const extra = keyLabel(second);
    if (extra) { labels.push(extra); }
  }
  return labels;
}

export function desktopShortcutIsDockCommand(id: DesktopShortcut): boolean {
  return id === DesktopShortcut.NEW_BROWSER || id === DesktopShortcut.SPLIT_DOCK ||
    id === DesktopShortcut.CLOSE_DOCK_TAB || id === DesktopShortcut.DOCK_FULLSCREEN ||
    id === DesktopShortcut.REFRESH_DOCK_PAGE;
}

export function desktopShortcutFromEvent(event: KeyEvent): DesktopShortcutKey {
  return { code: event.keyCode, ctrl: event.getModifierKeyState?.(['Ctrl']) === true,
    alt: event.getModifierKeyState?.(['Alt']) === true, shift: event.getModifierKeyState?.(['Shift']) === true };
}

/** 是否为真正的双主键：第二主键存在、非 0 且与第一主键不同。 */
export function desktopShortcutIsChord(key: DesktopShortcutKey): boolean {
  const second: number | undefined = key.secondCode;
  return second !== undefined && second !== 0 && second !== key.code;
}

/**
 * 规范化：双主键按码值升序排序，缺省/0/与 code 相同的第二主键被丢弃。
 * 单主键原样返回，保证既有单键路径不受影响。
 */
export function desktopShortcutNormalize(key: DesktopShortcutKey): DesktopShortcutKey {
  const second: number | undefined = key.secondCode;
  if (second === undefined) { return key; }
  if (second === 0 || second === key.code) {
    return { code: key.code, ctrl: key.ctrl, alt: key.alt, shift: key.shift };
  }
  if (key.code <= second) {
    return { code: key.code, ctrl: key.ctrl, alt: key.alt, shift: key.shift, secondCode: second };
  }
  return { code: second, ctrl: key.ctrl, alt: key.alt, shift: key.shift, secondCode: key.code };
}

/** 规范化后参与比较的主键集合（0 表示未设置，不参与）。 */
function desktopShortcutCodes(key: DesktopShortcutKey): number[] {
  const normalized: DesktopShortcutKey = desktopShortcutNormalize(key);
  const codes: number[] = [];
  if (normalized.code !== 0) { codes.push(normalized.code); }
  const second: number | undefined = normalized.secondCode;
  if (second !== undefined && second !== 0) { codes.push(second); }
  return codes;
}

/**
 * 占用判断：修饰键必须完全一致。
 * 单键 vs 单键看主键是否相同；单键 vs 双键看双键是否包含该主键；
 * 双键 vs 双键只有两个主键集合相同时才算重叠（共享一个主键不算）。
 */
export function desktopShortcutOverlaps(left: DesktopShortcutKey, right: DesktopShortcutKey): boolean {
  if (left.ctrl !== right.ctrl || left.alt !== right.alt || left.shift !== right.shift) { return false; }
  const leftCodes: number[] = desktopShortcutCodes(left);
  const rightCodes: number[] = desktopShortcutCodes(right);
  if (leftCodes.length === 0 || rightCodes.length === 0) { return false; }
  if (leftCodes.length === 1 && rightCodes.length === 1) { return leftCodes[0] === rightCodes[0]; }
  if (leftCodes.length === 2 && rightCodes.length === 2) {
    return leftCodes[0] === rightCodes[0] && leftCodes[1] === rightCodes[1];
  }
  const single: number[] = leftCodes.length === 1 ? leftCodes : rightCodes;
  const pair: number[] = leftCodes.length === 2 ? leftCodes : rightCodes;
  return pair.includes(single[0]);
}

/** 严格相等（修饰键与主键都要一致），但双主键反序视为相等。 */
export function desktopShortcutEqual(left: DesktopShortcutKey, right: DesktopShortcutKey): boolean {
  const a: DesktopShortcutKey = desktopShortcutNormalize(left);
  const b: DesktopShortcutKey = desktopShortcutNormalize(right);
  return a.code === b.code && (a.secondCode ?? 0) === (b.secondCode ?? 0) &&
    a.ctrl === b.ctrl && a.alt === b.alt && a.shift === b.shift;
}

/** 单个主键是否命中系统或文本编辑保留组合（修饰键由调用方统一判定）。 */
function desktopShortcutReserved(key: DesktopShortcutKey, code: number): boolean {
  return (key.ctrl && !key.alt && ((!key.shift && (code === KeyCode.KEYCODE_A || code === KeyCode.KEYCODE_ENTER)) ||
    [KeyCode.KEYCODE_C, KeyCode.KEYCODE_V, KeyCode.KEYCODE_X, KeyCode.KEYCODE_Z, KeyCode.KEYCODE_Y,
      KeyCode.KEYCODE_Q].includes(code))) ||
    (key.alt && !key.ctrl && [KeyCode.KEYCODE_F4, KeyCode.KEYCODE_F2].includes(code));
}

export function desktopShortcutIssue(key: DesktopShortcutKey): string {
  if (!key.ctrl && !key.alt) { return '请同时按下 Ctrl 或 Alt 修饰键。'; }
  const second: number | undefined = key.secondCode;
  const chord: boolean = second !== undefined && second !== 0;
  if (chord && second === key.code) { return '两个主键不能相同。'; }
  // 保留键规则对双主键的两个成员都生效。
  if (desktopShortcutReserved(key, key.code) || (chord && second !== undefined && desktopShortcutReserved(key, second))) {
    return '此组合由系统或文本编辑操作保留。';
  }
  if (!keyLabel(key.code)) { return '暂不支持这个按键。'; }
  if (chord && second !== undefined && !keyLabel(second)) { return '暂不支持这个按键。'; }
  return '';
}

export function desktopShortcutRows(overrides: DesktopShortcutOverride[]): DesktopShortcutRow[] {
  return COMMANDS.map((definition: ShortcutDefinition): DesktopShortcutRow => {
    const changed = overrides.find((row: DesktopShortcutOverride): boolean => row.id === definition.id);
    const binding = changed?.binding ?? definition.binding;
    const occupied = binding.code ? overrides.find((item: DesktopShortcutOverride): boolean =>
      item.id !== definition.id && COMMAND_IDS.has(item.id) && desktopShortcutOverlaps(item.binding, binding)) : undefined;
    const owner = COMMANDS.find((row: ShortcutDefinition): boolean => row.id === occupied?.id);
    // 字号固定键优先：任何落在 Ctrl+= / Ctrl+Shift+= / Ctrl+- 的自定义都视为被占用，隐藏其 keyboardShortcut。
    const reserved = binding.code !== 0 && desktopFontSizeReserved(binding);
    return { id: definition.id, label: definition.label, alias: definition.alias, binding: binding,
      modified: changed !== undefined, occupiedBy: reserved ? '桌面字号' : (owner?.label ?? '') };
  });
}

function parseShortcuts(raw: string): DesktopShortcutOverride[] {
  const document: Object = JSON.parse(raw);
  const values = getArray(document, 'overrides');
  const version: number | undefined = getNumber(document, 'version');
  // 只接受 v1（旧格式）与 v2（可带 secondCode），其余版本一律拒绝。
  if ((version !== 1 && version !== 2) || values === undefined) { throw new Error('Invalid shortcut document'); }
  const result: DesktopShortcutOverride[] = [];
  const ids = new Set<string>();
  for (const value of values) {
    const id = getString(value, 'id');
    const code = getNumber(value, 'code');
    const ctrl = getBoolean(value, 'ctrl');
    const alt = getBoolean(value, 'alt');
    const shift = getBoolean(value, 'shift');
    if (!id || ids.has(id) || code === undefined || !Number.isInteger(code) ||
      ctrl === undefined || alt === undefined || shift === undefined) { throw new Error('Invalid shortcut entry'); }
    // 用 getField 区分「字段缺失」与「字段类型非法」：v1 不得出现 secondCode。
    const secondField: Object | undefined = getField(value, 'secondCode');
    let second: number | undefined = undefined;
    if (secondField !== undefined) {
      const parsed: number | undefined = getNumber(value, 'secondCode');
      if (version !== 2 || parsed === undefined || !Number.isInteger(parsed) || parsed === 0 ||
        parsed === code || code === 0) { throw new Error('Invalid shortcut entry'); }
      second = parsed;
    }
    const binding: DesktopShortcutKey = second === undefined ?
      { code: code, ctrl: ctrl, alt: alt, shift: shift } :
      { code: code, ctrl: ctrl, alt: alt, shift: shift, secondCode: second };
    if (code !== 0 && desktopShortcutIssue(binding) !== '') { throw new Error('Invalid shortcut key'); }
    ids.add(id);
    result.push({ id: id, binding: desktopShortcutNormalize(binding) });
  }
  return result;
}

function store(context: common.Context): preferences.Preferences {
  return preferences.getPreferencesSync(context, { name: PREFS });
}

export function readDesktopShortcuts(context: common.Context | undefined): DesktopShortcutSettings {
  try {
    if (context === undefined) { throw new Error('Missing shortcut preferences'); }
    const raw = store(context).getSync(BINDINGS, '');
    if (typeof raw !== 'string') { throw new Error('Invalid shortcut preferences'); }
    return { overrides: raw ? parseShortcuts(raw) : [], raw: raw, problem: '' };
  } catch (_) {
    return { overrides: [], raw: '', problem: '无法读取快捷键配置，当前使用默认键位。' };
  }
}

interface StoredShortcut {
  id: string;
  code: number;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  secondCode?: number;
}

interface StoredShortcuts {
  version: number;
  overrides: StoredShortcut[];
}

/**
 * 条目落盘：只有整个文档含真双键时才写 secondCode，否则保持旧的 v1 单键字段集。
 * 双主键在这里规范化为升序，保证同一组合只有一种持久化形态。
 */
function storedShortcut(entry: DesktopShortcutOverride, chordDocument: boolean): StoredShortcut {
  const binding: DesktopShortcutKey = desktopShortcutNormalize(entry.binding);
  const second: number | undefined = binding.secondCode;
  if (chordDocument && second !== undefined && second !== 0) {
    return { id: entry.id, code: binding.code, ctrl: binding.ctrl, alt: binding.alt, shift: binding.shift,
      secondCode: second };
  }
  return { id: entry.id, code: binding.code, ctrl: binding.ctrl, alt: binding.alt, shift: binding.shift };
}

export enum DesktopShortcutSaveStatus { SAVED, STALE, FAILED }

export interface DesktopShortcutSaveResult {
  status: DesktopShortcutSaveStatus;
  problem: string;
}

export async function saveDesktopShortcuts(context: common.Context | undefined, previous: DesktopShortcutSettings,
  overrides: DesktopShortcutOverride[]): Promise<DesktopShortcutSaveResult> {
  if (context === undefined || previous.problem) {
    return { status: DesktopShortcutSaveStatus.FAILED, problem: '快捷键尚未准备好，请稍后重试。' };
  }
  if (saving) {
    return { status: DesktopShortcutSaveStatus.FAILED, problem: '快捷键配置正在保存，请稍后重试。' };
  }
  const chordDocument: boolean =
    overrides.some((entry: DesktopShortcutOverride): boolean => desktopShortcutIsChord(entry.binding));
  const data: StoredShortcuts = { version: chordDocument ? 2 : 1,
    overrides: overrides.map((entry: DesktopShortcutOverride): StoredShortcut => storedShortcut(entry, chordDocument)) };
  saving = true;
  try {
    const prefs = store(context);
    if (prefs.getSync(BINDINGS, '') !== previous.raw) { return { status: DesktopShortcutSaveStatus.STALE, problem: '' }; }
    try {
      await prefs.put(BINDINGS, JSON.stringify(data));
      await prefs.flush();
    } catch (_) {
      prefs.putSync(BINDINGS, previous.raw);
      return { status: DesktopShortcutSaveStatus.FAILED, problem: '保存失败。原快捷键已保留，请重试。' };
    }
    return { status: DesktopShortcutSaveStatus.SAVED, problem: '' };
  } catch (_) {
    return { status: DesktopShortcutSaveStatus.FAILED, problem: '无法保存快捷键配置，请重试。' };
  } finally {
    saving = false;
  }
}
