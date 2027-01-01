#!/usr/bin/env node
/**
 * 手机历史图片复制/保存宿主归属门禁：
 * 静态核对 MobileShell.ets 的仅显式回调接线、忙态/重入保护、上下文捕获与四类提示，
 * 并在隔离 VM 中执行真实 Shell 方法，覆盖成功/取消/异常、换图/关闭/销毁释放、
 * 迟到回包不误伤新任务也不产生副作用。
 * 用法：node tools/check-mobile-image-action-owner.mjs [--self-test]
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const SHELL = 'phone/src/main/ets/mobile/MobileShell.ets';
const SOURCE_A = 'data:image/png;base64,AAAA';
const SOURCE_B = 'data:image/png;base64,BBBB';

function method(source, name) {
  const match = source.match(new RegExp('^  (?:private )?(?:async )?' + name + '\\([\\s\\S]*?^  \\}', 'm'));
  assert.ok(match, '未找到方法 ' + name);
  return match[0];
}

function compact(text) {
  return text.replace(/\s+/g, ' ').trim();
}

function verifyStatic(source) {
  assert.ok(source.includes("import { runImageAction, shareImageSource, workspaceImageThumbnail } from './MobileImageActions';"),
    'Shell 必须从本机 MobileImageActions 导入 runImageAction');
  assert.ok(source.includes('@State private historyImageActionBusy: boolean = false;'),
    '缺少由 Shell 维护的 @State actionBusy');
  assert.ok(source.includes('private historyImageActionTicket: number = 0;'), '缺少图片操作独立票据');

  const wire = source.match(/MobileHistoryImage\(\{[\s\S]*?\}\)/);
  assert.ok(wire, '未找到 MobileHistoryImage 接线');
  assert.ok(wire[0].includes('source: this.historyImageUri,'), '必须使用已加载的 data URL 源');
  assert.ok(wire[0].includes('actionBusy: this.historyImageActionBusy,'), '忙态必须传给预览按钮');
  assert.ok(wire[0].includes('onDecodeFailed: (): void => { this.onHistoryImageDecodeFailed(); },'),
    '解码失败回调必须保留');
  assert.ok(wire[0].includes('onInsertText: this.historyImageInsertSink(),'), 'OCR 插入草稿回调必须保留');
  assert.ok(wire[0].includes('onImageAction: (action: string): void => { this.onHistoryImageAction(action); }'),
    '只允许显式点击通过 onImageAction 进入宿主处理');
  assert.equal((source.match(/this\.onHistoryImageAction\(/g) || []).length, 1,
    'onHistoryImageAction 只允许在预览回调接线中调用一次');
  assert.equal((source.match(/\brunImageAction\(/g) || []).length, 2, '历史图片和工作区图片各有一处显式 IO');
  assert.equal((source.match(/this\.copyWorkspaceImage\(/g)||[]).length,1);
  assert.ok(method(source,'workspaceImageHandler').includes('this.copyWorkspaceImage('));
  assert.ok(method(source,'copyWorkspaceImage').includes("await runImageAction('copy', source, name, context, current)"));

  const action = method(source, 'onHistoryImageAction');
  assert.ok(!/console\.|hilog|fetch\(|http:\/\/|https:\/\/|WebSocket|requestPermissions|preferences|writeFile|appendFile|setClipboard|pasteboard|sendMessage|sendPrompt|upload/.test(action),
    '图片操作宿主禁止日志/网络/持久化/权限申请/自动复制发送');
  assert.ok(!/\bany\b|\bunknown\b|\bas\s/.test(action), '新增宿主方法遵守 ArkTS 严格子集');

  for (const part of [
    "if (action !== 'save' && action !== 'copy') {",
    'if (this.historyImageActionBusy) {',
    'const ticket: number = this.historyImageTicket;',
    'const file: MessageAttachment | undefined = this.historyImageFile;',
    'const source: string = this.historyImageUri;',
    'const owner: string = this.historyImageOwner;',
    'const generation: number = this.historyImageGeneration;',
    'const host: string = this.composerHost;',
    'const session: string = this.composerSession;',
    'const connection: number = this.connectGeneration;',
    "const name: string = file?.name ?? this.historyPictureName;",
    'const context: common.Context | undefined = this.getUIContext().getHostContext();',
    'result = await runImageAction(action, source, name, context,',
    '(): boolean => this.historyImageActionCurrent(actionTicket, ticket, file, source, owner, generation,',
    'host, session, connection));',
    'if (actionTicket !== this.historyImageActionTicket) {',
    'const current: boolean = this.historyImageActionCurrent(actionTicket, ticket, file, source, owner, generation,',
    'this.historyImageActionBusy = false;',
    "if (!current || result === 'cancelled') {",
    'this.applyHistoryImageActionResult(result);'
  ]) {
    assert.ok(compact(action).includes(compact(part)), '图片操作处理器缺少约束：' + part);
  }
  assert.ok(!action.includes('getContext(this)'), '必须使用本机 getUIContext().getHostContext()');
  assert.ok(action.indexOf('await runImageAction(') < action.indexOf('this.applyHistoryImageActionResult(result);'),
    '结果提示必须晚于异步操作与当前性校验');
  assert.ok(action.indexOf('const current: boolean = this.historyImageActionCurrent(')
    < action.indexOf('this.historyImageActionBusy = false;'), '先校验当前性再释放忙态');
  assert.ok(action.indexOf("if (!current || result === 'cancelled') {")
    < action.indexOf('this.applyHistoryImageActionResult(result);'), '取消静默且过期结果不得提示');
  assert.ok(action.includes('source.indexOf(\'data:image/\') !== 0'), '仅允许本机 data:image 来源');
  assert.ok(action.includes('this.historyImageCurrent(owner, generation)'), '起始必须校验会话与浮层当前态');

  const current = method(source, 'historyImageActionCurrent');
  for (const part of [
    'this.historyImageActionBusy && actionTicket === this.historyImageActionTicket',
    'ticket === this.historyImageTicket && this.historyImageFile === file && this.historyImageUri === source',
    'this.historyImageOwner === owner && this.historyImageGeneration === generation',
    'host === this.composerHost && session === this.composerSession && connection === this.connectGeneration',
    "this.activeHostId === host && this.sheet === 'historyImage'",
    'this.historyImageCurrent(owner, generation)'
  ]) {
    assert.ok(compact(current).includes(compact(part)), '当前性校验缺少：' + part);
  }

  const apply = method(source, 'applyHistoryImageActionResult');
  for (const [value, key] of [
    ['saved', 'mobile_image_action_saved'],
    ['copied', 'mobile_image_action_copied'],
    ['too-large', 'mobile_image_action_too_large'],
    ['failed', 'mobile_image_action_failed']
  ]) {
    assert.ok(apply.includes("result === '" + value + "'"), '缺少结果分支 ' + value);
    const branch = new RegExp("result === '" + value + "'[\\s\\S]*?showToast\\(\\{ message: \\$r\\('app\\.string\\." + key + "'\\) \\}\\)");
    assert.match(apply, branch, value + ' 必须映射到 ' + key);
  }
  assert.ok(!apply.includes('cancelled'), '取消必须静默，不得绑定提示');

  const release = method(source, 'releaseHistoryImage');
  assert.ok(release.includes('this.historyImageActionTicket++;'), '释放必须作废在途操作票据');
  assert.ok(release.includes('this.historyImageActionBusy = false;'), '释放必须清除忙态');
  for (const part of ['this.historyImageTicket++;', 'this.historyImageFile = undefined;',
    "this.historyImageOwner = '';", 'this.historyImageGeneration = -1;', "this.historyImageUri = '';",
    'this.historyImageLoading = false;', 'this.historyImageFailed = false;']) {
    assert.ok(release.includes(part), '释放必须保留既有图片状态清理：' + part);
  }
  const request = method(source, 'requestHistoryImage');
  assert.ok(request.includes('this.historyImageActionTicket++;')
    && request.includes('this.historyImageActionBusy = false;'), '切图/重试发起新加载必须释放忙态');
  assert.ok(request.indexOf('this.historyImageActionBusy = false;') < request.indexOf('const ticket: number = ++this.historyImageTicket;'),
    '切图必须先取消旧操作再开始新加载');
  const failed = method(source, 'onHistoryImageDecodeFailed');
  assert.ok(failed.includes('this.historyImageActionTicket++;')
    && failed.includes('this.historyImageActionBusy = false;'), '解码失败切图必须释放忙态');
  assert.ok(source.includes('this.releaseHistoryImage();'), '销毁/关闭必须沿用统一释放入口');
  assert.ok(!source.includes('@Prop actionBusy'), '忙态由 Shell 维护，不得在 Shell 中误用子组件属性');
}

class Deferred {
  constructor() {
    this.promise = new Promise((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });
  }
}

function compile(source, sandbox) {
  const names = ['messageSessionCurrent', 'historyImageCurrent', 'releaseHistoryImage', 'dismissHistoryImage',
    'requestHistoryImage', 'onHistoryImageDecodeFailed', 'historyImageActionCurrent',
    'applyHistoryImageActionResult', 'onHistoryImageAction', 'shareHistoryImage', 'shareImageContent'];
  const code = ['class Shell {', ...names.map((name) => method(source, name)), '}', 'Shell'].join('\n');
  return runInNewContext(stripTypeScriptTypes(code), sandbox);
}

function fixture(source, options = {}) {
  const toasts = [];
  const runCalls = [];
  const context = { label: 'local-host-context' };
  const pending = [];
  const sandbox = {
    $r: (key) => key,
    Promise,
    Object,
    String,
    Number,
    Math,
    shareText: options.text,
    shareOriginal: options.share,
    async shareImageSource(source, name, current, send) {
      if (options.wait) await options.wait;
      return current() && send(name, source, current);
    },
    runImageAction(action, imageSource, imageName, hostContext, current) {
      const call = { action, source: imageSource, name: imageName, context: hostContext, current };
      runCalls.push(call);
      if (typeof options.run === 'function') {
        return options.run(call, pending);
      }
      const deferred = new Deferred();
      pending.push(deferred);
      return deferred.promise;
    }
  };
  const Shell = compile(source, sandbox);
  const ui = new Shell();
  const fileA = { kind: 'image', name: 'photo-a.png', mediaType: 'image/png', previewable: true };
  const fileB = { kind: 'image', name: 'photo-b.png', mediaType: 'image/png', previewable: true };
  let contextValue = context;
  let loadPromise = options.loadPromise ?? Promise.resolve(SOURCE_B);
  Object.assign(ui, {
    active: true,
    detailOpen: true, appForegroundActive:true, panelPage:'', shareContext:()=>contextValue,
    activeHostId: 'host-a',
    composerHost: 'host-a',
    composerKey: '5:host-a:sess-a',
    composerSession: 'sess-a',
    connectGeneration: 7,
    sheet: 'historyImage',
    featureSheetVisible: true,
    historyImageTicket: 4,
    historyImageFile: fileA,
    historyImageOwner: '5:host-a:sess-a',
    historyImageGeneration: 7,
    historyImageUri: SOURCE_A,
    historyImageLoading: false,
    historyImageFailed: false,
    historyImageActionBusy: false,
    historyImageActionTicket: 0,
    hub: {
      snapshot() {
        return { selectedSessionId: 'sess-a' };
      },
      loadSessionImage(file) {
        return typeof loadPromise === 'function' ? loadPromise(file) : loadPromise;
      }
    },
    messageSessionCurrent(owner, generation) {
      return this.active && this.detailOpen && owner === this.composerKey
        && generation === this.connectGeneration && this.activeHostId === this.composerHost
        && this.composerSession.length > 0
        && this.hub.snapshot().selectedSessionId === this.composerSession;
    },
    closeSheet() {
      this.sheet = '';
      this.featureSheetVisible = false;
      this.releaseHistoryImage();
    },
    getUIContext() {
      return {
        getHostContext() { return contextValue; },
        getPromptAction() {
          return { showToast(args) { toasts.push(args.message); } };
        }
      };
    }
  });
  return {
    ui, fileA, fileB, context, toasts, runCalls, pending,
    setContext(value) { contextValue = value; },
    setLoad(value) { loadPromise = value; }
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

async function expectResult(result, expectedToast) {
  const source = read(SHELL);
  const env = fixture(source, {
    run: () => Promise.resolve(result)
  });
  await env.ui.onHistoryImageAction('copy');
  assert.equal(env.ui.historyImageActionBusy, false, result + ' 完成后必须释放忙态');
  assert.deepEqual(env.toasts, expectedToast === null ? [] : ['app.string.' + expectedToast],
    result + ' 提示不符');
}

async function verifyBehavior(source) {
  {
    const images = [], texts = [];
    const {ui,context}=fixture(source,{
      share:async (ctx,name,bytes,current,image)=>{images.push([ctx,name,bytes,current(),image]);return true;},
      text:async (ctx,record)=>{texts.push([ctx,record.content]);return true;}
    });
    assert.equal(await ui.shareHistoryImage(''),true);
    assert.deepEqual(images,[[context,'photo-a.png',SOURCE_A,true,true]]);
    assert.equal(await ui.shareHistoryImage('wrong panel'),false);
    ui.panelPage='historyImageOcr';
    assert.equal(await ui.shareHistoryImage(''),false);
    assert.equal(await ui.shareHistoryImage('   '),false);
    assert.equal(await ui.shareHistoryImage(' Edited\n结果 '),true);
    assert.deepEqual(texts,[[context,' Edited\n结果 ']]);
    assert.equal(images.length,1);
    assert.equal(ui.historyImageActionBusy,false);
    assert.equal(ui.historyImageSaving,false);
  }
  for(const patch of [{historyImageTicket:77},{historyImageFile:{}},{historyImageUri:SOURCE_B},
    {appForegroundActive:false},{sheetDismissing:true},{featureSheetVisible:false},{pendingSheetVisible:true},
    {connectGeneration:8},{composerSession:'changed'},{panelPage:'historyImageOcr'}]){
    const wait=new Deferred();
    const {ui}=fixture(source,{wait:wait.promise,share:()=>assert.fail('expired owner')});
    const result=ui.shareHistoryImage('');
    assert.equal(ui.historyImageActionBusy,true);
    assert.equal(await ui.shareHistoryImage(''),false);
    Object.assign(ui,patch);
    wait.resolve();
    assert.equal(await result,false);
    assert.equal(ui.historyImageActionBusy,false);
  }
  // 成功复制/保存与失败/过大/取消/异常映射。
  await expectResult('copied', 'mobile_image_action_copied');
  await expectResult('saved', 'mobile_image_action_saved');
  await expectResult('failed', 'mobile_image_action_failed');
  await expectResult('too-large', 'mobile_image_action_too_large');
  await expectResult('cancelled', null);

  {
    const env = fixture(source, { run: () => Promise.reject(new Error('io-failure')) });
    await env.ui.onHistoryImageAction('save');
    assert.equal(env.ui.historyImageActionBusy, false);
    assert.deepEqual(env.toasts, ['app.string.mobile_image_action_failed'], '异常必须转为失败提示');
  }

  // 忙态保护、参数透传、重入拦截与正常完成清理。
  {
    const env = fixture(source);
    const first = env.ui.onHistoryImageAction('copy');
    assert.equal(env.ui.historyImageActionBusy, true, '点击后立即进入忙态');
    assert.equal(env.runCalls.length, 1);
    const call = env.runCalls[0];
    assert.equal(call.action, 'copy');
    assert.equal(call.source, SOURCE_A);
    assert.equal(call.name, 'photo-a.png');
    assert.equal(call.context, env.context, '必须传入本机 HostContext');
    assert.equal(call.current(), true, '操作进行中 current 应为真');
    await env.ui.onHistoryImageAction('save');
    await env.ui.onHistoryImageAction('copy');
    assert.equal(env.runCalls.length, 1, '忙态期间重入不得发起第二次操作');
    env.pending[0].resolve('copied');
    await first;
    assert.equal(env.ui.historyImageActionBusy, false, '完成后释放忙态');
    assert.deepEqual(env.toasts, ['app.string.mobile_image_action_copied']);
    assert.equal(call.current(), false, '完成后旧 current 回调失效');
  }

  // 非法动作、空源/非 data:image、错误浮层或会话不发起操作。
  {
    const env = fixture(source);
    await env.ui.onHistoryImageAction('delete');
    assert.equal(env.runCalls.length, 0);
    assert.equal(env.ui.historyImageActionBusy, false);
    env.ui.historyImageUri = '';
    await env.ui.onHistoryImageAction('copy');
    env.ui.historyImageUri = 'https://example.invalid/a.png';
    await env.ui.onHistoryImageAction('copy');
    env.ui.historyImageUri = SOURCE_A;
    env.ui.sheet = 'settings';
    await env.ui.onHistoryImageAction('copy');
    env.ui.sheet = 'historyImage';
    env.ui.composerSession = 'sess-b';
    await env.ui.onHistoryImageAction('copy');
    assert.equal(env.runCalls.length, 0, '非法/非当前上下文不得调用 IO');
    assert.deepEqual(env.toasts, []);
  }

  // 缺少 HostContext 时按失败提示且不调用 runImageAction。
  {
    const env = fixture(source);
    env.setContext(undefined);
    await env.ui.onHistoryImageAction('save');
    assert.equal(env.runCalls.length, 0);
    assert.equal(env.ui.historyImageActionBusy, false);
    assert.deepEqual(env.toasts, ['app.string.mobile_image_action_failed']);
  }

  // 每项捕获上下文变化都必须让 current 失效，且迟到结果不产生提示。
  {
    const cases = [
      ['ticket', (ui) => { ui.historyImageTicket++; }],
      ['file', (ui, env) => { ui.historyImageFile = env.fileB; }],
      ['source', (ui) => { ui.historyImageUri = SOURCE_B; }],
      ['owner', (ui) => { ui.historyImageOwner = '5:host-b:sess-a'; }],
      ['generation', (ui) => { ui.historyImageGeneration = 8; }],
      ['host', (ui) => { ui.composerHost = 'host-b'; }],
      ['session', (ui) => { ui.composerSession = 'sess-b'; }],
      ['connection', (ui) => { ui.connectGeneration = 8; }],
      ['activeHost', (ui) => { ui.activeHostId = 'host-b'; }],
      ['sheet', (ui) => { ui.sheet = 'settings'; }],
      ['listener', (ui) => { ui.active = false; }],
      ['decode', (ui) => { ui.detailOpen = false; }]
    ];
    for (const [label, mutate] of cases) {
      const env = fixture(source);
      const pending = env.ui.onHistoryImageAction('save');
      const call = env.runCalls[0];
      assert.equal(call.current(), true, label + ' 变更前 current 应为真');
      mutate(env.ui, env);
      assert.equal(call.current(), false, label + ' 变化后 current 必须失效');
      env.pending[0].resolve('saved');
      await pending;
      assert.deepEqual(env.toasts, [], label + ' 过期回包不得提示');
      assert.equal(env.ui.historyImageActionBusy, false, label + ' 过期回包不得残留忙态');
    }
  }

  // 关闭浮层释放忙态，迟到回包不提示；重新打开后的新操作不受旧回包影响。
  {
    const env = fixture(source);
    const oldTask = env.ui.onHistoryImageAction('copy');
    assert.equal(env.ui.historyImageActionBusy, true);
    env.ui.dismissHistoryImage();
    assert.equal(env.ui.sheet, '');
    assert.equal(env.ui.historyImageActionBusy, false, '关闭浮层必须释放忙态');
    env.pending[0].resolve('copied');
    await oldTask;
    assert.deepEqual(env.toasts, [], '关闭后的迟到回包不得提示');

    // 换图后旧回包不能清掉新任务忙态，也不能提示；新任务正常完成。
    const env2 = fixture(source);
    const first = env2.ui.onHistoryImageAction('copy');
    const firstCall = env2.runCalls[0];
    env2.ui.releaseHistoryImage();
    assert.equal(env2.ui.historyImageActionBusy, false, '释放必须清忙态');
    Object.assign(env2.ui, {
      sheet: 'historyImage', historyImageTicket: 9, historyImageFile: env2.fileB,
      historyImageOwner: env2.ui.composerKey, historyImageGeneration: env2.ui.connectGeneration,
      historyImageUri: SOURCE_B
    });
    const second = env2.ui.onHistoryImageAction('save');
    assert.equal(env2.ui.historyImageActionBusy, true);
    const secondCall = env2.runCalls[1];
    assert.equal(firstCall.current(), false, '换图后旧 current 必须失效');
    assert.equal(secondCall.current(), true, '新图片 current 必须有效');
    env2.pending[0].resolve('saved');
    await first;
    assert.equal(env2.toasts.length, 0, '旧回包不得提示');
    assert.equal(env2.ui.historyImageActionBusy, true, '旧回包不得清除新任务忙态');
    env2.pending[1].resolve('saved');
    await second;
    assert.equal(env2.ui.historyImageActionBusy, false);
    assert.deepEqual(env2.toasts, ['app.string.mobile_image_action_saved'], '仅新任务提示一次');
  }

  // 重新发起加载（切图/重试）与解码失败切图均释放忙态并作废旧回包。
  {
    const env = fixture(source);
    env.setLoad(() => new Promise(() => {}));
    const oldTask = env.ui.onHistoryImageAction('copy');
    env.ui.requestHistoryImage(env.fileB, env.ui.composerKey, env.ui.connectGeneration);
    assert.equal(env.ui.historyImageActionBusy, false, '重新加载必须释放忙态');
    env.pending[0].resolve('copied');
    await oldTask;
    assert.deepEqual(env.toasts, [], '重新加载后旧回包不得提示');

    const env2 = fixture(source);
    const old2 = env2.ui.onHistoryImageAction('save');
    env2.ui.onHistoryImageDecodeFailed();
    assert.equal(env2.ui.historyImageActionBusy, false, '解码失败必须释放忙态');
    assert.equal(env2.ui.historyImageFailed, true);
    env2.pending[0].resolve('saved');
    await old2;
    assert.deepEqual(env2.toasts, [], '解码失败后旧回包不得提示');
  }

  // 异步边界反复校验 current：IO 内部取消后静默且释放忙态。
  {
    const env = fixture(source, {
      run: (call) => {
        const deferred = new Deferred();
        env.pending.push(deferred);
        return (async () => {
          assert.equal(call.current(), true);
          await deferred.promise;
          return call.current() ? 'saved' : 'cancelled';
        })();
      }
    });
    const task = env.ui.onHistoryImageAction('save');
    await flush();
    env.ui.releaseHistoryImage();
    env.pending[0].resolve('ok');
    await task;
    assert.deepEqual(env.toasts, [], 'IO 内 current 失效后不得提示');
    assert.equal(env.ui.historyImageActionBusy, false);
  }
}

function verify(source) {
  verifyStatic(source);
  return verifyBehavior(source);
}

function mutate(source, target, before, after, label) {
  if (target === null) {
    assert.ok(source.includes(before), '自测未命中变异 ' + label);
    const next = source.replace(before, after);
    assert.notEqual(next, source, '自测变异未生效 ' + label);
    return next;
  }
  const original = method(source, target);
  assert.ok(original.includes(before), '自测未命中方法 ' + target + ' 变异 ' + label);
  const changed = original.replace(before, after);
  assert.notEqual(changed, original, '自测变异未生效 ' + label);
  const next = source.replace(original, changed);
  assert.notEqual(next, source, '自测变异未生效 ' + label);
  return next;
}

const source = read(SHELL);
await verify(source);

if (process.argv.includes('--self-test')) {
  const cases = [
    [null, 'actionBusy: this.historyImageActionBusy,', 'actionBusy: false,', '忙态未传给子组件'],
    [null, 'onImageAction: (action: string): void => { this.onHistoryImageAction(action); }',
      'onImageAction: (_action: string): void => {};', '点击回调断开'],
    ['onHistoryImageAction', "if (action !== 'save' && action !== 'copy') {\n      return;\n    }", '', '非法动作拦截'],
    ['onHistoryImageAction', 'if (this.historyImageActionBusy) {\n      return;\n    }', '', '重入忙态保护'],
    ['onHistoryImageAction', 'const ticket: number = this.historyImageTicket;', 'const ticket: number = 0;', '票据捕获'],
    ['onHistoryImageAction', 'const source: string = this.historyImageUri;', "const source: string = '';", '来源捕获'],
    ['onHistoryImageAction', 'const owner: string = this.historyImageOwner;', "const owner: string = '';", '会话归属捕获'],
    ['onHistoryImageAction', 'const generation: number = this.historyImageGeneration;', 'const generation: number = -1;', '会话代际捕获'],
    ['onHistoryImageAction', 'const host: string = this.composerHost;', "const host: string = '';", '主机捕获'],
    ['onHistoryImageAction', 'const session: string = this.composerSession;', "const session: string = '';", '会话捕获'],
    ['onHistoryImageAction', 'const connection: number = this.connectGeneration;', 'const connection: number = 0;', '连接代际捕获'],
    ['onHistoryImageAction', 'const name: string = file?.name ?? this.historyPictureName;', "const name: string = '';", '文件名捕获'],
    ['onHistoryImageAction', 'const context: common.Context | undefined = this.getUIContext().getHostContext();',
      "const context: common.Context | undefined = getContext(this);", '本机上下文获取'],
    ['onHistoryImageAction', 'result = await runImageAction(action, source, name, context,',
      'result = await runImageAction(action, SOURCE_B, name, context,', '传给 IO 的来源'],
    ['onHistoryImageAction', 'result = await runImageAction(action, source, name, context,\n        (): boolean => this.historyImageActionCurrent(actionTicket, ticket, file, source, owner, generation,\n          host, session, connection));',
      "result = await runImageAction(action, source, name, context, (): boolean => true);", 'current 回调校验'],
    ['onHistoryImageAction', 'if (actionTicket !== this.historyImageActionTicket) {\n      return;\n    }', '', '旧任务票据隔离'],
    ['onHistoryImageAction', 'const current: boolean = this.historyImageActionCurrent(actionTicket, ticket, file, source, owner, generation,\n      host, session, connection);',
      'const current: boolean = true;', '回包当前性校验'],
    ['onHistoryImageAction', "this.historyImageActionBusy = false;\n    if (!current || result === 'cancelled') {",
      "if (!current || result === 'cancelled') {\n      this.historyImageActionBusy = false;", '先校验再释放忙态'],
    ['onHistoryImageAction', "if (!current || result === 'cancelled') {", "if (result === 'cancelled') {", '过期回包禁止提示'],
    ['onHistoryImageAction', "if (!current || result === 'cancelled') {", "if (!current) {", '显式取消分支'],
    ['applyHistoryImageActionResult', "result === 'too-large'", "result === 'too_large'", '过大结果映射'],
    ['applyHistoryImageActionResult', "result === 'copied'", "result === 'saved'", '复制结果映射'],
    ['applyHistoryImageActionResult', "} else if (result === 'failed') {\n      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_image_action_failed') });",
      "} else {\n      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_image_action_failed') });",
      '取消静默不得兜底提示'],
    ['releaseHistoryImage', 'this.historyImageActionTicket++;\n    this.historyImageSaving = false;\n    this.historyImageActionBusy = false;\n    this.historyImageTicket++;',
      'this.historyImageTicket++;', '释放作废旧操作与忙态'],
    ['requestHistoryImage', 'this.historyImageActionTicket++;\n    this.historyImageSaving = false;\n    this.historyImageActionBusy = false;\n    const ticket: number = ++this.historyImageTicket;',
      'const ticket: number = ++this.historyImageTicket;', '重新加载释放忙态'],
    ['onHistoryImageDecodeFailed', 'this.historyImageActionTicket++;\n    this.historyImageSaving = false;\n    this.historyImageActionBusy = false;\n    this.historyImageTicket++;\n    this.historyImageUri = \'\';\n    this.historyImageFailed = true;',
      'this.historyImageTicket++;\n    this.historyImageUri = \'\';\n    this.historyImageFailed = true;', '解码失败释放忙态'],
    ['onHistoryImageAction', "const current: boolean = this.historyImageActionCurrent(actionTicket, ticket, file, source, owner, generation,\n      host, session, connection);\n    this.historyImageSaving = false;\n    this.historyImageActionBusy = false;\n    if (!current || result === 'cancelled') {\n      return;\n    }\n    this.applyHistoryImageActionResult(result);",
      "const current: boolean = this.historyImageActionCurrent(actionTicket, ticket, file, source, owner, generation,\n      host, session, connection);\n    this.applyHistoryImageActionResult(result);\n    this.historyImageActionBusy = false;",
      '结果提示晚于校验并释放忙态'],
    ['onHistoryImageAction', 'this.historyImageActionBusy = true;',
      'this.historyImageActionBusy = true;\n    console.log(source);', '禁止日志']
  ];
  for (const [target, before, after, label] of cases) {
    const mutant = mutate(source, target, before, after, label);
    let failed = false;
    try {
      await verify(mutant);
    } catch (err) {
      failed = err instanceof assert.AssertionError || err instanceof Error;
    }
    assert.ok(failed, '自测未检出回归 ' + label);
  }
  console.log('[self-test] 通过：' + cases.length + ' 个宿主归属源码故障注入均被捕获');
}

console.log('PASS 手机历史图片复制保存宿主：显式回调/本机上下文/忙态重入/票据与图片及来源/会话主机连接代际/四类提示与取消静默/关闭换图销毁释放/过期回包无副作用');
async function verifyWorkspacePreview(source) {
  const workspace = read('phone/src/main/ets/mobile/MobileWorkspace.ets');
  const names = ['workspaceImageCurrent', 'workspaceImageOcr', 'workspaceImageHandler',
    'copyWorkspaceImage', 'documentDraftTarget', 'panelBackStep', 'archiveBlockStateFor'];
  const calls = [], notices = [], saves = [];
  const PreviewKind = {IMAGE:'image'};
  const Host = runInNewContext(stripTypeScriptTypes(['class Host {',
    ...names.map(name => method(source,name)), '} Host'].join('\n')), {
    PreviewKind, runImageAction(...args) {
      const gate = Promise.withResolvers();
      calls.push({args,gate});
      return gate.promise;
    }
  });
  const Reader=runInNewContext(stripTypeScriptTypes('class Reader {\n'+method(workspace,'embeddedImage')+'\n} Reader'),{PreviewKind});
  const page={path:'art/preview.png',name:'preview.png',kind:'image',imageSource:SOURCE_A};
  const view = Object.assign(new Reader(),{page});
  assert.equal(view.embeddedImage(),true);
  for(const key of ['sent','searchOnly','terminalSearch','imageFailed']){
    view[key]=true;
    assert.equal(view.embeddedImage(),false,key);
    view[key]=false;
  }
  for(const patch of [{note:'error'},{kind:'binary'},{imageSource:''},{imageSource:'https://example.invalid/a'}]){
    view.page={...page,...patch};
    assert.equal(view.embeddedImage(),false);
  }
  const snap={selectedSessionId:'s',filePreview:page};
  const live={...snap};
  const draft={text:'existing',files:['kept']};
  const host=Object.assign(new Host(),{sheet:'files',featureSheetVisible:true,panelPage:'',appForegroundActive:true,
    fileOpenTicket:2,filesOwner:'a',filesGeneration:3,snap,hub:{snapshot:()=>live},sessionInput:draft,
    messageSessionCurrent:(owner,generation)=>owner===host.filesOwner && generation===host.filesGeneration,
    getUIContext:()=>({getHostContext:()=>({})}),saveWorkspaceOriginal:async current=>saves.push(current),
    applyHistoryImageActionResult:status=>notices.push(status),dictationActive:()=>false,syncEditor(){},
    editSessionInput:value=>{draft.text=value;},closeSheet(){this.sheet='';}});
  const action=host.workspaceImageHandler(page);
  const toggle=host.workspaceImageOcr(page);
  const insert=host.documentDraftTarget();
  action('other');
  assert.equal(calls.length,0);
  action('save');
  assert.equal(saves[0](),true);
  action('copy'); action('copy'); action('save');
  assert.equal(saves.length,1);
  assert.equal(calls.length,1);
  assert.deepEqual(calls[0].args.slice(0,3),['copy',SOURCE_A,page.name]);
  live.filePreview={...page};
  assert.equal(calls[0].args[4](),false);
  assert.equal(saves[0](),false);
  calls[0].gate.resolve('copied');
  await new Promise(setImmediate);
  assert.deepEqual(notices,[]);
  assert.equal(host.attachBusy,false);
  toggle(true);
  assert.equal(host.panelPage,'');
  live.filePreview=page;
  toggle(true);
  assert.equal(host.panelPage,'fileOcr');
  assert.equal(host.panelBackStep(),true);
  assert.equal(host.panelPage,'');
  assert.equal(insert(page.path,'late'),false);
  toggle(true);
  for(const [obj,patch] of [[live,{archivedSessionIds:['s']}],[snap,{subagentReadOnly:true}],
    [host,{sessionInput:{}}],[host,{filesGeneration:9}],[host,{pendingSheetVisible:true}],
    [host,{attachBusy:true}],[host,{fileOpenTicket:4}],[host,{appForegroundActive:false}]]){
    const previous=Object.fromEntries(Object.keys(patch).map(k=>[k,obj[k]]));
    Object.assign(obj,patch);
    assert.equal(insert(page.path,'no'),false);
    Object.assign(obj,previous);
  }
  assert.equal(insert(page.path,'  '),false);
  assert.equal(insert(page.path,'recognized'),true);
  assert.equal(draft.text,'existing\nrecognized');
  assert.equal(draft.caret,draft.text.length);
  assert.deepEqual(draft.files,['kept']);
  assert.equal(host.sheet,'');
  assert.equal(insert(page.path,'duplicate'),false);
}
await verifyWorkspacePreview(read(SHELL));
