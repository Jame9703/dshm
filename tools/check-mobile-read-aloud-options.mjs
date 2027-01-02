#!/usr/bin/env node
/**
 * 纯 VM 门禁：朗读服务选项（C05，对照 WebUI ReadAloudSettings 的端侧版本）。
 *
 * 隔离 VM 执行 ReadAloudOptions.ets：系统离线音色列表、online 不可用拦截、male→moss 归并、
 * online 回退女声与提示、语言固定 zh-CN、TextReader 能力状态行、系统语音与云语音边界说明、
 * 入口摘要；静态核对原生设置子页/本地偏好/Shell 试听与切换接线。不构建、不播放音频。
 * 用法：node tools/check-mobile-read-aloud-options.mjs [--self-test]
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const ROOT = new URL('../', import.meta.url);
const read = rel => readFileSync(new URL(rel, ROOT), 'utf8');
const source = read('appstate/src/main/ets/model/ReadAloudOptions.ets').replaceAll('\r\n', '\n');
const store = read('phone/src/main/ets/mobile/MobileReadAloudStore.ets').replaceAll('\r\n', '\n');
const page = read('phone/src/main/ets/mobile/MobileReadAloudSettings.ets').replaceAll('\r\n', '\n');
const shell = read('phone/src/main/ets/mobile/MobileShell.ets').replaceAll('\r\n', '\n');
const platform = read('platform/src/main/ets/system/ReadAloud.ets').replaceAll('\r\n', '\n');

const NAMES = ['READ_ALOUD_DEFAULT_VOICE', 'READ_ALOUD_LANGUAGE', 'READ_ALOUD_SAMPLE_TEXT', 'READ_ALOUD_VOICES',
  'storedReadAloudVoice', 'effectiveReadAloudVoice', 'readAloudVoiceOption', 'readAloudVoiceLabel',
  'readAloudVoiceDetail', 'readAloudVoiceAvailable', 'readAloudVoiceNeedsDownload', 'readAloudSelectionProblem',
  'readAloudVoiceNotice', 'readAloudStatusLine', 'readAloudLanguageLine', 'readAloudServiceNote',
  'readAloudVoiceSummary'];

function load(text) {
  const code = stripTypeScriptTypes(text).replaceAll('export ', '');
  return runInNewContext(code + `\n({ ${NAMES.join(', ')} })`, { console });
}

const eq = (actual, expected, msg) => assert.deepEqual(
  actual === undefined ? undefined : JSON.parse(JSON.stringify(actual)),
  expected === undefined ? undefined : JSON.parse(JSON.stringify(expected)), msg);

function verify(arkts) {
  const P = load(arkts);
  assert.equal(P.READ_ALOUD_DEFAULT_VOICE, 'female');
  assert.equal(P.READ_ALOUD_LANGUAGE, 'zh-CN');
  assert.ok(P.READ_ALOUD_SAMPLE_TEXT.length > 0);
  eq(P.READ_ALOUD_VOICES.map(v => v.id), ['female', 'moss', 'online']);
  eq(P.READ_ALOUD_VOICES.map(v => v.available), [true, true, false], 'online 必须标记为不可用');
  eq(P.READ_ALOUD_VOICES.map(v => v.needsDownload), [false, true, false], '仅 moss 首次需要下载系统语音包');
  for (const v of P.READ_ALOUD_VOICES) {
    assert.ok(v.engineLabel.includes('系统离线'), '所有音色都属于系统离线语音：' + v.id);
  }

  // 持久化音色规整：male 旧别名归并到 moss；未知/空回退默认女声
  assert.equal(P.storedReadAloudVoice('male'), 'moss');
  assert.equal(P.storedReadAloudVoice('moss'), 'moss');
  assert.equal(P.storedReadAloudVoice(' female '), 'female');
  assert.equal(P.storedReadAloudVoice('online'), 'online');
  assert.equal(P.storedReadAloudVoice(''), 'female');
  assert.equal(P.storedReadAloudVoice('cloud-stella'), 'female');

  // 实际生效：online 不可用按离线女声；moss 保留
  assert.equal(P.effectiveReadAloudVoice('moss'), 'moss');
  assert.equal(P.effectiveReadAloudVoice('male'), 'moss');
  assert.equal(P.effectiveReadAloudVoice('female'), 'female');
  assert.equal(P.effectiveReadAloudVoice('online'), 'female');
  assert.equal(P.effectiveReadAloudVoice('weird'), 'female');

  // 选项/标签/详情/能力
  assert.equal(P.readAloudVoiceOption('male').id, 'moss');
  assert.equal(P.readAloudVoiceOption('nope').id, 'female', '未知值按默认女声投影');
  assert.ok(P.readAloudVoiceLabel('female').includes('女声'));
  assert.ok(P.readAloudVoiceLabel('moss').includes('MOSS'));
  assert.equal(P.readAloudVoiceDetail('nope'), P.readAloudVoiceDetail('female'), '未知值详情按默认女声');
  assert.equal(P.readAloudVoiceAvailable('female'), true);
  assert.equal(P.readAloudVoiceAvailable('online'), false);
  assert.equal(P.readAloudVoiceAvailable('nope'), true, '未知值按默认女声可用');
  assert.equal(P.readAloudVoiceNeedsDownload('moss'), true);
  assert.equal(P.readAloudVoiceNeedsDownload('female'), false);
  assert.equal(P.readAloudVoiceNeedsDownload('online'), false);

  // 选择拦截：online 不可选；未知不可选；female/moss 可选
  assert.ok(P.readAloudSelectionProblem('online').includes('在线音色暂不可用'));
  assert.equal(P.readAloudSelectionProblem('nope'), '', '未知值已归并为默认女声');
  assert.equal(P.readAloudSelectionProblem('female'), '');
  assert.equal(P.readAloudSelectionProblem('moss'), '');
  assert.equal(P.readAloudSelectionProblem('male'), '', '旧别名 male 指向可用的 moss');

  // 旧保存值提示
  assert.ok(P.readAloudVoiceNotice('online').includes('离线女声'));
  assert.ok(P.readAloudVoiceNotice('male').includes('MOSS'));
  assert.equal(P.readAloudVoiceNotice('female'), '');
  assert.equal(P.readAloudVoiceNotice('moss'), '');

  // 状态行与语言说明
  assert.ok(P.readAloudStatusLine(true).includes('TextReader'));
  assert.ok(P.readAloudStatusLine(false).includes('Core TTS') && P.readAloudStatusLine(false).includes('离线'));
  assert.ok(P.readAloudLanguageLine().includes('zh-CN') && P.readAloudLanguageLine().includes('不可切换'));

  // 系统语音 vs 云语音边界：不得把云端 stella/tide 当成本机可选
  const note = P.readAloudServiceNote();
  assert.ok(note.includes('系统离线语音') && note.includes('云端朗读') && note.includes('stella') && note.includes('未接入'));

  // 摘要
  assert.ok(P.readAloudVoiceSummary('female').includes('小艺女声'));
  assert.ok(P.readAloudVoiceSummary('moss').includes('MOSS'));
  assert.ok(P.readAloudVoiceSummary('male').includes('MOSS'));
  assert.ok(P.readAloudVoiceSummary('online').includes('不可用') && P.readAloudVoiceSummary('online').includes('离线女声'));
}

function verifyWiring(shellText = shell, pageText = page, storeText = store) {
  // 平台层暴露能力探测，不改变 setVoice 已有语义
  assert.ok(platform.includes('supportsTextReader(): boolean {\n    return this.textReaderAvailable();\n  }'), 'ReadAloud 需暴露 TextReader 能力探测');
  // 本地偏好存储：同步读、写后 flush，只存音色名
  for (const item of [
    "const STORE_NAME: string = 'dshm_mobile_read_aloud_v1';",
    'export function readStoredReadAloudVoice(context: common.Context): string',
    'export async function writeStoredReadAloudVoice(context: common.Context, voice: string): Promise<boolean>',
    'store.putSync(VOICE_KEY, normalized);',
    'await store.flush();',
    'return storedReadAloudVoice(raw);'
  ]) {
    assert.ok(storeText.includes(item), 'MobileReadAloudStore 缺少：' + item);
  }
  assert.ok(!storeText.includes('READ_ALOUD_SAMPLE_TEXT') && !/\btext\s*:/.test(storeText), '偏好存储不保存朗读文本');
  // 子页接线
  for (const item of [
    'export struct MobileReadAloudSettings',
    'readAloudServiceNote()',
    'readAloudStatusLine(this.textReaderAvailable)',
    'readAloudLanguageLine()',
    'readAloudSelectionProblem(id)',
    'readAloudVoiceSummary(this.selected)',
    'readAloudVoiceNotice(this.currentVoice)',
    'READ_ALOUD_VOICES',
    'this.applyVoice(id)',
    'togglePreview: () => void = (): void => {};',
    'serial !== this.opSerial',
    '不读取任何会话内容',
    '不会启动麦克风或收音'
  ]) {
    assert.ok(pageText.includes(item), 'MobileReadAloudSettings 缺少：' + item);
  }
  assert.ok(!/\bany\b/.test(pageText), '子页不得使用 any');
  assert.ok(!pageText.includes('this.readAloud') && !pageText.includes('ReadAloud.sharedInstance'), '子页不直接接触朗读引擎');
  // Shell 接线
  for (const item of [
    "import { MobileReadAloudSettings } from './MobileReadAloudSettings';",
    "import { readStoredReadAloudVoice, writeStoredReadAloudVoice } from './MobileReadAloudStore';",
    'this.readAloudTextReader = this.readAloud.supportsTextReader();',
    'private initReadAloudVoice(): void {',
    'private async applyReadAloudVoice(voice: string): Promise<string> {',
    'const problem: string = readAloudSelectionProblem(voice);',
    'ok = await this.readAloud.setVoice(effective);',
    'this.readAloudVoice = effective;',
    'saved = await writeStoredReadAloudVoice(getContext(this), effective);',
    'private toggleReadAloudPreview(): void {',
    'const outcome = this.readAloud.start(ctx, READ_ALOUD_SAMPLE_TEXT, false, callback);',
    'private stopReadAloudPreview(): void {',
    "this.DeviceMethodRow('朗读服务', 'readaloud', false)",
    "if (this.devicePage === 'readaloud') {\n        return '系统离线语音的音色、语言与试听';\n      }",
    "return '选择朗读服务、耳机语音或无线调试';",
    "MobileReadAloudSettings({\n              currentVoice: this.readAloudVoice,\n              previewing: this.readAloudPreviewing,\n              textReaderAvailable: this.readAloudTextReader,",
    'applyVoice: (voice: string): Promise<string> => this.applyReadAloudVoice(voice),',
    "Text(this.readAloudPreviewing ? '停止试听' : '试听当前音色')",
    'this.stopReadAloudPreview();\n    this.devicePage = \'\';'
  ]) {
    assert.ok(shellText.includes(item), 'MobileShell 缺少：' + item);
  }
  // 试听不得读取会话内容、不得触碰麦克风/听写
  const preview = shellText.slice(shell.indexOf('private toggleReadAloudPreview(): void {'), shell.indexOf('private stopReadAloudPreview(): void {'));
  assert.ok(preview.includes('READ_ALOUD_SAMPLE_TEXT') && !preview.includes('visibleReply') && !preview.includes('Dictation') && !preview.includes('StartListening'), '试听只用固定示例句');
  assert.ok(preview.includes('this.stopReadAloud();'), '试听前停止消息朗读，避免双播');
  assert.ok(preview.includes("if (!ctx) { callback('failed'); return; }"), '缺少上下文时试听必须复位状态');
  assert.ok(preview.includes("if (outcome === 'unavailable' || outcome === 'empty') { callback('failed'); }"), '试听无法开始时必须复位状态');
  const apply = shellText.slice(shell.indexOf('private async applyReadAloudVoice'), shell.indexOf('private toggleReadAloudPreview(): void {'));
  assert.ok(apply.includes('if (!ok) {') && apply.includes('if (!saved) {'), '切换/保存失败必须回传原因并保留原音色');
}

verify(source);
verifyWiring();
if (process.argv.includes('--self-test')) {
  const mutations = [
    ['available: false,\n    needsDownload: false,\n    engineLabel: \'系统离线语音（回退女声）\'', 'available: true,\n    needsDownload: false,\n    engineLabel: \'系统离线语音（回退女声）\''],
    ["if (text === 'moss' || text === 'male') {", "if (text === 'moss') {"],
    ["const text: string = raw.trim();", "const text: string = 'female';"],
    ["return stored === 'moss' ? 'moss' : 'female';", "return stored === 'online' ? 'online' : stored;"],
    ["return '在线音色暂不可用：当前系统朗读仅支持离线合成，请选择系统离线音色。';", "return '';"],
    ['return `当前音色：${readAloudVoiceLabel(effective)}`;', 'return \'当前音色\';']
  ];
  for (const [before, after] of mutations) {
    const mutated = source.replace(before, after);
    assert.notEqual(mutated, source, '变异失效 ' + before);
    assert.throws(() => verify(mutated), assert.AssertionError, '未检出回归 ' + before);
  }
  const shellMutations = [
    ['ok = await this.readAloud.setVoice(effective);', 'ok = true;'],
    ['saved = await writeStoredReadAloudVoice(getContext(this), effective);', 'saved = true;'],
    ['if (outcome === \'unavailable\' || outcome === \'empty\') { callback(\'failed\'); }', '']
  ];
  for (const [before, after] of shellMutations) {
    const mutated = shell.replace(before, after);
    assert.notEqual(mutated, shell, '变异失效 ' + before);
    let failed = false;
    try { verifyWiring(mutated); } catch (err) { failed = err instanceof assert.AssertionError || err?.name === 'AssertionError'; }
    assert.ok(failed, '未检出回归 ' + before);
  }
  console.log('PASS 朗读服务选项自检，全部 ' + (mutations.length + shellMutations.length) + ' 项变异均已检出');
} else {
  console.log('PASS 朗读服务选项：系统离线音色/不可用拦截/旧别名归并/语言与边界说明、本地偏好与试听接线');
}
