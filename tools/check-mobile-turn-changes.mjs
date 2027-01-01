#!/usr/bin/env node
/** 合成数据验证 .52 workspace/changes 投影、严格响应校验、只读权限/世代守卫、摘要缓存去重与对照一致性；不访问文件、网络或设备。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
const review = read('phone/src/main/ets/mobile/MobileChangeReview.ets');
const model = read('appstate/src/main/ets/model/Trajectory.ets');
const changes = read('appstate/src/main/ets/model/TurnChanges.ets');
const recordedEdits = read('appstate/src/main/ets/model/RecordedEdits.ets');
const entry = read('appstate/src/main/ets/Index.ets');
const shapes = read('dshcompat/src/main/ets/EventShape.ets');
const json = read('connection/src/main/ets/protocol/JsonValue.ets');
const plain = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));

function extract(source, name) {
  const found = source.match(new RegExp('function ' + name + '\\([\\s\\S]*?^\\}', 'm'));
  assert.ok(found, '缺少函数 ' + name);
  return found[0];
}
function extractMethod(source, name) {
  const found = source.match(new RegExp('^  (?:private )?(?:async )?' + name + '\\([\\s\\S]*?^  \\}', 'm'));
  assert.ok(found, '缺少方法 ' + name);
  return found[0];
}
function extractConst(source, name) {
  const found = source.match(new RegExp('const ' + name + ': [^=]+ =[\\s\\S]*?;\\n'));
  assert.ok(found, '缺少常量 ' + name);
  return found[0];
}
function verifyRendering(source) {
  const code = source.slice(source.indexOf('const COLLAPSED_LIMIT'), source.indexOf('@Component'));
  const api = runInNewContext(stripTypeScriptTypes(code) + '\n;({buildReview,sideBySide,reviewAnchorIndex})');
  const file = {path:'x', display:'x'};
  const diff = {...file,kind:'text',before:true,after:true,coarse:false,hunks:[
    {oldStart:41,newStart:51,oldLines:4,newLines:3,lines:[' a','-b','-c','+B',' d']},
    {oldStart:70,newStart:80,oldLines:0,newLines:1,lines:['+e']}
  ]};
  const view=api.buildReview(diff,file,0,1,false);
  assert.equal(view.previewLine,52);
  assert.equal(view.loadedAfter,true);
  assert.equal(api.buildReview(diff,file,0,1,true).previewLine,1);
  assert.equal(api.buildReview({...diff,coarse:true},file,0,1,false).previewLine,1);
  assert.equal(api.buildReview({...diff,after:false},file,0,1,false).loadedAfter,false);
  const two=plain(api.sideBySide(view.rows));
  assert.deepEqual(two.map(row=>row.kind), ['hunk','context','pair','pair','context','hunk','pair']);
  assert.deepEqual(two.filter(row=>row.kind==='pair').map(row=>[row.oldNo,row.newNo,row.beforeText,row.afterText]),
    [['42','52','b','B'], ['43','','c',undefined], ['','80',undefined,'e']]);
  for(let i=0; i<view.rows.length; i++){
    const row=view.rows[i], paired=two[api.reviewAnchorIndex(row,two,false)];
    assert.equal(api.reviewAnchorIndex(paired,view.rows,row.kind==='add'),i);
  }
  // Existing files can also be one-sided. Context is not an edit.
  for (const [lines, canSplit] of [
    [[' first','+insert',' last'],false], [[' first','-removed',' last'],false],
    [['-old','+new'],true], [[' same'],false]
  ]) {
    const hunks=lines.map(line=>({...diff.hunks[0],lines:[line]}));
    const change=api.buildReview({...diff,hunks},file,0,1,false);
    assert.equal(change.canSplit,canSplit,lines.join('|'));
  }
  const replacement={oldStart:1,newStart:1,oldLines:105,newLines:105,
    lines:['-','+'].flatMap(sign=>Array.from({length:105},(_,i)=>sign+String(1+i)))};
  const all=api.buildReview({...diff,hunks:[replacement,replacement]},file,0,1,true).rows;
  const pairs=api.sideBySide(all);
  for(const index of [40,145,251,356]){
    const pair=api.reviewAnchorIndex(all[index],pairs,false);
    assert.equal(pair,index<211?40:146);
    assert.equal(api.reviewAnchorIndex(pairs[pair],all,all[index].kind==='add'),index);
  }
  const long='a'.repeat(16000)+'TAIL';
  const wide=api.buildReview({...diff,hunks:[{...replacement,lines:['+'+long]}]},file,0,1,true);
  assert.equal(wide.clipped,true);
  assert.equal(wide.rows[1].text,long,'unwrapped lines must keep the suffix');
  assert.match(source,/translate\(\{ x: -this\.horizontal/);
  const prior = new Set([...view.rows,...two].map(row=>row.key));
  for(const [index,revision] of [[1,0],[0,1]]) {
    const fresh=api.buildReview(diff,file,index,2,false,revision);
    for(const row of [...fresh.rows,...api.sideBySide(fresh.rows)]) {
      assert.ok(!prior.has(row.key),'cached diff rows must not survive another file or reload');
    }
  }
  assert.equal(view.rows.length,8);
  assert.equal(new Set(two.map(row=>row.key)).size,two.length);
}
async function verifyPositions(source) {
  const code = source.slice(source.indexOf('const COLLAPSED_LIMIT'), source.indexOf('@Component'));
  const widget = source.slice(source.indexOf('export struct MobileChangeReview'));
  const methods = ['aboutToAppear','targetKey','clampIndex','rememberFile','openFile','fetchDiff','showFailed',
    'changeLayout','currentFile','canPreviewNow','previewCurrent'].map(n=>extractMethod(widget,n));
  const View=runInNewContext(stripTypeScriptTypes(code+'\nclass View {\n'+methods.join('\n')+'\n}\nView'));
  const files=['a.txt','b.txt','c.txt'].map(path=>({path,display:path,added:55,deleted:55}));
  const summary={files,total:3,cwd:'/demo',turn:1,added:165,deleted:165};
  const loadDiff=async i=>({...files[i],before:i!==2,after:true,kind:'text',coarse:false,hunks:[
    {oldStart:1,newStart:1,oldLines:55,newLines:55,lines:(i===2?['+']:['-','+']).flatMap(s=>
      Array.from({length:55},(_,n)=>s+files[i].path+' '+n))}
  ]});
  let saved;
  function mount(index,reading) {
    const rows={setData(items){this.items=items;},getData(index){return this.items[index];}};
    const ui=Object.assign(new View(),{summary,rows,index,reading,loadDiff,loadedKey:'',layoutVersion:0,token:0,
      canPreview:()=>true,onPreview:(i,p,line,position)=>saved=position});
    ui.colorRows=async()=>{};
    ui.aboutToAppear();
    return ui;
  }
  const settle=()=>new Promise(setImmediate);
  const deferred=Promise.withResolvers();
  const stale=mount(0);
  stale.colorRows=async (_rows,path)=>{if(path==='a.txt') await deferred.promise;};
  await settle();
  stale.openFile(1);
  await settle();
  deferred.resolve();
  await settle();
  assert.equal(stale.view.index,1,'late syntax job must not overwrite another file');
  const a=mount(0);
  await settle();
  a.firstRow=75;
  a.horizontal=42;
  a.widest=820;
  a.openFile(1);
  await settle();
  assert.equal(a.firstRow,0);
  a.changeLayout(true,false);
  a.firstRow=7;
  a.previewCurrent();
  const b=mount(1,saved);
  await settle();
  assert.equal(b.firstRow,7);
  b.openFile(0);
  await settle();
  assert.equal(b.firstRow,20);
  assert.equal(b.horizontal,42);
  assert.equal(b.widest,820);
  b.changeLayout(false,true);
  assert.equal(b.firstRow,75,'restore the added side of a pair');
  b.openFile(1);
  await settle();
  assert.equal(b.firstRow,7);
  b.changeLayout(true,false);
  b.openFile(2);
  await settle();
  assert.equal(b.rows.getData(1).kind,'add','one-sided diff does not render an empty column');
  b.summary={...summary,turn:2};
  b.openFile(0);
  await settle();
  assert.equal(b.firstRow,0,'different turn must not inherit positions');
}
async function verifySyntax(source) {
  const lexer=read('phone/src/main/ets/mobile/MobileCodeSyntax.ets').replaceAll('export ', '');
  const body=source.slice(source.indexOf('interface LineSyntax')).replace('@Concurrent','');
  const code=lexer+'\n'+body+'\nclass Paint {\n'+extractMethod(source,'colorRows')+'\n}\nnew Paint()';
  const tasks=[];
  const taskpool={Task:class { constructor(fn,...args){this.run=()=>fn(...args);} },
    execute:async job=>{tasks.push(job);return job.run();}};
  const client=runInNewContext(stripTypeScriptTypes(code),{taskpool});
  const rows=[['hunk',''],['del','/* removed'],['add','const n = 48;'],['context','  return n;'],
    ['context','*/'],['toolhunk',''],['context','  const word = "夏🌳"; // note'],['context','x'.repeat(1001)]]
    .map(([kind,text])=>({kind,text}));
  await client.colorRows(rows,'dir/test.ts');
  assert.equal(tasks.length,1);
  const joined=runs=>runs.map(r=>r.text).join('');
  assert.ok(rows[2].afterColors.some(run=>run.kind==='number' && run.text==='48'));
  assert.ok(rows[3].beforeColors.some(run=>run.kind==='comment'));
  assert.ok(rows[3].afterColors.some(run=>run.kind==='keyword'));
  assert.equal(joined(rows[3].beforeColors),rows[3].text);
  assert.equal(joined(rows[6].afterColors),rows[6].text);
  assert.equal(rows[7].beforeColors.length,0);
  await client.colorRows(rows,'report.txt');
  await client.colorRows([{kind:'context',text:'a'.repeat(65537)}],'large.py');
  assert.equal(tasks.length,1);
  const raw=[{kind:'add',text:'def fruit(): return 123'}];
  await client.colorRows(raw,'demo.py');
  assert.equal(joined(raw[0].afterColors),raw[0].text);
  assert.ok(raw[0].afterColors.some(r=>r.kind==='keyword'));
  const core=source.slice(source.indexOf('const COLLAPSED_LIMIT'),source.indexOf('@Component'));
  const view=runInNewContext(stripTypeScriptTypes(core)+'\n({sideBySide,clipText,MAX_LINE_CHARS})');
  const testRows=[['del','units = 12'],['del','label = "winter"'],['add','units = 48'],['add','label = "summer"']]
    .map(([kind,text],i)=>({key:String(i),kind,text}));
  await client.colorRows(testRows,'Moss.py');
  const paired=view.sideBySide(testRows);
  assert.deepEqual(Array.from(paired,r=>[joined(r.beforeColors),joined(r.afterColors)]),
    [['units = 12','units = 48'],['label = "winter"','label = "summer"']]);
  const long='const value = "'+'A'.repeat(1600)+'"; // END';
  assert.equal(view.clipText(long,view.MAX_LINE_CHARS,false,undefined),long);
  const plain=[{kind:'context',text:long}];
  await client.colorRows(plain,'test.ts');
  assert.equal(plain[0].text,long);
  assert.equal(plain[0].afterColors.length,0);
  taskpool.execute=async()=>{throw Error('unavailable');};
  const fallback=[{kind:'context',text:'  return 2;'}];
  await client.colorRows(fallback,'fallback.ts');
  assert.deepEqual(fallback,[{kind:'context',text:'  return 2;'}]);
  assert.equal((source.match(/copyOption\(CopyOptions.LocalDevice\)/g)||[]).length>=2,true);
  assert.match(source,/beforeColors: left\?\.beforeColors, afterColors: right\?\.afterColors/);
  assert.ok(source.includes('this.SyntaxSpans(value, runs)'));
}
function verifyLineMenu(source) {
  const copies=[];
  class Id {
    static of(key){return new Id(key);}
    constructor(key){this.key=key;}
    equals(other){return other.key===this.key;}
  }
  Id.COPY=Id.of('copy');
  const context={TextMenuItemId:Id,$r:id=>id,copyMobileText:(_,value)=>copies.push(value)};
  const ui=runInNewContext(stripTypeScriptTypes('new class {\n'+extractMethod(source,'lineMenu')+'\n}'),context);
  Object.assign(ui,{token:3,layoutVersion:5,view:{status:'ready'},active:true,showList:false,getUIContext:()=>({})});
  const copy={id:Id.COPY}, other={id:Id.of('select')};
  const before='  '+ '甲'.repeat(2500)+'🪴 OLD  ';
  const after='  '+ '甲'.repeat(2500)+'🪴 NEW  ';
  for (const line of [before,after]) {
    const options=ui.lineMenu(line);
    const items=[copy,other];
    const shown=options.onPrepareMenu(options.onCreateMenu(items));
    assert.deepEqual(items,[copy,other]);
    assert.equal(shown.length,3);
    assert.equal(shown[1].content,'app.string.mobile_changes_copy_line');
    assert.equal(options.onCreateMenu([other]).length,1);
    assert.equal(options.onMenuItemClick(copy,{start:1,end:2}),false);
    assert.equal(options.onMenuItemClick(other,{}),false);
    assert.equal(options.onMenuItemClick(shown[1],{start:1,end:2}),true);
    for(const patch of [{active:false},{token:4},{layoutVersion:6},{showList:true},{view:{status:'loading'}}]){
      const previous={...ui};
      Object.assign(ui,patch);
      assert.equal(options.onPrepareMenu(shown).length,2);
      assert.equal(options.onMenuItemClick(shown[1],{}),true);
      Object.assign(ui,previous);
    }
  }
  assert.deepEqual(copies,[before,after]);
  assert.equal(ui.lineMenu('').onCreateMenu([copy]).length,1);
  assert.equal(source.split('.editMenuOptions(this.lineMenu(value))').length,3);
}
verifyLineMenu(review);
await verifySyntax(review);
await verifyPositions(review);
verifyRendering(review);
if (process.argv.includes('--self-test')) {
  await assert.rejects(verifySyntax(review.replace('before ? \'add\' : \'del\'',"'del'")),assert.AssertionError);
  await assert.rejects(verifyPositions(review.replace('positions: this.positions,','')),assert.AssertionError);
  await assert.rejects(verifyPositions(review.replace('this.split && built.canSplit','this.split')),assert.AssertionError);
  assert.throws(()=>verifyRendering(review.replace('additions && deletions','additions || deletions')),assert.AssertionError);
  assert.throws(()=>verifyLineMenu(review.replace('if (current()) { copyMobileText','if (true) { copyMobileText')),assert.AssertionError);
  assert.throws(()=>verifyRendering(review.replace("beforeKey: left?.key", "beforeKey: undefined")),assert.AssertionError);
  assert.throws(()=>verifyRendering(review.replace("return safe;", "return safe.slice(0,400);")),assert.AssertionError);
  assert.throws(()=>verifyRendering(review.replaceAll("prefix + 'l'", "'l'")),assert.AssertionError);
  assert.throws(()=>verifyRendering(review.replace('toolOnly || diff.coarse ? 1','false ? 1')),assert.AssertionError);
  assert.throws(()=>verifyRendering(review.replace('diff.after === true;', 'true;')),assert.AssertionError);
}

function enumOf(source, name) {
  const block = source.match(new RegExp('export enum ' + name + ' \\{[\\s\\S]*?^\\}', 'm'));
  assert.ok(block, '缺少枚举 ' + name);
  return Object.fromEntries([...block[0].matchAll(/(\w+)\s*=\s*'([^']+)'/g)].map(m => [m[1], m[2]]));
}

const DELIVERABLE_CONSTS = ['DELIVERABLE_PATH_LIMIT', 'DELIVERABLE_DESC_LIMIT', 'DELIVERABLE_FILE_LIMIT',
  'DELIVERABLE_CALL_LIMIT', 'DELIVERABLE_UNSAFE_CHARS', 'DELIVERABLE_DESC_UNSAFE'];

const stripImports = source => source.replace(/^import[\s\S]*?from\s+'[^']+';?\r?\n/gm, '');

function compile(service = hub, trajectory = model, changeModel = changes, editModel = recordedEdits) {
  const code = [
    json,
    stripImports(changeModel),
    stripImports(editModel),
    shapes.match(/export const SESSION_EVENT_SHAPES:[\s\S]*?^\];/m)[0],
    extract(shapes, 'slotBinding'),
    'const eventShapeOf = type => SESSION_EVENT_SHAPES.find(row => row.type === type);',
    ...['makeItem', 'mergeTrajectoryItem', 'indexOfItem', 'itemsOfKind', 'deliverablesOf']
      .map(name => extract(trajectory, name)),
    ...DELIVERABLE_CONSTS.map(name => extractConst(service, name)),
    ...['safeDeliverablePath', 'safeDeliverableDescription', 'applyDeliverableSlots', 'projectTurnChangeEvent',
      'projectWireRecord', 'projectWireRecords', 'toolItemsOfRecord', 'firstStringOf', 'submittedPlanOf',
      'resolveSlot', 'splitBlocks', 'isToolCallBlock', 'isReasoningBlock', 'boolSlot', 'applyToolSlots',
      'projectToolDiffs', 'textFromBlocks', 'asText', 'attachmentLeaf', 'messageAttachment',
      'projectHistory', 'historyWithPrefix', 'maxSeqOfRecords', 'appendOrMerge']
      .map(name => extract(service, name)),
    'class Hub {',
    '  constructor() {',
    '    this.conn = { readChangeReview: async () => undefined };',
    '    this.trajectoryList = []; this.selectedSessionId = "s1"; this.unaryReady = true;',
    '    this.hostRevision = 1; this.mobileHostId = ""; this.activity = {};',
    '    this.turnChangeSummaries = new Map(); this.turnChangePending = new Map();',
    '    this.fileRootForValue = "/repo";',
    '  }',
    '  fileRootFor(scope) { return this.fileRootForValue; }',
    ...['findTurnChangeItem', 'findToolChangeItem', 'toolChangeReceipts', 'toolChangeContextCurrent',
      'turnChangeReadable', 'readTurnChangeSummary', 'changeSummary', 'changeDiff']
      .map(name => extractMethod(service, name)),
    '}',
    '({ Hub, projectWireRecord, projectWireRecords, projectHistory, historyWithPrefix, appendOrMerge, ' +
      'parseTurnChangeSummary, parseTurnChangeDiff, safeTurnChangePath, makeItem, mergeTrajectoryItem, ' +
      'deliverablesOf, buildRecordedSummary, buildRecordedDiff })'
  ].join('\n').replaceAll('export ', '');
  return runInNewContext(stripTypeScriptTypes(code), {
    ContentSlot: enumOf(shapes, 'ContentSlot'), TrajectoryKind: enumOf(trajectory, 'TrajectoryKind'),
    ToolState: enumOf(trajectory, 'ToolState'), Speaker: enumOf(trajectory, 'Speaker'),
    Map, Set, WeakMap, Int32Array,
    mergeQuestionReply: () => undefined,
    applyQuestionEvent: () => {},
    lateQuestionReply: () => undefined,
    isAuditEventType: () => false,
    isUserAuthoredEvent: type => type === 'user/message',
    isSystemAuthoredEvent: type => type === 'system/message',
    isConversationVisibleEvent: type => type !== 'system/message' && type !== 'command/run',
    classifyEventType: type => type === 'tool/call' || type === 'tool/result' ? 'tool'
      : (type === 'deliverables/presented' ? 'deliverable' : 'message'),
    familyKind: family => family
  });
}

const ev = (seq, type, data, time = 1700000000000 + seq) => ({ type: 'event', event: { type, seq, time, data } });
const changeFrame = (seq, turn) => ev(seq, 'workspace/changes', { turn });
const defer = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

const VALID_SUMMARY = {
  turn: 2, cwd: '/repo',
  files: [
    { path: 'src/a.ts', display: 'src/a.ts', added: 3, deleted: 1 },
    { path: 'assets/x.png', display: 'assets/x.png', added: 0, deleted: 0, binary: true },
    { path: 'logs/big.log', display: 'logs/big.log', added: 0, deleted: 0, oversized: true }
  ],
  total: 3, added: 3, deleted: 1
};
const VALID_TEXT_DIFF = {
  kind: 'text', path: 'src/a.ts', display: 'src/a.ts', before: true, after: true, coarse: false,
  hunks: [{ oldStart: 1, newStart: 1, oldLines: 2, newLines: 2, lines: [' a', '-b', '+c'] }]
};

async function verify(service = hub, trajectory = model, changeModel = changes, editModel = recordedEdits) {
  assert.match(entry, /export type \{\s*TurnChangeDiff,\s*TurnChangeFile,\s*TurnChangeHunk,\s*TurnChangeSummary\s*\} from '\.\/model\/TurnChanges';/);
  assert.match(trajectory, /changeSeq\?: number;/);
  assert.match(trajectory, /changeTurn\?: number;/);
  const recordMethods = extractMethod(service, 'changeSummary') + extractMethod(service, 'changeDiff') +
    extractMethod(service, 'readTurnChangeSummary');
  assert.doesNotMatch(recordMethods, /changes\.open|openFile|\.write|\bgit\b|\.stat\(|\bfetch\(/, '只读接口不得写入或打开文件');
  assert.match(recordMethods, /conn\.readChangeReview\(sessionId, seq, -1\)/);
  assert.match(recordMethods, /conn\.readChangeReview\(sessionId, seq, index\)/);
  assert.doesNotMatch(extractMethod(service, 'changeDiff'), /as\s+/, '不得使用类型断言');
  assert.doesNotMatch(extract(service, 'projectTurnChangeEvent'), /as\s+/, '投影不得使用类型断言');

  const m = compile(service, trajectory, changeModel, editModel);
  const { Hub, projectWireRecord, projectWireRecords, projectHistory, makeItem, mergeTrajectoryItem: merge,
    parseTurnChangeSummary, parseTurnChangeDiff, safeTurnChangePath, deliverablesOf } = m;

  // 1. 投影：workspace/changes 只产出独立只读 DELIVERABLE 记录，坐标严格校验。
  const change = projectWireRecord(changeFrame(10, 2));
  assert.ok(change);
  assert.equal(change.id, 'ev-10');
  assert.equal(change.kind, 'deliverable');
  assert.equal(change.changeSeq, 10);
  assert.equal(change.changeTurn, 2);
  assert.equal(change.internal, false);
  assert.equal(change.body, '');
  assert.equal(change.fileName, '');
  assert.equal(change.title, '');
  assert.equal(change.presentedDocuments, undefined);
  assert.equal(change.presentedTurn, undefined);
  assert.equal(change.callId, '');
  for (const bad of [
    ev(11, 'workspace/changes', undefined), ev(11, 'workspace/changes', {}), ev(11, 'workspace/changes', { turn: 0 }),
    ev(11, 'workspace/changes', { turn: -1 }), ev(11, 'workspace/changes', { turn: 1.5 }),
    ev(11, 'workspace/changes', { turn: '1' }), ev(11, 'workspace/changes', [1]), ev(11, 'workspace/changes', '1'),
    ev(0, 'workspace/changes', { turn: 1 }), ev(-3, 'workspace/changes', { turn: 1 }),
    ev(11.5, 'workspace/changes', { turn: 1 }), ev(11, 'workspace/changes', { turn: 1 }, -1),
    ev(11, 'workspace/changes', { turn: 1 }, 1.5)
  ]) {
    assert.equal(projectWireRecord(bad), undefined, JSON.stringify(bad));
  }
  assert.equal(projectWireRecord(ev(12, 'tool/call', { name: 'x', callId: 'c', turn: 2, files: [{ path: 'a' }] })).changeSeq, undefined);
  const deliverable = projectWireRecord(ev(13, 'deliverables/presented', { turn: 2, callId: 'p', files: [{ path: 'out/a.txt' }] }));
  assert.ok(deliverable.presentedDocuments);
  assert.equal(deliverable.changeSeq, undefined);
  assert.equal(deliverable.changeTurn, undefined);

  // 2. 合并/历史分页/交付物筛选：保留改动坐标且不污染普通交付物。
  for (const merged of [merge(change, projectWireRecord(changeFrame(10, 2))),
    merge(projectWireRecord(changeFrame(10, 2)), change)]) {
    assert.equal(merged.changeSeq, 10);
    assert.equal(merged.changeTurn, 2);
    assert.equal(merged.presentedDocuments, undefined);
  }
  const history = projectHistory([changeFrame(10, 2), ev(14, 'deliverables/presented', { turn: 2, callId: 'p', files: [{ path: 'out/a.txt' }] })]);
  assert.equal(history.length, 2);
  assert.equal(history[0].changeSeq, 10);
  assert.deepEqual(plain(deliverablesOf(history).map(item => item.id)), ['ev-14']);
  const mergedDeliverable = merge(deliverable, projectWireRecord(ev(13, 'deliverables/presented', { turn: 2, callId: 'p', files: [{ path: 'out/a.txt' }, { path: 'out/b.txt' }] })));
  assert.equal(mergedDeliverable.changeSeq, undefined);
  assert.equal(mergedDeliverable.presentedDocuments.length, 2);

  // 3. 摘要校验：严格字段、原始 index 完整、总计可信、恶意与超限拒绝。
  const parsed = parseTurnChangeSummary(VALID_SUMMARY);
  assert.deepEqual(plain(parsed), {
    turn: 2, cwd: '/repo', total: 3, added: 3, deleted: 1,
    files: [
      { path: 'src/a.ts', display: 'src/a.ts', added: 3, deleted: 1, binary: false, oversized: false },
      { path: 'assets/x.png', display: 'assets/x.png', added: 0, deleted: 0, binary: true, oversized: false },
      { path: 'logs/big.log', display: 'logs/big.log', added: 0, deleted: 0, binary: false, oversized: true }
    ]
  });
  assert.equal(parsed.files[1].path, VALID_SUMMARY.files[1].path);
  const truncated = parseTurnChangeSummary({ turn: 1, cwd: 'C:\\work', files: [VALID_SUMMARY.files[0]], total: 5, added: 9, deleted: 4 });
  assert.equal(truncated.total, 5);
  assert.equal(truncated.files.length, 1);
  const manyBad = [
    null, undefined, [], 'x', { ...VALID_SUMMARY, turn: 0 }, { ...VALID_SUMMARY, turn: 1.5 }, { ...VALID_SUMMARY, turn: '2' },
    { ...VALID_SUMMARY, cwd: '' }, { ...VALID_SUMMARY, cwd: '/a\u0000b' }, { ...VALID_SUMMARY, files: [] },
    { ...VALID_SUMMARY, files: [{ ...VALID_SUMMARY.files[0] }, { ...VALID_SUMMARY.files[0] }] },
    { turn: 2, cwd: '/repo', files: [VALID_SUMMARY.files[0], VALID_SUMMARY.files[0]], total: 2, added: 6, deleted: 2 },
    { ...VALID_SUMMARY, files: [{ ...VALID_SUMMARY.files[0], path: '../a' }] },
    { ...VALID_SUMMARY, files: [{ ...VALID_SUMMARY.files[0], path: 'a//b' }] },
    { ...VALID_SUMMARY, files: [{ ...VALID_SUMMARY.files[0], path: 'http://x/a' }] },
    { ...VALID_SUMMARY, files: [{ ...VALID_SUMMARY.files[0], path: 'a\u202eb' }] },
    { ...VALID_SUMMARY, files: [{ ...VALID_SUMMARY.files[0], display: '' }] },
    { ...VALID_SUMMARY, files: [{ ...VALID_SUMMARY.files[0], display: '   ' }] },
    { ...VALID_SUMMARY, files: [{ ...VALID_SUMMARY.files[0], display: 'a\u0000b' }] },
    { ...VALID_SUMMARY, files: [{ ...VALID_SUMMARY.files[0], added: -1 }] },
    { ...VALID_SUMMARY, files: [{ ...VALID_SUMMARY.files[0], added: 1.5 }] },
    { ...VALID_SUMMARY, files: [{ ...VALID_SUMMARY.files[0], deleted: '1' }] },
    { ...VALID_SUMMARY, files: [{ ...VALID_SUMMARY.files[0], binary: false }] },
    { ...VALID_SUMMARY, files: [{ ...VALID_SUMMARY.files[0], oversized: false }] },
    { ...VALID_SUMMARY, files: [{ ...VALID_SUMMARY.files[0], binary: true, oversized: true }] },
    { ...VALID_SUMMARY, total: 2 }, { ...VALID_SUMMARY, total: -1 }, { ...VALID_SUMMARY, total: 1.5 },
    { ...VALID_SUMMARY, added: 2 }, { ...VALID_SUMMARY, deleted: 0 },
    { ...VALID_SUMMARY, files: [{ ...VALID_SUMMARY.files[0] }], total: 1, added: 1, deleted: 1 },
    { ...VALID_SUMMARY, files: [null] }, { ...VALID_SUMMARY, files: ['x'] },
    { ...VALID_SUMMARY, files: Array.from({ length: 513 }, (_, i) => ({ path: 'f' + i, display: 'f' + i, added: 0, deleted: 0 })) }
  ];
  for (const value of manyBad) {
    assert.equal(parseTurnChangeSummary(value), undefined, String(JSON.stringify(value)).slice(0, 120));
  }
  assert.equal(parseTurnChangeSummary({ ...VALID_SUMMARY, total: 3, added: 9, deleted: 4 }), undefined);
  assert.equal(safeTurnChangePath('C:\\work\\a.ts'), true);

  // 4. 对照校验：路径/显示名/类型/字段/行数一致且有预算上限。
  assert.deepEqual(plain(parseTurnChangeDiff(VALID_TEXT_DIFF, 'src/a.ts', 'src/a.ts')), VALID_TEXT_DIFF);
  assert.deepEqual(plain(parseTurnChangeDiff({ kind: 'binary', path: 'assets/x.png', display: 'assets/x.png' }, 'assets/x.png', 'assets/x.png')),
    { kind: 'binary', path: 'assets/x.png', display: 'assets/x.png', before: false, after: false, coarse: false, hunks: [] });
  assert.equal(parseTurnChangeDiff({ kind: 'oversized', path: 'logs/big.log', display: 'logs/big.log', hunks: 'ignored' }, 'logs/big.log', 'logs/big.log').kind, 'oversized');
  const badDiffs = [
    [undefined, 'src/a.ts', 'src/a.ts'], [[], 'src/a.ts', 'src/a.ts'],
    [VALID_TEXT_DIFF, 'src/b.ts', 'src/a.ts'], [VALID_TEXT_DIFF, 'src/a.ts', 'src/b.ts'],
    [{ ...VALID_TEXT_DIFF, kind: 'pdf' }, 'src/a.ts', 'src/a.ts'],
    [{ ...VALID_TEXT_DIFF, before: undefined }, 'src/a.ts', 'src/a.ts'],
    [{ ...VALID_TEXT_DIFF, after: 'yes' }, 'src/a.ts', 'src/a.ts'],
    [{ ...VALID_TEXT_DIFF, coarse: 0 }, 'src/a.ts', 'src/a.ts'],
    [{ ...VALID_TEXT_DIFF, hunks: undefined }, 'src/a.ts', 'src/a.ts'],
    [{ ...VALID_TEXT_DIFF, hunks: [{ ...VALID_TEXT_DIFF.hunks[0], oldStart: -1 }] }, 'src/a.ts', 'src/a.ts'],
    [{ ...VALID_TEXT_DIFF, hunks: [{ ...VALID_TEXT_DIFF.hunks[0], newStart: 1.5 }] }, 'src/a.ts', 'src/a.ts'],
    [{ ...VALID_TEXT_DIFF, hunks: [{ ...VALID_TEXT_DIFF.hunks[0], oldLines: 1 }] }, 'src/a.ts', 'src/a.ts'],
    [{ ...VALID_TEXT_DIFF, hunks: [{ ...VALID_TEXT_DIFF.hunks[0], lines: ['xb', '-b', '+c'] }] }, 'src/a.ts', 'src/a.ts'],
    [{ ...VALID_TEXT_DIFF, hunks: [{ ...VALID_TEXT_DIFF.hunks[0], lines: ['', '-b', '+c'] }] }, 'src/a.ts', 'src/a.ts'],
    [{ ...VALID_TEXT_DIFF, hunks: [{ oldStart: 1, newStart: 1, oldLines: 0, newLines: 0, lines: [] }, null] }, 'src/a.ts', 'src/a.ts'],
    [{ ...VALID_TEXT_DIFF, hunks: Array.from({ length: 1025 }, () => ({ oldStart: 1, newStart: 1, oldLines: 0, newLines: 0, lines: [] })) }, 'src/a.ts', 'src/a.ts'],
    [{ ...VALID_TEXT_DIFF, hunks: [{ oldStart: 1, newStart: 1, oldLines: 1, newLines: 1, lines: [' ' + 'x'.repeat(16385)] }] }, 'src/a.ts', 'src/a.ts'],
    [{ ...VALID_TEXT_DIFF, hunks: [{ oldStart: 1, newStart: 1, oldLines: 12001, newLines: 0, lines: Array.from({ length: 12001 }, () => '-a') }] }, 'src/a.ts', 'src/a.ts']
  ];
  for (const [value, path, display] of badDiffs) {
    assert.equal(parseTurnChangeDiff(value, path, display), undefined, String(JSON.stringify(value)).slice(0, 100));
  }

  // 5. SessionHub：权限、当前轨迹归属、主机世代/连接/会话守卫、缓存与在途去重。
  const mk = async (raw = {}) => {
    const hubInstance = new Hub();
    hubInstance.trajectoryList = [projectWireRecord(changeFrame(10, 2)), projectWireRecord(ev(14, 'deliverables/presented', { turn: 2, callId: 'p', files: [{ path: 'src/a.ts' }] }))];
    const calls = [];
    hubInstance.conn = { readChangeReview: async (sessionId, seq, index) => { calls.push([sessionId, seq, index]); return typeof raw === 'function' ? raw(sessionId, seq, index) : (index === -1 ? structuredClone(VALID_SUMMARY) : (index === 2 ? { kind: 'oversized', path: 'logs/big.log', display: 'logs/big.log' } : structuredClone(VALID_TEXT_DIFF))); } };
    return { hubInstance, calls };
  };
  {
    const { hubInstance, calls } = await mk();
    for (const [seq, turn] of [[10, 2], [10, 3], [14, 2], [0, 2], [10, 0], [10, 2.5], ['10', 2]]) {
      const original = hubInstance.selectedSessionId;
      hubInstance.selectedSessionId = original;
      if (seq !== 10 || turn !== 2) {
        assert.equal(await hubInstance.changeSummary(seq, turn), undefined);
      }
    }
    assert.equal(calls.length, 0);
    hubInstance.unaryReady = false;
    assert.equal(await hubInstance.changeSummary(10, 2), undefined);
    assert.equal(await hubInstance.changeDiff(10, 2, 0, 'src/a.ts'), undefined);
    assert.equal(calls.length, 0);
    hubInstance.unaryReady = true;
    const savedTrajectory = hubInstance.trajectoryList;
    hubInstance.selectedSessionId = 'other';
    hubInstance.trajectoryList = [projectWireRecord(ev(14, 'deliverables/presented', { turn: 2, callId: 'p', files: [{ path: 'src/a.ts' }] }))];
    assert.equal(await hubInstance.changeSummary(10, 2), undefined, '跨会话同名坐标不得读取');
    assert.equal(calls.length, 0);
    hubInstance.trajectoryList = savedTrajectory;
    hubInstance.selectedSessionId = 's1';
    const first = await hubInstance.changeSummary(10, 2);
    assert.equal(first.turn, 2);
    assert.equal(first.files.length, 3);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], ['s1', 10, -1]);
    assert.equal(await hubInstance.changeSummary(10, 2), first);
    assert.equal(calls.length, 1, '摘要应命中缓存');
  }
  {
    const gate = defer();
    const { hubInstance, calls } = await mk(() => gate.promise);
    const p1 = hubInstance.changeSummary(10, 2);
    const p2 = hubInstance.changeSummary(10, 2);
    assert.equal(calls.length, 1, '同坐标在途请求应去重');
    gate.resolve(structuredClone(VALID_SUMMARY));
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1.turn, 2);
    assert.equal(r2.turn, 2);
    assert.equal(hubInstance.turnChangePending.size, 0);
    assert.equal(await hubInstance.changeSummary(10, 2), r1);
    assert.equal(calls.length, 1);
  }
  {
    const { hubInstance, calls } = await mk(() => undefined);
    assert.equal(await hubInstance.changeSummary(10, 2), undefined);
    assert.equal(hubInstance.turnChangeSummaries.size, 0, '失败/空响应不得缓存');
    assert.equal(hubInstance.turnChangePending.size, 0);
    assert.equal(calls.length, 1);
    const { hubInstance: h2 } = await mk(() => ({ ...VALID_SUMMARY, turn: 3 }));
    assert.equal(await h2.changeSummary(10, 2), undefined);
    assert.equal(h2.turnChangeSummaries.size, 0, 'turn 不匹配不得缓存');
    const { hubInstance: h3 } = await mk(() => ({ ...VALID_SUMMARY, added: 99 }));
    assert.equal(await h3.changeSummary(10, 2), undefined);
    const { hubInstance: h4 } = await mk(() => { throw new Error('offline'); });
    assert.equal(await h4.changeSummary(10, 2), undefined);
    assert.equal(h4.turnChangePending.size, 0);
    h4.conn = { readChangeReview: async () => structuredClone(VALID_SUMMARY) };
    assert.equal((await h4.changeSummary(10, 2)).turn, 2, '异常后下一次仍可重试');
  }
  for (const tamper of ['host', 'conn', 'session', 'activity', 'permission', 'trajectory']) {
    const gate = defer();
    const { hubInstance, calls } = await mk(() => gate.promise);
    const p = hubInstance.changeSummary(10, 2);
    assert.equal(calls.length, 1);
    if (tamper === 'host') { hubInstance.hostRevision++; }
    if (tamper === 'conn') { hubInstance.conn = { readChangeReview: async () => structuredClone(VALID_SUMMARY) }; }
    if (tamper === 'session') { hubInstance.selectedSessionId = 's2'; }
    if (tamper === 'activity') { hubInstance.activity = {}; }
    if (tamper === 'permission') { hubInstance.unaryReady = false; }
    if (tamper === 'trajectory') { hubInstance.trajectoryList = []; }
    gate.resolve(structuredClone(VALID_SUMMARY));
    assert.equal(await p, undefined, '世代变化应丢弃 ' + tamper);
    assert.equal(hubInstance.turnChangeSummaries.size, 0);
  }

  // 6. changeDiff：index/path 必须命中已校验摘要的原始位置；响应与文件类型一致；不发起写入/打开。
  {
    const { hubInstance, calls } = await mk();
    assert.equal(await hubInstance.changeDiff(10, 2, 1, 'assets/x.png'), undefined, 'binary 摘要与 text 响应不一致应拒绝');
    assert.equal(calls.filter(c => c[2] === 1).length, 1);
    assert.equal(await hubInstance.changeDiff(10, 2, 0, 'src/a.ts') !== undefined, true);
    assert.deepEqual(calls[calls.length - 1], ['s1', 10, 0], '摘要使用 index=-1，对照使用原始 index');
    const diff = await hubInstance.changeDiff(10, 2, 0, 'src/a.ts');
    assert.equal(diff.kind, 'text');
    assert.equal(diff.hunks[0].lines[1], '-b');
    const beforeCount = calls.length;
    assert.equal(await hubInstance.changeDiff(10, 2, 3, 'src/a.ts'), undefined);
    assert.equal(await hubInstance.changeDiff(10, 2, 0, 'src/b.ts'), undefined);
    assert.equal(await hubInstance.changeDiff(10, 2, -1, 'src/a.ts'), undefined);
    assert.equal(await hubInstance.changeDiff(10, 2, 0.5, 'src/a.ts'), undefined);
    assert.equal(await hubInstance.changeDiff(10, 2, 0, '../a'), undefined);
    assert.equal(await hubInstance.changeDiff(10, 3, 0, 'src/a.ts'), undefined);
    assert.equal(await hubInstance.changeDiff(10, 2, 2, 'logs/big.log') !== undefined, true, 'oversized 响应应匹配');
    assert.equal(calls.filter(c => c[2] === -1).length, 1, '摘要应缓存，不重复读取');
    assert.equal(calls.filter(c => c[2] === 3).length, 0);
  }
  {
    const { hubInstance, calls } = await mk((s, seq, index) => index === -1 ? structuredClone(VALID_SUMMARY)
      : { ...VALID_TEXT_DIFF, path: 'src/evil.ts' });
    assert.equal(await hubInstance.changeDiff(10, 2, 0, 'src/a.ts'), undefined, '对照路径必须与摘要文件一致');
    assert.equal(calls.length, 2);
    const { hubInstance: h2 } = await mk((s, seq, index) => index === -1 ? structuredClone(VALID_SUMMARY)
      : { ...VALID_TEXT_DIFF, display: 'other.ts' });
    assert.equal(await h2.changeDiff(10, 2, 0, 'src/a.ts'), undefined);
    const { hubInstance: h3 } = await mk((s, seq, index) => index === -1 ? structuredClone(VALID_SUMMARY)
      : { kind: 'binary', path: 'src/a.ts', display: 'src/a.ts' });
    assert.equal(await h3.changeDiff(10, 2, 0, 'src/a.ts'), undefined, 'text 摘要与 binary 响应对应拒绝');
    const { hubInstance: h4 } = await mk((s, seq, index) => index === -1 ? structuredClone(VALID_SUMMARY)
      : { kind: 'text', path: 'assets/x.png', display: 'assets/x.png', before: true, after: true, coarse: false, hunks: [] });
    assert.equal(await h4.changeDiff(10, 2, 1, 'assets/x.png'), undefined, 'binary 摘要仅接受 binary 响应');
    const { hubInstance: h5 } = await mk((s, seq, index) => index === -1 ? structuredClone(VALID_SUMMARY)
      : { ...VALID_TEXT_DIFF, hunks: [{ oldStart: 1, newStart: 1, oldLines: 2, newLines: 2, lines: [' a', '-b'] }] });
    assert.equal(await h5.changeDiff(10, 2, 0, 'src/a.ts'), undefined, '差异块行数不一致应拒绝');
  }
  {
    const gate = defer();
    let summaryDone = false;
    const { hubInstance } = await mk(async (s, seq, index) => {
      if (index === -1) { return structuredClone(VALID_SUMMARY); }
      summaryDone = true;
      return await gate.promise;
    });
    const p = hubInstance.changeDiff(10, 2, 0, 'src/a.ts');
    while (!summaryDone) { await new Promise(r => setTimeout(r, 0)); }
    hubInstance.hostRevision++;
    gate.resolve(structuredClone(VALID_TEXT_DIFF));
    assert.equal(await p, undefined, '对照在途时主机世代变化应丢弃');
    const { hubInstance: h2 } = await mk((s, seq, index) => undefined);
    assert.equal(await h2.changeDiff(10, 2, 0, 'src/a.ts'), undefined);
  }

  // 2. 工具回执后备：真实 write/edit 成功回执按轮聚合，toolOnly 明示不是 git 净差异。
  const P = '/repo/notes/pear.txt';
  const okMessage = callId => ({ role: 'tool', source: { kind: 'tool', callId }, toolCallId: callId,
    isError: false, content: [{ type: 'text', text: 'ok' }] });
  const callFrame = (seq, turn, callId, name, args) =>
    ev(seq, 'tool/call', { turn, step: 1, callId, name, arguments: JSON.stringify(args) });
  const resultFrame = (seq, turn, callId, meta, patch = {}) =>
    ev(seq, 'tool/result', Object.assign({ turn, step: 1, message: okMessage(callId), meta }, patch));
  const pairItem = (callSeq, turn, callId, name, args, meta, patch = {}) => projectHistory([
    callFrame(callSeq, turn, callId, name, args), resultFrame(callSeq + 1, turn, callId, meta, patch)])[0];
  const mkTool = async (records, options = {}) => {
    const hubInstance = new Hub();
    hubInstance.fileRootForValue = options.root === undefined ? '/repo' : options.root;
    hubInstance.trajectoryList = records;
    hubInstance.selectedSessionId = 's1';
    hubInstance.hostRevision = 1;
    hubInstance.mobileHostId = 'h1';
    hubInstance.activity = {};
    hubInstance.unaryReady = true;
    const calls = [];
    hubInstance.conn = { readChangeReview: async (sessionId, seq, index) => {
      calls.push([sessionId, seq, index]);
      return undefined;
    } };
    return { hubInstance, calls };
  };

  // 真实第一轮 write create：arguments {file_path,content}，meta {operation:'create',path,diffs:[]}。
  const wArgs = { file_path: P, content: 'PEAR281\nMINT281\nPLUM281' };
  const wMeta = { operation: 'create', path: P, diffs: [] };
  const wCallItem = projectWireRecord(callFrame(30, 1, 'call-w1', 'write', wArgs));
  const wResultItem = projectWireRecord(resultFrame(31, 1, 'call-w1', wMeta));
  assert.equal(wCallItem.toolCallTurn, 1);
  assert.equal(wCallItem.toolChangeSeq, undefined);
  assert.equal(wResultItem.toolChangeSeq, undefined, '单独结果帧不得公开坐标');
  assert.equal(wResultItem.toolChangeTurn, undefined);
  const wItem = pairItem(30, 1, 'call-w1', 'write', wArgs, wMeta);
  assert.equal(wItem.toolState, 'success');
  assert.equal(wItem.toolChangeSeq, 31);
  assert.equal(wItem.toolChangeTurn, 1);
  assert.equal(wItem.toolChange.operation, 'create');
  assert.equal(wItem.toolChange.path, P);
  assert.equal(wItem.toolChange.createdText, 'PEAR281\nMINT281\nPLUM281');
  const wReverse = merge(wResultItem, wCallItem);
  assert.equal(wReverse.toolChangeSeq, 31, '结果先于调用合并后仍应保留回执');
  assert.equal(wReverse.toolChangeTurn, 1);
  {
    const { hubInstance: wh, calls: wCalls } = await mkTool([wItem]);
    const wSum = await wh.changeSummary(31, 1);
    assert.deepEqual(plain(wSum), {
      turn: 1, cwd: '/repo',
      files: [{ path: 'notes/pear.txt', display: 'notes/pear.txt', added: 3, deleted: 0, binary: false, oversized: false }],
      total: 1, added: 3, deleted: 0, toolOnly: true
    });
    assert.equal(wCalls.length, 0, '工具回执摘要绝不能用 toolChangeSeq 请求主机');
    const wDiff = await wh.changeDiff(31, 1, 0, 'notes/pear.txt');
    assert.deepEqual(plain(wDiff), {
      kind: 'text', path: 'notes/pear.txt', display: 'notes/pear.txt', before: false, after: true, coarse: false,
      hunks: [{ oldStart: 1, newStart: 1, oldLines: 0, newLines: 3,
        lines: ['+PEAR281', '+MINT281', '+PLUM281'] }]
    });
    assert.equal(wCalls.length, 0, '工具回执对照也不得请求主机');
    const wireSummary = plain(wSum);
    delete wireSummary.toolOnly;
    wireSummary.files.forEach(file => { delete file.binary; delete file.oversized; });
    assert.equal(parseTurnChangeSummary(wireSummary).total, 1);
    assert.equal(parseTurnChangeDiff(plain(wDiff), 'notes/pear.txt', 'notes/pear.txt').hunks.length, 1);
    assert.equal(await wh.changeSummary(31, 2), undefined);
    assert.equal(await wh.changeSummary(30, 1), undefined);
    assert.equal(await wh.changeSummary(32, 1), undefined);
    assert.equal(await wh.changeDiff(31, 1, 1, 'notes/pear.txt'), undefined);
    assert.equal(await wh.changeDiff(31, 1, 0, 'notes/other.txt'), undefined);
    assert.equal(await wh.changeDiff(30, 1, 0, 'notes/pear.txt'), undefined);
    wh.unaryReady = false;
    assert.equal(await wh.changeSummary(31, 1), undefined);
    wh.unaryReady = true;
    const savedTrajectory = wh.trajectoryList;
    wh.selectedSessionId = 's2';
    wh.trajectoryList = [];
    assert.equal(await wh.changeSummary(31, 1), undefined, '切换会话清空轨迹后旧回执不可见');
    assert.equal(await wh.changeDiff(31, 1, 0, 'notes/pear.txt'), undefined);
    wh.trajectoryList = savedTrajectory;
    wh.selectedSessionId = 's1';
    assert.equal(wCalls.length, 0);
  }

  // 真实第二轮 edit：meta {path, diffs:[{path,oldText,newText}]}，行号按回执片段本地编号。
  const e0 = pairItem(40, 2, 'call-e1', 'edit', { file_path: P, old_string: 'MINT281', new_string: 'LAKE282' },
    { path: P, diffs: [{ path: P, oldText: 'PEAR281\nMINT281\nPLUM281', newText: 'PEAR281\nLAKE282\nPLUM281' }] });
  assert.equal(e0.toolChangeSeq, 41);
  assert.equal(e0.toolChangeTurn, 2);
  assert.equal(e0.toolChange.operation, 'edit');
  {
    const { hubInstance: eh, calls: eCalls } = await mkTool([e0]);
    const eSum = await eh.changeSummary(41, 2);
    assert.deepEqual(plain(eSum), {
      turn: 2, cwd: '/repo',
      files: [{ path: 'notes/pear.txt', display: 'notes/pear.txt', added: 1, deleted: 1, binary: false, oversized: false }],
      total: 1, added: 1, deleted: 1, toolOnly: true
    });
    const eDiff = await eh.changeDiff(41, 2, 0, 'notes/pear.txt');
    assert.deepEqual(plain(eDiff), {
      kind: 'text', path: 'notes/pear.txt', display: 'notes/pear.txt', before: true, after: true, coarse: false,
      hunks: [{ oldStart: 1, newStart: 1, oldLines: 3, newLines: 3,
        lines: [' PEAR281', '-MINT281', '+LAKE282', ' PLUM281'] }]
    });
    assert.equal(eCalls.length, 0);
  }

  // 同路径重复编辑按 seq 升序合并、累计统计，不回算成 git 净差异。
  const p3a = pairItem(50, 3, 'call-r1', 'edit', { file_path: P, old_string: 'B', new_string: 'B2' },
    { path: P, diffs: [{ path: P, oldText: 'A\nB\nC', newText: 'A\nB2\nC' }] });
  const p3b = pairItem(52, 3, 'call-r2', 'edit', { file_path: P, old_string: 'C', new_string: 'C2' },
    { path: P, diffs: [{ path: P, oldText: 'A\nB2\nC', newText: 'A\nB2\nC2' }] });
  {
    const { hubInstance: rh, calls: rCalls } = await mkTool([p3b, p3a]);
    const rSum = await rh.changeSummary(51, 3);
    assert.deepEqual(plain(rSum), {
      turn: 3, cwd: '/repo',
      files: [{ path: 'notes/pear.txt', display: 'notes/pear.txt', added: 2, deleted: 2, binary: false, oversized: false }],
      total: 1, added: 2, deleted: 2, toolOnly: true
    });
    const rDiff = await rh.changeDiff(51, 3, 0, 'notes/pear.txt');
    assert.deepEqual(plain(rDiff.hunks), [
      { oldStart: 1, newStart: 1, oldLines: 3, newLines: 3, lines: [' A', '-B', '+B2', ' C'] },
      { oldStart: 1, newStart: 1, oldLines: 3, newLines: 3, lines: [' A', ' B2', '-C', '+C2'] }
    ]);
    assert.equal(rCalls.length, 0);
    const seq2Sum = await rh.changeSummary(53, 3);
    assert.deepEqual(plain(seq2Sum), plain(rSum), '同轮任一真实回执 seq 都聚合出同一累计结果');
  }
  {
    const c4 = pairItem(60, 4, 'call-c4', 'write', { file_path: '/repo/new.txt', content: 'X\nY' },
      { operation: 'create', path: '/repo/new.txt', diffs: [] });
    const e4 = pairItem(62, 4, 'call-e4', 'edit', { file_path: '/repo/new.txt', old_string: 'X', new_string: 'Z' },
      { path: '/repo/new.txt', diffs: [{ path: '/repo/new.txt', oldText: 'X\nY', newText: 'Z\nY' }] });
    const { hubInstance: ch } = await mkTool([c4, e4]);
    const c4Diff = await ch.changeDiff(61, 4, 0, 'new.txt');
    assert.equal(c4Diff.before, false);
    assert.equal(c4Diff.hunks.length, 2);
    assert.deepEqual(plain(c4Diff.hunks[0].lines), ['+X', '+Y']);
    assert.deepEqual(plain(c4Diff.hunks[1].lines), ['-X', '+Z', ' Y']);
    const c4Sum = await ch.changeSummary(61, 4);
    assert.equal(c4Sum.added, 3);
    assert.equal(c4Sum.deleted, 1);
  }

  // 负例：误匹配、嵌套、失败/普通文本、跨轮、伪造元数据、越界与超限。
  const writeOk = (callSeq, turn, callId = 'c-ok', meta = wMeta, patch = {}, name = 'write', args = wArgs) =>
    pairItem(callSeq, turn, callId, name, args, meta, patch);
  const negatives = [
    ['callId 不匹配', projectHistory([callFrame(70, 1, 'c-ok', 'write', wArgs),
      resultFrame(71, 1, 'other', wMeta)])[0]],
    ['source.kind 非工具', writeOk(70, 1, 'c-ok', wMeta,
      { message: { role: 'tool', source: { kind: 'user', callId: 'c-ok' }, isError: false,
        content: [{ type: 'text', text: 'ok' }] } })],
    ['isError=true', writeOk(70, 1, 'c-ok', wMeta,
      { message: { role: 'tool', source: { kind: 'tool', callId: 'c-ok' }, isError: true,
        content: [{ type: 'text', text: 'ok' }] } })],
    ['isError 缺失', writeOk(70, 1, 'c-ok', wMeta,
      { message: { role: 'tool', source: { kind: 'tool', callId: 'c-ok' },
        content: [{ type: 'text', text: 'ok' }] } })],
    ['error 字段', writeOk(70, 1, 'c-ok', wMeta, { error: { message: 'failed' } })],
    ['普通文本 content', writeOk(70, 1, 'c-ok', wMeta,
      { message: { role: 'tool', source: { kind: 'tool', callId: 'c-ok' }, isError: false, content: 'ok' } })],
    ['嵌套 parentCallId', writeOk(70, 1, 'c-ok', wMeta, { parentCallId: 'parent' })],
    ['工具名非 write/edit', writeOk(70, 1, 'c-ok', wMeta, {}, 'bash')],
    ['write create 携带 diffs', writeOk(70, 1, 'c-ok',
      { operation: 'create', path: P, diffs: [{ path: P, oldText: 'A', newText: 'B' }] })],
    ['edit 差异路径不一致', writeOk(70, 1, 'c-ok',
      { path: P, diffs: [{ path: '/repo/other.txt', oldText: 'A', newText: 'B' }] }, {}, 'edit',
      { file_path: P, old_string: 'A', new_string: 'B' })],
    ['路径穿越', writeOk(70, 1, 'c-ok', { operation: 'create', path: '/repo/../etc/passwd', diffs: [] })],
    ['相对 meta.path', writeOk(70, 1, 'c-ok', { operation: 'create', path: 'notes/pear.txt', diffs: [] })],
    ['write file_path 与 meta.path 不符', writeOk(70, 1, 'c-ok', wMeta, {}, 'write',
      { file_path: '/repo/other.txt', content: 'X' })],
    ['create 内容超过 65536', writeOk(70, 1, 'c-ok', wMeta, {}, 'write',
      { file_path: P, content: 'x'.repeat(65537) })]
  ];
  const mismatchedMerge = merge(projectWireRecord(callFrame(70, 1, 'c-ok', 'write', wArgs)),
    projectWireRecord(resultFrame(71, 1, 'other', wMeta)));
  assert.equal(mismatchedMerge.toolChangeSeq, undefined, '直接合并 callId 不匹配不得配对');
  for (const [label, item] of negatives) {
    assert.equal(item.toolChangeSeq, undefined, label + ' 不得公开 toolChangeSeq');
    assert.equal(item.toolChangeTurn, undefined, label + ' 不得公开 toolChangeTurn');
    const { hubInstance: nh, calls: nCalls } = await mkTool([item]);
    assert.equal(await nh.changeSummary(71, 1), undefined, label + ' 不得产生后备摘要');
    assert.equal(nCalls.length, 0);
  }
  {
    const cross = pairItem(72, 1, 'c-x', 'write', wArgs, wMeta);
    const callTurn1 = projectWireRecord(callFrame(79, 1, 'c-x2', 'write', wArgs));
    const resultTurn2 = projectWireRecord(resultFrame(80, 2, 'c-x2', wMeta));
    const wrongTurn = merge(callTurn1, resultTurn2);
    assert.equal(wrongTurn.toolChangeSeq, undefined, '跨轮调用与结果不得配对');
    assert.equal(wrongTurn.toolChangeTurn, undefined);
    const noTurnCall = projectWireRecord(ev(81, 'tool/call',
      { step: 1, callId: 'c-nt', name: 'write', arguments: JSON.stringify(wArgs) }));
    assert.equal(merge(noTurnCall, projectWireRecord(resultFrame(82, 1, 'c-nt', wMeta))).toolChangeSeq, undefined,
      '调用缺 turn 不得配对');
    const { hubInstance: xh, calls: xCalls } = await mkTool([cross, wrongTurn]);
    assert.equal(await xh.changeSummary(73, 2), undefined);
    assert.equal(await xh.changeSummary(80, 2), undefined);
    assert.equal(await xh.changeSummary(80, 1), undefined);
    assert.equal(await xh.changeSummary(71, 1), undefined);
    assert.equal(xCalls.length, 0);
  }
  {
    const outside = pairItem(90, 5, 'c-out', 'write', { file_path: '/outside/secret.txt', content: 'S' },
      { operation: 'create', path: '/outside/secret.txt', diffs: [] });
    assert.equal(outside.toolChangeSeq, 91, '工作区外真实回执可保留坐标但不得进入后备摘要');
    const inside = pairItem(92, 5, 'c-in', 'write', { file_path: '/repo/in.txt', content: 'IN' },
      { operation: 'create', path: '/repo/in.txt', diffs: [] });
    const { hubInstance: oh, calls: oCalls } = await mkTool([outside]);
    assert.equal(await oh.changeSummary(91, 5), undefined, '仅工作区外改动不得显示');
    assert.equal(await oh.changeDiff(91, 5, 0, 'secret.txt'), undefined);
    const { hubInstance: mh } = await mkTool([outside, inside]);
    const mSum = await mh.changeSummary(93, 5);
    assert.deepEqual(plain(mSum.files.map(file => file.path)), ['in.txt']);
    assert.equal(mSum.added, 1);
    const { hubInstance: noRoot } = await mkTool([inside], { root: '' });
    assert.equal(await noRoot.changeSummary(93, 5), undefined, '工作区根未知时失败关闭');
    assert.equal(oCalls.length, 0);
  }
  {
    const longLine = 'a'.repeat(16384);
    const longItem = pairItem(100, 6, 'c-long', 'write', { file_path: P, content: longLine },
      { operation: 'create', path: P, diffs: [] });
    assert.equal(longItem.toolChangeSeq, 101);
    const { hubInstance: lh, calls: lCalls } = await mkTool([longItem]);
    assert.equal(await lh.changeSummary(101, 6), undefined, '超长行不得截断伪造');
    assert.equal(lCalls.length, 0);
    const resultOnly = projectWireRecord(resultFrame(103, 6, 'c-ro', wMeta));
    assert.equal(resultOnly.toolChangeSeq, undefined);
    const { hubInstance: roH } = await mkTool([resultOnly]);
    assert.equal(await roH.changeSummary(103, 6), undefined, '无调用匹配的结果不得作为回执');
    const failedItem = projectWireRecord(resultFrame(104, 6, 'c-f', wMeta,
      { message: { role: 'tool', source: { kind: 'tool', callId: 'c-f' }, isError: true,
        content: [{ type: 'text', text: 'no' }] } }));
    assert.equal(failedItem.toolChangeSeq, undefined);
    assert.equal(await roH.changeSummary(104, 6), undefined);
  }
  {
    const wsChange = projectWireRecord(changeFrame(10, 2));
    const { hubInstance: ah, calls: aCalls } = await mkTool([wsChange, e0]);
    ah.conn = { readChangeReview: async (sessionId, seq, index) => {
      aCalls.push([sessionId, seq, index]);
      return index === -1 ? structuredClone(VALID_SUMMARY) : undefined;
    } };
    const authoritative = await ah.changeSummary(10, 2);
    assert.equal(authoritative.total, 3);
    assert.equal(authoritative.toolOnly, undefined, '权威摘要不得被标记为工具记录');
    assert.deepEqual(aCalls, [['s1', 10, -1]]);
    const fallback = await ah.changeSummary(41, 2);
    assert.equal(fallback.toolOnly, true);
    assert.deepEqual(aCalls, [['s1', 10, -1]], '工具回执分支不得追加 GET');
  }
}

await verify();
if (process.argv.includes('--self-test')) {
  const hubMutants = [
    ['if (summary !== undefined && summary.turn === turn &&', 'if (summary !== undefined &&'],
    ['return this.unaryReady && this.conn === conn && this.hostRevision === host && this.mobileHostId === hostId &&',
      'return this.unaryReady && this.conn === conn && this.mobileHostId === hostId &&'],
    ["if (file.path !== path || !this.turnChangeReadable(sessionId, seq, turn, host, hostId, owner, conn)) {",
      'if (!this.turnChangeReadable(sessionId, seq, turn, host, hostId, owner, conn)) {'],
    ['if (diff.kind !== expectedKind ||', 'if (false ||'],
    ["if (cached !== undefined) {\n        return cached;\n      }", ''],
    ['if (!Number.isSafeInteger(seq) || seq < 1 || !Number.isSafeInteger(time) || time < 0 || data === undefined) {',
      'if (!Number.isSafeInteger(seq) || seq < 1 || data === undefined) {'],
    ['item.changeSeq = seq;\n  item.changeTurn = turn;', ''],
    ["getString(resultSource, 'kind') === 'tool' && contentStructured &&", 'contentStructured &&'],
    ["getBoolean(resultMessage, 'isError') === false &&", 'true &&'],
    ['return buildRecordedSummary(turn, this.fileRootFor(sessionId), this.toolChangeReceipts(turn));',
      'return undefined;']
  ];
  for (const [from, to] of hubMutants) {
    const mutant = hub.replace(from, to);
    assert.notEqual(mutant, hub, from);
    await assert.rejects(() => verify(mutant, model, changes), assert.AssertionError, from);
  }
  for (const [from, to] of [
    ['merged.changeSeq = next.changeSeq;\n    merged.changeTurn = next.changeTurn;', ''],
    ['if (item.kind !== TrajectoryKind.DELIVERABLE || item.changeSeq !== undefined || item.changeTurn !== undefined) {',
      'if (item.kind !== TrajectoryKind.DELIVERABLE) {'],
    ['previous.callId === changeReceipt.callId && next.callId === changeReceipt.callId &&',
      'previous.callId.length > 0 && next.callId.length > 0 &&'],
    ['merged.toolCallTurn === changeReceipt.turn && Number.isSafeInteger(changeReceipt.turn) &&',
      'Number.isSafeInteger(changeReceipt.turn) &&'],
    ['if (merged.toolName === \'write\' && changeReceipt.operation === \'create\') {',
      'if (false) {']
  ]) {
    const mutant = model.replace(from, to);
    assert.notEqual(mutant, model, from);
    await assert.rejects(() => verify(hub, mutant, changes), assert.AssertionError, from);
  }
  for (const [from, to] of [
    ['if (seen.indexOf(path) >= 0) {\n      return undefined;\n    }', ''],
    ['if (totalCount < rawFiles.length) {\n    return undefined;\n  }', ''],
    ["if (binaryField !== undefined && getBoolean(entry, 'binary') !== true) {\n      return undefined;\n    }", ''],
    ['if (oldCount !== oldLines || newCount !== newLines) {\n    return undefined;\n  }', ''],
    ['if (line.length === 0 || line.length > TURN_CHANGE_LINE_LENGTH) {', 'if (line.length === 0) {'],
    ['if (before === undefined || after === undefined || coarse === undefined) {', 'if (before === undefined || after === undefined) {']
  ]) {
    const mutant = changes.replace(from, to);
    assert.notEqual(mutant, changes, from);
    await assert.rejects(() => verify(hub, model, mutant), assert.AssertionError, from);
  }
  for (const [from, to] of [
    ['toolOnly: true', 'toolOnly: false'],
    ['group.added += localAdded;\n    group.deleted += localDeleted;',
      'group.added = localAdded;\n    group.deleted = localDeleted;'],
    ["if (rel === '') {\n      continue;\n    }", "if (rel === '') {\n    }"],
    ['before: !createdInTurn', 'before: true'],
    ['if (newLines[i].length + 1 > TURN_CHANGE_LINE_LENGTH) {', 'if (false) {'],
    ["lines.push('-' + oldLines[oldStart + i]);", "lines.push('+' + oldLines[oldStart + i]);"]
  ]) {
    const mutant = recordedEdits.replace(from, to);
    assert.notEqual(mutant, recordedEdits, from);
    await assert.rejects(() => verify(hub, model, changes, mutant), assert.AssertionError, from);
  }
}
console.log('PASS workspace/changes 只读改动：投影、严格校验、权限/世代守卫、摘要缓存去重与对照一致性');