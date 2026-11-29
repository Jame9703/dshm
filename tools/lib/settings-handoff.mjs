import { createHash } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const settingsHandoffFile = 'node_modules/@deepseek-ai/dsh-client-ui-settings-general/lib/client.js';
const upstreamHash = 'ea276c71253d4f91b2117d954d10da25afcbdc98338b7c53ee80c672aa2950da';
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
    for (const [before, after] of changes.toReversed()) original = replaceOne(original, after, before);
  }
  if (createHash('sha256').update(original).digest('hex') !== upstreamHash) {
    throw new Error('Review upstream WebUI settings handoff sources');
  }
  if (!enabled) return original;
  return changes.reduce((text, [before, after]) => replaceOne(text, before, after), original);
}

export function patchSettingsHandoff(stage) {
  const file = join(stage, settingsHandoffFile);
  const current = readFileSync(file, 'utf8');
  const next = settingsHandoffSource(current);
  if (current === next) return;
  const pending = file + '.dshm-' + process.pid + '.tmp';
  writeFileSync(pending, next);
  renameSync(pending, file);
}
