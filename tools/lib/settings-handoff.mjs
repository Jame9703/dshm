import { createHash } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const settingsHandoffFile = 'node_modules/@deepseek-ai/dsh-client-ui-settings-general/lib/client.js';
/**
 * 【2026-12-09 复核（alpha.3）】换版后这条钉会红，必须先复核再改：两处插入锚点各命中一次且
 * 逐字节相同；补丁体依赖的 `ctx.slots.entries(` / `shellInstance.actions.openSection(` /
 * `settings.section` 都在；与 alpha.2 的差异是上游功能增长（88,593 → 100,412 字节）。
 */
const upstreamHash = '31205a19e649d54e1ad72b9d36f3c43eee3b4383876bd293f106963fc5cc78ab';
const marker = 'DSHM_SETTINGS_HANDOFF';
const hook = '__DSHM_OPEN_WORKSPACE_SETTINGS__';
const nav = '"aria-current":row.id===active?`true`:void 0,';
const lifecycle = '},SettingsRoot);return()=>{disposeCommand();disposeSlot()}}));';
const changes = [
  [nav, nav + '"data-dsh-settings-section":row.id,'],
  [lifecycle, `},SettingsRoot);
      /* ${marker} */
      let settingsOwnerActive = true;
      const openWorkspaceSettings = (sectionId) => {
        if (!settingsOwnerActive || window !== window.top || globalThis.${hook} !== openWorkspaceSettings ||
            typeof sectionId !== "string" || sectionId.length === 0 ||
            !ctx.slots.entries("settings.section").some(entry => entry.options.id === sectionId)) return false;
        shellInstance.actions.openSection(sectionId);
        return true;
      };
      if (window === window.top) globalThis.${hook} = openWorkspaceSettings;
      return () => {
        settingsOwnerActive = false;
        if (globalThis.${hook} === openWorkspaceSettings) delete globalThis.${hook};
        disposeCommand();
        disposeSlot();
      }}));`],
];

function replaceOne(source, before, after) {
  if (source.split(before).length !== 2) throw new Error('Review WebUI settings handoff anchor: ' + before.slice(0, 80));
  return source.replace(before, () => after);
}

export function settingsHandoffSource(source, enabled = true) {
  let original = source;
  if (source.includes(marker)) {
    /*
     * 【幂等：标记在就跳过】同一份文件还会被 settings-no-doc 补丁改（pack-core 里本步骤在它之前，
     * 但失败重跑时树里两个补丁都在）。此时"反推回 stock 再验哈希"必然对不上，会把重跑卡死。
     * 标记存在即视为已打；**若将来改 changes 的补丁体，要先删 dist/core/work 让树回到 stock**。
     */
    return source;
  }
  if (createHash('sha256').update(original).digest('hex') !== upstreamHash) {
    throw new Error('Review upstream WebUI settings handoff sources');
  }
  if (!enabled) return original;
  return changes.reduce((text, [before, after]) => replaceOne(text, before, after), original);
}

/*
 * 原生嵌入的三种载体（settings 设置分区 / right-dock 右坞页签 / main-panel 原版 main 面板）
 * 都不该在这块 WebView 里起 onboarding：它属于桌面工作区的首启引导，不是插件正文的一部分。
 * 模式字符串与 `hostcore/plugins/dshm-native-plugin-surface/lib/client.js` 的 MODE_* 一一对应。
 */
const onboardingHook = 'onboardingActive=useSessions(state=>{';
const settingsOnlyGuard = '/* DSHM_EMBED_SKIP_ONBOARDING */if(globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_MODE__==="settings")return false;';
const onboardingGuard = '/* DSHM_EMBED_SKIP_ONBOARDING */if(["settings","right-dock","main-panel"].includes(globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_MODE__))return false;';

export function settingsEmbedOnboardingSource(source) {
  const embedded = onboardingHook + onboardingGuard;
  if (source.includes(embedded)) return source;
  const previous = onboardingHook + settingsOnlyGuard;
  return source.includes(previous) ? replaceOne(source, previous, embedded) : replaceOne(source, onboardingHook, embedded);
}

export function patchSettingsHandoff(stage) {
  const file = join(stage, settingsHandoffFile);
  const current = readFileSync(file, 'utf8');
  const next = settingsEmbedOnboardingSource(settingsHandoffSource(current));
  if (current === next) return;
  const pending = file + '.dshm-' + process.pid + '.tmp';
  writeFileSync(pending, next);
  renameSync(pending, file);
}
