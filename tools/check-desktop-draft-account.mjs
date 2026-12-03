import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const desktop = '../entry/src/main/ets/desktop/';
const store = readFileSync(new URL(desktop + 'DesktopComposerDraftStore.ets', import.meta.url), 'utf8');
const notices = readFileSync(new URL(desktop + 'DesktopAccountNotices.ets', import.meta.url), 'utf8');
const workspace = readFileSync(new URL('../entry/src/main/ets/pages/DesktopWorkspace.ets', import.meta.url), 'utf8');
const oldHost = 'http://127.0.0.1:41231';
const otherHost = 'http://127.0.0.1:41232';
const session = 'same-synthetic-session';
const oldKey = JSON.stringify([oldHost, session]);
const fenceKey = 'draftFence:' + oldHost;

function replayStore(source) {
  let blockWrite = false;
  const values = new Map();
  const operations = [];
  const storage = {
    getSync(key, fallback) { return values.get(key) ?? fallback; },
    putSync(key, value) {
      if (blockWrite) throw Error('synthetic preference write failure');
      values.set(key, value);
      operations.push(['put', key]);
    },
    deleteSync(key) { values.delete(key); operations.push(['delete', key]); },
    async flush() {}
  };
  const core = source.replace(/^import [^\n]*\r?\n/gm, '').replace(/^export /gm, '');
  function restart() {
    const create = new Function('preferences', 'cryptoFramework', 'util', 'parseJson', 'getArray', 'getNumber', 'getString',
      'desktopNormalizeDraftCommand', 'EMPTY_DESKTOP_DRAFT', 'sameDesktopDraft',
      stripTypeScriptTypes(core) + '\nreturn DesktopComposerDraftStore;');
    return create(
      { getPreferencesSync: () => storage },
      { createMd: () => {
        const hash = createHash('sha256');
        return { updateSync: blob => hash.update(blob.data), digestSync: () => ({ data: hash.digest() }) };
      } },
      { TextEncoder: class { encodeInto(text) { return new TextEncoder().encode(text); } } },
      (raw) => { try { return JSON.parse(raw); } catch { return undefined; } },
      (object, key) => Array.isArray(object?.[key]) ? object[key] : undefined,
      (object, key) => typeof object?.[key] === 'number' ? object[key] : undefined,
      (object, key) => typeof object?.[key] === 'string' ? object[key] : undefined,
      draft => draft, { text: '', references: [] }, (one, two) => JSON.stringify(one) === JSON.stringify(two)
    );
  }
  return { values, operations, restart, blockWrite: value => { blockWrite = value; } };
}

function verifyStore(source) {
  const { values, operations, restart, blockWrite } = replayStore(source);
  const context = { filesDir: '/synthetic-app' };
  const LegacyStore = restart();
  const first = new LegacyStore(context);
  const peer = new LegacyStore(context);
  const oldDraft = { text: 'draft before change', references: [] };
  const currentDraft = { text: 'draft after change', references: [] };
  first.write(oldHost, session, oldDraft);
  first.write(otherHost, session, currentDraft);
  const before = values.get(oldKey);
  assert.equal(first.noteAccount(oldHost, 'synthetic-account-a', true), false);
  assert.deepEqual(peer.read(oldHost, session), oldDraft);
  assert.equal(first.noteAccount(oldHost, '', true), false);
  assert.equal(first.noteAccount(oldHost, 'synthetic-account-a', true), false);
  assert.deepEqual(first.read(oldHost, session), oldDraft);
  blockWrite(true);
  assert.equal(first.noteAccount(oldHost, 'synthetic-account-b', true), true);
  assert.equal(peer.read(oldHost, session).text, '');
  blockWrite(false);
  assert.equal(first.noteAccount(oldHost, 'synthetic-account-b', true), false);
  assert.deepEqual(first.read(otherHost, session), currentDraft);
  assert.equal(values.get(oldKey), before);
  assert.doesNotMatch(values.get(fenceKey), /synthetic-account-/);
  first.write(oldHost, session, currentDraft);
  const NewStore = restart();
  const reopened = new NewStore(context);
  assert.deepEqual(reopened.read(oldHost, session), currentDraft);
  assert.equal(reopened.noteAccount(oldHost, '', false), true);
  assert.equal(reopened.noteAccount(oldHost, '', false), false);
  assert.equal(reopened.read(oldHost, session).text, '');
  assert.equal(values.get(oldKey), before);
  assert.ok(!operations.some(([operation]) => operation === 'delete'));
  values.set(fenceKey, '{unreadable');
  const UnreadableStore = restart();
  assert.equal(new UnreadableStore(context).read(oldHost, session).text, '');
}

function verifyWorkspace(source, accountNotices) {
  const start = source.indexOf('  private mainComposerActionGuard(');
  const end = source.indexOf('  private clearArchivedAccess()', start);
  assert.ok(start >= 0 && end > start);
  const closureSource = source.slice(start, end).replace('private mainComposerActionGuard(', 'function mainComposerActionGuard(');
  const closure = new Function(stripTypeScriptTypes(closureSource) + '\nreturn mainComposerActionGuard;')();
  const page = { draftFenceEpoch: 0, sessionId: session, chat: { sessionId: session },
    panel: 'session', sessionActionCurrent: () => true };
  const allowed = closure.call(page, {}, session);
  assert.equal(allowed(session, 'file upload'), true);
  page.draftFenceEpoch++;
  assert.equal(allowed(session, 'file upload'), false);
  assert.match(source, /owner\.accountNotices\.confirmedIdentity\(\)/);
  assert.match(source, /draftEpoch === this\.draftFenceEpoch && this\.sessionId === dockOwner/);
  assert.match(source, /\[this\.hostUrl, this\.selectionHost, this\.workspaceId, id, generation\]/);
  assert.match(source, /this\.draftFenceEpoch\+\+;\s*this\.draft = EMPTY_DESKTOP_DRAFT/);
  assert.match(accountNotices, /if \(interrupted\) \{ return; \}\s*this\.identityConfirmed = false;/);
  assert.match(accountNotices, /this\.identityConfirmed = true;\s*this\.publishAccount\(state\)/);
}

verifyStore(store);
verifyWorkspace(workspace, notices);
if (process.argv.includes('--self-test')) {
  const staleKey = store.replace('const generation = this.generation(host);', 'const generation = 0;');
  assert.throws(() => verifyStore(staleKey));
  const staleCallback = workspace.replace('=> epoch === this.draftFenceEpoch && id === session', '=> id === session');
  assert.throws(() => verifyWorkspace(staleCallback, notices));
}
console.log('PASS account draft generation, durable retry, unchanged legacy bytes, unknown profile, restart and stale composer callbacks');
