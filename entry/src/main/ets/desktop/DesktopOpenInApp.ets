// Nameable applications and failure copy from the bundled open-in-app client.
const APPLICATION_IDS: Set<string> = new Set<string>([
  'finder', 'explorer', 'filemanager', 'cursor', 'vscode',
  'vscodeinsiders', 'windsurf', 'zed', 'sublimetext', 'xcode',
  'androidstudio', 'intellij', 'pycharm', 'webstorm', 'phpstorm',
  'goland', 'rider', 'rustrover', 'fork', 'sourcetree',
  'github', 'tower', 'gitkraken', 'smartgit', 'sublimemerge',
  'ghostty', 'warp', 'iterm', 'kitty', 'terminal',
  'windowsterminal', 'gitbash', 'gnometerminal', 'konsole'
]);

const OPEN_ERRORS: Record<string, string> = {
  'zh': '打开失败，请重试',
  'en': 'Could not open. Try again.',
  'ja': '開けませんでした。もう一度お試しください。',
  'es': 'No se pudo abrir. Intentar otra vez.',
  'fr': "Impossible d'ouvrir. Essayer à nouveau.",
  'de': 'Konnte nicht geöffnet werden. Versuchen Sie es erneut.',
  'ru': 'Не удалось открыть. Попробуйте еще раз.',
  'pt': 'Não foi possível abrir. Tente novamente.',
};

export function desktopOpenInAppFirst(apps: string[]): string {
  return apps.find((id: string): boolean => APPLICATION_IDS.has(id)) ?? '';
}

export function desktopOpenInAppError(locale: string): string {
  return OPEN_ERRORS[locale] ?? OPEN_ERRORS['en'];
}
