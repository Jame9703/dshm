import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, lstatSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, isAbsolute, resolve as resolvePath } from 'node:path';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const root = new URL('../', import.meta.url);
const source = (file) => readFileSync(new URL(file, root), 'utf8');

test('Bundle preflight preserves string and ordered array patches and rejects escapes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dshm-bundles-'));
  try {
    const names = ['single', 'array', 'missing', 'empty', 'escape'];
    const patches = ['first.yml', ['first.yml', 'next.yml'], ['first.yml', 'absent.yml'], [], '../outside.yml'];
    names.forEach((name, i) => {
      const pkg = join(dir, 'node_modules', name);
      mkdirSync(pkg, { recursive: true });
      writeFileSync(join(pkg, 'package.json'), JSON.stringify({ main: 'index.js', dsh: { bundle: { patch: patches[i] } } }));
      for (const file of ['index.js', 'first.yml', 'next.yml']) writeFileSync(join(pkg, file), '');
    });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ dsh: { profile: { bundles: names } } }));
    require('../hostcore/app/dshm-user-rows.js').sanitizeDependencies(dir);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'package.json'))).dsh.profile.bundles, ['single', 'array']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Every observation uses a new dump and paging retains an explicit short-lived snapshot', async () => {
  const commands = [];
  let now = Date.now();
  let failure = false;
  const code = source('hostcore/app/dshm-device-control.cjs').replace('async function runShell(', 'async function originalRunShell(');
  const sandbox = { require, module: { exports: {} }, Buffer, Date: class extends Date { static now() { return now; } },
    runShell: async (port, command) => {
      if (command.startsWith('hidumper')) return { ok: true, output: 'Focus window: 91\n' };
      commands.push(command);
      return { ok: true, output: failure ? '' : JSON.stringify({ attributes: { bundleName:'test.app', focused:'true', text: 'view-' + commands.length, type: 'Button', accessibilityText: 'Settings', bounds: '[0,0][30,40]' } }) };
    } };
  runInNewContext(code, sandbox);
  const observe = sandbox.module.exports.observe;
  const first = await observe(1234);
  const second = await observe(1234);
  assert.notEqual(first.snapshotId, second.snapshotId);
  assert.notEqual(commands[0], commands[1]);
  assert.match(commands[0], /dumpLayout -w 91/);
  assert.equal(first.nodes[0].label, 'Settings');
  assert.equal((await observe(1234, { snapshotId: first.snapshotId })).nodes[0].text, 'view-1');
  assert.equal(commands.length, 2);
  assert.equal((await observe(4321, { snapshotId: first.snapshotId })).ok, false);
  now += 31000;
  assert.equal((await observe(1234, { snapshotId: first.snapshotId })).ok, false);
  const all = await observe(1234, { allWindows:true });
  assert.equal(all.windowId, null);
  assert.doesNotMatch(commands.at(-1), /dumpLayout -w/);
  failure = true;
  assert.equal((await observe(1234)).ok, false);
});

test('UI actions share one approved connection; failed inputs are never replayed', async () => {
  const { createUiSession } = require('../hostcore/app/dshm-device-control.cjs');
  const opened = [], writes = [];
  const pool = createUiSession(async port => {
    const connection = { open: true, close() { this.open = false; }, async exec(cmd) {
      writes.push(cmd);
      if (cmd === 'lost') { this.open = false; return { ok: false }; }
      return { ok: true };
    } };
    opened.push([port, connection]);
    return { ok: true, connection };
  });
  try {
    await Promise.all([pool.acquire(11, {}), pool.exec(11, 'tap', {})]);
    assert.equal(opened.length, 1);
    assert.equal(pool.connected(11), true);
    assert.equal(pool.connected(22), false);
    assert.equal((await pool.exec(11, 'lost', {})).ok, false);
    assert.equal(pool.connected(11), false);
    assert.deepEqual(writes, ['tap', 'lost']);
    await pool.exec(11, 'next', {});
    assert.equal(opened.length, 2);
    await pool.acquire(22, {});
    assert.equal(opened[1][1].open, false);
  } finally { pool.close(); }
  assert.equal(opened.at(-1)[1].open, false);
});

test('launch selects the unique entry, waits for system feedback and rejects textual errors', async () => {
  const { launch } = require('../hostcore/app/dshm-device-control.cjs');
  const calls = [];
  let fail = false;
  const options = { launchCache: new Map(), uiSession: { exec: async (_port, cmd) => {
    calls.push(cmd);
    if (cmd.startsWith('bm dump')) return { ok: true, output: 'app:\n{"hapModuleInfos":[{"moduleType":3},{"moduleType":1,"mainElementName":"app.x.Main","abilityInfos":[{"name":"Main"}]}]}' };
    return { ok: true, output: (fail ? 'error: failed to start ability.' : 'start ability successfully.') + '\n__dshm_ui_status__0\n' };
  } } };
  assert.equal((await launch(1, 'app.x', undefined, options)).ok, true);
  assert.match(calls[1], /-a Main -W;/);
  fail = true;
  assert.equal((await launch(1, 'app.x', undefined, options)).ok, false);
  assert.equal(calls.filter(c => c.startsWith('bm dump')).length, 1);
  assert.equal(options.launchCache.size, 0);
});

test('Observation pages can reach nodes after 100 and preserve type and label within output budget', () => {
  const code = source('hostcore/plugins/dshm-device-control-tools/lib/index.js');
  const formatter = code.slice(code.indexOf('function formatNodes('), code.indexOf('\nfunction apply('));
  const format = runInNewContext('const MAX_TEXT = 12000;\n' + formatter + '\nformatNodes');
  const nodes = Array.from({ length: 338 }, (_, i) => ({ text: i === 337 ? 'LAST' : '', type: 'Button', label: 'Accessible label', id: String(i), bounds: '[0,0][1,1]' }));
  const result = { nodes, snapshotId: 'snapshot', capturedAt: 1 };
  const text = format(result, 300, 60);
  assert.ok(text.includes('LAST') && text.includes('type="Button"') && text.includes('Accessible label'));
  assert.ok(text.includes('338.') && text.includes('已列完'));
  const button = format({ ...result, nodes:[{ type:'Button', text:'Open', bounds:'[11,21][30,32]', clickable:true }] }, 0, 1);
  assert.match(button, /tap=\(20,26\)/);
  assert.match(format(result, 0, 2, 'LAST'), /LAST/);
  const long = format({ ...result, nodes: nodes.map((node) => ({ ...node, text: 'x'.repeat(500) })) }, 0, 100);
  assert.ok(long.length <= 12000 && long.includes('offset='));
});

test('directional swipe uses the actual foreground window on a landscape display', async () => {
  const { swipe } = require('../hostcore/app/dshm-device-control.cjs');
  let gesture;
  const options = { uiSession: { exec: async (_port, cmd) => {
    if (cmd.startsWith('hidumper')) return { ok:true, output:
      'pref 0 138 55 1 102 0 111 0 [ 600 300 1600 800 ]\nFocus window: 55\n' };
    gesture = cmd;
    return {ok:true,output:'__dshm_ui_status__0'};
  } } };
  assert.equal((await swipe(2, { direction:'up' }, options)).ok, true);
  assert.match(gesture, /-T -m 1400 860 1400 540 160/);
});

test('verified tap checks its window, waits for an exact page marker and never replays input', async () => {
  const { tap } = require('../hostcore/app/dshm-device-control.cjs');
  let inputs = 0, focusReads = 0, modal = false, ready = false, switchFocus = false;
  const bundle = 'app.settings';
  const options = { uiSession: { exec: async (_port, cmd) => {
    if (cmd.startsWith('hidumper')) {
      focusReads++;
      const id = switchFocus && focusReads % 2 === 0 ? 92 : 91;
      return { ok:true, output:`settings 0 52 ${id} 1 102 0 4 0 [ 0 0 1200 800 ]\nFocus window: ${id}` };
    }
    if (cmd.startsWith('uitest dumpLayout')) {
      const nodes = [{attributes:{type:'button', text:'Settings', clickable:'true', bounds:'[10,10][100,60]'}}];
      if (ready && inputs) nodes.push({attributes:{type:'StaticText', text:'Palette', bounds:'[100,20][200,60]'}});
      if (modal) nodes.push({attributes:{type:'dialog', description:'Other dialog', bounds:'[100,20][400,600]'}});
      return { ok:true, output:JSON.stringify({ attributes:{ focused:'true',hostWindowId:'91',bundleName:bundle }, children:nodes }) };
    }
    inputs++;
    return { ok:true, output:'__dshm_ui_status__0' };
  } } };
  const args = { bundle,text:'Settings',role:'button',expect:'Palette' };
  ready = true;
  assert.deepEqual(await tap(6, args, options), { ok:true, clicked:true, observed:'Palette' });
  assert.deepEqual(await tap(6, args, options), { ok:true, clicked:false, observed:'Palette' });
  assert.equal(inputs,1);
  ready = false;
  switchFocus = true;
  focusReads = 0;
  assert.match((await tap(6, args, options)).error,/未点击/);
  assert.equal(inputs,1);
  switchFocus = false;
  modal = true;
  assert.match((await tap(6, args, options)).error,/找到 0 个/);
  assert.equal(inputs,1);
  modal = false;
  assert.match((await tap(6, args, options)).error,/已发送一次点击/);
  assert.equal(inputs,2);
});

test('a feed batch reuses its observation and stops when foreground changes', async () => {
  const { observe, swipe } = require('../hostcore/app/dshm-device-control.cjs');
  let gestures = 0, dumps = 0, changeWindow = false;
  const options = { uiSession: { exec: async (_port, cmd) => {
    if (cmd.startsWith('hidumper')) {
      const id = changeWindow && gestures ? '56' : '55';
      return { ok:true, output:`feed 0 138 ${id} 1 102 0 111 0 [ 600 300 1600 800 ]\nFocus window: ${id}\n` };
    }
    if (cmd.startsWith('uitest dumpLayout')) {
      dumps++;
      return { ok:true, output:'{"attributes":{"bundleName":"app.feed","focused":"true"}}' };
    }
    gestures++;
    return { ok:true, output:'__dshm_ui_status__0' };
  } } };
  const args = { direction:'up', bundle:'app.feed', count:2 };
  assert.equal((await swipe(3, { ...args, bundle:'app.other' }, options)).completed, 0);
  assert.equal(gestures, 0);
  const observation = await observe(3, options);
  const before = dumps;
  assert.deepEqual(await swipe(3, { ...args, snapshotId:observation.snapshotId }, options), { ok:true, completed:2 });
  assert.equal(dumps, before);
  gestures = 0;
  changeWindow = true;
  const stopped = await swipe(3, { ...args, snapshotId:observation.snapshotId }, options);
  assert.equal(stopped.completed, 1);
  assert.equal(stopped.ok, false);
  assert.equal(gestures, 1);
});

test('browse_feed checks the target feed and only counts observed video changes', async () => {
  const { browseFeed } = require('../hostcore/app/dshm-device-control.cjs');
  const bundle = 'com.ss.hm.ugc.aweme';
  let gestures = 0, launches = 0, focusReads = 0, hold = false, modal = false;
  let losesFocusAfterSwipe = false;
  let switchFocusOnRead = 0;
  const options = { uiSession: { exec: async (_port, cmd) => {
    if (cmd.startsWith('bm dump')) return {ok:true,output:'{"hapModuleInfos":[{"moduleType":1,"mainAbility":"MainAbility"}]}'};
    if (cmd.startsWith('aa start')) { launches++; return {ok:true,output:'start ability successfully.\n__dshm_ui_status__0'}; }
    if (cmd.includes('-accessibility"')) return {ok:true,output:'Unsupported native tree format'};
    if (cmd.startsWith('hidumper')) {
      focusReads++;
      const id = switchFocusOnRead > 0 && focusReads >= switchFocusOnRead ? 92 : 91;
      return {ok:true,output:`aweme 0 52 ${id} 1 102 0 4 0 [ 0 0 1200 800 ]\nFocus window: ${id}`};
    }
    if (cmd.startsWith('uitest dumpLayout')) {
      const video = { attributes: { id: (hold ? 20 : 20 + gestures) + (hold || gestures % 2 ? 'o_feed_player_view' : 'o_feed_play') } };
      const feed = { attributes: { type:'Swiper',id:'homepage_hot_1',bounds:'[0,0][1200,800]' },children:[video] };
      const dialog = { attributes: { type:'Dialog' } };
      const focused = losesFocusAfterSwipe && gestures ? 'false' : 'true';
      return {ok:true,output:JSON.stringify({ attributes:{ focused,hostWindowId:'91',bundleName:bundle },
        children:modal ? [feed,dialog] : [feed] })};
    }
    gestures++;
    return {ok:true,output:'__dshm_ui_status__0'};
  } } };
  const success = await browseFeed(4, { bundle,count:3 }, options);
  assert.equal(success.verified,3);
  assert.equal(success.attempted,3);
  assert.equal(launches,1);
  assert.equal(focusReads,4);
  hold = true;
  const stalled = await browseFeed(4, { bundle,count:3 }, options);
  assert.equal(stalled.ok,false);
  assert.equal(stalled.verified,0);
  assert.equal(stalled.attempted,1);
  modal = true;
  const blocked = await browseFeed(4, { bundle,count:3 }, options);
  assert.equal(blocked.attempted,0);
  assert.equal((await browseFeed(4, { bundle:'app.other',count:3 }, options)).ok,false);
  assert.equal(gestures,4);
  gestures = 0;
  modal = false;
  losesFocusAfterSwipe = true;
  const switched = await browseFeed(4, { bundle,count:3 }, options);
  assert.equal(switched.attempted,1);
  assert.equal(switched.verified,0);
  assert.match(switched.error,/不在前台/);
  gestures = 0;
  losesFocusAfterSwipe = false;
  switchFocusOnRead = focusReads + 2;
  const switchedBeforeInput = await browseFeed(4, { bundle,count:3 }, options);
  assert.equal(switchedBeforeInput.attempted,0);
  assert.match(switchedBeforeInput.error,/未识别到抖音推荐流/);
});

test('native feed readback confirms the scoped item without a layout export', async () => {
  const { browseFeed } = require('../hostcore/app/dshm-device-control.cjs');
  const bundle = 'com.ss.hm.ugc.aweme';
  let gestures = 0, layoutReads = 0, modal = false, transitioning = false;
  function row(depth, type, id) {
    const prefix = ' '.repeat(depth);
    return [prefix + `|-> ${type} childSize:1`, ...['ID: 55', 'compid: ' + id, 'text: ',
      'accessibilityText: ', 'top: 0', 'left: 0', 'width: 1200', 'height: 800', 'visible: 1']
      .map(field => prefix + '  | ' + field)].join('\n');
  }
  const options = { uiSession: { exec: async (_port, cmd) => {
    if (cmd.startsWith('bm dump')) return {ok:true,output:'{"hapModuleInfos":[{"moduleType":1,"mainAbility":"MainAbility"}]}'};
    if (cmd.startsWith('aa start')) return {ok:true,output:'start ability successfully.\n__dshm_ui_status__0'};
    if (cmd.includes('-accessibility"')) {
      const overlap = transitioning ? [row(6,'__Common__',(19 + gestures) + 'o_feed_player_view')] : [];
      transitioning = false;
      return {ok:true,output:[
        'WinId: 91', 'IsVisible: true', 'bundleName:' + bundle, row(2, 'root', ''),
        row(4, 'Swiper', 'homepage_hot_1'), row(6, '__Common__', (20 + gestures) + 'o_feed_player_view'),
        ...overlap, ...(modal ? [row(4,'Dialog','login')] : [])
      ].join('\n')};
    }
    if (cmd.startsWith('hidumper')) return {ok:true,output:'aweme 0 52 91 1 102 0 4 0 [ 0 0 1200 800 ]\nFocus window: 91'};
    if (cmd.startsWith('uitest dumpLayout')) {layoutReads++; return {ok:false,error:'unexpected layout dump'};}
    gestures++;
    transitioning = true;
    return {ok:true,output:'__dshm_ui_status__0'};
  } } };
  const result = await browseFeed(4, { bundle,count:3 }, options);
  assert.equal(result.ok,true);
  assert.equal(result.verified,3);
  assert.equal(result.nativeReads,7);
  assert.equal(layoutReads,0);
  modal = true;
  const blocked = await browseFeed(4, { bundle,count:3 }, options);
  assert.equal(blocked.attempted,0);
  assert.match(blocked.error,/弹窗/);
});

test('browse_feed waits for the actual Douyin foreground after the launch acknowledgement', async () => {
  const { browseFeed } = require('../hostcore/app/dshm-device-control.cjs');
  const bundle = 'com.ss.hm.ugc.aweme';
  let focusReads = 0, gestures = 0;
  const options = { uiSession: { exec: async (_port, cmd) => {
    if (cmd.startsWith('bm dump')) return {ok:true,output:'{"hapModuleInfos":[{"moduleType":1,"mainAbility":"MainAbility"}]}'};
    if (cmd.startsWith('aa start')) return {ok:true,output:'start ability successfully.\n__dshm_ui_status__0'};
    if (cmd.includes('-accessibility"')) return {ok:true,output:'Native component tree unavailable'};
    if (cmd.startsWith('hidumper')) {
      const id = ++focusReads === 1 ? 50 : 91;
      return {ok:true,output:`window 0 52 ${id} 1 102 0 4 0 [ 0 0 1200 800 ]\nFocus window: ${id}`};
    }
    if (cmd.startsWith('uitest dumpLayout')) {
      const id = / -w (\d+)/.exec(cmd)[1];
      if (id === '50') return {ok:true,output:JSON.stringify({
        attributes:{focused:'true',hostWindowId:id,bundleName:'app.previous'}
      })};
      const item = (7714275597589542794n + BigInt(gestures)).toString();
      return {ok:true,output:JSON.stringify({
        attributes:{focused:'true',hostWindowId:id,bundleName:bundle},
        children:[{attributes:{type:'Swiper',id:'homepage_hot_1',bounds:'[0,0][1200,800]'},
          children:[{attributes:{id:`homepage_hot0${item}o_sim_player_view`}}]}]
      })};
    }
    assert.ok(focusReads > 2);
    gestures++;
    return {ok:true,output:'__dshm_ui_status__0'};
  } } };
  const result = await browseFeed(4,{bundle,count:3},options);
  assert.equal(result.ok,true);
  assert.equal(result.verified,3);
  assert.equal(gestures,3);
});

test('browse_feed concludes only a successful complete receipt that was requested', async () => {
  const code = source('hostcore/plugins/dshm-device-control-tools/lib/index.js')
    .replace(/^import .*;$/gm, '')
    .replace('async function call(action, params, signal)', 'async function originalCall(action, params, signal)')
    .replace(/\nexport \{ apply, inject, name \};/, '\napply(context);');
  const tools = new Map();
  let preStep;
  let result = { verified:3, attempted:3, elapsedMs:100 };
  let ended = 0;
  let dispatched;
  runInNewContext(code, {
    defineTool: tool => tool,
    process:{env:{DSHM_DEVICE_FORM:'tablet'}},
    context:{tools:{register(tool){tools.set(tool.name,tool);}},on(name,listener){
      assert.equal(name,'agent/pre-step');
      preStep = listener;
    }},
    call:async (action,params) => { dispatched={action,params};return result; },
  });
  const tool = tools.get('device_browse_feed');
  const args = {bundle:'com.ss.hm.ugc.aweme',count:3};
  const exec = { agent:{}, concludeTurn(){ended++;} };
  const message = (text, kind='user') => ({source:{kind},content:[{type:'text',text}]});
  const next = () => ({kind:'enter'});
  preStep({agent:exec.agent,turn:1,messages:[message('/ohos-device-control 打开抖音')]},next);
  await tool.execute({...args,finishWithReceipt:true},exec);
  assert.equal(ended,0);
  preStep({agent:exec.agent,turn:2,messages:[message('/ohos-device-control /device-receipt 打开抖音')]},next);
  result = { verified:2, attempted:3, elapsedMs:100 };
  await tool.execute({...args,finishWithReceipt:true},exec);
  assert.equal(ended,0);
  result = { verified:3, attempted:3, elapsedMs:100 };
  const output = await tool.execute({...args,finishWithReceipt:true},exec);
  assert.equal(ended,1);
  assert.equal(tool.output.presentationMeta(args,output).dshmDeviceReceipt,3);
  assert.equal(tool.presentResult(args,{content:[{type:'text',text:output.text}]}).title,'抖音已确认换页 3 次');
  preStep({agent:exec.agent,turn:3,messages:[message('/ohos-device-control /device-receipt','skill-invocation')]},next);
  await tool.execute({...args,finishWithReceipt:true},exec);
  assert.equal(ended,1);
  preStep({agent:exec.agent,turn:4,messages:[message('/ohos-device-control /device-background 刷三条')]},next);
  for (const name of ['device_browse_feed','device_swipe','device_tap','device_input','device_key','device_launch']) {
    assert.equal((await tools.get(name).execute({},exec)).ok,false, name);
  }
  assert.equal((await tools.get('device_browse_background').execute({windowId:'91',count:3},exec)).ok,true);
  assert.equal((await tools.get('device_background_action').execute({
    bundle:'app.notes',windowId:'91',nodeId:'44',snapshotId:'fixture',action:'scrollForward',
  },exec)).ok,true);
  assert.equal(dispatched.action,'act_background');
  assert.equal(dispatched.params.accessibilityAction,'scrollForward');
  assert.equal(dispatched.params.action,undefined);
});

test('chat receipt displays only the successful device result in its own turn', () => {
  const code = source('hostcore/plugins/dshm-device-control-tools/lib/client.js');
  let plugin, render;
  const React = { createElement: (_tag,_props,text) => text };
  runInNewContext(code, { window:{__ModuleLoader__:{load(def){plugin=def.factory(() => React);}}} });
  plugin.apply({ slots:{ inject(_name,cb){cb();},register(slot,component){
    assert.equal(slot.name,'conversation.chat.turnTail');
    render=component;
  }} });
  const receipt = {kind:'tool-call',data:{root:{kind:'tool-result',name:'device_browse_feed',meta:{dshmDeviceReceipt:3}}}};
  const makeProps = turn => ({turn:{turn},useChat:read=>read({
    locations:{getTurn:key=>key===1?['receipt']:[]},
    nodes:new Map([['receipt',receipt]]),
  })});
  assert.equal(render(makeProps(1)),'已确认换页 3 次');
  assert.equal(render(makeProps(2)),null);
  receipt.data.root.isError = true;
  assert.equal(render(makeProps(1)),null);
});

test('reading a named background window does not query focus or inject input', async () => {
  const { observe } = require('../hostcore/app/dshm-device-control.cjs');
  const calls = [];
  const options = { uiSession:{async exec(_port,cmd){
    calls.push(cmd);
    return {ok:true,output:JSON.stringify({children:[{
      attributes:{type:'root',bundleName:'app.background',hostWindowId:'91',focused:'false'},
      children:[{attributes:{type:'Text',text:'Background'}}]
    }]})};
  }} };
  const result = await observe(8,{...options,windowId:'91',bundle:'app.background'});
  assert.equal(result.ok,true);
  assert.equal(result.scopedRead,true);
  assert.equal(result.windowId,'91');
  assert.equal(result.nodes.at(-1).text,'Background');
  assert.equal(calls.length,1);
  assert.match(calls[0],/^uitest dumpLayout -w 91 /);
  assert.equal((await observe(8,{...options,windowId:'91',bundle:'app.other'})).ok,false);
});

test('background feed dispatches only the published node action and requires each new video', async () => {
  const { browseBackground } = require('../hostcore/app/dshm-device-control.cjs');
  let actions = 0, supports = true, advances = true, stealsFocus = false;
  let waitingForAction = 0, transientReads = 0;
  const row = (depth,type,id,key) => {
    const pad = ' '.repeat(depth);
    return [pad+`|-> ${type} childSize:1`, ...[`ID: ${id}`,`compid: ${key}`,'top: 0','left: 0',
      'width: 500','height: 900','visible: 1'].map(v=>pad+'  | '+v)].join('\n');
  };
  const header = 'WinId: 91\nIsVisible: true\nbundleName:com.ss.hm.ugc.aweme\n';
  const options = { uiSession:{async exec(_port,cmd){
    assert.match(cmd,/^hidumper -s WindowManagerService -a /);
    if (cmd.endsWith('-a -a')) {
      return {ok:true,output:'Focus window: '+(stealsFocus&&actions?'91':'3')};
    }
      if (cmd.endsWith('-accessibility 44 12"')){actions++;waitingForAction=5;return {ok:true,output:''};}
    if (cmd.endsWith('-accessibility 44"')) {
      const available = supports && !waitingForAction;
        if (waitingForAction) { transientReads++; waitingForAction--; }
      return {ok:true,output:header+'| ID: 44\n| component type: Swiper\n| visible: true\n| support action: '+
        (available?'ACCESSIBILITY_ACTION_SCROLL_FORWARD: 12':'ACCESSIBILITY_ACTION_FOCUS: 14')};
    }
    assert.ok(cmd.endsWith('-accessibility"'));
    return {ok:true,output:header+[row(2,'root','0',''),row(4,'Swiper','44','homepage_hot_1'),
      row(6,'__Common__','45',`${50+(advances?actions:0)}o_feed_play`)].join('\n')};
  }} };
  assert.equal((await browseBackground(1,{windowId:'91',count:3},options)).verified,3);
  assert.equal(transientReads,10);
  actions=0;supports=false;
  assert.equal((await browseBackground(1,{windowId:'91',count:3},options)).attempted,0);
  supports=true;advances=false;
  const unchanged=await browseBackground(1,{windowId:'91',count:3},options);
  assert.equal(unchanged.verified,0);
  assert.equal(actions,1);
  actions=0;advances=true;stealsFocus=true;
  const switched=await browseBackground(1,{windowId:'91',count:3},options);
  assert.equal(switched.verified,0);
  assert.equal(actions,1);
  assert.match(switched.error,/焦点/);
});

test('generic background action requires a fresh node advertisement and verifies only its own scope', async () => {
  const { inspectBackground, actBackground } = require('../hostcore/app/dshm-device-control.cjs');
  const params = {bundle:'app.notes',windowId:'77',nodeId:'13'};
  const header = 'WinId: 77\nIsVisible: true\nbundleName:app.notes\n';
  let sent = 0, supported = true, modal = false;
  const tree = () => header+[
    '  |-> root childSize:1','    | ID: 1','    | visible: 1',
    '    |-> List childSize:2','      | ID: 13','      | compid: notes-list','      | visible: 1',
    '      | scrollable: 1','      | top: 0','      | left: 0','      | width: 400','      | height: 100',
    '      |-> Text childSize:0','        | ID: 21','        | visible: 1','        | text: First note',
    '        | top: '+(sent ? -100 : 0),'        | left: 0','        | width: 100','        | height: 50',
    '      |-> Text childSize:0','        | ID: 22','        | visible: 1','        | text: Second note',
    '        | top: '+(sent ? 0 : 100),'        | left: 0','        | width: 100','        | height: 50',
    ...(modal ? ['    |-> Dialog childSize:0','      | ID: 99','      | visible: 1'] : []),
  ].join('\n');
  const options = {uiSession:{async exec(_port,cmd){
    if (cmd.endsWith('-a -a')) return {ok:true,output:'Focus window: 8'};
    if (cmd.endsWith('-accessibility"')) return {ok:true,output:tree()};
    if (cmd.endsWith('-accessibility 13"')) return {ok:true,output:header+'| ID: 13\n| component type: List\n| visible: true\n| support action: '+
      (supported?'ACCESSIBILITY_ACTION_SCROLL_FORWARD: 12':'ACCESSIBILITY_ACTION_FOCUS: 14')};
    assert.match(cmd,/-w 77 -accessibility 13 12"$/);
    sent++;return {ok:true,output:''};
  }}};
  const list=await inspectBackground(9,{...params,nodeId:undefined,find:'notes-list'},options);
  assert.equal(list.nodes[0].nodeId,'13');
  const inspect=()=>inspectBackground(9,params,options);
  const act=(snapshotId, extra={})=>actBackground(9,{...params,snapshotId,action:'scrollForward',...extra},options);
  let plan=await inspect();
  assert.deepEqual(plan.actions,['scrollForward']);
  assert.equal((await act(plan.snapshotId,{bundle:'app.other'})).ok,false);
  assert.equal(sent,0);
  modal=true;
  assert.equal((await act(plan.snapshotId)).ok,false);
  modal=false; supported=false;
  assert.equal((await act(plan.snapshotId)).ok,false);
  assert.equal(sent,0);
  supported=true;
  const results = await Promise.all([
    act(plan.snapshotId,{expectText:'Second note'}),
    act(plan.snapshotId,{expectText:'Second note'}),
  ]);
  assert.equal(results.filter(result => result.verified === 1).length,1);
  assert.equal((await act(plan.snapshotId)).ok,false);
  assert.equal(sent,1);
});

test('Panel close declares both the service and its client module dependency', () => {
  const pkg = JSON.parse(source('hostcore/plugins/dshm-remote-pc-entry/package.json'));
  assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-layout'));
  assert.match(source('hostcore/plugins/dshm-remote-pc-entry/lib/client.js'), /const inject = \['slots', 'layout'\]/);
});

test('publish/remove/move resolve relative paths against the current working directory (like read/grep)', async () => {
  const stage = mkdtempSync(join(tmpdir(), 'dshm-cwd-'));
  const withEnv = async (run) => {
    const prev = [process.env.DSHM_FS_SCOPE, process.env.DSHM_PUBLIC_DOWNLOAD];
    process.env.DSHM_FS_SCOPE = 'off';
    process.env.DSHM_PUBLIC_DOWNLOAD = join(stage, 'download');
    try {
      return await run();
    } finally {
      if (prev[0] === undefined) delete process.env.DSHM_FS_SCOPE;
      else process.env.DSHM_FS_SCOPE = prev[0];
      if (prev[1] === undefined) delete process.env.DSHM_PUBLIC_DOWNLOAD;
      else process.env.DSHM_PUBLIC_DOWNLOAD = prev[1];
    }
  };
  try {
    mkdirSync(join(stage, 'download'), { recursive: true });
    /* 工作区搬迁场景（反馈 1010036 的 351 字节案例）：header.cwd 是会话原始目录
     * （陈旧的 old/），workingDirectory.ensure() 返回搬迁后的当前目录（current/）。
     * 文件只存在于 current/ —— 修复前三工具按 header.cwd 解析 ⇒ 旧目录下 not found，
     * 而 read/grep 按当前目录解析成功（同一相对路径行为分叉）。 */
    const oldDir = join(stage, 'old');
    const currentDir = join(stage, 'current');
    mkdirSync(oldDir);
    mkdirSync(currentDir);
    const payload = Buffer.alloc(351, 7);
    writeFileSync(join(currentDir, 'notes.md'), payload);
    writeFileSync(join(oldDir, 'bait.md'), 'stale');
    /* 舞台加载插件（与 check-denial-hints.mjs 的 C 段同一手法：只补两个上游桩，
     * 且只把插件**复制**进舞台，绝不写回源码树）。 */
    const pkgRoot = join(stage, 'node_modules', '@deepseek-ai');
    const pluginDir = join(stage, 'plugin', 'dshm-tool-fs-remove');
    mkdirSync(join(pkgRoot, 'dsh-tools'), { recursive: true });
    mkdirSync(join(pkgRoot, 'dsh-fs'), { recursive: true });
    mkdirSync(join(pluginDir, 'lib'), { recursive: true });
    for (const file of ['index.js', 'denial-hints.js', 'fs-fence.js']) {
      copyFileSync(new URL(`../hostcore/plugins/dshm-tool-fs-remove/lib/${file}`, import.meta.url), join(pluginDir, 'lib', file));
    }
    writeFileSync(join(pkgRoot, 'dsh-tools', 'package.json'),
      JSON.stringify({ name: '@deepseek-ai/dsh-tools', type: 'module', main: 'index.js' }));
    writeFileSync(join(pkgRoot, 'dsh-tools', 'index.js'), 'export const defineTool = (definition) => definition;\n');
    writeFileSync(join(pkgRoot, 'dsh-fs', 'package.json'),
      JSON.stringify({ name: '@deepseek-ai/dsh-fs', type: 'module', main: 'index.js' }));
    writeFileSync(join(pkgRoot, 'dsh-fs', 'index.js'), [
      'export class FsError extends Error {',
      '  constructor(message, code, options) {',
      '    super(message);',
      "    this.name = 'FsError';",
      '    this.code = code;',
      '    if (options && options.cause !== undefined) this.cause = options.cause;',
      '  }',
      '}',
      'export const FsVersion = (value) => value;',
      '',
    ].join('\n'));
    /* 假 ctx：resolve/lstat 按「记录到的 cwd + 真实磁盘」工作 —— 判据落在插件
     * 自己的解析行为上（cwd 来自 workingDirectory.ensure，而不是 header.cwd）。 */
    const resolveCwds = [];
    const lstatPaths = [];
    const registered = new Map();
    const ctx = {
      tools: {
        register: (definition) => { registered.set(definition.name, definition); },
        get: (n) => registered.get(n),
      },
      fs: {
        resolve: async (requestedPath, opts) => {
          resolveCwds.push(opts && opts.cwd);
          return {
            displayPath: isAbsolute(requestedPath) ? requestedPath : resolvePath(opts?.cwd ?? '', requestedPath),
            targetKey: `k:${requestedPath}`,
          };
        },
        lstat: async (requestedPath, opts) => {
          const abs = isAbsolute(requestedPath) ? requestedPath : resolvePath(opts?.cwd ?? '', requestedPath);
          lstatPaths.push(abs);
          let info;
          try {
            info = lstatSync(abs);
          } catch (error) {
            /* 上游 lstat 契约：路径不存在 ⇒ 返回 undefined（resolveTarget 头注），
             * move 的目的地在移动前正是这种情形。 */
            if (error && error.code === 'ENOENT') return undefined;
            throw error;
          }
          return {
            version: 'v1',
            type: info.isDirectory() ? 'directory' : info.isSymbolicLink() ? 'symlink' : 'file',
            size: info.size,
          };
        },
      },
      workingDirectory: { ensure: async () => currentDir },
      systemPrompt: { section: () => {} },
      emit: () => {},
    };
    const plugin = await import(pathToFileURL(join(pluginDir, 'lib', 'index.js')).href);
    plugin.apply(ctx);
    const exec = { agent: { session: { header: { cwd: oldDir } } }, signal: undefined };
    await withEnv(async () => {
      /* publish：相对源必须按当前工作目录解析（修复前按 header.cwd=old/ ⇒ not found）。 */
      const published = await registered.get('publish').execute({ source: 'notes.md' }, exec);
      assert.equal(published.bytes, 351);
      assert.equal(published.operation, 'create');
      assert.ok(existsSync(join(stage, 'download', 'notes.md')));
      assert.equal(readFileSync(join(stage, 'download', 'notes.md')).length, 351);
      /* remove：同一相对路径删的是当前工作目录里的文件。 */
      const removed = await registered.get('remove').execute({ path: 'notes.md' }, exec);
      assert.equal(removed.kind, 'file');
      assert.ok(!existsSync(join(currentDir, 'notes.md')));
      /* 旧目录里的诱饵**不得**经相对路径删掉（不许退回 header.cwd 解析）。 */
      await assert.rejects(registered.get('remove').execute({ path: 'bait.md' }, exec));
      assert.ok(existsSync(join(oldDir, 'bait.md')));
      /* move：两端都按当前工作目录解析。 */
      writeFileSync(join(currentDir, 'draft.md'), 'x');
      await registered.get('move').execute({ source: 'draft.md', destination: 'final.md' }, exec);
      assert.ok(!existsSync(join(currentDir, 'draft.md')));
      assert.ok(existsSync(join(currentDir, 'final.md')));
      /* 全部相对解析的 cwd 都来自 workingDirectory.ensure（current/），从不来自 header.cwd（old/）。 */
      const usedCwds = resolveCwds.filter((cwd) => cwd !== undefined);
      assert.ok(usedCwds.length > 0);
      assert.ok(usedCwds.every((cwd) => cwd === currentDir), `cwds: ${usedCwds.join(',')}`);
      assert.ok(!resolveCwds.includes(oldDir));
      assert.ok(lstatPaths.every((p) => !p.startsWith(oldDir + join('/', ''))), `lstat leaked to old cwd: ${lstatPaths.filter((p) => p.startsWith(oldDir)).join(',')}`);
    });
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
});

test('rescue scan reads every file of an array-declared bundle patch instead of falling back', async () => {
  const profileDir = mkdtempSync(join(tmpdir(), 'dshm-rescue-'));
  try {
    /* 上游 loader（dsh-app-boot 的 bundlePatchFiles()）认 `dsh.bundle.patch` 的
     * 字符串与字符串数组两种声明 —— 救援扫描必须同口径（反馈 1010036）。 */
    const install = (name, manifest, files) => {
      const dir = join(profileDir, 'node_modules', name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest));
      for (const [file, text] of Object.entries(files || {})) writeFileSync(join(dir, file), text);
    };
    install('array-pkg', { name: 'array-pkg', dsh: { bundle: { patch: ['one.yml', 'two.yml'] } } }, {
      'one.yml': '- insert:\n  - id: plugin-one\n    name: one\n',
      'two.yml': '- insert:\n  - id: plugin-two\n    name: two\n',
    });
    /* 数组里缺一个文件：其余文件照读（单文件失败不拖累整体）。 */
    install('missing-pkg', { name: 'missing-pkg', dsh: { bundle: { patch: ['gone.yml', 'present.yml'] } } }, {
      'present.yml': '- insert:\n  - id: plugin-three\n',
    });
    /* 非法声明（非字符串数组）：保持缺省 cordis.patch.yml（loader 的容错降级）。 */
    install('bad-pkg', { name: 'bad-pkg', dsh: { bundle: { patch: [42] } } }, {
      'cordis.patch.yml': '- insert:\n  - id: plugin-four\n',
    });
    writeFileSync(join(profileDir, 'package.json'),
      JSON.stringify({ dependencies: { 'array-pkg': '*', 'missing-pkg': '*', 'bad-pkg': '*' } }));

    const rescue = await import(pathToFileURL(join(fileURLToPath(root), 'hostcore/plugins/dshm-boot-rescue/lib/index.js')).href);
    const entries = await rescue.scanInstalledPluginEntries(profileDir);
    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    /* 数组 patch 全量读取：真实 insert 行 source='installed'（修复前是 installed-fallback，id=包名）。 */
    assert.equal(byId.get('plugin-one')?.source, 'installed');
    assert.equal(byId.get('plugin-one')?.name, 'one');
    assert.equal(byId.get('plugin-two')?.source, 'installed');
    assert.equal(byId.get('plugin-two')?.packageName, 'array-pkg');
    assert.ok(!byId.has('array-pkg'), '数组 patch 的包不得退化成 installed-fallback（id=包名）');
    assert.equal(byId.get('plugin-three')?.source, 'installed');
    assert.ok(!byId.has('missing-pkg'));
    assert.equal(byId.get('plugin-four')?.source, 'installed');
  } finally {
    rmSync(profileDir, { recursive: true, force: true });
  }
});
