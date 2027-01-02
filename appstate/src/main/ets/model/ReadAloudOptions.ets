/**
 * 手机端朗读服务选项（C05，对照 WebUI `ReadAloudSettings` 与 DSHM 端侧朗读扩展 `ReadAloud.ets`）。
 *
 * 【系统语音 vs 云语音】本机朗读只使用系统 Speech Kit（TextReader）与 Core Speech Kit
 * （textToSpeech 离线合成），属于**系统离线语音**，文本不出设备（选用系统下载的音色包亦然）。
 * WebUI 的云端朗读服务（`dsh-read-aloud`，音色 stella / tide，需登录 DeepSeek 账号或
 * API Key，按账号额度计费）是另一项云端能力，本机端侧朗读未接入，也不在手机端设置里
 * 冒充可选。这里只投影本机真实可用的系统音色、语言、可用状态与试听文案。
 *
 * 纯函数、零运行时依赖，供手机端设置页与 VM 门禁共用。
 */

/** Host 侧持久化的默认音色（与原生 `ReadAloud` 缺省一致） */
export const READ_ALOUD_DEFAULT_VOICE: string = 'female';
/** 本机朗读固定语言（原生 TextReader / Core TTS 均写死 zh-CN） */
export const READ_ALOUD_LANGUAGE: string = 'zh-CN';
/** 试听固定文案（纯文本，不含 Markdown；不访问用户会话内容） */
export const READ_ALOUD_SAMPLE_TEXT: string = '你好，这是 DSHM 的朗读试听。';

/** 一个系统朗读音色选项 */
export interface ReadAloudVoiceOption {
  id: string;
  label: string;
  detail: string;
  /** 当前系统能力下是否可选 */
  available: boolean;
  /** 首次使用是否可能下载系统语音包 */
  needsDownload: boolean;
  /** 实际发声的引擎类型（系统离线语音） */
  engineLabel: string;
}

/** 本机系统朗读可选音色（与 `ReadAloud.setVoice` 接受的名称一一对应）。 */
export const READ_ALOUD_VOICES: ReadAloudVoiceOption[] = [
  {
    id: 'female',
    label: '小艺女声（系统离线）',
    detail: '默认音色：优先系统 TextReader 朗读面板；设备不支持 TextReader 时回退到 Core TTS 离线女声。',
    available: true,
    needsDownload: false,
    engineLabel: '系统离线语音'
  },
  {
    id: 'moss',
    label: 'MOSS 男声（系统离线）',
    detail: '系统离线男声，走 Core TTS 播报；首次使用会下载系统语音包，下载失败则保留原音色。',
    available: true,
    needsDownload: true,
    engineLabel: '系统离线语音 · Core TTS'
  },
  {
    id: 'online',
    label: '在线小艺（当前不可用）',
    detail: 'TextReader 与 Core TTS 目前仅支持离线合成，在线音色不可用；实际按系统离线女声朗读。',
    available: false,
    needsDownload: false,
    engineLabel: '系统离线语音（回退女声）'
  }
];

/** 规整持久化的音色名：male 是 moss 的旧别名；未知值回退默认女声。 */
export function storedReadAloudVoice(raw: string): string {
  const text: string = raw.trim();
  if (text === 'moss' || text === 'male') {
    return 'moss';
  }
  if (text === 'online') {
    return 'online';
  }
  return READ_ALOUD_DEFAULT_VOICE;
}

/** 实际生效到引擎的音色：male/moss → moss；online 不可用按默认女声。 */
export function effectiveReadAloudVoice(id: string): string {
  const stored: string = storedReadAloudVoice(id);
  return stored === 'moss' ? 'moss' : 'female';
}

export function readAloudVoiceOption(id: string): ReadAloudVoiceOption | undefined {
  const stored: string = storedReadAloudVoice(id);
  for (let i = 0; i < READ_ALOUD_VOICES.length; i++) {
    if (READ_ALOUD_VOICES[i].id === stored) {
      return READ_ALOUD_VOICES[i];
    }
  }
  return undefined;
}

export function readAloudVoiceLabel(id: string): string {
  const option: ReadAloudVoiceOption | undefined = readAloudVoiceOption(id);
  return option === undefined ? id : option.label;
}

export function readAloudVoiceDetail(id: string): string {
  const option: ReadAloudVoiceOption | undefined = readAloudVoiceOption(id);
  return option === undefined ? '' : option.detail;
}

export function readAloudVoiceAvailable(id: string): boolean {
  const option: ReadAloudVoiceOption | undefined = readAloudVoiceOption(id);
  return option !== undefined && option.available;
}

export function readAloudVoiceNeedsDownload(id: string): boolean {
  const option: ReadAloudVoiceOption | undefined = readAloudVoiceOption(id);
  return option !== undefined && option.needsDownload;
}

/** 选择某个音色前的问题拦截；空串表示可选。 */
export function readAloudSelectionProblem(id: string): string {
  const option: ReadAloudVoiceOption | undefined = readAloudVoiceOption(id);
  if (option === undefined) {
    return '未知的朗读音色。';
  }
  if (!option.available) {
    return '在线音色暂不可用：当前系统朗读仅支持离线合成，请选择系统离线音色。';
  }
  return '';
}

/** 当前已保存音色的提示（旧别名 / 不可用在线音色需要如实说明）。 */
export function readAloudVoiceNotice(saved: string): string {
  const text: string = saved.trim();
  if (text === 'online') {
    return '此前选择的是在线音色，但本机仅支持系统离线合成，实际按默认离线女声朗读。';
  }
  if (text === 'male') {
    return '旧版 male 音色已归并为 MOSS 系统离线男声。';
  }
  return '';
}

/** 设备朗读能力状态行：TextReader 面板可用 / 缺失时回退离线 TTS。 */
export function readAloudStatusLine(hasTextReader: boolean): string {
  return hasTextReader
    ? '系统朗读可用：优先使用系统 TextReader 播放面板，失败时自动回退离线 TTS。'
    : '本机缺少 TextReader 能力：朗读将使用 Core TTS 离线播报（无系统播放面板），仍可正常试听与停止。';
}

/** 语言说明：原生只写死中文普通话，不支持在端侧切换其它语言。 */
export function readAloudLanguageLine(): string {
  return `朗读语言：中文普通话（${READ_ALOUD_LANGUAGE}）；当前仅支持中文，语言不可切换。`;
}

/** 系统语音与云语音的边界说明。 */
export function readAloudServiceNote(): string {
  return '手机端朗读使用系统离线语音（Speech Kit / Core TTS），不连接云端朗读服务。WebUI 的云端朗读（stella / tide 音色，需 DeepSeek 账号或 API Key、按账号额度计费）属于另一项服务，本机未接入，也不在此处提供其音色。';
}

/** 入口 / 当前音色摘要。 */
export function readAloudVoiceSummary(saved: string): string {
  const effective: string = effectiveReadAloudVoice(saved);
  const stored: string = storedReadAloudVoice(saved);
  if (stored === 'online') {
    return '当前音色：在线小艺不可用，按离线女声朗读';
  }
  return `当前音色：${readAloudVoiceLabel(effective)}`;
}
