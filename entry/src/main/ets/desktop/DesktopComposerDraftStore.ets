import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { getArray, getNumber, getString, parseJson } from 'connection';
import { desktopNormalizeDraftCommand, EMPTY_DESKTOP_DRAFT, sameDesktopDraft } from './DesktopDraftReferences';
import type { DesktopComposerDraft, DesktopDraftReference } from './DesktopDraftReferences';

const PREFERENCES: string = 'dshm_desktop_composer_drafts';
const REFERENCE_KINDS: Set<string> = new Set<string>(['file', 'directory', 'session', 'skill', 'quote', 'command']);

interface StoredDesktopComposerDraft {
  version: number;
  text: string;
  references: DesktopDraftReference[];
}

export function readDesktopComposerDraft(raw: string): DesktopComposerDraft {
  if (!raw) { return EMPTY_DESKTOP_DRAFT; }
  const encoded = parseJson(raw);
  const text = getString(encoded, 'text');
  if (getNumber(encoded, 'version') !== 1 || text === undefined || !text) { return EMPTY_DESKTOP_DRAFT; }
  const references: DesktopDraftReference[] = [];
  let lastEnd = 0;
  for (const value of getArray(encoded, 'references') ?? []) {
    const start = getNumber(value, 'start');
    const end = getNumber(value, 'end');
    const kind = getString(value, 'kind');
    const label = getString(value, 'label');
    if (start === undefined || end === undefined || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
      start < lastEnd || end <= start || end > text.length || kind === undefined || !REFERENCE_KINDS.has(kind) ||
      label === undefined) { continue; }
    references.push({ start: start, end: end, label: label, kind: kind });
    lastEnd = end;
  }
  return desktopNormalizeDraftCommand({ text: text, references: references });
}

/** Native text drafts are local to the application and isolated by the canonical Host origin. */
export class DesktopComposerDraftStore {
  private readonly context?: common.Context;
  private readonly cache = new Map<string, DesktopComposerDraft>();
  private prefs?: preferences.Preferences;
  private pendingFlush: boolean = false;
  private flushing: boolean = false;

  constructor(context?: common.Context) { this.context = context; }

  private storage(): preferences.Preferences | undefined {
    if (this.prefs === undefined && this.context !== undefined) {
      try { this.prefs = preferences.getPreferencesSync(this.context, { name: PREFERENCES }); } catch (_) {}
    }
    return this.prefs;
  }

  read(host: string, session: string): DesktopComposerDraft {
    if (!host || !session) { return EMPTY_DESKTOP_DRAFT; }
    const key = JSON.stringify([host, session]);
    const cached = this.cache.get(key);
    if (cached !== undefined) { return cached; }
    let draft = EMPTY_DESKTOP_DRAFT;
    try {
      const raw = this.storage()?.getSync(key, '');
      if (typeof raw === 'string') { draft = readDesktopComposerDraft(raw); }
    } catch (_) {}
    this.cache.set(key, draft);
    return draft;
  }

  write(host: string, session: string, draft: DesktopComposerDraft): void {
    if (!host || !session) { return; }
    const key = JSON.stringify([host, session]);
    const previous = this.cache.get(key);
    this.cache.set(key, draft);
    if (previous !== undefined && sameDesktopDraft(previous, draft)) { this.flush(); return; }
    const local = this.storage();
    if (local === undefined) { return; }
    try {
      if (draft.text) {
        // Recalled prompt position and attachment handles only belong to the live editor.
        const saved: StoredDesktopComposerDraft = { version: 1, text: draft.text, references: draft.references };
        local.putSync(key, JSON.stringify(saved));
      } else {
        local.deleteSync(key);
      }
      this.pendingFlush = true;
      this.flush();
    } catch (_) {}
  }

  async flush(): Promise<void> {
    const local = this.prefs;
    if (local === undefined || this.flushing || !this.pendingFlush) { return; }
    this.flushing = true;
    this.pendingFlush = false;
    let succeeded = false;
    try {
      await local.flush();
      succeeded = true;
    } catch (_) {
      this.pendingFlush = true;
    } finally {
      this.flushing = false;
      if (succeeded && this.pendingFlush) { this.flush(); }
    }
  }
}
