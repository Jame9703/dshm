#!/usr/bin/env node
/**
 * 冷启动本地消息预览门禁：Host 记录与启动作用域在页面上报 host-connected 后仍必须保留，
 * 使下一次冷启动继续走本地快照/直读预览，而不是回退到等待 Host 就绪。
 *
 * 用法：node tools/check-desktop-cold-preview.mjs [--self-test]
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = path => readFileSync(resolve(ROOT, path), 'utf8');
const HOST_STORE = 'platform/src/main/ets/system/HostStore.ets';
const ABILITY = 'entry/src/main/ets/entryability/EntryAbility.ets';
const WORKSPACE = 'entry/src/main/ets/pages/DesktopWorkspace.ets';

function methodBody(source, signature) {
  const at = source.indexOf(signature);
  if (at < 0) return '';
  const open = source.indexOf('{', at + signature.length);
  if (open < 0) return '';
  let depth = 0, quote = '', line = false, block = false, esc = false;
  for (let i = open; i < source.length; i += 1) {
    const ch = source[i], next = source[i + 1];
    if (line) { if (ch === '\n') line = false; continue; }
    if (block) { if (ch === '*' && next === '/') { block = false; i += 1; } continue; }
    if (quote) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '/' && next === '/') { line = true; i += 1; continue; }
    if (ch === '/' && next === '*') { block = true; i += 1; continue; }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}' && --depth === 0) return source.slice(open + 1, i);
  }
  return '';
}

function checkHelper(hostStore) {
  const start = hostStore.indexOf('function isLocalOriginUrl(');
  const end = hostStore.indexOf('export class HostStore');
  assert.ok(start >= 0 && end > start, 'HostStore local origin helpers missing');
  const snippet = hostStore.slice(start, end).replace(/export /g, '');
  const { localStartupOriginFor } = runInNewContext(
    stripTypeScriptTypes(snippet + '\n({ localStartupOriginFor })'));
  const base = 'http://127.0.0.1:3131';
  const root = '/data/storage/el2/base/haps/entry/files';
  assert.equal(localStartupOriginFor({ baseUrl: base, lastSessionId: '', savedAt: 1 }, root), base,
    'legacy record without localDataRoot must still seed local cold-start preview');
  assert.equal(localStartupOriginFor({ baseUrl: base, lastSessionId: '', savedAt: 1, localDataRoot: root }, root), base,
    'matching localDataRoot must seed local cold-start preview');
  assert.equal(localStartupOriginFor({ baseUrl: base, lastSessionId: '', savedAt: 1, localDataRoot: '/other' }, root), '',
    'a different localDataRoot must not seed this data root');
  assert.equal(localStartupOriginFor({ baseUrl: 'http://192.168.1.5:3131', lastSessionId: '', savedAt: 1 }, root), '',
    'only loopback Hosts may seed local cold-start preview');
  assert.equal(localStartupOriginFor({ baseUrl: 'http://127.0.0.1:70000', lastSessionId: '', savedAt: 1 }, root), '',
    'out-of-range local port must be rejected');
  assert.equal(localStartupOriginFor(null, root), '', 'missing record must not seed local preview');
  assert.equal(localStartupOriginFor({ baseUrl: base, lastSessionId: '', savedAt: 1 }, ''), '',
    'empty data root must not seed local preview');
}

function checkAbility(ability) {
  const connected = methodBody(ability, 'private connectedLocalDataRoot(url: string): string');
  assert.ok(connected.length > 0, 'connectedLocalDataRoot missing');
  assert.match(connected, /launchHostProvided/, 'launch-provided Host must not inherit startup scope');
  assert.match(connected, /desktopStartupExternalHostRequested/, 'external Host must not inherit startup scope');
  assert.match(connected, /!HostStore\.isLocalOrigin\(url\)/, 'non-local Host must not inherit startup scope');
  assert.match(connected, /KEY_DESKTOP_STARTUP_LOCAL_ORIGIN/, 'startup origin must be read');
  assert.match(connected, /KEY_DESKTOP_STARTUP_LOCAL_SCOPE/, 'startup scope must be read');
  assert.match(connected, /origin === url\.toLowerCase\(\)/, 'origin must match the connected Host');
  assert.match(connected, /scope\.length > 0/, 'only a non-empty scope may be preserved');
  const persist = methodBody(ability, 'private persistConnectedHost(url: string, token: string, localDataRoot: string = \'\'): void');
  assert.ok(persist.length > 0, 'persistConnectedHost missing');
  assert.match(persist, /localDataRoot\.length > 0 \? localDataRoot : this\.connectedLocalDataRoot\(url\)/,
    'host-connected reports without localDataRoot must preserve the matching startup scope');
  assert.match(persist, /if \(scope\.length === 0\) \{[\s\S]*?clearDesktopStartupLocalOrigin\(\);/,
    'startup origin must only be cleared when no local scope applies');
  assert.match(persist, /saveHost\(url, '', scope\)/, 'the remembered Host must keep the resolved local scope');
  const origin = methodBody(ability, 'private persistConnectedHost(url: string, token: string, localDataRoot: string = \'\'): void');
  assert.ok(!/saveHost\(url, '', localDataRoot\)/.test(origin), 'saving with the raw argument drops the preserved scope');
}

function checkHostStoreSource(hostStore) {
  assert.match(hostStore, /localStartupOriginFor\(record, dataRoot\)/,
    'readLocalStartupOrigin must delegate to the tested helper');
  assert.match(hostStore, /record\.localDataRoot === undefined/,
    'legacy Host records without localDataRoot must remain eligible');
}

function checkBlankSelection(workspace) {
  assert.match(workspace, /\(session\.blank && session\.id !== this\.sessionId\)/,
    'the selected blank new session must stay in the cold-start seed');
  assert.ok(!/row\.id === paintedSeed\.sessionId && !row\.blank/.test(workspace),
    'host listing must keep a painted blank-session seed until chat history takes over');
  assert.ok(!/row\.id === selected && !row\.blank/.test(workspace),
    'stored local resume for the selected blank session must not be discarded');
  assert.match(workspace, /private localResumeWithSelectedBlank\(/,
    'legacy snapshots must reattach the remembered blank session');
  assert.match(workspace, /this\.localResumeWithSelectedBlank\(stored, context, origin\)/,
    'cold-start preview must use the selected-blank snapshot');
  assert.match(workspace, /sessions: \[\.\.\.row\.sessions, session\]/,
    'reattached blank session must be appended to its workspace group');
  assert.match(workspace, /group\.sessions\.length >= DESKTOP_RESUME_SESSION_LIMIT/,
    'reattached blank session must respect the resume session limit');
  assert.match(workspace, /this\.draftStore\(\)\.read\(origin, session\)/,
    'pre-host seed composer must hydrate the persisted draft under the local preview origin');
  assert.match(workspace, /const coldTransition: boolean = !this\.composerWriterSessionCleared && session === this\.workbenchSessionId\(\)/,
    'edits during the cold-to-live host transition must keep their session');
  assert.match(workspace, /this\.coldDraftPromotionLease === writerLease \|\| this\.coldDraftPromotionPending/,
    'cold transition edits need the active promotion ticket');
  assert.match(workspace, /const activeSession: boolean = this\.sessionId\.length > 0 \? session === this\.sessionId : coldTransition;/,
    'transition edits must not be rejected before the live sessionId is set');
  assert.match(workspace, /if \(this\.seedDrafts\.has\(session\)\) \{[\s\S]*?synced\.set\(session, value\);/,
    'live writes during transition must keep the pending seed draft in sync');
}

function checkWorkspace(workspace) {
  checkBlankSelection(workspace);
  const appearFrom = workspace.indexOf('aboutToAppear(): void');
  const appearTo = workspace.indexOf('private onDesktopLaunchRequestChanged', appearFrom);
  const appear = appearFrom >= 0 && appearTo > appearFrom ? workspace.slice(appearFrom, appearTo) : '';
  const restoreAt = appear.indexOf('this.restoreLocalWorkspacePreview(this.localWorkspaceResumePage)');
  const hostAt = appear.indexOf('this.onHostChanged()');
  assert.ok(restoreAt >= 0 && hostAt > restoreAt, 'local resume preview must mount before host binding');
  assert.match(workspace, /readDesktopLocalWorkspaceResume\(context, origin, this\.startupLocalScope\)/,
    'cold-start preview must read the local resume snapshot');
  assert.match(workspace, /scheduleLocalWorkspaceResume\(\);[\s\S]*?localResumeLiveFrame\(true\)/,
    'conversation updates must keep the local resume snapshot fresh');
}

function check(sources = {
  hostStore: read(HOST_STORE), ability: read(ABILITY), workspace: read(WORKSPACE),
}) {
  checkHostStoreSource(sources.hostStore);
  checkHelper(sources.hostStore);
  checkAbility(sources.ability);
  checkWorkspace(sources.workspace);
}

try {
  check();
  console.log('PASS desktop cold-start local preview: remembered host scope survives host-connected reports');
} catch (error) {
  console.error('FAIL desktop cold-start local preview: ' + (error?.message ?? error));
  process.exit(1);
}

if (process.argv.includes('--self-test')) {
  const base = { hostStore: read(HOST_STORE), ability: read(ABILITY), workspace: read(WORKSPACE) };
  const mutations = [
    ['legacy-record-dropped', 'hostStore',
      "record.localDataRoot === undefined) {\n    return isLocalOriginUrl(record.baseUrl) ? record.baseUrl : '';\n  }",
      "record.localDataRoot === '__never__') {\n    return '';\n  }"],
    ['mismatched-root-accepted', 'hostStore', "if (record.localDataRoot !== dataRoot) {\n    return '';\n  }",
      "if (record.localDataRoot !== dataRoot) {\n    return record.baseUrl;\n  }"],
    ['scope-not-preserved', 'ability',
      'localDataRoot.length > 0 ? localDataRoot : this.connectedLocalDataRoot(url)', 'localDataRoot'],
    ['external-host-inherits', 'ability',
      'this.launchHostProvided || desktopStartupExternalHostRequested || !HostStore.isLocalOrigin(url)',
      'this.launchHostProvided || !HostStore.isLocalOrigin(url)'],
    ['origin-not-matched', 'ability', 'origin === url.toLowerCase() && scope.length > 0', 'scope.length > 0'],
    ['helper-direct-check', 'hostStore', 'return localStartupOriginFor(record, dataRoot);',
      "return record !== null && record.localDataRoot === dataRoot ? record.baseUrl : '';"],
    ['preview-after-host', 'workspace',
      'this.restoreLocalWorkspacePreview(this.localWorkspaceResumePage);\n    // 自举兜底',
      'this.onHostChanged();\n    this.restoreLocalWorkspacePreview(this.localWorkspaceResumePage);\n    // 自举兜底'],
    ['blank-seed-filtered', 'workspace',
      '(session.blank && session.id !== this.sessionId)', 'session.blank'],
    ['legacy-blank-reattach-dropped', 'workspace',
      'this.localResumeWithSelectedBlank(stored, context, origin)', 'stored'],
    ['host-drops-blank-seed', 'workspace',
      'snapshot.sessions.some((row: SessionListItem): boolean => row.id === paintedSeed.sessionId)',
      'snapshot.sessions.some((row: SessionListItem): boolean => row.id === paintedSeed.sessionId && !row.blank)'],
    ['prehost-draft-not-hydrated', 'workspace',
      'this.draftStore().read(origin, session)', 'EMPTY_DESKTOP_DRAFT'],
    ['cold-transition-rejected', 'workspace',
      'const activeSession: boolean = this.sessionId.length > 0 ? session === this.sessionId : coldTransition;',
      'const activeSession: boolean = this.sessionId.length > 0 && session === this.sessionId;'],
    ['transition-seed-stale', 'workspace',
      'if (this.seedDrafts.has(session)) {', 'if (false) {'],
  ];
  let passed = 0;
  for (const [name, key, find, replacement] of mutations) {
    const mutated = { ...base };
    if (!base[key].includes(find)) throw new Error('self-test anchor missing: ' + name);
    mutated[key] = base[key].replace(find, replacement);
    let failed = false;
    try { check(mutated); } catch (_) { failed = true; }
    if (!failed) throw new Error('self-test mutation was accepted: ' + name);
    passed += 1;
  }
  console.log('PASS self-test: ' + passed + ' cold-preview mutations rejected');
}
