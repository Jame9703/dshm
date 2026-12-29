#!/usr/bin/env node
/** 直接回放文件名面板和手机壳方法。剪贴板、草稿和发送入口均在内存中隔离。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../phone/src/main/' + path, import.meta.url), 'utf8').replaceAll('\r', '');
const mobile = name => read('ets/mobile/Mobile' + name + '.ets');
const shell = mobile('Shell');
const view = mobile('AttachmentName');
const resources = JSON.parse(read('resources/base/element/mobile_attachment_name.json')).string;
const member = (source, name) => {
  const found = source.match(new RegExp('^  private ' + name + '\\([\\s\\S]*?^  \\}', 'm'));
  assert.ok(found, name);
  return found[0];
};
const methods = ['openAttachmentName', 'messageAttachmentName', 'attachmentNameAction', 'messageSessionCurrent',
  'archiveSendBlocked', 'archiveBlockStateFor', 'editHomeInput', 'editSessionInput'];
const controller = methods.map(name => member(shell, name)).join('\n');

function verify(source, panel) {
  const script = [mobile('SecretDisplay'), panel.split('@Component')[0],
    'class View {', member(panel, 'displayName'), '}',
    'class Shell {', source, '}', '({Shell,View,attachmentNameSafe})']
    .join('\n').replace(/^import .*$/gm, '').replace(/^export /gm, '');
  const { Shell, View, attachmentNameSafe } = runInNewContext(stripTypeScriptTypes(script), {
    TAB_HOME: 'home', $r: key => key, adjustMobileCaretAfterEdit: (_, text) => text.length,
    copyMobileText: (ctx, value) => ctx.copied.push(value)
  });
  const display = name => Object.assign(new View(), { name }).displayName();
  const sample = '会议记录 12 "定稿" 🚀.pdf';
  const wire = '@[已有](dsh-session:IjEi)';
  function setup(home = false, name = sample) {
    const file = { name };
    const live = { selectedSessionId: 'session', trajectory: [{ userAttachments: [file] }], archivedSessionIds: [] };
    const snap = { ...live };
    const copied = [], writes = [], sends = [];
    const homeInput = { text: '首页\n', files: [file], markEdited() { writes.push(this.text); } };
    const sessionInput = { text: wire, version: 1, caret: 0, edit(text) { this.text = text; this.version++; writes.push(text); } };
    const send = () => sends.push(true);
    const ctl = Object.assign(new Shell(), {
      homeInput, sessionInput, active: true, appForegroundActive: true, tab: 'home', detailOpen: !home,
      sheet: '', snap, composerKey: 'A', composerHost: 'host', activeHostId: 'host', composerSession: 'session',
      connectGeneration: 2, hub: { snapshot: () => live, send }, send, quickSend: send, sendMessage: send,
      homeDictationActive: () => false, dictationActive: () => false,
      getUIContext: () => ({ copied, getPromptAction: () => ({ showToast() {} }) }),
      showSheet(key) { this.sheet = key; this.featureSheetVisible = true; },
      closeSheet() { this.sheet = ''; this.featureSheetVisible = false; this.nameCurrent = undefined; },
      syncEditor() { this.synced = this.sessionInput.text; }, refreshSuggestionsOnDraft() {}, scheduleConversationEditorMeasure() {}
    });
    const open = () => home ? ctl.openAttachmentName(name, true, () => ctl.homeInput.files.includes(file))
      : ctl.messageAttachmentName(file);
    open();
    return { ctl, file, snap, live, open, copied, writes, sends, homeInput, sessionInput,
      copy: ctl.attachmentNameAction(false), insert: ctl.attachmentNameAction(true) };
  }
  function unchanged(s) {
    assert.deepEqual(s.copied, []);
    assert.deepEqual(s.writes, []);
    assert.deepEqual(s.sends, []);
    assert.equal(s.homeInput.text, '首页\n');
    assert.equal(s.sessionInput.text, wire);
  }
  for (const name of [sample, 'a'.repeat(230) + '.txt', '财务季度表.xlsx']) {
    assert.equal(attachmentNameSafe(name), true);
    assert.equal(display(name), name);
  }
  const secret = 'sk-' + '1234567890'.repeat(3) + '.png';
  assert.match(display(secret), /\*+/);
  for (const name of [secret, '.env.local', 'id_ed25519', 'client.p12', 'file.pem', '.', '..', 'name…', ' draft.txt',
    '/private/a', 'a\\b', 'C:doc', 'content://x', 'data:text/plain,abc', 'a%2fb', 'a%255cb', 'a\nb', 'a\u0000b',
    'x\u061c', 'x\u202e', 'x\u2069', 'x\u200b', '\uE100x', '\uE11Dx', '\uFFFC', '@[partial', wire, '甲'.repeat(1025)]) {
    assert.equal(attachmentNameSafe(name), false);
    assert.notEqual(display(name), name);
    const s = setup(false, name);
    s.insert(); s.copy(); unchanged(s);
  }
  for (const home of [true, false]) {
    const s = setup(home);
    assert.equal(s.ctl.sheet, 'attachmentName');
    s.insert(); s.insert(); s.copy();
    const expected = (home ? '首页\n' : wire + ' ') + JSON.stringify(sample) + ' ';
    assert.deepEqual(s.writes, [expected]);
    assert.deepEqual(s.sends, []);
    assert.deepEqual(s.copied, []);
    assert.equal(s.ctl.sheet, '');
    if (!home) {
      assert.equal(s.sessionInput.caret, expected.length);
      assert.equal(s.ctl.synced, expected);
      assert.equal(s.ctl.sheetDraftInserted, true);
    }
    const c = setup(home);
    c.copy(); c.copy(); c.insert();
    assert.deepEqual(c.copied, [sample]);
    assert.deepEqual(c.writes, []);
    assert.deepEqual(c.sends, []);
    const stale = setup(home);
    stale.ctl.closeSheet(); stale.open();
    stale.copy(); stale.insert(); unchanged(stale);
    assert.equal(stale.ctl.sheet, 'attachmentName');
    const changes = home ? [{ detailOpen: true }, { tab: 'tasks' }, { homeInput: { ...s.homeInput } }]
      : [{ detailOpen: false }, { composerKey: 'B' }, { sessionInput: { ...s.sessionInput } }];
    for (const change of [...changes, { active: false }, { appForegroundActive: false }, { sheetDismissing: true },
      { sheet: 'files' }, { featureSheetVisible: false }, { connectGeneration: 3 }, { activeHostId: 'new' }, { composerHost: 'new' }]) {
      const lost = setup(home);
      if (change.homeInput) change.homeInput.files = lost.homeInput.files;
      Object.assign(lost.ctl, change);
      lost.copy(); lost.insert(); unchanged(lost);
    }
    for (const change of [{ sending: true }, { attachBusy: true }, { homeAttachBusy: true }, { connectBusy: true },
      { dictationActive: () => true }]) {
      const busy = setup(home);
      Object.assign(busy.ctl, change);
      busy.insert(); unchanged(busy);
    }
    const removed = setup(home);
    if (home) removed.homeInput.files = [{ ...removed.file }];
    else removed.snap.trajectory = [{ userAttachments: [{ ...removed.file }] }];
    removed.copy(); removed.insert(); unchanged(removed);
  }
  for (const key of ['snap', 'live']) {
    for (const change of [{ selectedSessionId: 'other' }, { trajectory: [] },
      { trajectory: [{ userAttachments: [{ name: sample }] }] }]) {
      const s = setup();
      Object.assign(s[key], change);
      s.copy(); s.insert(); unchanged(s);
    }
    for (const change of [{ archivedSessionIds: ['session'] }, { subagentReadOnly: true },
      { subagentParentId: 'parent', archivedSessionIds: ['parent'] }]) {
      const s = setup();
      Object.assign(s[key], change);
      s.insert(); unchanged(s);
      s.copy();
      assert.deepEqual(s.copied, [sample], '只读状态仍可复制安全文件名');
    }
  }
  assert.match(panel, /if \(this\.canInsert && attachmentNameSafe\(this\.name\)\) \{ this\.onInsert\(\);/);
  assert.match(panel, /if \(attachmentNameSafe\(this\.name\)\) \{ this\.onCopy\(\);/);
  assert.match(panel, /Text\(this\.displayName\(\)\)/);
  assert.match(panel, /MobileSheetActions\(/);
  assert.doesNotMatch(source, /this\.(?:hub\.)?(?:send\w*|quickSend|submit\w*)\s*\(/i);
}

for (const [, key] of (shell + view).matchAll(/app\.string\.(mobile_attachment_name_\w+)/g)) {
  assert.ok(resources.some(row => row.name === key && row.value.trim()), key);
}
assert.match(shell, /onCopy: this\.attachmentNameAction\(false\),\s+onInsert: this\.attachmentNameAction\(true\)/);
assert.match(shell, /this\.openAttachmentName\(file\.name, true,[^\n]*this\.homeInput\.files\.includes\(file\)/);
assert.match(shell, /this\.openAttachmentName\(att\.name, false,[\s\S]*?live\.receiptId === att\.receiptId && live\.name === att\.name/);
verify(controller, view);
let checked = 0;
if (process.argv.includes('--self-test')) {
  for (const [target, from, to] of [
    [view, '!needsMask(name)', 'true'],
    [view, 'return maskedDisplay(this.name);', 'return this.name;'],
    [view, 'attachmentNameLeaf(name) &&', 'true &&'],
    [view, 'this.canInsert && attachmentNameSafe(this.name)', 'this.canInsert'],
    [controller, 'current !== this.nameCurrent ||', ''],
    [controller, 'this.snap.trajectory.some(hasFile)', 'true'],
    [controller, 'this.hub.snapshot().trajectory.some(hasFile)', 'true'],
    [controller, 'generation === this.connectGeneration && present()', 'generation === this.connectGeneration'],
    [controller, 'draft === this.homeInput', 'true'],
    [controller, 'draft === this.sessionInput', 'true'],
    [controller, 'host === this.activeHostId', 'true'],
    [controller, '!attachmentNameSafe(name)', 'false'],
    [controller, 'this.archiveSendBlocked()', 'false'],
    [controller, 'this.sending || this.connectBusy || this.attachBusy', 'this.connectBusy || this.attachBusy'],
    [controller, 'JSON.stringify(name)', 'name'],
    [controller, 'this.editSessionInput(next);', 'this.editSessionInput(next); this.quickSend();']
  ]) {
    const mutant = target.replace(from, to);
    assert.notEqual(mutant, target, from);
    assert.throws(() => verify(target === controller ? mutant : controller, target === view ? mutant : view),
      assert.AssertionError, from);
    checked++;
  }
}
console.log('PASS 手机附件文件名：脱敏、复制、首页与会话草稿、过期回调、权限及不自动发送' +
  (checked ? '，检出 ' + checked + ' 项变异' : ''));
