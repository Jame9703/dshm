#!/usr/bin/env node
/**
 * 门禁：原生 ↔ 随包 WebUI 草稿交接保全（差异清单 #2）。
 *
 * 真源：entry/src/main/ets/desktop/DesktopWorkspaceHandoff.ets、
 * DesktopDraftReferences.ets、DesktopDraftSendCoordinator.ets 与两个页面接线。
 * 覆盖：
 *   ① 原生草稿 → WebUI 持久草稿（引用/引用块/行首命令/技能纯文本/不可映射计数）；
 *   ② WebUI 草稿 → 原生引用范围（严格校验、畸形/重叠/越界计入 unportable）；
 *   ③ 原生已有引用合并（保留技能等非重叠引用）；
 *   ④ 附件与等待发送跨页暂存（编码/解码/限值与去重）；
 *   ⑤ 待发送恢复（仅空闲且已绑定目标；重复 restore 不覆盖已有意图）；
 *   ⑥ 页面接线静态断言（确认条件、park/restore 时机、WebApp 提示条件）。
 *
 * 用法：
 *   node tools/check-desktop-handoff-draft.mjs
 *   node tools/check-desktop-handoff-draft.mjs --self-test
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getArray, getBoolean, getField, getNumber, getRecord, getString } from './lib/ets-runtime.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LF = String.fromCharCode(10);
const FILES = {
  secretMask: 'entry/src/main/ets/desktop/DesktopSecretMask.ets',
  quotes: 'entry/src/main/ets/desktop/DesktopMessageQuotes.ets',
  references: 'entry/src/main/ets/desktop/DesktopDraftReferences.ets',
  coordinator: 'entry/src/main/ets/desktop/DesktopDraftSendCoordinator.ets',
  handoff: 'entry/src/main/ets/desktop/DesktopWorkspaceHandoff.ets',
  workspace: 'entry/src/main/ets/pages/DesktopWorkspace.ets',
  webapp: 'entry/src/main/ets/pages/WebApp.ets',
};

function loadSources() {
  const sources = {};
  for (const [key, rel] of Object.entries(FILES)) {
    sources[key] = readFileSync(join(ROOT, rel), 'utf8').replaceAll(String.fromCharCode(13) + LF, LF);
  }
  return sources;
}

function squash(text) {
  return text.replaceAll(' ', '').replaceAll(String.fromCharCode(9), '').replaceAll(String.fromCharCode(13), '')
    .replaceAll(LF, '');
}

function sliceBetween(source, startText, endText) {
  const start = source.indexOf(startText);
  assert.ok(start >= 0, 'missing anchor: ' + startText);
  const end = source.indexOf(endText, start + startText.length);
  assert.ok(end > start, 'missing end anchor: ' + endText);
  return source.slice(start, end);
}

function stripModule(source) {
  const lines = source.split(LF);
  const kept = [];
  let skipping = false;
  for (const line of lines) {
    if (!skipping && line.startsWith('import ')) {
      if (line.trimEnd().endsWith(';')) { continue; }
      skipping = true;
      continue;
    }
    if (skipping) {
      if (line.includes(';')) { skipping = false; }
      continue;
    }
    kept.push(line.startsWith('export ') ? line.slice('export '.length) : line);
  }
  return kept.join(LF);
}

function compile(source, params, args, names, transform = false) {
  let code = stripModule(source);
  code = transform ? stripTypeScriptTypes(code, { mode: 'transform' }) : stripTypeScriptTypes(code);
  const factory = new Function(...params, code + LF + 'return { ' + names.join(', ') + ' };');
  return factory(...args);
}

function parseJsonMock(raw) {
  if (typeof raw !== 'string') { return undefined; }
  try { return JSON.parse(raw); } catch (_) { return undefined; }
}

function buildRuntime(sources) {
  const secret = compile(sources.secretMask, [], [], ['desktopSecretRanges']);
  const quotes = compile(sources.quotes, ['desktopSecretRanges'], [secret.desktopSecretRanges],
    ['desktopQuoteWire', 'desktopQuoteLabel', 'desktopMessageQuotes']);
  const refs = compile(sources.references,
    ['desktopMessageQuotes', 'desktopQuoteLabel', 'desktopQuoteWire'],
    [quotes.desktopMessageQuotes, quotes.desktopQuoteLabel, quotes.desktopQuoteWire],
    ['EMPTY_DESKTOP_DRAFT', 'desktopNormalizeDraftCommand', 'desktopDraftLeadingCommand', 'mergeDesktopDraftReferences']);
  const coord = compile(sources.coordinator, [], [],
    ['DesktopDraftSendCoordinator', 'DesktopDraftSendPhase', 'DesktopDraftSendDecision', 'DESKTOP_DRAFT_SEND_WAITING'], true);
  const handoff = compile(sources.handoff,
    ['getArray', 'getBoolean', 'getField', 'getNumber', 'getRecord', 'getString', 'parseJson',
      'desktopPluginSectionId', 'PLUGIN_SECTION_ID_PREFIX', 'registeredDesktopPluginSection', 'validDesktopPluginSectionId',
      'desktopNormalizeDraftCommand', 'desktopQuoteLabel', 'desktopQuoteWire'],
    [getArray, getBoolean, getField, getNumber, getRecord, getString, parseJsonMock,
      (value) => typeof value === 'string' && value.startsWith('plugin-section:') ? value.slice('plugin-section:'.length) : '',
      'plugin-section:',
      () => false,
      (id) => typeof id === 'string' && id.length > 0 && id.length <= 120 && !id.startsWith('plugin-section:'),
      refs.desktopNormalizeDraftCommand, quotes.desktopQuoteLabel, quotes.desktopQuoteWire],
    ['HANDOFF_DRAFT_LIMIT', 'buildDesktopHandoffWebDraft', 'readDesktopHandoffDraftTransfer',
      'encodeDesktopHandoffPark', 'readDesktopHandoffPark', 'readDesktopWebDestination',
      'readDesktopNativeDestination', 'readDesktopWebContext', 'buildDesktopConversationDraftScript']);
  return { quotes, refs, coord, handoff };
}

function mentionSpan(text, token, kind, label) {
  const start = text.indexOf(token);
  assert.ok(start >= 0, 'synthetic text missing token: ' + token);
  return { start, end: start + token.length, kind, label };
}

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem(key) { return map.has(key) ? map.get(key) : null; },
    setItem(key, value) { map.set(key, String(value)); }
  };
}

function runScript(script, storage) {
  return new Function('localStorage', 'return ' + script)(storage);
}

function verifyWebDraft(sources) {
  const { handoff } = buildRuntime(sources);
  const text = 'see @src/a.ts and @"my file.ts" and @dir/ and @[Sess](dsh-session:abc_123) end';
  const refs = [
    mentionSpan(text, '@src/a.ts', 'file', 'a.ts'),
    mentionSpan(text, '@"my file.ts"', 'file', 'my file.ts'),
    mentionSpan(text, '@dir/', 'directory', 'dir'),
    mentionSpan(text, '@[Sess](dsh-session:abc_123)', 'session', 'Sess')
  ];
  const built = handoff.buildDesktopHandoffWebDraft(text, refs);
  assert.equal(built.unportable, 0);
  assert.deepEqual(built.snapshot.references, [
    { source: 'reference', ref: '@src/a.ts', offset: refs[0].start, length: 9, label: 'a.ts', appearance: 'file', clipboardText: '@src/a.ts' },
    { source: 'reference', ref: '@"my file.ts"', offset: refs[1].start, length: 13, label: 'my file.ts', appearance: 'file', clipboardText: '@"my file.ts"' },
    { source: 'reference', ref: '@dir/', offset: refs[2].start, length: 5, label: 'dir', appearance: 'folder', clipboardText: '@dir/' },
    { source: 'reference', ref: '@[Sess](dsh-session:abc_123)', offset: refs[3].start, length: 28, label: 'Sess', appearance: 'session', clipboardText: '@[Sess](dsh-session:abc_123)' }
  ]);
  assert.equal(built.snapshot.quotes, undefined);
  assert.equal(built.snapshot.command, undefined);

  const control = String.fromCharCode(1);
  const invalidMentions = [
    ['x@src/a.ts', '@src/a.ts', 'file', 'a.ts'],
    ['@src/a.ts,', '@src/a.ts,', 'file', 'a.ts'],
    ['@src', '@src', 'directory', 'src'],
    ['@src/', '@src/', 'file', 'src'],
    ['@"a"b"', '@"a"b"', 'file', 'a'],
    ['@a' + control + 'b', '@a' + control + 'b', 'file', 'a'],
    ['@weird', '@weird', 'weird', 'weird']
  ];
  for (const [caseText, token, kind, label] of invalidMentions) {
    const caseBuilt = handoff.buildDesktopHandoffWebDraft(caseText, [mentionSpan(caseText, token, kind, label)]);
    assert.equal(caseBuilt.unportable, 1, 'invalid mention must be unportable: ' + token);
    assert.equal(caseBuilt.snapshot.references.length, 0, 'invalid mention must not be written: ' + token);
  }
  for (const badSession of ['@[Bad](dsh-session:)', '@[Bad](dsh-session:abc def)']) {
    const caseBuilt = handoff.buildDesktopHandoffWebDraft('see ' + badSession, [mentionSpan('see ' + badSession, badSession, 'session', 'Bad')]);
    assert.equal(caseBuilt.unportable, 1, 'malformed session mention must be unportable: ' + badSession);
    assert.equal(caseBuilt.snapshot.references.length, 0);
  }

  const quoteWire = quotesDesktopWire(sources, 'hello' + LF + 'world');
  const textD = '/help ' + quoteWire + ' /skill rest';
  const skillStart = textD.indexOf('/skill');
  const refsD = [
    { start: 0, end: 5, kind: 'command', label: '/help' },
    { start: 6, end: 6 + quoteWire.length, kind: 'quote', label: 'ignored' },
    { start: skillStart, end: skillStart + 6, kind: 'skill', label: '/skill' }
  ];
  const builtD = handoff.buildDesktopHandoffWebDraft(textD, refsD);
  assert.equal(builtD.unportable, 0);
  assert.deepEqual(builtD.snapshot.references, []);
  assert.deepEqual(builtD.snapshot.quotes, [{ offset: 6, length: quoteWire.length, text: 'hello' + LF + 'world' }]);
  assert.deepEqual(builtD.snapshot.command, { token: '/help' });
  assert.equal(builtD.snapshot.text, textD);

  const badQuote = handoff.buildDesktopHandoffWebDraft('>bad', [{ start: 0, end: 4, kind: 'quote', label: 'q' }]);
  assert.equal(badQuote.unportable, 1);
  assert.equal(badQuote.snapshot.quotes, undefined);

  const overlap = handoff.buildDesktopHandoffWebDraft('@a.ts @b.ts', [
    { start: 0, end: 5, kind: 'file', label: 'a.ts' },
    { start: 2, end: 7, kind: 'file', label: 'b.ts' }
  ]);
  assert.equal(overlap.unportable, 1);
  assert.equal(overlap.snapshot.references.length, 1);
  assert.equal(overlap.snapshot.references[0].ref, '@a.ts');

  const skipped = handoff.buildDesktopHandoffWebDraft('/foo rest', [{ start: 0, end: 4, kind: 'skill', label: '/foo' }]);
  assert.equal(skipped.unportable, 0, 'skill reference stays plain text in WebUI');
  assert.deepEqual(skipped.snapshot.references, []);

  const empty = handoff.buildDesktopHandoffWebDraft('', [{ start: 0, end: 1, kind: 'file', label: 'a' }]);
  assert.equal(empty.unportable, 1);
  const longText = 'a'.repeat(handoff.HANDOFF_DRAFT_LIMIT + 1);
  const long = handoff.buildDesktopHandoffWebDraft(longText, [{ start: 0, end: 1, kind: 'file', label: 'a' }]);
  assert.equal(long.snapshot.text, longText);
  assert.equal(long.unportable, 1);
}

function quotesDesktopWire(sources, text) {
  const { quotes } = buildRuntime(sources);
  return quotes.desktopQuoteWire(text);
}

function verifyTransfer(sources) {
  const { handoff, quotes } = buildRuntime(sources);
  const wire = quotes.desktopQuoteWire('quote line' + LF + 'second');
  const head = '/help see @src/a.ts and @"my file.ts" and @dir/ and @[Sess](dsh-session:abc_123) ';
  const text = head + wire;
  const refs = [
    { start: 0, end: 5, kind: 'command', label: '/help' },
    mentionSpan(text, '@src/a.ts', 'file', 'a.ts'),
    mentionSpan(text, '@"my file.ts"', 'file', 'my file.ts'),
    mentionSpan(text, '@dir/', 'directory', 'dir'),
    mentionSpan(text, '@[Sess](dsh-session:abc_123)', 'session', 'Sess'),
    { start: text.indexOf(wire), end: text.indexOf(wire) + wire.length, kind: 'quote', label: 'q' }
  ];
  const built = handoff.buildDesktopHandoffWebDraft(text, refs);
  assert.equal(built.unportable, 0);
  const transfer = handoff.readDesktopHandoffDraftTransfer(text, built.snapshot.references, built.snapshot.quotes, built.snapshot.command);
  assert.equal(transfer.unportable, 0);
  assert.equal(transfer.references.length, 6);
  assert.deepEqual(transfer.references.map((r) => r.kind), ['command', 'file', 'file', 'directory', 'session', 'quote']);
  assert.deepEqual(transfer.references[0], { start: 0, end: 5, kind: 'command', label: '/help' });
  assert.deepEqual(transfer.references[1], { start: refs[1].start, end: refs[1].end, kind: 'file', label: 'a.ts' });
  assert.deepEqual(transfer.references[4], { start: refs[4].start, end: refs[4].end, kind: 'session', label: 'Sess' });
  assert.deepEqual(transfer.references[5], { start: refs[5].start, end: refs[5].end, kind: 'quote', label: quotes.desktopQuoteLabel('quote line' + LF + 'second') });

  const validRef = { source: 'reference', ref: '@a.ts', offset: 4, length: 5, label: 'a.ts', appearance: 'file', clipboardText: '@a.ts' };
  const checkTamper = (patch, caseText = 'see @a.ts') => {
    const result = handoff.readDesktopHandoffDraftTransfer(caseText, [{ ...validRef, ...patch }], undefined, undefined);
    assert.equal(result.unportable, 1, 'tampered reference must be unportable: ' + JSON.stringify(patch));
    assert.equal(result.references.length, 0, 'tampered reference must not enter the native draft: ' + JSON.stringify(patch));
  };
  checkTamper({ ref: '@b.ts' });
  checkTamper({ clipboardText: '@b.ts' });
  checkTamper({ length: 6 });
  checkTamper({ appearance: 'folder' });
  checkTamper({ appearance: 'session' });
  checkTamper({ source: 'mention' });
  checkTamper({ invalid: true });
  checkTamper({ offset: 3 });
  checkTamper({ offset: 3 }, 'see@a.ts');
  checkTamper({ offset: 99 });
  checkTamper({ label: 'x'.repeat(4097) });

  const direct = { source: 'reference', ref: '@a.ts', offset: 0, length: 5, label: 'a.ts', appearance: 'file', clipboardText: '@a.ts' };
  const dup = handoff.readDesktopHandoffDraftTransfer('@a.ts', [direct, direct], undefined, undefined);
  assert.equal(dup.unportable, 1);
  assert.equal(dup.references.length, 1);

  const fallbackLabel = handoff.readDesktopHandoffDraftTransfer('see @a.ts', [{ ...validRef, label: '' }], undefined, undefined);
  assert.equal(fallbackLabel.unportable, 0);
  assert.equal(fallbackLabel.references[0].label, '@a.ts');

  assert.equal(handoff.readDesktopHandoffDraftTransfer('hello', undefined, undefined, { token: '/help' }).unportable, 1);
  assert.equal(handoff.readDesktopHandoffDraftTransfer('/help', undefined, undefined, { token: '/a b' }).unportable, 1);
  const spaced = handoff.readDesktopHandoffDraftTransfer('/help', undefined, undefined, { token: '/help   ' });
  assert.equal(spaced.unportable, 0);
  assert.deepEqual(spaced.references, [{ start: 0, end: 5, kind: 'command', label: '/help' }]);

  const quoted = handoff.readDesktopHandoffDraftTransfer('> q', undefined, [{ offset: 0, length: 3, text: 'q' }], undefined);
  assert.equal(quoted.unportable, 0);
  assert.equal(quoted.references[0].kind, 'quote');
  assert.equal(handoff.readDesktopHandoffDraftTransfer('> q', undefined, [{ offset: 0, length: 3, text: 'z' }], undefined).unportable, 1);
  assert.equal(handoff.readDesktopHandoffDraftTransfer('> q', undefined, [{ offset: 0, length: 3, text: '   ' }], undefined).unportable, 1);

  const overlapQuote = handoff.readDesktopHandoffDraftTransfer('> @a.ts',
    [{ source: 'reference', ref: '@a.ts', offset: 2, length: 5, label: 'a.ts', appearance: 'file', clipboardText: '@a.ts' }],
    [{ offset: 0, length: 7, text: '@a.ts' }], undefined);
  assert.equal(overlapQuote.unportable, 1);
  assert.equal(overlapQuote.references.length, 1);
  assert.equal(overlapQuote.references[0].kind, 'quote');

  const empty = handoff.readDesktopHandoffDraftTransfer('', [validRef, validRef], [{ offset: 0, length: 1, text: 'q' }], { token: '/x' });
  assert.equal(empty.unportable, 4);
  assert.equal(empty.references.length, 0);
  const long = handoff.readDesktopHandoffDraftTransfer('a'.repeat(handoff.HANDOFF_DRAFT_LIMIT + 1), [validRef], undefined, { token: '/x' });
  assert.equal(long.unportable, 2);
}

function verifyMerge(sources) {
  const { refs } = buildRuntime(sources);
  const existing = [
    { start: 0, end: 5, kind: 'file', label: 'a.ts' },
    { start: 10, end: 15, kind: 'skill', label: '/abc' },
    { start: 14, end: 18, kind: 'file', label: 'overlap.ts' }
  ];
  const preferred = [{ start: 15, end: 20, kind: 'file', label: 'b.ts' }];
  const merged = refs.mergeDesktopDraftReferences(preferred, existing);
  assert.deepEqual(merged.map((r) => [r.start, r.end, r.kind]), [[0, 5, 'file'], [10, 15, 'skill'], [15, 20, 'file']]);
  assert.deepEqual(refs.mergeDesktopDraftReferences([], existing), existing);
  assert.deepEqual(refs.mergeDesktopDraftReferences(preferred, []), preferred);
}

function verifyPark(sources) {
  const { handoff } = buildRuntime(sources);
  const park = {
    host: 'http://127.0.0.1:41231',
    sessionId: 'session-abc',
    attachments: [
      { receiptId: 'r1', name: 'shot.png', bytes: 1234, mediaType: 'image/png',
        picture: { id: 'p1', name: 'shot.png', bytes: 1234, image: true, width: 640, height: 480,
          reference: { uri: 'synthetic' }, draftImageSource: 'data:image/png;base64,AA' } },
      { receiptId: 'r2', name: 'doc.pdf', bytes: 99, mediaType: 'application/pdf' }
    ],
    pendingSend: {
      draft: { text: 'hello @a.ts', references: [{ start: 6, end: 11, kind: 'file', label: 'a.ts' }] },
      attachmentIds: ['r1', 'r2']
    }
  };
  const encoded = handoff.encodeDesktopHandoffPark(park);
  assert.equal(typeof encoded, 'string');
  assert.ok(encoded.length > 0, 'valid park must encode');
  const decoded = handoff.readDesktopHandoffPark(encoded);
  assert.notEqual(decoded, undefined);
  assert.equal(decoded.host, park.host);
  assert.equal(decoded.sessionId, park.sessionId);
  assert.deepEqual(decoded.attachments, park.attachments);
  assert.deepEqual(decoded.pendingSend, park.pendingSend);

  const minimal = handoff.encodeDesktopHandoffPark({ host: park.host, sessionId: park.sessionId, attachments: [] });
  assert.ok(minimal.length > 0);
  assert.deepEqual(handoff.readDesktopHandoffPark(minimal), { host: park.host, sessionId: park.sessionId, attachments: [] });

  assert.equal(handoff.encodeDesktopHandoffPark({ host: '', sessionId: 's', attachments: [] }), '');
  assert.equal(handoff.encodeDesktopHandoffPark({ host: 'http://x', sessionId: '', attachments: [] }), '');
  const tooMany = { host: park.host, sessionId: park.sessionId,
    attachments: Array.from({ length: 65 }, (_, index) => ({ receiptId: 'r' + index, name: 'f', bytes: 1, mediaType: 'text/plain' })) };
  assert.equal(handoff.encodeDesktopHandoffPark(tooMany), '');
  assert.equal(handoff.encodeDesktopHandoffPark({ host: park.host, sessionId: park.sessionId,
    attachments: [{ receiptId: '', name: 'f', bytes: 1, mediaType: 'text/plain' }] }), '');
  assert.equal(handoff.encodeDesktopHandoffPark({ host: park.host, sessionId: park.sessionId, attachments: [],
    pendingSend: { draft: { text: 'x', references: [{ start: 0, end: 5, kind: 'file', label: 'x' }] }, attachmentIds: [] } }), '');
  assert.equal(handoff.encodeDesktopHandoffPark({ host: park.host, sessionId: park.sessionId, attachments: [],
    pendingSend: { draft: { text: 'x', references: [] }, attachmentIds: [''] } }), '');
  assert.equal(handoff.encodeDesktopHandoffPark({ host: park.host, sessionId: park.sessionId, attachments: [],
    pendingSend: { draft: { text: 'a'.repeat(handoff.HANDOFF_DRAFT_LIMIT + 1), references: [] }, attachmentIds: [] } }), '');

  assert.equal(handoff.readDesktopHandoffPark(''), undefined);
  assert.equal(handoff.readDesktopHandoffPark('{bad'), undefined);
  assert.equal(handoff.readDesktopHandoffPark(JSON.stringify({ host: '', sessionId: 's', attachments: [] })), undefined);
  assert.equal(handoff.readDesktopHandoffPark('x'.repeat(16000001)), undefined);

  const dedupRaw = { host: park.host, sessionId: park.sessionId, attachments: [],
    pendingSend: { draft: { text: 'hello', references: [] },
      attachmentIds: [{ value: 'r1' }, { value: 'r1' }, { value: 'r2' }, { value: '' }] } };
  const dedup = handoff.readDesktopHandoffPark(JSON.stringify(dedupRaw));
  assert.deepEqual(dedup.pendingSend.attachmentIds, ['r1', 'r2']);

  const badPending = { host: park.host, sessionId: park.sessionId, attachments: [],
    pendingSend: { draft: { text: 'x', references: [{ start: 0, end: 9, kind: 'file', label: 'x' }] },
      attachmentIds: [{ value: 'r1' }] } };
  const unreadablePending = handoff.readDesktopHandoffPark(JSON.stringify(badPending));
  assert.notEqual(unreadablePending, undefined);
  assert.equal(unreadablePending.pendingSend, undefined);

  const cappedRaw = { host: park.host, sessionId: park.sessionId,
    attachments: Array.from({ length: 70 }, (_, index) => ({ receiptId: 'r' + index, name: 'f', bytes: 1, mediaType: 'text/plain' })) };
  assert.equal(handoff.readDesktopHandoffPark(JSON.stringify(cappedRaw)).attachments.length, 64);
}

function verifyDestination(sources) {
  const { handoff } = buildRuntime(sources);
  const webBase = { host: 'http://127.0.0.1:41231', sessionId: 'session-1', workspaceId: 'w', action: 'session', bundle: '' };
  const refs = [{ start: 4, end: 9, kind: 'file', label: 'a.ts' }];
  const web = handoff.readDesktopWebDestination(JSON.stringify({ ...webBase, draft: 'see @a.ts', draftReferences: refs }));
  assert.equal(web.draft, 'see @a.ts');
  assert.deepEqual(web.draftReferences, refs);
  const webBad = handoff.readDesktopWebDestination(JSON.stringify({ ...webBase, draft: 'see @a.ts',
    draftReferences: [{ start: 4, end: 99, kind: 'file', label: 'a.ts' }] }));
  assert.equal(webBad.draft, 'see @a.ts');
  assert.equal(webBad.draftReferences, undefined);
  const webBadKind = handoff.readDesktopWebDestination(JSON.stringify({ ...webBase, draft: 'see @a.ts',
    draftReferences: [{ start: 4, end: 9, kind: 'weird', label: 'a.ts' }] }));
  assert.equal(webBadKind.draftReferences, undefined);
  const webNotArray = handoff.readDesktopWebDestination(JSON.stringify({ ...webBase, draft: 'see @a.ts', draftReferences: 'nope' }));
  assert.equal(webNotArray.draft, 'see @a.ts');
  assert.equal(webNotArray.draftReferences, undefined);
  const webBlank = handoff.readDesktopWebDestination(JSON.stringify({ ...webBase, draft: '   ', draftReferences: refs }));
  assert.equal(webBlank.draft, undefined);
  assert.equal(webBlank.draftReferences, undefined);
  const webUnsorted = handoff.readDesktopWebDestination(JSON.stringify({ ...webBase, draft: 'hello world',
    draftReferences: [{ start: 6, end: 11, kind: 'file', label: 'w' }, { start: 0, end: 5, kind: 'file', label: 'h' }] }));
  assert.equal(webUnsorted.draftReferences, undefined);

  const nativeBase = { host: 'http://127.0.0.1:41231', sessionId: 'session-1', parentId: '', mode: '' };
  const native = handoff.readDesktopNativeDestination(JSON.stringify({ ...nativeBase, draft: 'see @a.ts', draftReferences: refs }));
  assert.equal(native.draft, 'see @a.ts');
  assert.deepEqual(native.draftReferences, refs);
  const nativeBad = handoff.readDesktopNativeDestination(JSON.stringify({ ...nativeBase, draft: 'see @a.ts',
    draftReferences: [{ start: 4, end: 99, kind: 'file', label: 'a.ts' }] }));
  assert.equal(nativeBad.draft, 'see @a.ts');
  assert.equal(nativeBad.draftReferences, undefined);
}

function verifyContext(sources) {
  const { handoff, quotes } = buildRuntime(sources);
  const host = 'http://127.0.0.1:41231';

  const mapped = handoff.readDesktopWebContext(JSON.stringify({
    appearance: 'dark', hasDraft: true, draft: 'hi @a.ts', draftReferences: 1,
    references: [{ source: 'reference', ref: '@a.ts', offset: 3, length: 5, label: 'a.ts', appearance: 'file', clipboardText: '@a.ts' }],
    quotes: [], hasDraftAttachments: false, selection: { sessionId: 'session-1' }
  }), host);
  assert.equal(mapped.appearance, 'dark');
  assert.equal(mapped.hasDraft, true);
  assert.equal(mapped.draft, 'hi @a.ts');
  assert.equal(mapped.draftReferences, 1);
  assert.equal(mapped.unportableReferences, 0);
  assert.equal(mapped.hasDraftAttachments, false);
  assert.equal(mapped.destination.sessionId, 'session-1');
  assert.equal(mapped.destination.draft, 'hi @a.ts');
  assert.deepEqual(mapped.destination.draftReferences, [{ start: 3, end: 8, kind: 'file', label: 'a.ts' }]);

  const legacy = handoff.readDesktopWebContext(JSON.stringify({
    appearance: 'system', hasDraft: true, draft: 'hi', draftReferences: 2, selection: { sessionId: 's1' }
  }), host);
  assert.equal(legacy.draftReferences, 2);
  assert.equal(legacy.unportableReferences, 2);
  assert.equal(legacy.destination.draft, 'hi');
  assert.equal(legacy.destination.draftReferences, undefined);

  const unported = handoff.readDesktopWebContext(JSON.stringify({
    appearance: 'light', hasDraft: true, draft: 'hi @x', draftReferences: 1,
    references: [{ source: 'reference', ref: '@x', offset: 3, length: 2, label: 'x', appearance: 'session', clipboardText: '@x' }],
    hasDraftAttachments: true, selection: { sessionId: 's1' }
  }), host);
  assert.equal(unported.unportableReferences, 1);
  assert.equal(unported.hasDraftAttachments, true);
  assert.equal(unported.destination.draft, 'hi @x');
  assert.equal(unported.destination.draftReferences, undefined);

  const blank = handoff.readDesktopWebContext(JSON.stringify({ hasDraft: true, draft: '   ', selection: { sessionId: 's1' } }), host);
  assert.equal(blank.hasDraft, true);
  assert.equal(blank.draft, undefined);
  assert.equal(blank.destination.draft, undefined);
  assert.equal(blank.destination.draftReferences, undefined);

  const wire = quotes.desktopQuoteWire('quoted');
  const commandText = '/help ' + wire;
  const commandCtx = handoff.readDesktopWebContext(JSON.stringify({
    hasDraft: true, draft: commandText, references: [],
    quotes: [{ offset: 6, length: wire.length, text: 'quoted' }], command: { token: '/help' },
    selection: { sessionId: 's1' }
  }), host);
  assert.equal(commandCtx.unportableReferences, 0);
  assert.deepEqual(commandCtx.destination.draftReferences.map((r) => r.kind), ['command', 'quote']);
  assert.equal(commandCtx.destination.draftReferences[1].label, quotes.desktopQuoteLabel('quoted'));

  const fallback = handoff.readDesktopWebContext(JSON.stringify({ appearance: 'system', hasDraft: false, settings: 'general' }), host);
  assert.equal(fallback.destination.settings, 'settings.general');
  assert.equal(fallback.destination.preserveSession, true);
  assert.equal(fallback.draft, undefined);

  const broken = handoff.readDesktopWebContext(JSON.stringify({ selection: { sessionId: 's1', subagentAddress: {} }, draft: 'x' }), host);
  assert.equal(broken.destination, undefined);
  assert.equal(broken.draft, 'x');

  const doubleEncoded = handoff.readDesktopWebContext(JSON.stringify(JSON.stringify({ appearance: 'light', hasDraft: false })), host);
  assert.equal(doubleEncoded.appearance, 'light');
  assert.equal(doubleEncoded.hasDraft, false);
  assert.equal(doubleEncoded.destination, undefined);

  const invalidJson = handoff.readDesktopWebContext('not json', host);
  assert.equal(invalidJson.appearance, 'system');
  assert.equal(invalidJson.hasDraft, undefined);
  assert.equal(invalidJson.destination, undefined);
}

function verifyScript(sources) {
  const { handoff, quotes } = buildRuntime(sources);
  const wire = quotes.desktopQuoteWire('line one' + LF + 'line two');
  const backslash = String.fromCharCode(92);
  const text = '/help check @a.ts "escaped" ' + backslash + ' ' + String.fromCharCode(0x2028) +
    String.fromCharCode(0x2029) + LF + wire;
  const refs = [
    { start: 0, end: 5, kind: 'command', label: '/help' },
    mentionSpan(text, '@a.ts', 'file', 'a.ts'),
    { start: text.indexOf(wire), end: text.indexOf(wire) + wire.length, kind: 'quote', label: 'q' }
  ];
  const script = handoff.buildDesktopConversationDraftScript('session-1', text, refs);
  assert.notEqual(script, 'false');
  const storage = fakeStorage({ 'dsh.conversation.session-1': JSON.stringify({ extra: 'keep', draft: { stale: true } }) });
  assert.equal(runScript(script, storage), true);
  const saved = JSON.parse(storage.map.get('dsh.conversation.session-1'));
  assert.equal(saved.extra, 'keep', 'existing conversation store fields must be preserved');
  assert.equal(saved.draft.text, text, 'draft text including U+2028/U+2029 must round-trip exactly');
  assert.deepEqual(saved.draft.command, { token: '/help' });
  assert.equal(saved.draft.references.length, 1);
  assert.equal(saved.draft.references[0].ref, '@a.ts');
  assert.equal(saved.draft.quotes.length, 1);
  assert.equal(saved.draft.quotes[0].text, 'line one' + LF + 'line two');
  const roundtrip = handoff.readDesktopHandoffDraftTransfer(saved.draft.text, saved.draft.references, saved.draft.quotes, saved.draft.command);
  assert.equal(roundtrip.unportable, 0);
  assert.deepEqual(roundtrip.references.map((r) => r.kind), ['command', 'file', 'quote']);

  const brokenStorage = fakeStorage({ 'dsh.conversation.session-1': '{bad' });
  assert.equal(runScript(handoff.buildDesktopConversationDraftScript('session-1', 'plain', []), brokenStorage), true);
  assert.equal(JSON.parse(brokenStorage.map.get('dsh.conversation.session-1')).draft.text, 'plain');

  const emptyStorage = fakeStorage();
  assert.equal(runScript(handoff.buildDesktopConversationDraftScript('session-1', '@a.ts',
    [mentionSpan('@a.ts', '@a.ts', 'file', 'a.ts')]), emptyStorage), true);
  assert.equal(JSON.parse(emptyStorage.map.get('dsh.conversation.session-1')).draft.references.length, 1);

  const failing = { getItem() { return null; }, setItem() { throw new Error('synthetic storage failure'); } };
  assert.equal(runScript(handoff.buildDesktopConversationDraftScript('session-1', 'plain'), failing), false);

  assert.equal(handoff.buildDesktopConversationDraftScript('', 'plain'), 'false');
  assert.equal(handoff.buildDesktopConversationDraftScript('session-1', ''), 'false');
  assert.equal(handoff.buildDesktopConversationDraftScript('session-1', 'a'.repeat(handoff.HANDOFF_DRAFT_LIMIT + 1)), 'false');
}

function verifyCoordinator(sources) {
  const { coord } = buildRuntime(sources);
  const { DesktopDraftSendCoordinator, DesktopDraftSendPhase, DesktopDraftSendDecision } = coord;
  const target = { host: 'http://127.0.0.1:41231', token: 'target-token', session: 'session-1' };
  const draft = { text: 'hello @a.ts', references: [{ start: 6, end: 11, kind: 'file', label: 'a.ts' }] };
  const readyAll = { pageVisible: true, linkUp: true, authenticated: true, sessionSendable: true, grantsReady: true };
  const blocked = { pageVisible: false, linkUp: false, authenticated: false, sessionSendable: false, grantsReady: false };

  const c1 = new DesktopDraftSendCoordinator(() => 1000);
  assert.equal(c1.restoreWaiting(draft, ['r1']), DesktopDraftSendDecision.Ignore, 'unbound target must ignore restore');
  c1.setCapability(blocked);
  assert.equal(c1.bindTarget(target), DesktopDraftSendDecision.Ignore);
  assert.equal(c1.restoreWaiting(draft, ['r1', 'r1', '']), DesktopDraftSendDecision.Hold);
  assert.equal(c1.phase(), DesktopDraftSendPhase.Waiting);
  assert.deepEqual(c1.sentAttachmentIds(), ['r1']);
  assert.equal(c1.sentDraft().text, draft.text);
  assert.equal(c1.restoreWaiting({ text: 'other', references: [] }, []), DesktopDraftSendDecision.Ignore);
  assert.equal(c1.view().sentDraft.text, draft.text);

  const mutableRefs = [{ start: 6, end: 11, kind: 'file', label: 'a.ts' }];
  c1.restoreWaiting({ text: draft.text, references: mutableRefs }, ['r1']);
  mutableRefs[0].label = 'changed';
  assert.equal(c1.sentDraft().references[0].label, 'a.ts', 'restored intent must deep-copy the draft');

  const c2 = new DesktopDraftSendCoordinator(() => 1000);
  c2.bindTarget(target);
  assert.equal(c2.restoreWaiting({ text: '   ', references: [] }, []), DesktopDraftSendDecision.Ignore);
  assert.equal(c2.phase(), DesktopDraftSendPhase.Idle);

  const c3 = new DesktopDraftSendCoordinator(() => 1000);
  c3.setCapability(readyAll);
  c3.bindTarget(target);
  assert.equal(c3.restoreWaiting(draft, ['r1']), DesktopDraftSendDecision.Submit);
  assert.equal(c3.phase(), DesktopDraftSendPhase.Submitting);
  assert.equal(c3.view().submits, 1);
  assert.equal(c3.settle(true), DesktopDraftSendDecision.Ignore);
  assert.equal(c3.phase(), DesktopDraftSendPhase.Idle);
  assert.equal(c3.restoreWaiting({ text: '', references: [] }, []), DesktopDraftSendDecision.Ignore);
  assert.equal(c3.phase(), DesktopDraftSendPhase.Idle);
}

function verifyWorkspace(sources) {
  const source = sources.workspace;
  const flat = squash(source);
  assert.ok(flat.includes("@LocalStorageLink('dshDesktopHandoffPark')privatehandoffPark:string='';"),
    'handoff park state must persist in window LocalStorage');
  const refsImportStart = flat.indexOf('import{EMPTY_DESKTOP_DRAFT,mergeDesktopDraftReferences,sameDesktopDraft,serializeDesktopDraftPrompt}');
  assert.ok(refsImportStart >= 0 && flat.indexOf("from'../desktop/DesktopDraftReferences';", refsImportStart) > refsImportStart,
    'draft reference merge must be imported from DesktopDraftReferences');
  const handoffImportStart = flat.indexOf('import{buildDesktopHandoffWebDraft,');
  const handoffImportEnd = flat.indexOf("from'../desktop/DesktopWorkspaceHandoff';", handoffImportStart);
  assert.ok(handoffImportStart >= 0 && handoffImportEnd > handoffImportStart);
  const handoffImports = flat.slice(handoffImportStart, handoffImportEnd);
  for (const name of ['encodeDesktopHandoffPark', 'HANDOFF_DRAFT_LIMIT', 'readDesktopHandoffPark']) {
    assert.ok(handoffImports.includes(name), 'DesktopWorkspace must import ' + name);
  }

  const openWeb = squash(sliceBetween(source, 'private async openWeb(', 'private accessibilityLabel('));
  assert.ok(openWeb.includes('visibleDraft.text.trim().length>0&&visibleDraft.text.length<=HANDOFF_DRAFT_LIMIT'),
    'plain draft text within the shared limit should be carried without a prompt');
  assert.ok(openWeb.includes('buildDesktopHandoffWebDraft(visibleDraft.text,visibleDraft.references)'),
    'openWeb must map native references into the WebUI draft snapshot');
  assert.ok(openWeb.includes('constunportableReferences=carriesDraft?(handoffDraft?.unportable??0):visibleDraft.references.length;'));
  assert.ok(openWeb.includes('if(unportableReferences>0||this.draftSendAttachments(visibleSession).length>0||waitingSend||(visibleDraft.text.trim().length>0&&!carriesDraft)){'),
    'switch confirmation must be based on unportable references, attachments, waiting send or uncarried text');
  assert.ok(!openWeb.includes('if(visibleDraft.references.length>0||'),
    'portable references must no longer force the switch confirmation');
  assert.ok(openWeb.includes('if(carriesDraft){target.draft=visibleDraft.text;if(visibleDraft.references.length>0){target.draftReferences=visibleDraft.references;}}'),
    'web destination must carry draft text and reference ranges');
  const webHandoffIndex = openWeb.indexOf("this.webHandoff=leaveExperiment&&terminalShell===undefined?'':JSON.stringify(target);");
  const parkIndex = openWeb.indexOf('this.parkHandoffState(visibleSession);');
  const navigateIndex = openWeb.indexOf('awaitui.getRouter().replaceUrl({url:WEB_WORKSPACE_PAGE});');
  assert.ok(webHandoffIndex >= 0 && parkIndex > webHandoffIndex && navigateIndex > parkIndex,
    'handoff state must be parked after writing the web handoff and before navigation');
  assert.ok(openWeb.includes("this.webHandoff='';this.handoffPark='';this.handoffParking=false;this.switching=false;"),
    'failed navigation must clear the parked state');

  assert.ok(flat.includes('if(!this.handoffParking){this.draftSend.cancel();}'),
    'aboutToDisappear must keep the parked waiting send');
  assert.ok(flat.includes('if(!this.handoffParking){this.cancelWaitingDraftSend();}'),
    'onPageHide must keep the parked waiting send');

  const sync = squash(sliceBetween(source, 'private syncDraftSend(): void {', '/** A draft that came back from the store'));
  assert.ok(sync.includes('constrestored=this.takeHandoffPendingSend();this.refreshDraftSendView();if(decision===DesktopDraftSendDecision.Submit||restored===DesktopDraftSendDecision.Submit){this.submitFrozenDraft(false);}'),
    'syncDraftSend must submit only after the restored handoff intent is accepted');
  assert.ok(sync.indexOf('this.draftSend.cancel();') >= 0 && sync.indexOf('this.draftSend.cancel();') < sync.indexOf('takeHandoffPendingSend'),
    'restoring a parked send must run after the lost-authorization cancellation path');

  const park = squash(sliceBetween(source, 'private parkHandoffState(', 'private handoffSessionMatches('));
  assert.ok(park.includes('constwaiting=this.draftSend.phase()===DesktopDraftSendPhase.Waiting;'));
  assert.ok(park.includes('letencoded=encodeDesktopHandoffPark(parked);'));
  assert.ok(park.includes('parked.attachments=[];for(constfileofattachments){parked.attachments.push(this.handoffParkAttachment(file,false));}encoded=encodeDesktopHandoffPark(parked);'),
    'park must retry without preview image bytes before giving up');
  assert.ok(park.includes('if(!encoded){returnfalse;}this.handoffPark=encoded;this.handoffParking=true;returntrue;'));

  const restore = squash(sliceBetween(source, 'private restoreHandoffPark(', 'private takeHandoffPendingSend('));
  assert.ok(restore.includes('constpark=readDesktopHandoffPark(encoded);'));
  assert.ok(restore.includes('if(park===undefined||park.host!==this.hostUrl||!park.sessionId){return;}'));
  assert.ok(restore.includes('if(seen.has(parkedFile.receiptId)){continue;}'), 'restored attachments must dedupe by receipt id');
  assert.ok(restore.includes('if(pending===undefined||returned===undefined||selection===undefined||returned.host!==this.hostUrl||returned.draft===undefined||returned.draft!==pending.draft.text||!this.handoffSessionMatches(selection.sessionId,park.sessionId)){return;}'),
    'pending send may only be restored for the unchanged draft of the same session');
  assert.ok(restore.includes('this.handoffPendingSend=pending;this.handoffPendingSession=park.sessionId;'));

  const take = squash(sliceBetween(source, 'private takeHandoffPendingSend(', 'private draftSendIntentAvailable('));
  assert.ok(take.includes('if(draft.text!==pending.draft.text){'), 'changed draft text must not restore a waiting send');
  assert.ok(take.includes('constreceiptIds=this.draftSendReceiptIds(session);constmissing=pending.attachmentIds.some((id:string):boolean=>!receiptIds.includes(id));if(missing){'),
    'missing attachment receipts must not restore a waiting send');
  assert.ok(take.includes('if(!this.draftSendTarget().token){returnDesktopDraftSendDecision.Ignore;}'));
  assert.ok(take.includes('returnthis.draftSend.restoreWaiting(pending.draft,pending.attachmentIds);'));

  assert.ok(flat.includes('if(!this.switching){this.restoreHandoffPark(returned,selection);}'));
  assert.ok(flat.includes('constexisting=this.draftStore().read(returned.host,draftSession);constwebReferences:DesktopDraftReference[]=returned.draftReferences??[];constreferences=existing.text===returned.draft?mergeDesktopDraftReferences(webReferences,existing.references):webReferences;constwebDraft:DesktopComposerDraft={text:returned.draft,references:references};'),
    'returned WebUI draft must keep non-overlapping native references when the text is unchanged');
  assert.ok(flat.includes("if(this.handoffPendingSession&&this.handoffPendingSession!==session.id){this.handoffPendingSend=undefined;this.handoffPendingSession='';}"),
    'selecting another session must drop a stale pending send');
}

function verifyWebApp(sources) {
  const source = sources.webapp;
  const flat = squash(source);
  assert.ok(flat.includes('buildDesktopConversationDraftScript(target.sessionId,target.draft,target.draftReferences)'),
    'WebApp must write the mapped web draft snapshot with references');
  const block = squash(sliceBetween(source, 'private async openDesktopWorkspace(', 'private isWorkbenchMenuCaller('));
  assert.ok(block.includes('constdraftBlocked=(snapshot.unportableReferences??0)>0||snapshot.hasDraftAttachments===true||(snapshot.hasDraft===true&&(snapshot.draft===undefined||snapshot.draft.trim().length===0));'),
    'returning to native must prompt only for unportable refs, visible attachments or missing/blank draft text');
  assert.ok(!block.includes('snapshot.draftReferences'), 'the legacy draftReferences count must not drive the prompt');
}

function runSelfTest(sources) {
  const mutations = [
    ['session mention boundary', 'handoff', "if (kind === 'session') { return true; }", "if (kind === 'session') { return false; }", verifyWebDraft],
    ['ref clipboard equality', 'handoff', 'length !== clipboardText.length || ref !== clipboardText ||', 'false ||', verifyTransfer],
    ['invalid chip rejected', 'handoff', "if (getBoolean(raw, 'invalid') === true || !kind ||", 'if (!kind ||', verifyTransfer],
    ['quote wire match', 'handoff', 'if (wire.length !== length || text.slice(offset, offset + length) !== wire) {', 'if (!wire) {', verifyTransfer],
    ['park host guard', 'handoff', 'if (!park.host || !park.sessionId ||', 'if (!park.sessionId ||', verifyPark],
    ['merge keeps native refs', 'references', 'if (kept.length === 0) { return preferred; }', 'if (kept.length >= 0) { return preferred; }', verifyMerge],
    ['restoreWaiting single intent', 'coordinator', 'if (this.intent !== undefined || !this.target.token) { return DesktopDraftSendDecision.Ignore; }', 'if (!this.target.token) { return DesktopDraftSendDecision.Ignore; }', verifyCoordinator],
    ['page hide keeps park', 'workspace', 'if (!this.handoffParking) { this.cancelWaitingDraftSend(); }', 'this.cancelWaitingDraftSend();', verifyWorkspace],
    ['openWeb parks state', 'workspace', 'this.parkHandoffState(visibleSession);', 'this.handoffParking = false;', verifyWorkspace],
    ['native merge preservation', 'workspace', 'mergeDesktopDraftReferences(webReferences, existing.references) : webReferences;', 'webReferences;', verifyWorkspace],
    ['openWeb carries references', 'workspace', 'if (visibleDraft.references.length > 0) { target.draftReferences = visibleDraft.references; }', '', verifyWorkspace],
    ['webapp unportable gate', 'webapp', 'snapshot.unportableReferences ?? 0', 'snapshot.draftReferences ?? 0', verifyWebApp]
  ];
  for (const [label, key, anchor, replacement, verifier] of mutations) {
    const mutated = sources[key].replace(anchor, replacement);
    assert.notEqual(mutated, sources[key], 'mutation anchor missing: ' + label);
    assert.throws(() => verifier({ ...sources, [key]: mutated }), undefined, 'mutation must fail: ' + label);
  }
  return mutations.length;
}

const sources = loadSources();
verifyWebDraft(sources);
verifyTransfer(sources);
verifyMerge(sources);
verifyPark(sources);
verifyDestination(sources);
verifyContext(sources);
verifyScript(sources);
verifyCoordinator(sources);
verifyWorkspace(sources);
verifyWebApp(sources);
if (process.argv.includes('--self-test')) {
  const rejected = runSelfTest(sources);
  console.log('PASS self-test: ' + rejected + ' handoff mutations rejected');
}
console.log('PASS desktop handoff draft preservation: mapping, transfer, merge, park, restoreWaiting and page wiring');
