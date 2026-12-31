#!/usr/bin/env node
/**
 * 门禁：Composer 预设选择器对齐随包 WebUI AgentPresetSeat（2026-12-16 第 4 轮，a11y 审计 #7）。
 *
 * 真源：`dist/core/work/dsh-core-0.3.0-rc.4+dshm.51/node_modules/@deepseek-ai/`
 * `dsh-client-ui-agent-preset/src/client/AgentPresetSeat.module.css`
 *   - `.menuAnchor:13-16`：min-width 54；`.seat:18-35`：gap 4、max-width min(100%,240px)、
 *     min-height 28、padding 0 8、border-radius radius-sm(8)、color label-primary、13/20、weight 500；
 *   - `.seat[aria-expanded='true']:37-39` 与 `@media(hover:hover) .seat:not(:disabled):hover:41-45`
 *     背景 interactive-bg-hover（原生镜像 `desktop_surface_hover`）；
 *   - `.seat:disabled:47-50` color label-quaternary（随包 design-platform.css 未定义该变量，局部落回
 *     继承；原生取既有弱化档 `desktop_surface_label_tertiary`）；
 *   - `.chevron:119-122` color label-caption（原生镜像 `desktop_surface_label_caption`）。
 *   - 图标尺寸：`PresetPicker.tsx:139-141` 两个图标不传 size，取 `dsh-client-ui-primitives/src/client/icons/artwork.ts`
 *     默认 `agent-preset-outline` 16、`chevron-down-outline` 14（原生 Caption 图标 16×16、chevron 14×14）。
 * 交互/无障碍/协议不回退：focusOnTouch(false)、accessibilityGroup/Selected/Text、
 * bindPopup + desktopMenuOptions(Placement.BottomLeft) 沉浸材质入口
 * （PresetPicker.tsx:104 <Menu> 不传 compact → MenuSurface 默认 --dsw-radius-lg 16 外框）、
 * agentPresets/select 写回。
 *
 * 用法：
 *   node tools/check-agent-preset-picker.mjs
 *   node tools/check-agent-preset-picker.mjs --self-test
 *
 * 退出码：0 通过；1 判红；3 自检变异体没判红或变异锚点未命中。
 */
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PICKER = 'entry/src/main/ets/desktop/DesktopAgentPresetPicker.ets';
const TOKENS = 'entry/src/main/ets/desktop/DesktopSurfaceTokens.ets';

/** 从 `text` 中找所有 `name(` 的调用实参（支持嵌套括号与字符串）。 */
function callArgs(text, name) {
  const out = [];
  let from = 0;
  for (;;) {
    const at = text.indexOf(`${name}(`, from);
    if (at < 0) break;
    const open = at + name.length;
    let depth = 0;
    let end = -1;
    for (let j = open; j < text.length; j++) {
      const c = text[j];
      if (c === "'" || c === '"') {
        const q = c; j++;
        while (j < text.length && text[j] !== q) { if (text[j] === '\\') j++; j++; }
        continue;
      }
      if (c === '(') depth++;
      else if (c === ')') { depth--; if (depth === 0) { end = j; break; } }
    }
    if (end < 0) break;
    out.push(text.slice(open + 1, end));
    from = end + 1;
  }
  return out;
}

function callArg(text, name) {
  const args = callArgs(text, name);
  return args.length ? args[0] : '';
}

/** 触发器 Button 的整条属性链（从 `Button({` 到 `.bindMenu(...)` 行尾）。 */
function triggerChain(src) {
  const keyAt = src.indexOf(".key('desktopAgentPresetPicker')");
  if (keyAt < 0) return '';
  const start = src.lastIndexOf('Button({', keyAt);
  if (start < 0) return '';
  let bindAt = src.indexOf('.bindMenu(', keyAt);
  if (bindAt < 0) bindAt = src.indexOf('.bindPopup(', keyAt);
  if (bindAt < 0) return src.slice(start);
  const lineEnd = src.indexOf('\n', bindAt);
  return src.slice(start, lineEnd < 0 ? src.length : lineEnd);
}

/** @Builder Caption 段（从 `@Builder` 到 `build()`）。 */
function captionSection(src) {
  const a = src.indexOf('private Caption(');
  if (a < 0) return '';
  const start = src.lastIndexOf('@Builder', a);
  const b = src.indexOf('build()', a);
  return src.slice(start < 0 ? a : start, b < 0 ? src.length : b);
}

function presetMenuSection(src) {
  const a = src.indexOf('private PresetPanel()');
  if (a < 0) return '';
  const b = src.indexOf('private Caption(', a);
  return src.slice(a, b < 0 ? src.length : b);
}

function selectSection(src) {
  const a = src.indexOf('private async select(');
  if (a < 0) return '';
  const b = src.indexOf('@Builder', a);
  return src.slice(a, b < 0 ? src.length : b);
}

function blockOf(src, signature) {
  const a = src.indexOf(signature);
  if (a < 0) return '';
  const open = src.indexOf('{', a);
  if (open < 0) return '';
  let depth = 0;
  for (let j = open; j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}') { depth--; if (depth === 0) return src.slice(open + 1, j); }
  }
  return '';
}

export function judge(texts) {
  const problems = [];
  const missing = [];
  const req = (ok, msg) => { if (!ok) problems.push(`✗ ${msg}`); };

  const src = texts[PICKER];
  if (typeof src !== 'string') {
    problems.push(`✗ 文件缺失：${PICKER}`);
    return problems;
  }
  const tokensSrc = texts[TOKENS];
  if (typeof tokensSrc !== 'string') {
    problems.push(`✗ 文件缺失：${TOKENS}`);
  }

  const chain = triggerChain(src);
  const caption = captionSection(src);
  const menu = presetMenuSection(src);
  req(menu.includes('Scroll(this.menuScroller) {') && menu.includes('.scrollBar(BarState.Auto)'), '长名单必须可滚动');
  req(src.includes('request !== this.rosterVersion ||') && src.includes('this.rosterVersion++;'), '名单迟到回调必须失效');
  const select = selectSection(src);
  const colorFn = blockOf(src, 'private captionColor(');
  const disabledFn = blockOf(src, 'private pickerDisabled(');

  // ── 度量 / 几何 ──────────────────────────────────────────────
  req(typeof tokensSrc === 'string' && /export const DESKTOP_TYPE_SMALL_LINE: number = 20;/.test(tokensSrc),
    'DesktopSurfaceTokens：缺少 DESKTOP_TYPE_SMALL_LINE = 20（标题 14/20 行高档）');
  req(typeof tokensSrc === 'string' && /export const DESKTOP_TYPE_BADGE_LINE: number = 18;/.test(tokensSrc),
    'DesktopSurfaceTokens：缺少 DESKTOP_TYPE_BADGE_LINE = 18（描述 13/18 行高档）');
  req(/import \{[^}]*DESKTOP_TYPE_BADGE_LINE[^}]*DESKTOP_TYPE_SMALL_LINE[^}]*\} from '\.\/DesktopSurfaceTokens';/.test(src),
    '未从 ./DesktopSurfaceTokens 引入 DESKTOP_TYPE_BADGE_LINE / DESKTOP_TYPE_SMALL_LINE');
  req(/\.fontSize\(Fs\.COMPACT\)/.test(caption), '主文字字号应使用 Fs.COMPACT（13）');
  req(/\.lineHeight\(DESKTOP_TYPE_SMALL_LINE\)/.test(caption),
    '主文字缺少行高 20（lineHeight(DESKTOP_TYPE_SMALL_LINE)）');
  req(/\.fontWeight\(FontWeight\.Medium\)/.test(caption), '主文字字重应为 500（FontWeight.Medium）');
  req(/\.maxLines\(1\)/.test(caption) && /\.textOverflow\(\{ overflow: TextOverflow\.Ellipsis \}\)/.test(caption) &&
    /\.flexShrink\(1\)/.test(caption), '主文字缺少 maxLines(1)+Ellipsis+flexShrink(1) 截断链');
  req(/Button\(\{ type: ButtonType\.Normal, buttonStyle: ButtonStyleMode\.TEXTUAL \}\)/.test(chain),
    '触发器需保留 ButtonType.Normal + ButtonStyleMode.TEXTUAL');
  const keyCount = (src.match(/\.key\('desktopAgentPresetPicker'\)/g) || []).length;
  req(keyCount === 1, `触发器 key('desktopAgentPresetPicker') 出现 ${keyCount} 次，期望 1 次`);
  req(/\.height\(28\)/.test(chain), '触发器高度应为 28');
  req(/\.padding\(\{\s*left:\s*8\s*,\s*right:\s*8\s*\}\)/.test(chain), '触发器左右内边距应为 8');
  req(/\.borderRadius\(Radius\.S\)/.test(chain), '触发器圆角应为 Radius.S（radius-sm 8）');
  const csArgs = callArgs(chain, '.constraintSize');
  const csBody = csArgs.length ? csArgs[csArgs.length - 1] : '';
  req(/\bminWidth:\s*54\b/.test(csBody) && /\bmaxWidth:\s*240\b/.test(csBody),
    '触发器约束应为 constraintSize({ minWidth: 54, maxWidth: 240 })（54 下限 / 240 上限）');
  req(/Row\(\{ space: 4 \}\)\s*\{\s*this\.Caption\(\{ disabled: this\.pickerDisabled\(\) \}\)/.test(chain),
    '触发器 Row gap 应为 4 且 Caption 传入禁用态');
  const chevAt = chain.indexOf('dsh_queue_chevron_down_outline');
  const chev = chevAt < 0 ? '' : chain.slice(chevAt, chevAt + 260);
  req(/\.width\(14\)\.height\(14\)/.test(chev), 'chevron 尺寸应为 14×14');
  req(/\.colorFilter\(\$r\('app\.color\.desktop_surface_label_caption'\)\)/.test(chev),
    'chevron 需使用 label-caption（desktop_surface_label_caption）');
  const iconAt = caption.indexOf('dsh_agent_preset_outline');
  const icon = iconAt < 0 ? '' : caption.slice(iconAt, iconAt + 160);
  req(/\.width\(16\)\.height\(16\)/.test(icon), '预设图标尺寸应为 16×16（artwork.ts agent-preset-outline default 16）');

  // ── 状态 / 颜色 ──────────────────────────────────────────────
  req(/@State private hovered: boolean = false;/.test(src),
    '缺少 hovered 状态（@State private hovered: boolean = false）');
  req(/\.onHover\(\(hovered: boolean\): void => \{ this\.hovered = hovered && !this\.pickerDisabled\(\); \}\)/.test(chain),
    'onHover 受控状态缺失（应为 hovered && !pickerDisabled()）');
  const bg = callArg(chain, '.backgroundColor');
  req(/desktop_surface_hover/.test(bg), '触发器缺少 hover/open 背景 desktop_surface_hover');
  req(/Color\.Transparent/.test(bg), '触发器背景需以 Color.Transparent 兜底');
  req(/this\.open/.test(bg), '触发器背景需包含展开态（this.open）');
  req(/this\.hovered/.test(bg), '触发器背景需包含悬停态（this.hovered）');
  req(/\.hoverEffect\(HoverEffect\.None\)/.test(chain),
    '触发器需关闭系统 hover 叠加（hoverEffect(HoverEffect.None)）');
  req(!/HoverEffect\.Auto/.test(src), '触发器不得回退到 HoverEffect.Auto');
  req(/desktop_surface_label_primary/.test(colorFn), '主文字色应为 label-primary（desktop_surface_label_primary）');
  req(/disabled \? \$r\('app\.color\.desktop_surface_label_tertiary'\)/.test(colorFn),
    '禁用色应为弱化档（desktop_surface_label_tertiary）');
  req(!/sys\.color\.font_secondary/.test(src), '不得回退到 sys.color.font_secondary');
  req(/\.fontColor\(this\.captionColor\(\$\$\.disabled\)\)/.test(caption),
    '主文字需按禁用态取色（fontColor(this.captionColor($$.disabled))）');
  req(/return this\.busy \|\| this\.available\(\)\.length === 0;/.test(disabledFn),
    '禁用态判定应为 pickerDisabled()：busy 或无可选项');
  req(/\.enabled\(!this\.pickerDisabled\(\)\)/.test(chain), 'enabled 应绑定 !pickerDisabled()');
  req(/this\.busy = true;\s*this\.hovered = false;/.test(select),
    'select 忙时应清 hover 状态（this.busy = true; this.hovered = false）');

  // ── 不回退：focus / 无障碍 / 菜单 / 写回协议 ────────────────
  req(/\.focusOnTouch\(false\)\.focusBox\(desktopFocusBox\(\)\)/.test(chain),
    '需保留 focusOnTouch(false) 并接入共享 focusBox(desktopFocusBox())（focus.css:2-13）');
  req(/import \{ desktopFocusBox \} from '\.\/DesktopFocus';/.test(src),
    '未导入共享 desktopFocusBox（DesktopFocus）');
  req(/\.key\('desktopAgentPreset-' \+ choice\.id\)/.test(menu) && /\.focusable\(true\)\.focusBox\(desktopFocusBox\(\)\)\.focusOnTouch\(false\)/.test(menu),
    '预设菜单行缺少键盘焦点环或 key（focus.css:2-13）');
  req(/\.accessibilityGroup\(true\)/.test(chain), '需保留 accessibilityGroup(true)');
  req(/\.accessibilitySelected\(this\.open\)/.test(chain), '需保留 accessibilitySelected(this.open)');
  req(/\.accessibilityText\(\$r\('app\.string\.desktop_a11y_agent_preset_picker'\)\)/.test(chain),
    '需保留 accessibilityText(desktop_a11y_agent_preset_picker)');
  req(/this\.open = !this\.open;\s*if \(this\.open\) \{ this\.load\(\); \}/.test(chain),
    'onClick 需切换展开并在打开时 load()');
  req(/\.bindPopup\(this\.open, this\.menuOptions\(\)\)/.test(chain),
    '需保留 bindPopup(this.open, this.menuOptions())');
  req(/builder: \(\): void => \{ this\.PresetPanel\(\); \}/.test(src),
    '浮层 builder 需渲染 PresetPanel');
  req(menu.includes('.id(this.presetFocusId(choice.id))') &&
    menu.includes('.accessibilitySelected(this.currentId() === choice.id)') &&
    menu.includes('.onKeyPreIme((event: KeyEvent): boolean => this.menuKey(event, choice.id))') &&
    menu.includes('.onKeyPreIme((event: KeyEvent): boolean => this.menuKey(event))') &&
    chain.includes('.id(this.presetFocusId())') &&
    chain.includes('.onKeyPreIme((event: KeyEvent): boolean => this.menuKey(event))'),
    '预设行选中态与键盘导航入口缺失');
  req(blockOf(src, 'onStateChange:').includes('this.closeMenu();'),
    '浮层关闭时需 closeMenu（onStateChange）');
  req(/Column\(\{ space: 4 \}\)[\s\S]*?ForEach\(this\.available\(\)/.test(menu),
    '预设面板应为纵向卡片列表（Column space 4 + ForEach）');
  req(/Text\(desktopAgentPresetName\(choice\.id, choice\.name\)\)\s*\n\s*\.fontSize\(Fs\.SECONDARY\)\.lineHeight\(DESKTOP_TYPE_SMALL_LINE\)/.test(menu),
    '预设标题应为 14/20（Fs.SECONDARY + DESKTOP_TYPE_SMALL_LINE，白）');
  req(/Text\(displayDescription\(choice\)\)\s*\n\s*\.fontSize\(Fs\.COMPACT\)\.lineHeight\(DESKTOP_TYPE_BADGE_LINE\)/.test(menu),
    '预设描述应为 13/18（Fs.COMPACT + DESKTOP_TYPE_BADGE_LINE，灰）');
  req(/this\.currentId\(\) === choice\.id[\s\S]*?Image\(\$r\('app\.media\.dsh_dock_check'\)\)\.width\(14\)\.height\(14\)/.test(menu),
    '选中项需有 14×14 尾部勾');
  req(/\.padding\(\{ left: 16, right: 16, top: 12, bottom: 12 \}\)/.test(menu), '项内边距应为 16/12');
  req(/\.borderRadius\(Radius\.M\)/.test(menu), '每项应为圆角卡片（Radius.M）');
  req(/Button\(\{ type: ButtonType\.Normal, buttonStyle: ButtonStyleMode\.TEXTUAL \}\)/.test(menu),
    '预设项需用 Button(type Normal, TEXTUAL) 包裹（与工作区下拉同款，按下色一致）');
  req(/\.backgroundColor\(this\.presetHoverId === choice\.id \? \$r\('app\.color\.desktop_surface_hover'\) : Color\.Transparent\)/.test(menu),
    '悬停项需浅灰圆角底（desktop_surface_hover，与工作区下拉一致）');
  req(menu.includes('if (hovering && this.open) { this.presetHoverId = choice.id; }') &&
    menu.includes("else if (this.presetHoverId === choice.id) { this.presetHoverId = ''; }"),
    '需用 presetHoverId 记录悬停项');


  req(/import \{ desktopMenuOptions \} from '\.\/DesktopMenuOptions';/.test(src),
    '未引入工作区下拉同款材质来源 desktopMenuOptions');
  req(/private readonly panelMaterial = desktopMenuOptions\(Placement\.BottomLeft\)\.systemMaterial;/.test(src),
    '面板材质应复用 desktopMenuOptions(Placement.BottomLeft).systemMaterial（与工作区下拉完全一致）');
  req(/systemMaterial: this\.panelMaterial,/.test(src), 'popup 需容器级 systemMaterial: this.panelMaterial（与工作区下拉一致，子窗内生效）');
  req(/popupColor: this\.panelMaterial === undefined \? \$r\('app\.color\.desktop_surface_menu_fill'\) : Color\.Transparent/.test(src), 'popupColor 需按材质有无用 menu_fill 兜底');
  req(/radius: Radius\.L/.test(src), 'popup 圆角应为 Radius.L（与工作区下拉一致）');
  req(/\.constraintSize\(\{ minHeight: 48 \}\)/.test(menu), '每项触控目标应 ≥48（constraintSize minHeight 48）');
  req(/\.hoverEffect\(HoverEffect\.None\)/.test(menu), '需关闭系统默认按压/悬停遮罩以保圆角（hoverEffect None）');
  req(/\.onClick\(\(\): void => \{ this\.select\(choice\); \}\)/.test(menu), '菜单项需保留 select 回调');
  req(/host\.call\('agentPresets\/select', \{ 'agentId': owner, 'agentPreset': choice\.id \}\)/.test(select),
    '需保留 agentPresets/select 写回协议');
  req(/if \(reply\.ok && typeof reply\.value === 'string' && reply\.value\) \{\s*this\.accepted = reply\.value;\s*\} else \{[\s\S]*?desktop_agent_preset_selection_failed/.test(select),
    '需保留写回成功 accepted 与失败 toast');
  req(/Row\(\{ space: 6 \}\) \{ this\.Caption\(\{ disabled: false \}\) \}\s*\.key\('desktopAgentPresetLabel'\)\.accessibilityGroup\(true\)/.test(src),
    '需保留只读标签分支（desktopAgentPresetLabel）');

  req(/interface DesktopAgentPresetChoice \{\s*id: string;\s*name\?: string;\s*description\?: string;\s*broken\?: string;\s*isDefault\?: boolean;\s*\}/.test(src),
    '候选需按原协议携带可选 broken?: string 与 isDefault?: boolean（默认预设兜底）');
  req(/rows\.push\(\{ id: id, name: getString\(item, 'name'\), description: getString\(item, 'description'\),\s*broken: getString\(item, 'broken'\), isDefault: getBoolean\(item, 'isDefault'\) \}\);/.test(src),
    'roster 需正常读取 host 的 broken 与 isDefault 字段');
  req(/return roster\?\.some\(\(preset: DesktopAgentPresetChoice\): boolean =>\s*preset\.id === 'cordis' && preset\.broken === undefined\);/.test(src),
    'Creator 可用性仅对 id=cordis 且 broken 未定义返回 true');
  // ── 令牌纪律 ────────────────────────────────────────────────
  req(!/\.fontSize\(\s*\d/.test(src), '不得出现裸字号字面量（应使用 Fs 令牌）');
  req(!/\.lineHeight\(\s*\d/.test(src), '不得出现裸行高字面量（应使用 DESKTOP_TYPE_SMALL_LINE）');
  req(!/\.borderRadius\(\s*\d/.test(src), '不得出现裸圆角字面量（应使用 Radius 令牌）');

  return problems;
}

function load() {
  const out = {};
  for (const rel of [PICKER, TOKENS]) {
    const abs = join(ROOT, rel);
    out[rel] = existsSync(abs) ? readFileSync(abs, 'utf8') : undefined;
  }
  return out;
}

// Exercise the real component methods with deferred Host replies, without starting a session.
async function replayPicker(src) {
  const from = src.indexOf('  aboutToAppear(): void');
  const until = src.indexOf('  private currentName()', from);
  const select = src.slice(src.indexOf('  private async select('), src.indexOf('  @Builder\n  private PresetPanel()'));
  const hover = src.match(/\.onHover\(\(hovering: boolean\): void => \{([\s\S]*?)\n\s*\}\)/);
  assert.ok(from > 0 && until > from && select && hover);
  const toggle = blockOf(triggerChain(src), '.onClick(');
  const code = stripTypeScriptTypes('class Picker {\n' + src.slice(from, until) +
    src.slice(src.indexOf('  private available()'), src.indexOf('  private captionColor(')) +
    src.slice(src.indexOf('  private menuOptions()'), src.indexOf('  private async select(')) +
    '\ntoggle() {' + toggle + '}\n' +
    select + '\nhover(choice, hovering) {' + hover[1] + '}\n}\nPicker');
  const reads = [];
  const KeyCode = Object.fromEntries(['TAB', 'ESCAPE', 'DPAD_DOWN', 'DPAD_UP', 'MOVE_HOME', 'MOVE_END']
    .map(key => ['KEYCODE_' + key, key]));
  const Picker = runInNewContext(code, {
    Edge: { Top: 'top', Bottom: 'bottom' }, KeyCode, KeyType: { Down: 'down' }, Placement: {}, Radius: {}, Color: {}, $r: id => id,
    readPresetRoster: () => new Promise(resolve => reads.push(resolve)),
    desktopPresetVisible: id => id !== 'hidden',
  });
  let resolveSelect;
  const a = { call: () => new Promise(resolve => { resolveSelect = resolve; }) };
  const p = Object.assign(new Picker(), { version: 0, rosterVersion: 0, sessionId: 'one',
    choices: [], editable: true, presetId: 'one', host: a });
  const first = { id: 'one' }, second = { id: 'two' };
  const edges = [];
  p.menuScroller = { scrollEdge: edge => edges.push(edge) };
  p.aboutToAppear();
  reads.shift()([first, second]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(p.choices.length, 2);
  p.open = true;
  p.hover(first, true);
  p.hover(second, true);
  p.hover(first, false);
  assert.equal(p.presetHoverId, 'two');
  // Menu.tsx (.51): Tab enters from the trigger and settles a focused row.
  const focus = [];
  p.getUniqueId = () => 31;
  p.menuSerial = 0;
  p.getUIContext = () => ({ getFocusController: () => ({ requestFocus: id => focus.push(id) }) });
  const key = (keyCode, row, modifier, type = 'down') => {
    let stopped = false;
    const handled = p.menuKey({ keyCode, type, metaKey: modifier === 'Meta' ? 1 : 0,
      getModifierKeyState: ([name]) => name === modifier, stopPropagation: () => { stopped = true; } }, row);
    assert.equal(stopped, handled);
    return handled;
  };
  // A hidden header and a visible hero can belong to the same session and Host.
  const sibling = Object.assign(new Picker(), p, { getUniqueId: () => 47 });
  assert.notEqual(sibling.presetFocusId(), p.presetFocusId());
  assert.notEqual(sibling.presetFocusId(first.id), p.presetFocusId(first.id));
  assert.notEqual(sibling.presetFocusId(first.id), sibling.presetFocusId());
  sibling.choices = Array.from({ length: 256 }, (_, i) => ({ id: 'long-' + i }));
  sibling.choices[0] = first;
  sibling.menuKey({ keyCode: 'MOVE_END', type: 'down', stopPropagation() {} }, first.id);
  assert.equal(focus.pop(), sibling.presetFocusId('long-255'));
  sibling.menuKey({ keyCode: 'DPAD_DOWN', type: 'down', stopPropagation() {} }, 'long-255');
  assert.equal(focus.pop(), sibling.presetFocusId(first.id));
  assert.deepEqual(edges, ['bottom', 'top']);
  const hide = options => options.onStateChange({ isVisible: false });
  const siblingPopup = sibling.menuOptions();
  sibling.host = { call: async (method, args) => {
    assert.equal(method, 'agentPresets/select');
    return { ok: true, value: args.agentPreset };
  } };
  await sibling.select(sibling.choices[255]);
  assert.equal(sibling.accepted, 'long-255');
  assert.equal(sibling.busy, false);
  hide(siblingPopup);
  assert.equal(focus.pop(), sibling.presetFocusId());
  assert.equal(p.open, true);
  const reopen = () => {
    p.toggle();
    reads.shift()(undefined);
    return p.menuOptions();
  };
  p.choices = [first, { id: 'hidden' }, second];
  for (const modifier of ['Ctrl', 'Alt', 'Meta']) assert.equal(key('TAB', 'two', modifier), false);
  assert.equal(key('TAB', 'two', undefined, 'up'), false);
  assert.equal(key('TAB', 'hidden'), false);
  assert.equal(key('ESCAPE', 'one', 'Shift'), false);
  assert.deepEqual(focus, []);
  for (const [code, row, target] of [['TAB', '', 'one'], ['DPAD_UP', '', 'two'],
    ['DPAD_UP', 'one', 'two'], ['DPAD_DOWN', 'two', 'one'], ['DPAD_DOWN', 'one', 'two'],
    ['MOVE_HOME', 'two', 'one'], ['MOVE_END', 'one', 'two']]) {
    assert.equal(key(code, row), true);
    assert.equal(focus.pop(), p.presetFocusId(target));
    assert.equal(p.presetHoverId, '');
  }
  const staleMenu = p.menuOptions();
  assert.equal(key('ESCAPE', 'two'), true);
  assert.equal(p.open, false);
  const currentMenu = reopen();
  hide(staleMenu);
  assert.equal(p.open, true);
  assert.deepEqual(focus, []);
  assert.equal(key('TAB', 'two', 'Shift'), true);
  hide(currentMenu);
  assert.equal(focus.pop(), p.presetFocusId());
  assert.equal(key('TAB'), false);
  hide(reopen()); // outside click
  assert.deepEqual(focus, []);
  const cancelled = reopen();
  key('ESCAPE');
  p.sessionChanged();
  hide(cancelled);
  assert.deepEqual(focus, []);
  const unchanged = reopen();
  key('TAB', 'one');
  hide(unchanged);
  assert.equal(focus.pop(), p.presetFocusId());
  assert.equal(resolveSelect, undefined);
  const changing = reopen();
  let pending;
  const invokeSelect = p.select.bind(p);
  p.select = row => (pending = invokeSelect(row));
  p.hover(second, true);
  assert.equal(key('TAB', 'two'), true);
  hide(changing);
  assert.deepEqual(focus, []);
  assert.equal(p.presetHoverId, '');
  assert.equal(p.busy, true);
  p.host = {};
  p.hostChanged();
  assert.equal(p.busy, false);
  assert.equal(p.choices.length, 0);
  p.host = a;
  p.hostChanged();
  const stale = reads.shift();
  reads.shift()([first]);
  stale([second]);
  resolveSelect({ ok: true, value: 'two' });
  await pending;
  assert.equal(p.accepted, '');
  assert.equal(p.choices[0].id, 'one');
  // 同一宿主的旧请求不能覆盖刚收到的新名单。
  const early = p.load(), late = p.load();
  const oldReply = reads.shift();
  reads.shift()([second]);
  await late;
  oldReply([first]);
  await early;
  assert.equal(p.choices[0].id, 'two');
  p.open = true;
  const refresh = p.load();
  reads.shift()([]);
  await refresh;
  assert.equal(p.open, false);
  p.open = true;
  await p.select(second);
  assert.equal(p.busy, false, 'removed choices cannot be submitted');
  const last = p.load();
  p.aboutToDisappear();
  reads.shift()([second]);
  await last;
  assert.equal(p.choices.length, 0);
}

const texts = load();
await replayPicker(texts[PICKER]);
const problems = judge(texts);
if (problems.length) {
  for (const p of problems) console.error(p);
  process.exit(1);
}
console.log('PASS agent-preset-picker（度量 13/20/500/28/8/radius-sm/gap4/54..240 + hover/open/禁用/caption + 交互/无障碍/写回不回退）');

if (process.argv.includes('--self-test')) {
  const rep = (file, from, to) => (all) => ({ ...all, [file]: all[file].replace(from, to) });
  const behaviorMutations = [
    ['this.getUniqueId().toString()', 'this.sessionId'],
    ['this.menuScroller.scrollEdge(next === 0 ? Edge.Top : Edge.Bottom);', ''],
    ['this.focusPreset(this.presetFocusId());', "this.focusPreset('desktopAgentPresetPicker');"],
    ['this.focusPreset(this.presetFocusId(rows[next].id));', "this.focusPreset('desktopAgentPreset-' + rows[next].id);"],
    ['serial !== this.menuSerial', 'false'],
    ['tab && index >= 0', 'false'],
    ['index <= 0 ? rows.length - 1', 'index <= 0 ? 0'],
    ['restore && this.active', 'this.active'],
    ['this.editable && !this.pickerDisabled()', 'this.editable'],
  ];
  for (const [before, after] of behaviorMutations) {
    const mutant = texts[PICKER].replace(before, after);
    assert.notEqual(mutant, texts[PICKER]);
    await assert.rejects(replayPicker(mutant), { code: 'ERR_ASSERTION' }, before);
  }
  console.log('真实方法回放通过，' + behaviorMutations.length + ' 个键盘和回焦变异体全部判红。');
  const mutations = [
    [PICKER, rep(PICKER, '.onKeyPreIme((event: KeyEvent): boolean => this.menuKey(event))', '.onKeyEvent((event: KeyEvent): boolean => this.menuKey(event))'), /预设行选中态/],
    [PICKER, rep(PICKER, '.id(this.presetFocusId())', ".id('desktopAgentPresetPicker')"), /预设行选中态/],
    [PICKER, rep(PICKER, '.id(this.presetFocusId(choice.id))', ".id('desktopAgentPreset-' + choice.id)"), /预设行选中态/],
    [PICKER, rep(PICKER, '.accessibilitySelected(this.currentId() === choice.id)', ''), /预设行选中态/],
    [PICKER, rep(PICKER, 'this.menuKey(event, choice.id)', 'this.menuKey(event)'), /预设行选中态/],
    [PICKER, rep(PICKER, "else if (this.presetHoverId === choice.id)", "else"), /记录悬停项/],
    [PICKER, rep(PICKER, "Scroll(this.menuScroller) {", "Stack() {"), /长名单/],
    [PICKER, rep(PICKER, "request !== this.rosterVersion ||", ""), /名单迟到/],
    [PICKER, rep(PICKER, '.height(28).constraintSize', '.height(30).constraintSize'), /高度应为 28/],
    [PICKER, rep(PICKER, 'constraintSize({ minWidth: 54, maxWidth: 240 })', "constraintSize({ minWidth: 54, maxWidth: '100%' })"), /54 下限 \/ 240 上限/],
    [PICKER, rep(PICKER, '.padding({ left: 8, right: 8 })', '.padding({ left: 6, right: 6 })'), /左右内边距应为 8/],
    [PICKER, rep(PICKER, '.borderRadius(Radius.S)', '.borderRadius(Radius.M)'), /圆角应为 Radius\.S/],
    [PICKER, rep(PICKER, 'Row({ space: 4 })', 'Row({ space: 6 })'), /gap 应为 4/],
    [PICKER, rep(PICKER, 'Text(this.currentName()).fontSize(Fs.COMPACT)', 'Text(this.currentName()).fontSize(Fs.SECONDARY)'), /字号应使用 Fs\.COMPACT/],
    [PICKER, rep(PICKER, 'Text(this.currentName()).fontSize(Fs.COMPACT).lineHeight(DESKTOP_TYPE_SMALL_LINE)', 'Text(this.currentName()).fontSize(Fs.COMPACT).lineHeight(22)'), /行高 20/],
    [TOKENS, rep(TOKENS, 'export const DESKTOP_TYPE_SMALL_LINE: number = 20;', 'export const DESKTOP_TYPE_SMALL_LINE: number = 18;'), /DESKTOP_TYPE_SMALL_LINE = 20/],
    [PICKER, rep(PICKER, '.fontWeight(FontWeight.Medium)', '.fontWeight(FontWeight.Regular)'), /字重应为 500/],
    [PICKER, rep(PICKER, '.maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })\n      .fontColor(this.captionColor', '.maxLines(1)\n      .fontColor(this.captionColor'), /截断链/],
    [PICKER, rep(PICKER, '.fontColor(this.captionColor($$.disabled)).flexShrink(1)', '.fontColor(this.captionColor($$.disabled))'), /截断链/],
    [PICKER, rep(PICKER, "$r('app.color.desktop_surface_label_primary')", "$r('sys.color.font_secondary')"), /主文字色应为 label-primary/],
    [PICKER, rep(PICKER, "$r('app.color.desktop_surface_label_tertiary')", "$r('sys.color.font_tertiary')"), /禁用色应为弱化档/],
    [PICKER, rep(PICKER, '.fontColor(this.captionColor($$.disabled))', '.fontColor(this.captionColor(false))'), /按禁用态取色/],
    [PICKER, rep(PICKER, ".colorFilter($r('app.color.desktop_surface_label_caption'))", ".colorFilter($r('sys.color.font_tertiary'))"), /chevron 需使用 label-caption/],
    [PICKER, rep(PICKER, ".dsh_agent_preset_outline')).width(16).height(16)", ".dsh_agent_preset_outline')).width(14).height(14)"), /预设图标尺寸应为 16×16/],
    [PICKER, rep(PICKER, ".dsh_queue_chevron_down_outline')).width(14).height(14)", ".dsh_queue_chevron_down_outline')).width(12).height(12)"), /chevron 尺寸应为 14×14/],
    [PICKER, rep(PICKER, '@State private hovered: boolean = false;\n', ''), /hovered 状态/],
    [PICKER, rep(PICKER, 'this.hovered = hovered && !this.pickerDisabled();', 'this.hovered = hovered;'), /onHover 受控状态/],
    [PICKER, rep(PICKER, "this.open || (this.hovered && !this.pickerDisabled()) ?\n            $r('app.color.desktop_surface_hover')", "this.open || (this.hovered && !this.pickerDisabled()) ?\n            Color.Transparent"), /hover\/open 背景 desktop_surface_hover/],
    [PICKER, rep(PICKER, '.hoverEffect(HoverEffect.None)', '.hoverEffect(HoverEffect.Auto)'), /HoverEffect\.Auto/],
    [PICKER, rep(PICKER, 'return this.busy || this.available().length === 0;', 'return this.busy;'), /禁用态判定应为 pickerDisabled/],
    [PICKER, rep(PICKER, '.enabled(!this.pickerDisabled())', '.enabled(!this.busy && this.available().length > 0)'), /enabled 应绑定/],
    [PICKER, rep(PICKER, 'this.busy = true;\n    this.hovered = false;', 'this.busy = true;'), /清 hover 状态/],
    [PICKER, rep(PICKER, '.focusOnTouch(false).focusBox(desktopFocusBox())', '.focusBox(desktopFocusBox())'), /focusOnTouch\(false\)/],
    [PICKER, rep(PICKER, '.focusOnTouch(false).focusBox(desktopFocusBox())', '.focusOnTouch(false)'), /focusBox\(desktopFocusBox\(\)\)/],
    [PICKER, rep(PICKER, "import { desktopFocusBox } from './DesktopFocus';\n", ''), /未导入共享 desktopFocusBox/],
    [PICKER, rep(PICKER, '.focusBox(desktopFocusBox()).focusOnTouch(false)\n          .key(', '.focusOnTouch(false)\n          .key('), /键盘焦点环或 key/],
    [PICKER, rep(PICKER, '.accessibilityGroup(true).accessibilitySelected(this.open)', '.accessibilitySelected(this.open)'), /accessibilityGroup\(true\)/],
    [PICKER, rep(PICKER, '.accessibilitySelected(this.open)', '.accessibilitySelected(false)'), /accessibilitySelected\(this\.open\)/],
    [PICKER, rep(PICKER, 'desktop_a11y_agent_preset_picker', 'desktop_agent_preset_standard'), /desktop_a11y_agent_preset_picker/],
    [PICKER, rep(PICKER, 'this.open = !this.open;\n            if (this.open) { this.load(); }', 'this.open = true;'), /onClick 需切换/],
    [PICKER, rep(PICKER, '.bindPopup(this.open, this.menuOptions())', ''), /bindPopup\(this\.open/],
    [PICKER, rep(PICKER, "this.presetHoverId === choice.id ? $r('app.color.desktop_surface_hover') : Color.Transparent", 'Color.Transparent'), /悬停项需浅灰/],
    [PICKER, rep(PICKER, 'buttonStyle: ButtonStyleMode.TEXTUAL }) {\n            Row({ space: 8 })', 'buttonStyle: ButtonStyleMode.EMPHASIZED }) {\n            Row({ space: 8 })'), /Button\(type Normal, TEXTUAL\)/],
    [PICKER, rep(PICKER, "Image($r('app.media.dsh_dock_check')).width(14).height(14)", "Image($r('app.media.dsh_dock_check')).width(12).height(12)"), /尾部勾/],
    [PICKER, rep(PICKER, "import { DESKTOP_TYPE_BADGE_LINE, DESKTOP_TYPE_SMALL_LINE } from './DesktopSurfaceTokens';", "import { DESKTOP_TYPE_SMALL_LINE } from './DesktopSurfaceTokens';"), /未从 \.\/DesktopSurfaceTokens 引入 DESKTOP_TYPE_BADGE_LINE/],
    [PICKER, rep(PICKER, '.padding({ left: 16, right: 16, top: 12, bottom: 12 })', '.padding({ left: 12, right: 12, top: 12, bottom: 12 })'), /项内边距应为 16\/12/],
    [PICKER, rep(PICKER, 'systemMaterial: this.panelMaterial,', ''), /容器级 systemMaterial/],
    [PICKER, rep(PICKER, "popupColor: this.panelMaterial === undefined ? $r('app.color.desktop_surface_menu_fill') : Color.Transparent", 'popupColor: Color.Transparent'), /popupColor 需按材质/],
    [PICKER, rep(PICKER, 'radius: Radius.L', 'radius: Radius.S'), /popup 圆角应为 Radius.L/],
    [PICKER, rep(PICKER, '.constraintSize({ minHeight: 48 })', '.constraintSize({ minHeight: 32 })'), /触控目标/],
    [PICKER, rep(PICKER, 'desktopMenuOptions(Placement.BottomLeft).systemMaterial', 'undefined'), /复用 desktopMenuOptions/],


    [TOKENS, rep(TOKENS, 'export const DESKTOP_TYPE_BADGE_LINE: number = 18;', 'export const DESKTOP_TYPE_BADGE_LINE: number = 16;'), /DESKTOP_TYPE_BADGE_LINE = 18/],
    [PICKER, rep(PICKER, "host.call('agentPresets/select', { 'agentId': owner, 'agentPreset': choice.id })", "host.call('agentPresets/set', { 'agentId': owner, 'agentPreset': choice.id })"), /agentPresets\/select/],
    [PICKER, rep(PICKER, 'this.accepted = reply.value;', "this.accepted = '';"), /写回成功 accepted/],
    [PICKER, rep(PICKER, "desktopAgentPresetLabel", "desktopAgentPresetNone"), /desktopAgentPresetLabel/],
    [PICKER, rep(PICKER, '.fontSize(Fs.COMPACT)', '.fontSize(13)'), /不得出现裸字号/],
    [PICKER, rep(PICKER, "preset.id === 'cordis' && preset.broken === undefined", "preset.id === 'cordis'"), /Creator 可用性仅对/],
    [PICKER, rep(PICKER, "broken: getString(item, 'broken')", ''), /roster 需正常读取/],
    [PICKER, rep(PICKER, ", isDefault: getBoolean(item, 'isDefault')", ''), /roster 需正常读取/],
  ];

  let missed = 0;
  for (const [file, mutate, expect] of mutations) {
    const mutated = mutate(texts);
    if (mutated[file] === texts[file]) {
      console.error(`✗ 自检：变异锚点未命中（${file} ${expect}）`);
      missed += 1;
      continue;
    }
    if (!judge(mutated).some((p) => expect.test(p))) {
      console.error(`✗ 自检：变异体未判红（${file} ${expect}）`);
      missed += 1;
    }
  }
  if (missed > 0) process.exit(3);
  console.log(`自检通过：${mutations.length} 个变异体全部判红。`);
}