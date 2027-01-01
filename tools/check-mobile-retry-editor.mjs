#!/usr/bin/env node
/**
 * 门禁：手机模型提供方重试策略真实编辑器（MobileRetryPolicy.ets）VM 回放。
 *
 * 直接在隔离 VM 中编译并执行 MobileRetryPolicy.ets 的真实状态与保存逻辑，
 * 覆盖：初始回填、保存后真实值实时回读（含版本跳变与 busy 期间刷新）、恢复默认
 * 回读、切换提供方与迟到回包丢弃、错误反馈保留、未修改且等同默认的用户层字段保留、
 * 提供方中文展示名与资源文案/布局静态约束。
 * 用法：node tools/check-mobile-retry-editor.mjs [--self-test]
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const ROOT = new URL('../', import.meta.url);
const EDITOR_PATH = 'phone/src/main/ets/mobile/MobileRetryPolicy.ets';
const RESOURCE_PATH = 'phone/src/main/resources/base/element/mobile_retry_policy.json';
const MODEL_PATH = 'appstate/src/main/ets/model/ModelRetry.ets';
const read = rel => readFileSync(new URL(rel, ROOT), 'utf8').replace(/\r/g, '');
const plain = value => JSON.parse(JSON.stringify(value));

function buildValidRetryPolicy() {
  const connectionPath = 'connection/src/main/ets/protocol/JsonValue.ets';
  const connJs = stripTypeScriptTypes(read(connectionPath).replaceAll('export ', ''), { mode: 'strip' }) +
    '\n;({ getArray, getField, getNumber, getRecord, getString, isRecord, isStringArray, toStringArray })';
  const conn = runInNewContext(connJs, {});
  const modelSource = read(MODEL_PATH)
    .replace(/^\s*import \{[\s\S]*?\} from 'connection';[^\n]*\n/m, '')
    .replaceAll('export ', '');
  const js = stripTypeScriptTypes(modelSource, { mode: 'strip' }) + '\n;({ validRetryPolicy })';
  return runInNewContext(js, conn).validRetryPolicy;
}

function compileEditor(editorSource, resourceMap, validRetryPolicy) {
  const structStart = editorSource.indexOf('export struct MobileRetryPolicy {');
  assert.ok(structStart > 0, 'missing MobileRetryPolicy struct');
  const builderStart = editorSource.indexOf('  @Builder', structStart);
  assert.ok(builderStart > structStart, 'missing @Builder section');
  const headStart = editorSource.indexOf('const MODE_NORMAL');
  assert.ok(headStart >= 0 && headStart < structStart, 'missing constants before struct');
  const head = editorSource.slice(headStart, structStart);
  const body = editorSource.slice(structStart, builderStart);
  const bodyStart = body.indexOf('{');
  assert.ok(bodyStart > 0);
  const logic = (head + '\nclass MobileRetryPolicy {\n' + body.slice(bodyStart + 1) + '\n}\n')
    .replace(/@Prop\s+@Watch\([^)]*\)\s*/g, '')
    .replace(/@State\s+/g, '')
    .replace(/^\s*@Component\s*$/gm, '');
  assert.doesNotMatch(logic, /@Builder|@Prop|@State|@Watch|build\(\s*\)\s*\{/,
    'logic section must be free of ArkUI decorators and DSL');
  const $r = key => {
    const match = /^app\.string\.(.+)$/.exec(key);
    if (match !== null) {
      return Object.prototype.hasOwnProperty.call(resourceMap, match[1]) ? resourceMap[match[1]] : key;
    }
    return key;
  };
  const js = stripTypeScriptTypes(logic, { mode: 'strip' }) + '\n;({ MobileRetryPolicy })';
  return runInNewContext(js, { $r, validRetryPolicy }).MobileRetryPolicy;
}

function methodOf(source, name) {
  const match = source.match(new RegExp('^  (?:private )?(?:async )?' + name + '\\([\\s\\S]*?^  \\}', 'm'));
  assert.ok(match, 'missing editor method ' + name);
  return match[0];
}

function deferred() {
  const box = Promise.withResolvers();
  box.promise.catch(() => {});
  return box;
}

const CODES = ['RATE_LIMIT', 'SERVER'];
function basePolicy(overrides = {}) {
  const value = {
    mode: 'normal',
    maxRetries: 5,
    retryableCodes: CODES.slice(),
    backoff: { initialDelayMs: 500, maxDelayMs: 10000, jitterRatio: 0.1 }
  };
  for (const key of Object.keys(overrides)) value[key] = overrides[key];
  return value;
}
function merged(base, user) {
  const out = basePolicy();
  for (const key of ['mode', 'maxRetries', 'retryableCodes', 'backoff']) {
    if (base !== undefined && base[key] !== undefined) out[key] = base[key];
  }
  if (user !== undefined) {
    for (const key of ['mode', 'maxRetries', 'retryableCodes']) {
      if (user[key] !== undefined) out[key] = Array.isArray(user[key]) ? user[key].slice() : user[key];
    }
    if (user.backoff !== undefined) {
      out.backoff = Object.assign({}, out.backoff !== undefined ? out.backoff : {}, user.backoff);
    }
  }
  if (Array.isArray(out.retryableCodes)) out.retryableCodes = out.retryableCodes.slice();
  if (out.backoff !== undefined) out.backoff = Object.assign({}, out.backoff);
  return out;
}
function makeTarget(options = {}) {
  const ns = options.ns ?? 'llm-deepseek';
  const path = (options.path ?? ['retryPolicy']).slice();
  const base = options.base ?? basePolicy();
  const user = options.user;
  const current = options.current ?? merged(base, user);
  const target = {
    ns,
    path,
    label: options.label ?? ns,
    revision: options.revision ?? 11,
    writable: options.writable ?? true,
    applies: options.applies ?? 'live',
    base,
    current
  };
  if (user !== undefined) target.user = user;
  return target;
}
function createEditor(Editor, targets, save) {
  const editor = new Editor();
  editor.targets = targets;
  editor.connected = true;
  editor.active = true;
  editor.save = save ?? (() => Promise.resolve(''));
  editor.aboutToAppear();
  return editor;
}
function setTargets(editor, targets) {
  editor.targets = targets;
  editor.onTargetsChanged();
}

function verifyStatic(source, resourceSource) {
  assert.match(source, /@Component\s+export struct MobileRetryPolicy\s*\{/, '必须导出 @Component MobileRetryPolicy');
  assert.match(source, /@Prop @Watch\('onTargetsChanged'\) targets: RetryTarget\[\] = \[\];/);
  assert.match(source, /@Prop @Watch\('onActiveChanged'\) active: boolean = false;/);
  assert.match(source, /@Prop @Watch\('onConnectedChanged'\) connected: boolean = false;/);
  assert.match(source, /save: \(target: RetryTarget, policy\?: RetryPolicy\) => Promise<string>/);
  const propNames = [...source.matchAll(/@Prop\s+(?:@Watch\('[^']+'\)\s+)?(\w+)\s*:/g)].map(match => match[1]);
  assert.deepEqual(propNames, ['targets', 'active', 'connected'], '组件只接受 targets/active/connected 三个入参');
  assert.ok(source.includes("import { validRetryPolicy } from 'appstate';"), '必须复用 appstate 校验');
  assert.match(source, /import type \{[^}]*RetryBackoff[^}]*RetryPolicy[^}]*RetryTarget[^}]*\} from 'appstate';/);
  assert.doesNotMatch(source, /\sas\s|:\s*(?:any|unknown)\b|<\s*(?:any|unknown)\s*>/, 'ArkTS 严格子集：无 as/any/unknown');
  assert.doesNotMatch(source, /overrideState/, '不得保留本地臆测的 overrideState');
  assert.doesNotMatch(source, /draftRevision\s*=\s*[^;]*revision\s*\+\s*1/, '不得臆测 revision + 1');
  assert.doesNotMatch(source, /revision:\s*[^,]*\+\s*1/, '不得伪造刷新后的目标 revision');
  assert.doesNotMatch(source, /\bapplies\b|作用范围|mobile_retry_applies/, '界面不得展示作用范围');
  assert.doesNotMatch(source, /mobile_retry_override_note|已设置自定义策略|保存成功|设置成功/, '不得出现成功提示');
  assert.doesNotMatch(source, /TextInput\(\{\s*text:\s*value\b/, '@Builder 不得用普通参数透传文本值');
  assert.doesNotMatch(source, /@Builder\s+InputField\s*\(/, '不得保留旧 InputField 值参数构建器');
  for (const field of ['maxRetriesText', 'initialDelayText', 'maxDelayText', 'jitterText', 'customCode']) {
    assert.ok(source.includes('TextInput({ text: this.' + field), field + ' 必须直接绑定 @State 字段');
  }
  const onTargets = methodOf(source, 'onTargetsChanged');
  assert.ok(onTargets.includes('this.targetsDirty = true;'), 'onTargetsChanged 必须先记录待同步');
  assert.doesNotMatch(onTargets, /busyAction\.length\s*>\s*0\)\s*\{\s*return;/, 'busy 时不得丢弃刷新通知');
  assert.ok(onTargets.includes('this.flushTargets(false);'));
  for (const name of ['commit', 'restoreInherit']) {
    const body = methodOf(source, name);
    assert.ok(body.includes('this.flushTargets(true);'), name + ' 完成后必须按最新目标强制回读');
    assert.doesNotMatch(body, /draftRevision\s*=/, name + ' 不得写入猜测版本');
  }
  const restore = methodOf(source, 'restoreInherit');
  assert.doesNotMatch(restore, /applyTarget\(/, '恢复默认不得本地伪造目标');
  assert.ok(restore.includes('this.save(target, undefined)'), '恢复默认必须 unset 整段策略');
  assert.ok(source.includes('MobileSheetActions({ actionHeight: 46 })'), '保留沉浸底部操作区');
  assert.ok(source.includes('actionButtonMaterial('), '保留系统沉浸材质按钮');
  assert.ok(source.indexOf('Text(this.errorMessage())') > source.lastIndexOf('.scrollBar(BarState.Auto)') &&
    source.indexOf('Text(this.errorMessage())') < source.lastIndexOf('MobileSheetActions({'), '错误必须留在滚动区外、操作按钮上方');
  assert.ok(source.includes('immersiveMaterialSupported()'), '保留系统沉浸光感判断');
  assert.ok(source.includes("$r('app.string.mobile_retry_restore')") && source.includes("$r('app.string.mobile_retry_restoring')"));

  const resource = JSON.parse(resourceSource);
  assert.ok(Array.isArray(resource.string));
  const map = {};
  for (const entry of resource.string) {
    assert.equal(typeof entry.name, 'string');
    assert.equal(typeof entry.value, 'string');
    assert.ok(!Object.prototype.hasOwnProperty.call(map, entry.name), '重复资源键 ' + entry.name);
    map[entry.name] = entry.value;
  }
  assert.equal(map.mobile_retry_provider_deepseek_api, 'DeepSeek API');
  assert.equal(map.mobile_retry_provider_deepseek_account, 'DeepSeek 账号');
  assert.equal(map.mobile_retry_restore, '恢复默认');
  assert.ok(map.mobile_retry_always_risk.includes('持续重试'));
  assert.ok(map.mobile_retry_always_risk.includes('额度'), '持续重试必须明确额度消耗风险');
  assert.ok(!/live|llm-deepseek|已设置自定义策略|恢复继承|作用范围/.test(resourceSource),
    '资源文案不得出现 live、llm-deepseek、旧成功提示或恢复继承');
  for (const match of source.matchAll(/\$r\('app\.string\.([a-zA-Z0-9_]+)'\)/g)) {
    assert.ok(Object.prototype.hasOwnProperty.call(map, match[1]), '资源缺失 ' + match[1]);
  }
  for (const key of ['mobile_retry_applies', 'mobile_retry_override_note', 'mobile_retry_inherited_note']) {
    assert.ok(!Object.prototype.hasOwnProperty.call(map, key), '应移除冗余资源 ' + key);
  }
  return map;
}

async function verifyBehavior(Editor, map) {
  // ① 首次加载：继承值回填，按钮初始状态正确。
  {
    const target = makeTarget({ revision: 11 });
    const editor = createEditor(Editor, [target]);
    assert.equal(editor.selectedKey, target.ns + '\u0000retryPolicy');
    assert.equal(editor.maxRetriesText, '5');
    assert.equal(editor.mode, 'normal');
    assert.equal(editor.saveEnabled(), false);
    assert.equal(editor.restoreEnabled(), false);
    assert.equal(editor.hasOverride(), false);
  }

  // ② 保存 5→4：busy 期间到达的刷新不得丢失；版本跳变也必须按真实目标回填。
  {
    const calls = [];
    const pending = deferred();
    const editor = createEditor(Editor, [makeTarget({ revision: 11 })], (target, policy) => {
      calls.push({ target, policy });
      return pending.promise;
    });
    editor.maxRetriesText = '4';
    assert.equal(editor.saveEnabled(), true);
    const task = editor.commit();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].target.revision, 11);
    assert.deepEqual(plain(calls[0].policy), { mode: 'normal', maxRetries: 4 });
    assert.equal(editor.busyAction, 'save');
    const refreshed = makeTarget({
      revision: 17,
      user: { mode: 'normal', maxRetries: 4 },
      current: merged(basePolicy(), { mode: 'normal', maxRetries: 4 })
    });
    setTargets(editor, [refreshed]);
    assert.equal(editor.busyAction, 'save', 'busy 期间不得中断保存');
    assert.equal(editor.maxRetriesText, '4');
    pending.resolve('');
    await task;
    assert.equal(editor.busyAction, '');
    assert.equal(editor.awaitingRefresh, false, '真实刷新到达后应结束等待');
    assert.equal(editor.maxRetriesText, '4', '界面必须回读保存后的真实值');
    assert.equal(editor.draftRevision, 17, '版本必须取 refreshed 目标而非 +1');
    assert.equal(editor.restoreEnabled(), true);
    assert.equal(editor.hasError(), false);
  }

  // ③ 保存后刷新晚到：先禁用按钮防重复旧版本写入，刷新到达即实时回填。
  {
    const pending = deferred();
    const editor = createEditor(Editor, [makeTarget({ revision: 11 })], () => pending.promise);
    editor.maxRetriesText = '4';
    const task = editor.commit();
    pending.resolve('');
    await task;
    assert.equal(editor.awaitingRefresh, true, '刷新未到达前保持等待真实回读');
    assert.equal(editor.saveEnabled(), false, '等待回读期间不得用旧版本重复保存');
    assert.equal(editor.restoreEnabled(), false);
    assert.equal(editor.maxRetriesText, '4');
    const refreshed = makeTarget({
      revision: 23,
      user: { mode: 'normal', maxRetries: 4 },
      current: merged(basePolicy(), { mode: 'normal', maxRetries: 4 })
    });
    setTargets(editor, [refreshed]);
    assert.equal(editor.awaitingRefresh, false);
    assert.equal(editor.maxRetriesText, '4');
    assert.equal(editor.draftRevision, 23);
  }

  // ④ 恢复默认：unset 后不本地伪造目标，等真实刷新回填基线 5。
  {
    const calls = [];
    const pending = deferred();
    const oldTarget = makeTarget({
      revision: 20,
      user: { mode: 'normal', maxRetries: 4 },
      current: merged(basePolicy(), { mode: 'normal', maxRetries: 4 })
    });
    const editor = createEditor(Editor, [oldTarget], (target, policy) => {
      calls.push({ target, policy });
      return pending.promise;
    });
    assert.equal(editor.maxRetriesText, '4');
    assert.equal(editor.restoreEnabled(), true);
    const task = editor.restoreInherit();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].policy, undefined, '恢复默认必须传 undefined');
    assert.equal(editor.busyAction, 'restore');
    const refreshed = makeTarget({ revision: 25 });
    setTargets(editor, [refreshed]);
    pending.resolve('');
    await task;
    assert.equal(editor.maxRetriesText, '5', '恢复默认后界面必须回读基线值');
    assert.equal(editor.draftRevision, 25, '不得使用 revision + 1 伪造刷新目标');
    assert.equal(editor.awaitingRefresh, false);
    assert.equal(editor.restoreEnabled(), false);
    assert.equal(editor.hasOverride(), false);
  }

  // ⑤ 恢复默认等待刷新期间：保持旧值且禁用操作，不得提前本地应用基线。
  {
    const pending = deferred();
    const oldTarget = makeTarget({
      revision: 20,
      user: { mode: 'normal', maxRetries: 4 },
      current: merged(basePolicy(), { mode: 'normal', maxRetries: 4 })
    });
    const editor = createEditor(Editor, [oldTarget], () => pending.promise);
    const task = editor.restoreInherit();
    pending.resolve('');
    await task;
    assert.equal(editor.awaitingRefresh, true, '恢复默认后必须等待真实刷新');
    assert.equal(editor.maxRetriesText, '4', '不得臆测已恢复默认');
    assert.equal(editor.restoreEnabled(), false);
    assert.equal(editor.saveEnabled(), false);
    setTargets(editor, [makeTarget({ revision: 29 })]);
    assert.equal(editor.awaitingRefresh, false);
    assert.equal(editor.maxRetriesText, '5');
  }

  // ⑥ 切换提供方：回填新提供方值；旧提供方迟到回包不得污染新选择。
  {
    const deepseek = makeTarget({ ns: 'llm-deepseek', revision: 5 });
    const account = makeTarget({
      ns: 'llm-deepseek-account',
      path: ['retryPolicy'],
      revision: 8,
      base: basePolicy({ maxRetries: 7 }),
      user: { mode: 'normal', maxRetries: 3 },
      current: merged(basePolicy({ maxRetries: 7 }), { mode: 'normal', maxRetries: 3 })
    });
    const pending = deferred();
    const calls = [];
    const editor = createEditor(Editor, [deepseek, account], (target, policy) => {
      calls.push({ target, policy });
      return pending.promise;
    });
    editor.maxRetriesText = '2';
    const oldTask = editor.commit();
    assert.equal(calls[0].target.ns, 'llm-deepseek');
    editor.chooseTarget('llm-deepseek-account\u0000retryPolicy');
    assert.equal(editor.selectedKey, 'llm-deepseek-account\u0000retryPolicy');
    assert.equal(editor.maxRetriesText, '3');
    assert.equal(editor.restoreEnabled(), true);
    pending.resolve('旧结果不应显示');
    await oldTask;
    assert.equal(editor.selectedKey, 'llm-deepseek-account\u0000retryPolicy');
    assert.equal(editor.maxRetriesText, '3');
    assert.equal(editor.hasError(), false, '旧提供方回包不得写入错误');
    editor.maxRetriesText = '4';
    const second = editor.commit();
    assert.equal(calls.length, 2);
    assert.equal(calls[1].target.ns, 'llm-deepseek-account');
    assert.deepEqual(plain(calls[1].policy), { mode: 'normal', maxRetries: 4 });
  }

  // ⑦ 未修改且等同默认/基线的用户层字段必须保留，不得丢弃。
  {
    const base = basePolicy();
    const user = {
      mode: 'normal',
      maxRetries: 5,
      retryableCodes: ['RATE_LIMIT', 'SERVER'],
      backoff: { initialDelayMs: 500 }
    };
    const calls = [];
    const editor = createEditor(Editor, [makeTarget({ revision: 30, base, user })], (target, policy) => {
      calls.push(policy);
      return Promise.resolve('');
    });
    assert.equal(editor.maxRetriesText, '5');
    editor.jitterText = '0.25';
    const task = editor.commit();
    assert.equal(calls.length, 1);
    assert.deepEqual(plain(calls[0]), {
      mode: 'normal',
      maxRetries: 5,
      retryableCodes: ['RATE_LIMIT', 'SERVER'],
      backoff: { initialDelayMs: 500, jitterRatio: 0.25 }
    });
    // 继续等待刷新，避免遗留定时器/未决 Promise 干扰后续用例。
    setTargets(editor, [makeTarget({
      revision: 31,
      base,
      user: calls[0],
      current: merged(base, calls[0])
    })]);
    await task;
  }
  {
    const base = basePolicy();
    const user = { mode: 'normal', backoff: { initialDelayMs: 500, maxDelayMs: 10000, jitterRatio: 0.1 } };
    const calls = [];
    const editor = createEditor(Editor, [makeTarget({ revision: 32, base, user })], (target, policy) => {
      calls.push(policy);
      return Promise.resolve('');
    });
    editor.jitterText = '0.25';
    const task = editor.commit();
    assert.deepEqual(plain(calls[0]), {
      mode: 'normal',
      backoff: { initialDelayMs: 500, maxDelayMs: 10000, jitterRatio: 0.25 }
    });
    const savedUser = calls[0];
    setTargets(editor, [makeTarget({
      revision: 33,
      base,
      user: savedUser,
      current: merged(base, savedUser)
    })]);
    await task;
  }

  {
    let writes=0;
    const editor=createEditor(Editor,[makeTarget({revision:30})],async()=>{writes++;return '';});
    editor.maxRetriesText='3';
    setTargets(editor,[makeTarget({revision:31,user:{mode:'normal',maxRetries:7},
      current:merged(basePolicy(),{mode:'normal',maxRetries:7})})]);
    assert.equal(editor.maxRetriesText,'3','external revision cannot replace pending input');
    assert.equal(editor.errorCode,'stale');
    await editor.commit();
    assert.equal(writes,0);
  }

  // ⑧ 错误反馈：保存失败回显中文原因，随后刷新带来的目标更新不得清掉错误。
  {
    const calls = [];
    const editor = createEditor(Editor, [makeTarget({ revision: 40 })], (target, policy) => {
      calls.push(policy);
      return Promise.resolve('保存失败，请检查主机连接后重试');
    });
    editor.maxRetriesText = '1';
    await editor.commit();
    assert.equal(editor.hasError(), true);
    assert.equal(editor.errorMessage(), '保存失败，请检查主机连接后重试');
    setTargets(editor, [makeTarget({
      revision: 41,
      user: { mode: 'normal', maxRetries: 1 },
      current: merged(basePolicy(), { mode: 'normal', maxRetries: 1 })
    })]);
    assert.equal(editor.hasError(), true, '刷新目标不得吞掉错误反馈');
    assert.equal(editor.errorMessage(), '保存失败，请检查主机连接后重试');
    assert.equal(editor.maxRetriesText, '1');
  }

  // ⑨ 校验失败不发请求；持续重试只提交模式与退避。
  {
    let saved = 0;
    const editor = createEditor(Editor, [makeTarget({ revision: 50 })], () => {
      saved++;
      return Promise.resolve('');
    });
    editor.maxRetriesText = 'abc';
    await editor.commit();
    assert.equal(saved, 0);
    assert.equal(editor.errorCode, 'max_retries');
    editor.maxRetriesText = '4';
    editor.initialDelayText = '20000';
    editor.maxDelayText = '10000';
    await editor.commit();
    assert.equal(saved, 0);
    assert.equal(editor.errorCode, 'order');
    editor.initialDelayText = '500';
    editor.maxDelayText = '10000';
    editor.mode = 'always';
    editor.maxRetriesText = 'ignored-invalid';
    assert.equal(editor.saveEnabled(), true);
    const task = editor.commit();
    assert.equal(saved, 1);
    setTargets(editor, [makeTarget({
      revision: 51,
      user: { mode: 'always' },
      current: { mode: 'always', retryableCodes: CODES.slice(), backoff: { initialDelayMs: 500, maxDelayMs: 10000, jitterRatio: 0.1 } }
    })]);
    await task;
    assert.equal(editor.maxRetriesText, '5');
  }

  // ⑩ 提供方展示名：朴素中文，不暴露内部命名空间或 live。
  {
    const editor = createEditor(Editor, [makeTarget({ revision: 60 })]);
    const deepseek = editor.providerTitle(makeTarget({ ns: 'llm-deepseek' }));
    const account = editor.providerTitle(makeTarget({ ns: 'llm-deepseek-account' }));
    const pi = editor.providerTitle(makeTarget({
      ns: 'llm-pi-ai', path: ['providers', 'relay', 'retryPolicy'], label: '团队网关'
    }));
    const generic = editor.providerTitle(makeTarget({ ns: 'llm-unknown', label: 'llm-unknown' }));
    assert.equal(deepseek, map.mobile_retry_provider_deepseek_api);
    assert.equal(account, map.mobile_retry_provider_deepseek_account);
    assert.equal(deepseek, 'DeepSeek API');
    assert.equal(account, 'DeepSeek 账号');
    assert.equal(pi, '团队网关');
    assert.equal(generic, map.mobile_retry_provider_generic);
    const hidden = editor.providerTitle(makeTarget({ ns: 'llm-other', label: 'live' }));
    assert.equal(hidden, map.mobile_retry_provider_generic);
    for (const title of [deepseek, account, pi, generic, hidden]) {
      assert.ok(!/llm-deepseek|llm-|^live$/.test(String(title)), '展示名泄漏内部标识: ' + title);
    }
  }
}

async function verify(source, resourceSource) {
  const map = verifyStatic(source, resourceSource);
  const validRetryPolicy = buildValidRetryPolicy();
  const Editor = compileEditor(source, map, validRetryPolicy);
  await verifyBehavior(Editor, map);
}

const editorSource = read(EDITOR_PATH);
const resourceSource = read(RESOURCE_PATH);
await verify(editorSource, resourceSource);
console.log('PASS mobile retry editor: real VM readback, provider switch, restore default, user-layer preservation');

if (process.argv.includes('--self-test')) {
  const mutations = [
    {
      name: 'busy 跳过刷新通知',
      source: editorSource.replace(
        "  private onTargetsChanged(): void {\n    this.targetsDirty = true;\n    this.flushTargets(false);\n  }",
        "  private onTargetsChanged(): void {\n    if (this.busyAction.length > 0) { return; }\n    this.flushTargets(false);\n  }"
      )
    },
    {
      name: '保存后臆测 revision + 1',
      source: editorSource.replace(
        '      this.awaitingRefresh = true;',
        '      this.draftRevision = target.revision + 1;\n      this.awaitingRefresh = true;'
      )
    },
    {
      name: '刷新回读条件失效',
      source: editorSource.replace(
        '    if (target.revision !== this.draftRevision || this.targetSignature(target) !== this.baselineSignature) {\n      this.applyTarget(target, false);\n    }',
        '    if (false) {\n      this.applyTarget(target, false);\n    }'
      )
    },
    {
      name: '丢弃未修改的默认等值用户字段（次数）',
      source: editorSource.replace(
        '        policy.maxRetries = existing.maxRetries;',
        '        // dropped'
      )
    },
    {
      name: '丢弃未修改的默认等值用户字段（退避）',
      source: editorSource.replace(
        '      backoff.initialDelayMs = existingBackoff.initialDelayMs;\n      hasBackoff = true;',
        '      // dropped'
      )
    },
    {
      name: 'TextInput 值改为字面量',
      source: editorSource.replace("TextInput({ text: this.maxRetriesText,", "TextInput({ text: '5',")
    },
    {
      name: '恢复默认本地伪造目标',
      source: editorSource.replace(
        "      const code: string = await this.save(target, undefined);",
        "      const code: string = await this.save(target, undefined);\n      this.applyTarget(target, false);"
      )
    },
    {
      name: '恢复继承文案回归',
      resource: resourceSource.replace('恢复默认', '恢复继承')
    },
    {
      name: '持续重试风险文案弱化',
      resource: resourceSource.replace('可能持续消耗额度', '可能消耗资源')
    },
    {
      name: '重新出现成功提示',
      resource: JSON.stringify({
        string: [...JSON.parse(resourceSource).string, {
          name: 'mobile_retry_override_note', value: '已设置自定义策略'
        }]
      }, null, 2)
    }
  ];
  for (const mutation of mutations) {
    const nextSource = mutation.source ?? editorSource;
    const nextResource = mutation.resource ?? resourceSource;
    assert.notEqual(nextSource + '\u0000' + nextResource, editorSource + '\u0000' + resourceSource,
      '自检变异未命中: ' + mutation.name);
    await assert.rejects(() => verify(nextSource, nextResource), '变异必须被门禁拒绝: ' + mutation.name);
  }
  console.log('PASS self-test: ' + mutations.length + ' editor mutations rejected');
}
