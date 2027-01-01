#!/usr/bin/env node
/** 回放真实 Markdown 解析与 Text 选择菜单，不碰剪贴板、草稿或发送接口。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const markdown = read('appstate/src/main/ets/model/Markdown.ets');
const source = read('phone/src/main/ets/mobile/MarkdownView.ets');
const kinds = markdown.match(/export enum MdBlockKind \{([^}]+)\}/)[1];
const MdBlockKind = Object.fromEntries([...kinds.matchAll(/(\w+) = '([^']+)'/g)].map(m => [m[1], m[2]]));
const parser = markdown.slice(markdown.indexOf('function span(')).replaceAll('export ', '');
const parse = runInNewContext(stripTypeScriptTypes(parser) + '\nparseMarkdown', { MdBlockKind });

class MenuId {
  static of(key) { return new MenuId(key); }
  static COPY = MenuId.of('copy');
  constructor(key) { this.key = key; }
  equals(item) { return item.key === this.key; }
}
const items = [
  { id: MenuId.of('selectAll'), content: '全选' },
  { id: MenuId.of('copy'), content: '复制' },
  { id: MenuId.of('translate'), content: '翻译' }
];
const system = items.map(item => item.content);

function verify(view) {
  assert.match(view, /@Prop quoteEnabled: boolean = false/);
  const selection = view.slice(view.indexOf('const SYSTEM_TEXT_MENU:'), view.indexOf('export function copyMobileText'));
  const menu = view.match(/^  private quoteMenu\([\s\S]*?^  \}/m)?.[0];
  assert.ok(selection && menu);
  assert.doesNotMatch(selection + menu, /sendPrompt|sendDraft|copyText|openLink|pasteboard|openFile/);
  const factory = runInNewContext(stripTypeScriptTypes(selection + '\nnew class {\n' + menu + '\n}'),
    { MdBlockKind, TextMenuItemId: MenuId, $r: key => key });
  const quoted = [];
  const emit = text => quoted.push(text);
  Object.assign(factory, { quoteEnabled: true, onQuote: emit, streaming: false });
  const block = parse('甲 **加粗** [链接](https://example.test) \x60code\x60 乙')[0];
  const options = factory.quoteMenu(block);
  const shown = options.onCreateMenu(items);
  const labels = menuItems => Array.from(menuItems, item => item.content);
  const withQuote = ['全选', '复制', 'app.string.chat_quote', '翻译'];
  assert.deepEqual(labels(shown), withQuote);
  assert.deepEqual(labels(options.onPrepareMenu(shown)), withQuote, '调整选区后只显示一项引用');
  assert.deepEqual(labels(items), system, '不修改系统菜单入参');
  assert.deepEqual(labels(options.onCreateMenu([items[0]])), ['全选'], '不能绕开系统禁用复制的限制');
  const quote = shown[2];
  for (const item of items) assert.equal(options.onMenuItemClick(item, { start: 0, end: 1 }), false);
  assert.deepEqual(quoted, []);
  assert.equal(options.onMenuItemClick(quote, { start: 2, end: 12 }), true);
  assert.deepEqual(quoted.splice(0), ['加粗 链接 code'], '仅引用屏幕上的片段，不带标记或隐藏链接');
  const select = (raw, start, end) => {
    factory.quoteMenu(parse(raw)[0]).onMenuItemClick(quote, { start, end });
    return quoted.splice(0);
  };
  assert.deepEqual(select('甲🌿乙', 3, 1), ['🌿']);
  assert.deepEqual(select('甲🌿乙', 1, 2), []);
  assert.deepEqual(select('\\*字面\\*', 0, 4), ['*字面*']);
  assert.deepEqual(select('1. 第一行', 1, 3), ['一行']);
  assert.deepEqual(select('> 甲\n> 乙', 0, 3), ['甲\n乙']);
  assert.deepEqual(select('~~~js\n  a\n  b\n~~~', 0, 7), ['  a\n  b']);
  assert.deepEqual(select('~~~js\nabc', 0, 5), ['abc'], '未闭合代码光标不是正文');
  assert.deepEqual(select('~~~js\nabc', 3, 5), []);
  for (const [start, end] of [[0, 0], [1, 2], [-1, 1], [1, 12], [1.5, 2], [0, undefined], [undefined, 2]]) {
    assert.deepEqual(select('A B', start, end), [], '无效或纯空白选区不回填');
  }
  for (const patch of [{ quoteEnabled: false }, { streaming: true }, { onQuote: undefined }]) {
    Object.assign(factory, { quoteEnabled: true, streaming: false, onQuote: emit }, patch);
    assert.deepEqual(labels(factory.quoteMenu(block).onCreateMenu(items)), system);
    assert.deepEqual(labels(options.onPrepareMenu(shown)), system);
    options.onMenuItemClick(quote, { start: 0, end: 1 });
    assert.deepEqual(quoted, [], '菜单已打开后状态改变不能继续回填');
  }
}

const user = read('phone/src/main/ets/mobile/MobileQuotedMessage.ets');
function testUser(code) {
  const body = code.slice(code.indexOf('interface QuoteRun'),code.indexOf('@Component')).replaceAll('export ','');
  const {messageQuoteRuns,hasMessageQuote,importSuffixStart} = runInNewContext(stripTypeScriptTypes(body)+'\n({messageQuoteRuns,hasMessageQuote,importSuffixStart})');
  const receipt=(i,name)=>'attachment '+i+' at ./'+name+'.';
  const files=[{kind:'file',name:'first.DOC'},{kind:'file',name:'second.ppt'}];
  const name='DSHM-d26b817b-102d-4b24-8081-123456789abc.';
  const tail=receipt(1,name+'doc')+'\n'+receipt(2,name+'ppt');
  assert.equal(importSuffixStart('body\n'+tail,files,receipt),4);
  assert.equal(importSuffixStart(tail,files,receipt),0);
  for(const raw of [tail+'!', tail+'\nkeep this', receipt(2,name+'doc'), receipt(1,name+'ppt'), receipt(1,'DSHM-bad.doc')]) {
    assert.equal(importSuffixStart(raw,files,receipt),raw.length);
  }
  const parts = text => Array.from(messageQuoteRuns(text),r=>[r.quote,r.text]);
  assert.equal(hasMessageQuote('x > 3\n    > code'),false);
  assert.equal(hasMessageQuote('  > Hi'),true);
  assert.deepEqual(parts('a > b\n> \n    > code'),[[false,'a > b\n> \n    > code']]);
  assert.deepEqual(parts('one\r\n\r\n   > 01\r\n>\t02\r\n\r\ntwo\n> > nested'),
    [[false,'one'],[true,'01\n02'],[false,'two'],[true,'> nested']]);
  assert.deepEqual(parts('> **x**\n>\n> [text](link)\n\nreply'),
    [[true,'**x**\n\n[text](link)'],[false,'reply']]);
  assert.deepEqual(parts('> alpha\n\n> beta'),[[true,'alpha'],[true,'beta']]);
  const location = '[文档引用] /local/work/Book.xlsx#xlsx:Stats:B2';
  assert.deepEqual(parts(location+'\n> 123\n\nnext'),[[true,location+'\n123'],[false,'next']]);
  const many = parts('> line\n\n'.repeat(1000)+'final');
  assert.ok(many.length<=98 && many.at(-1)[1].endsWith('final'));
}
testUser(user);
verify(source);
if (process.argv.includes('--self-test')) {
  assert.throws(()=>testUser(user.replaceAll('{0,3}', '{0,4}')),assert.AssertionError);
  for (const [from, to] of [
    ['span.text.substring(', 'block.text.substring('],
    ['if (!item.id.equals(quoteId)) { return false; }', 'if (!item.id.equals(quoteId)) { return true; }'],
    ['copy >= 0', 'true'],
    ['start === end', 'start !== end'],
    ['this.quoteEnabled && !this.streaming', 'this.quoteEnabled'],
    ['selected.trim()', 'selected']
  ]) {
    const mutant = source.replaceAll(from, to);
    assert.ok(mutant !== source);
    assert.throws(() => verify(mutant), assert.AssertionError, from);
  }
}
console.log('PASS Markdown 引用：系统菜单保留、真实显示区间、富文本跨片段、代码与流式保护');
