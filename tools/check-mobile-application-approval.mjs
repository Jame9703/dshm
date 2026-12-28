#!/usr/bin/env node
/** 手机申请访问审批门禁：在隔离 VM 中执行真实 QuestionGroup 投影与 MobileQuestionCard 草稿方法，不连接 Host、设备或授权通道。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const load = () => ({
  group: read('appstate/src/main/ets/model/QuestionGroup.ets'),
  card: read('phone/src/main/ets/mobile/MobileQuestionCard.ets'),
  wire: read('appstate/src/main/ets/model/Wire.ets'),
  json: read('connection/src/main/ets/protocol/JsonValue.ets')
});
const plain = value => JSON.parse(JSON.stringify(value));
const stripImports = source => source.replace(/^import\b[\s\S]*?;/gm, '');
const stripExports = source => source.replaceAll('export ', '');

function wireQuestionSource(wire) {
  const start = wire.indexOf('/** 一个候选项。 */');
  const end = wire.indexOf('// ═════════════════════════ 8.');
  const helpersAt = wire.indexOf('// ═════════════════════════ 15. 取值助手');
  const helpers = helpersAt >= 0 ? wire.slice(helpersAt) : ['readString', 'optionalString', 'optionalBoolean']
    .map(name => {
      const match = wire.match(new RegExp('function ' + name + '\\([\\s\\S]*?^}', 'm'));
      assert.ok(match, '缺少 Wire.' + name);
      return match[0];
    }).join('\n');
  if (start >= 0 && end > start) return wire.slice(start, end) + '\n' + helpers;
  const names = ['projectAskUserQuestionRequest', 'readOptions', 'readIntent', 'readString', 'optionalString',
    'optionalBoolean', 'questionAnswerItem', 'questionAnswer'];
  return names.map(name => {
    const match = wire.match(new RegExp('function ' + name + '\\([\\s\\S]*?^}', 'm'));
    assert.ok(match, '缺少 Wire.' + name);
    return match[0];
  }).join('\n');
}

function compileGroup(sources) {
  const code = [
    stripImports(stripExports(sources.json)),
    stripImports(stripExports(wireQuestionSource(sources.wire))),
    stripImports(stripExports(sources.group)),
    '({ pendingQuestions, normalizedAnswers })'
  ].join('\n');
  return runInNewContext(stripTypeScriptTypes(code), {});
}

function compileCard(card) {
  const model = stripImports(card).split('@Component')[0].replace('@Observed', '');
  const names = [...model.matchAll(/^function\s+(\w+)\s*\(/gm)].map(match => match[1])
    .filter(name => name !== 'questionDraftFor');
  const fields = ['MobileQuestionDraft', 'questionDraftFor', ...names]
    .map(name => JSON.stringify(name) + ': typeof ' + name + " === 'undefined' ? undefined : " + name).join(', ');
  const code = stripExports(model) + '\n({ ' + fields + ' })';
  return runInNewContext(stripTypeScriptTypes(code), { Light: { DANGER: 'danger' }, $r: key => key });
}

const APP_ALLOW = 'Allow for this session';
const APP_DENY = 'Deny';
const APP_REMEMBER_ALLOW = 'Always allow';
const APP_REMEMBER_DENY = 'Always deny';
const SYS_ALLOW = 'Allow';
const SYS_DENY = 'Deny';
const SAFE_ICON = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const SAFE_JPEG = 'data:image/jpeg;base64,/9j/' + 'A'.repeat(24);
const DISPLAY_EN = {
  question: { en: 'Allow access?' },
  detail: { en: 'Scope detail' },
  approve: { en: 'Allow' }
};
const appChoices = (remember = true) => {
  const labels = [APP_ALLOW, APP_DENY];
  if (remember) labels.push(APP_REMEMBER_ALLOW, APP_REMEMBER_DENY);
  return labels.map(label => ({ label }));
};

function appRaw(overrides = {}) {
  const remember = overrides.remember !== false;
  const question = {
    id: 'cua-app-access',
    question: 'Allow computer use to control 微信?',
    detail: 'Scope detail',
    options: appChoices(remember),
    intent: {
      kind: 'approval', approve: APP_ALLOW, reject: APP_DENY,
      subject: { name: '微信', icon: SAFE_ICON }, display: DISPLAY_EN
    }
  };
  if (remember) question.intent.remember = { approve: APP_REMEMBER_ALLOW, reject: APP_REMEMBER_DENY };
  if (overrides.question) Object.assign(question, overrides.question);
  if (overrides.intent) Object.assign(question.intent, overrides.intent);
  return { questions: [question] };
}

function systemRaw(withRemember = false) {
  const labels = withRemember ? [SYS_ALLOW, SYS_DENY, APP_REMEMBER_ALLOW, APP_REMEMBER_DENY] : [SYS_ALLOW, SYS_DENY];
  const intent = {
    kind: 'approval', approve: SYS_ALLOW, reject: SYS_DENY,
    display: { question: { en: 'Allow keyboard and mouse?' }, detail: { en: 'This session only' }, approve: { en: 'Allow' } }
  };
  if (withRemember) intent.remember = { approve: APP_REMEMBER_ALLOW, reject: APP_REMEMBER_DENY };
  return { questions: [{
    id: 'cua-system-input', question: 'Allow the agent to directly control your keyboard and mouse?',
    detail: 'This permission applies only to this session', options: labels.map(label => ({ label })), intent
  }] };
}

function verifyQuestionGroup(api) {
  const iconQuestion = appRaw();
  iconQuestion.questions[0].options[0].description = '本次会话有效';
  iconQuestion.questions[0].options[1].description = '拒绝访问';
  const projected = api.pendingQuestions(iconQuestion);
  assert.ok(projected && projected.length === 1, 'cua-app-access 应投影为一道待答题');
  const q = projected[0];
  assert.equal(q.id, 'cua-app-access');
  assert.equal(q.approvalKind, 'cua-app-access');
  assert.equal(q.approveLabel, APP_ALLOW);
  assert.equal(q.rejectLabel, APP_DENY);
  assert.equal(q.rememberApprove, APP_REMEMBER_ALLOW);
  assert.equal(q.rememberReject, APP_REMEMBER_DENY);
  assert.equal(q.subjectName, '微信');
  assert.equal(q.subjectIcon, SAFE_ICON, '远端图标 URI 必须原样保留');
  assert.equal(q.displayQuestion, 'Allow access?');
  assert.equal(q.displayDetail, 'Scope detail');
  assert.equal(q.displayApprove, 'Allow');
  assert.equal(q.multiSelect, false);
  assert.equal(q.allowFreeText, false);
  assert.equal(q.canSkip, false);
  assert.equal(q.planReview, false);
  assert.deepEqual(plain(q.choices), [
    { id: APP_ALLOW, label: APP_ALLOW, detail: '本次会话有效' },
    { id: APP_DENY, label: APP_DENY, detail: '拒绝访问' },
    { id: APP_REMEMBER_ALLOW, label: APP_REMEMBER_ALLOW, detail: '' },
    { id: APP_REMEMBER_DENY, label: APP_REMEMBER_DENY, detail: '' }
  ], '完整保留四项原标签与说明');
  for (const label of [APP_ALLOW, APP_DENY, APP_REMEMBER_ALLOW, APP_REMEMBER_DENY]) {
    assert.deepEqual(plain(api.normalizedAnswers([q], [{ id: q.id, selected: [label] }])),
      { answers: [{ id: q.id, selected: [label] }] }, '原标签回传 ' + label);
  }
  for (const bad of [
    [], [{ id: q.id, selected: [] }], [{ id: q.id, selected: [APP_ALLOW, APP_DENY] }],
    [{ id: q.id, selected: [APP_ALLOW, APP_ALLOW] }], [{ id: q.id, selected: ['Allow'] }],
    [{ id: q.id, selected: [APP_ALLOW], custom: '手工批准' }],
    [{ id: 'other', selected: [APP_ALLOW] }], [{ id: q.id, selected: [APP_ALLOW], custom: 3 }],
    [{ id: q.id, selected: [APP_ALLOW] }, { id: q.id, selected: [APP_ALLOW] }]
  ]) {
    assert.equal(api.normalizedAnswers([q], bad), undefined, '审批拒绝非法答案 ' + JSON.stringify(bad));
  }

  // 推荐后缀属于原标签的一部分，审批必须原样回传，不能被普通问题的推荐标签清洗逻辑改写。
  const recommended = appRaw({
    remember: false,
    question: { options: [{ label: 'Allow (Recommended)' }, { label: APP_DENY }] },
    intent: { approve: 'Allow (Recommended)', reject: APP_DENY }
  });
  delete recommended.questions[0].intent.remember;
  const recommendedQ = api.pendingQuestions(recommended)?.[0];
  assert.ok(recommendedQ, '带推荐后缀的审批标签仍应有效');
  assert.equal(recommendedQ.approveLabel, 'Allow (Recommended)');
  assert.deepEqual(plain(api.normalizedAnswers([recommendedQ], [{ id: recommendedQ.id, selected: ['Allow (Recommended)'] }])),
    { answers: [{ id: recommendedQ.id, selected: ['Allow (Recommended)'] }] }, '审批原标签不得剥离推荐后缀');

  const system = api.pendingQuestions(systemRaw());
  assert.ok(system && system.length === 1, 'cua-system-input 应投影为一道待答题');
  const sq = system[0];
  assert.equal(sq.approvalKind, 'cua-system-input');
  assert.equal(sq.approveLabel, SYS_ALLOW);
  assert.equal(sq.rejectLabel, SYS_DENY);
  assert.ok(!sq.rememberApprove && !sq.rememberReject, 'system input 无记住标签');
  assert.ok(!sq.subjectName && !sq.subjectIcon);
  assert.equal(sq.displayQuestion, 'Allow keyboard and mouse?');
  assert.equal(sq.displayDetail, 'This session only');
  assert.equal(sq.displayApprove, 'Allow');
  assert.deepEqual(plain(sq.choices), [
    { id: SYS_ALLOW, label: SYS_ALLOW, detail: '' }, { id: SYS_DENY, label: SYS_DENY, detail: '' }
  ]);
  assert.equal(sq.allowFreeText, false);
  assert.equal(sq.canSkip, false);
  for (const label of [SYS_ALLOW, SYS_DENY]) {
    assert.deepEqual(plain(api.normalizedAnswers([sq], [{ id: sq.id, selected: [label] }])),
      { answers: [{ id: sq.id, selected: [label] }] });
  }
  for (const label of [APP_REMEMBER_ALLOW, APP_REMEMBER_DENY]) {
    assert.equal(api.normalizedAnswers([sq], [{ id: sq.id, selected: [label] }]), undefined, 'system input 禁止持久化动作');
  }
  assert.equal(api.normalizedAnswers([sq], [{ id: sq.id, selected: [], custom: '允许' }]), undefined);

  // 无记住时禁止持久化：不暴露持久化标签，也不能接受任意始终允许答案。
  const sessionOnly = appRaw({ remember: false });
  const so = api.pendingQuestions(sessionOnly)?.[0];
  assert.ok(so);
  assert.equal(so.approvalKind, 'cua-app-access');
  assert.ok(!so.rememberApprove && !so.rememberReject, '无记住时不得产生持久化标签');
  assert.equal(so.choices.length, 2);
  assert.deepEqual(plain(api.normalizedAnswers([so], [{ id: so.id, selected: [APP_ALLOW] }])),
    { answers: [{ id: so.id, selected: [APP_ALLOW] }] });
  for (const label of [APP_REMEMBER_ALLOW, APP_REMEMBER_DENY, APP_ALLOW + ' ']) {
    assert.equal(api.normalizedAnswers([so], [{ id: so.id, selected: [label] }]), undefined);
  }

  // 图标元数据：缺失图标或非字符串图标不能注入到待答题；畸形展示元数据不得导致崩溃。
  const noIcon = appRaw();
  delete noIcon.questions[0].intent.subject.icon;
  const noIconQ = api.pendingQuestions(noIcon)?.[0];
  assert.ok(noIconQ && noIconQ.subjectName === '微信' && !noIconQ.subjectIcon);
  const jpegRaw = appRaw();
  jpegRaw.questions[0].intent.subject.icon = SAFE_JPEG;
  assert.equal(api.pendingQuestions(jpegRaw)?.[0]?.subjectIcon, SAFE_JPEG, '合法 JPEG data URL 应保留');
  for (const unsafe of [
    'https://example.com/app.png', 'http://example.com/app.png', 'javascript:alert(1)',
    'file:///data/local/tmp/app.png', 'data:image/svg+xml;base64,PHN2Zz4=',
    'data:image/png;base64,AAAA<script>', 'data:image/png;base64,' + 'A'.repeat(70000),
    'data:image/gif;base64,iVBORw0KGgoAAAA'
  ]) {
    const raw = appRaw();
    raw.questions[0].intent.subject.icon = unsafe;
    const list = api.pendingQuestions(raw);
    if (list) assert.ok(!list[0].subjectIcon, '非嵌入式安全图标必须丢弃: ' + unsafe.slice(0, 40));
  }
  const badIcon = appRaw();
  badIcon.questions[0].intent.subject.icon = { href: 'file:///secret' };
  const badIconList = api.pendingQuestions(badIcon);
  if (badIconList) assert.ok(!badIconList[0].subjectIcon, '非字符串远端图标必须忽略');
  const zhDisplay = appRaw();
  zhDisplay.questions[0].intent.display = {
    question: { en: 'Allow access?', zh: '允许访问？' },
    detail: { en: 'Scope detail', zh: '授权范围' },
    approve: { en: 'Allow', zh: '允许' }
  };
  const zhQ = api.pendingQuestions(zhDisplay)?.[0];
  assert.ok(zhQ && zhQ.displayQuestion === '允许访问？' && zhQ.displayDetail === '授权范围'
    && zhQ.displayApprove === '允许', '展示文案优先中文');
  const badDisplay = appRaw();
  badDisplay.questions[0].intent.display = 'not-a-record';
  badDisplay.questions[0].intent.subject = 7;
  const badDisplayList = api.pendingQuestions(badDisplay);
  if (badDisplayList) {
    assert.ok(!badDisplayList[0].displayQuestion && !badDisplayList[0].displayDetail && !badDisplayList[0].displayApprove);
    assert.ok(!badDisplayList[0].subjectName && !badDisplayList[0].subjectIcon);
  }

  const rejectMalformed = (raw, label) => {
    assert.equal(api.pendingQuestions(raw), undefined, '畸形审批必须拒绝：' + label);
  };
  const cloneBase = () => structuredClone(iconQuestion);
  let bad = cloneBase();
  delete bad.questions[0].detail;
  rejectMalformed(bad, '缺少 detail');
  bad = cloneBase();
  bad.questions[0].multiSelect = true;
  rejectMalformed(bad, 'multiSelect');
  bad = cloneBase();
  bad.questions[0].intent.kind = 'permission';
  rejectMalformed(bad, '未知 intent kind');
  bad = cloneBase();
  delete bad.questions[0].intent.reject;
  rejectMalformed(bad, '缺少 reject');
  bad = cloneBase();
  bad.questions[0].intent.reject = 'Not offered';
  rejectMalformed(bad, 'reject 不在选项中');
  bad = cloneBase();
  bad.questions[0].intent.approve = 'Not offered';
  rejectMalformed(bad, 'approve 不在选项中');
  bad = cloneBase();
  bad.questions[0].intent.reject = APP_ALLOW;
  rejectMalformed(bad, 'approve 与 reject 重名');
  bad = cloneBase();
  bad.questions[0].options.pop();
  rejectMalformed(bad, '选项数与动作标签数不符');
  bad = cloneBase();
  bad.questions[0].options.push({ label: 'Extra' });
  rejectMalformed(bad, '多余选项');
  bad = cloneBase();
  delete bad.questions[0].intent.remember;
  rejectMalformed(bad, '无记住声明却提供四个选项');
  bad = cloneBase();
  delete bad.questions[0].intent.remember.reject;
  rejectMalformed(bad, 'remember 缺少 reject');
  bad = cloneBase();
  delete bad.questions[0].intent.remember.approve;
  rejectMalformed(bad, 'remember 缺少 approve');
  bad = cloneBase();
  bad.questions[0].intent.remember = 'yes';
  rejectMalformed(bad, 'remember 非记录');
  bad = cloneBase();
  bad.questions[0].intent.remember.approve = 9;
  rejectMalformed(bad, 'remember.approve 非字符串');
  bad = cloneBase();
  bad.questions[0].intent.remember.approve = APP_ALLOW;
  rejectMalformed(bad, 'remember 与允许标签重名');
  bad = cloneBase();
  bad.questions[0].intent.remember.reject = APP_REMEMBER_ALLOW;
  rejectMalformed(bad, 'remember 两个标签重名');
  bad = cloneBase();
  bad.questions[0].intent.remember.reject = APP_DENY;
  rejectMalformed(bad, 'remember 与拒绝标签重名');
  bad = cloneBase();
  bad.questions[0].options[2].label = APP_ALLOW;
  rejectMalformed(bad, '选项标签重复');
  bad = cloneBase();
  bad.questions[0].options = undefined;
  rejectMalformed(bad, '审批缺少选项');
  bad = { questions: [] };
  rejectMalformed(bad, '空题目');
  bad = cloneBase();
  bad.questions.push(structuredClone(bad.questions[0]));
  rejectMalformed(bad, '重复题号');
  bad = cloneBase();
  bad.questions.push({ id: 'cua-system-input', question: 'Allow?', detail: 'd', options: appChoices(true),
    intent: structuredClone(bad.questions[0].intent) });
  rejectMalformed(bad, '审批批次多于一道题');
  rejectMalformed(systemRaw(true), 'system input 不得携带记住选项');
  const threeOptions = systemRaw(false);
  threeOptions.questions[0].options.push({ label: 'Always allow' });
  rejectMalformed(threeOptions, 'system input 多余选项');
  const sysMulti = systemRaw(false);
  sysMulti.questions[0].multiSelect = true;
  rejectMalformed(sysMulti, 'system input multiSelect');

  // 普通问题、多选推荐与计划审核回归。
  const ordinary = api.pendingQuestions({ questions: [{
    id: 'many', question: '多项', header: '选择', multiSelect: true,
    options: [{ label: 'X（推荐）', description: 'x' }, { label: 'X' }, { label: 'Y' },
      { label: 'Z' }, { label: 'Z (Recommended)' }]
  }] })?.[0];
  assert.ok(ordinary, '普通问题回归');
  assert.equal(ordinary.approveLabel, '');
  assert.equal(ordinary.canSkip, true);
  assert.equal(ordinary.allowFreeText, true);
  assert.equal(ordinary.multiSelect, true);
  assert.equal(ordinary.planReview, false);
  assert.ok(!ordinary.approvalKind && !ordinary.rememberApprove && !ordinary.rememberReject && !ordinary.rejectLabel);
  assert.deepEqual(plain(api.normalizedAnswers([ordinary],
    [{ id: 'many', selected: ['X（推荐）', 'Z (Recommended)'], custom: ' 说明 ' }])),
    { answers: [{ id: 'many', selected: ['X（推荐）', 'Z (Recommended)'], custom: '说明' }] }, '普通多选推荐标签清洗回归');
  assert.equal(api.pendingQuestions({ questions: [{
    id: 'dup', question: '重复', options: [{ label: 'A' }, { label: 'A' }]
  }] }), undefined, '普通问题仍拒绝重复选项标签');

  const planRaw = {
    id: 'plan', question: 'Review?', detail: 'plan markdown',
    options: [{ label: 'Approve (Recommended)' }, { label: 'Keep planning' }],
    intent: { kind: 'plan-review', approve: 'Approve (Recommended)' }
  };
  const plan = api.pendingQuestions({ questions: [planRaw] })?.[0];
  assert.ok(plan, '计划审核回归');
  assert.equal(plan.planReview, true);
  assert.equal(plan.approveLabel, 'Approve (Recommended)');
  assert.equal(plan.choices.length, 2);
  assert.equal(plan.allowFreeText, true);
  assert.equal(plan.canSkip, false);
  assert.ok(!plan.approvalKind);
  assert.deepEqual(plain(api.normalizedAnswers([plan], [{ id: 'plan', selected: ['Approve (Recommended)'] }])),
    { answers: [{ id: 'plan', selected: ['Approve (Recommended)'] }] });
  assert.deepEqual(plain(api.normalizedAnswers([plan], [{ id: 'plan', selected: [], custom: '  请改方案  ' }])),
    { answers: [{ id: 'plan', selected: [], custom: '请改方案' }] });
}

function makeDraftQuestion(overrides = {}) {
  const choices = (overrides.remember === false
    ? [APP_ALLOW, APP_DENY]
    : [APP_ALLOW, APP_DENY, APP_REMEMBER_ALLOW, APP_REMEMBER_DENY])
    .map(label => ({ id: label, label, detail: '' }));
  const question = {
    id: 'cua-app-access', title: 'Allow computer use to control 微信?', header: '', detail: 'Scope detail',
    choices, multiSelect: false, allowFreeText: false, planReview: false, approveLabel: APP_ALLOW,
    canSkip: false, approvalKind: 'cua-app-access', rejectLabel: APP_DENY,
    rememberApprove: APP_REMEMBER_ALLOW, rememberReject: APP_REMEMBER_DENY,
    subjectName: '微信', subjectIcon: SAFE_ICON,
    displayQuestion: 'Allow access?', displayDetail: 'Scope detail', displayApprove: 'Allow'
  };
  if (overrides.remember === false) {
    delete question.rememberApprove;
    delete question.rememberReject;
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (key === 'remember') continue;
    question[key] = value;
  }
  return question;
}

function systemQuestion(overrides = {}) {
  const question = {
    id: 'cua-system-input', title: 'Allow keyboard and mouse?', header: '', detail: 'This session only',
    choices: [{ id: SYS_ALLOW, label: SYS_ALLOW, detail: '' }, { id: SYS_DENY, label: SYS_DENY, detail: '' }],
    multiSelect: false, allowFreeText: false, planReview: false, approveLabel: SYS_ALLOW,
    canSkip: false, approvalKind: 'cua-system-input', rejectLabel: SYS_DENY,
    displayQuestion: 'Allow keyboard and mouse?', displayDetail: 'This session only', displayApprove: 'Allow'
  };
  return Object.assign(question, overrides);
}

function discoverRemember(cardApi, source, question) {
  const names = Object.getOwnPropertyNames(cardApi.MobileQuestionDraft.prototype)
    .filter(name => /remember|persist/i.test(name) && !/^(can|has|is|should|allow|show|support)/i.test(name));
  let serial = 0;
  const fresh = () => {
    serial++;
    return cardApi.questionDraftFor({ id: 'event#probe' + serial + '#' + question.id, questions: [question] });
  };
  const booleanState = draft => {
    const out = {};
    for (const key of Object.keys(draft)) {
      if (typeof draft[key] === 'boolean') out[key] = draft[key];
    }
    return out;
  };
  for (const name of names) {
    const fn = cardApi.MobileQuestionDraft.prototype[name];
    if (typeof fn !== 'function') continue;
    const draft = fresh();
    const before = booleanState(draft);
    try {
      fn.call(draft, true);
    } catch (err) {
      continue;
    }
    const after = booleanState(draft);
    const changed = Object.keys(after).filter(key => after[key] !== before[key]);
    if (changed.length !== 1) continue;
    const flag = changed[0];
    const second = fresh();
    fn.call(second, true);
    const secondAfter = Boolean(second[flag]);
    if (secondAfter) return { name, flag, mode: 'set' };
    // 无参 toggle 忽略布尔实参时会再次翻转。
    return { name, flag, mode: 'toggle' };
  }
  assert.fail('缺少可用的记住切换方法');
}

async function verifyCard(cardApi, cardSource) {
  const discoveryQuestion = makeDraftQuestion();
  const info = discoverRemember(cardApi, cardSource, discoveryQuestion);
  const proto = cardApi.MobileQuestionDraft.prototype;
  const remember = (draft, on) => {
    if (info.mode === 'toggle') {
      if (Boolean(draft[info.flag]) !== on) proto[info.name].call(draft);
    } else {
      proto[info.name].call(draft, on);
    }
    assert.equal(Boolean(draft[info.flag]), on, '记住开关状态未切换为 ' + on);
  };
  const tryEnable = draft => {
    if (info.mode === 'toggle') proto[info.name].call(draft); else proto[info.name].call(draft, true);
  };
  let serial = 0;
  const draftFor = question => {
    serial++;
    return cardApi.questionDraftFor({ id: 'event#draft' + serial + '#' + question.id, questions: [question] });
  };
  const capture = () => {
    const sent = [];
    return { sent, send: async answers => { sent.push(plain(answers)); return true; } };
  };

  // 不得默认选择：即使标签带推荐后缀或可跳过，申请审批与 system input 初始都必须为空。
  const recommended = makeDraftQuestion({
    approveLabel: 'Allow (Recommended)',
    choices: [{ id: 'Allow (Recommended)', label: 'Allow (Recommended)', detail: '' },
      { id: APP_DENY, label: APP_DENY, detail: '' },
      { id: APP_REMEMBER_ALLOW, label: APP_REMEMBER_ALLOW, detail: '' },
      { id: APP_REMEMBER_DENY, label: APP_REMEMBER_DENY, detail: '' }]
  });
  for (const question of [recommended, systemQuestion({ approveLabel: 'Allow (Recommended)',
    choices: [{ id: 'Allow (Recommended)', label: 'Allow (Recommended)', detail: '' },
      { id: SYS_DENY, label: SYS_DENY, detail: '' }] })]) {
    const draft = draftFor(question);
    assert.deepEqual([...draft.selected], [], '审批不得默认选择');
    assert.equal(Boolean(draft[info.flag]), false, '记住开关默认关闭');
    assert.equal(draft.canSubmit(), false);
  }

  // 允许、拒绝原标签回传；展示文案不是答案标签。
  {
    const q = makeDraftQuestion();
    const allowDraft = draftFor(q);
    allowDraft.toggle(q.displayApprove);
    assert.deepEqual([...allowDraft.selected], [], '展示允许文案不得写入选择');
    allowDraft.toggle(APP_ALLOW);
    assert.deepEqual([...allowDraft.selected], [APP_ALLOW]);
    const allowOut = capture();
    await allowDraft.submit(allowOut.send);
    assert.deepEqual(allowOut.sent, [[{ id: q.id, selected: [APP_ALLOW] }]], '允许回传原标签');
    const denyDraft = draftFor(q);
    denyDraft.toggle(APP_DENY);
    assert.deepEqual([...denyDraft.selected], [APP_DENY]);
    const denyOut = capture();
    await denyDraft.submit(denyOut.send);
    assert.deepEqual(denyOut.sent, [[{ id: q.id, selected: [APP_DENY] }]], '拒绝回传原标签');
    const sys = systemQuestion();
    const sysAllow = draftFor(sys);
    sysAllow.toggle(SYS_ALLOW);
    const sysOut = capture();
    await sysAllow.submit(sysOut.send);
    assert.deepEqual(sysOut.sent, [[{ id: sys.id, selected: [SYS_ALLOW] }]], 'system input 允许回传原标签');
    const sysDeny = draftFor(sys);
    sysDeny.toggle(SYS_DENY);
    const sysDenyOut = capture();
    await sysDeny.submit(sysDenyOut.send);
    assert.deepEqual(sysDenyOut.sent, [[{ id: sys.id, selected: [SYS_DENY] }]], 'system input 拒绝回传原标签');
  }

  // 记住关闭时不能选中持久化标签；无 remember 字段时禁止打开记住。
  {
    const q = makeDraftQuestion();
    const off = draftFor(q);
    off.toggle(APP_REMEMBER_ALLOW);
    off.toggle(APP_REMEMBER_DENY);
    assert.deepEqual([...off.selected], [], '记住关闭时不得选择持久化动作');
    assert.equal(off.canSubmit(), false);
    for (const question of [makeDraftQuestion({ remember: false }), systemQuestion()]) {
      const draft = draftFor(question);
      tryEnable(draft);
      assert.equal(Boolean(draft[info.flag]), false, '无记住标签时禁止打开记住');
      draft.toggle(APP_REMEMBER_ALLOW);
      draft.toggle(APP_REMEMBER_DENY);
      assert.deepEqual([...draft.selected], [], '无记住标签时不得选择持久化动作');
      draft.toggle(question.approveLabel);
      const out = capture();
      await draft.submit(out.send);
      assert.deepEqual(out.sent, [[{ id: question.id, selected: [question.approveLabel] }]]);
    }
  }

  // 切换记住必须清空选择，并随后按记住后的原标签回传。
  {
    const q = makeDraftQuestion();
    const draft = draftFor(q);
    draft.toggle(APP_ALLOW);
    assert.deepEqual([...draft.selected], [APP_ALLOW]);
    remember(draft, true);
    assert.deepEqual([...draft.selected], [], '打开记住后必须清空已选');
    assert.equal(draft.canSubmit(), false);
    draft.toggle(APP_ALLOW);
    assert.deepEqual([...draft.selected], [], '记住打开时不得提交会话级允许标签');
    draft.toggle(APP_REMEMBER_ALLOW);
    assert.deepEqual([...draft.selected], [APP_REMEMBER_ALLOW]);
    const out = capture();
    await draft.submit(out.send);
    assert.deepEqual(out.sent, [[{ id: q.id, selected: [APP_REMEMBER_ALLOW] }]], '记住允许回传原标签');
  }
  {
    const q = makeDraftQuestion();
    const draft = draftFor(q);
    remember(draft, true);
    assert.deepEqual([...draft.selected], [], '打开记住不得预选');
    draft.toggle(APP_REMEMBER_DENY);
    assert.deepEqual([...draft.selected], [APP_REMEMBER_DENY]);
    remember(draft, false);
    assert.deepEqual([...draft.selected], [], '关闭记住后必须清空已选');
    assert.equal(draft.canSubmit(), false);
    draft.toggle(APP_DENY);
    const out = capture();
    await draft.submit(out.send);
    assert.deepEqual(out.sent, [[{ id: q.id, selected: [APP_DENY] }]], '关闭记住后拒绝回传会话级标签');
  }
  {
    const q = makeDraftQuestion();
    const draft = draftFor(q);
    remember(draft, true);
    draft.toggle(APP_REMEMBER_ALLOW);
    const out = capture();
    await draft.submit(out.send);
    assert.deepEqual(out.sent, [[{ id: q.id, selected: [APP_REMEMBER_ALLOW] }]]);
    const other = draftFor(q);
    assert.equal(Boolean(other[info.flag]), false, '记住状态按草稿隔离');
    assert.deepEqual([...other.selected], []);
  }

  // 审批不能自由文本或跳过。
  {
    const q = makeDraftQuestion();
    const draft = draftFor(q);
    draft.edit('Allow');
    assert.equal(draft.custom, '');
    assert.deepEqual([...draft.selected], []);
    const out = capture();
    await draft.submit(out.send, true);
    assert.equal(out.sent.length, 0, '审批不能跳过');
    draft.toggle(APP_ALLOW);
    draft.edit('附加条件');
    assert.equal(draft.custom, '');
    draft.skip = true;
    await draft.submit(out.send, true);
    assert.equal(out.sent.length, 0, '审批不能带自由文本或跳过提交');
  }

  // 普通问题与计划审核草稿回归。
  {
    const ordinary = {
      id: 'ordinary', title: '普通问题', header: '', detail: '', multiSelect: false, allowFreeText: true,
      planReview: false, approveLabel: '', canSkip: true,
      choices: [{ id: 'first (recommended)', label: 'first (recommended)', detail: '' },
        { id: 'second', label: 'second', detail: '' }]
    };
    const draft = draftFor(ordinary);
    assert.deepEqual([...draft.selected], ['first (recommended)'], '普通问题保留推荐初选');
    draft.toggle('second');
    assert.deepEqual([...draft.selected], ['second']);
    draft.edit('  补充  ');
    assert.deepEqual([...draft.selected], []);
    const out = capture();
    await draft.submit(out.send);
    assert.deepEqual(out.sent, [[{ id: 'ordinary', selected: [], custom: '补充' }]], '普通问题自由输入回归');

    const plan = {
      id: 'plan', title: '审核方案', header: '', detail: 'plan', multiSelect: false, allowFreeText: true,
      planReview: true, approveLabel: 'Approve (Recommended)', canSkip: false,
      choices: [{ id: 'Approve (Recommended)', label: 'Approve (Recommended)', detail: '' },
        { id: 'Keep planning', label: 'Keep planning', detail: '' }]
    };
    const planDraft = draftFor(plan);
    assert.deepEqual([...planDraft.selected], [], '计划审核仍不得默认选择');
    planDraft.edit('  请调整步骤  ');
    const planOut = capture();
    await planDraft.submit(planOut.send);
    assert.deepEqual(planOut.sent, [[{ id: 'plan', selected: [], custom: '请调整步骤' }]], '计划审核修改意见回归');
  }

  assert.equal(typeof cardApi.subjectIconUri, 'function', '缺少远端图标校验方法 subjectIconUri');
  assert.equal(cardApi.subjectIconUri(SAFE_ICON), SAFE_ICON, '合法 PNG data URL 可渲染');
  assert.equal(cardApi.subjectIconUri('  ' + SAFE_JPEG + '  '), SAFE_JPEG, '合法 JPEG data URL 去空白后渲染');
  for (const unsafe of [
    'https://example.com/app.png', 'http://example.com/app.png', 'javascript:alert(1)',
    'file:///data/local/tmp/app.png', 'data:image/svg+xml;base64,PHN2Zz4=',
    'data:image/png;base64,iVBORw0KGgo=', 'data:image/png;base64,' + 'A'.repeat(32),
    'data:image/png;base64,iVBORw0KGgo' + '!'.repeat(20),
    'data:image/png;base64,iVBORw0KGgo' + 'A'.repeat(70000)
  ]) {
    assert.equal(cardApi.subjectIconUri(unsafe), '', '非法远端图标必须丢弃: ' + unsafe.slice(0, 40));
  }
  assert.equal(cardApi.subjectIconUri(undefined), '');
  const component = cardSource.slice(cardSource.indexOf('@Component'));
  for (const field of ['approvalKind', 'rejectLabel', 'rememberApprove', 'rememberReject', 'subjectName',
    'subjectIcon', 'displayQuestion', 'displayDetail', 'displayApprove']) {
    assert.ok(component.includes(field), '待答卡视图未接入字段 ' + field);
  }
  assert.match(component, /subjectIconUri\(question\.subjectIcon\)/, '远端图标必须经安全校验后进入视图');
  assert.match(component, /Image\(this\.approvalSubjectIcon\(\)\)/, '远端图标必须通过 Image 渲染');
  const call = new RegExp('(?:this\\.draft|draft)\\.' + info.name + '\\s*\\(');
  assert.match(component, call, '卡片视图未接线记住切换方法 ' + info.name);
  return info;
}

async function verify(sources = load()) {
  const groupApi = compileGroup(sources);
  verifyQuestionGroup(groupApi);
  const cardApi = compileCard(sources.card);
  return verifyCard(cardApi, sources.card);
}

function mutate(source, search, replacement, label) {
  const next = source.replace(search, replacement);
  assert.notEqual(next, source, '自测未命中变异 ' + label);
  return next;
}

const sources = load();
const info = await verify(sources);
if (process.argv.includes('--self-test')) {
  const expectFail = async (mutant, label) => {
    await assert.rejects(() => verify(mutant), assert.AssertionError, '自测未检出回归 ' + label);
  };
  const groupCases = [
    ['!option.label.trim() || labels.has(option.label)', '!option.label.trim()', '选项标签唯一'],
    ['if (approve === reject || !labels.has(reject))', 'if (false)', '缺少或非法拒绝标签']
  ];
  for (const [before, after, label] of groupCases) {
    const group = mutate(sources.group, before, after, label);
    await expectFail({ ...sources, group }, label);
  }
  const labelLine = mutate(sources.group, 'if (question.approveLabel) { return label; }',
    'if (false) { return label; }', '审批原标签回传');
  await expectFail({ ...sources, group: labelLine }, '审批原标签回传');

  const initialBlock = sources.card.match(/^function initialAnswer\([\s\S]*?^}/m)?.[0];
  assert.ok(initialBlock, '缺少 initialAnswer');
  const presetBlock = mutate(initialBlock, 'const selected: string[] = [];',
    'const selected: string[] = question.choices.length > 0 ? [question.choices[0].id] : [];', '审批默认选择');
  await expectFail({ ...sources, card: sources.card.replace(initialBlock, presetBlock) }, '审批默认选择');

  const methodPattern = new RegExp('^  (?:private )?(?:async )?' + info.name + '\\([\\s\\S]*?^  \\}', 'm');
  const methodBlock = sources.card.match(methodPattern)?.[0];
  assert.ok(methodBlock, '缺少记住切换方法块 ' + info.name);
  const staleBlock = mutate(methodBlock, /this\.selected\s*=\s*\[\s*\];/, '', '切换记住不清空选择');
  await expectFail({ ...sources, card: sources.card.replace(methodBlock, staleBlock) }, '切换记住不清空选择');

  const iconCard = mutate(sources.card, 'Image(this.approvalSubjectIcon())',
    'Text(this.approvalSubjectIcon())', '远端图标视图');
  await expectFail({ ...sources, card: iconCard }, '远端图标视图');
}
console.log('PASS 手机申请访问审批：cua-app-access 与 cua-system-input 投影/原标签答案/记住切换清空/无记住禁持久化/拒绝允许/畸形拒绝/远端图标/普通问题计划回归');