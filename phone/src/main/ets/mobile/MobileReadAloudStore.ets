/**
 * 朗读音色的本地偏好存储（C05，无 UI）。
 *
 * 只保存系统音色名（female / moss / online 原样保留由界面决定是否提示回退），
 * 不保存任何朗读文本、会话内容或音频。读取失败或非法值回退默认女声。
 */
import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { storedReadAloudVoice } from 'appstate';

const STORE_NAME: string = 'dshm_mobile_read_aloud_v1';
const VOICE_KEY: string = 'voice';

/** 读取已保存的朗读音色；无记录或异常回退默认女声。 */
export function readStoredReadAloudVoice(context: common.Context): string {
  try {
    const store: preferences.Preferences = preferences.getPreferencesSync(context, { name: STORE_NAME });
    const raw: preferences.ValueType = store.getSync(VOICE_KEY, '');
    if (typeof raw !== 'string' || raw.length === 0) {
      return storedReadAloudVoice('');
    }
    return storedReadAloudVoice(raw);
  } catch (_err) {
    return storedReadAloudVoice('');
  }
}

/** 写入朗读音色偏好；仅接受已知音色名，写盘失败返回 false。 */
export async function writeStoredReadAloudVoice(context: common.Context, voice: string): Promise<boolean> {
  const normalized: string = storedReadAloudVoice(voice);
  if (normalized !== 'female' && normalized !== 'moss' && normalized !== 'online') {
    return false;
  }
  try {
    const store: preferences.Preferences = preferences.getPreferencesSync(context, { name: STORE_NAME });
    store.putSync(VOICE_KEY, normalized);
    await store.flush();
    return true;
  } catch (_err) {
    return false;
  }
}
