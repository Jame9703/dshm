#!/usr/bin/env node
/**
 * 手机历史图片手动端侧 OCR 门禁：
 * 静态核对 MobileHistoryImage.ets 与 mobile_image_ocr.json，并在隔离 VM 中执行真实组件方法：
 * 单飞并发、过期结果（关闭/换图/重建）、空白与失败重试、编辑预览、复制、插入草稿回调约束与清理。
 * 仅内存模拟 OcrService/copyMobileText/UI 回调，不联网、不触碰设备、凭据或用户数据。
 * 用法：node tools/check-mobile-image-ocr.mjs [--self-test]
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const COMPONENT = 'phone/src/main/ets/mobile/MobileHistoryImage.ets';
const RESOURCE = 'phone/src/main/resources/base/element/mobile_image_ocr.json';
const SOURCE_A = 'data:image/png;base64,AAAA';
const SOURCE_B = 'data:image/jpeg;base64,BBBB';
const OCR_TEXT = '第一行\nSecond line\n第三行';

const EXPECTED_STRINGS = {
  mobile_image_ocr_extract: '提取文字',
  mobile_image_ocr_busy: '正在提取文字…',
  mobile_image_ocr_empty: '未识别到文字',
  mobile_image_ocr_empty_hint: '图片中可能没有文字，可以重试',
  mobile_image_ocr_failed: '文字提取失败',
  mobile_image_ocr_failed_hint: '请重试，或返回图片手动查看',
  mobile_image_ocr_result_title: '识别结果',
  mobile_image_ocr_result_hint: '可编辑',
  mobile_image_ocr_placeholder: '识别结果将显示在这里',
  mobile_image_ocr_back: '返回图片',
  mobile_image_ocr_retry: '重试',
  mobile_image_ocr_copy: '复制',
  mobile_image_ocr_insert: '插入草稿',
  mobile_image_ocr_insert_unavailable: '当前无法插入草稿'
};

function verifyResources(source, resourceText) {
  let parsed;
  try {
    parsed = JSON.parse(resourceText);
  } catch {
    assert.fail('mobile_image_ocr.json 不是合法 JSON');
  }
  assert.ok(parsed && Array.isArray(parsed.string), '资源格式必须为 { string: [...] }');
  const entries = new Map();
  for (const entry of parsed.string) {
    assert.ok(entry && typeof entry.name === 'string' && typeof entry.value === 'string', '资源条目需包含字符串 name/value');
    assert.ok(/^mobile_image_ocr_[a-z0-9_]+$/.test(entry.name), '资源名需使用 mobile_image_ocr_ 前缀: ' + entry.name);
    assert.ok(!entries.has(entry.name), '资源名重复: ' + entry.name);
    assert.ok(entry.value.trim().length > 0, '资源值不能为空: ' + entry.name);
    assert.match(entry.value, /[\u4e00-\u9fff]/, '资源值需为中文: ' + entry.name);
    entries.set(entry.name, entry.value);
  }
  for (const [name, value] of Object.entries(EXPECTED_STRINGS)) {
    assert.ok(entries.has(name), '缺少中文资源 ' + name);
    assert.equal(entries.get(name), value, '中文资源文案不符 ' + name);
  }
  assert.equal(entries.size, Object.keys(EXPECTED_STRINGS).length, '资源清单需与约定一致');
  const used = new Set([...source.matchAll(/\$r\('app\.string\.(mobile_image_ocr_[a-z0-9_]+)'\)/g)].map((m) => m[1]));
  for (const name of used) assert.ok(entries.has(name), '组件引用了未定义资源 ' + name);
  for (const name of entries.keys()) assert.ok(used.has(name), '资源未被组件引用 ' + name);
}

function methodBlock(source, name) {
  const match = new RegExp('^  (?:private )?(?:async )?' + name + '\\([^\\n]*\\{[\\s\\S]*?^  \\}', 'm').exec(source);
  assert.ok(match, '缺少方法 ' + name);
  return match[0];
}

function verifyStatic(source) {
  // 仅额外允许纯展示的图标与 MobileSheetActions 底栏，不新增权限/网络/持久化/日志能力。
  const imports = [...source.matchAll(/^import\s+[^\n]+;$/gm)].map((m) => m[0]);
  assert.equal(imports.length, 5, '仅允许已有依赖、图标与系统材质底栏');
  assert.ok(imports.includes("import { WebUiIcon, WebUiGlyph } from './WebUiIcon';"));
  assert.ok(imports.includes("import { MobileSheetActions } from './MobileSheetActions';"));
  assert.equal((source.match(/MobileSheetActions\(\{/g) ?? []).length, 3, '图片、识别中和识别结果均需光感底栏');
  assert.match(source, /import\s*\{[^}]*\bOcrService\b[^}]*\}\s*from\s*'platform';/, '需从 platform 导入 OcrService');
  assert.match(source, /import\s*\{[^}]*\bcopyMobileText\b[^}]*\}\s*from\s*'\.\/MarkdownView';/, '需复用 MarkdownView 的 copyMobileText');
  for (const part of ['console.', 'hilog', 'fetch(', 'http://', 'https://', 'WebSocket', 'requestPermissions',
    'preferences', 'writeFile', 'appendFile', 'fileIo', 'fs.', 'pasteboard', 'setClipboard', 'clipboard',
    'sendMessage', 'sendPrompt', 'upload']) {
    assert.ok(!source.includes(part), '禁止日志/网络/持久化/自动发送：' + part);
  }
  assert.ok(!/\bany\b|\bunknown\b| as [A-Za-z]/.test(source), '遵守 ArkTS 严格子集，禁止 any/unknown/as');
  assert.ok(!/\b(?:const|let)\s*[{[]/.test(source), '禁止解构赋值');
  assert.ok(!/console|hilog/.test(source), '禁止日志');

  // 历史图片固定视口触摸手势、双击缩放与图片宽高校准必须保留，不再使用 PanGesture/PinchGesture。
  for (const part of ['Image(this.source)', 'TapGesture({ count: 2, distanceThreshold: 3 })', 'this.toggleZoom()',
    'onDecodeFailed', 'mobile_history_image_zoom_in', 'mobile_history_image_zoom_out',
    'HISTORY_MIN_SCALE', 'HISTORY_MAX_SCALE', 'private handleImageTouch(event: TouchEvent): void {',
    '.monopolizeEvents(true)', '.onTouch((event: TouchEvent): void => { this.handleImageTouch(event); })',
    '.scale({ x: this.scaleValue, y: this.scaleValue })',
    '.translate({ x: this.offsetX, y: this.offsetY })']) {
    assert.ok(source.includes(part), '历史图片缩放与手势回归缺失：' + part);
  }
  assert.ok(!/\b(?:PanGesture|PinchGesture)\s*\(/.test(source), '不得在变换后的 Image 上绑定 PanGesture/PinchGesture');
  assert.match(source, /Stack\(\{ alignContent: Alignment\.Center \}\)[\s\S]*?\.monopolizeEvents\(true\)[\s\S]*?\.onTouch\(\(event: TouchEvent\): void => \{ this\.handleImageTouch\(event\); \}\)/,
    '固定视口 Stack 必须绑定单指/双指统一触摸处理');
  const touchBlock = methodBlock(source, 'handleImageTouch');
  for (const part of ['event.touches', 'event.changedTouches', '.x', '.y', '.id', '.type',
    'TouchType.Down', 'TouchType.Move', 'TouchType.Up', 'TouchType.Cancel']) {
    assert.ok(touchBlock.includes(part), 'handleImageTouch 触点处理缺失：' + part);
  }
  for (const field of ['scaleValue', 'offsetX', 'offsetY', 'viewWidth', 'viewHeight', 'imageAspect']) {
    assert.match(source, new RegExp('\\b' + field + '\\s*:\\s*number'), '缺少图片手势字段：' + field);
  }
  assert.match(source, /imageAspect\s*=\s*[^;\n]*\.width\s*\/\s*[^;\n]*\.height/, 'imageAspect 必须取原图宽除以高');
  assert.match(source, /@Prop\s+@Watch\('onSourceChanged'\)\s+source\s*:\s*string/, 'source 需监听换图并清理 OCR 状态');
  assert.match(source, /onInsertText\s*:\s*\(text\s*:\s*string\)\s*=>\s*boolean/, 'onInsertText 回调签名必须为 (text: string) => boolean');
  assert.match(source, /@Prop\s+readOnly\s*:\s*boolean\s*=\s*false;/, '需提供默认关闭的只读属性 readOnly');
  assert.match(source, /@Prop\s+@Watch\('onOcrOpenChanged'\)\s+ocrOpen\s*:\s*boolean\s*=\s*false;/, 'ocrOpen 需默认 false 并监听宿主关闭');
  assert.match(source, /onOcrChange\?:\s*\(open\s*:\s*boolean\)\s*=>\s*void/, 'onOcrChange 需为可选 (open: boolean) => void 回调');
  assert.ok(methodBlock(source, 'startOcr').includes('if (this.actionBusy) {'), 'actionBusy 时需禁止开始 OCR');
  assert.ok(methodBlock(source, 'insertDraft').includes('if (this.readOnly) {'), '只读模式 insertDraft 需拒绝');
  assert.ok(source.includes("if (!this.readOnly) {\n              Button() {\n                Text($r('app.string.mobile_image_ocr_insert'))"),
    '只读模式需隐藏插入草稿按钮');
  assert.ok(methodBlock(source, 'onOcrOpenChanged').includes('this.backToImage();'), '宿主关闭 ocrOpen 时需返回图片清理');
  assert.ok(!methodBlock(source, 'aboutToDisappear').includes('onOcrChange'), '消失时不得回写旧宿主');
  assert.ok(methodBlock(source, 'onSourceChanged').includes('this.resetOcrState();'), '换图清理需保留');

  // OCR 只在手动点击时调用端侧 recognizeDataUrl，并传入当前态校验回调。
  assert.ok(source.includes('OcrService.recognizeDataUrl(source, (): boolean => this.isOcrCurrent(ticket, source))'),
    '必须调用 OcrService.recognizeDataUrl(source, current) 并携带票据与图源校验');
  assert.ok(source.includes("$r('app.string.mobile_image_ocr_extract')"), '缺少“提取文字”入口');
  assert.equal((source.match(/\.onClick\(\(\): void => \{ this\.startOcr\(\); \}\)/g) || []).length, 1,
    '只允许“提取文字”按钮点击触发 startOcr');
  for (const name of ['aboutToAppear', 'aboutToDisappear', 'onSourceChanged', 'applyOcrResult',
    'applyOcrFailure', 'backToImage', 'updateOcrText', 'copyResult', 'insertDraft']) {
    assert.ok(!methodBlock(source, name).includes('startOcr'), name + ' 不得自动调用 startOcr');
  }
  assert.ok(!source.includes('aboutToAppear(): void {\n    this.materialSupported = immersiveMaterialSupported();\n    this.mounted = true;\n    this.resetOcrState();\n    this.startOcr'),
    '打开图片不得自动识别');

  // onInsertText 仅允许在点“插入草稿”时调用，且不自动复制/发送。
  const insertCalls = source.match(/this\.onInsertText\(/g) || [];
  assert.equal(insertCalls.length, 1, 'onInsertText 只允许调用一次');
  assert.ok(methodBlock(source, 'insertDraft').includes('this.onInsertText(text)'), 'onInsertText 只能在 insertDraft 中调用');
  for (const name of ['aboutToAppear', 'aboutToDisappear', 'onSourceChanged', 'startOcr', 'applyOcrResult',
    'applyOcrFailure', 'retryOcr', 'backToImage', 'updateOcrText', 'copyResult', 'dismissKeyboard']) {
    assert.ok(!methodBlock(source, name).includes('onInsertText'), name + ' 不得自动调用 onInsertText');
  }
  assert.equal((source.match(/this\.insertDraft\(\)/g) || []).length, 1, '只有插入草稿按钮触发 insertDraft');
  assert.match(source, /mobile_image_ocr_insert[\s\S]{0,700}this\.insertDraft\(\)/, '插入草稿按钮必须绑定 insertDraft');
  assert.match(source, /mobile_image_ocr_insert_unavailable/, '插入草稿被拒绝时需提示不可用');
  assert.ok(methodBlock(source, 'insertDraft').includes('if (!inserted) {'), '需区分插入成功与失败');
  assert.ok(methodBlock(source, 'insertDraft').includes('this.resetOcrState();'), '插入成功后清理识别结果');
  assert.ok(methodBlock(source, 'insertDraft').includes('this.dismissKeyboard();'), '插入后收起键盘');
  assert.ok(methodBlock(source, 'backToImage').includes('this.dismissKeyboard();'), '返回图片收起键盘');
  assert.ok(methodBlock(source, 'copyResult').includes('copyMobileText(this.getUIContext(), this.ocrText)'), '复制必须复用 copyMobileText');
  assert.ok(!methodBlock(source, 'copyResult').includes('onInsertText'), '复制不得触发插入草稿');

  // 可编辑多行预览、键盘焦点与深浅色系统沉浸材质按钮。
  assert.ok(source.includes('TextArea({ text: this.ocrText, placeholder: $r(\'app.string.mobile_image_ocr_placeholder\') })'), '识别结果需使用可编辑多行 TextArea');
  assert.ok(source.includes('.onChange((value: string): void => { this.updateOcrText(value); })'), '预览编辑需回写 ocrText');
  assert.ok(source.includes('.onEditChange((value: boolean): void => { this.editing = value; })'), '需感知编辑焦点以适配键盘');
  assert.ok(source.includes('getFocusController().clearFocus()'), '需通过焦点控制器收起键盘');
  assert.ok(!source.includes('defaultFocus(true)'), '不得自动弹出键盘');
  assert.ok(source.includes("systemMaterial(actionButtonMaterial(accentTint()))"), '主要按钮需系统沉浸光感材质');
  assert.ok(source.includes("systemMaterial(actionButtonMaterial(neutralTint()))"), '次要按钮需系统沉浸光感材质');
  assert.ok(source.indexOf('app.string.mobile_image_ocr_insert') < source.indexOf('TextArea({'), '识别操作应在编辑区上方，避免键盘遮挡');
  assert.ok(source.includes('immersiveMaterialSupported()'), '需为不支持沉浸材质的系统保留回退底色');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(source), '不得硬编码颜色，需使用 Light/主题 token 适配深浅色');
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
  assert.ok(!/@Builder/.test(body), '自检脚本不支持 @Builder 方法');
  body = body.replace(/@(?:Prop|State|Watch\([^)]*\))\s*/g, '');
  const code = header + '\n' + body +
    '\n({ MobileHistoryImage, OCR_PHASE_IDLE, OCR_PHASE_BUSY, OCR_PHASE_READY, OCR_PHASE_EMPTY, OCR_PHASE_FAILED });';
  try {
    return stripTypeScriptTypes(code);
  } catch {
    return stripTypeScriptTypes(code, { mode: 'transform' });
  }
}

function createDeferred() {
  const deferred = Promise.withResolvers();
  return { promise: deferred.promise, resolve: deferred.resolve, reject: deferred.reject };
}

function createHarness(js) {
  const mon = {
    calls: [], copies: [], inserts: [], toasts: [], focusClears: 0, insertResult: false, insertThrow: false
  };
  const sandbox = {
    OcrService: {
      recognizeDataUrl(source, current) {
        const deferred = createDeferred();
        mon.calls.push({ source, current, resolve: deferred.resolve, reject: deferred.reject });
        return deferred.promise;
      }
    },
    copyMobileText(_ui, value) { mon.copies.push(value); },
    $r(key) { return key; },
    immersiveMaterialSupported() { return true; }
  };
  const api = runInNewContext(js, sandbox);
  const make = (source, preset = {}) => {
    const inst = new api.MobileHistoryImage();
    inst.source = source;
    inst.onInsertText = (text) => {
      mon.inserts.push(text);
      if (mon.insertThrow) throw new Error('parent rejected');
      return mon.insertResult;
    };
    inst.getUIContext = () => ({
      getFocusController: () => ({ clearFocus: () => { mon.focusClears++; } }),
      getPromptAction: () => ({ showToast: (options) => { mon.toasts.push(options.message); } })
    });
    Object.assign(mon, { insertResult: false, insertThrow: false });
    if (preset.insertResult !== undefined) mon.insertResult = preset.insertResult;
    return inst;
  };
  return { api, mon, make };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

async function verifyBehavior(js) {
  const boot = (source = SOURCE_A) => {
    const harness = createHarness(js);
    const inst = harness.make(source);
    inst.aboutToAppear();
    return { api: harness.api, mon: harness.mon, inst };
  };

  // 1. 单飞并发、原文返回、编辑多行预览、复制复用 copyMobileText、插入草稿仅手动且失败提示/成功清理。
  {
    const { api, mon, inst } = boot();
    const P = api;
    assert.equal(inst.ocrPhase, P.OCR_PHASE_IDLE);
    assert.equal(inst.ocrText, '');
    assert.equal(inst.materialSupported, true, '应读取沉浸材质能力');
    inst.startOcr();
    assert.equal(mon.calls.length, 1, '点击后应发起一次端侧识别');
    assert.equal(mon.calls[0].source, SOURCE_A, '必须传入当前图片 data URL');
    assert.equal(inst.ocrPhase, P.OCR_PHASE_BUSY);
    assert.equal(inst.ocrText, '');
    assert.equal(mon.calls[0].current(), true);
    inst.startOcr();
    assert.equal(mon.calls.length, 1, '识别中重复点击必须被防并发拦截');
    assert.equal(mon.calls[0].current(), true);
    mon.calls[0].resolve(OCR_TEXT);
    await flush();
    assert.equal(inst.ocrPhase, P.OCR_PHASE_READY);
    assert.equal(inst.ocrText, OCR_TEXT, '成功必须原样返回原文');
    assert.equal(mon.calls[0].current(), false, '完成后 current 应失效');
    assert.equal(mon.copies.length, 0, '识别成功不得自动复制');
    assert.equal(mon.inserts.length, 0, '识别成功不得自动插入草稿');
    assert.equal(mon.toasts.length, 0);
    inst.updateOcrText('修改后\n第二行');
    assert.equal(inst.ocrText, '修改后\n第二行', '编辑预览需可改写多行文本');
    inst.copyResult();
    assert.deepEqual(mon.copies, ['修改后\n第二行'], '复制当前编辑文本');
    assert.equal(mon.inserts.length, 0, '复制不得调用 onInsertText');
    mon.insertResult = false;
    inst.insertDraft();
    assert.deepEqual(mon.inserts, ['修改后\n第二行'], '仅点击插入草稿时才调用 onInsertText');
    assert.equal(inst.ocrPhase, P.OCR_PHASE_READY, '插入不可用时保留预览');
    assert.equal(inst.ocrText, '修改后\n第二行');
    assert.deepEqual(mon.toasts, ['app.string.mobile_image_ocr_insert_unavailable'], '返回 false 必须提示不可用');
    mon.insertResult = true;
    inst.insertDraft();
    assert.equal(mon.inserts.length, 2);
    assert.equal(inst.ocrPhase, P.OCR_PHASE_IDLE, '插入成功后由父级关闭浮窗并清理状态');
    assert.equal(inst.ocrText, '', '插入成功后清理识别结果');
    assert.ok(mon.focusClears >= 1, '插入成功后收起键盘焦点');
  }

  // 2. 失败/空白可重试、空白禁止复制与插入、编辑清空后禁止插入、空图源不调用。
  {
    const { api, mon, inst } = boot();
    const P = api;
    inst.startOcr();
    mon.calls[0].resolve('  \n\t ');
    await flush();
    assert.equal(inst.ocrPhase, P.OCR_PHASE_EMPTY, '空白结果进入可重试空白态');
    assert.equal(inst.ocrText, '', '空白结果不得保留');
    inst.copyResult();
    inst.insertDraft();
    assert.equal(mon.copies.length, 0);
    assert.equal(mon.inserts.length, 0);
    inst.retryOcr();
    assert.equal(mon.calls.length, 2, '空白态可重试');
    assert.equal(inst.ocrPhase, P.OCR_PHASE_BUSY);
    mon.calls[1].reject(new Error('ocr failed'));
    await flush();
    assert.equal(inst.ocrPhase, P.OCR_PHASE_FAILED, '识别异常进入可重试失败态');
    assert.equal(inst.ocrText, '');
    mon.insertResult = true;
    inst.insertDraft();
    assert.equal(mon.inserts.length, 0, '失败态不得插入');
    inst.retryOcr();
    assert.equal(mon.calls.length, 3, '失败态可重试');
    mon.calls[2].resolve('恢复文本');
    await flush();
    assert.equal(inst.ocrPhase, P.OCR_PHASE_READY);
    assert.equal(inst.ocrText, '恢复文本');
    inst.retryOcr();
    assert.equal(mon.calls.length, 3, '就绪态不得重试覆盖结果');
    inst.updateOcrText(' \n ');
    mon.insertResult = true;
    inst.insertDraft();
    inst.copyResult();
    assert.equal(mon.inserts.length, 0, '编辑为空或纯空白时禁止插入');
    assert.equal(mon.copies.length, 0, '编辑为空或纯空白时禁止复制');
    const empty = boot('');
    empty.inst.startOcr();
    assert.equal(empty.mon.calls.length, 0, '空图源不得调用 OCR');
  }

  // 3. 关闭浮窗：current 立即失效、清理结果、迟到成功/失败均不得回写、关闭后不得再发起。
  {
    const { api, mon, inst } = boot();
    const P = api;
    inst.startOcr();
    const call = mon.calls[0];
    assert.equal(call.current(), true);
    inst.aboutToDisappear();
    assert.equal(call.current(), false, '关闭后 current 立即返回 false');
    assert.equal(inst.ocrPhase, P.OCR_PHASE_IDLE);
    assert.equal(inst.ocrText, '');
    call.resolve('关闭后的迟到结果');
    await flush();
    assert.equal(inst.ocrPhase, P.OCR_PHASE_IDLE);
    assert.equal(inst.ocrText, '', '关闭后的迟到结果不得写回');
    assert.equal(mon.inserts.length, 0);
    inst.startOcr();
    assert.equal(mon.calls.length, 1, '已关闭组件不得再发起识别');
    const ready = boot();
    ready.inst.startOcr();
    ready.mon.calls[0].resolve('关闭前文本');
    await flush();
    assert.equal(ready.inst.ocrText, '关闭前文本');
    ready.inst.aboutToDisappear();
    assert.equal(ready.inst.ocrText, '', '关闭时清理已识别文本');
    assert.equal(ready.inst.ocrPhase, P.OCR_PHASE_IDLE);
  }

  // 4. 换图：旧请求失效、状态与缩放复位、新图重新识别、旧结果不污染新请求。
  {
    const { api, mon, inst } = boot(SOURCE_A);
    const P = api;
    inst.toggleZoom();
    inst.offsetX = 12;
    inst.startOcr();
    const first = mon.calls[0];
    inst.source = SOURCE_B;
    inst.onSourceChanged();
    assert.equal(first.current(), false, '换图后旧请求 current 必须为 false');
    assert.equal(inst.ocrPhase, P.OCR_PHASE_IDLE);
    assert.equal(inst.ocrText, '');
    assert.equal(inst.editing, false);
    assert.equal(inst.scaleValue, 1, '换图应复位图片缩放');
    assert.equal(inst.offsetX, 0);
    first.resolve('旧图文字');
    await flush();
    assert.equal(inst.ocrPhase, P.OCR_PHASE_IDLE);
    assert.equal(inst.ocrText, '', '换图后旧图结果不得写回');
    inst.startOcr();
    assert.equal(mon.calls.length, 2);
    assert.equal(mon.calls[1].source, SOURCE_B, '换图后必须识别新图');
    mon.calls[1].resolve('新图文字');
    await flush();
    assert.equal(inst.ocrText, '新图文字');
    inst.source = SOURCE_A;
    inst.onSourceChanged();
    assert.equal(inst.ocrText, '', '就绪后换图也要清理结果');
    assert.equal(inst.ocrPhase, P.OCR_PHASE_IDLE);
    inst.startOcr();
    inst.source = SOURCE_B;
    inst.onSourceChanged();
    inst.startOcr();
    assert.equal(mon.calls.length, 4);
    assert.equal(mon.calls[2].current(), false);
    assert.equal(mon.calls[3].current(), true);
    mon.calls[2].resolve('过期旧图结果');
    await flush();
    assert.equal(inst.ocrPhase, P.OCR_PHASE_BUSY, '旧图结果不得结束新图识别');
    assert.equal(inst.ocrText, '');
    mon.calls[3].resolve('新图有效结果');
    await flush();
    assert.equal(inst.ocrPhase, P.OCR_PHASE_READY);
    assert.equal(inst.ocrText, '新图有效结果');
  }

  // 5. 返回图片取消识别、键盘收起、新旧请求竞态（旧成功/旧失败均不得覆盖新请求）、非就绪态禁止改写文本。
  {
    const { api, mon, inst } = boot();
    const P = api;
    inst.startOcr();
    const old = mon.calls[0];
    inst.backToImage();
    assert.equal(old.current(), false, '返回图片后旧请求 current 必须为 false');
    assert.equal(inst.ocrPhase, P.OCR_PHASE_IDLE);
    assert.ok(mon.focusClears >= 1, '返回图片需收起键盘');
    inst.startOcr();
    const fresh = mon.calls[1];
    assert.equal(old.current(), false);
    assert.equal(fresh.current(), true);
    old.resolve('旧结果');
    await flush();
    assert.equal(inst.ocrPhase, P.OCR_PHASE_BUSY, '旧成功结果不得结束新请求');
    assert.equal(inst.ocrText, '');
    fresh.resolve('新结果');
    await flush();
    assert.equal(inst.ocrPhase, P.OCR_PHASE_READY);
    assert.equal(inst.ocrText, '新结果');
    inst.backToImage();
    inst.startOcr();
    const stale = mon.calls[2];
    inst.backToImage();
    inst.startOcr();
    const active = mon.calls[3];
    stale.reject(new Error('stale failure'));
    await flush();
    assert.equal(inst.ocrPhase, P.OCR_PHASE_BUSY, '旧失败结果不得结束新请求');
    assert.equal(inst.ocrText, '');
    assert.equal(active.current(), true);
    active.resolve('有效结果');
    await flush();
    assert.equal(inst.ocrText, '有效结果');
    inst.backToImage();
    inst.updateOcrText('非就绪态不得写入');
    assert.equal(inst.ocrText, '', '非就绪态 onChange 不得写回文本');
  }

  // 6. 子组件重建：旧实例异步结果与失败不得影响新实例。
  {
    const harness = createHarness(js);
    const P = harness.api;
    const oldInst = harness.make(SOURCE_A);
    oldInst.aboutToAppear();
    oldInst.startOcr();
    const oldCall = harness.mon.calls[0];
    oldInst.aboutToDisappear();
    const newInst = harness.make(SOURCE_A);
    newInst.aboutToAppear();
    assert.equal(oldCall.current(), false, '重建后旧实例 current 必须为 false');
    newInst.startOcr();
    const newCall = harness.mon.calls[1];
    assert.equal(newCall.current(), true);
    oldCall.resolve('旧组件结果');
    await flush();
    assert.equal(oldInst.ocrText, '', '旧实例不得保留迟到结果');
    assert.equal(oldInst.ocrPhase, P.OCR_PHASE_IDLE);
    assert.equal(newInst.ocrPhase, P.OCR_PHASE_BUSY, '旧实例结果不得影响重建后的新实例');
    assert.equal(newInst.ocrText, '');
    oldCall.reject(new Error('late reject'));
    await flush();
    assert.equal(newInst.ocrPhase, P.OCR_PHASE_BUSY, '旧实例失败不得影响重建后的新实例');
    newCall.resolve('新组件结果');
    await flush();
    assert.equal(newInst.ocrPhase, P.OCR_PHASE_READY);
    assert.equal(newInst.ocrText, '新组件结果');
  }

  // 7. 父级插入回调抛异常时按不可用提示处理，保留预览且不关闭。
  {
    const { api, mon, inst } = boot();
    const P = api;
    inst.startOcr();
    mon.calls[0].resolve('可插入文本');
    await flush();
    mon.insertThrow = true;
    inst.insertDraft();
    assert.equal(mon.inserts.length, 1);
    assert.equal(inst.ocrPhase, P.OCR_PHASE_READY);
    assert.equal(inst.ocrText, '可插入文本');
    assert.deepEqual(mon.toasts, ['app.string.mobile_image_ocr_insert_unavailable']);
  }

  // 8. 独立模式默认值完全兼容：只读关闭、OCR 联动关闭且无回调时不报错。
  {
    const { api, mon, inst } = boot();
    const P = api;
    assert.equal(inst.readOnly, false, '默认非只读');
    assert.equal(inst.ocrOpen, false, '默认宿主联动关闭');
    assert.equal(inst.onOcrChange, undefined, '独立模式可不传 onOcrChange');
    inst.startOcr();
    mon.calls[0].resolve(OCR_TEXT);
    await flush();
    assert.equal(inst.ocrPhase, P.OCR_PHASE_READY);
    assert.equal(inst.ocrText, OCR_TEXT);
    mon.insertResult = true;
    inst.insertDraft();
    assert.equal(mon.inserts.length, 1, '独立模式保留插入草稿');
    assert.equal(inst.ocrPhase, P.OCR_PHASE_IDLE);
  }

  // 9. 只读模式：隐藏插入草稿并拒绝 insertDraft，但复制文字仍可用。
  {
    const { api, mon, inst } = boot();
    const P = api;
    inst.readOnly = true;
    inst.startOcr();
    mon.calls[0].resolve(OCR_TEXT);
    await flush();
    inst.copyResult();
    assert.deepEqual(mon.copies, [OCR_TEXT], '只读模式复制文字仍可用');
    mon.insertResult = true;
    inst.insertDraft();
    assert.equal(mon.inserts.length, 0, '只读模式 insertDraft 必须拒绝');
    assert.equal(inst.ocrPhase, P.OCR_PHASE_READY, '拒绝后保留只读预览');
    assert.equal(inst.ocrText, OCR_TEXT);
    inst.readOnly = false;
    inst.insertDraft();
    assert.equal(mon.inserts.length, 1, '解除只读后恢复插入');
    assert.equal(inst.ocrPhase, P.OCR_PHASE_IDLE);
  }

  // 10. 宿主联动：开始识别通知 true，返回图片/插入成功通知 false，宿主关闭清理票据且不循环。
  {
    const { api, mon, inst } = boot();
    const P = api;
    const events = [];
    inst.onOcrChange = (open) => { events.push(open); };
    inst.startOcr();
    assert.deepEqual(events, [true], '点击识别开始时通知 true');
    inst.backToImage();
    assert.deepEqual(events, [true, false], '返回图片时通知 false');
    inst.startOcr();
    const first = mon.calls[1];
    assert.equal(first.current(), true);
    inst.ocrOpen = false;
    inst.onOcrOpenChanged();
    assert.equal(first.current(), false, '宿主关闭后票据立即失效');
    assert.equal(inst.ocrPhase, P.OCR_PHASE_IDLE);
    assert.deepEqual(events, [true, false, true], '宿主主动关闭不回声通知，避免循环');
    first.resolve('宿主关闭后的迟到结果');
    await flush();
    assert.equal(inst.ocrPhase, P.OCR_PHASE_IDLE);
    assert.equal(inst.ocrText, '', '宿主关闭后迟到结果不得回写');
    inst.startOcr();
    mon.calls[2].resolve('可清理文本');
    await flush();
    assert.equal(inst.ocrPhase, P.OCR_PHASE_READY);
    inst.ocrOpen = false;
    inst.onOcrOpenChanged();
    assert.equal(inst.ocrPhase, P.OCR_PHASE_IDLE, '宿主在有结果时关闭需清理结果');
    assert.equal(inst.ocrText, '');
    assert.equal(inst.editing, false);
    assert.deepEqual(events, [true, false, true, true], '有结果时宿主关闭同样不回声');
    inst.startOcr();
    mon.calls[3].resolve('插入成功文本');
    await flush();
    mon.insertResult = true;
    inst.insertDraft();
    assert.deepEqual(events, [true, false, true, true, true, false], '插入成功返回图片通知 false');

    // 宿主回声更新自身 ocrOpen 时不触发循环。
    let hostOpen = false;
    const loopLog = [];
    let watches = 0;
    const linked = boot().inst;
    linked.onOcrChange = (open) => {
      loopLog.push(open);
      if (hostOpen === open) return;
      hostOpen = open;
      linked.ocrOpen = open;
      watches++;
      linked.onOcrOpenChanged();
    };
    linked.startOcr();
    assert.deepEqual(loopLog, [true], '宿主同步开启一次');
    linked.backToImage();
    assert.deepEqual(loopLog, [true, false], '返回图片只回落一次');
    assert.equal(linked.ocrPhase, P.OCR_PHASE_IDLE);
    assert.equal(watches, 2);

    // 识别中宿主改为 false 时直接清理且不触发回调环。
    const closing = boot().inst;
    let closeEvents = 0;
    closing.onOcrChange = () => { closeEvents++; };
    closing.startOcr();
    const started = closeEvents;
    closing.ocrOpen = false;
    closing.onOcrOpenChanged();
    assert.equal(closeEvents, started, '宿主关闭清理不回调宿主');
    assert.equal(closing.ocrPhase, P.OCR_PHASE_IDLE);

    // 识别中重试同样保持宿主开启通知。
    const retry = boot();
    const retryEvents = [];
    retry.inst.onOcrChange = (open) => { retryEvents.push(open); };
    retry.inst.startOcr();
    retry.mon.calls[0].reject(new Error('first'));
    await flush();
    retry.inst.retryOcr();
    assert.deepEqual(retryEvents, [true, true], '重试开始仍通知 true');
    retry.inst.backToImage();
    assert.deepEqual(retryEvents, [true, true, false]);
  }

  // 11. actionBusy 时禁止开始 OCR 且不通知宿主；可恢复。
  {
    const { api, mon, inst } = boot();
    const P = api;
    const events = [];
    inst.onOcrChange = (open) => { events.push(open); };
    inst.actionBusy = true;
    inst.startOcr();
    assert.equal(mon.calls.length, 0, 'actionBusy 时不得调用 OCR');
    assert.equal(inst.ocrPhase, P.OCR_PHASE_IDLE);
    assert.equal(events.length, 0, 'actionBusy 时不得通知开启');
    inst.retryOcr();
    assert.equal(mon.calls.length, 0);
    inst.actionBusy = false;
    inst.startOcr();
    assert.equal(mon.calls.length, 1, '忙态解除后可开始识别');
    assert.deepEqual(events, [true]);
    inst.aboutToDisappear();
    assert.deepEqual(events, [true], 'disappear 不得回写旧宿主');
  }
}

async function verify(source, resourceText) {
  verifyResources(source, resourceText);
  verifyStatic(source);
  const js = compileComponent(source);
  await verifyBehavior(js);
}

function mutate(source, before, after, label) {
  const next = source.replace(before, after);
  assert.notEqual(next, source, '自测未命中变异 ' + label);
  return next;
}

const source = read(COMPONENT);
const resourceText = read(RESOURCE);
await verify(source, resourceText);

if (process.argv.includes('--self-test')) {
  const expectFail = async (mutant, label) => {
    await assert.rejects(() => verify(mutant, resourceText), assert.AssertionError, '自测未检出回归 ' + label);
  };
  const cases = [
    ['if (!this.mounted || this.ocrPhase === OCR_PHASE_BUSY || this.source.length === 0) {',
      'if (!this.mounted || this.source.length === 0) {', '并发单飞守卫'],
    ['    if (!this.isOcrCurrent(ticket, source)) {\n      return;\n    }\n    const value: string = text;',
      '    if (false) {\n      return;\n    }\n    const value: string = text;', '成功结果过期守卫'],
    ['    if (!this.isOcrCurrent(ticket, source)) {\n      return;\n    }\n    this.ocrText = \'\';\n    this.editing = false;\n    this.ocrPhase = OCR_PHASE_FAILED;',
      '    if (false) {\n      return;\n    }\n    this.ocrText = \'\';\n    this.editing = false;\n    this.ocrPhase = OCR_PHASE_FAILED;', '失败结果过期守卫'],
    ['(): boolean => this.isOcrCurrent(ticket, source))', '(): boolean => true)', 'current 回调校验'],
    ['return this.mounted && ticket === this.ocrTicket && this.source === source',
      'return this.mounted && this.source === source', '票据校验'],
    ['  aboutToDisappear(): void {\n    this.mounted = false;\n    this.resetOcrState();\n  }',
      '  aboutToDisappear(): void {\n    this.mounted = false;\n  }', '关闭清理'],
    ['  private onSourceChanged(): void {\n    this.resetOcrState();\n    this.imageAspect = 0;\n    this.restore();\n  }',
      '  private onSourceChanged(): void {\n    this.imageAspect = 0;\n    this.restore();\n  }', '换图清理'],
    ['  private updateOcrText(value: string): void {\n    if (this.ocrPhase !== OCR_PHASE_READY) {\n      return;\n    }\n    this.ocrText = value;\n  }',
      '  private updateOcrText(value: string): void {\n    this.ocrText = value;\n  }', '非就绪态禁止编辑回写'],
    ['    this.ocrText = value;\n    this.editing = false;\n    this.ocrPhase = OCR_PHASE_READY;',
      '    this.ocrText = value;\n    this.editing = false;\n    this.onInsertText(value);\n    this.ocrPhase = OCR_PHASE_READY;', '识别成功不得自动插入'],
    ['    copyMobileText(this.getUIContext(), this.ocrText);',
      '    this.onInsertText(this.ocrText);', '复制不得改写为插入'],
    ['  private insertDraft(): void {\n    if (this.ocrPhase !== OCR_PHASE_READY || this.ocrText.trim().length === 0) {',
      '  private insertDraft(): void {\n    if (this.ocrPhase !== OCR_PHASE_READY) {', '空白文本禁止插入'],
    ['      this.getUIContext().getPromptAction().showToast({ message: $r(\'app.string.mobile_image_ocr_insert_unavailable\') });',
      '      this.editing = false;', '插入失败提示'],
    ['    this.dismissKeyboard();\n    this.resetOcrState();\n  }\n\n  build() {',
      '    this.dismissKeyboard();\n  }\n\n  build() {', '插入成功清理'],
    ['    this.dismissKeyboard();\n    this.resetOcrState();\n  }\n\n  private updateOcrText',
      '    this.resetOcrState();\n  }\n\n  private updateOcrText', '返回图片收起键盘']
  ];
  for (const [before, after, label] of cases) {
    await expectFail(mutate(source, before, after, label), label);
  }
  const badResource = JSON.parse(resourceText);
  badResource.string[0] = { name: badResource.string[0].name, value: 'Extract' };
  await assert.rejects(() => verify(source, JSON.stringify(badResource)), assert.AssertionError, '自测未检出非中文资源');
  console.log('[self-test] 通过：' + cases.length + ' 个源码故障注入与 1 个资源变异均被捕获');
}

console.log('PASS 手机历史图片 OCR：手动提取/单飞并发/过期关闭换图重建/空白失败重试/可编辑预览/复制/插入草稿/清理/中文资源/深浅色沉浸材质');