#!/usr/bin/env node
/**
 * 门禁：手机后台任务标签（bash 命令）独立复制、输出单独复制、展示/复制脱敏与过期回调。
 *
 * 覆盖：
 *   1) MobileBackgroundJobs.ets 顶层生产逻辑在 VM 中直接编译回放：label/detail/output
 *      脱敏、ANSI 控制序列清理（复用 MobileCommandResult.ets 与 MobileAnsi.ets），
 *      JobCopyGuard 的 mounted/active、currentJob 身份、输出切换与折叠态代次；
 *   2) 任务列表与任务详情共用 JobHeader 的 WebUiIcon COPY 独立入口，停止仍走确认框，
 *      输出复制保留独立按钮并经 copyOutput 守卫；
 *   3) mobile_jobs.json 保留“复制输出”并新增“复制命令”；
 *   4) --self-test 对内存副本注入变异并确认全部判红。
 *
 * 只用合成数据和合成密钥，不访问主机、任务日志、设备或网络。
 * 用法：node tools/check-mobile-job-copy.mjs [--self-test]
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const ROOT = new URL('../', import.meta.url);
const FILES = {
  component: 'phone/src/main/ets/mobile/MobileBackgroundJobs.ets',
  secret: 'phone/src/main/ets/mobile/MobileSecretDisplay.ets',
  ansi: 'phone/src/main/ets/mobile/MobileAnsi.ets',
  result: 'phone/src/main/ets/mobile/MobileCommandResult.ets',
  resources: 'phone/src/main/resources/base/element/mobile_jobs.json'
};
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/;
const read = rel => readFileSync(new URL(rel, ROOT), 'utf8').replace(/\r\n?/g, '\n');
const squash = text => text.replace(/\s+/g, ' ').trim();
const copy = value => JSON.parse(JSON.stringify(value));

function compile(component, secret, ansi, result) {
  const marker = component.indexOf('@Component');
  assert.ok(marker > 0, '缺少组件边界');
  const logic = component.slice(0, marker);
  for (const name of ['jobIdentity', 'jobDisplayLabel', 'jobCopyLabel', 'jobHasDetail',
    'jobDisplayDetail', 'jobOutputCopy', 'class JobCopyGuard']) {
    assert.ok(logic.includes(name), '生产逻辑缺少 ' + name);
  }
  assert.match(result, /(?:^|\n)export function visibleOutput\s*\(/, 'MobileCommandResult 须导出 visibleOutput');
  assert.match(result, /(?:^|\n)export function commandRuns\s*\(/, 'MobileCommandResult 须导出 commandRuns');
  const helperStart = result.indexOf('function skipCsi(');
  const helperEnd = result.indexOf('\nfunction foreground(', helperStart);
  assert.ok(helperStart > 0 && helperEnd > helperStart, 'MobileCommandResult 缺少输出清理函数边界');
  const helpers = result.slice(helperStart, helperEnd);
  assert.ok(helpers.includes('function commandRuns('), '切出的清理函数缺少 commandRuns');
  const code = [ansi, secret, helpers, logic].join('\n')
    .replace(/^import .*;$/gm, '')
    .replaceAll('export ', '');
  const api = runInNewContext(stripTypeScriptTypes(code) + '\n({ maskedDisplay, visibleOutput, commandRuns, ' +
    'jobIdentity, jobDisplayLabel, jobCopyLabel, jobHasDetail, jobDisplayDetail, jobOutputCopy, jobTimeRange, outputErrorLabel, JobCopyGuard })',
    { jobIsLive: j => ['running','stopping'].includes(j.status), $r: s=>s, Light: { TEXT: '#000000', TEXT_SECONDARY: '#666666', DANGER: '#cc0000', SUCCESS: '#008000',
      WARNING: '#b36b00', ACCENT: '#0057d9' }, isNativeDark: () => false });
  return api;
}

const TOKEN = 'ghp_' + 'A1b2'.repeat(9);
const job = (id = 'job-1', patch = {}) => ({
  id, kind: 'bash', label: 'npm run build', status: 'running', startedAt: 100, owner: 'session-1',
  jobScope: 7, canObserve: true, canStop: false, ...patch
});
const other = job('job-2', { label: 'second job', startedAt: 200 });
const output = (jobId, text, patch = {}) => ({
  jobId, text, loading: false, done: false, truncated: false, error: '', ...patch
});

function verify(sources) {
  const { component, secret, ansi, result, resources } = sources;
  const api = compile(component, secret, ansi, result);
  const mask = value => api.maskedDisplay(value);
  const maskedToken = TOKEN.slice(0, 8) + '*'.repeat(TOKEN.length - 8);
  assert.equal(mask(TOKEN), maskedToken, '合成密钥必须按 .52 规则脱敏');
  assert.equal(mask('echo ' + TOKEN), 'echo ' + maskedToken);

  // 展示与复制：label / detail / output 全部脱敏，空标签不提供复制。
  const secretJob = job('job-1', { label: 'curl -H "Authorization: ' + TOKEN + '" https://x.test' });
  const secretLabel = api.jobCopyLabel(secretJob);
  assert.equal(secretLabel.includes(TOKEN), false);
  assert.equal(secretLabel, mask(secretJob.label));
  assert.equal(api.jobDisplayLabel(secretJob), mask(secretJob.label));
  assert.equal(api.jobCopyLabel(job('job-1', { label: '' })), '');
  assert.equal(api.jobCopyLabel(job('job-1', { label: '   ' })), '');
  assert.equal(api.jobDisplayLabel(job('job-1', { label: '' })), 'bash');
  assert.equal(api.jobDisplayLabel(job('job-1', { label: '  ', kind: TOKEN })), mask(TOKEN));
  assert.equal(api.jobCopyLabel(job('job-1', { label: '  ' })), '');
  assert.equal(api.jobCopyLabel(job('job-1', { label: 'echo ok' })), 'echo ok');
  const url = 'curl https://user:supersecret@host.test/path';
  const maskedUrl = api.jobDisplayLabel(job('job-1', { label: url }));
  assert.equal(maskedUrl.includes('supersecret'), false);
  assert.ok(maskedUrl.includes('curl https://user:'));
  assert.ok(maskedUrl.includes('@host.test/path'));

  assert.equal(api.jobHasDetail(job('job-1')), false);
  assert.equal(api.jobDisplayDetail(job('job-1')), '');
  assert.equal(api.jobDisplayDetail(job('job-1', { progress: '1/3 ' + TOKEN })), mask('1/3 ' + TOKEN));
  assert.equal(api.jobDisplayDetail(job('job-1', { detail: 'step ' + TOKEN })), mask('step ' + TOKEN));
  assert.equal(api.jobDisplayDetail(job('job-1', { progress: '', detail: 'step ' + TOKEN })), mask('step ' + TOKEN));
  assert.equal(api.jobDisplayDetail(job('job-1', { progress: '1/3', detail: 'step ' + TOKEN })), '1/3');
  assert.equal(api.jobHasDetail(job('job-1', { detail: 'exit code: 3', exitCode: 3 })), false);
  assert.equal(api.jobDisplayDetail(job('job-1', { detail: 'exit code: 3', exitCode: 3 })), '');
  assert.equal(api.jobDisplayDetail(job('job-1', { detail: 'exit code: 0', exitCode: 0 })), '');
  assert.equal(api.jobDisplayDetail(job('job-1', { detail: 'exit code: 2', exitCode: 3 })), 'exit code: 2');

  const start = new Date(2026,4,3,21,4,7).getTime();
  const completed = {startedAt:start,finishedAt:start+5000,status:'completed'};
  assert.equal(api.jobTimeRange(completed),'05/03 21:04:07 – 21:04:12');
  assert.equal(api.jobTimeRange({...completed,finishedAt:new Date(2026,4,4,1,2,3).getTime()}),
    '05/03 21:04:07 – 05/04 01:02:03');
  assert.equal(api.jobTimeRange({...completed,status:'running'}),'05/03 21:04:07');
  assert.equal(api.jobTimeRange({...completed,startedAt:NaN}),'');
  assert.equal(api.outputErrorLabel('denied'),'app.string.mobile_jobs_read_denied');
  assert.equal(api.outputErrorLabel('not-found'),'app.string.mobile_jobs_missing');
  assert.equal(api.outputErrorLabel('other'),'app.string.mobile_jobs_stream_error');
  assert.equal(api.jobOutputCopy(undefined, false), '');
  assert.equal(api.jobOutputCopy(output('job-1', ''), false), '');
  const outSecret = output('job-1', 'line\n' + TOKEN + '\n' + url);
  const copiedOutput = api.jobOutputCopy(outSecret, false);
  assert.equal(copiedOutput.includes(TOKEN), false);
  assert.equal(copiedOutput.includes('supersecret'), false);
  assert.equal(copiedOutput, mask(outSecret.text));
  const half = 'same ' + TOKEN + '\n';
  const twin = output('job-1', half + half, { duplicateChannel: true, done: true });
  assert.equal(twin.text.length / 2, half.length);
  assert.equal(api.jobOutputCopy(twin, false), mask(half));
  assert.equal(api.jobOutputCopy(twin, true), mask(half + half));
  assert.notEqual(api.jobOutputCopy(twin, false), api.jobOutputCopy(twin, true));
  const plainTwin = output('job-1', 'abab', { duplicateChannel: false });
  assert.equal(api.jobOutputCopy(plainTwin, false), 'abab', '未标记双路时不得折叠');

  // ANSI：先清除颜色/控制序列，再脱敏；展示/复制均不得包含控制字符。
  const ansiOut = output('job-1', '\x1b[1;31mRed ' + TOKEN + '\x1b[0m\n');
  const ansiCopy = api.jobOutputCopy(ansiOut, false);
  assert.equal(ansiCopy, 'Red ' + maskedToken + '\n', 'ANSI 色码须先清理再脱敏');
  assert.equal(ansiCopy.includes('\x1b'), false);
  assert.doesNotMatch(ansiCopy, CONTROL);
  const oscOut = output('job-1', '\x1b]0;title\x07A\x1b]8;;https://x.test\x1b\\B\x9b32mC\x1b[0m\r\n');
  const oscCopy = api.jobOutputCopy(oscOut, false);
  assert.equal(oscCopy, 'ABC\n', 'OSC 标题/链接与 8 位 CSI 均须清理');
  assert.doesNotMatch(oscCopy, CONTROL);

  // 颜色打断合成密钥：去掉色码后仍须识别为完整密钥并脱敏。
  const brokenToken = TOKEN.slice(0, 4) + '\x1b[31m' + TOKEN.slice(4, 16) + '\x1b[0m' +
    '\x1b[92m' + TOKEN.slice(16) + '\x1b[0m';
  const brokenOut = output('job-1', 'token=' + brokenToken + '\nnext');
  const brokenCopy = api.jobOutputCopy(brokenOut, false);
  assert.equal(brokenCopy, 'token=' + maskedToken + '\nnext', '颜色打断的密钥清理色码后仍须整体脱敏');
  assert.equal(brokenCopy.includes(TOKEN), false);
  assert.doesNotMatch(brokenCopy, CONTROL);
  assert.equal(api.visibleOutput(brokenToken), maskedToken, '复用 MobileCommandResult.visibleOutput');

  // 复制结果不得残留 C0/CSI/OSC/普通控制符与双向控制符。
  const controlsOut = output('job-1', '\x00\x07\x1b[2Jok\x1b[0m\x08\x7f\u202e' + TOKEN);
  const controlsCopy = api.jobOutputCopy(controlsOut, false);
  assert.equal(controlsCopy, 'ok' + maskedToken);
  assert.doesNotMatch(controlsCopy, CONTROL);

  // ANSI 双路去重与折叠/展开：折叠取单份清洁文本，展开保留两份清洁文本。
  const ansiHalf = '\x1b[31mone ' + TOKEN + '\x1b[0m\n';
  const ansiTwin = output('job-1', ansiHalf + ansiHalf, { duplicateChannel: true, done: true });
  const ansiFolded = api.jobOutputCopy(ansiTwin, false);
  const ansiExpanded = api.jobOutputCopy(ansiTwin, true);
  assert.equal(ansiTwin.text.length, ansiHalf.length * 2);
  assert.equal(ansiFolded, 'one ' + maskedToken + '\n', 'ANSI 双路输出折叠后须清洁并脱敏');
  assert.equal(ansiExpanded, ('one ' + maskedToken + '\n').repeat(2), '展开后保留两份清洁文本');
  assert.notEqual(ansiFolded, ansiExpanded);
  assert.doesNotMatch(ansiFolded, CONTROL);
  assert.doesNotMatch(ansiExpanded, CONTROL);
  const ansiTwinTicketGuard = new api.JobCopyGuard();
  const ansiJob = job('job-1');
  ansiTwinTicketGuard.update([ansiJob], true, true);
  ansiTwinTicketGuard.syncOutput('job-1', 'done', false);
  const ansiFoldedTicket = ansiTwinTicketGuard.outputTicket(ansiTwin, false);
  assert.ok(ansiFoldedTicket);
  assert.equal(ansiFoldedTicket.mode, 'fold');
  assert.equal(ansiFoldedTicket.text, ansiFolded);
  assert.doesNotMatch(ansiFoldedTicket.text, CONTROL);
  ansiTwinTicketGuard.syncOutput('job-1', 'done', true);
  assert.equal(ansiTwinTicketGuard.acceptOutput(ansiFoldedTicket), false, '折叠/展开切换后旧输出票据过期');
  const ansiExpandedTicket = ansiTwinTicketGuard.outputTicket(ansiTwin, true);
  assert.ok(ansiExpandedTicket);
  assert.equal(ansiExpandedTicket.text, ansiExpanded);
  assert.doesNotMatch(ansiExpandedTicket.text, CONTROL);

  // 复制/展示不得改写原始输出文本，原文仍保留真实控制码。
  const originalRaw = '\x1b[31m' + TOKEN + '\x1b[0m\nraw\x1b[2J';
  const originalOut = output('job-1', originalRaw, { duplicateChannel: true, done: true });
  const originalSnapshot = JSON.stringify(originalOut);
  api.jobOutputCopy(originalOut, false);
  api.jobOutputCopy(originalOut, true);
  assert.equal(JSON.stringify(originalOut), originalSnapshot, '复制/展示不得改写原始输出对象');
  assert.equal(originalOut.text, originalRaw, '原始输出文本须保持不变');
  assert.match(originalOut.text, /\x1b\[/, '原始输出仍保留真实 ANSI 控制码');

  // JobCopyGuard：mounted/active、currentJob 身份、输出切换代次与过期回调。
  const guard = new api.JobCopyGuard();
  const live = job('job-1');
  guard.update([live, other], true, false);
  assert.equal(guard.labelTicket(live), undefined, '未挂载不可复制');
  guard.update([live, other], true, true);
  // 从 mounted=false 变为 true 会推进生命周期代次，旧票据不可用。
  const staleEmpty = { text: 'x', token: 0, kind: 'label', target: api.jobIdentity(live), mode: 'label' };
  assert.equal(guard.acceptLabel(staleEmpty), false);

  const secretGuard = new api.JobCopyGuard();
  secretGuard.update([secretJob, other], true, true);
  const secretTicket = secretGuard.labelTicket(secretJob);
  assert.ok(secretTicket, '可复制命令标签');
  assert.equal(secretTicket.kind, 'label');
  assert.equal(secretTicket.mode, 'label');
  assert.equal(secretTicket.target, api.jobIdentity(secretJob));
  assert.equal(secretTicket.text, secretLabel);
  assert.equal(secretTicket.text.includes(TOKEN), false);
  assert.equal(secretGuard.acceptLabel(secretTicket), true);
  // 输出切换不影响标签复制（标签不依赖输出代次）。
  assert.equal(secretGuard.syncOutput('job-1', 'stream', false), true);
  assert.equal(secretGuard.acceptLabel(secretTicket), true);

  let labelTicket = guard.labelTicket(live);
  assert.ok(labelTicket, '可复制命令标签');
  assert.equal(labelTicket.text, 'npm run build');
  assert.equal(labelTicket.target, api.jobIdentity(live));
  assert.equal(guard.acceptLabel(labelTicket), true);
  // 同一身份的新对象仍解析为 currentJob。
  const sameIdentity = copy(live);
  const sameTicket = guard.labelTicket(sameIdentity);
  assert.ok(sameTicket);
  assert.equal(sameTicket.text, 'npm run build');
  assert.equal(guard.acceptLabel(sameTicket), true);
  assert.equal(guard.syncOutput('job-1', 'stream', false), true);
  assert.equal(guard.acceptLabel(labelTicket), true);
  // 空标签 / 空白标签不产生票据。
  assert.equal(guard.labelTicket(job('job-3', { label: '' })), undefined);
  guard.update([live, other, job('job-3', { label: '' })], true, true);
  assert.equal(guard.labelTicket(job('job-3', { label: '' })), undefined);
  guard.update([live, other], true, true);

  // 行身份变化（scope/owner/startedAt/kind 或删除）使旧票据过期。
  for (const patch of [{ jobScope: 8 }, { owner: 'session-2' }, { startedAt: 101 }, { kind: 'pwsh' }]) {
    const changed = guard.labelTicket(live);
    assert.ok(changed);
    guard.update([{ ...live, ...patch }, other], true, true);
    assert.equal(guard.acceptLabel(changed), false);
    assert.equal(guard.labelTicket(live), undefined);
    guard.update([live, other], true, true);
  }
  const removedTicket = guard.labelTicket(live);
  guard.update([other], true, true);
  assert.equal(guard.acceptLabel(removedTicket), false);
  assert.equal(guard.labelTicket(live), undefined);
  guard.update([live, other], true, true);

  // active / mounted 熄灭期间及之后，旧回调都必须过期。
  const inactiveTicket = guard.labelTicket(live);
  assert.ok(inactiveTicket);
  guard.update([live, other], false, true);
  assert.equal(guard.labelTicket(live), undefined, 'active=false 不可复制');
  assert.equal(guard.acceptLabel(inactiveTicket), false, '失活后旧标签回调过期');
  guard.update([live, other], true, true);
  assert.equal(guard.acceptLabel(inactiveTicket), false, '重新激活后旧标签回调仍过期');
  const hiddenTicket = guard.labelTicket(live);
  assert.ok(hiddenTicket);
  guard.update([live, other], true, false);
  assert.equal(guard.labelTicket(live), undefined, 'mounted=false 不可复制');
  assert.equal(guard.acceptLabel(hiddenTicket), false, '离屏后旧标签回调过期');
  guard.update([live, other], true, true);
  assert.equal(guard.acceptLabel(hiddenTicket), false);
  // 标签票据不能当输出票据用，反之亦然。
  labelTicket = guard.labelTicket(live);
  assert.ok(labelTicket);
  assert.equal(guard.acceptOutput(labelTicket), false);

  // 输出：须已同步、任务仍在 currentJob 列表且可见文本非空。
  assert.equal(guard.syncOutput('job-1', 'stream', false), false, '同一任务重复同步不算切换');
  const out1 = output('job-1', 'first ' + TOKEN);
  let outTicket = guard.outputTicket(out1, false);
  assert.ok(outTicket, '输出可复制');
  assert.equal(outTicket.kind, 'output');
  assert.equal(outTicket.target, 'job-1');
  assert.equal(outTicket.mode, 'fold');
  assert.equal(outTicket.text, mask(out1.text));
  assert.equal(outTicket.text.includes(TOKEN), false);
  assert.equal(guard.acceptOutput(outTicket), true);
  assert.equal(guard.acceptLabel(outTicket), false);

  // 重复同步同阶段不推进代次；阶段变化（opened/done/error）使旧回调过期。
  guard.syncOutput('job-1', 'stream', false);
  assert.equal(guard.acceptOutput(outTicket), true);
  guard.syncOutput('job-1', 'loading', false);
  assert.equal(guard.acceptOutput(outTicket), false, '阶段切换后旧输出回调过期');
  assert.equal(guard.outputTicket(out1, false)?.token, outTicket.token + 1);
  outTicket = guard.outputTicket(out1, false);
  guard.syncOutput('job-1', 'done', false);
  assert.equal(guard.acceptOutput(outTicket), false);

  // 折叠/展开态改变代次，旧票据过期，模式不匹配不可复制。
  const twinOut = output('job-1', half + half, { duplicateChannel: true, done: true });
  guard.syncOutput('job-1', 'done', false);
  const folded = guard.outputTicket(twinOut, false);
  assert.ok(folded);
  assert.equal(folded.text, mask(half));
  assert.equal(guard.outputTicket(twinOut, true), undefined, '模式未同步前不可复制展开态');
  guard.syncOutput('job-1', 'done', true);
  assert.equal(guard.acceptOutput(folded), false, '折叠态切换后旧回调过期');
  assert.equal(guard.outputTicket(twinOut, false), undefined);
  const expanded = guard.outputTicket(twinOut, true);
  assert.ok(expanded);
  assert.equal(expanded.mode, 'both');
  assert.equal(expanded.text, mask(half + half));
  assert.equal(guard.acceptOutput(expanded), true);

  // 切换输出任务：返回 switched=true，折叠态重置为 fold，旧任务票据过期。
  const oldOutputTicket = guard.outputTicket(twinOut, true);
  assert.ok(oldOutputTicket);
  assert.equal(guard.syncOutput('job-2', 'stream', true), true);
  assert.equal(guard.acceptOutput(oldOutputTicket), false, '切换输出后旧回调过期');
  assert.equal(guard.outputTicket(twinOut, true), undefined, '旧任务输出不再可复制');
  assert.equal(guard.outputTicket(output('job-2', 'second'), true), undefined, '切换后折叠态被重置');
  const out2 = output('job-2', 'second');
  const ticket2 = guard.outputTicket(out2, false);
  assert.ok(ticket2);
  assert.equal(ticket2.target, 'job-2');
  assert.equal(ticket2.mode, 'fold');
  assert.equal(guard.acceptOutput(ticket2), true);
  assert.equal(guard.syncOutput('job-2', 'stream', false), false);
  assert.equal(guard.acceptOutput(ticket2), true);
  // 输出所属任务不在 rows 中不可复制/不接受。
  guard.update([live], true, true);
  assert.equal(guard.outputTicket(out2, false), undefined);
  assert.equal(guard.acceptOutput(ticket2), false);
  guard.update([live, other], true, true);

  // 关闭输出、空输出、任务不匹配。
  guard.syncOutput('', '', false);
  assert.equal(guard.outputTicket(out2, false), undefined);
  assert.equal(guard.acceptOutput(ticket2), false);
  assert.equal(guard.syncOutput('job-1', 'stream', false), true);
  assert.equal(guard.outputTicket(output('job-1', ''), false), undefined);
  assert.equal(guard.outputTicket(output('job-2', 'x'), false), undefined);
  assert.equal(guard.outputTicket(undefined, false), undefined);
  guard.syncOutput('job-1', 'stream', false);
  const activeTicket = guard.outputTicket(output('job-1', 'ok'), false);
  assert.ok(activeTicket);
  assert.equal(guard.acceptOutput(activeTicket), true);
  guard.update([live, other], false, true);
  assert.equal(guard.outputTicket(output('job-1', 'ok'), false), undefined);
  assert.equal(guard.acceptOutput(activeTicket), false);
  guard.update([live, other], true, true);
  assert.equal(guard.acceptOutput(activeTicket), false, '重新激活后旧输出回调仍过期');
  const remountTicket = guard.outputTicket(output('job-1', 'ok'), false);
  assert.ok(remountTicket);
  guard.update([live, other], true, false);
  assert.equal(guard.acceptOutput(remountTicket), false);
  guard.update([live, other], true, true);
  assert.equal(guard.acceptOutput(remountTicket), false, '重新挂载后旧输出回调仍过期');
  const finalTicket = guard.outputTicket(output('job-1', 'ok'), false);
  assert.ok(finalTicket);
  assert.equal(guard.acceptOutput(finalTicket), true);
  assert.equal(guard.acceptOutput({ ...finalTicket, mode: 'both' }), false, '票据模式须匹配');
  assert.equal(guard.acceptOutput({ ...finalTicket, target: 'job-2' }), false, '票据目标须匹配');

  // 组件接线：列表/详情共用 JobHeader，COPY 图标独立入口，停止仍确认，输出复制独立守卫。
  assert.match(component, /import \{ maskedDisplay \} from '\.\/MobileSecretDisplay';/);
  assert.match(component, /import \{ actionButtonMaterial, copyText, immersiveMaterialSupported \} from 'platform';/);
  assert.doesNotMatch(component, /copyMobileText/, '不得绕过过期守卫直接复制');
  assert.match(component, /@Prop @Watch\('syncOutput'\) output: JobOutput \| undefined = undefined;/);
  const headerStart = component.indexOf('JobHeader(job: SessionJob) {');
  const headerEnd = component.indexOf('private visibleOutput()', headerStart);
  assert.ok(headerStart > 0 && headerEnd > headerStart, '缺少 JobHeader');
  const header = component.slice(headerStart, headerEnd);
  assert.ok(squash(header).includes('Text(jobDisplayLabel(job))'), '标题须脱敏展示');
  assert.ok(squash(header).includes('if (jobHasDetail(job)) { Text(jobDisplayDetail(job))'), '细节须脱敏展示');
  assert.equal(header.includes('Text(job.label'), false, '标题不得直出原始 label');
  assert.equal(header.includes('Text(job.progress'), false, '细节不得直出原始 progress/detail');
  assert.ok(header.includes('WebUiGlyph.COPY'), '标签复制入口须使用 WebUiIcon COPY');
  const copyButton = header.match(/Button\(\{ type: ButtonType\.Circle \}\) \{\s*WebUiIcon\(\{ glyph: WebUiGlyph\.COPY[\s\S]*?\.onClick\(\(\): void => \{ this\.copyLabel\(job\); \}\)/);
  assert.ok(copyButton, '缺少标签独立复制按钮');
  assert.equal(copyButton[0].includes('confirmStop'), false, '复制按钮不得触发停止');
  assert.equal(copyButton[0].includes('stopConfirmed'), false);
  assert.equal(copyButton[0].includes('inspect'), false, '复制按钮不得误触列表展开/详情');
  assert.match(copyButton[0], /\.accessibilityText\(\$r\('app\.string\.mobile_jobs_copy_label'\)\)/);
  assert.ok(header.includes('this.confirmStop(job);'), '停止按钮仍走确认');
  assert.equal(header.includes('Button($r(\'app.string.mobile_jobs_stop\'))'), true);
  assert.ok(squash(header).includes('.backgroundColor(Light.DANGER_SOFT)'), '停止保持独立危险样式');
  assert.ok(header.includes('mobile_jobs_copy_label'), '标签复制有独立无障碍文案');
  // 列表与详情都调用 JobHeader。
  const listAt = component.indexOf('List({ space: 8 })');
  assert.ok(listAt > 0 && component.slice(listAt).includes('this.JobHeader(job)'));
  const detailStart = component.indexOf('@Builder\n  OutputView()');
  const detailEnd = component.indexOf('build()', detailStart);
  assert.ok(detailStart > 0 && detailEnd > detailStart);
  const detail = component.slice(detailStart, detailEnd);
  assert.match(detail,/if \(this\.output\?\.truncated\) \{[^}]*mobile_jobs_gap[^}]*\}\s*if \(this\.output\?\.error\) \{[^}]*outputErrorLabel/);
  assert.ok(component.includes('Span(run.text).fontColor(runColor(run.color))'));
  assert.ok(component.includes('commandRuns(jobRawOutput(out, this.showBoth), this.cleanOutput)'));
  assert.ok(detail.includes('this.JobHeader(item)'), '任务详情须复用 JobHeader 复制入口');
  assert.ok(detail.includes('this.JobHeader(item)'));
  assert.ok(detail.includes('this.copyOutput();'), '详情输出复制走独立守卫');
  assert.ok(detail.includes("$r('app.string.mobile_jobs_copy')"), '保留复制输出独立入口');
  assert.equal(detail.includes('copyText('), false, '详情模板不得直接复制');
  assert.ok(squash(component).includes('private visibleOutput(): string { return jobOutputCopy(this.output, this.showBoth); }'),
    '输出展示/复制须走可见文本脱敏');
  assert.equal((component.match(/copyText\(ticket\.text\)/g) || []).length, 2, '标签与输出分别发起受守卫复制');
  assert.ok(squash(component).includes('if (!this.copyGuard.acceptLabel(ticket)) { return; }'));
  assert.ok(squash(component).includes('if (!this.copyGuard.acceptOutput(ticket)) { return; }'));
  assert.ok(squash(component).includes("message: jobDisplayLabel(job),"), '停止确认消息须脱敏');
  assert.equal(component.includes('job.label || job.kind'), false, '所有 label 展示/复制须经过脱敏函数');
  assert.equal(component.includes('job.progress ||'), false, '所有 progress/detail 展示须经过脱敏函数');
  assert.ok(component.includes('this.copyGuard.syncOutput(jobId, phase, this.showBoth)'), '输出变化须同步守卫');
  assert.ok(component.includes('this.copyGuard.update(this.rows, this.active, this.mounted)'), '行/激活/挂载变化须同步守卫');
  assert.ok(component.includes('this.copyGuard.update(this.rows, this.active, this.mounted);'), '输出变化也刷新守卫状态');
  assert.ok(component.includes('this.toggleStreams();'), '折叠切换须刷新输出代次');
  const toggleBlock = component.match(/private toggleStreams\(\): void \{[\s\S]*?\n  \}/);
  assert.ok(toggleBlock, '缺少折叠切换逻辑');
  assert.ok(toggleBlock[0].includes('this.showBoth = !this.showBoth;'));
  assert.ok(toggleBlock[0].includes('this.syncOutput();'), '折叠切换须同步输出守卫');
  // 不改变原有刷新、任务跟随、停止确认与定时器语义。
  assert.ok(component.includes('this.onRefresh();'), '保留原刷新入口');
  assert.ok(component.includes('this.onInspect(job)'), '保留任务跟随入口');
  assert.ok(component.includes('if (this.follow) { this.scroller.scrollEdge(Edge.Bottom); }'), '保留输出跟随');
  assert.ok(component.includes('.onReachEnd((): void => { this.follow = true; })'));
  assert.ok(component.includes('jobTickerNeeded(this.rows)'));
  assert.ok(component.includes('onStopRequest(latest)'));
  assert.ok(component.includes('.enabled(this.stopEnabled(job))'));

  // 资源：保留复制输出，新增独立复制命令。
  const json = JSON.parse(resources);
  assert.ok(Array.isArray(json.string), '资源格式应为 string 数组');
  const names = json.string.map(entry => entry.name);
  assert.equal(new Set(names).size, names.length, '资源名不得重复');
  const value = name => json.string.find(entry => entry.name === name)?.value;
  assert.equal(value('mobile_jobs_copy'), '复制输出');
  assert.equal(value('mobile_jobs_copy_label'), '复制命令');
  for (const entry of json.string) {
    assert.equal(typeof entry.value, 'string');
    assert.ok(entry.value.length > 0, entry.name + ' 不得为空');
  }

  return api;
}

const sources = {
  component: read(FILES.component),
  secret: read(FILES.secret),
  ansi: read(FILES.ansi),
  result: read(FILES.result),
  resources: read(FILES.resources)
};
verify(sources);

if (process.argv.includes('--self-test')) {
  const mutate = (base, patches) => {
    let text = base;
    for (const [from, to] of patches) {
      assert.ok(text.includes(from), '变异目标缺失: ' + from);
      text = text.replace(from, to);
    }
    return text;
  };
  const m = (name, from, to) => [name, [[from, to]]];
  const componentMutations = [
    m('标签展示不脱敏',
      'return maskedDisplay(job.label.trim().length > 0 ? job.label : job.kind);',
      'return job.label.trim().length > 0 ? job.label : job.kind;'),
    m('标签复制不脱敏',
      "return job.label.trim().length > 0 ? maskedDisplay(job.label) : '';",
      "return job.label.trim().length > 0 ? job.label : '';"),
    m('细节展示不脱敏', 'return maskedDisplay(raw);', 'return raw;'),
    m('输出复制不脱敏', 'return visibleOutput(visible);', 'return visible;'),
    m('输出复制先脱敏后清ANSI', 'return visibleOutput(visible);', 'return maskedDisplay(visible);'),
    m('输出忽略折叠',
      'const visible: string = output?.duplicateChannel && !showBoth ? data.slice(0, data.length / 2) : data;',
      'const visible: string = data;'),
    m('标签票据不校验生命周期',
      "|| ticket.kind !== 'label' || ticket.token !== this.life",
      "|| ticket.kind !== 'label'"),
    m('标签票据不校验 currentJob',
      'return this.rows.some((entry: SessionJob): boolean => jobIdentity(entry) === ticket.target);',
      'return true;'),
    m('输出票据不校验任务',
      'if (!this.ready() || !output || !this.outputJob || output.jobId !== this.outputJob) { return undefined; }',
      'if (!this.ready() || !output || !this.outputJob) { return undefined; }'),
    m('输出票据不校验行存在',
      'if (!this.rows.some((entry: SessionJob): boolean => entry.id === output.jobId)) { return undefined; }',
      'if (output.jobId.length < 0) { return undefined; }'),
    m('输出票据不校验模式',
      'if (mode !== this.outputMode) { return undefined; }',
      'if (mode.length < 0) { return undefined; }'),
    m('输出变化不推进代次',
      'if (key !== this.outputKey) {\n      this.outputKey = key;\n      this.token += 1;',
      'if (key.length < 0) {\n      this.outputKey = key;\n      this.token += 1;'),
    m('生命周期变化不推进代次',
      'if (before !== this.ready()) {',
      'if (before && before !== this.ready()) {'),
    m('切换输出不重置折叠态',
      "this.outputMode = !switched && showBoth ? 'both' : 'fold';",
      "this.outputMode = showBoth ? 'both' : 'fold';"),
    m('失效不返回切换标志',
      'const switched: boolean = jobId !== this.outputJob;',
      'const switched: boolean = false;'),
    m('输出票据不校验代次',
      "ticket.kind === 'output' && ticket.token === this.token",
      "ticket.kind === 'output'"),
    m('输出票据不校验模式匹配',
      '&& this.outputJob === ticket.target && this.outputMode === ticket.mode',
      '&& this.outputJob === ticket.target'),
    m('输出票据不校验任务仍在列表',
      '&& this.outputMode === ticket.mode\n      && this.rows.some((entry: SessionJob): boolean => entry.id === ticket.target);',
      '&& this.outputMode === ticket.mode;'),
    m('标题直出原始 label', 'Text(jobDisplayLabel(job))', 'Text(job.label || job.kind)'),
    m('复制按钮换图标',
      'WebUiIcon({ glyph: WebUiGlyph.COPY, iconSize: 15',
      'WebUiIcon({ glyph: WebUiGlyph.TERMINAL, iconSize: 15'),
    m('复制按钮误触停止',
      '.onClick((): void => { this.copyLabel(job); })',
      '.onClick((): void => { this.confirmStop(job); })'),
    m('复制回调不检查标签守卫',
      'if (!this.copyGuard.acceptLabel(ticket)) { return; }', 'if (false) { return; }'),
    m('复制回调不检查输出守卫',
      'if (!this.copyGuard.acceptOutput(ticket)) { return; }', 'if (false) { return; }'),
    m('输出按钮绕过守卫',
      '.onClick((): void => { this.copyOutput(); })',
      '.onClick((): void => { copyMobileText(this.getUIContext(), this.visibleOutput()); })'),
    m('移除输出监听',
      "@Prop @Watch('syncOutput') output: JobOutput | undefined = undefined;",
      '@Prop output: JobOutput | undefined = undefined;'),
    m('停止确认消息不脱敏',
      'message: jobDisplayLabel(job),', 'message: job.label || job.kind,'),
    m('折叠切换不同步代次',
      'this.showBoth = !this.showBoth;\n    this.syncOutput();',
      'this.showBoth = !this.showBoth;'),
    m('详情不复用 JobHeader', 'this.JobHeader(item)', 'this.JobHeader(job)')
  ];
  let count = 0;
  for (const [name, patches] of componentMutations) {
    const broken = { ...sources, component: mutate(sources.component, patches) };
    assert.throws(() => verify(broken), assert.AssertionError, name);
    count++;
  }
  for (const [name, patches] of [
    ['密钥不脱敏', [["const masked: string = text.substring(start, start + keep) +\n      text.substring(start + keep, end).replace(/[^\\r\\n]/g, '*');",
      'const masked: string = value;']]]
  ]) {
    const broken = { ...sources, secret: mutate(sources.secret, patches) };
    assert.throws(() => verify(broken), assert.AssertionError, name);
    count++;
  }
  for (const [name, patches] of [
    ['ANSI 控制序列未清除',
      [['return maskedDisplay(stripAnsi(value)', 'return maskedDisplay(value']]]
  ]) {
    const broken = { ...sources, result: mutate(sources.result, patches) };
    assert.throws(() => verify(broken), assert.AssertionError, name);
    count++;
  }
  for (const [name, patches] of [
    ['复制命令文案丢失', [['"name": "mobile_jobs_copy_label",\n      "value": "复制命令"',
      '"name": "mobile_jobs_copy_label",\n      "value": ""']]],
    ['复制输出文案被改', [['"value": "复制输出"', '"value": "复制命令"']]]
  ]) {
    const broken = { ...sources, resources: mutate(sources.resources, patches) };
    assert.throws(() => verify(broken), assert.AssertionError, name);
    count++;
  }
  console.log('PASS ' + count + ' 项后台任务复制变异检查');
}
console.log('PASS 后台任务标签独立复制、输出单独复制、脱敏展示/复制与过期回调');