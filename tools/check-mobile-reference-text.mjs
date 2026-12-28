#!/usr/bin/env node
/**
 * 门禁：手机端用户气泡 @会话标签展示组件（MobileReferenceText）。
 * 覆盖：
 *   ① 纯函数按 WebUI 最长标签匹配，保留标点、换行、相邻多次提及与原文拼接；
 *   ② 空标签/超长/超量/越界与复杂度预算，超限时原样降级为普通文本；
 *   ③ 静态核对组件参数、明暗样式、系统背景圆角、复制语义及无交互/无标识/无外链；
 *   ④ 与 .52 user-text / conversation-nodes 结构化来源语义对齐；
 *   ⑤ --self-test 内存变异确保检查能发现回退。
 * 用法：node tools/check-mobile-reference-text.mjs [--self-test]
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TARGET = 'phone/src/main/ets/mobile/MobileReferenceText.ets';
const UPSTREAM = 'dist/core/work/dsh-core-0.3.0-rc.5+dshm.52/node_modules/@deepseek-ai';
const read = path => readFileSync(ROOT + '/' + path, 'utf8').replace(/\r/g, '');
const plain = value => JSON.parse(JSON.stringify(value));

function compile(source) {
  const at = source.indexOf('@Component');
  assert.ok(at > 0, '缺少 @Component 组件段');
  const prefix = source.slice(0, at).replace(/^export /gm, '');
  const js = stripTypeScriptTypes(prefix);
  return runInNewContext(
    js + '\n;({ normalizeReferenceLabels, splitMobileReferenceText, mobileReferenceRunKey })', {});
}

function concatOf(runs) {
  return runs.map(run => run.text).join('');
}

function isCanonical(runs) {
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    if (typeof run.text !== 'string' || run.text.length === 0 || typeof run.reference !== 'boolean') return false;
    if (i > 0 && !runs[i - 1].reference && !run.reference) return false;
  }
  return true;
}

function checkSplit(api, text, labels) {
  const runs = plain(api.splitMobileReferenceText(text, labels));
  assert.equal(concatOf(runs), text, '片段拼接必须逐字还原原文');
  assert.ok(isCanonical(runs), '片段必须非空且相邻普通片段应合并');
  return runs;
}

function refsOf(runs) {
  return runs.filter(run => run.reference).map(run => run.text);
}

function verify(source = read(TARGET)) {
  // 1) 组件契约与视觉/交互约束（静态）。
  assert.match(source, /@Component\s+export struct MobileReferenceText\s*\{/);
  assert.match(source, /@Prop text: string = '';/);
  assert.match(source, /@Prop labels: string\[\] = \[\];/);
  assert.match(source, /@Prop family: string = '';/);
  assert.match(source, /@Prop bodySize: number = 15;/);
  assert.match(source, /@Prop dark: boolean = false;/);
  assert.ok((source.match(/Span\(run\.text\)/g) || []).length >= 2, '需区分普通与引用 Span');
  assert.match(source, /\.fontWeight\(FontWeight\.Medium\)/);
  assert.match(source, /\.textBackgroundStyle\(\{\s*color:\s*this\.referenceBackground\(\),\s*radius:\s*6\s*\}\)/);
  assert.match(source, /\.fontFamily\(this\.family\)/);
  assert.match(source, /\.fontSize\(this\.bodySize\)/);
  assert.match(source, /\.lineHeight\(this\.bodySize \+ 7\)/);
  assert.match(source, /\.copyOption\(CopyOptions\.LocalDevice\)/);
  for (const color of ["'#F2F2F2'", "'#1E2025'", "'#A8C7FF'", "'#1E46BE'", "'#39445C'", "'#DCE6FA'"]) {
    assert.ok(source.includes(color), '缺少明暗模式颜色 ' + color);
  }
  assert.equal(/onClick|onTouch|onHover|gesture|focusable|router|openLink|sessionId|dsh-session:|https?:\/\//.test(source), false,
    '组件必须非交互且不得读取标识或外部链接');
  assert.equal(/\bany\b|\bunknown\b|\bas\s+[A-Za-z{\[]/.test(source), false, '必须遵守 ArkTS 严格子集');
  // 2) 结构性边界与预算（静态锚点）。
  assert.match(source, /if \(end > text\.length\) \{/);
  assert.match(source, /probes < MAX_REFERENCE_PROBES && matches < MAX_REFERENCE_MATCHES/);
  assert.match(source, /i < MAX_REFERENCE_LABEL_SCAN && out\.length < MAX_REFERENCE_LABELS/);
  assert.match(source, /raw\.length > MAX_REFERENCE_LABEL_LENGTH/);
  assert.match(source, /total \+ raw\.length > MAX_REFERENCE_LABEL_TOTAL/);
  // 3) .52 上游结构化来源与最长标签语义对齐（只读）。
  const rule = read(UPSTREAM + '/dsh-client-ui-conversation/src/client/user-text/session-reference-rule.ts');
  assert.ok(rule.includes("labels = context.read('sessionLabels')"));
  assert.ok(rule.includes('if (label.length === 0 || !text.startsWith(label, start + 1)) continue'));
  assert.ok(rule.includes('const end = start + label.length + 1'));
  assert.ok(rule.includes('if (best === undefined || end > best.end) best ='));
  const message = read(UPSTREAM + '/dsh-client-ui-chat/src/client/conversation-nodes/message.ts');
  assert.ok(message.includes('if (event.data.source.kind !== \'user\') {'));
  const projection = read(UPSTREAM + '/dsh-client-ui-chat/src/client/conversation-nodes/event-projection.ts');
  assert.ok(projection.includes('export function sessionRecallLabels(source: unknown): string[]'));
  assert.ok(projection.includes("if (record === null || readString(record, 'kind') !== 'session-reference') return []"));
  assert.ok(projection.includes("return collect(record, 'references', 'label')"));
  const builder = read(UPSTREAM + '/dsh-client-ui-chat/src/client/conversation-nodes/chat-snapshot-builder.ts');
  assert.ok(builder.includes('function followingRecall(node: ChatConversationViewNode)'));
  assert.ok(builder.includes('messageSeq: candidate.data.seq - 1'));
  assert.ok(builder.includes("if (candidate.kind !== 'context') return undefined"));
  assert.ok(builder.includes('candidate.kind !== \'user\' && candidate.kind !== \'steering\''));
  assert.ok(builder.includes('candidate.data.referenceLabels ?? EMPTY_KEYS'));

  // 4) 纯函数行为：最长匹配、标点、换行、相邻与复制语义。
  const api = compile(source);
  assert.deepEqual(plain(api.splitMobileReferenceText('', ['A'])), []);
  assert.deepEqual(plain(api.splitMobileReferenceText('plain', [])), [{ text: 'plain', reference: false }]);
  assert.deepEqual(plain(api.splitMobileReferenceText('plain', null)), [{ text: 'plain', reference: false }]);
  assert.deepEqual(plain(api.splitMobileReferenceText('plain', undefined)), [{ text: 'plain', reference: false }]);

  // 真机事件 26/27：唯一已验证标签整段高亮。
  const fixture = '@Copperkite Harbor Shipping Code Reply';
  const fixtureRuns = checkSplit(api, fixture, ['Copperkite Harbor Shipping Code Reply']);
  assert.deepEqual(plain(fixtureRuns), [{ text: fixture, reference: true }]);

  const longText = '@Alpha Beta Gamma, @Alpha Beta and @Alpha Gamma!\n@Alpha Beta Gamma@Alpha@Alpha Gamma.';
  const longRuns = checkSplit(api, longText, ['Alpha', 'Alpha Beta', 'Alpha Beta Gamma', 'Alpha Gamma']);
  assert.deepEqual(plain(refsOf(longRuns)),
    ['@Alpha Beta Gamma', '@Alpha Beta', '@Alpha Gamma', '@Alpha Beta Gamma', '@Alpha', '@Alpha Gamma']);
  assert.deepEqual(plain(longRuns.filter(run => !run.reference).map(run => run.text)),
    [', ', ' and ', '!\n', '.']);

  const tieRuns = checkSplit(api, '@Beto @Beta @Bet', ['Beta', 'Beto']);
  assert.deepEqual(plain(refsOf(tieRuns)), ['@Beto', '@Beta']);
  const dedupRuns = checkSplit(api, '@AB @A @', ['', 'A', 'A', 'AB']);
  assert.deepEqual(plain(refsOf(dedupRuns)), ['@AB', '@A']);
  assert.deepEqual(plain(dedupRuns), [
    { text: '@AB', reference: true }, { text: ' ', reference: false },
    { text: '@A', reference: true }, { text: ' @', reference: false }
  ]);
  const adjacentRuns = checkSplit(api, '@A@B@A@B', ['A', 'B']);
  assert.deepEqual(plain(adjacentRuns), [
    { text: '@A', reference: true }, { text: '@B', reference: true },
    { text: '@A', reference: true }, { text: '@B', reference: true }
  ]);
  const consecutiveRuns = checkSplit(api, '@@A @@@A @', ['A']);
  assert.deepEqual(plain(refsOf(consecutiveRuns)), ['@A', '@A']);
  const unicodeRuns = checkSplit(api, '看@会话😀名称和@会话。', ['会话', '会话😀名称']);
  assert.deepEqual(plain(refsOf(unicodeRuns)), ['@会话😀名称', '@会话']);
  const mailRuns = checkSplit(api, 'email@A.com', ['A']);
  assert.deepEqual(plain(mailRuns), [
    { text: 'email', reference: false }, { text: '@A', reference: true }, { text: '.com', reference: false }
  ]);

  // 5) 防越界：末尾 @、剩余不足、边界长度与超长过滤。
  assert.deepEqual(plain(checkSplit(api, '@', ['A'])), [{ text: '@', reference: false }]);
  assert.deepEqual(plain(checkSplit(api, 'x@', ['A'])), [{ text: 'x@', reference: false }]);
  assert.deepEqual(plain(checkSplit(api, '@A', ['A'])), [{ text: '@A', reference: true }]);
  assert.deepEqual(plain(checkSplit(api, '@AB', ['A'])), [
    { text: '@A', reference: true }, { text: 'B', reference: false }
  ]);
  const len256 = 'a'.repeat(256);
  assert.deepEqual(plain(checkSplit(api, '@' + len256, [len256])), [{ text: '@' + len256, reference: true }]);
  const len257 = 'a'.repeat(257);
  assert.deepEqual(plain(checkSplit(api, '@' + len257, [len257])), [{ text: '@' + len257, reference: false }]);
  const normalized = plain(api.normalizeReferenceLabels(['', 'A', 'A', len257, 'AB']));
  assert.deepEqual(normalized, ['AB', 'A']);

  // 6) 防复杂度：标签数量/扫描/总长上限、匹配与探测预算、键区分度。
  const many = Array.from({ length: 100 }, (_, i) => 'L' + i);
  assert.equal(api.normalizeReferenceLabels(many).length, 64);
  const lateLabels = Array.from({ length: 300 }, () => '').concat(['Late']);
  assert.deepEqual(plain(api.normalizeReferenceLabels(lateLabels)), []);
  const heavy = Array.from({ length: 64 }, () => 'b'.repeat(100));
  const heavyNorm = plain(api.normalizeReferenceLabels(heavy));
  assert.ok(heavyNorm.length <= 40 && heavyNorm.reduce((sum, label) => sum + label.length, 0) <= 4096);

  const repeated = '@A'.repeat(1000);
  const cappedRuns = checkSplit(api, repeated, ['A']);
  assert.equal(refsOf(cappedRuns).length, 256);
  assert.equal(cappedRuns.length, 257);
  assert.deepEqual(plain(cappedRuns[256]), { text: '@A'.repeat(744), reference: false });

  const probeText = '@'.repeat(2048) + '@A';
  const probeRuns = checkSplit(api, probeText, ['A']);
  assert.deepEqual(plain(probeRuns), [{ text: probeText, reference: false }]);

  const badLong = '@' + 'z'.repeat(200000);
  const badRuns = checkSplit(api, badLong, heavy);
  assert.deepEqual(plain(badRuns), [{ text: badLong, reference: false }]);

  assert.notEqual(api.mobileReferenceRunKey({ text: 'ab', reference: false }, 0),
    api.mobileReferenceRunKey({ text: 'ac', reference: false }, 0));
  assert.match(api.mobileReferenceRunKey({ text: 'ab', reference: true }, 3), /^3:1:2:\d+$/);
}

verify();

if (process.argv.includes('--self-test')) {
  const MUTANTS = [
    ['最长标签排序失效', 'while (j >= 0 && out[j].length < key.length) {',
      'while (j >= 0 && out[j].length > key.length) {'],
    ['空标签未过滤', 'if (raw.length === 0 || raw.length > MAX_REFERENCE_LABEL_LENGTH) {',
      'if (raw.length > MAX_REFERENCE_LABEL_LENGTH) {'],
    ['越界检查缺失', 'if (end > text.length) {', 'if (false) {'],
    ['尾段普通文本丢失', 'if (cursor < text.length) {', 'if (false) {'],
    ['匹配与探测预算失效', 'while (search < text.length && probes < MAX_REFERENCE_PROBES && matches < MAX_REFERENCE_MATCHES) {',
      'while (search < text.length) {'],
    ['探测预算单独失效', 'probes < MAX_REFERENCE_PROBES && ', ''],
    ['标签扫描上限失效', 'i < labels.length && i < MAX_REFERENCE_LABEL_SCAN && out.length < MAX_REFERENCE_LABELS;',
      'i < labels.length && out.length < MAX_REFERENCE_LABELS;'],
    ['明暗正文颜色漂移', "return this.dark ? '#F2F2F2' : '#1E2025';",
      "return this.dark ? '#FFFFFF' : '#1E2025';"],
    ['复制语义缺失', '    .copyOption(CopyOptions.LocalDevice)\n', ''],
    ['系统背景圆角缺失', '            .textBackgroundStyle({ color: this.referenceBackground(), radius: 6 })\n', ''],
    ['加入交互点击', '    .copyOption(CopyOptions.LocalDevice)',
      '    .copyOption(CopyOptions.LocalDevice)\n    .onClick((): void => {})'],
    ['标签未做 WebUI 最长排序', 'for (let i: number = 1; i < out.length; i++) {', 'for (let i: number = 1; i < 0; i++) {']
  ];
  const base = read(TARGET);
  for (const [name, from, to] of MUTANTS) {
    assert.ok(base.includes(from), '自测变异锚点缺失：' + name);
    const mutated = base.replace(from, to);
    assert.notEqual(mutated, base, '自测变异未生效：' + name);
    assert.throws(() => verify(mutated), '自测变异应被检查发现：' + name);
  }
}

console.log(`PASS 手机 @会话标签：最长匹配、原文/复制保真、越界与复杂度预算、明暗样式与 .52 结构化来源对齐${process.argv.includes('--self-test') ? '（含自测变异）' : ''}`);