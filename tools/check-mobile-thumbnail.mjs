#!/usr/bin/env node
/**
 * 手机消息内嵌图片缩略图门禁：
 * 静态核对 MobileThumbnail.ets、mobile_thumbnail.json 与双壳登记，并在隔离 VM 中执行真实组件方法：
 * 视口延迟按需加载、全局并发 2、离屏/销毁/换图取消与清理、迟到回包不串图、任意状态点击进原图、
 * 失败/非法 data URL 回退、滚动不重复加载。仅内存模拟，不联网、不触碰设备、凭据或用户数据。
 * 用法：node tools/check-mobile-thumbnail.mjs [--self-test]
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const COMPONENT = 'phone/src/main/ets/mobile/MobileThumbnail.ets';
const RESOURCE = 'phone/src/main/resources/base/element/mobile_thumbnail.json';
const PARITY = 'tools/check-mobile-shell-parity.mjs';
const URL_A = 'data:image/png;base64,AAAA';
const URL_B = 'data:image/jpeg;base64,BBBB';

const EXPECTED_STRINGS = {
  mobile_thumbnail_label: '图片',
  mobile_thumbnail_loading: '正在加载图片',
  mobile_thumbnail_open: '查看图片'
};

function verifyResources(source, resourceText) {
  let parsed;
  try {
    parsed = JSON.parse(resourceText);
  } catch {
    assert.fail('mobile_thumbnail.json 不是合法 JSON');
  }
  assert.ok(parsed && Array.isArray(parsed.string), '资源格式必须为 { string: [...] }');
  const entries = new Map();
  for (const entry of parsed.string) {
    assert.ok(entry && typeof entry.name === 'string' && typeof entry.value === 'string', '资源条目需包含字符串 name/value');
    assert.ok(/^mobile_thumbnail_[a-z0-9_]+$/.test(entry.name), '资源名需使用 mobile_thumbnail_ 前缀: ' + entry.name);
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
  const used = new Set([...source.matchAll(/\$r\('app\.string\.(mobile_thumbnail_[a-z0-9_]+)'\)/g)].map((m) => m[1]));
  for (const name of used) assert.ok(entries.has(name), '组件引用了未定义资源 ' + name);
  for (const name of entries.keys()) assert.ok(used.has(name), '资源未被组件引用 ' + name);
}

function methodBlock(source, name) {
  const match = new RegExp('^  (?:private )?(?:async )?' + name + '\\([^\\n]*\\{[\\s\\S]*?^  \\}', 'm').exec(source);
  assert.ok(match, '缺少方法 ' + name);
  return match[0];
}

function verifyStatic(source, parityText) {
  assert.match(source, /export struct MobileThumbnail \{/, '必须导出组件 MobileThumbnail');
  const imports = [...source.matchAll(/^import\s+[^\n]+;$/gm)].map((m) => m[0]);
  assert.equal(imports.length, 1, '只允许导入 MobileTheme');
  assert.match(source, /import\s*\{\s*Light\s*\}\s*from\s*'\.\/MobileTheme';/, '需复用 MobileTheme 的深浅色 token');

  for (const part of ['console.', 'hilog', 'fetch(', 'http://', 'https://', 'WebSocket', 'requestPermissions',
    'preferences', 'writeFile', 'appendFile', 'fileIo', 'fs.', 'pasteboard', 'setClipboard', 'clipboard',
    'sendMessage', 'sendPrompt', 'upload', 'AppStorage', 'PersistentStorage', 'cacheDir']) {
    assert.ok(!source.includes(part), '禁止日志/网络/持久化/上传/缓存写入：' + part);
  }
  assert.ok(!/\bany\b|\bunknown\b| as [A-Za-z]/.test(source), '遵守 ArkTS 严格子集，禁止 any/unknown/as');
  assert.ok(!/\b(?:const|let)\s*[{[]/.test(source), '禁止解构赋值');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(source), '不得硬编码颜色，需使用 Light 主题 token 适配深浅色');
  assert.ok(!/@Builder/.test(source), '自检脚本不支持 @Builder 方法');

  const props = [
    [/@Prop\s+@Watch\('onIdentityChanged'\)\s+identity\s*:\s*string/, 'identity 需监听换图并清理'],
    [/@Prop\s+label\s*:\s*string/, '缺少 label 参数'],
    [/@Prop\s+widthVp\s*:\s*number/, '缺少 widthVp 参数'],
    [/@Prop\s+heightVp\s*:\s*number/, '缺少 heightVp 参数'],
    [/@Prop\s+aspect\s*:\s*number\s*=\s*1/, '缺少 aspect 参数（默认 1）'],
    [/load\s*:\s*\(\)\s*=>\s*Promise<string>/, 'load 回调签名必须为 () => Promise<string>'],
    [/cached\s*:\s*\(\)\s*=>\s*string\s*=\s*\(\)\s*:\s*string\s*=>\s*'';/, 'cached 回调签名必须为 () => string 且默认空串'],
    [/onOpen\s*:\s*\(\)\s*=>\s*void/, 'onOpen 回调签名必须为 () => void']
  ];
  for (const [pattern, label] of props) assert.match(source, pattern, label);
  assert.match(source, /const THUMBNAIL_MAX_CONCURRENT: number = 2;/, '全局并发上限必须为 2');
  const delayMatch = /const THUMBNAIL_VISIBLE_DELAY_MS: number = (\d+);/.exec(source);
  assert.ok(delayMatch, '缺少可见延迟常量');
  assert.ok(Number(delayMatch[1]) > 0 && Number(delayMatch[1]) <= 200, '可见延迟必须很短（1-200ms）');

  for (const part of ['Image(this.imageUri)', '.objectFit(ImageFit.Contain)', '.sourceSize({ width: this.sourceWidth(), height: this.sourceHeight() })',
    '.autoResize(true)', '.borderRadius(THUMBNAIL_RADIUS)', '.width(this.displayWidth())',
    '.height(this.displayHeight())', 'Number.isFinite(value)', 'THUMBNAIL_MIN_SIDE_VP',
    'Light.SURFACE_ALT', 'Light.TILE_BORDER',
    '.onVisibleAreaChange([0.0, 1.0]', '.onDisAppear((): void => { this.onNodeDisappear(); })',
    'Text(this.label.length > 0 ? this.label : $r(\'app.string.mobile_thumbnail_label\'))',
    'SymbolGlyph($r(\'sys.symbol.picture\'))', '.onClick((): void => { this.openOriginal(); })',
    'setTimeout((): void => {', 'THUMBNAIL_VISIBLE_DELAY_MS']) {
    assert.ok(source.includes(part), '缩略图实现缺失：' + part);
  }
  assert.equal((source.match(/\.onClick\(/g) || []).length, 1, '仅允许唯一容器点击事件');
  assert.ok(methodBlock(source, 'openOriginal').includes('this.onOpen();'), '点击必须回调 onOpen');
  assert.ok(!/phase\s*!==?\s*PHASE/.test(methodBlock(source, 'openOriginal')), '任意状态均可点击进原图');
  assert.ok(methodBlock(source, 'aboutToDisappear').includes("this.imageUri = '';"), '销毁需清理内存图片');
  assert.ok(methodBlock(source, 'aboutToDisappear').includes('this.phase = PHASE_IDLE;'), '销毁需复位状态');
  assert.ok(methodBlock(source, 'clearTimer').includes('clearTimeout(this.timerId);'), '离屏需清理延迟定时器');
  assert.ok(methodBlock(source, 'releasePending').includes('this.clearTimer();'), '离屏需调用定时器清理');
  assert.ok(methodBlock(source, 'releasePending').includes('thumbnailScheduler.cancel(this.requestTask);'), '离屏需取消排队任务');
  assert.ok(methodBlock(source, 'releasePending').includes('this.ticket++;'), '离屏/换图需推进票据防串图');
  assert.ok(methodBlock(source, 'isCurrent').includes('this.mounted && ticket === this.ticket && identity === this.identity'),
    '回包需同时校验存活、票据与 identity');
  assert.ok(source.includes("uri.indexOf('data:image/') === 0"), '必须校验受信 data URL');
  const tryCachedBlock = methodBlock(source, 'tryCached');
  assert.ok(tryCachedBlock.includes('this.cached()'), '同步缓存需读取 cached 回调');
  assert.ok(tryCachedBlock.includes('catch (_err)'), '同步缓存异常需吞掉并回退');
  assert.ok(tryCachedBlock.includes('this.isTrustedDataUrl(uri)'), '同步缓存仅接受受信 data URL');
  assert.ok(tryCachedBlock.includes('this.phase = PHASE_READY;'), '同步缓存命中需直接就绪');
  const scheduleBlock = methodBlock(source, 'scheduleLoad');
  assert.ok(scheduleBlock.includes('this.tryCached()'), 'scheduleLoad 需尝试同步缓存');
  assert.ok(scheduleBlock.indexOf('this.tryCached()') < scheduleBlock.indexOf('setTimeout('),
    '仅在延迟队列前尝试同步缓存');

  assert.ok(/PHONE_ONLY[\s\S]*?['"]mobile\/MobileThumbnail\.ets['"]/.test(parityText), '双壳门禁 PHONE_ONLY 需登记 MobileThumbnail.ets');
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
  const structAt = source.indexOf('export struct MobileThumbnail {');
  assert.ok(structAt >= 0, '缺少 export struct MobileThumbnail');
  const header = source.slice(0, structAt).replace(/^import\s[^\n]*\n/gm, '')
    .replace(/^export\s+/gm, '').replace(/@Component\s*/g, '');
  let body = source.slice(structAt).replace(/^export struct MobileThumbnail \{/, 'class MobileThumbnail {');
  const buildMatch = /^  build\(\)\s*\{/m.exec(body);
  assert.ok(buildMatch, '缺少 build() 方法');
  const open = body.indexOf('{', buildMatch.index);
  const close = findMatchingBrace(body, open);
  assert.ok(close > open, 'build() 括号不匹配');
  body = body.slice(0, buildMatch.index) + body.slice(close + 1);
  assert.ok(!/@Builder/.test(body), '自检脚本不支持 @Builder 方法');
  body = body.replace(/@(?:Prop|State|Watch\([^)]*\))\s*/g, '');
  const code = header + '\n' + body +
    '\n({ MobileThumbnail, PHASE_IDLE, PHASE_QUEUED, PHASE_LOADING, PHASE_READY, PHASE_ERROR, THUMBNAIL_VISIBLE_DELAY_MS, THUMBNAIL_MAX_CONCURRENT, THUMBNAIL_MIN_SIDE_VP, thumbnailScheduler });';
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

const flush = () => new Promise((resolve) => setImmediate(resolve));

function createHarness(js) {
  const mon = { loads: [], opens: [], timers: new Map(), nextTimer: 1, active: 0, maxActive: 0, cachedCalls: 0 };
  const sandbox = {
    setTimeout(fn, delay) {
      const id = mon.nextTimer++;
      mon.timers.set(id, { fn, delay });
      return id;
    },
    clearTimeout(id) { mon.timers.delete(id); }
  };
  const api = runInNewContext(js, sandbox);
  const fireTimers = () => {
    const ids = [...mon.timers.keys()];
    for (const id of ids) {
      const entry = mon.timers.get(id);
      if (!entry) continue;
      mon.timers.delete(id);
      entry.fn();
    }
  };
  const make = (identity = 'img-1', label = 'photo.png', widthVp = 96, heightVp = 64, loadImpl, cachedImpl) => {
    const inst = new api.MobileThumbnail();
    inst.identity = identity;
    inst.label = label;
    inst.widthVp = widthVp;
    inst.heightVp = heightVp;
    inst.onOpen = () => { mon.opens.push(inst.phase); };
    inst.cached = () => {
      mon.cachedCalls++;
      return cachedImpl ? cachedImpl() : '';
    };
    if (loadImpl) {
      inst.load = loadImpl;
    } else {
      inst.load = () => {
        const deferred = createDeferred();
        const call = {
          identity: inst.identity, settled: false,
          resolve(value) {
            call.settled = true;
            mon.active--;
            deferred.resolve(value);
          },
          reject(error) {
            call.settled = true;
            mon.active--;
            deferred.reject(error);
          }
        };
        mon.active++;
        if (mon.active > mon.maxActive) mon.maxActive = mon.active;
        mon.loads.push(call);
        return deferred.promise;
      };
    }
    inst.aboutToAppear();
    return inst;
  };
  return { api, mon, make, fireTimers };
}

async function verifyBehavior(js) {
  // 1. 视口内短延迟启动、未触发定时器前不加载、就绪后离屏/回屏不重载抖动。
  {
    const h = createHarness(js);
    const P = h.api;
    const inst = h.make('a');
    assert.equal(inst.phase, P.PHASE_IDLE);
    inst.handleVisibility(false, 0);
    assert.equal(h.mon.timers.size, 0, '离屏不得排队');
    assert.equal(h.mon.loads.length, 0);
    inst.handleVisibility(true, 1);
    assert.equal(h.mon.timers.size, 1, '进入视口后延迟启动');
    const timer = [...h.mon.timers.values()][0];
    assert.equal(timer.delay, P.THUMBNAIL_VISIBLE_DELAY_MS);
    assert.ok(timer.delay > 0 && timer.delay <= 200, '延迟必须很短');
    assert.equal(h.mon.loads.length, 0, '延迟期间不得提前加载');
    inst.handleVisibility(true, 1);
    assert.equal(h.mon.timers.size, 1, '重复可见不得重复计时');
    h.fireTimers();
    assert.equal(h.mon.loads.length, 1);
    assert.equal(inst.phase, P.PHASE_LOADING);
    inst.handleVisibility(true, 0.5);
    assert.equal(h.mon.timers.size, 0);
    assert.equal(h.mon.loads.length, 1);
    h.mon.loads[0].resolve(URL_A);
    await flush();
    assert.equal(inst.phase, P.PHASE_READY);
    assert.equal(inst.imageUri, URL_A);
    assert.equal(P.thumbnailScheduler.activeCount(), 0);
    inst.handleVisibility(false, 0);
    assert.equal(inst.phase, P.PHASE_READY, '已就绪图片离屏保留');
    assert.equal(inst.imageUri, URL_A);
    assert.equal(h.mon.timers.size, 0);
    inst.handleVisibility(true, 1);
    assert.equal(h.mon.timers.size, 0, '已就绪图片回屏不重新排队');
    assert.equal(h.mon.loads.length, 1, '滚动不得反复重载');
  }

  // 2. 全局并发上限 2、排队顺序、离屏/节点消失取消排队、就绪与并发峰值约束。
  {
    const h = createHarness(js);
    const P = h.api;
    const items = [];
    for (let i = 0; i < 5; i++) {
      const inst = h.make('q-' + i);
      inst.handleVisibility(true, 1);
      items.push(inst);
    }
    assert.equal(h.mon.timers.size, 5);
    h.fireTimers();
    assert.equal(h.mon.loads.length, 2, '并发上限 2');
    assert.equal(P.thumbnailScheduler.activeCount(), 2);
    assert.equal(P.thumbnailScheduler.queuedCount(), 3);
    assert.equal(items[0].phase, P.PHASE_LOADING);
    assert.equal(items[2].phase, P.PHASE_QUEUED);
    items[3].handleVisibility(false, 0);
    items[4].onNodeDisappear();
    assert.equal(items[3].phase, P.PHASE_IDLE);
    assert.equal(items[4].phase, P.PHASE_IDLE);
    assert.equal(items[4].visible, false);
    assert.equal(P.thumbnailScheduler.queuedCount(), 1, '取消的排队任务必须移除');
    h.mon.loads[0].resolve(URL_A);
    await flush();
    assert.equal(h.mon.loads.length, 3, '释放名额后启动下一张');
    assert.equal(P.thumbnailScheduler.activeCount(), 2);
    assert.ok(P.thumbnailScheduler.activeCount() <= P.THUMBNAIL_MAX_CONCURRENT);
    for (;;) {
      const pending = h.mon.loads.find((call) => !call.settled);
      if (!pending) break;
      pending.resolve(URL_B);
      await flush();
    }
    assert.equal(h.mon.loads.length, 3, '离屏/消失的排队任务不得被启动');
    assert.ok(h.mon.maxActive <= 2, '实际并发不得超过 2');
    assert.equal(P.thumbnailScheduler.activeCount(), 0);
    assert.equal(P.thumbnailScheduler.queuedCount(), 0);
    assert.equal(items[0].phase, P.PHASE_READY);
    assert.equal(items[1].phase, P.PHASE_READY);
    assert.equal(items[2].phase, P.PHASE_READY);
    assert.equal(items[3].phase, P.PHASE_IDLE);
    assert.equal(items[3].imageUri, '');
    assert.equal(items[4].phase, P.PHASE_IDLE);
  }

  // 3. 离屏取消定时器与在途请求、旧回包不串入新请求、已取消状态不可再发起。
  {
    const h = createHarness(js);
    const P = h.api;
    const inst = h.make('a');
    inst.handleVisibility(true, 1);
    assert.equal(h.mon.timers.size, 1);
    inst.handleVisibility(false, 0);
    assert.equal(h.mon.timers.size, 0, '离屏需清理定时器');
    inst.scheduleLoad();
    assert.equal(h.mon.timers.size, 0, '离屏状态不得调度加载');
    inst.enqueueLoad();
    assert.equal(h.mon.loads.length, 0, '离屏状态不得直接入队加载');
    inst.handleVisibility(true, 1);
    h.fireTimers();
    assert.equal(h.mon.loads.length, 1);
    const first = h.mon.loads[0];
    inst.handleVisibility(false, 0);
    assert.equal(inst.phase, P.PHASE_IDLE, '离屏加载态回退占位');
    assert.equal(inst.imageUri, '');
    inst.handleVisibility(true, 1);
    h.fireTimers();
    assert.equal(h.mon.loads.length, 2);
    const second = h.mon.loads[1];
    first.resolve(URL_A);
    await flush();
    assert.equal(inst.imageUri, '', '旧请求回包不得串图');
    assert.equal(inst.phase, P.PHASE_LOADING, '旧回包不得结束新请求');
    second.resolve(URL_B);
    await flush();
    assert.equal(inst.phase, P.PHASE_READY);
    assert.equal(inst.imageUri, URL_B);
  }

  // 4. identity 变化清理旧图/旧请求并重启；identity 不匹配的迟到回包失效。
  {
    const h = createHarness(js);
    const P = h.api;
    const inst = h.make('id-A');
    inst.handleVisibility(true, 1);
    h.fireTimers();
    const first = h.mon.loads[0];
    inst.identity = 'id-B';
    inst.onIdentityChanged();
    assert.equal(inst.phase, P.PHASE_IDLE);
    assert.equal(inst.imageUri, '');
    assert.equal(h.mon.timers.size, 1, '仍可见时换图重新延迟加载');
    h.fireTimers();
    assert.equal(h.mon.loads.length, 2);
    assert.equal(h.mon.loads[1].identity, 'id-B');
    const second = h.mon.loads[1];
    first.resolve(URL_A);
    await flush();
    assert.equal(inst.imageUri, '', '换图后旧回包不得写入');
    assert.equal(inst.phase, P.PHASE_LOADING);
    second.resolve(URL_B);
    await flush();
    assert.equal(inst.phase, P.PHASE_READY);
    assert.equal(inst.imageUri, URL_B);
    inst.identity = 'id-C';
    inst.onIdentityChanged();
    assert.equal(inst.imageUri, '', '换图需清理已加载图片');
    assert.equal(inst.phase, P.PHASE_IDLE);
    h.fireTimers();
    const third = h.mon.loads[2];
    assert.equal(third.identity, 'id-C');
    inst.identity = 'id-D';
    third.resolve(URL_A);
    await flush();
    assert.equal(inst.imageUri, '', 'identity 不匹配的回包必须失效');
    assert.equal(inst.phase, P.PHASE_LOADING);
  }

  // 5. 销毁清理：在途回包失效、排队移除、已加载图片清空、销毁后不可再发起。
  {
    const h = createHarness(js);
    const P = h.api;
    const inst = h.make('a');
    inst.handleVisibility(true, 1);
    h.fireTimers();
    const first = h.mon.loads[0];
    inst.aboutToDisappear();
    assert.equal(inst.mounted, false);
    assert.equal(inst.phase, P.PHASE_IDLE);
    assert.equal(inst.imageUri, '');
    assert.equal(P.thumbnailScheduler.queuedCount(), 0);
    first.resolve(URL_A);
    await flush();
    assert.equal(inst.imageUri, '', '销毁后迟到回包不得写入');
    assert.equal(inst.phase, P.PHASE_IDLE);
    inst.handleVisibility(true, 1);
    assert.equal(h.mon.timers.size, 0);
    assert.equal(h.mon.loads.length, 1, '销毁后不得再发起加载');

    const ready = h.make('ready');
    ready.handleVisibility(true, 1);
    h.fireTimers();
    h.mon.loads[1].resolve(URL_A);
    await flush();
    assert.equal(ready.phase, P.PHASE_READY);
    ready.aboutToDisappear();
    assert.equal(ready.imageUri, '', '销毁需清空内存图片');
    assert.equal(ready.phase, P.PHASE_IDLE);

    const busy = [];
    for (let i = 0; i < 3; i++) {
      const one = h.make('busy-' + i);
      one.handleVisibility(true, 1);
      busy.push(one);
    }
    h.fireTimers();
    assert.equal(P.thumbnailScheduler.activeCount(), 2);
    assert.equal(P.thumbnailScheduler.queuedCount(), 1);
    busy[2].aboutToDisappear();
    assert.equal(P.thumbnailScheduler.queuedCount(), 0, '销毁需取消排队');
    for (;;) {
      const pending = h.mon.loads.find((call) => !call.settled);
      if (!pending) break;
      pending.resolve(URL_B);
      await flush();
    }
    assert.equal(h.mon.loads.length, 4, '被销毁的排队任务不得启动');
  }

  // 6. 失败/非法 data URL/同步异常/解码失败回退错误态，任意状态点击都能进原图。
  {
    const h = createHarness(js);
    const P = h.api;
    const inst = h.make('a');
    inst.handleVisibility(true, 1);
    h.fireTimers();
    inst.openOriginal();
    h.mon.loads[0].reject(new Error('load failed'));
    await flush();
    assert.equal(inst.phase, P.PHASE_ERROR);
    assert.equal(inst.imageUri, '');
    assert.equal(P.thumbnailScheduler.activeCount(), 0);
    inst.openOriginal();
    assert.deepEqual(h.mon.opens, [P.PHASE_LOADING, P.PHASE_ERROR], '加载中与错误态点击均可进原图');

    const bad = h.make('b');
    bad.handleVisibility(true, 1);
    h.fireTimers();
    h.mon.loads[1].resolve('https://example.com/a.png');
    await flush();
    assert.equal(bad.phase, P.PHASE_ERROR, '非 data URL 不得展示');
    assert.equal(bad.imageUri, '');

    let thrown = false;
    const boom = h.make('c', 'x.png', 96, 64, () => {
      thrown = true;
      throw new Error('sync');
    });
    boom.handleVisibility(true, 1);
    h.fireTimers();
    await flush();
    assert.equal(thrown, true);
    assert.equal(boom.phase, P.PHASE_ERROR, '同步异常回退错误态');
    assert.equal(P.thumbnailScheduler.activeCount(), 0, '同步异常需释放并发名额');

    const dec = h.make('d');
    dec.handleVisibility(true, 1);
    h.fireTimers();
    h.mon.loads[2].resolve(URL_A);
    await flush();
    assert.equal(dec.phase, P.PHASE_READY);
    dec.openOriginal();
    dec.onImageDecodeFailed();
    assert.equal(dec.phase, P.PHASE_ERROR, '解码失败回退错误态');
    assert.equal(dec.imageUri, '');
    dec.openOriginal();

    const idle = h.make('e');
    idle.openOriginal();
    assert.deepEqual(h.mon.opens, [P.PHASE_LOADING, P.PHASE_ERROR, P.PHASE_READY, P.PHASE_ERROR, P.PHASE_IDLE],
      '任意状态点击均可进原图');
  }

  // 7. 按 aspect 等比适配上限框，极细/极宽保留最小点击区，sourceSize 等比且不为 0 像素。
  {
    const h = createHarness(js);
    const P = h.api;
    const minSide = P.THUMBNAIL_MIN_SIDE_VP;
    assert.ok(minSide >= 24 && minSide <= 48, '最小点击区需为合理 vp 尺寸');

    // 真机 545x166：96x96 框内显示宽度 96，高度不足最小点击区时钳制到 minSide。
    const wide = h.make('wide-545', 'photo.png', 96, 96);
    wide.aspect = 545 / 166;
    assert.ok(Math.abs(wide.fitWidth() - 96) < 0.001, '545x166 适配宽度应为 96');
    assert.ok(Math.abs(wide.fitHeight() - (96 * 166 / 545)) < 0.001, '545x166 适配高度需按比例');
    assert.equal(wide.displayWidth(), 96);
    assert.equal(wide.displayHeight(), minSide, '极宽图高度保留最小点击区');
    assert.ok(wide.displayHeight() <= 96);
    const wideSw = wide.sourceWidth();
    const wideSh = wide.sourceHeight();
    assert.equal(wideSw, 288);
    assert.equal(wideSh, Math.round(96 * 166 / 545 * 3));
    assert.ok(Math.abs(wideSw / wideSh - 545 / 166) < 0.06, '545x166 sourceSize 需保持原图比例');
    assert.ok(wideSw >= 1 && wideSh >= 1 && wideSw <= 2048 && wideSh <= 2048);

    // 竖图 166x545：高度 96，宽度钳制到最小点击区，sourceSize 仍等比。
    const tall = h.make('tall-166', 'photo.png', 96, 96);
    tall.aspect = 166 / 545;
    assert.equal(tall.displayHeight(), 96);
    assert.equal(tall.displayWidth(), minSide, '极细图宽度保留最小点击区');
    const tallSw = tall.sourceWidth();
    const tallSh = tall.sourceHeight();
    assert.equal(tallSh, 288);
    assert.equal(tallSw, Math.round(96 * 166 / 545 * 3));
    assert.ok(Math.abs(tallSw / tallSh - 166 / 545) < 0.01, '竖图 sourceSize 需保持原图比例');

    // 常规比例（2:1）在上限框内直接等比收缩，不触及最小边。
    const ratio2 = h.make('ratio-2');
    ratio2.aspect = 2;
    assert.equal(ratio2.displayWidth(), 96);
    assert.equal(ratio2.displayHeight(), 48);
    assert.equal(ratio2.sourceWidth(), 288);
    assert.equal(ratio2.sourceHeight(), 144);

    // 极端宽/极细：不产生 0 像素 sourceSize，且显示框不小于最小点击区。
    const flat = h.make('flat');
    flat.aspect = 10000;
    assert.equal(flat.displayWidth(), 96);
    assert.equal(flat.displayHeight(), minSide);
    assert.equal(flat.sourceWidth(), 288);
    assert.equal(flat.sourceHeight(), 1, '极端宽图源高度至少 1 像素');
    const needle = h.make('needle', 'photo.png', 96, 96);
    needle.aspect = 1 / 10000;
    assert.equal(needle.displayHeight(), 96);
    assert.equal(needle.displayWidth(), minSide);
    assert.equal(needle.sourceHeight(), 288);
    assert.equal(needle.sourceWidth(), 1, '极端细图源宽度至少 1 像素');

    // 大尺寸框触发 2048 上限时仍按比例收缩，避免单边截断拉伸。
    const huge = h.make('huge', 'big.png', 1000, 1000);
    huge.aspect = 4;
    assert.equal(huge.sourceWidth(), 2048);
    assert.equal(huge.sourceHeight(), 512);
    const hugeTall = h.make('huge-tall', 'tall.png', 1000, 1000);
    hugeTall.aspect = 1 / 4;
    assert.equal(hugeTall.sourceHeight(), 2048);
    assert.equal(hugeTall.sourceWidth(), 512);

    // 非法 aspect（NaN/0/负数/Infinity）回退 1:1；小框不小于自身尺寸。
    for (const bad of [NaN, 0, -2, Infinity, -Infinity]) {
      const fallback = h.make('bad-' + String(bad));
      fallback.aspect = bad;
      assert.equal(fallback.displayWidth(), 64, '非法 aspect 应回退 1:1 宽');
      assert.equal(fallback.displayHeight(), 64, '非法 aspect 应回退 1:1 高');
      assert.equal(fallback.sourceWidth(), 192);
      assert.equal(fallback.sourceHeight(), 192);
    }
    const tiny = h.make('tiny', 't.png', 20, 20);
    tiny.aspect = 4;
    assert.equal(tiny.displayWidth(), 20);
    assert.equal(tiny.displayHeight(), 20, '最小点击区不得超过 widthVp/heightVp 上限');
  }

  // 8. 同步缓存：冷启动未命中回退延迟、可见当帧命中直接就绪、换图/过期/非法/异常回退、销毁后不再读取。
  {
    const h = createHarness(js);
    const P = h.api;
    // 冷启动：默认空缓存不改变延迟队列与异步加载。
    const cold = h.make('cold', 'cold.png', 96, 64, undefined, () => '');
    cold.handleVisibility(true, 1);
    assert.equal(h.mon.cachedCalls, 1, '进入视口先同步查询缓存');
    assert.equal(cold.phase, P.PHASE_IDLE);
    assert.equal(cold.imageUri, '');
    assert.equal(h.mon.timers.size, 1, '冷启动未命中仍需延迟');
    assert.equal(h.mon.loads.length, 0, '未命中的延迟期不得提前加载');
    h.fireTimers();
    assert.equal(h.mon.loads.length, 1);
    assert.equal(cold.phase, P.PHASE_LOADING);
    h.mon.loads[0].resolve(URL_A);
    await flush();
    assert.equal(cold.phase, P.PHASE_READY);
    assert.equal(cold.imageUri, URL_A);

    // 立即命中：可见当帧同步就绪，不建定时器、不进队列、不调用 load。
    let hotUri = URL_A;
    const hot = h.make('hot', 'hot.png', 96, 64, undefined, () => hotUri);
    hot.handleVisibility(true, 1);
    assert.equal(hot.phase, P.PHASE_READY, '命中缓存需在可见当帧直接就绪');
    assert.equal(hot.imageUri, URL_A);
    assert.equal(h.mon.timers.size, 0, '命中后不得再起延迟定时器');
    assert.equal(h.mon.loads.length, 1, '命中后不得再走异步加载');
    assert.equal(P.thumbnailScheduler.queuedCount(), 0);
    hot.handleVisibility(false, 0);
    assert.equal(hot.phase, P.PHASE_READY, '已就绪缓存图离屏保留');
    hot.handleVisibility(true, 1);
    assert.equal(h.mon.cachedCalls, 2, '已就绪回屏不重复查询缓存');
    assert.equal(h.mon.timers.size, 0);

    // 过期命中与换图：缓存失效后清旧图并沿用延迟队列重新加载。
    hotUri = URL_B;
    hot.identity = 'hot-2';
    hot.onIdentityChanged();
    assert.equal(hot.phase, P.PHASE_READY, '换图命中缓存直接就绪');
    assert.equal(hot.imageUri, URL_B);
    assert.equal(h.mon.timers.size, 0);
    hotUri = '';
    hot.identity = 'hot-3';
    hot.onIdentityChanged();
    assert.equal(hot.phase, P.PHASE_IDLE, '缓存过期不得复用旧图');
    assert.equal(hot.imageUri, '');
    assert.equal(h.mon.timers.size, 1, '过期后沿用原有延迟');
    h.fireTimers();
    assert.equal(h.mon.loads.length, 2, '过期后走异步队列');
    h.mon.loads[1].resolve(URL_B);
    await flush();
    assert.equal(hot.phase, P.PHASE_READY);
    assert.equal(hot.imageUri, URL_B);

    // 非受信 data URL 与同步异常均视为未命中，回退延迟队列且不污染状态。
    const untrusted = h.make('untrusted', 'u.png', 96, 64, undefined, () => 'https://example.com/a.png');
    untrusted.handleVisibility(true, 1);
    assert.equal(untrusted.phase, P.PHASE_IDLE, '非受信缓存地址不得直接展示');
    assert.equal(untrusted.imageUri, '');
    assert.equal(h.mon.timers.size, 1, '非受信缓存回退延迟');
    const broken = h.make('broken', 'b.png', 96, 64, undefined, () => { throw new Error('cache boom'); });
    broken.handleVisibility(true, 1);
    assert.equal(broken.phase, P.PHASE_IDLE, '缓存异常回退延迟');
    assert.equal(broken.imageUri, '');
    assert.equal(h.mon.timers.size, 2);
    h.fireTimers();
    assert.equal(h.mon.loads.length, 4, '异常/未命中仍进入并发队列');
    for (;;) {
      const pending = h.mon.loads.find((call) => !call.settled);
      if (!pending) break;
      pending.resolve(URL_A);
      await flush();
    }
    assert.equal(untrusted.phase, P.PHASE_READY);
    assert.equal(untrusted.imageUri, URL_A);
    assert.equal(broken.phase, P.PHASE_READY);
    assert.equal(broken.imageUri, URL_A);
    assert.equal(P.thumbnailScheduler.activeCount(), 0);

    // 销毁与离屏：不得读取缓存或重新就绪。
    const dead = h.make('dead', 'd.png', 96, 64, undefined, () => URL_A);
    dead.handleVisibility(true, 1);
    assert.equal(dead.phase, P.PHASE_READY);
    dead.aboutToDisappear();
    assert.equal(dead.imageUri, '', '销毁需清空缓存命中图');
    assert.equal(dead.phase, P.PHASE_IDLE);
    const callsBefore = h.mon.cachedCalls;
    dead.handleVisibility(true, 1);
    dead.scheduleLoad();
    assert.equal(h.mon.cachedCalls, callsBefore, '销毁后不得再读取缓存');
    assert.equal(dead.phase, P.PHASE_IDLE);
    assert.equal(dead.imageUri, '');
    assert.equal(h.mon.timers.size, 0, '销毁后不得回退延迟加载');

    const hidden = h.make('hidden', 'h.png', 96, 64, undefined, () => URL_A);
    hidden.scheduleLoad();
    assert.equal(h.mon.cachedCalls, callsBefore, '未可见不得读取缓存');
    assert.equal(hidden.phase, P.PHASE_IDLE);
    assert.equal(hidden.imageUri, '');
    assert.equal(h.mon.timers.size, 0, '未可见不得调度加载');
  }
}

async function verify(source, resourceText, parityText) {
  verifyResources(source, resourceText);
  verifyStatic(source, parityText);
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
const parityText = read(PARITY);
await verify(source, resourceText, parityText);

if (process.argv.includes('--self-test')) {
  const expectFail = async (mutant, label) => {
    await assert.rejects(() => verify(mutant, resourceText, parityText), assert.AssertionError, '自测未检出回归 ' + label);
  };
  const cases = [
    ['const THUMBNAIL_MAX_CONCURRENT: number = 2;', 'const THUMBNAIL_MAX_CONCURRENT: number = 5;', '并发上限'],
    ['const THUMBNAIL_VISIBLE_DELAY_MS: number = 80;', 'const THUMBNAIL_VISIBLE_DELAY_MS: number = 2000;', '可见延迟'],
    ['return this.mounted && ticket === this.ticket && identity === this.identity;',
      'return this.mounted && identity === this.identity;', '票据校验'],
    ['return this.mounted && ticket === this.ticket && identity === this.identity;',
      'return this.mounted && ticket === this.ticket;', 'identity 校验'],
    ['    this.clearTimer();\n    this.ticket++;', '    this.clearTimer();\n    this.ticket = this.ticket;', '离屏票据推进'],
    ['clearTimeout(this.timerId);', 'this.timerId = this.timerId;', '定时器清理'],
    ['      thumbnailScheduler.cancel(this.requestTask);\n      this.requestTask = undefined;',
      '      this.requestTask = this.requestTask;', '排队取消'],
    ['  private onIdentityChanged(): void {\n    this.releasePending();\n    this.imageUri = \'\';',
      '  private onIdentityChanged(): void {\n    this.releasePending();', '换图清理旧图'],
    ['    this.releasePending();\n    this.imageUri = \'\';\n    this.phase = PHASE_IDLE;\n  }\n\n  /** identity',
      '    this.releasePending();\n    this.phase = PHASE_IDLE;\n  }\n\n  /** identity', '销毁清理图片'],
    ['if (ok && this.isTrustedDataUrl(uri)) {', 'if (ok) {', 'data URL 校验'],
    [".autoResize(true)", '', 'autoResize 缩放'],
    ['ImageFit.Contain', 'ImageFit.Cover', '完整 Contain 显示'],
    ['.onClick((): void => { this.openOriginal(); })', '.onClick((): void => { if (this.phase === PHASE_READY) { this.openOriginal(); } })', '任意状态点击'],
    ['    this.onOpen();', '    if (this.phase === PHASE_READY) {\n      this.onOpen();\n    }', 'openOriginal 状态守卫'],
    ['.onVisibleAreaChange([0.0, 1.0]', '.onVisibleAreaChange([0.01, 0.99]', '视口监听见'],
    ['  private enqueueLoad(): void {\n    if (!this.mounted || !this.visible || this.phase !== PHASE_IDLE || this.identity.length === 0) {',
      '  private enqueueLoad(): void {\n    if (!this.mounted || this.phase !== PHASE_IDLE || this.identity.length === 0) {', '离屏入队守卫'],
    ['  private scheduleLoad(): void {\n    if (!this.mounted || !this.visible || this.phase !== PHASE_IDLE',
      '  private scheduleLoad(): void {\n    if (!this.mounted || this.phase !== PHASE_IDLE', '离屏调度守卫'],
    ['Light.SURFACE_ALT', 'Light.SURFACE', '主题 token'],
    ['@Prop aspect: number = 1;', '@Prop aspectValue: number = 1;', 'aspect 参数'],
    ['.width(this.displayWidth())', '.width(this.tileWidth())', '按比例显示宽度'],
    ['.height(this.displayHeight())', '.height(this.tileHeight())', '按比例显示高度'],
    ['@Prop aspect: number = 1;', '@Prop aspect: number = 2;', 'aspect 默认 1'],
    ['const THUMBNAIL_MIN_SIDE_VP: number = 32;', 'const THUMBNAIL_MIN_SIDE_VP: number = 0;', '最小点击区'],
    ['if (!Number.isFinite(value) || value <= 0) {\n      return 1;\n    }',
      'if (!Number.isFinite(value) || value <= 0) {\n      return value;\n    }', '非法 aspect 回退'],
    ['const width: number = Math.round(this.fitWidth() * this.sourceScale());',
      'const width: number = Math.round(this.tileWidth() * THUMBNAIL_SOURCE_SCALE);', 'sourceWidth 等比'],
    ['const height: number = Math.round(this.fitHeight() * this.sourceScale());',
      'const height: number = Math.round(this.tileHeight() * THUMBNAIL_SOURCE_SCALE);', 'sourceHeight 等比'],
    ['return Math.max(1, Math.min(THUMBNAIL_MAX_SOURCE_PX, width));',
      'return Math.min(THUMBNAIL_MAX_SOURCE_PX, width);', 'sourceWidth 非零'],
    ['return Math.max(1, Math.min(THUMBNAIL_MAX_SOURCE_PX, height));',
      'return Math.min(THUMBNAIL_MAX_SOURCE_PX, height);', 'sourceHeight 非零'],
    ["  cached: () => string = (): string => '';", "  cached: () => string = (): string => 'data:image/png;base64,AAAA';", '缓存默认空串'],
    ['if (!this.isTrustedDataUrl(uri)) {\n      return false;\n    }\n    this.imageUri = uri;',
      'if (uri.length === 0) {\n      return false;\n    }\n    this.imageUri = uri;', '同步缓存 data URL 校验'],
    ['if (this.tryCached()) {\n      return;\n    }', 'this.tryCached();', '同步命中不再延迟'],
    ["    try {\n      uri = this.cached();\n    } catch (_err) {\n      return false;\n    }",
      "    try {\n      uri = this.cached();\n    } catch (_err) {\n      uri = 'data:image/png;base64,AAAA';\n    }", '缓存异常回退'],
    ['    if (!this.mounted || !this.visible || this.phase !== PHASE_IDLE\n      || this.identity.length === 0 || this.timerId >= 0) {',
      '    if (!this.visible || this.phase !== PHASE_IDLE\n      || this.identity.length === 0 || this.timerId >= 0) {', '销毁缓存守卫']
  ];
  for (const [before, after, label] of cases) {
    await expectFail(mutate(source, before, after, label), label);
  }
  const badResource = JSON.parse(resourceText);
  badResource.string[0] = { name: badResource.string[0].name, value: 'Image' };
  await assert.rejects(() => verify(source, JSON.stringify(badResource), parityText), assert.AssertionError, '自测未检出非中文资源');
  await assert.rejects(() => verify(source, resourceText, parityText.replace("'mobile/MobileThumbnail.ets',", '')),
    assert.AssertionError, '自测未检出 PHONE_ONLY 漏登记');
  console.log('[self-test] 通过：' + cases.length + ' 个源码故障注入、1 个资源变异与 1 个登记缺失均被捕获');
}

console.log('PASS 手机消息缩略图：视口延迟按需加载/并发 2/离屏销毁换图取消清理/防串图/任意状态进原图/错误可点击/Contain+autoResize/深浅色/中文资源/双壳登记');