#!/usr/bin/env node
/** 回放真实 ArkTS 编辑器与草稿。宿主、界面和文件均为内存替身。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { setImmediate as tick } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const mobile = name => read('phone/src/main/ets/mobile/Mobile' + name + '.ets');
const protocol = name => read('connection/src/main/ets/protocol/' + name + '.ets');
const validator = protocol('OfficeCopy').match(/^export function officeChangeValid\([\s\S]*?^\}/m)?.[0];
assert.ok(validator);
const production = mobile('OfficeReveal');
const begin = production.indexOf('  @State private phase:');
const end = production.indexOf('  @Builder', begin);
assert.ok(begin >= 0 && end > begin);
const locate = production.match(/Button\(\$r\('app\.string\.mobile_copy_locate'\)\)[^\n]*=> \{([\s\S]*?)\n        \}\)/)?.[1];
assert.ok(locate, '缺少保存后的定位操作');
assert.match(production, /\.enabled\(this\.editable\(\) && !this\.uncertain\)/, '底栏直接订阅选区和只读状态');
assert.match(production, /Button\(this\.selected >= 0 && !this\.editable\(\)/, '选中只读单元时即时刷新标签');
const logic = production.slice(begin, end).replaceAll('@State ', '') + '\nclickLocate() {' + locate + '\n}';
const path = '/qa/测试.docx';
const saved = '/qa/测试 (edited).docx';
const version = 'a'.repeat(64);
const plain = value => JSON.parse(JSON.stringify(value));
const secret = 'sk-' + '9'.repeat(24);

function compile(source) {
  const code = [protocol('JsonValue'), mobile('SecretDisplay'), mobile('RevealModel'), validator, mobile('OfficeDraft'),
    'class Reader {', source, '}', 'Reader'].join('\n').replace(/^import .*;$/gm, '').replace(/^export /gm, '');
  return runInNewContext(stripTypeScriptTypes(code), { Scroller: class {}, $r: key => key });
}

async function fixture(Reader) {
  const log = { current: true, reads: [], saves: [], quotes: [], guards: [], fits: [], notices: [], located: [], alerts: [], version };
  const reader = new Reader();
  reader.getUIContext = () => ({
    showAlertDialog: options => log.alerts.push(options),
    getFocusController: () => ({ clearFocus() {} }),
    getPromptAction: () => ({ showToast: data => log.notices.push(data.message) })
  });
  const rows = Array.from({ length: 21 }, (_, index) => ({
    id: 'docx:p:' + index, label: 'Paragraph ' + (index + 1), value: '原文' + index, readOnly: false
  }));
  rows[1].readOnly = true;
  delete rows[2].readOnly;
  rows[3].value = secret;
  rows[4].truncated = true;
  reader.view = {
    target: { path, anchor: '', note: '', quote: '' },
    current: () => log.current,
    fit: height => log.fits.push(height),
    protect: (dirty, saving) => log.guards.push({ dirty, saving }),
    locate: name => log.located.push(name),
    insert: text => { log.quotes.push(text); return true; },
    read: async (anchor, page, query) => {
      log.reads.push({ anchor, page, query });
      return { ok: true, page, pages: 2, total: rows.length, pageSize: 20, version: log.version,
        items: rows.slice(page * 20, (page + 1) * 20) };
    },
    save: (revision, changes) => {
      const pending = Promise.withResolvers();
      log.saves.push({ revision, changes: plain(changes), pending });
      return pending.promise;
    }
  };
  reader.aboutToAppear();
  await tick();
  assert.equal(reader.phase, 'ready');
  assert.equal(reader.rows.length, 20);
  function edit(index, value, commit = true) {
    reader.selected = index;
    reader.beginEdit();
    assert.equal(reader.phase, 'editing');
    reader.editorText = value;
    reader.finishEdit(commit);
    assert.equal(reader.phase, 'ready');
  }
  return { reader, log, edit };
}

async function verify(source) {
  const Reader = compile(source);
  {
    const { reader, log, edit } = await fixture(Reader);
    for (const index of [1, 2, 3, 4]) {
      reader.selected = index;
      reader.beginEdit();
      assert.equal(reader.phase, 'ready', '只读、旧回执、敏感或截断原文不可编辑');
      assert.ok(!reader.editorText.includes(secret));
    }
    const noChanges = reader.saveCopy();
    assert.equal(log.saves.length, 0);
    await noChanges;
    edit(0, '不应用', false);
    assert.equal(reader.editCount, 0);
    assert.equal(reader.rows[0].value, '原文0');
    reader.beginEdit();
    assert.equal(reader.editorText, '原文0');
    reader.quote();
    assert.equal(log.quotes.length, 0);
    reader.editorText = secret;
    reader.finishEdit(true);
    assert.equal(reader.phase, 'editing');
    assert.equal(reader.error, 'invalid');
    assert.deepEqual(log.guards.at(-1), { dirty: true, saving: false });
    assert.equal(reader.editCount, 0);
    reader.finishEdit(false);
    assert.equal(reader.editorText, '');
    assert.deepEqual(log.guards.at(-1), { dirty: false, saving: false });
    reader.quote();
    assert.deepEqual(log.quotes, ['[文档引用] ' + path + '#docx:p:0\n> 原文0\n']);
  }
  {
    const { reader, log, edit } = await fixture(Reader);
    edit(0, '第一页修改');
    assert.equal(reader.editCount, 1);
    assert.deepEqual(log.guards.at(-1), { dirty: true, saving: false });
    assert.equal(reader.rows[0].value, '原文0', '不能覆盖原文对象');
    reader.quote();
    assert.equal(log.quotes.length, 0);
    reader.go(1);
    await tick();
    assert.equal(reader.page, 1);
    edit(0, '第二页修改');
    assert.equal(reader.editCount, 2);
    reader.go(0);
    await tick();
    reader.selected = 0;
    reader.beginEdit();
    assert.equal(reader.editorText, '第一页修改', '切回原页仍显示未提交的修改');
    reader.editorText = '原文0';
    reader.finishEdit(true);
    assert.equal(reader.editCount, 1);
    const saving = reader.saveCopy();
    assert.equal(reader.phase, 'saving');
    assert.equal(log.guards.at(-1).saving, true);
    reader.clickLocate();
    assert.deepEqual(log.located, []);
    const repeated = reader.saveCopy();
    reader.beginEdit();
    reader.go(1);
    reader.quote();
    assert.equal(reader.phase, 'saving');
    assert.equal(log.saves.length, 1, '保存期间拒绝重复提交');
    assert.equal(log.quotes.length, 0);
    const request = log.saves[0];
    assert.equal(request.revision, version);
    assert.deepEqual(request.changes, [{ id: 'docx:p:20', value: '第二页修改' }]);
    request.pending.resolve(saved);
    await Promise.all([saving, repeated]);
    assert.equal(reader.phase, 'saved');
    assert.equal(reader.savedPath, saved);
    assert.deepEqual(log.located, [], '保存成功不应自动定位文件');
    reader.clickLocate();
    assert.deepEqual(log.located, [saved]);
    assert.equal(reader.editCount, 0);
    assert.deepEqual(log.guards.at(-1), { dirty: false, saving: false });
    reader.quote();
    assert.equal(log.quotes.length, 0);
    reader.saveCopy();
    assert.equal(log.saves.length, 1);
    log.current = false;
    reader.clickLocate();
    log.current = true;
    reader.aboutToDisappear();
    reader.clickLocate();
    assert.deepEqual(log.located, [saved], '切换或退出后不能再定位旧副本');
  }
  {
    const { reader, log, edit } = await fixture(Reader);
    edit(0, '只插入路径');
    const task = reader.saveCopy();
    const destination = '/qa/预算 2026 (edited 2).docx';
    log.saves[0].pending.resolve(destination);
    await task;
    assert.deepEqual(log.quotes, [], '保存不能自行改动会话草稿');
    reader.insertSavedPath();
    assert.deepEqual(log.quotes, [destination], '按原样插入路径，保留空格和半角括号');
    reader.savedPath = '/qa/' + secret + '.docx';
    reader.insertSavedPath();
    reader.savedPath = destination;
    log.current = false;
    reader.insertSavedPath();
    log.current = true;
    reader.aboutToDisappear();
    reader.insertSavedPath();
    assert.deepEqual(log.quotes, [destination], '过滤敏感路径和失效操作');
  }
  for (const result of ['', ':stale', ':unknown', 'throw']) {
    const { reader, log, edit } = await fixture(Reader);
    edit(0, '应保留的修改');
    const job = reader.saveCopy();
    if (result === 'throw') log.saves[0].pending.reject(new Error('mock: response lost'));
    else log.saves[0].pending.resolve(result);
    await job;
    assert.notEqual(reader.phase, 'saved');
    assert.equal(reader.savedPath, '');
    assert.equal(log.guards.at(-1).saving, false);
    reader.quote();
    assert.equal(log.quotes.length, 0);
    if (result === '') {
      assert.equal(reader.error, 'failure');
      assert.equal(reader.phase, 'ready');
      assert.equal(reader.editCount, 1);
      assert.equal(log.guards.at(-1).dirty, true);
      const retry = reader.saveCopy();
      assert.equal(log.saves.length, 2);
      assert.deepEqual(log.saves[1].changes, log.saves[0].changes);
      log.saves[1].pending.resolve(saved);
      await retry;
      assert.equal(reader.phase, 'saved');
    } else {
      if (result === ':stale') assert.equal(reader.phase, 'stale');
      else {
        assert.equal(reader.uncertain, true);
        assert.equal(reader.error, 'unknown');
        assert.equal(reader.editCount, 1);
        reader.beginEdit();
        assert.equal(reader.phase, 'ready', '上次写入状态不明时不可继续编辑');
      }
      reader.saveCopy();
      await tick();
      assert.equal(log.saves.length, 1, '版本过期或未确认时不得重放写入');
    }
  }
  {
    const { reader, log, edit } = await fixture(Reader);
    edit(0, '旧版本修改');
    log.version = 'b'.repeat(64);
    reader.go(1);
    await tick();
    assert.equal(reader.phase, 'stale');
    reader.saveCopy();
    assert.equal(log.saves.length, 0);
    reader.retry();
    assert.equal(reader.phase, 'stale', '有草稿时不能直接重载');
    reader.requestReload();
    assert.equal(log.alerts.length, 1);
    log.alerts[0].primaryButton.action();
    assert.equal(reader.editCount, 1);
    assert.equal(log.reads.length, 2);
    reader.requestReload();
    log.alerts[1].secondaryButton.action();
    await tick();
    assert.deepEqual(log.guards.at(-1), { dirty: false, saving: false });
    assert.equal(reader.phase, 'ready');
    assert.equal(reader.editCount, 0);
    reader.selected = 0;
    reader.beginEdit();
    assert.equal(reader.editorText, '原文0');
  }
  {
    const { reader, log, edit } = await fixture(Reader);
    edit(0, '等待用户确认');
    log.version = 'c'.repeat(64);
    reader.go(1);
    await tick();
    reader.requestReload();
    log.current = false;
    log.alerts[0].secondaryButton.action();
    assert.equal(reader.editCount, 1, '离开会话后不再处理旧确认窗的操作');
    assert.equal(log.reads.length, 2);
  }
  for (const ending of ['closed', 'switched', 'replaced', 'expired']) {
    const { reader, log, edit } = await fixture(Reader);
    edit(0, '保存中关闭');
    const job = reader.saveCopy();
    if (ending === 'closed') reader.aboutToDisappear();
    else if (ending === 'switched') log.current = false;
    else if (ending === 'replaced') reader.view = { ...reader.view };
    else reader.ticket++;
    if (ending === 'closed') assert.equal(reader.draft.count(), 0);
    const before = [log.fits.length, log.guards.length, log.notices.length];
    log.saves[0].pending.resolve(saved);
    await job;
    assert.notEqual(reader.phase, 'saved');
    assert.equal(reader.savedPath, '');
    assert.deepEqual([log.fits.length, log.guards.length, log.notices.length], before);
    assert.deepEqual(log.located, []);
    assert.deepEqual(log.quotes, []);
  }
}

await verify(logic);
if (process.argv.includes('--self-test')) {
  const mutations = [
    ['!this.editable() ||', ''],
    ['this.editorText = this.draft.value(item);', 'this.editorText = item.value;'],
    ['if (commit) {', 'if (true) {'],
    ['if (this.error) { return; }', ''],
    ['this.view.protect(this.editCount > 0, false);', 'this.view.protect(false, false);'],
    ["if (!this.editCount && this.phase === 'ready'", "if (this.phase === 'ready'"],
    ['!this.editCount || this.uncertain ||', '!this.editCount ||'],
    ["this.phase !== 'ready' && this.phase !== 'empty'", "this.phase !== 'saving' && this.phase !== 'ready' && this.phase !== 'empty'"],
    ['view.protect(true, true);', 'view.protect(true, false);'],
    ['view.save(version, changes)', "view.save('', changes)"],
    ["let saved = ':unknown';", "let saved = '';"],
    ['this.view !== view || !view.current() || this.ticket !== token', '!view.current() || this.ticket !== token'],
    ['this.view !== view || !view.current() || this.ticket !== token', 'this.view !== view || this.ticket !== token'],
    ['this.view !== view || !view.current() || this.ticket !== token', 'this.view !== view || !view.current()'],
    ["if (saved === ':stale')", "if (false)"],
    ['this.savedPath = saved;', ''],
    ['needsMask(this.savedPath) ||', ''],
    ['this.view.insert(this.savedPath)', 'this.view.insert(this.view.target.path)'],
    ['if (this.editCount) { return; }', ''],
    ['if (!this.editCount) { this.reload(); return; }', 'if (true) { this.reload(); return; }'],
    ['this.draft?.clear();', ''],
    ["this.draft?.clear();\n    this.editCount = 0;", 'this.editCount = 0;'],
    ['this.uncertain || !this.view.current()', '!this.view.current()'],
    ["this.live && this.view.current() && this.phase === 'saved'", "this.view.current() && this.phase === 'saved'"],
    ["this.live && this.view.current() && this.phase === 'saved'", "this.live && this.phase === 'saved'"],
    ["this.live && this.view.current() && this.phase === 'saved'", 'this.live && this.view.current()']
  ];
  for (const [before, after] of mutations) {
    const mutated = logic.replace(before, after);
    assert.notEqual(mutated, logic, '变异失效 ' + before);
    await assert.rejects(verify(mutated), assert.AssertionError, '未检出回归 ' + before);
  }
  console.log('PASS Office 编辑器自检，全部 ' + mutations.length + ' 项变异均已检出');
} else {
  console.log('PASS Office 编辑器只读保护、跨页撤销、引用隔离、另存结果和失效回调');
}
