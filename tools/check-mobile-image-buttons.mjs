#!/usr/bin/env node
/**
 * 手机历史图片复制/保存按钮门禁：
 * 静态核对 MobileHistoryImage.ets 与 mobile_image_actions.json，并在隔离 VM 中执行真实组件方法：
 * 仅显式点击复制/保存才回调宿主、忙态阻止重复、空源/非图片态/非法动作拦截、回调异常不外抛、不引入 IO/日志/网络。
 * 用法：node tools/check-mobile-image-buttons.mjs [--self-test]
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const COMPONENT = 'phone/src/main/ets/mobile/MobileHistoryImage.ets';
const RESOURCE = 'phone/src/main/resources/base/element/mobile_image_actions.json';
const SOURCE_A = 'data:image/png;base64,AAAA';

const EXPECTED_STRINGS = {
  mobile_image_action_copy: '复制',
  mobile_image_action_save: '保存',
  mobile_image_action_copy_a11y: '复制图片',
  mobile_image_action_save_a11y: '保存图片',
  mobile_image_action_saved: '已保存',
  mobile_image_action_copied: '已复制',
  mobile_image_action_failed: '操作失败，请重试',
  mobile_image_action_too_large: '图片过大，无法处理'
};

function verifyResources(source, resourceText) {
  let parsed;
  try {
    parsed = JSON.parse(resourceText);
  } catch {
    assert.fail('mobile_image_actions.json 不是合法 JSON');
  }
  assert.ok(parsed && Array.isArray(parsed.string), '资源格式必须为 { string: [...] }');
  const entries = new Map();
  for (const entry of parsed.string) {
    assert.ok(entry && typeof entry.name === 'string' && typeof entry.value === 'string', '资源条目需包含字符串 name/value');
    assert.ok(/^mobile_image_action_[a-z0-9_]+$/.test(entry.name), '资源名需使用 mobile_image_action_ 前缀: ' + entry.name);
    assert.ok(!entries.has(entry.name), '资源名重复: ' + entry.name);
    assert.ok(entry.value.trim().length > 0, '资源值不能为空: ' + entry.name);
    assert.match(entry.value, /[\u4e00-\u9fff]/, '资源值需为中文: ' + entry.name);
    assert.ok(entry.value.length <= 20, '提示文字需简明: ' + entry.name);
    entries.set(entry.name, entry.value);
  }
  for (const [name, value] of Object.entries(EXPECTED_STRINGS)) {
    assert.ok(entries.has(name), '缺少中文资源 ' + name);
    assert.equal(entries.get(name), value, '中文资源文案不符 ' + name);
  }
  assert.equal(entries.size, Object.keys(EXPECTED_STRINGS).length, '资源清单需与约定一致');
  const used = new Set([...source.matchAll(/\$r\('app\.string\.(mobile_image_action_[a-z0-9_]+)'\)/g)].map((m) => m[1]));
  for (const name of used) assert.ok(entries.has(name), '组件引用了未定义资源 ' + name);
  for (const name of ['mobile_image_action_copy', 'mobile_image_action_save',
    'mobile_image_action_copy_a11y', 'mobile_image_action_save_a11y']) {
    assert.ok(used.has(name), '按钮资源未被组件引用 ' + name);
  }
}

function methodBlock(source, name) {
  const match = new RegExp('^  (?:private )?(?:async )?' + name + '\\([^\\n]*\\{[\\s\\S]*?^  \\}', 'm').exec(source);
  assert.ok(match, '缺少方法 ' + name);
  return match[0];
}

function verifyStatic(source) {
  const imports = [...source.matchAll(/^import\s+[^\n]+;$/gm)].map((m) => m[0]);
  assert.equal(imports.length, 4, '仅允许已有依赖和纯展示的系统材质底栏');
  assert.ok(imports.includes("import { MobileSheetActions } from './MobileSheetActions';"));
  assert.equal((source.match(/MobileSheetActions\(\{/g) ?? []).length, 3, '图片、识别中和识别结果均需光感底栏');
  assert.ok(!source.includes('MobileImageActions'), '组件不得直接引用 IO 模块 MobileImageActions');
  for (const part of ['console.', 'hilog', 'fetch(', 'http://', 'https://', 'WebSocket', 'requestPermissions',
    'preferences', 'writeFile', 'appendFile', 'fileIo', 'fs.', 'pasteboard', 'setClipboard', 'clipboard',
    'sendMessage', 'sendPrompt', 'upload', 'photoAccessHelper', 'image.createImageSource', 'filePicker',
    'documentPicker', 'saveButton', 'SaveButton']) {
    assert.ok(!source.includes(part), '禁止日志/网络/持久化/自动写入/权限申请：' + part);
  }
  assert.ok(!/\bany\b|\bunknown\b| as [A-Za-z]/.test(source), '遵守 ArkTS 严格子集，禁止 any/unknown/as');
  assert.ok(!/\b(?:const|let)\s*[{[]/.test(source), '禁止解构赋值');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(source), '不得硬编码颜色，需复用主题 token');

  // 新增属性与回调签名。
  assert.match(source, /@Prop\s+actionBusy\s*:\s*boolean\s*=\s*false;/, '@Prop actionBusy: boolean = false');
  assert.match(source, /onImageAction\s*:\s*\(action\s*:\s*string\)\s*=>\s*void/, 'onImageAction 签名需为 (action: string) => void');

  // 仅显式点击触发，禁止生命周期/手势/OCR 自动调用。
  assert.equal((source.match(/this\.requestImageAction\('copy'\)/g) || []).length, 1, '仅复制按钮绑定 copy');
  assert.equal((source.match(/this\.requestImageAction\('save'\)/g) || []).length, 1, '仅保存按钮绑定 save');
  assert.equal((source.match(/this\.onImageAction\(/g) || []).length, 1, 'onImageAction 只允许在 requestImageAction 中调用一次');
  const request = methodBlock(source, 'requestImageAction');
  assert.ok(request.includes('this.onImageAction(action)'), 'requestImageAction 需调用 onImageAction(action)');
  for (const name of ['aboutToAppear', 'aboutToDisappear', 'onSourceChanged', 'startOcr', 'applyOcrResult',
    'applyOcrFailure', 'retryOcr', 'backToImage', 'updateOcrText', 'copyResult', 'insertDraft', 'toggleZoom',
    'handleImageTouch', 'restore']) {
    const block = methodBlock(source, name);
    assert.ok(!block.includes('onImageAction'), name + ' 不得自动触发图片操作');
    assert.ok(!block.includes('requestImageAction'), name + ' 不得自动触发图片操作');
  }
  assert.ok(!source.includes('onImageAction(action);') || request.includes('onImageAction(action)'), '回调仅限显式请求');

  // 忙态与输入守卫。
  assert.ok(request.includes('if (this.actionBusy || this.source.length === 0) {'), '忙态与空源必须拦截');
  assert.ok(request.includes("if (action !== 'copy' && action !== 'save') {"), '只允许 copy/save 动作');
  assert.ok(request.includes('if (this.ocrPhase !== OCR_PHASE_IDLE) {'), '仅图片态允许操作');
  assert.ok(request.includes('try {') && request.includes('} catch (_err) {'), '宿主回调异常不得外抛');

  // 底部图片态四项同排：放大/还原、复制、保存、提取文字，紧凑无截字，主次色与系统光感一致。
  const zoomAt = source.indexOf("Text(this.zoomed() ? $r('app.string.mobile_history_image_zoom_out')");
  assert.ok(zoomAt > 0, '缺少图片态放大/还原按钮');
  const toolbarAt = source.lastIndexOf('Row({ space: 8 }) {', zoomAt);
  assert.ok(source.includes('@Prop previewOnly: boolean = false;'));
  assert.ok(source.includes('if (!this.previewOnly && this.ocrPhase === OCR_PHASE_IDLE) {\n        MobileSheetActions'));
  const toolbarEnd = source.indexOf("} else if (!this.previewOnly && this.ocrPhase !== OCR_PHASE_READY) {", zoomAt);
  assert.ok(toolbarAt >= 0 && toolbarEnd > zoomAt, '缺少图片态底部四按钮同排');
  const toolbar = source.slice(toolbarAt, toolbarEnd);
  const order = ["mobile_history_image_zoom_out", 'mobile_image_action_copy', 'mobile_image_action_save', 'mobile_image_ocr_extract'];
  let cursor = -1;
  for (const key of order) {
    const at = toolbar.indexOf(key);
    assert.ok(at > cursor, '底部按钮顺序需为 放大/还原、复制、保存、提取文字: ' + key);
    cursor = at;
  }
  const buttons = toolbar.split('Button() {').slice(1);
  assert.equal(buttons.length, 4, '底部图片态必须恰好四个按钮');
  for (const button of buttons) {
    assert.ok(button.includes('.height(44)'), '四个按钮需同高 44');
    assert.ok(button.includes('.maxLines(1)'), '按钮文字需单行不换行截字');
  }
  assert.ok(buttons[0].includes('.layoutWeight(1)'), '放大/还原按钮保持紧凑权重 1');
  assert.ok(buttons[3].includes('.layoutWeight(2)'), '提取文字为主要按钮，右侧保留更多宽度');
  for (const index of [1, 2]) {
    assert.ok(!buttons[index].includes('layoutWeight'), '复制/保存按钮按内容紧凑排列');
    assert.ok(buttons[index].includes('.padding({ left: 12, right: 12 })'), '复制/保存按钮需紧凑内边距且不截字');
    assert.ok(buttons[index].includes('.enabled(!this.actionBusy)'), '忙态需禁用复制/保存按钮');
    assert.ok(buttons[index].includes('neutralTint()') && buttons[index].includes('actionButtonMaterial(neutralTint())'),
      '复制/保存沿用次要色与系统沉浸光感');
  }
  assert.ok(buttons[1].includes("$r('app.string.mobile_image_action_copy_a11y')"), '复制按钮需无障碍全称');
  assert.ok(buttons[2].includes("$r('app.string.mobile_image_action_save_a11y')"), '保存按钮需无障碍全称');
  assert.ok(buttons[0].includes('.onClick((): void => { this.toggleZoom(); })'), '放大/还原行为需保留');
  assert.ok(buttons[3].includes('accentTint()') && buttons[3].includes('actionButtonMaterial(accentTint())'),
    '提取文字保持主要色与系统沉浸光感');
  assert.ok(buttons[3].includes('.onClick((): void => { this.startOcr(); })'), '提取文字行为需保留');
  assert.equal((source.match(/\.onClick\(\(\): void => \{ this\.startOcr\(\); \}\)/g) || []).length, 1, '只允许提取文字按钮触发 startOcr');
  assert.ok(source.includes('Image(this.source)') && source.includes('TapGesture({ count: 2, distanceThreshold: 3 })'),
    '图片手势与双击缩放不得破坏');
  assert.ok(source.includes('TextArea({ text: this.ocrText'), 'OCR 编辑态不得改动');
  assert.ok(source.indexOf('app.string.mobile_image_ocr_insert') < source.indexOf('TextArea({'), 'OCR 编辑操作区不得改动');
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
  const code = header + '\n' + body + '\n({ MobileHistoryImage, OCR_PHASE_IDLE, OCR_PHASE_BUSY, OCR_PHASE_READY });';
  try {
    return stripTypeScriptTypes(code);
  } catch {
    return stripTypeScriptTypes(code, { mode: 'transform' });
  }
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

function createHarness(js) {
  const mon = { actions: [], throwOnAction: false };
  const api = runInNewContext(js, {
    $r: (key) => key,
    immersiveMaterialSupported: () => true,
    OcrService: { recognizeDataUrl: () => new Promise(() => {}) },
    copyMobileText: () => {}
  });
  const make = (source = SOURCE_A) => {
    const inst = new api.MobileHistoryImage();
    inst.source = source;
    inst.onImageAction = (action) => {
      mon.actions.push(action);
      if (mon.throwOnAction) throw new Error('host failed');
    };
    inst.aboutToAppear();
    mon.actions.length = 0;
    mon.throwOnAction = false;
    return inst;
  };
  return { api, mon, make };
}

function verifyBehavior(js) {
  const { api, mon, make } = createHarness(js);

  // 1. 显式复制/保存各触发一次，参数正确。
  {
    const inst = make();
    assert.equal(mon.actions.length, 0, '挂载不得自动复制或保存');
    inst.requestImageAction('copy');
    assert.deepEqual(mon.actions, ['copy']);
    inst.requestImageAction('save');
    assert.deepEqual(mon.actions, ['copy', 'save']);
    inst.onSourceChanged();
    assert.deepEqual(mon.actions, ['copy', 'save'], '换图不得自动触发');
    assert.equal(inst.mounted, true);
  }

  // 2. 忙态阻止重复操作与两个入口。
  {
    const inst = make();
    inst.actionBusy = true;
    inst.requestImageAction('copy');
    inst.requestImageAction('save');
    assert.equal(mon.actions.length, 0, '忙态必须阻止重复操作');
    inst.actionBusy = false;
    inst.requestImageAction('copy');
    assert.deepEqual(mon.actions, ['copy'], '忙态解除后恢复显式操作');
    mon.actions.length = 0;
  }

  // 3. 空源、非法动作、OCR 非图片态均拦截。
  {
    const inst = make('');
    inst.requestImageAction('copy');
    assert.equal(mon.actions.length, 0, '空源不得触发');
    const inst2 = make();
    for (const bad of ['', 'download', 'COPY', 'saveAll', 'reveal']) inst2.requestImageAction(bad);
    assert.equal(mon.actions.length, 0, '只允许 copy/save');
    inst2.startOcr();
    assert.equal(mon.actions.length, 0, '提取文字不得触发复制或保存');
    inst2.ocrPhase = api.OCR_PHASE_BUSY;
    inst2.requestImageAction('save');
    assert.equal(mon.actions.length, 0, '非图片态不得触发');
    inst2.ocrPhase = api.OCR_PHASE_IDLE;
    inst2.requestImageAction('save');
    assert.deepEqual(mon.actions, ['save']);
    mon.actions.length = 0;
  }

  // 4. 宿主回调异常被吞掉，不破坏组件状态。
  {
    const inst = make();
    mon.throwOnAction = true;
    inst.requestImageAction('copy');
    assert.deepEqual(mon.actions, ['copy']);
    mon.throwOnAction = false;
    inst.requestImageAction('save');
    assert.deepEqual(mon.actions, ['copy', 'save']);
    assert.equal(inst.ocrPhase, api.OCR_PHASE_IDLE);
  }
}

async function verify(source, resourceText, js) {
  verifyStatic(source);
  verifyResources(source, resourceText);
  verifyBehavior(js);
}

const source = read(COMPONENT);
const resourceText = read(RESOURCE);
const js = compileComponent(source);
await verify(source, resourceText, js);

if (process.argv.includes('--self-test')) {
  const expectFail = (mutant, label) => {
    let failed = false;
    try {
      verifyStatic(mutant);
    } catch (error) {
      if (error instanceof assert.AssertionError) failed = true;
      else throw error;
    }
    assert.ok(failed, '自测未检出回归: ' + label);
  };
  const mutate = (before, after, label) => {
    assert.ok(source.includes(before), '自测注入点缺失: ' + label);
    return source.replace(before, after);
  };
  const cases = [
    mutate("if (this.actionBusy || this.source.length === 0) {", 'if (this.source.length === 0) {', '忙态守卫'),
    mutate("if (this.actionBusy || this.source.length === 0) {", 'if (this.actionBusy) {', '空源守卫'),
    mutate("if (action !== 'copy' && action !== 'save') {", 'if (false) {', '动作白名单'),
    mutate('if (this.ocrPhase !== OCR_PHASE_IDLE) {\n      return;\n    }\n    try {\n      this.onImageAction(action);',
      'try {\n      this.onImageAction(action);', '图片态守卫'),
    mutate('try {\n      this.onImageAction(action);\n    } catch (_err) {\n      return;\n    }',
      'this.onImageAction(action);', '回调异常隔离'),
    mutate('onImageAction: (action: string) => void = (_action: string): void => {};',
      'onImageAction: (action: string) => void = (_action: string): void => { this.requestImageAction(_action); };',
      '默认回调不得递归'),
    mutate("@Prop previewOnly: boolean = false;", '@Prop previewOnly: boolean = true;', '普通图片仍显示操作栏'),
    mutate("!this.previewOnly && this.ocrPhase === OCR_PHASE_IDLE", 'this.ocrPhase === OCR_PHASE_IDLE', '计划图片仅预览'),
    mutate("@Prop actionBusy: boolean = false;", '@Prop actionBusy: number = 0;', '忙态属性类型'),
    mutate("        Row({ space: 8 }) {", '        Row({ space: 10 }) {', '按钮紧凑间距'),
    mutate('          .enabled(!this.actionBusy)\n            .accessibilityText($r(\'app.string.mobile_image_action_copy_a11y\'))', '          .accessibilityText($r(\'app.string.mobile_image_action_copy_a11y\'))', '复制忙态禁用'),
    mutate('          .enabled(!this.actionBusy)\n            .accessibilityText($r(\'app.string.mobile_image_action_save_a11y\'))', '          .accessibilityText($r(\'app.string.mobile_image_action_save_a11y\'))', '保存忙态禁用'),
    mutate("          .accessibilityText($r('app.string.mobile_image_action_copy_a11y'))", '', '复制无障碍'),
    mutate("          .accessibilityText($r('app.string.mobile_image_action_save_a11y'))", '', '保存无障碍'),
    mutate("          .layoutWeight(2)\n            .padding(0)", '          .layoutWeight(1)\n            .padding(0)', '右侧保留宽度'),
    mutate("              .maxLines(1)\n            }\n            .height(44)\n            .padding({ left: 12, right: 12 })", '          }\n            .height(44)\n            .padding({ left: 12, right: 12 })', '单行无截字'),
    mutate("          .height(44)\n            .padding({ left: 12, right: 12 })", '          .height(40)\n            .padding({ left: 12, right: 12 })', '同排同高'),
    mutate('        Row({ space: 8 }) {', '        // 复制\n        Row({ space: 8 }) {', '无关注释不触发'),
    mutate("  aboutToAppear(): void {\n    this.materialSupported = immersiveMaterialSupported();",
      "  aboutToAppear(): void {\n    this.onImageAction('copy');\n    this.materialSupported = immersiveMaterialSupported();", '挂载不自动复制'),
    mutate('    this.resetOcrState();\n    this.imageAspect = 0;\n    this.restore();',
      "    this.onImageAction('save');\n    this.resetOcrState();\n    this.imageAspect = 0;\n    this.restore();", '换图不自动保存'),
    mutate('    this.ocrText = value;\n    this.editing = false;\n    this.ocrPhase = OCR_PHASE_READY;',
      "    this.onImageAction('copy');\n    this.ocrText = value;\n    this.editing = false;\n    this.ocrPhase = OCR_PHASE_READY;", '识别不自动复制'),
    mutate("import { copyMobileText } from './MarkdownView';",
      "import { copyMobileText } from './MarkdownView';\nimport { runImageAction } from './MobileImageActions';", '不新增导入'),
    mutate('    OcrService.recognizeDataUrl(source,', '    console.log(source);\n    OcrService.recognizeDataUrl(source,', '禁止日志'),
    mutate("        Text($r('app.string.mobile_image_action_copy'))", '        Text(\'copy\')', '复制按钮资源'),
    mutate("        Text($r('app.string.mobile_image_action_save'))", '        Text(\'save\')', '保存按钮资源'),
    mutate('const HISTORY_MIN_SCALE: number = 1;', 'const HISTORY_MIN_SCALE: number = 1; // as any', '严格子集'),
    mutate(".onClick((): void => { this.startOcr(); })", ".onClick((): void => { this.requestImageAction('save'); })", '提取文字行为保留'),
    mutate('.onClick((): void => { this.toggleZoom(); })', '.onClick((): void => { this.onImageAction(\'copy\'); })', '缩放行为保留')
  ];
  for (const [mutant, label] of cases) expectFail(mutant, label);

  const badResource = JSON.parse(resourceText);
  badResource.string.find((item) => item.name === 'mobile_image_action_copied').value = 'Copied';
  let resourceFailed = false;
  try {
    verifyResources(source, JSON.stringify(badResource));
  } catch (error) {
    if (error instanceof assert.AssertionError) resourceFailed = true;
    else throw error;
  }
  assert.ok(resourceFailed, '自测未检出非中文资源');

  const extraResource = JSON.parse(resourceText);
  extraResource.string.push({ name: 'mobile_image_action_unused', value: '未使用' });
  resourceFailed = false;
  try {
    verifyResources(source, JSON.stringify(extraResource));
  } catch (error) {
    if (error instanceof assert.AssertionError) resourceFailed = true;
    else throw error;
  }
  assert.ok(resourceFailed, '自测未检出冗余资源');

  console.log('[self-test] 通过：' + cases.length + ' 个源码故障注入与 2 个资源变异均被捕获');
}

console.log('PASS 手机历史图片复制/保存按钮：显式触发/忙态防重/空源与动作白名单/异常隔离/四项同排紧凑无截字/无障碍/中文资源/零 IO 日志');