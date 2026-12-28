#!/usr/bin/env node
/**
 * 手机历史图片手势门禁：静态核对固定视口触摸约定，并在隔离 VM 中抽取真实组件方法验证
 * 双指缩放、同距拖动、两指变单指接力、单指 1:1 移动与边界回拖、取消保留状态及横长图 Y 边界。
 * 仅内存模拟 TouchEvent，不联网、不触碰设备、凭据或用户数据。
 * 用法：node tools/check-mobile-image-pan.mjs [--self-test]
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const COMPONENT = 'phone/src/main/ets/mobile/MobileHistoryImage.ets';

function methodBlock(source, name) {
  const match = new RegExp('^  (?:private )?(?:async )?' + name + '\\([^\\n]*\\{[\\s\\S]*?^  \\}', 'm').exec(source);
  assert.ok(match, '缺少方法 ' + name);
  return match[0];
}

function verifyStatic(source) {
  for (const part of ['private handleImageTouch(event: TouchEvent): void {',
    '.monopolizeEvents(true)', '.onTouch((event: TouchEvent): void => { this.handleImageTouch(event); })',
    'TapGesture({ count: 2, distanceThreshold: 3 })', 'this.toggleZoom()',
    '.scale({ x: this.scaleValue, y: this.scaleValue })',
    '.translate({ x: this.offsetX, y: this.offsetY })',
    'HISTORY_MIN_SCALE', 'HISTORY_MAX_SCALE']) {
    assert.ok(source.includes(part), '固定视口手势约定缺失：' + part);
  }
  assert.ok(!/\b(?:PanGesture|PinchGesture)\s*\(/.test(source), '不得再绑定 PanGesture/PinchGesture');
  assert.match(source, /Stack\(\{ alignContent: Alignment\.Center \}\)[\s\S]*?\.monopolizeEvents\(true\)[\s\S]*?\.onTouch\(\(event: TouchEvent\): void => \{ this\.handleImageTouch\(event\); \}\)/,
    '固定视口 Stack 必须独占事件并统一交给 handleImageTouch');
  assert.equal((source.match(/\.onTouch\(/g) || []).length, 1, '图片视口只允许一个 onTouch 入口');
  const touch = methodBlock(source, 'handleImageTouch');
  for (const part of ['event.touches', 'event.changedTouches', '.x', '.y', '.id', '.type',
    'TouchType.Down', 'TouchType.Move', 'TouchType.Up', 'TouchType.Cancel']) {
    assert.ok(touch.includes(part), 'handleImageTouch 触点约定缺失：' + part);
  }
  assert.ok(!/\bany\b|\bunknown\b| as [A-Za-z]/.test(source), '遵守 ArkTS 严格子集，禁止 any/unknown/as');
  assert.ok(!/\b(?:const|let)\s*[{[]/.test(source), '禁止解构赋值');
  for (const field of ['scaleValue', 'offsetX', 'offsetY', 'viewWidth', 'viewHeight', 'imageAspect']) {
    assert.match(source, new RegExp('\\b' + field + '\\s*:\\s*number'), '缺少图片手势字段：' + field);
  }
  assert.match(source, /imageAspect\s*=\s*[^;\n]*\.width\s*\/\s*[^;\n]*\.height/, 'imageAspect 必须取原图宽除以高');
  assert.match(source, /\.onComplete\([\s\S]*?imageAspect\s*=\s*[^;\n]*\.width\s*\/\s*[^;\n]*\.height/,
    '需在图片加载完成时按原图宽高设置 imageAspect');
}

function findMatchingBrace(text, openIndex) {
  let depth = 0;
  for (let i = openIndex; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === '/' && next === '/') {
      const end = text.indexOf('\n', i + 2);
      if (end < 0) return -1;
      i = end;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end < 0) return -1;
      i = end + 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      i++;
      while (i < text.length && text[i] !== quote) {
        if (text[i] === '\\') i++;
        i++;
      }
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function compileComponent(source) {
  const structAt = source.indexOf('export struct MobileHistoryImage {');
  assert.ok(structAt >= 0, '缺少 export struct MobileHistoryImage');
  const header = source.slice(0, structAt).replace(/^import\s[^\n]*\n/gm, '')
    .replace(/^export\s+/gm, '').replace(/@Component\s*/g, '');
  let body = source.slice(structAt).replace(/^export struct MobileHistoryImage \{/, 'class MobileHistoryImage {');
  const buildMatch = /^  build\(\)\s*\{/m.exec(body);
  assert.ok(buildMatch, '缺少 build() 方法');
  const open = body.indexOf('{', buildMatch.index);
  const close = findMatchingBrace(body, open);
  assert.ok(close > open, 'build() 括号不匹配');
  body = body.slice(0, buildMatch.index) + body.slice(close + 1);
  assert.ok(!/@Builder/.test(body), '门禁脚本不支持 @Builder 方法');
  body = body.replace(/@(?:Prop|State|Watch\([^)]*\))\s*/g, '');
  const code = header + '\n' + body + '\n({ MobileHistoryImage });';
  try {
    return stripTypeScriptTypes(code);
  } catch {
    return stripTypeScriptTypes(code, { mode: 'transform' });
  }
}

function createHarness(js) {
  const TouchType = Object.freeze({ Down: 'Down', Move: 'Move', Up: 'Up', Cancel: 'Cancel' });
  const api = runInNewContext(js, { TouchType });
  const point = (id, x, y) => ({ id, x, y });
  const normalize = (points, type) => points.map((item) => ({ id: item.id, x: item.x, y: item.y, type }));
  const make = (viewWidth, viewHeight, imageAspect) => {
    const inst = new api.MobileHistoryImage();
    inst.viewWidth = viewWidth;
    inst.viewHeight = viewHeight;
    inst.imageAspect = imageAspect;
    return inst;
  };
  const send = (inst, type, touches, changedTouches) => {
    const changed = changedTouches === undefined ? touches : changedTouches;
    inst.handleImageTouch({
      type,
      touches: normalize(touches, type),
      changedTouches: normalize(changed, type)
    });
  };
  return { api, TouchType, point, make, send };
}

const near = (actual, expected, label, epsilon = 1e-6) => {
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) <= epsilon,
    label + '：期望 ' + expected + '，实际 ' + actual);
};

function verifyBehavior(js) {
  const { TouchType, point, make, send } = createHarness(js);
  const DOWN = TouchType.Down;
  const MOVE = TouchType.Move;
  const UP = TouchType.Up;
  const CANCEL = TouchType.Cancel;

  // 1. 双指张开按距离比例放大到 2.5 倍。
  {
    const inst = make(400, 600, 0.5);
    send(inst, DOWN, [point(1, 200, 275)], [point(1, 200, 275)]);
    send(inst, DOWN, [point(1, 200, 275), point(2, 200, 325)], [point(2, 200, 325)]);
    send(inst, MOVE, [point(1, 200, 237.5), point(2, 200, 362.5)],
      [point(1, 200, 237.5), point(2, 200, 362.5)]);
    near(inst.scaleValue, 2.5, '双指张开需缩放到 2.5 倍', 1e-4);
  }

  // 2. 双指保持间距整体拖动，缩放倍率不得缩小。
  {
    const inst = make(400, 600, 0.5);
    inst.toggleZoom();
    near(inst.scaleValue, 2.5, '双击需缩放到 2.5 倍');
    send(inst, DOWN, [point(1, 200, 275)], [point(1, 200, 275)]);
    send(inst, DOWN, [point(1, 200, 275), point(2, 200, 325)], [point(2, 200, 325)]);
    send(inst, MOVE, [point(1, 240, 305), point(2, 240, 355)],
      [point(1, 240, 305), point(2, 240, 355)]);
    near(inst.scaleValue, 2.5, '同距双指拖动不得缩小', 1e-4);
  }

  // 3. 两指变单指后仍可按剩余触点连续移动，不跳变也不改变缩放。
  {
    const inst = make(400, 600, 0.5);
    inst.toggleZoom();
    send(inst, DOWN, [point(1, 200, 275)], [point(1, 200, 275)]);
    send(inst, DOWN, [point(1, 200, 275), point(2, 200, 325)], [point(2, 200, 325)]);
    send(inst, MOVE, [point(1, 220, 275), point(2, 220, 325)],
      [point(1, 220, 275), point(2, 220, 325)]);
    send(inst, UP, [point(1, 220, 275)], [point(2, 220, 325)]);
    const baseX = inst.offsetX;
    const baseY = inst.offsetY;
    send(inst, MOVE, [point(1, 250, 305)], [point(1, 250, 305)]);
    near(inst.scaleValue, 2.5, '接力单指不得改变缩放', 1e-4);
    near(inst.offsetX, baseX + 30, '两指变单指后 X 需连续移动');
    near(inst.offsetY, baseY + 30, '两指变单指后 Y 需连续移动');
  }

  // 4. 单指 1:1 移动、到边界钳制、反向立即回拖且松手保留。
  {
    const inst = make(300, 600, 0.5);
    inst.toggleZoom();
    send(inst, DOWN, [point(1, 100, 100)], [point(1, 100, 100)]);
    send(inst, MOVE, [point(1, 120, 130)], [point(1, 120, 130)]);
    near(inst.offsetX, 20, '单指 X 需 1:1 移动');
    near(inst.offsetY, 30, '单指 Y 需 1:1 移动');
    send(inst, MOVE, [point(1, 1000, 130)], [point(1, 1000, 130)]);
    near(inst.offsetX, 225, '右侧边界需钳制在 225');
    send(inst, MOVE, [point(1, 950, 130)], [point(1, 950, 130)]);
    near(inst.offsetX, 175, '边界回拖需立即反向移动');
    send(inst, UP, [], [point(1, 950, 130)]);
    near(inst.offsetX, 175, '松手后需保留位移');
    near(inst.offsetY, 30, '松手后需保留位移');
    near(inst.scaleValue, 2.5, '松手后需保留缩放');
  }

  // 5. TouchType.Cancel 仅结束触点跟踪，不得还原缩放或位移。
  {
    const inst = make(300, 600, 0.5);
    send(inst, DOWN, [point(1, 150, 250)], [point(1, 150, 250)]);
    send(inst, DOWN, [point(1, 150, 250), point(2, 150, 350)], [point(2, 150, 350)]);
    send(inst, MOVE, [point(1, 150, 200), point(2, 150, 400)],
      [point(1, 150, 200), point(2, 150, 400)]);
    near(inst.scaleValue, 2, '双指放大到 2 倍', 1e-4);
    send(inst, CANCEL, [point(1, 150, 200), point(2, 150, 400)],
      [point(1, 150, 200), point(2, 150, 400)]);
    near(inst.scaleValue, 2, '取消不得还原缩放', 1e-4);
    near(inst.offsetX, 0, '取消不得改变居中位移');
    send(inst, DOWN, [point(3, 100, 100)], [point(3, 100, 100)]);
    send(inst, MOVE, [point(3, 130, 120)], [point(3, 130, 120)]);
    near(inst.offsetX, 30, '取消后单指仍可移动');
    near(inst.offsetY, 20, '取消后单指仍可移动');
    send(inst, CANCEL, [point(3, 130, 120)], [point(3, 130, 120)]);
    near(inst.scaleValue, 2, '取消不得还原缩放', 1e-4);
    near(inst.offsetX, 30, '取消不得还原 X 位移');
    near(inst.offsetY, 20, '取消不得还原 Y 位移');
  }

  // 6. 横长图按 Contain 后的可见高度限制 Y，不能按视口高度放大可拖动范围。
  {
    const inst = make(400, 300, 4);
    inst.toggleZoom();
    send(inst, DOWN, [point(1, 200, 150)], [point(1, 200, 150)]);
    send(inst, MOVE, [point(1, 230, 240)], [point(1, 230, 240)]);
    near(inst.scaleValue, 2.5, '横长图缩放保持 2.5 倍');
    near(inst.offsetX, 30, '横长图 X 可正常拖动');
    near(inst.offsetY, 0, '横长图放大不足以纵向溢出时 Y 必须为 0');
    send(inst, UP, [], [point(1, 230, 240)]);

    const wide = make(400, 300, 4);
    send(wide, DOWN, [point(1, 200, 125)], [point(1, 200, 125)]);
    send(wide, DOWN, [point(1, 200, 125), point(2, 200, 175)], [point(2, 200, 175)]);
    send(wide, MOVE, [point(1, 200, 50), point(2, 200, 250)],
      [point(1, 200, 50), point(2, 200, 250)]);
    near(wide.scaleValue, 4, '横长图双指可放大到 4 倍', 1e-4);
    send(wide, UP, [point(1, 200, 50)], [point(2, 200, 250)]);
    send(wide, MOVE, [point(1, 230, 140)], [point(1, 230, 140)]);
    near(wide.offsetY, 50, '横长图放大后 Y 需按可见高度钳制在 50');
    near(wide.offsetX, 30, '横长图放大后 X 正常移动');
  }
}

function verify(source) {
  verifyStatic(source);
  verifyBehavior(compileComponent(source));
}

function mutate(source, before, after, label) {
  const next = source.replace(before, after);
  assert.notEqual(next, source, '自测未命中变异 ' + label);
  return next;
}

const source = read(COMPONENT);
verify(source);

if (process.argv.includes('--self-test')) {
  const cases = [
    ['.monopolizeEvents(true)', '.monopolizeEvents(false)', '固定视口独占触摸'],
    ['distanceThreshold: 3', 'distanceThreshold: 100000', '连续短拖不得识别成双击'],
    ['TapGesture({ count: 2, distanceThreshold: 3 })', 'PanGesture({ count: 2 })', '双击手势保留'],
    ['.onTouch((event: TouchEvent): void => { this.handleImageTouch(event); })',
      '.onTouch((_event: TouchEvent): void => { this.toggleZoom(); })', '统一触摸入口'],
    ['this.imageAspect = info.width / info.height;', 'this.imageAspect = info.height / info.width;', '原图宽高比'],
    ['const target: number = span >= 6 && this.distance >= 6 ? scale * span / this.distance : scale;',
      'const target: number = scale;', '双指缩放倍率'],
    ['    this.distance = span;\n  }\n\n  private resetOffset',
      '    this.distance = span + 1;\n  }\n\n  private resetOffset', '同距双指不缩小'],
    ['    this.firstId = a;\n    this.secondId = b;',
      '    if (event.type !== TouchType.Up) {\n      this.firstId = a;\n      this.secondId = b;\n    }', '两指变单指接力'],
    ['this.offsetX = x - cx - (this.focusX - cx - this.offsetX) * ratio;',
      'this.offsetX = this.offsetX;', '单指 1:1 移动'],
    ['    this.focusX = x;\n    this.focusY = y;',
      '    const maxFocusX: number = Math.max(0, (Math.min(this.viewWidth, this.viewHeight * '
      + '(this.imageAspect > 0 ? this.imageAspect : 1)) * this.scaleValue - this.viewWidth) / 2);\n'
      + '    if (Math.abs(this.offsetX) < maxFocusX) {\n      this.focusX = x;\n    }\n    this.focusY = y;',
      '边界回拖'],
    ['    if (event.type === TouchType.Cancel) {\n      this.resetTouches();\n      return;\n    }',
      '    if (event.type === TouchType.Cancel) {\n      this.restore();\n      return;\n    }', '取消不还原'],
    ['    const width: number = aspect > 0 ? Math.min(this.viewWidth, this.viewHeight * aspect) : this.viewWidth;\n'
      + '    const height: number = aspect > 0 ? Math.min(this.viewHeight, this.viewWidth / aspect) : this.viewHeight;',
      '    const width: number = this.viewWidth;\n    const height: number = this.viewHeight;', '横长图 Y 边界']
  ];
  for (const [before, after, label] of cases) {
    assert.throws(() => verify(mutate(source, before, after, label)), assert.AssertionError, '自测未检出回归 ' + label);
  }
  console.log('[self-test] 通过：' + cases.length + ' 个手势源码故障注入均被捕获');
}

console.log('PASS 手机历史图片手势：固定视口垄断触摸/统一 handleImageTouch/2.5 倍缩放/同距双指拖动/两指变单指接力/单指 1:1 与边界回拖/取消不还原/横长图 Y 边界');