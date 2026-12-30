import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const mobile = name => read('phone/src/main/ets/mobile/Mobile' + name + '.ets');
const shell = mobile('Shell');
const panel = mobile('SchedulePanel');
const client = mobile('ScheduleClient');
const aliases = read('dshcompat/src/main/ets/Aliases.ets').match(/^export const SCHEDULE_.*$/gm).join('\n');
const endpoints = read('dshcompat/src/main/ets/Endpoints.ets');
for (const method of ['catalog', 'create', 'edit', 'history']) {
  const entry = endpoints.split('#schedule/' + method + "'")[1].split('source:')[0];
  assert.ok(entry.includes('shape: ArgsShape.' + (method === 'catalog' ? 'NONE' : 'REQUEST')));
}
const labels = JSON.parse(read('phone/src/main/resources/base/element/mobile_schedule_panel.json')).string;
const receiptLabels = JSON.parse(read('phone/src/main/resources/base/element/schedule_receipt.json')).string;
const sheetPages = JSON.parse(read('phone/src/main/resources/base/element/mobile_sheet_pages.json')).string;
function verify(ui, body) {
  for (const part of ["this.openTurnPanel('sessionSchedule')", 'MobileSchedulePanel({', 'valid: this.scheduleGuard()',
    "this.sheet === 'sessionSchedule' ? SheetSize.LARGE", 'this.hub.terminalHostRevision() === host',
    'this.messageSessionCurrent(key, generation)', 'page: $panelPage', 'focusId: this.scheduleFocusId',
    'foreground: this.active && this.appForegroundActive', 'onHeight: (height: number)',
    "this.panelPage === 'scheduleEdit' || this.panelPage === 'scheduleHistory'",
    "this.panelPage = 'scheduleDetail'", "this.panelPage === 'scheduleDetail' || this.panelPage === 'scheduleNew'",
    'MobileScheduleReceipt({', 'manageable: this.snap.connected',
    'scheduleReceipt(item, this.composerSession)', "this.openTurnPanel('sessionSchedule', id)"]) {
    assert.ok(ui.includes(part), part);
  }
  for (const part of ["this.confirm('create')", "this.confirm('delete', task)", "this.confirm('resume', task)",
    'this.current(token)', 'maskedDisplay(task.prompt)', 'maskedDisplay(task.title)',
    ".width('100%').height('100%').padding(", ".width('100%').layoutWeight(1).clip(true)",
    '.systemMaterial(actionButtonMaterial(accentTint()))',
    "PAGE_DETAIL: string = 'scheduleDetail'", "PAGE_EDIT: string = 'scheduleEdit'",
    "PAGE_NEW: string = 'scheduleNew'", "PAGE_HISTORY: string = 'scheduleHistory'",
    "@Link @Watch('onPageChanged') page: string", "@Prop @Watch('onVisibility') foreground: boolean",
    "@Prop @Watch('focusChanged') focusId: string", 'this.applyNavigation(this.page);',
    'this.client.watch(', 'this.unsubscribe?.();', 'needsMask(value) || value.length > max',
    'this.withheld(task.title, 80)', 'this.withheld(task.prompt, 4000)', 'this.secretTitle = hideTitle;',
    'this.secretPrompt = hidePrompt;', 'this.titleValue()', 'this.promptValue()']) {
    assert.ok(body.includes(part), part);
  }
  const listStart = body.indexOf('TaskRow(task: MobileSchedule)');
  const detailStart = body.indexOf('DetailBody(task: MobileSchedule)');
  const detailEnd = body.indexOf('DetailLayer()');
  assert.ok(listStart > 0 && detailStart > listStart && detailEnd > detailStart, 'schedule subpage builders');
  const listView = body.slice(listStart, detailStart);
  const detailView = body.slice(detailStart, detailEnd);
  for (const part of ['maskedDisplay(task.prompt)', 'task.prompt', 'mobile_schedule_instruction',
    'mobile_schedule_edit', 'mobile_schedule_pause', 'mobile_schedule_resume', 'mobile_schedule_delete',
    'openEdit(', 'this.confirm(', 'applyChange(']) {
    assert.ok(!listView.includes(part), 'first screen must not expose ' + part);
  }
  for (const part of ['maskedDisplay(task.title)', 'openDetail(task)', 'mobile_schedule_new']) {
    assert.ok(listView.includes(part), 'schedule list content ' + part);
  }
  for (const part of ['maskedDisplay(task.title)', 'maskedDisplay(task.prompt)',
    "this.confirm('delete', task)", "this.confirm('resume', task)", "this.applyChange('pause', task)"]) {
    assert.ok(detailView.includes(part), 'schedule detail content ' + part);
  }
  const barMarker = 'MobileSheetActions({ actionHeight: 44 })';
  const barIndex = detailView.indexOf(barMarker);
  assert.ok(barIndex > 0, 'detail actions must use MobileSheetActions');
  assert.equal(detailView.split(barMarker).length - 1, 1, 'single detail action bar');
  const detailScroll = detailView.slice(0, barIndex);
  const detailBar = detailView.slice(barIndex);
  for (const part of ['openEdit(task)', 'openEdit(', "this.confirm('resume', task)",
    "this.applyChange('pause', task)", 'mobile_schedule_edit', 'mobile_schedule_pause',
    'mobile_schedule_resume', 'actionButtonMaterial(accentTint())', 'actionButtonMaterial(neutralTint())']) {
    assert.ok(detailBar.includes(part), 'detail bottom bar ' + part);
    assert.ok(!detailScroll.includes(part), 'detail actions must stay in bottom bar ' + part);
  }
  assert.ok(detailScroll.includes("this.confirm('delete', task)"), 'detail delete row');
  assert.ok(detailScroll.includes('openHistory(task)'), 'detail history row');
  const historyStart = body.indexOf('HistoryPage()');
  const historyEnd = body.indexOf('ModeChoice(', historyStart);
  assert.ok(historyStart > detailEnd && historyEnd > historyStart, 'schedule history builder');
  const historyView = body.slice(historyStart, historyEnd);
  for (const part of ['mobile_schedule_history', 'mobile_schedule_edit_title', 'mobile_schedule_new',
    'fontSize(16)', 'fontWeight(600)']) {
    assert.ok(!historyView.includes(part), 'history subpage must not repeat inner title ' + part);
  }
  for (const part of ['selectedTitle()', 'this.DeliveryList()']) {
    assert.ok(historyView.includes(part), 'schedule history content ' + part);
  }
  const editorStart = body.indexOf('EditorPage(pageKey: string)');
  const editorEnd = body.indexOf('build()', editorStart);
  assert.ok(editorStart > historyEnd && editorEnd > editorStart, 'schedule editor builder');
  const editorView = body.slice(editorStart, editorEnd);
  for (const part of ['mobile_schedule_edit_title', 'mobile_schedule_new', 'fontSize(16)', 'fontWeight(600)']) {
    assert.ok(!editorView.includes(part), 'editor subpage must not repeat inner title ' + part);
  }
  assert.ok(editorView.includes('this.Editor()') && editorView.includes(barMarker), 'editor body and bar');
  const titleStart = ui.indexOf('private sheetTitle()');
  assert.ok(titleStart > 0, 'shell sheetTitle');
  const titleEnd = ui.indexOf('\n  }', titleStart);
  const sheetTitle = ui.slice(titleStart, titleEnd);
  for (const page of ['scheduleDetail', 'scheduleEdit', 'scheduleNew', 'scheduleHistory']) {
    const key = 'mobile_sheet_page_' + page.replace(/([A-Z])/g, '_$1').toLowerCase();
    assert.ok(sheetPages.some(label => label.name === key && label.value.trim()), key);
    const branch = sheetTitle.indexOf("if (this.panelPage === '" + page + "')");
    assert.ok(branch >= 0, 'shell title branch ' + page);
    assert.ok(sheetTitle.slice(branch, branch + 220).includes("$r('app.string." + key + "')"), key);
  }
  for (const [key] of (body + ui).matchAll(/mobile_schedule_\w+/g)) {
    assert.ok(labels.some(label => label.name === key && label.value.trim()), key);
  }
}
verify(shell, panel);
const ts = [read('connection/src/main/ets/protocol/JsonValue.ets'), aliases, client].join('\n')
  .replace(/^import .*$/gm, '').replaceAll('export ', '');
const store = read('appstate/src/main/ets/store/SessionHub.ets');
assert.match(store, /eventType === 'user\/message' && attribution === 'schedule' && !split.userAttachments\) \{\s*item.relayKind = 'schedule'/);
assert.ok(shell.includes("entry.item.relayKind === 'schedule' ? maskedDisplay(scheduleNotice(entry.body))"));
const decode = runInNewContext(stripTypeScriptTypes(ts) + '\nscheduleNotice');
const noticeId = runInNewContext(stripTypeScriptTypes(ts) + '\nscheduleNoticeId');
const example = '[SCHEDULE REMINDER]\nframing\nschedule_id_json: "id"\noccurrence_at: time\nreminder_prompt_json: "hello\\nthere"';
assert.equal(decode(example), 'hello\nthere');
assert.equal(decode('[SCHEDULE CHANGE]\nnotice\npolicy\nchange: created\nschedule_id_json: "id"\nschedule_title_json: "title"'), 'title');
assert.equal(decode('[SCHEDULE REMINDER BATCH]\nframing\nreminders_json: [{"reminder_prompt":"first"},{"reminder_prompt":"second"}]'), 'first\n\nsecond');
assert.equal(noticeId(example),'id');
const change = '[SCHEDULE CHANGE]\nnotice\npolicy\nchange: updated\nschedule_id_json: "task"\nschedule_title_json: "new title"';
assert.equal(noticeId(change),'task');
assert.equal(noticeId(change.replace('updated','deleted')),'');
assert.equal(noticeId(change.replace('task','two tasks')),'');
assert.equal(noticeId(change+'\nextra'),'');
for (const invalid of [example.slice(0, -1), example + '\nextra', 'ordinary prompt', 'reminder_prompt_json: "hello"']) {
  assert.equal(decode(invalid), invalid);
}
async function verifyLivePanel(source) {
  const timers = new Map();
  let counter=0, catalogs=0, histories=0, detach=0, release;
  const methods = source.slice(source.indexOf('  aboutToAppear()'),source.indexOf('  @Builder'));
  const pages = source.slice(source.indexOf('const PAGE_LIST'),source.indexOf('export function scheduleTime'));
  const Panel=runInNewContext(stripTypeScriptTypes(pages+'class Panel {\n'+methods+'\n}\nPanel'), {
    setTimeout(fn) { timers.set(++counter,fn); return counter; },
    clearTimeout(id){ timers.delete(id); },
    needsMask(text) { return /sk-[A-Za-z0-9_-]{20,}/.test(text); }
  });
  const base = (overrides) => Object.assign({
    foreground:true, dirty:false, loading:false, editing:false, refreshTimer:-1,
    exit1Timer:-1, exit2Timer:-1, enter1Timer:-1, enter2Timer:-1,
    page:'', lastResolved:'', navigated:false, loadingKind:'', selectedTaskId:'',
    tasks:[], opened:'', records:[], historyFailed:false, failed:false,
    l1Content:'', l1Active:false, l2Content:'', l2Active:false, heights:new Map(),
    valid:()=>true, serial:0, unsubscribe(){detach++;},
    editingTask:undefined, originalTitle:'', originalPrompt:'', shownTitle:'', shownPrompt:'',
    taskName:'', instruction:'', minutes:'10', mode:'after', secretTitle:false, secretPrompt:false
  }, overrides);
  const panel = Object.assign(new Panel(), base({
    page:'scheduleHistory', lastResolved:'scheduleHistory', navigated:true, selectedTaskId:'t',
    tasks:[{id:'t'}], opened:'t',
    client: {
      async list() { catalogs++; if(catalogs===1) await new Promise(resolve=>{release=resolve;}); return [{id:'t'}]; },
      async history(t) { histories++; assert.equal(t.id,'t');return [{scheduledAt:'x'}]; }
    }
  }));
  const fire=async()=>{
    assert.equal(timers.size,1);
    const [id,fn]=timers.entries().next().value;
    timers.delete(id);
    fn();
    await new Promise(setImmediate);
  };
  panel.requestRefresh();panel.requestRefresh();
  await fire();
  assert.equal(catalogs,1);
  panel.requestRefresh();panel.requestRefresh();
  assert.equal(timers.size,0);
  release();await new Promise(setImmediate);
  assert.equal(panel.opened,'t');
  assert.equal(panel.records.length,1);
  assert.equal(timers.size,1);
  await fire();
  assert.equal(histories,2);
  panel.editing=true;panel.instruction='draft';panel.taskName='draft title';
  panel.requestRefresh();
  assert.equal(panel.instruction,'draft');
  assert.equal(panel.taskName,'draft title');
  assert.equal(timers.size,0);
  panel.closeEditor();await fire();
  assert.equal(catalogs,3);
  panel.foreground=false;panel.onVisibility();panel.requestRefresh();
  assert.equal(timers.size,0);
  panel.foreground=true;panel.onVisibility();
  await fire();
  assert.equal(catalogs,4);
  panel.requestRefresh();panel.aboutToDisappear();
  assert.equal(detach,1);assert.equal(timers.size,0);
  assert.equal(panel.tasks.length,0);assert.equal(panel.records.length,0);

  const task={id:'t',title:'T',prompt:'P',status:'active',updatedAt:'u',scheduledAt:'s',once:false,
    everyMinutes:5,running:false,lastDeliveredAt:''};
  let navHistory=0;
  const nav=Object.assign(new Panel(), base({
    tasks:[task], selectedTaskId:'', opened:'', page:'', lastResolved:'', navigated:false,
    client:{ async list(){ return [task]; }, async history(t){ navHistory++; assert.equal(t.id,'t'); return [{scheduledAt:'x'}]; } }
  }));
  nav.applyNavigation('scheduleDetail');
  assert.equal(nav.lastResolved,'scheduleDetail');
  assert.equal(nav.page,'scheduleDetail');
  assert.equal(nav.l1Content,'scheduleDetail');
  assert.equal(nav.selectedTaskId,'t');
  await fire();
  assert.equal(nav.l1Active,true);
  nav.applyNavigation('scheduleHistory');
  assert.equal(nav.opened,'t');
  assert.equal(nav.lastResolved,'scheduleHistory');
  assert.equal(nav.l2Content,'scheduleHistory');
  await new Promise(setImmediate);
  assert.equal(navHistory,1);
  assert.equal(nav.records.length,1);
  assert.equal(nav.loading,false);
  await fire();
  assert.equal(nav.l2Active,true);
  nav.applyNavigation('');
  assert.equal(nav.lastResolved,'scheduleDetail');
  assert.equal(nav.page,'scheduleDetail');
  assert.equal(nav.l1Active,true);
  await fire();
  assert.equal(nav.opened,'');
  assert.equal(nav.records.length,0);
  nav.applyNavigation('scheduleEdit');
  assert.equal(nav.editing,true);
  assert.equal(nav.editingTask,task);
  assert.equal(nav.mode,'keep');
  assert.equal(nav.taskName,'T');
  assert.equal(nav.instruction,'P');
  assert.equal(nav.l2Content,'scheduleEdit');
  await fire();
  assert.equal(nav.l2Active,true);
  nav.taskName='Draft title';nav.instruction='Draft instruction';
  nav.requestRefresh();
  assert.equal(timers.size,0);
  assert.equal(nav.taskName,'Draft title');
  assert.equal(nav.instruction,'Draft instruction');
  assert.equal(nav.editing,true);
  nav.applyNavigation('');
  assert.equal(nav.lastResolved,'scheduleDetail');
  assert.equal(nav.page,'scheduleDetail');
  assert.equal(nav.editing,false);
  await fire();
  assert.equal(nav.taskName,'');
  assert.equal(nav.instruction,'');
  assert.equal(nav.editingTask,undefined);
  timers.clear();

  const secret={...task,id:'s',title:'sk-123456789012345678901234',prompt:'P'};
  const secretNav=Object.assign(new Panel(), base({
    tasks:[secret], selectedTaskId:'s',
    client:{ async list(){ return [secret]; }, async history(){ return []; } }
  }));
  secretNav.applyNavigation('scheduleEdit');
  assert.equal(secretNav.secretTitle,true);
  assert.equal(secretNav.secretPrompt,false);
  assert.equal(secretNav.taskName,'');
  assert.equal(secretNav.shownTitle,'');
  assert.equal(secretNav.originalTitle,secret.title);
  assert.equal(secretNav.titleValue(),secret.title);
  timers.clear();

  let staleRelease;
  const stale=Object.assign(new Panel(), base({
    client:{ list(){ return new Promise(resolve=>{ staleRelease=resolve; }); }, async history(){ return []; } }
  }));
  const pending=stale.refresh();
  assert.equal(stale.loading,true);
  stale.aboutToDisappear();
  assert.equal(detach,2);
  assert.equal(stale.tasks.length,0);
  staleRelease([{id:'late'}]);
  await pending;
  await new Promise(setImmediate);
  assert.equal(stale.tasks.length,0);
  assert.equal(stale.records.length,0);
  assert.equal(stale.loading,false);
}
if(process.argv.includes('--self-test')) {
  for(const [from,to] of [
    ['this.opened = task.id', "this.opened = ''"],
    ['this.loading || this.editing || !this.valid()', 'this.loading || !this.valid()'],
    ['this.unsubscribe?.();',''],
    ['return token === this.serial && this.client !== undefined && this.valid();', 'return true;'],
    ['needsMask(value) || value.length > max', 'false']
  ]){
    assert.ok(panel.includes(from), from);
    await assert.rejects(verifyLivePanel(panel.replace(from,to)),assert.AssertionError);
  }
}
const now = '2026-01-01T12:00:00.000Z';
const later = '2026-01-01T12:05:00.000Z';
const task = { id: 'T', title: 'test', kind: 'every', prompt: 'hello', status: 'active',
  everySeconds: 300, scheduledAt: now, updatedAt: now, target: { kind: 'session', sessionId: 'S' } };
const single = { ...task, id: 'U', kind: 'rrule',
  rrule: 'DTSTART:20260101T120000Z\nRRULE:FREQ=MINUTELY;COUNT=1', scheduledAt: later };
function testReceipts(source) {
  const body = source.split('@Component')[0].replace(/^import .*$/gm, '').replaceAll('export ', '');
  const receipt = runInNewContext(stripTypeScriptTypes(ts + '\n' + body + '\nscheduleReceipt'), {
    TrajectoryKind: {TOOL:'tool'}, ToolState:{SUCCESS:'success'}
  });
  const parse = (name, value, args = {}, patch = {}) => receipt({
    toolName: 'schedule_'+name, toolState:'success', kind:'tool', id:'ev-call-x', callId:'x',
    cardCall:true,toolSingleText:true,toolCallTurn:2,toolSuccessTurn:2,
    toolArgs:JSON.stringify(args), toolOutput:JSON.stringify(value), ...patch
  },'S');
  assert.equal(parse('create',single).tasks[0].once,true);
  assert.equal(parse('view',task,{id:'T'}).tasks[0].everyMinutes,5);
  assert.equal(parse('view',{...task,everySeconds:95},{id:'T'}).tasks[0].everyMinutes,0);
  assert.equal(parse('edit',{...task,status:'paused'},{id:'T',action:'update'}).tasks[0].status,'paused');
  assert.equal(parse('edit',{id:'T',deleted:true},{id:'T',action:'delete'}).outcome,'deleted');
  assert.equal(parse('view',{id:'T',code:'schedule_not_found'},{id:'T'}).outcome,'missing');
  assert.equal(parse('edit',{id:'T',code:'schedule_conflict'},{id:'T'}).outcome,'conflict');
  assert.equal(parse('view',task,{id:'other'}),undefined);
  const foreign = {...task,id:'secret',target:{kind:'session',sessionId:'elsewhere'}};
  assert.equal(parse('create',foreign),undefined);
  const list = parse('list',{items:[foreign,task]});
  assert.equal(list.tasks.length,1);
  assert.equal(list.tasks[0].id,'T');
  for(const patch of [{toolSuccessTurn:1},{toolSingleText:false},{cardCall:false},{streaming:true},
    {toolState:'failed'},{id:'other'},{toolDiffStatus:'nested'},{toolOutput:'incomplete'}]) {
    assert.equal(parse('create',task,{},patch),undefined);
  }
  assert.match(source,/maskedDisplay\(task\.title\)/);
  assert.doesNotMatch(source,/task\.prompt/);
  assert.match(source,/if \(this\.manageable\)/);
  assert.match(source,/this\.onManage\(task\.id\)/);
  for (const [key] of source.matchAll(/(?:schedule_receipt|mobile_schedule)_\w+/g)) {
    const resource = key.startsWith('schedule_receipt_') ? receiptLabels : labels;
    assert.ok(resource.some(label => label.name === key && label.value.trim()), key);
  }
}
const receipts=mobile('ScheduleReceipt');
testReceipts(receipts);
if(process.argv.includes('--self-test')) {
  for(const check of ['item.toolCallTurn !== item.toolSuccessTurn', 'item.toolSingleText !== true', 'item.streaming']) {
    assert.throws(()=>testReceipts(receipts.replace(check,'false')),assert.AssertionError);
  }
  assert.throws(()=>testReceipts(receipts.replace('maskedDisplay(task.title)','task.title')),assert.AssertionError);
}
function assertTiming(timing, repeat, minutes) {
  if (repeat) {
    assert.deepEqual(Object.keys(timing).sort(), ['every_seconds', 'kind']);
    assert.equal(timing.kind, 'every');
    assert.equal(timing.every_seconds, minutes * 60);
  } else {
    assert.deepEqual(Object.keys(timing).sort(), ['after_seconds', 'kind']);
    assert.equal(timing.kind, 'after');
    assert.equal(timing.after_seconds, minutes * 60);
  }
}
async function test(source) {
  const snap = { connected: true, selectedSessionId: 'S', archivedSessionIds: [] };
  let host = 1, valid = true, next;
  const requests = [];
  const conn = { async call(method, args, options) {
    assert.equal(options.allowAuthRetry, false);
    requests.push([method, structuredClone(args)]);
    return { ok: true, value: await next };
  } };
  const hub = { snapshot: () => snap, terminalHostRevision: () => host, terminalConnection: () => conn };
  const Client = runInNewContext(stripTypeScriptTypes(source) + '\nMobileScheduleClient', {
    SessionHub: { shared: () => hub }, argsFor: (_, args) => args
  });
  const api = new Client('S', 1, () => valid);
  const load = async (value = task) => {
    next = [value];
    const rows = await api.list();
    assert.equal(rows === undefined ? -1 : rows.length, 1);
    return rows[0];
  };
  next = [null, {}, { ...task, id: 'foreign', target: { kind: 'session', sessionId: 'B' } },
    { ...task, id: 'new', target: { kind: 'new', sessionId: 'S' } }, task, single];
  const rows = await api.list();
  assert.equal(rows.length, 2);
  assert.equal(rows[0].id, 'T');
  assert.equal(rows[0].once, false);
  assert.equal(rows[0].everyMinutes, 5);
  assert.equal(rows[1].id, 'U');
  assert.equal(rows[1].once, true);
  assert.equal(rows[1].everyMinutes, 0);
  assert.equal(rows[1].count, 1);
  assert.equal(rows[1].frequency, 'MINUTELY');
  assert.equal(rows[1].interval, 1);
  assert.equal(rows[1].simple, true);
  assert.deepEqual(requests.pop(), ['schedule/catalog', {}]);

  // Real RRULE parsing: count/frequency/interval/simple come from the RRULE only.
  const rrule = async (value) => load({ ...task, id: 'R', kind: 'rrule', rrule: value });
  let parsed = await rrule('DTSTART:20260101T120000Z\nRRULE:FREQ=MINUTELY;INTERVAL=1;COUNT=2');
  assert.equal(parsed.count, 2);
  assert.equal(parsed.frequency, 'MINUTELY');
  assert.equal(parsed.interval, 1);
  assert.equal(parsed.simple, true);
  assert.equal(parsed.once, false);
  for (const freq of ['MINUTELY', 'HOURLY', 'DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']) {
    parsed = await rrule('RRULE:FREQ=' + freq + ';INTERVAL=2;COUNT=3');
    assert.equal(parsed.frequency, freq, freq);
    assert.equal(parsed.interval, 2, freq);
    assert.equal(parsed.count, 3, freq);
    assert.equal(parsed.simple, true, freq);
    assert.equal(parsed.once, false, freq);
  }
  parsed = await rrule('DTSTART:20260101T120000Z\nRRULE:FREQ=DAILY;INTERVAL=4;UNTIL=20260102T120000Z');
  assert.equal(parsed.frequency, 'DAILY');
  assert.equal(parsed.interval, 4);
  assert.equal(parsed.count, 0);
  assert.equal(parsed.simple, true);
  parsed = await rrule('RRULE:FREQ=MINUTELY');
  assert.equal(parsed.frequency, 'MINUTELY');
  assert.equal(parsed.interval, 1);
  assert.equal(parsed.count, 0);
  assert.equal(parsed.simple, true);
  parsed = await rrule('RRULE:FREQ=MINUTELY;COUNT=1');
  assert.equal(parsed.count, 1);
  assert.equal(parsed.frequency, 'MINUTELY');
  assert.equal(parsed.interval, 1);
  assert.equal(parsed.simple, true);
  assert.equal(parsed.once, true);
  for (const tail of ['BYDAY=MO', 'BYDAY=MO,TU;BYHOUR=9', 'BYSETPOS=1', 'WKST=MO', 'FOO=1']) {
    parsed = await rrule('RRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=3;' + tail);
    assert.equal(parsed.frequency, 'WEEKLY', tail);
    assert.equal(parsed.interval, 2, tail);
    assert.equal(parsed.count, 3, tail);
    assert.equal(parsed.simple, false, tail);
  }
  for (const value of ['RRULE:FREQ=MINUTELY;COUNT=0', 'RRULE:FREQ=MINUTELY;COUNT=-1',
    'RRULE:FREQ=MINUTELY;COUNT=1.5', 'RRULE:FREQ=MINUTELY;COUNT=two', 'RRULE:FREQ=MINUTELY']) {
    parsed = await rrule(value);
    assert.equal(parsed.count, 0, value);
    assert.equal(parsed.once, false, value);
    assert.equal(parsed.frequency, 'MINUTELY', value);
  }
  assert.equal((await rrule('RRULE:FREQ=SECONDLY;COUNT=2')).frequency, '');
  assert.equal((await rrule('RRULE:INTERVAL=2')).frequency, '');

  // lastDeliveredAt only exposes a valid delivery addressed to this session.
  parsed = await load({ ...task, lastDelivery: { targetSessionId: 'S', deliveredAt: later } });
  assert.equal(parsed.lastDeliveredAt, later);
  for (const lastDelivery of [
    { targetSessionId: 'B', deliveredAt: later },
    { targetSessionId: 'S', deliveredAt: 'not-a-date' },
    { targetSessionId: 'S', deliveredAt: '' },
    { targetSessionId: 'S' },
    { deliveredAt: later },
    undefined, null, 'later'
  ]) {
    parsed = await load({ ...task, lastDelivery });
    assert.equal(parsed.lastDeliveredAt, '', JSON.stringify(lastDelivery));
  }
  assert.equal((await load({ ...task })).lastDeliveredAt, '');
  parsed = await load();
  next = { id: 'T', records: [
    { targetSessionId: 'B', scheduledAt: later, deliveredAt: later },
    { targetSessionId: 'S', scheduledAt: now, deliveredAt: later }
  ] };
  assert.deepEqual(structuredClone(await api.history(parsed)), [{ scheduledAt: now, deliveredAt: later }]);
  assert.equal(requests.pop()[0], 'schedule/history');
  assert.ok(requests.every(([name]) => name === 'schedule/catalog'));
  requests.length = 0;
  assert.equal(await api.change({ ...rows[0] }, 'delete'), false);
  assert.equal(await api.change(rows[0], 'resume'), false);
  for (const [title, prompt, minutes] of [['', 'b', 2], ['a', ' ', 2], ['a', 'b', 0], ['a', 'b', -1],
    ['a', 'b', 1.5], ['a', 'b', NaN], ['a', 'b', 525601], ['a', 'b', '2']]) {
    assert.equal(await api.create(title, prompt, minutes), false);
  }
  assert.equal(requests.length, 0);
  let before = Date.now();
  next = { ...task, id: 'new', kind:'after', afterSeconds:120 };
  const creation = api.create(' test ', ' hello ', 2);
  assert.equal(await api.create('test', 'hello', 2), false);
  assert.equal(await creation, true);
  const created = requests.pop();
  assert.equal(created[0], 'schedule/create');
  assert.deepEqual(Object.keys(created[1]).sort(), ['prompt', 'target', 'timing', 'title']);
  assert.equal(created[1].title, 'test');
  assert.equal(created[1].prompt, 'hello');
  assert.deepEqual(created[1].target, { kind: 'session', sessionId: 'S' });
  assertTiming(created[1].timing, false, 2);
  before = Date.now();
  next = { ...task, id: 'repeat', title:'repeat', prompt:'again', everySeconds:420 };
  assert.equal(await api.create('repeat', 'again', 7, true), true);
  assert.equal(api.createdId,'repeat');
  const repeated = requests.pop();
  assert.equal(repeated[0], 'schedule/create');
  assert.equal(repeated[1].title, 'repeat');
  assert.equal(repeated[1].prompt, 'again');
  assertTiming(repeated[1].timing, true, 7);
  for (const [repeat, minutes] of [[false, 1], [true, 525600]]) {
    before = Date.now();
    next = { ...task, id: 'bound', title:'bounds', prompt:'edge', kind:repeat?'every':'after', everySeconds:minutes*60 };
    assert.equal(await api.create('bounds', 'edge', minutes, repeat), true);
    const bounded = requests.pop();
    assertTiming(bounded[1].timing, repeat, minutes);
  }
  next = { ...task, target: { kind: 'session', sessionId: 'B' } };
  assert.equal(await api.create('foreign', 'result', 2), false);
  requests.pop();
  next = { id: 'T', records: ['S', 'B'].map(targetSessionId => ({ targetSessionId, scheduledAt: now, deliveredAt: now })) };
  assert.equal((await api.history(parsed)).length, 1);
  assert.deepEqual(requests.pop(), ['schedule/history', { id: 'T', limit: 20 }]);
  const paused = { ...task, status: 'paused' };
  for (const [from, action, to] of [[task, 'pause', paused], [paused, 'resume', task], [task, 'delete', { id: 'T', deleted: true }]]) {
    next = [from];
    const [row] = await api.list();
    next = to;
    assert.equal(await api.change(row, action), true);
    assert.deepEqual(requests.pop(), ['schedule/edit', { id: 'T', expectedUpdatedAt: now,
      ...(action === 'delete' ? { action } : { action: 'update', patch: { active: action === 'resume' } }) }]);
    assert.equal(await api.change(row, action), false);
  }
  next = [{ ...task, executionActive: true }];
  assert.equal(await api.change((await api.list())[0], 'delete'), false);
  next = [task];
  const [stale] = await api.list();
  next = undefined;
  assert.equal(await api.list(), undefined);
  assert.equal(await api.change(stale, 'delete'), false);
  next = [task];
  const [conflict] = await api.list();
  next = { error: 'conflict' };
  const count = requests.length;
  assert.equal(await api.change(conflict, 'pause'), false);
  assert.equal(requests.length, count + 1);
  next = [task];
  const late = api.list();
  host++;
  assert.equal(await late, undefined);
  host--;

  // Edit keeps text-only changes timing-free and never restarts or retargets the task.
  let row = await load();
  next = { ...task, title: 'edited', prompt: 'changed', updatedAt: later };
  assert.equal(await api.edit(row, ' edited ', ' changed ', 5, 'keep'), true);
  let edited = requests.pop();
  assert.equal(edited[0], 'schedule/edit');
  assert.deepEqual(Object.keys(edited[1]).sort(), ['action', 'expectedUpdatedAt', 'id', 'patch']);
  assert.equal(edited[1].id, 'T');
  assert.equal(edited[1].action, 'update');
  assert.equal(edited[1].expectedUpdatedAt, now);
  assert.deepEqual(Object.keys(edited[1].patch).sort(), ['prompt', 'title']);
  assert.equal(edited[1].patch.title, 'edited');
  assert.equal(edited[1].patch.prompt, 'changed');
  assert.equal('timing' in edited[1].patch, false);
  assert.equal('active' in edited[1].patch, false);
  assert.equal('target' in edited[1].patch, false);
  assert.equal('active' in edited[1], false);
  assert.equal('target' in edited[1], false);
  const beforeReject = requests.length;
  assert.equal(await api.edit(row, 'again', 'again', 5, 'keep'), false);
  assert.equal(requests.length, beforeReject);

  row = await load(paused);
  next = { ...paused, title: 'still', prompt: 'paused', updatedAt: later };
  assert.equal(await api.edit(row, 'still', 'paused', 5, 'keep'), true);
  edited = requests.pop();
  assert.deepEqual(Object.keys(edited[1].patch).sort(), ['prompt', 'title']);
  assert.equal('active' in edited[1].patch, false);
  assert.equal('target' in edited[1].patch, false);
  assert.equal('active' in edited[1], false);
  assert.equal('target' in edited[1], false);

  before = Date.now();
  row = await load();
  next = { ...task, title: 'once', prompt: 'after', kind:'after', updatedAt: later };
  assert.equal(await api.edit(row, ' once ', ' after ', 3, 'after'), true);
  edited = requests.pop();
  assert.equal(edited[0], 'schedule/edit');
  assert.equal(edited[1].expectedUpdatedAt, now);
  assert.equal(edited[1].action, 'update');
  assert.deepEqual(Object.keys(edited[1].patch).sort(), ['prompt', 'timing', 'title']);
  assert.equal(edited[1].patch.title, 'once');
  assert.equal(edited[1].patch.prompt, 'after');
  assertTiming(edited[1].patch.timing, false, 3);
  assert.equal('active' in edited[1].patch, false);
  assert.equal('target' in edited[1].patch, false);
  assert.equal('active' in edited[1], false);
  assert.equal('target' in edited[1], false);

  before = Date.now();
  row = await load();
  next = { ...task, title: 'every', prompt: 'again', everySeconds:540, updatedAt: later };
  assert.equal(await api.edit(row, 'every', 'again', 9, 'every'), true);
  edited = requests.pop();
  assert.deepEqual(Object.keys(edited[1].patch).sort(), ['prompt', 'timing', 'title']);
  assertTiming(edited[1].patch.timing, true, 9);
  assert.equal('active' in edited[1].patch, false);
  assert.equal('target' in edited[1].patch, false);

  row = await load(paused);
  next = { ...paused, title: 'paused', prompt: 'repeat', everySeconds: 480, updatedAt: later };
  before = Date.now();
  assert.equal(await api.edit(row, 'paused', 'repeat', 8, 'every'), true);
  edited = requests.pop();
  assert.deepEqual(Object.keys(edited[1].patch).sort(), ['prompt', 'timing', 'title']);
  assertTiming(edited[1].patch.timing, true, 8);
  assert.equal('active' in edited[1].patch, false);
  assert.equal('target' in edited[1].patch, false);
  assert.equal('active' in edited[1], false);
  assert.equal('target' in edited[1], false);

  row = await load(paused);
  next = {...paused, status:'active', title:'wrong', prompt:'state'};
  assert.equal(await api.edit(row,'wrong','state',1,'keep'), false);
  row = await load();
  next = {...task,title:'wrong',prompt:'interval'};
  assert.equal(await api.edit(row,'wrong','interval',10,'every'), false);
  for (const [mode, minutes, repeat] of [['after', 1, false], ['every', 525600, true]]) {
    before = Date.now();
    row = await load();
    next = { ...task, title: 'edge', prompt: 'limit', kind:mode, everySeconds:minutes*60, updatedAt: later };
    assert.equal(await api.edit(row, 'edge', 'limit', minutes, mode), true);
    edited = requests.pop();
    assertTiming(edited[1].patch.timing, repeat, minutes);
  }

  row = await load();
  const editCount = requests.length;
  for (const [title, prompt, minutes, mode] of [['', 'p', 5, 'keep'], ['t', ' ', 5, 'keep'],
    ['t', 'p', 5, 'bad'], ['t', 'p', 5, ''], ['t', 'p', 0, 'after'], ['t', 'p', -1, 'after'],
    ['t', 'p', 1.5, 'after'], ['t', 'p', NaN, 'after'], ['t', 'p', 525601, 'after'],
    ['t', 'p', '5', 'after'], ['t', 'p', 0, 'every'], ['t', 'p', 525601, 'every']]) {
    assert.equal(await api.edit(row, title, prompt, minutes, mode), false);
  }
  assert.equal(await api.edit({ ...row }, 't', 'p', 5, 'keep'), false);
  assert.equal(requests.length, editCount);
  row = await load({ ...task, executionActive: true });
  let beforeEdit = requests.length;
  assert.equal(await api.edit(row, 't', 'p', 5, 'keep'), false);
  assert.equal(requests.length, beforeEdit);

  row = await load();
  beforeEdit = requests.length;
  next = { error: 'conflict' };
  assert.equal(await api.edit(row, 't', 'p', 5, 'keep'), false);
  assert.equal(requests.length, beforeEdit + 1);
  row = await load();
  beforeEdit = requests.length;
  next = { ...task, id: 'OTHER', title: 't', prompt: 'p', updatedAt: later };
  assert.equal(await api.edit(row, 't', 'p', 5, 'keep'), false);
  assert.equal(requests.length, beforeEdit + 1);
  row = await load();
  beforeEdit = requests.length;
  next = { ...task, title: 't', prompt: 'p', updatedAt: later, target: { kind: 'session', sessionId: 'B' } };
  assert.equal(await api.edit(row, 't', 'p', 5, 'keep'), false);
  assert.equal(requests.length, beforeEdit + 1);
  row = await load();
  beforeEdit = requests.length;
  next = { ...task, title: 't', prompt: 'p', updatedAt: later, target: { kind: 'new', sessionId: 'S' } };
  assert.equal(await api.edit(row, 't', 'p', 5, 'keep'), false);
  assert.equal(requests.length, beforeEdit + 1);

  // Concurrent writes stay single-flight and stale reads/writes lose their version.
  row = await load();
  let release;
  next = new Promise(resolve => { release = resolve; });
  const pendingEdit = api.edit(row, 'busy', 'edit', 4, 'keep');
  const busyCount = requests.length;
  assert.equal(await api.edit(row, 'other', 'edit', 4, 'after'), false);
  assert.equal(await api.change(row, 'delete'), false);
  assert.equal(await api.create('busy', 'create', 4), false);
  assert.equal(await api.list(), undefined);
  assert.equal(await api.history(row), undefined);
  assert.equal(requests.length, busyCount);
  release({ ...task, title: 'busy', prompt: 'edit', updatedAt: later });
  assert.equal(await pendingEdit, true);
  requests.pop();
  row = await load();
  assert.equal(row.id, 'T');

  next = new Promise(resolve => { release = resolve; });
  const pendingCreate = api.create('slow', 'create', 6, true);
  const createBusy = requests.length;
  assert.equal(await api.edit(row, 'x', 'y', 4, 'keep'), false);
  assert.equal(await api.list(), undefined);
  assert.equal(await api.history(row), undefined);
  assert.equal(requests.length, createBusy);
  host++;
  release(task);
  assert.equal(await pendingCreate, false);
  host--;
  requests.pop();

  row = await load();
  next = new Promise(resolve => { release = resolve; });
  const pendingConflict = api.edit(row, 'late', 'version', 4, 'keep');
  host++;
  release({ ...task, title: 'late', prompt: 'version', updatedAt: later });
  assert.equal(await pendingConflict, false);
  host--;
  requests.pop();

  let releaseList;
  next = new Promise(resolve => { releaseList = resolve; });
  const listing = api.list();
  const concurrentCreate = api.create('after', 'list', 2);
  releaseList({...task,kind:'after',title:'after',prompt:'list',afterSeconds:120});
  assert.equal(await concurrentCreate, true);
  assert.equal(await listing, undefined);
  requests.pop();
  requests.pop();

  for (const patch of [{ connected: false }, { archivedSessionIds: ['S'] }, { subagentReadOnly: true },
    { subagentParentId: 'P' }, { selectedSessionId: 'B' }]) {
    const beforeSnap = { ...snap };
    Object.assign(snap, patch);
    assert.equal(await api.list(), undefined);
    Object.assign(snap, beforeSnap);
    delete snap.subagentReadOnly;
    delete snap.subagentParentId;
  }
  valid = false;
  assert.equal(await api.list(), undefined);
}
await test(ts);
if (process.argv.includes('--self-test')) {
  assert.throws(() => verify(shell.replace('MobileSchedulePanel({', ''), panel));
  assert.throws(() => verify(shell, panel.replace("this.confirm('delete', task)", '')));
  function mutated(source, pattern, replacement) {
    const found = typeof pattern === 'string' ? source.includes(pattern) : new RegExp(pattern.source, pattern.flags.replace('g', '')).test(source);
    assert.ok(found, 'missing mutation anchor: ' + String(pattern));
    const flags = typeof pattern === 'string' ? '' : pattern.flags;
    const changed = typeof pattern === 'string' ? source.split(pattern).join(replacement) : source.replace(new RegExp(pattern.source, flags), replacement);
    assert.notEqual(changed, source);
    return changed;
  }
  for (const changed of [
    mutated(panel, 'this.TaskRow(task)', "this.TaskRow(task)\nText(maskedDisplay(task.prompt))"),
    mutated(panel, 'this.TaskRow(task)', "this.TaskRow(task)\nButton($r('app.string.mobile_schedule_edit'))"),
    mutated(panel, 'this.TaskRow(task)', "this.TaskRow(task)\nButton($r('app.string.mobile_schedule_pause'))"),
    mutated(panel, 'this.TaskRow(task)', "this.TaskRow(task)\nButton($r('app.string.mobile_schedule_resume'))"),
    mutated(panel, 'this.TaskRow(task)', "this.TaskRow(task)\nthis.confirm('delete', task)"),
    mutated(panel, 'this.DeliveryList()', "Text($r('app.string.mobile_schedule_history')).fontSize(16).fontWeight(600)\nthis.DeliveryList()"),
    mutated(panel, 'this.Editor()', "Text(this.editingTask ? $r('app.string.mobile_schedule_edit_title') : $r('app.string.mobile_schedule_new')).fontSize(16)\nthis.Editor()"),
    mutated(panel, 'Divider().strokeWidth(0.5).color(Light.HAIRLINE)\n          Column({ space: 0 }) {', "Button($r('app.string.mobile_schedule_edit')).onClick((): void => { this.openEdit(task); })\n          Divider().strokeWidth(0.5).color(Light.HAIRLINE)\n          Column({ space: 0 }) {"),
    mutated(panel, 'MobileSheetActions({ actionHeight: 44 }) {\n          Row({ space: 10 }) {', 'Column() {\n          Row({ space: 10 }) {'),
    mutated(shell, "$r('app.string.mobile_sheet_page_schedule_history')", "$r('app.string.mobile_schedule_history')"),
    mutated(panel, 'maskedDisplay(task.prompt)', 'task.prompt'),
    mutated(panel, 'maskedDisplay(task.title)', 'task.title'),
    mutated(panel, 'needsMask(value) || value.length > max', 'false')
  ]) {
    assert.throws(() => verify(shell, changed), assert.AssertionError);
  }
  for (const changed of [
    mutated(ts, /getString\(target,\s*['"]sessionId['"]\)\s*!==\s*session/, 'false'),
    mutated(ts, '525600', '600000'),
    mutated(ts, "'keep'", "'never'"),
    mutated(ts, 'info.count === 1', 'info.count === 2'),
    mutated(ts, /expectedUpdatedAt(['"]?\s*\]?\s*[:=]\s*)task\.updatedAt/g, "expectedUpdatedAt$1''"),
    mutated(ts, 'this.hub.terminalHostRevision() !== this.host', 'false'),
  ]) {
    await assert.rejects(() => test(changed), assert.AssertionError);
  }
  await assert.rejects(() => test(mutated(ts, /if \(mode === 'after'\)/, "if (mode === 'after' || mode === 'keep')")), assert.AssertionError);
  const patchAnchor = /body\['patch'\]\s*=\s*patch;/;
  if (patchAnchor.test(ts)) {
    await assert.rejects(() => test(mutated(ts, patchAnchor, "body['patch'] = { ...patch, active: true };")), assert.AssertionError);
  }
}
console.log('Mobile session schedule OK');
