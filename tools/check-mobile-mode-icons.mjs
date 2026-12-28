#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const ROOT = new URL('../', import.meta.url);
const SHELL_PATH = new URL('phone/src/main/ets/mobile/MobileShell.ets', ROOT);
const ICON_PATH = new URL('phone/src/main/ets/mobile/WebUiIcon.ets', ROOT);
const squash = s => s.replace(/\s+/g, ' ').trim();
const EXPECTED = {
  homeTools: { goalAction: '() => { this.openHomeGoalEditor(); }', planLabel: "this.homeInput.plan ? $r('app.string.mobile_plan_off') : $r('app.string.mobile_add_plan')", planEnabled: '!this.sending', planAction: '() => { this.toggleHomePlanNext(); }' },
  conversationTools: { goalAction: "() => { this.onComposerChip('goal'); }", planLabel: "this.planEnabled() ? $r('app.string.mobile_plan_off') : $r('app.string.mobile_add_plan')", planEnabled: '!this.planSwitchBusy && !this.sending', planAction: "() => { this.onComposerChip('plan'); }" },
};
const skipStr = (s, i) => { const q = s[i]; for (i++; i < s.length; i++) { if (s[i] === '\\') i++; else if (s[i] === q) break; } return i + 1; };
function matchBr(s, open, l, r) {
  for (let i = open, d = 0; i < s.length; i++) {
    const c = s[i], n = s[i + 1];
    if (c === "'" || c === '"' || c === '`') i = skipStr(s, i) - 1;
    else if (c === '/' && (n === '/' || n === '*')) { i = n === '/' ? s.indexOf('\n', i + 2) : s.indexOf('*/', i + 2) + 1; if (i < 2) return -1; }
    else if (c === l) d++; else if (c === r && --d === 0) return i;
  } return -1;
}
function methodDefs(src, name) {
  const defs = [], re = new RegExp(`(?<![\\w.$])${name}\\s*\\([^{]*\\{`, 'g');
  for (const m of src.matchAll(re)) {
    const open = m.index + m[0].length - 1, close = matchBr(src, open, '{', '}');
    if (close > 0) defs.push({ header: m[0], body: src.slice(open + 1, close), start: open + 1, end: close });
  } return defs;
}
function checkBuilder(shell, errors, name, exp) {
  const defs = methodDefs(shell, name);
  if (defs.length !== 1) return errors.push(`${name}: expected 1 builder definition, found ${defs.length}`);
  const body = defs[0].body, re = /this\.AddToolItem\s*\(\s*([^,]+?)\s*,\s*([^,]+?)\s*,\s*([^,]+?)\s*,\s*(\(\)\s*=>\s*\{[^}]*\})\s*\)/g;
  if (/sys\.symbol\.(?:scope|list_bullet)/.test(body)) errors.push(`${name}: still uses old sys.symbol scope/list_bullet icon`);
  const items = [...body.matchAll(re)].map(m => m.slice(1).map(squash));
  const specs = [['goal', items.filter(a => a[1].includes('app.string.mobile_add_goal')), 'WebUiGlyph.GOAL', "$r('app.string.mobile_add_goal')", 'true', exp.goalAction], ['plan', items.filter(a => a[1].includes('mobile_plan_off') || a[1].includes('mobile_add_plan')), 'WebUiGlyph.PLAN', exp.planLabel, exp.planEnabled, exp.planAction]];
  for (const [kind, list, icon, label, enabled, action] of specs) {
    if (list.length !== 1) { errors.push(`${name}: expected 1 ${kind}-mode item, found ${list.length}`); continue; }
    [icon, label, enabled, action].forEach((v, idx) => { if (list[0][idx] !== v) errors.push(`${name}: ${kind} ${['icon', 'label', 'enabled', 'action'][idx]} changed: ${list[0][idx]}`); });
  }
}
function check(shell, icon) {
  const errors = [], imports = [...shell.matchAll(/import\s*\{([^}]*)\}\s*from\s*'\.\/WebUiIcon'/g)].map(m => m[1].split(',').map(x => x.trim()));
  checkBuilder(shell, errors, 'homeTools', EXPECTED.homeTools);
  checkBuilder(shell, errors, 'conversationTools', EXPECTED.conversationTools);
  if (!imports.some(n => n.includes('WebUiGlyph') && n.includes('WebUiIcon'))) errors.push('MobileShell: missing WebUiGlyph/WebUiIcon import from ./WebUiIcon');
  const add = methodDefs(shell, 'AddToolItem');
  if (add.length !== 1) errors.push(`AddToolItem: expected 1 definition, found ${add.length}`); else {
    const { header, body } = add[0], rules = [[/icon\s*:\s*Resource\s*\|\s*WebUiGlyph/, header, 'icon param no longer Resource | WebUiGlyph'], [/typeof\s+icon\s*===\s*'string'/, body, "missing typeof icon === 'string' branch"], [/WebUiIcon\s*\(\s*\{\s*glyph\s*:\s*icon\b/, body, 'missing WebUiIcon({ glyph: icon }) bridge'], [/SymbolGlyph\s*\(\s*icon\s*\)/, body, 'missing SymbolGlyph(icon) fallback']];
    for (const [re, src, msg] of rules) if (!re.test(src)) errors.push('AddToolItem: ' + msg);
  }
  const enumBody = icon.match(/export\s+enum\s+WebUiGlyph\s*\{([\s\S]*?)\}/)?.[1] || '', branches = [['PLAN', 'PLAN_'], ['GOAL', 'GOAL_']];
  if (!/\bPLAN\s*=\s*'plan'/.test(enumBody)) errors.push("WebUiGlyph: missing PLAN = 'plan'"); if (!/\bGOAL\s*=\s*'goal'/.test(enumBody)) errors.push("WebUiGlyph: missing GOAL = 'goal'");
  for (const [name, prefix] of branches) {
    const br = icon.match(new RegExp(`this\\.glyph\\s*===\\s*WebUiGlyph\\.${name}\\)\\s*\\{([\\s\\S]*?)\\}\\s*else\\s*(?:if|\\{)`));
    if (!br) errors.push(`WebUiIcon: missing ${name} render branch`);
    else if (!new RegExp(`Path\\(\\)\\.commands\\(${prefix}[A-Z0-9_]+\\)`).test(br[1])) errors.push(`WebUiIcon: ${name} branch lost ${prefix}* artwork`);
  }
  return errors;
}
function selfTest(icon) {
  const goodShell = [
    `import { permissionWebGlyph, WebUiGlyph, WebUiIcon } from './WebUiIcon';`,
    `class FixtureShell {`,
    `@Builder AddToolItem(icon: Resource | WebUiGlyph, label: Resource, enabled: boolean, action: () => void) { if (typeof icon === 'string') { WebUiIcon({ glyph: icon, iconSize: 22 }) } else { SymbolGlyph(icon) } }`,
    `@Builder homeTools() { this.AddToolItem($r('sys.symbol.camera'), $r('app.string.mobile_add_camera'), !this.homeAttachBusy && !this.sending, () => { this.pickHomeStaged('photo').catch((_err: Object) => {}); }); this.AddToolItem(WebUiGlyph.GOAL, $r('app.string.mobile_add_goal'), true, () => { this.openHomeGoalEditor(); }); this.AddToolItem(WebUiGlyph.PLAN, this.homeInput.plan ? $r('app.string.mobile_plan_off') : $r('app.string.mobile_add_plan'), !this.sending, () => { this.toggleHomePlanNext(); }); }`,
    `@Builder conversationTools() { this.AddToolItem(WebUiGlyph.GOAL, $r('app.string.mobile_add_goal'), true, () => { this.onComposerChip('goal'); }); this.AddToolItem(WebUiGlyph.PLAN, this.planEnabled() ? $r('app.string.mobile_plan_off') : $r('app.string.mobile_add_plan'), !this.planSwitchBusy && !this.sending, () => { this.onComposerChip('plan'); }); }`,
    `@Builder otherTools() { this.AddToolItem(WebUiGlyph.PLAN, this.homeInput.plan ? $r('app.string.mobile_plan_off') : $r('app.string.mobile_add_plan'), !this.sending, () => { this.toggleHomePlanNext(); }); this.AddToolItem(WebUiGlyph.GOAL, $r('app.string.mobile_add_goal'), true, () => { this.openHomeGoalEditor(); }); }`,
    `}`,
  ].join('\n');
  assert.deepEqual(check(goodShell, icon), []);
  const mutations = [
    ['homeTools', 'WebUiGlyph.GOAL,', "$r('sys.symbol.scope'),"], ['conversationTools', 'WebUiGlyph.PLAN,', "$r('sys.symbol.list_bullet'),"], ['homeTools', 'WebUiGlyph.PLAN,', 'WebUiGlyph.GOAL,'],
    ['homeTools', "this.homeInput.plan ? $r('app.string.mobile_plan_off') : $r('app.string.mobile_add_plan')", "$r('app.string.mobile_add_plan')"], ['conversationTools', '!this.planSwitchBusy && !this.sending', '!this.sending'], ['homeTools', 'this.toggleHomePlanNext();', 'this.closeSheet();'],
    ['conversationTools', "this.onComposerChip('goal');", 'this.openHomeGoalEditor();'], ['AddToolItem', "typeof icon === 'string'", "typeof icon === 'number'"], ['AddToolItem', 'WebUiIcon({ glyph: icon,', 'OtherIcon({ glyph: icon,'],
  ];
  for (const [name, from, to] of mutations) {
    const d = methodDefs(goodShell, name)[0];
    assert.ok(d && d.body.includes(from), `missing target in ${name}: ${from}`);
    assert.ok(check(goodShell.slice(0, d.start) + d.body.replace(from, to) + goodShell.slice(d.end), icon).length > 0, `must reject ${name}: ${from} -> ${to}`);
  }
  const iconMutations = [[goodShell.replace('WebUiGlyph, WebUiIcon', 'WebUiGlyph'), icon], [goodShell.replace('icon: Resource | WebUiGlyph', 'icon: WebUiGlyph'), icon], [goodShell, icon.replace("  GOAL = 'goal'", '')], [goodShell, icon.replace('this.glyph === WebUiGlyph.GOAL', 'this.glyph === WebUiGlyph.NONE')], [goodShell, icon.replaceAll('Path().commands(PLAN_', 'Path().commands(X_')]];
  for (const [sh, ic] of iconMutations) assert.ok(check(sh, ic).length > 0);
}
const icon = readFileSync(ICON_PATH, 'utf8');
if (process.argv.includes('--self-test')) { selfTest(icon); console.log('PASS mobile mode icon gate self-test'); } else {
  const errors = check(readFileSync(SHELL_PATH, 'utf8'), icon);
  if (errors.length) { console.error('FAIL mobile mode icon gate:\n  - ' + errors.join('\n  - ')); process.exitCode = 1; }
  else console.log('PASS mobile mode add-menu GOAL/PLAN WebUI glyph icons');
}