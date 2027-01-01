#!/usr/bin/env node
/**
 * 纯 VM 门禁：手机模型提供方重试策略（ModelRetry.ets + appstate 根导出）。
 *
 * 用真实 settings/describe 形状在隔离 VM 中执行投影与校验：直连 llm-*、pi-ai
 * 路由（含点 id 保持单段）、base/user/value 三层、未知结构不投影、无配置/密钥泄漏；
 * 校验 normal/always、退避边界与顺序、错误码与未知键。不构建、不连 Host。
 * 用法：node tools/check-mobile-retry-policy.mjs [--self-test]
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const ROOT = new URL('../', import.meta.url);
const modelPath = 'appstate/src/main/ets/model/ModelRetry.ets';
const indexPath = 'appstate/src/main/ets/Index.ets';
const connectionPath = 'connection/src/main/ets/protocol/JsonValue.ets';
const readSource = rel => readFileSync(new URL(rel, ROOT), 'utf8');

function readBackoffSchema(key) {
  return { type: 'object', meta: { default: {} }, dict: key };
}

function directSchema() {
  return {
    uid: 100,
    refs: {
      '100': { type: 'object', meta: { default: {} }, dict: { models: 101, retryPolicy: 110 } },
      '101': { type: 'array', meta: { default: [] }, inner: 102 },
      '102': { type: 'object', meta: { default: {} }, dict: { id: 103 } },
      '103': { type: 'string', meta: {} },
      '110': { type: 'union', meta: {}, list: [111, 120] },
      '111': { type: 'object', meta: { default: {} }, dict: { mode: 112, maxRetries: 113, retryableCodes: 114, backoff: 116 } },
      '112': { type: 'const', meta: { required: true }, value: 'normal' },
      '113': { type: 'number', meta: { step: 1, min: 0, max: 9007199254740991, default: 5 } },
      '114': { type: 'array', meta: { default: ['EMPTY_RESPONSE'] }, inner: 115 },
      '115': { type: 'string', meta: {} },
      '116': readBackoffSchema({ initialDelayMs: 117, maxDelayMs: 118, jitterRatio: 119 }),
      '117': { type: 'number', meta: { min: 5e-324, max: 2147483647, default: 500 } },
      '118': { type: 'number', meta: { min: 5e-324, max: 2147483647, default: 10000 } },
      '119': { type: 'number', meta: { min: 0, max: 1, default: 0.1 } },
      '120': { type: 'object', meta: { default: {} }, dict: { mode: 121, backoff: 116 } },
      '121': { type: 'const', meta: { required: true }, value: 'always' }
    }
  };
}

function piAiSchema() {
  return {
    uid: 200,
    refs: {
      '200': { type: 'object', meta: { default: {} }, dict: { providers: 201 } },
      '201': { type: 'dict', meta: { default: {} }, inner: 202 },
      '202': { type: 'object', meta: { default: {} }, dict: { displayName: 203, baseURL: 204, apiKeyEnv: 205, models: 206, retryPolicy: 110 } },
      '203': { type: 'string', meta: {} },
      '204': { type: 'string', meta: {} },
      '205': { type: 'string', meta: {} },
      '206': { type: 'array', meta: { default: [] }, inner: 207 },
      '207': { type: 'object', meta: { default: {} }, dict: { id: 208 } },
      '208': { type: 'string', meta: {} },
      '110': {
        type: 'union', meta: {}, list: [111, 120]
      },
      '111': { type: 'object', meta: { default: {} }, dict: { mode: 112, maxRetries: 113, retryableCodes: 114, backoff: 116 } },
      '112': { type: 'const', meta: { required: true }, value: 'normal' },
      '113': { type: 'number', meta: { step: 1, min: 0, max: 9007199254740991, default: 5 } },
      '114': { type: 'array', meta: { default: ['EMPTY_RESPONSE'] }, inner: 115 },
      '115': { type: 'string', meta: {} },
      '116': readBackoffSchema({ initialDelayMs: 117, maxDelayMs: 118, jitterRatio: 119 }),
      '117': { type: 'number', meta: { min: 5e-324, max: 2147483647, default: 500 } },
      '118': { type: 'number', meta: { min: 5e-324, max: 2147483647, default: 10000 } },
      '119': { type: 'number', meta: { min: 0, max: 1, default: 0.1 } },
      '120': { type: 'object', meta: { default: {} }, dict: { mode: 121, backoff: 116 } },
      '121': { type: 'const', meta: { required: true }, value: 'always' }
    }
  };
}

function weirdSchema() {
  return {
    uid: 300,
    refs: {
      '300': { type: 'object', meta: { default: {} }, dict: { retryPolicy: 301 } },
      '301': { type: 'union', meta: {}, list: [302] },
      '302': { type: 'object', meta: { default: {} }, dict: { mode: 303, backoff: 116 } },
      '303': { type: 'const', meta: { required: true }, value: 'future-mode' },
      '116': readBackoffSchema({ initialDelayMs: 117, maxDelayMs: 118, jitterRatio: 119 }),
      '117': { type: 'number', meta: {} },
      '118': { type: 'number', meta: {} },
      '119': { type: 'number', meta: {} }
    }
  };
}

const BASE_NORMAL = {
  mode: 'normal', maxRetries: 5, retryableCodes: ['RATE_LIMIT', 'SERVER'],
  backoff: { initialDelayMs: 500, maxDelayMs: 10000, jitterRatio: 0.1 }
};
const USER_NORMAL = { mode: 'normal', maxRetries: 2 };
const CURRENT_NORMAL = {
  mode: 'normal', maxRetries: 2, retryableCodes: ['RATE_LIMIT', 'SERVER'],
  backoff: { initialDelayMs: 250, maxDelayMs: 5000, jitterRatio: 0 }
};
const BASE_ALWAYS = { mode: 'always', backoff: { initialDelayMs: 1000, maxDelayMs: 4000, jitterRatio: 0.2 } };
const CURRENT_ALWAYS = { mode: 'always', backoff: { initialDelayMs: 800, maxDelayMs: 3200, jitterRatio: 0.05 } };

function describeFixture() {
  return {
    writable: true,
    namespaces: [
      {
        ns: 'llm-deepseek', applies: 'live', revision: 4, secrets: [{ path: ['apiKeyEnv'], set: true }],
        schema: directSchema(),
        base: { retryPolicy: BASE_NORMAL, apiKeyEnv: 'DEEPSEEK_SECRET_REF', models: [{ id: 'models-secret-id' }] },
        user: { retryPolicy: USER_NORMAL, baseURL: 'https://secret.example/v1' },
        value: {
          retryPolicy: CURRENT_NORMAL, apiKeyEnv: 'DEEPSEEK_SECRET_REF',
          models: [{ id: 'models-secret-id' }], baseURL: 'https://secret.example/v1'
        }
      },
      {
        ns: 'llm-no-user', applies: 'restart', revision: 9,
        schema: directSchema(),
        value: { retryPolicy: { mode: 'always', backoff: { initialDelayMs: 1000 } } }
      },
      {
        ns: 'llm-pi-ai', applies: 'live', revision: 7,
        schema: piAiSchema(),
        base: {
          providers: {
            'team.gw': { displayName: 'Baseline', baseURL: 'https://secret.example', retryPolicy: BASE_NORMAL },
            'base.only': { retryPolicy: BASE_ALWAYS },
            'ghost.base': { retryPolicy: BASE_NORMAL }
          }
        },
        user: {
          providers: {
            'team.gw': { retryPolicy: USER_NORMAL },
            'new.route': { retryPolicy: { mode: 'always' } },
            'bad.route': { retryPolicy: { mode: 'normal', extra: true } },
            'ghost.user': { retryPolicy: USER_NORMAL }
          }
        },
        value: {
          providers: {
            'team.gw': {
              displayName: '团队网关', apiKeyEnv: 'TEAM_API_KEY_SECRET', apiKey: 'sk-top-secret-123',
              baseURL: 'https://secret.example', models: [{ id: 'models-secret-id' }], retryPolicy: CURRENT_NORMAL
            },
            'new.route': { displayName: 'New Route', retryPolicy: { mode: 'always', backoff: { initialDelayMs: 1200 } } },
            'no.retry': { displayName: 'No Retry', apiKeyEnv: 'NO_RETRY_SECRET' },
            'base.only': { retryPolicy: CURRENT_ALWAYS },
            'bad.route': { displayName: 'Bad Route', retryPolicy: CURRENT_NORMAL }
          }
        }
      },
      {
        ns: 'llm-noschema', applies: 'live', revision: 1,
        schema: { uid: 400, refs: { '400': { type: 'object', meta: { default: {} }, dict: { models: 401 } }, '401': { type: 'array', inner: 402 }, '402': { type: 'string' } } },
        value: { models: [] }
      },
      {
        ns: 'llm-weird', applies: 'live', revision: 2,
        schema: weirdSchema(),
        value: { retryPolicy: { mode: 'future-mode' } }
      },
      {
        ns: 'llm-badpolicy', applies: 'live', revision: 3,
        schema: directSchema(),
        user: { retryPolicy: { mode: 'normal', futureField: true } },
        value: { retryPolicy: CURRENT_NORMAL }
      },
      {
        ns: 'llm-badbackoff', applies: 'live', revision: 3,
        schema: directSchema(),
        user: { retryPolicy: { mode: 'normal', backoff: { initialDelayMs: 100, unknownX: 1 } } },
        value: { retryPolicy: CURRENT_NORMAL }
      },
      {
        ns: 'agent-loop', applies: 'live', revision: 5,
        schema: directSchema(),
        value: { retryPolicy: CURRENT_NORMAL }
      },
      {
        ns: 'llm-norev', applies: 'live',
        schema: directSchema(),
        value: { retryPolicy: CURRENT_NORMAL }
      },
      {
        ns: 'llm-badrev', applies: 'live', revision: '4',
        schema: directSchema(),
        value: { retryPolicy: CURRENT_NORMAL }
      },
      {
        ns: 'llm-fracrev', applies: 'live', revision: 4.5,
        schema: directSchema(),
        value: { retryPolicy: CURRENT_NORMAL }
      }
    ]
  };
}

function assertKnownShape(target) {
  const targetKeys = Object.keys(target).sort();
  const allowedTargetKeys = ['applies', 'base', 'current', 'label', 'ns', 'path', 'revision', 'user', 'writable'];
  for (const key of targetKeys) assert.ok(allowedTargetKeys.includes(key), 'unexpected target key ' + key);
  for (const key of ['base', 'user', 'current']) {
    const policy = target[key];
    if (policy === undefined) continue;
    for (const policyKey of Object.keys(policy)) {
      assert.ok(['mode', 'maxRetries', 'retryableCodes', 'backoff'].includes(policyKey), 'unexpected policy key ' + policyKey);
    }
    if (policy.backoff !== undefined) {
      for (const backoffKey of Object.keys(policy.backoff)) {
        assert.ok(['initialDelayMs', 'maxDelayMs', 'jitterRatio'].includes(backoffKey), 'unexpected backoff key ' + backoffKey);
      }
    }
  }
}

function verify(modelSource, indexSource) {
  const imports = modelSource.match(/^\s*import\b/gm) || [];
  assert.equal(imports.length, 1, 'ModelRetry 只允许从 connection 导入 JSON 取值工具');
  assert.match(modelSource, /import \{[\s\S]*?\} from 'connection';/);
  const importBlock = modelSource.match(/import \{[\s\S]*?\} from 'connection';/)[0];
  for (const helper of ['getArray', 'getField', 'getNumber', 'getRecord', 'getString', 'isRecord', 'isStringArray', 'toStringArray']) {
    assert.match(importBlock, new RegExp('\\b' + helper + '\\b'));
  }
  assert.doesNotMatch(modelSource, /\bany\b|\bunknown\b|\bas\s+[A-Za-z_$]/, 'ArkTS strict subset: no any/unknown/as assertions');
  assert.doesNotMatch(modelSource, /\w\s*\[[^\]]+\]/, 'ArkTS strict subset: no dynamic property indexing');
  assert.match(modelSource, /export function projectRetryTargets\(value: Object \| undefined\): RetryTarget\[\]/);
  assert.match(modelSource, /export function validRetryPolicy\(policy: RetryPolicy, base: RetryPolicy\): boolean/);
  for (const name of ['RetryBackoff', 'RetryPolicy', 'RetryTarget']) {
    assert.match(modelSource, new RegExp('export interface ' + name + '\\b'));
  }
  assert.match(indexSource, /export \{[^}]*projectRetryTargets[^}]*validRetryPolicy[^}]*\} from '\.\/model\/ModelRetry'/);
  assert.match(indexSource, /export type \{[^}]*RetryBackoff[^}]*RetryPolicy[^}]*RetryTarget[^}]*\} from '\.\/model\/ModelRetry'/);

  const connectionSource = readSource(connectionPath);
  const connJs = stripTypeScriptTypes(connectionSource.replaceAll('export ', ''), { mode: 'strip' })
    + '\n({ getArray, getField, getNumber, getRecord, getString, isRecord, isStringArray, toStringArray })';
  const conn = runInNewContext(connJs, {});
  const modelJs = modelSource.replace(/^\s*import \{[\s\S]*?\} from 'connection';[^\n]*\n/m, '').replaceAll('export ', '');
  const js = stripTypeScriptTypes(modelJs, { mode: 'strip' })
    + '\n({ projectRetryTargets, validRetryPolicy })';
  const { projectRetryTargets, validRetryPolicy } = runInNewContext(js, conn);
  assert.equal(typeof projectRetryTargets, 'function');
  assert.equal(typeof validRetryPolicy, 'function');

  const plain = value => JSON.parse(JSON.stringify(value));

  // ── 投影 ──
  assert.deepEqual(plain(projectRetryTargets(undefined)), []);
  assert.deepEqual(plain(projectRetryTargets({})), []);
  assert.deepEqual(plain(projectRetryTargets({ namespaces: 'bad' })), []);
  assert.deepEqual(plain(projectRetryTargets({ namespaces: [null, 3, { ns: '' }] })), []);

  const targets = plain(projectRetryTargets(describeFixture()));
  assert.deepEqual(targets.map(t => t.ns + ':' + t.path.join('/')), [
    'llm-deepseek:retryPolicy',
    'llm-no-user:retryPolicy',
    'llm-pi-ai:providers/team.gw/retryPolicy',
    'llm-pi-ai:providers/new.route/retryPolicy',
    'llm-pi-ai:providers/no.retry/retryPolicy',
    'llm-pi-ai:providers/base.only/retryPolicy',
    'llm-norev:retryPolicy',
    'llm-badrev:retryPolicy',
    'llm-fracrev:retryPolicy'
  ]);
  for (const target of targets) assertKnownShape(target);

  const deepseek = targets[0];
  assert.equal(deepseek.label, 'llm-deepseek');
  assert.equal(deepseek.revision, 4);
  assert.equal(deepseek.writable, true);
  assert.equal(deepseek.applies, 'live');
  assert.deepEqual(deepseek.base, BASE_NORMAL);
  assert.deepEqual(deepseek.user, USER_NORMAL);
  assert.deepEqual(deepseek.current, CURRENT_NORMAL);

  const noUser = targets[1];
  assert.equal(noUser.applies, 'restart');
  assert.equal(noUser.revision, 9);
  assert.deepEqual(noUser.base, {});
  assert.ok(!Object.prototype.hasOwnProperty.call(noUser, 'user'), 'user must be absent without override');
  assert.deepEqual(noUser.current, { mode: 'always', backoff: { initialDelayMs: 1000 } });

  const team = targets[2];
  assert.equal(team.path.length, 3);
  assert.equal(team.path[1], 'team.gw');
  assert.equal(team.path[2], 'retryPolicy');
  assert.equal(team.label, '团队网关');
  assert.equal(team.revision, 7);
  assert.deepEqual(team.base, BASE_NORMAL);
  assert.deepEqual(team.user, USER_NORMAL);
  assert.deepEqual(team.current, CURRENT_NORMAL);

  const fresh = targets[3];
  assert.equal(fresh.label, 'New Route');
  assert.deepEqual(fresh.base, {});
  assert.deepEqual(fresh.user, { mode: 'always' });
  assert.deepEqual(fresh.current, { mode: 'always', backoff: { initialDelayMs: 1200 } });

  const noRetry = targets[4];
  assert.deepEqual(noRetry.base, {});
  assert.deepEqual(noRetry.current, {});
  assert.ok(!Object.prototype.hasOwnProperty.call(noRetry, 'user'));
  assert.equal(noRetry.path[1], 'no.retry');

  const baseOnly = targets[5];
  assert.equal(baseOnly.label, 'base.only');
  assert.deepEqual(baseOnly.base, BASE_ALWAYS);
  assert.deepEqual(baseOnly.current, CURRENT_ALWAYS);
  assert.ok(!Object.prototype.hasOwnProperty.call(baseOnly, 'user'));

  assert.ok(!targets.some(t => t.ns === 'llm-noschema' || t.ns === 'llm-weird'
    || t.ns === 'llm-badpolicy' || t.ns === 'llm-badbackoff' || t.ns === 'agent-loop'));
  assert.ok(!targets.some(t => t.path.length > 1 && (t.path[1] === 'bad.route'
    || t.path[1] === 'ghost.base' || t.path[1] === 'ghost.user')), '只投影 value 层存在的路由');

  for (const ns of ['llm-norev', 'llm-badrev', 'llm-fracrev']) {
    const target = targets.find(t => t.ns === ns);
    assert.ok(target, '缺省或非法 revision 仍应只读投影: ' + ns);
    assert.equal(target.writable, false, 'revision 缺失或非法必须禁止写: ' + ns);
    assert.equal(target.revision, -1);
    assert.deepEqual(target.current, CURRENT_NORMAL);
  }

  const serialized = JSON.stringify(targets);
  for (const secret of ['sk-top-secret-123', 'TEAM_API_KEY_SECRET', 'DEEPSEEK_SECRET_REF',
    'https://secret.example', 'models-secret-id', 'NO_RETRY_SECRET', 'apiKeyEnv', 'baseURL', 'secrets']) {
    assert.ok(!serialized.includes(secret), 'leaked provider config/secret: ' + secret);
  }

  const readOnly = describeFixture();
  readOnly.writable = false;
  assert.ok(projectRetryTargets(readOnly).every(t => t.writable === false));

  // ── 校验 ──
  assert.equal(validRetryPolicy(CURRENT_NORMAL, BASE_NORMAL), true);
  assert.equal(validRetryPolicy(USER_NORMAL, BASE_NORMAL), true);
  assert.equal(validRetryPolicy({ mode: 'always' }, BASE_NORMAL), true);
  assert.equal(validRetryPolicy({}, BASE_NORMAL), true);
  assert.equal(validRetryPolicy({ maxRetries: 3 }, BASE_NORMAL), true);
  assert.equal(validRetryPolicy({ maxRetries: 3 }, BASE_ALWAYS), true);
  assert.equal(validRetryPolicy({ mode: 'normal', maxRetries: 0, retryableCodes: ['CUSTOM_CODE'],
    backoff: { initialDelayMs: 0.5, maxDelayMs: 2147483647, jitterRatio: 1 } }, {}), true);
  assert.equal(validRetryPolicy({ mode: 'always', maxRetries: -1, retryableCodes: [] }, BASE_NORMAL), true);
  assert.equal(validRetryPolicy({ mode: 'normal', maxRetries: 2 }, { mode: 'normal', maxRetries: -1 }), true);
  assert.equal(validRetryPolicy({ mode: 'normal', backoff: { jitterRatio: 0 } }, BASE_NORMAL), true);

  const invalidPolicies = [
    [{ mode: 'custom' }, BASE_NORMAL],
    [{ mode: 1 }, BASE_NORMAL],
    [{ mode: 'normal', extra: true }, BASE_NORMAL],
    [{ mode: 'normal', backoff: { initialDelayMs: 100, extra: 1 } }, BASE_NORMAL],
    [{ mode: 'normal', backoff: { initialDelayMs: 0 } }, BASE_NORMAL],
    [{ mode: 'normal', backoff: { initialDelayMs: -1 } }, BASE_NORMAL],
    [{ mode: 'normal', backoff: { initialDelayMs: 10001 } }, BASE_NORMAL],
    [{ mode: 'normal', backoff: { initialDelayMs: 1500 } }, { mode: 'normal', backoff: { maxDelayMs: 1000 } }],
    [{ mode: 'normal', backoff: { maxDelayMs: 0 } }, BASE_NORMAL],
    [{ mode: 'normal', backoff: { maxDelayMs: 2147483648 } }, BASE_NORMAL],
    [{ mode: 'normal', backoff: { jitterRatio: -0.01 } }, BASE_NORMAL],
    [{ mode: 'normal', backoff: { jitterRatio: 1.01 } }, BASE_NORMAL],
    [{ mode: 'normal', backoff: { jitterRatio: NaN } }, BASE_NORMAL],
    [{ mode: 'normal', backoff: { initialDelayMs: Infinity } }, BASE_NORMAL],
    [{ mode: 'normal', maxRetries: -1 }, BASE_NORMAL],
    [{ mode: 'normal', maxRetries: 1.5 }, BASE_NORMAL],
    [{ mode: 'normal', maxRetries: 9007199254740992 }, BASE_NORMAL],
    [{ mode: 'normal', maxRetries: '3' }, BASE_NORMAL],
    [{ mode: 'normal', retryableCodes: [] }, BASE_NORMAL],
    [{ mode: 'normal', retryableCodes: ['A', 'A'] }, BASE_NORMAL],
    [{ mode: 'normal', retryableCodes: [''] }, BASE_NORMAL],
    [{ mode: 'normal', retryableCodes: ['A', ''] }, BASE_NORMAL],
    [{ mode: 'normal', retryableCodes: [1] }, BASE_NORMAL],
    [{ mode: 'normal', retryableCodes: 'A' }, BASE_NORMAL],
    [{ mode: 'normal' }, { mode: 'normal', backoff: { initialDelayMs: 100, odd: 1 } }],
    [{ mode: 'normal' }, { mode: 'normal', extraKnown: 1 }],
    [{ mode: 'normal' }, { mode: 'broken' }],
    [{ mode: 'normal' }, { mode: 'normal', maxRetries: -1 }],
    [{ mode: 'always', backoff: { initialDelayMs: 2000, maxDelayMs: 1000 } }, BASE_NORMAL],
    [null, BASE_NORMAL],
    [{ mode: 'normal' }, null]
  ];
  for (const [policy, base] of invalidPolicies) {
    assert.equal(validRetryPolicy(policy, base), false, 'expected invalid: ' + JSON.stringify([policy, base]));
  }
}

const modelSource = readSource(modelPath);
const indexSource = readSource(indexPath);
verify(modelSource, indexSource);

if (process.argv.includes('--self-test')) {
  const mutations = [
    [modelSource.replace("path: ['providers', route, 'retryPolicy'],",
      "path: ['providers', ...route.split('.'), 'retryPolicy'],")],
    [modelSource.replace('if (!structureOk(policy) || !structureOk(base)) {', 'if (false) {')],
    [modelSource.replace('return Number.isFinite(value) && value > 0 && value <= MAX_TIMER_DELAY_MS;',
      'return Number.isFinite(value) && value > 0 && true;')],
    [modelSource.replace('return initial <= maxDelay;', 'return true;')],
    [modelSource.replace('if (userRead.present) {', 'if (true) {')],
    [modelSource.replace('if (seen.indexOf(code) >= 0) {', 'if (false) {')],
    [modelSource.replace('const canWrite: boolean = writable && revision >= 0;',
      'const canWrite: boolean = writable;')],
    [modelSource.replace('const routes: string[] = valueMap.map === undefined ? [] : Object.keys(valueMap.map);',
      'const routes: string[] = (valueMap.map === undefined ? [] : Object.keys(valueMap.map))'
      + '.concat(baseMap.map === undefined ? [] : Object.keys(baseMap.map));')],
    [modelSource.replace('const keys: string[] = Object.keys(raw);',
      'const keys: string[] = Object.keys(raw as Record<string, Object>);')],
    [modelSource, indexSource.replace("export { projectRetryTargets, validRetryPolicy } from './model/ModelRetry';", '')]
  ];
  for (const [mutatedModel, mutatedIndex] of mutations) {
    assert.notEqual(mutatedModel + '\n' + (mutatedIndex ?? indexSource),
      modelSource + '\n' + indexSource, 'self-test mutation did not change source');
    assert.throws(() => verify(mutatedModel, mutatedIndex ?? indexSource), assert.AssertionError);
  }
  console.log('PASS self-test: 10 mutations rejected');
}
console.log('PASS mobile retry policy: projection, safety, validation');
