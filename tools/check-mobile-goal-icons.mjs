#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// 门禁只读取仓库内 ArkUI 图标实现；上游 .52 的 regular 原始路径内嵌在脚本中，不依赖 dist。
const ROOT = new URL('../', import.meta.url);
const ICON_PATH = new URL('phone/src/main/ets/mobile/WebUiIcon.ets', ROOT);

// 与 WebUI .52 dsh-client-ui-primitives/src/client/icons/artwork.ts 的 regular 原始路径一致。
const EXPECTED_PATHS = {
  PLAY_OUTLINE_RING: 'M8 14.5C11.5899 14.5 14.5 11.5899 14.5 8C14.5 4.41015 11.5899 1.5 8 1.5C4.41015 1.5 1.5 4.41015 1.5 8C1.5 11.5899 4.41015 14.5 8 14.5Z',
  PLAY_OUTLINE_TRIANGLE: 'M10.3329 7.91346C10.3996 7.95195 10.3996 8.04818 10.3329 8.08667L6.78304 10.1362C6.71638 10.1747 6.63304 10.1266 6.63304 10.0496L6.63304 5.95055C6.63304 5.87357 6.71638 5.82546 6.78304 5.86395L10.3329 7.91346Z',
  PAUSE_OUTLINE_RING: 'M8 14.5C11.5899 14.5 14.5 11.5899 14.5 8C14.5 4.41015 11.5899 1.5 8 1.5C4.41015 1.5 1.5 4.41015 1.5 8C1.5 11.5899 4.41015 14.5 8 14.5Z',
  PAUSE_OUTLINE_BAR_LEFT: 'M6.5 5V11',
  PAUSE_OUTLINE_BAR_RIGHT: 'M9.5 5V11',
};

const EXPECTED_ENUM = {
  NONE: 'none', COPY: 'copy', AGENT_PRESET: 'agent-preset', GAUGE: 'gauge', INFO: 'info',
  LAYERS: 'layers', LIGHT: 'light', LINK: 'link', QUESTION: 'question', REMOTE_CONNECTION: 'remote-connection',
  SKILL: 'skill', SLIDERS_TWO: 'sliders-two', TERMINAL: 'terminal', FORK: 'fork', DOCUMENT_SCAN: 'document-scan',
  SHEET: 'sheet', TEXT_SCAN: 'text-scan', MODEL: 'model', PLUGIN: 'plugin', SETTINGS: 'settings',
  SHIELD: 'shield', PERMISSION_READ_ONLY: 'permission-read-only', PERMISSION_WORKSPACE_WRITE: 'permission-workspace-write',
  PERMISSION_FULL_ACCESS: 'permission-full-access', PERMISSION_AUTO_REVIEW: 'permission-auto-review', PLAN: 'plan',
  USAGE: 'usage', SPEAKER: 'speaker', SHARE: 'share', FEEDBACK: 'feedback', DISLIKE: 'dislike',
  GOAL: 'goal', PLAY: 'play', PAUSE: 'pause', API_OUTLINE: 'api-outline',
};

const EXPECTED_RENDER = {
  PLAY: [
    'Path().commands(PLAY_OUTLINE_RING).fillOpacity(0).stroke(this.color)',
    'Path().commands(PLAY_OUTLINE_TRIANGLE).fillOpacity(0).stroke(this.color)',
  ],
  PAUSE: [
    'Path().commands(PAUSE_OUTLINE_RING).fillOpacity(0).stroke(this.color)',
    'Path().commands(PAUSE_OUTLINE_BAR_LEFT).fillOpacity(0).stroke(this.color)',
    'Path().commands(PAUSE_OUTLINE_BAR_RIGHT).fillOpacity(0).stroke(this.color)',
  ],
};

const squash = s => s.replace(/\s+/g, ' ').trim();

function parseStringConsts(src) {
  const out = new Map();
  const re = /(?:^|\n)\s*const\s+([A-Z][A-Z0-9_]*)\s*:\s*string\s*=\s*([^;]+);/g;
  for (const m of src.matchAll(re)) {
    const raw = m[2].trim();
    let rest = raw, value = '', ok = true;
    while (rest.length > 0) {
      const q = rest.match(/^'([^']*)'\s*(?:\+\s*)?/);
      if (!q) { ok = false; break; }
      value += q[1];
      rest = rest.slice(q[0].length).trim();
    }
    if (ok) out.set(m[1], value);
  }
  return out;
}

function matchBrace(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === "'" || c === '"' || c === '`') {
      for (i++; i < src.length && src[i] !== c; i++) if (src[i] === '\\') i++;
    } else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i;
  }
  return -1;
}

function renderBranches(src) {
  const buildAt = src.indexOf('build()');
  if (buildAt < 0) return new Map();
  const shapeAt = src.indexOf('Shape()', buildAt);
  if (shapeAt < 0) return new Map();
  const body = src.slice(shapeAt);
  const result = new Map();
  const re = /this\.glyph\s*===\s*WebUiGlyph\.([A-Z0-9_]+)/g;
  const matches = [...body.matchAll(re)];
  matches.forEach(m => {
    const after = body.slice(m.index + m[0].length);
    const head = after.match(/^(\s*\|\|\s*this\.glyph\s*===\s*WebUiGlyph\.[A-Z0-9_]+)*\s*\)\s*\{/);
    if (!head) return;
    const open = m.index + m[0].length + head[0].length - 1;
    const end = matchBrace(body, open);
    if (end < 0) return;
    result.set(m[1], squash(body.slice(open + 1, end)));
  });
  return result;
}

function check(icon) {
  const errors = [];
  const enumBody = icon.match(/export\s+enum\s+WebUiGlyph\s*\{([\s\S]*?)\}/)?.[1] || '';
  const actualEnum = new Map();
  for (const m of enumBody.matchAll(/\b([A-Z][A-Z0-9_]*)\s*=\s*'([^']*)'/g)) actualEnum.set(m[1], m[2]);
  for (const [name, value] of Object.entries(EXPECTED_ENUM)) {
    if (!actualEnum.has(name)) errors.push(`WebUiGlyph: 缺少 ${name} = '${value}'`);
    else if (actualEnum.get(name) !== value) errors.push(`WebUiGlyph: ${name} 值应为 '${value}'，实际 '${actualEnum.get(name)}'`);
  }
  for (const name of actualEnum.keys()) {
    if (!(name in EXPECTED_ENUM)) errors.push(`WebUiGlyph: 出现未授权枚举 ${name}`);
  }

  const consts = parseStringConsts(icon);
  for (const [name, expected] of Object.entries(EXPECTED_PATHS)) {
    if (!consts.has(name)) errors.push(`WebUiIcon: 缺少路径常量 ${name}`);
    else if (consts.get(name) !== expected) errors.push(`WebUiIcon: ${name} 与 .52 regular 原始路径不一致`);
  }

  const branches = renderBranches(icon);
  for (const name of Object.keys(EXPECTED_ENUM)) {
    if (name === 'NONE' || name === 'SHIELD') continue;
    if (!branches.has(name)) errors.push(`WebUiIcon: 缺少 ${name} 渲染分支`);
  }
  for (const name of branches.keys()) {
    if (!(name in EXPECTED_ENUM)) errors.push(`WebUiIcon: 出现未知渲染分支 ${name}`);
  }
  for (const [name, lines] of Object.entries(EXPECTED_RENDER)) {
    const body = branches.get(name);
    if (body === undefined) continue;
    const expected = lines.join(' ');
    if (body !== expected) errors.push(`WebUiIcon: ${name} 分支渲染应为纯描边原始路径并通过 this.color 适配深浅色`);
    else if (/#[0-9a-fA-F]{3,8}|Color\.|rgb\(|hsl\(/.test(body)) errors.push(`WebUiIcon: ${name} 分支不得硬编码颜色`);
  }

  const shapeAt = icon.indexOf('build()');
  const buildBody = shapeAt >= 0 ? icon.slice(shapeAt) : '';
  if (!/@Prop\s+color\s*:\s*string/.test(icon)) errors.push('WebUiIcon: 缺少 color 属性，无法随深浅色着色');
  if (!buildBody.includes('.stroke(this.color)')) errors.push('WebUiIcon: Shape 未使用 this.color 描边');
  if (!/\.width\('16px'\)\s*\.height\('16px'\)/.test(buildBody)) errors.push('WebUiIcon: 16×16 视图框被改动');
  const scale = icon.match(/glyphScale\(\)\s*:\s*number\s*\{([\s\S]*?)\}/)?.[1] || '';
  if (!/REMOTE_CONNECTION[\s\S]*?14[\s\S]*?SKILL[\s\S]*?17[\s\S]*?16/.test(scale)) errors.push('WebUiIcon: glyphScale 的 16 基准框被改动');
  if (/#[0-9a-fA-F]{3,8}|Color\.|rgb\(|hsl\(/.test(buildBody.replace(/\.width\('[^']*'\)/g, ''))) errors.push('WebUiIcon: 渲染分支不得硬编码颜色');
  if (/\bimport\b/.test(icon) || /dist\//.test(icon)) errors.push('WebUiIcon: 图标实现必须自包含，不得依赖 dist 或外部导入');
  const fallback = icon.match(/\}\s*else\s*\{([\s\S]*?)\}\s*\}\s*\n\s*\.width\('16px'\)/)?.[1] || '';
  if (!/Path\(\)\.commands\(SHIELD_OUTLINE\)\.fillOpacity\(0\)\.stroke\(this\.color\)/.test(squash(fallback))) {
    errors.push('WebUiIcon: 默认 SHIELD 回退分支被改动');
  }
  return errors;
}

function selfTest(icon) {
  assert.deepEqual(check(icon), [], '真实 WebUiIcon.ets 应通过');
  const mutations = [
    ['缺少 PLAY 枚举', s => s.replace("  PLAY = 'play',\n", '')],
    ['缺少 PAUSE 枚举', s => s.replace("  PAUSE = 'pause',\n", '')],
    ['PLAY 路径偏移', s => s.replace('M10.3329 7.91346', 'M10.3329 7.91347')],
    ['PLAY 圆环路径偏移', s => s.replace('14.5 4.41015 11.5899 1.5 8 1.5', '14.5 4.41014 11.5899 1.5 8 1.5')],
    ['PAUSE 竖线路径偏移', s => s.replace("'M6.5 5V11'", "'M6.5 5V12'")],
    ['PAUSE 右竖线路径偏移', s => s.replace("'M9.5 5V11'", "'M9.5 5V10'")],
    ['缺失 PLAY 分支', s => s.replace('this.glyph === WebUiGlyph.PLAY', 'this.glyph === WebUiGlyph.NONE')],
    ['缺失 PAUSE 分支', s => s.replace('this.glyph === WebUiGlyph.PAUSE', 'this.glyph === WebUiGlyph.NONE')],
    ['PLAY 改为填充渲染', s => s.replace('Path().commands(PLAY_OUTLINE_TRIANGLE).fillOpacity(0).stroke(this.color)', 'Path().commands(PLAY_OUTLINE_TRIANGLE).fill(this.color).fillOpacity(1).strokeOpacity(0)')],
    ['PAUSE 少一条竖线', s => s.replace('          Path().commands(PAUSE_OUTLINE_BAR_RIGHT).fillOpacity(0).stroke(this.color)\n', '')],
    ['PAUSE 恢复固定颜色', s => s.replace('Path().commands(PAUSE_OUTLINE_BAR_LEFT).fillOpacity(0).stroke(this.color)', "Path().commands(PAUSE_OUTLINE_BAR_LEFT).fillOpacity(0).stroke('#ffffff')")],
    ['移除已有 GOAL 分支', s => s.replace('this.glyph === WebUiGlyph.GOAL', 'this.glyph === WebUiGlyph.NONE')],
    ['移除已有 PLAN 枚举', s => s.replace("  PLAN = 'plan',\n", '')],
    ['SHIELD 回退被改', s => s.replace('Path().commands(SHIELD_OUTLINE).fillOpacity(0).stroke(this.color)', 'Path().commands(GOAL_FLAG).fillOpacity(0).stroke(this.color)')],
    ['图标依赖 dist 导入', s => "import { artwork } from '../../dist/artwork';\n" + s],
  ];
  for (const [name, mutate] of mutations) {
    const mutated = mutate(icon);
    assert.notEqual(mutated, icon, `变异未生效: ${name}`);
    assert.ok(check(mutated).length > 0, `门禁必须拒绝: ${name}`);
  }
}

const icon = readFileSync(ICON_PATH, 'utf8');
if (process.argv.includes('--self-test')) {
  selfTest(icon);
  console.log('PASS mobile goal icon gate self-test');
} else {
  const errors = check(icon);
  if (errors.length) {
    console.error('FAIL mobile goal icon gate:\n  - ' + errors.join('\n  - '));
    process.exitCode = 1;
  } else {
    console.log('PASS mobile goal PLAY/PAUSE regular WebUI glyph paths and adaptive rendering');
  }
}