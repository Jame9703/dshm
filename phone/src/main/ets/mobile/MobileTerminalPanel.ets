import { MobileSheetActions } from './MobileSheetActions';
import { FrameCallback } from '@kit.ArkUI';
import { actionButtonMaterial, immersiveMaterialSupported, localizedOr } from 'platform';
import { Light, RADIUS_PILL, RADIUS_TILE, accentTint, dangerTint, neutralTint, neutralText } from './MobileTheme';
import { MobileTerminalClient, MobileTerminalShell } from './MobileTerminalClient';
import { nativeFontList } from './MobileSettingsCopy';

const MAX_TERMINALS: number = 8;
const TITLE_LIMIT: number = 120;

class TerminalTabScrollFrame extends FrameCallback {
  private action: () => void;

  constructor(action: () => void) {
    super();
    this.action = action;
  }

  onFrame(_frameTimeInNano: number): void {
    this.action();
  }
}

class MobileTerminalTab {
  readonly id: string;
  title: string;
  shellPath: string = '';
  phase: string = 'starting';
  directory: string = '';
  transcript: string = '';
  line: string = '';
  submitted: string = '';
  canWrite: boolean = false;
  waiting: boolean = false;
  historyCount: number = 0;
  browsing: boolean = false;
  followEnd: boolean = true;
  readingY: number = 0;
  newer: boolean = false;
  lastAck: number = 0;
  notify?: () => void;
  client: MobileTerminalClient | undefined = undefined;

  constructor(id: string, title: string) {
    this.id = id;
    this.title = title;
  }
}

// Only an explicit minimize transfers these live manual terminals to the message page.
// No terminal id, output or unsubmitted command is written to disk.
export class MobileTerminalShelf {
  tabs: MobileTerminalTab[] = [];
  active: string = '';
  serial: number = 0;
  titleSerial: number = 0;
  session: string = '';
  host: string = '';
  revision: number = -1;

  matches(session: string, host: string, revision: number): boolean {
    return !!session && session === this.session && host === this.host && this.revision === revision;
  }

  take(): MobileTerminalTab[] {
    const tabs = this.tabs;
    this.tabs = [];
    this.active = '';
    this.session = '';
    this.host = '';
    this.revision = -1;
    return tabs;
  }

  release(): void {
    for (const tab of this.take()) {
      tab.notify = undefined;
      const client = tab.client;
      tab.client = undefined;
      client?.stop().catch((_err: Object): void => {});
    }
  }
}

@Component
export struct MobileTerminalPanel {
  @Prop @Watch('onTargetChanged') sessionId: string = '';
  @Prop @Watch('onTargetChanged') hostId: string = '';
  shelf?: MobileTerminalShelf;
  revision: number = -1;
  canMinimize: () => boolean = (): boolean => false;
  dismiss: () => void = (): void => {};
  @Prop terminalSize: number = 13;
  @Prop terminalFamily: string = '';
  @State private tabs: MobileTerminalTab[] = [];
  @State private activeId: string = '';
  @State private editingId: string = '';
  @State private renameDraft: string = '';
  @State private renameError: string = '';
  @State private renaming: boolean = false;
  @State private phase: string = 'idle';
  @State private transcript: string = '';
  @State private directory: string = '';
  @State private line: string = '';
  @State private shellOptions: MobileTerminalShell[] = [];
  @State private shellMode: string = '';
  private shellToken: number = 0;
  @State private remoteKeysFor: string = '';
  private editor: TextInputController = new TextInputController();
  @State private canWrite: boolean = false;
  @State private waiting: boolean = false;
  @State private historyCount: number = 0;
  @State private browsing: boolean = false;
  private renameToken: number = 0;
  private serial: number = 0;
  private titleSerial: number = 0;
  @State private followEnd: boolean = true;
  @State private newer: boolean = false;
  private movingTab: string = '';
  private readingToken: number = 0;
  private transcriptScroller: Scroller = new Scroller();
  private tabScroller: Scroller = new Scroller();
  private tabScrollToken: number = 0;

  aboutToAppear(): void {
    const shelf = this.shelf;
    if (!shelf || !shelf.tabs.length) { return; }
    if (!shelf.matches(this.sessionId, this.hostId, this.revision) || !this.canMinimize()) {
      shelf.release();
      return;
    }
    this.serial = shelf.serial;
    this.titleSerial = shelf.titleSerial;
    const active = shelf.active;
    const restored: MobileTerminalTab[] = [];
    for (const tab of shelf.take()) {
      if (!tab.client || tab.client.status === 'closed') { continue; }
      this.syncTab(tab);
      tab.notify = (): void => { this.onClientChanged(tab); };
      restored.push(tab);
    }
    this.tabs = restored;
    if (!restored.length) { return; }
    const current = this.tabById(active) ?? restored[0];
    this.activeId = current.id;
    this.applyActive(current);
    this.revealTab(current.id);
  }

  private minimize(): void {
    const shelf = this.shelf;
    if (!shelf || shelf.tabs.length || !this.tabs.length || this.renaming ||
      this.editingId.length || !this.canMinimize()) { return; }
    this.tabScrollToken++;
    for (const tab of this.tabs) { tab.notify = undefined; }
    shelf.session = this.sessionId;
    shelf.host = this.hostId;
    shelf.revision = this.revision;
    shelf.active = this.activeId;
    shelf.serial = this.serial;
    shelf.titleSerial = this.titleSerial;
    shelf.tabs = this.tabs.slice();
    this.tabs = [];
    this.activeId = '';
    this.dismiss();
  }

  aboutToDisappear(): void {
    this.release();
  }

  // Closing the floating panel releases every terminal it holds.
  private release(): void {
    this.hideShells();
    this.tabScrollToken++;
    const all: MobileTerminalTab[] = this.tabs;
    this.tabs = [];
    this.activeId = '';
    this.clearRenameState();
    this.resetView();
    for (let i: number = 0; i < all.length; i++) {
      const current: MobileTerminalClient | undefined = all[i].client;
      all[i].notify = undefined;
      all[i].client = undefined;
      current?.stop().catch((_err: Object): void => {});
    }
  }

  private resetView(): void {
    this.movingTab = '';
    this.readingToken++;
    this.newer = false;
    this.phase = 'idle';
    this.transcript = '';
    this.directory = '';
    this.line = '';
    this.canWrite = false;
    this.waiting = false;
    this.historyCount = 0;
    this.browsing = false;
    this.followEnd = true;
  }

  private onTargetChanged(): void {
    this.release();
    this.titleSerial = 0;
    this.line = '';
    this.directory = '';
    this.transcript = '';
    this.phase = 'idle';
    this.canWrite = false;
    this.waiting = false;
    this.historyCount = 0;
    this.browsing = false;
    this.followEnd = true;
  }

  private activeTab(): MobileTerminalTab | undefined {
    for (let i: number = 0; i < this.tabs.length; i++) {
      if (this.tabs[i].id === this.activeId) return this.tabs[i];
    }
    return undefined;
  }

  private activeClient(): MobileTerminalClient | undefined {
    const tab: MobileTerminalTab | undefined = this.activeTab();
    if (tab === undefined) return undefined;
    return tab.client;
  }

  private tabById(id: string): MobileTerminalTab | undefined {
    for (let i: number = 0; i < this.tabs.length; i++) {
      if (this.tabs[i].id === id) return this.tabs[i];
    }
    return undefined;
  }

  private holdsTab(tab: MobileTerminalTab): boolean {
    for (let i: number = 0; i < this.tabs.length; i++) {
      if (this.tabs[i] === tab) return true;
    }
    return false;
  }

  private indexOfTab(id: string): number {
    for (let i: number = 0; i < this.tabs.length; i++) {
      if (this.tabs[i].id === id) return i;
    }
    return -1;
  }

  // One-shot reveal after the tab strip lays out; stale callbacks are ignored and output frames never scroll.
  private revealTab(id: string, resized: boolean = false): void {
    this.tabScrollToken++;
    const token: number = this.tabScrollToken;
    const reading = this.readingToken;
    this.movingTab = '';
    if (this.activeId !== id || this.indexOfTab(id) < 0) return;
    this.getUIContext().postFrameCallback(new TerminalTabScrollFrame((): void => {
      if (token !== this.tabScrollToken || this.activeId !== id) return;
      const index: number = this.indexOfTab(id);
      if (index < 0) return;
      // AUTO can see the old chip as fully visible while a rename widens it.
      this.tabScroller.scrollToIndex(index, false, resized ? ScrollAlign.CENTER : ScrollAlign.AUTO);
      if (!resized && reading === this.readingToken) { this.positionTranscript(); }
    }));
  }

  private positionTranscript(): void {
    const tab = this.activeTab();
    if (!tab || this.movingTab) { return; }
    if (tab.followEnd) {
      this.transcriptScroller.scrollEdge(Edge.Bottom);
    } else {
      this.transcriptScroller.scrollTo({ xOffset: 0, yOffset: tab.readingY, animation: false });
    }
  }

  private beginMove(source: ScrollSource): void {
    if (source === ScrollSource.DRAG || source === ScrollSource.FLING ||
      source === ScrollSource.SCROLL_BAR || source === ScrollSource.SCROLL_BAR_FLING ||
      source === ScrollSource.OTHER_USER_INPUT) {
      this.movingTab = this.activeId;
      this.readingToken++;
    } else {
      this.movingTab = '';
    }
  }

  private recordPosition(): void {
    if (!this.movingTab || this.movingTab !== this.activeId) { return; }
    this.movingTab = '';
    const tab = this.activeTab();
    if (!tab) { return; }
    if (this.transcriptScroller.isAtEnd()) {
      if (!tab.followEnd) { this.resumeOutput(); }
      return;
    }
    tab.readingY = Math.max(0, this.transcriptScroller.currentOffset().yOffset);
    if (tab.followEnd) {
      tab.followEnd = false;
      this.followEnd = false;
    }
  }

  private resumeOutput(): void {
    const tab = this.activeTab();
    if (!tab) { return; }
    this.readingToken++;
    this.movingTab = '';
    tab.followEnd = true;
    tab.readingY = 0;
    this.syncTab(tab);
    this.applyActive(tab);
    this.transcriptScroller.scrollEdge(Edge.Bottom);
  }

  private resetTab(tab: MobileTerminalTab): void {
    tab.phase = 'starting';
    tab.directory = '';
    tab.transcript = '';
    tab.line = '';
    tab.submitted = '';
    tab.canWrite = false;
    tab.waiting = false;
    tab.historyCount = 0;
    tab.browsing = false;
    tab.followEnd = true;
    tab.readingY = 0;
    tab.newer = false;
    tab.lastAck = 0;
  }

  private attachClient(tab: MobileTerminalTab): void {
    tab.notify = (): void => { this.onClientChanged(tab); };
    tab.client = new MobileTerminalClient(this.sessionId, this.hostId, (): void => { tab.notify?.(); });
  }

  private openClient(tab: MobileTerminalTab): void {
    const current: MobileTerminalClient | undefined = tab.client;
    if (current === undefined) return;
    current.open(tab.shellPath).catch((_err: Object): void => {
      current.stop('failed').catch((_stopError: Object): void => {});
    });
  }

  private syncTab(tab: MobileTerminalTab): void {
    const current: MobileTerminalClient | undefined = tab.client;
    if (current === undefined) return;
    tab.phase = current.status;
    tab.directory = current.directory;
    // Hold a bounded snapshot while reading. The client's live tail can wrap independently.
    const latest = current.transcript();
    if (tab.followEnd) { tab.transcript = latest; }
    tab.newer = !tab.followEnd && latest !== tab.transcript;
    tab.canWrite = current.writable;
    tab.waiting = current.pending;
    tab.historyCount = current.historyCount();
    tab.browsing = current.browsingHistory();
    if (current.acknowledged !== tab.lastAck) {
      tab.lastAck = current.acknowledged;
      if (tab.line === tab.submitted) tab.line = '';
      tab.submitted = '';
    }
  }

  private applyActive(tab: MobileTerminalTab): void {
    if (this.remoteKeysFor !== tab.id) { this.remoteKeysFor = ''; }
    this.phase = tab.phase;
    this.directory = tab.directory;
    this.transcript = tab.transcript;
    this.line = tab.line;
    this.canWrite = tab.canWrite;
    this.waiting = tab.waiting;
    this.historyCount = tab.historyCount;
    this.browsing = tab.browsing;
    this.followEnd = tab.followEnd;
    this.newer = tab.newer;
  }

  private onClientChanged(tab: MobileTerminalTab): void {
    if (!this.holdsTab(tab)) return;
    this.syncTab(tab);
    if (tab.phase === 'closed') {
      this.removeTab(tab.id);
      return;
    }
    if (this.activeId === tab.id) this.applyActive(tab);
    this.tabs = this.tabs.slice();
  }

  private removeTab(id: string): void {
    const index: number = this.indexOfTab(id);
    if (index < 0) return;
    const remaining: MobileTerminalTab[] = [];
    for (let i: number = 0; i < this.tabs.length; i++) {
      if (this.tabs[i].id !== id) remaining.push(this.tabs[i]);
    }
    const wasActive: boolean = this.activeId === id;
    this.tabs = remaining;
    if (this.editingId === id) this.clearRenameState();
    if (!wasActive) return;
    if (remaining.length === 0) {
      this.tabScrollToken++;
      this.activeId = '';
      this.resetView();
      return;
    }
    let next: number = index;
    if (next >= remaining.length) next = remaining.length - 1;
    const target: MobileTerminalTab = remaining[next];
    this.activeId = target.id;
    this.syncTab(target);
    this.applyActive(target);
    this.tabs = remaining.slice();
    this.revealTab(target.id);
  }

  private hideShells(): void {
    this.shellToken++;
    this.shellOptions = [];
    this.shellMode = '';
  }

  private toggleShells(): void {
    if (this.shellMode && this.shellMode !== 'empty') { this.hideShells(); return; }
    const token: number = ++this.shellToken;
    this.shellMode = 'loading';
    const probe = new MobileTerminalClient(this.sessionId, this.hostId, (): void => {});
    probe.shells().then((items: MobileTerminalShell[]): void => {
      if (this.shellToken !== token) return;
      this.shellOptions = items;
      this.shellMode = items.length ? 'ready' : 'empty';
    }).catch((_error: Object): void => {
      if (this.shellToken === token) this.shellMode = 'empty';
    });
  }

  private launchShell(shell: MobileTerminalShell): void {
    if (!this.shellOptions.some((entry: MobileTerminalShell): boolean => entry.path === shell.path)) return;
    this.startTerminal(shell);
  }

  private startTerminal(shell?: MobileTerminalShell): void {
    if (this.sessionId.length === 0 || this.tabs.length >= MAX_TERMINALS || this.renaming) return;
    if (this.editingId.length > 0) this.clearRenameState();
    this.hideShells();
    this.serial++;
    this.titleSerial++;
    const prefix: string = localizedOr(getContext(this), $r('app.string.mobile_terminal_default_title'), '终端');
    const tab: MobileTerminalTab = new MobileTerminalTab('terminal-' + this.serial,
      (shell?.name ?? prefix) + ' ' + this.titleSerial);
    tab.shellPath = shell?.path ?? '';
    this.resetTab(tab);
    this.tabs = this.tabs.concat([tab]);
    this.activeId = tab.id;
    this.attachClient(tab);
    this.syncTab(tab);
    this.applyActive(tab);
    this.tabs = this.tabs.slice();
    this.openClient(tab);
    this.revealTab(tab.id);
  }

  private restartActive(tab: MobileTerminalTab): void {
    const previous: MobileTerminalClient | undefined = tab.client;
    tab.client = undefined;
    previous?.stop().catch((_err: Object): void => {});
    this.resetTab(tab);
    this.attachClient(tab);
    this.syncTab(tab);
    this.applyActive(tab);
    this.tabs = this.tabs.slice();
    this.openClient(tab);
    this.transcriptScroller.scrollEdge(Edge.Bottom);
  }

  private selectTab(id: string): void {
    if (this.renaming || id === this.activeId) return;
    const target: MobileTerminalTab | undefined = this.tabById(id);
    if (target === undefined) return;
    if (this.editingId.length > 0) this.clearRenameState();
    this.activeId = id;
    this.syncTab(target);
    this.applyActive(target);
    this.tabs = this.tabs.slice();
    this.revealTab(id);
  }

  private closeActive(): void {
    if (this.renaming) return;
    const tab: MobileTerminalTab | undefined = this.activeTab();
    if (tab === undefined) return;
    const current: MobileTerminalClient | undefined = tab.client;
    if (current === undefined || current.status === 'stopping') return;
    current.stop().catch((_err: Object): void => {});
  }

  private terminalTextSize(): number {
    const parsed: number = Number(this.terminalSize);
    if (parsed !== parsed || parsed <= 0 || parsed === Infinity) return 13;
    let size: number = Math.round(parsed);
    if (size < 10) size = 10;
    if (size > 20) size = 20;
    return size;
  }

  private terminalLineHeight(): number {
    return Math.round(this.terminalTextSize() * 1.5);
  }

  private terminalTextFamily(): string {
    const list: string = nativeFontList(this.terminalFamily, true);
    return list.length > 0 ? list : 'monospace';
  }

  private canStart(): boolean {
    return this.phase === 'idle' || this.phase === 'failed' || this.phase === 'closed' || this.phase === 'uncertain';
  }

  private showHistoryToolbar(): boolean {
    if (this.phase === 'idle' || this.phase === 'closed') return false;
    return this.transcript.length > 0 || this.historyCount > 0 || this.browsing;
  }

  private handleAction(): void {
    if (this.canStart()) {
      if (this.sessionId.length === 0) return;
      const active: MobileTerminalTab | undefined = this.activeTab();
      if (active === undefined) {
        this.startTerminal();
      } else {
        this.restartActive(active);
      }
    } else if (this.phase !== 'stopping') {
      this.closeActive();
    }
  }

  private setDraft(tabId: string, value: string): void {
    if (tabId !== this.activeId) return;
    const tab: MobileTerminalTab | undefined = this.tabById(tabId);
    if (tab === undefined) return;
    this.line = value;
    tab.line = value;
  }

  private setActiveLine(value: string): void {
    this.line = value;
    const tab: MobileTerminalTab | undefined = this.activeTab();
    if (tab !== undefined) tab.line = value;
  }

  private recallPrevious(): void {
    const current: MobileTerminalClient | undefined = this.activeClient();
    if (current === undefined) return;
    const recalled: string | undefined = current.historyUp(this.line);
    if (recalled !== undefined) this.setActiveLine(recalled);
    this.browsing = current.browsingHistory();
    const tab: MobileTerminalTab | undefined = this.activeTab();
    if (tab !== undefined) tab.browsing = this.browsing;
  }

  private recallNext(): void {
    const current: MobileTerminalClient | undefined = this.activeClient();
    if (current === undefined) return;
    const recalled: string | undefined = current.historyDown();
    if (recalled !== undefined) this.setActiveLine(recalled);
    this.browsing = current.browsingHistory();
    const tab: MobileTerminalTab | undefined = this.activeTab();
    if (tab !== undefined) tab.browsing = this.browsing;
  }

  private clearDisplay(): void {
    const current: MobileTerminalClient | undefined = this.activeClient();
    if (current === undefined) return;
    const tab = this.activeTab();
    if (tab) { tab.followEnd = true; tab.readingY = 0; }
    current.clearScreen();
  }

  private moveDraft(tabId: string, key: string): void {
    if (this.activeId !== tabId || !this.canWrite || this.waiting || this.editingId || !this.line) return;
    if (key === 'clear') {
      this.setDraft(tabId, '');
      return;
    }
    const length = this.line.length;
    const caret = Math.max(0, Math.min(length, this.editor.getCaretOffset().index));
    let next = caret;
    if (key === 'Home') next = 0;
    if (key === 'End') next = length;
    if (key === '←' && caret > 0) next--;
    if (key === '→' && caret < length) next++;
    // ArkUI indexes UTF-16 units. Do not stop in the middle of a surrogate pair.
    if (next > 0 && next < length && this.line.charCodeAt(next) >= 0xdc00 &&
      this.line.charCodeAt(next) <= 0xdfff && this.line.charCodeAt(next - 1) >= 0xd800 &&
      this.line.charCodeAt(next - 1) <= 0xdbff) {
      next += key === '←' ? -1 : 1;
    }
    this.editor.caretPosition(next);
  }

  private terminalKey(tabId: string, key: string): void {
    const tab = this.activeTab();
    const current = tab?.client;
    if (!tab || !current || tab.id !== tabId || !this.hostId || this.remoteKeysFor !== tabId ||
      this.editingId || !current.writable || current.pending) return;
    // ACK for a key must not consume a line from a rejected command or a later edit.
    tab.submitted = '';
    if (!tab.followEnd) this.resumeOutput();
    current.sendKey(key).catch((_err: Object): void => {
      current.stop('uncertain').catch((_stopError: Object): void => {});
    });
  }

  private submit(): void {
    if (!this.canWrite || this.waiting || !this.line.trim()) return;
    const tab: MobileTerminalTab | undefined = this.activeTab();
    if (tab === undefined) return;
    const current: MobileTerminalClient | undefined = tab.client;
    if (current === undefined) return;
    tab.submitted = this.line;
    if (!tab.followEnd) { this.resumeOutput(); }
    current.send(this.line).catch((_err: Object): void => {
      current.stop('uncertain').catch((_stopError: Object): void => {});
    });
  }

  private startRename(): void {
    if (this.renaming) return;
    const tab: MobileTerminalTab | undefined = this.activeTab();
    if (tab === undefined) return;
    this.editingId = tab.id;
    this.renameDraft = tab.title;
    this.renameError = '';
  }

  private clearRenameState(): void {
    this.editingId = '';
    this.renameDraft = '';
    this.renameError = '';
    this.renaming = false;
    this.renameToken++;
  }

  private cancelRename(): void {
    if (this.renaming) return;
    this.clearRenameState();
  }

  private setRenameDraft(tabId: string, value: string): void {
    if (this.renaming || tabId !== this.editingId) return;
    this.renameDraft = value;
    if (this.renameError.length > 0) this.renameError = '';
  }

  private confirmRename(): void {
    if (this.renaming) return;
    const tabId: string = this.editingId;
    const tab: MobileTerminalTab | undefined = this.tabById(tabId);
    if (tab === undefined) {
      this.clearRenameState();
      return;
    }
    const value: string = this.renameDraft.trim();
    if (value.length === 0) {
      this.renameError = 'empty';
      return;
    }
    if (value.length > TITLE_LIMIT) {
      this.renameError = 'long';
      return;
    }
    if (value === tab.title) {
      this.clearRenameState();
      return;
    }
    const current: MobileTerminalClient | undefined = tab.client;
    if (current === undefined) {
      this.renameError = 'failed';
      return;
    }
    this.renaming = true;
    this.renameError = '';
    this.renameToken++;
    const token: number = this.renameToken;
    current.rename(value).then((ok: boolean): void => {
      this.finishRename(tabId, token, value, ok);
    }).catch((_err: Object): void => {
      this.finishRename(tabId, token, value, false);
    });
  }

  private finishRename(tabId: string, token: number, value: string, ok: boolean): void {
    if (token !== this.renameToken) return;
    this.renaming = false;
    const tab: MobileTerminalTab | undefined = this.tabById(tabId);
    if (tab === undefined) {
      this.clearRenameState();
      return;
    }
    if (!ok) {
      if (this.editingId === tabId) this.renameError = 'failed';
      return;
    }
    tab.title = value;
    this.tabs = this.tabs.slice();
    if (this.editingId === tabId) this.clearRenameState();
    this.revealTab(tabId, true);
  }

  private renameErrorText(): Resource {
    if (this.renameError === 'empty') return $r('app.string.mobile_terminal_rename_error_empty');
    if (this.renameError === 'long') return $r('app.string.mobile_terminal_rename_error_long');
    return $r('app.string.mobile_terminal_rename_error_failed');
  }

  private tabStatusColor(tab: MobileTerminalTab): string {
    if (tab.phase === 'ready') return tab.waiting ? Light.ACCENT : Light.SUCCESS;
    if (tab.phase === 'starting' || tab.phase === 'stopping') return Light.ACCENT;
    if (tab.phase === 'closeFailed' || tab.phase === 'failed' || tab.phase === 'uncertain') {
      return Light.DANGER;
    }
    return Light.TEXT_TERTIARY;
  }

  private statusLabel(): Resource {
    if (this.phase === 'idle') return $r('app.string.mobile_terminal_idle');
    if (this.phase === 'starting') return $r('app.string.mobile_terminal_starting');
    if (this.phase === 'stopping') return $r('app.string.mobile_terminal_stopping');
    if (this.phase === 'closed') return $r('app.string.mobile_terminal_closed');
    if (this.phase === 'uncertain') return $r('app.string.mobile_terminal_uncertain');
    if (this.phase === 'closeFailed') return $r('app.string.mobile_terminal_close_failed');
    if (this.phase === 'invalid') return $r('app.string.mobile_terminal_invalid');
    if (this.phase === 'failed') return $r('app.string.mobile_terminal_failed');
    if (this.phase === 'readonly') return $r('app.string.mobile_terminal_readonly');
    return this.waiting ? $r('app.string.mobile_terminal_waiting') : $r('app.string.mobile_terminal_ready');
  }

  @Builder
  TerminalKeys(tabId: string) {
    Row({ space: 4 }) {
      if (this.hostId.length > 0) {
        Button(this.remoteKeysFor === tabId ? $r('app.string.mobile_terminal_edit_keys') :
          $r('app.string.mobile_terminal_remote_keys'))
          .height(32).fontSize(13).fontColor(Light.ACCENT)
          .backgroundColor(Light.ACCENT_SOFT).padding({ left: 9, right: 9 }).focusOnTouch(false)
          .onClick((): void => {
            if (tabId === this.activeId) { this.remoteKeysFor = this.remoteKeysFor === tabId ? '' : tabId; }
          })
      }
      if (this.remoteKeysFor === tabId && this.hostId.length > 0) {
        Scroll() {
          Row({ space: 5 }) {
            ForEach(['Ctrl+C', 'Esc', 'Tab', '↑', '↓', '←', '→', '⌫', 'Enter'], (key: string) => {
              Button(key).height(32).constraintSize({ minWidth: 38 }).fontSize(14)
                .fontColor(Light.TEXT).backgroundColor(Light.PRESS_BG).padding({ left: 9, right: 9 })
                .focusOnTouch(false).enabled(!this.waiting)
                .accessibilityText($r('app.string.mobile_terminal_key_send', key))
                .onClick((): void => { this.terminalKey(tabId, key); })
            }, (key: string): string => key)
          }
        }.layoutWeight(1).height(32).scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off)
      } else {
        ForEach(['Home', '←', '→', 'End', 'clear'], (key: string) => {
          Button(key === 'clear' ? $r('app.string.mobile_terminal_clear_input') : key)
            .height(32).layoutWeight(key === 'clear' ? 1.5 : 1).padding(0)
            .fontSize(key === '←' || key === '→' ? 17 : 13)
            .fontColor(Light.TEXT_SECONDARY).backgroundColor(Light.PRESS_BG)
            .focusOnTouch(false).enabled(this.line.length > 0 && !this.waiting)
            .onClick((): void => { this.moveDraft(tabId, key); })
        }, (key: string): string => key)
      }
    }.width('100%').height(32)
  }

  @Builder
  TerminalComposer(tabId: string) {
    if (this.canWrite && !this.editingId) {
      this.TerminalKeys(tabId)
    }
    Row({ space: 8 }) {
      TextInput({ text: this.line, controller: this.editor, placeholder: $r('app.string.mobile_terminal_placeholder') })
        .constraintSize({ minHeight: 44 })
        .layoutWeight(1)
        .borderRadius(RADIUS_TILE)
        .fontFamily(this.terminalTextFamily())
        .fontSize(this.terminalTextSize())
        .fontColor(Light.TEXT)
        .backgroundColor(Light.SURFACE_ALT)
        .padding({ left: 12, right: 12, top: 8, bottom: 8 })
        .enabled(this.canWrite && !this.waiting)
        .enterKeyType(EnterKeyType.Send)
        .onChange((value: string): void => { this.setDraft(tabId, value); })
        .onSubmit((): void => { this.submit(); })
      Row() {
        MobileSheetActions({ actionHeight: 44 }) {
          Button() {
            Text($r('app.string.mobile_terminal_run'))
              .fontSize(15)
              .fontWeight(600)
              .fontColor(Color.White)
          }
          .height(44)
          .width('100%').padding(0)
          .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
          .systemMaterial(actionButtonMaterial(accentTint()))
          .focusOnTouch(false)
          .enabled(this.canWrite && !this.waiting && this.line.trim().length > 0)
          .onClick((): void => { this.submit(); })
        }
      }.width(84)
    }
    .width('100%')
  }

  @Builder
  ShellButton() {
    Button($r('app.string.mobile_terminal_shell'))
      .height(32).padding({ left: 9, right: 9 }).fontSize(13).fontColor(Light.ACCENT)
      .backgroundColor(this.shellMode ? Light.ACCENT_SOFT : Light.SURFACE_ALT)
      .borderRadius(RADIUS_TILE).focusOnTouch(false)
      .enabled(!this.editingId.length && this.tabs.length < MAX_TERMINALS && !!this.sessionId)
      .onClick((): void => { this.toggleShells(); })
  }

  @Builder
  ShellOptions() {
    if (this.shellMode === 'ready') {
      Scroll() {
        Row({ space: 8 }) {
          ForEach(this.shellOptions, (shell: MobileTerminalShell) => {
            Button(shell.name)
              .fontSize(14).height(36).fontColor(Light.TEXT)
              .backgroundColor(Light.SURFACE_ALT)
              .accessibilityText(shell.name + ' · ' + shell.path)
              .onClick((): void => { this.launchShell(shell); })
          }, (shell: MobileTerminalShell): string => shell.path)
        }
      }.scrollable(ScrollDirection.Horizontal).width('100%').align(Alignment.Start).scrollBar(BarState.Off)
    } else if (this.shellMode) {
      Text(this.shellMode === 'loading' ? $r('app.string.mobile_terminal_shell_loading') :
        $r('app.string.mobile_terminal_shell_empty')).fontSize(13).fontColor(Light.TEXT_SECONDARY)
    }
  }

  @Builder
  TerminalTabChip(tab: MobileTerminalTab) {
    Button() {
      Row({ space: 6 }) {
        Circle({ width: 6, height: 6 })
          .fill(this.tabStatusColor(tab))
        Text(tab.title)
          .fontSize(13)
          .fontWeight(tab.id === this.activeId ? FontWeight.Medium : FontWeight.Regular)
          .fontColor(tab.id === this.activeId ? Light.ACCENT : Light.TEXT)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .constraintSize({ maxWidth: 120 })
      }
      .alignItems(VerticalAlign.Center)
    }
    .height(32)
    .padding({ left: 10, right: 10 })
    .backgroundColor(tab.id === this.activeId ? Light.ACCENT_SOFT : Light.SURFACE_ALT)
    .border({
      width: tab.id === this.activeId ? 1 : 0.5,
      color: tab.id === this.activeId ? Light.ACCENT : Light.TILE_BORDER
    })
    .borderRadius(RADIUS_PILL)
    .focusOnTouch(false)
    .enabled(!this.renaming)
    .accessibilityText($r('app.string.mobile_terminal_tab_accessibility', tab.title))
    .accessibilitySelected(tab.id === this.activeId)
    .onClick((): void => { this.selectTab(tab.id); })
  }

  @Builder
  TerminalTabs() {
    Column({ space: 4 }) {
      Row({ space: 6 }) {
        List({ space: 6, scroller: this.tabScroller }) {
          ForEach(this.tabs, (tab: MobileTerminalTab) => {
            ListItem() {
              this.TerminalTabChip(tab)
            }
          }, (tab: MobileTerminalTab): string => tab.id + ':' + tab.title + ':' + tab.phase + ':' +
            (tab.waiting ? '1' : '0') + ':' + (tab.id === this.activeId ? '1' : '0'))
        }
        .listDirection(Axis.Horizontal)
        .scrollBar(BarState.Off)
        .alignListItem(ListItemAlign.Center)
        .cachedCount(MAX_TERMINALS)
        .layoutWeight(1)
        .height(34)

        this.ShellButton()
        Button() {
          Text($r('app.string.mobile_terminal_rename'))
            .fontSize(12)
            .fontColor(Light.TEXT_SECONDARY)
        }
        .height(32)
        .padding({ left: 8, right: 8 })
        .backgroundColor(Light.SURFACE_ALT)
        .borderRadius(RADIUS_TILE)
        .focusOnTouch(false)
        .enabled(!this.renaming && this.editingId.length === 0 && this.tabs.length > 0)
        .accessibilityText($r('app.string.mobile_terminal_rename_accessibility'))
        .onClick((): void => { this.startRename(); })

        Button() {
          Text('+')
            .fontSize(18)
            .fontWeight(FontWeight.Medium)
            .fontColor(Light.TEXT_SECONDARY)
        }
        .width(32)
        .height(32)
        .padding(0)
        .backgroundColor(Light.SURFACE_ALT)
        .borderRadius(RADIUS_TILE)
        .focusOnTouch(false)
        .enabled(!this.renaming && this.sessionId.length > 0 && this.tabs.length < MAX_TERMINALS)
        .accessibilityText(this.tabs.length >= MAX_TERMINALS
          ? $r('app.string.mobile_terminal_limit_reached')
          : $r('app.string.mobile_terminal_new'))
        .onClick((): void => { this.startTerminal(); })
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)

      if (this.tabs.length >= MAX_TERMINALS) {
        Text($r('app.string.mobile_terminal_limit_hint'))
          .width('100%')
          .fontSize(11)
          .fontColor(Light.TEXT_TERTIARY)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  RenameEditor(tabId: string) {
    Column({ space: 4 }) {
      Row({ space: 6 }) {
        TextInput({ text: this.renameDraft, placeholder: $r('app.string.mobile_terminal_rename_placeholder') })
          .height(36)
          .layoutWeight(1)
          .maxLength(TITLE_LIMIT)
          .borderRadius(RADIUS_TILE)
          .fontSize(13)
          .fontColor(Light.TEXT)
          .backgroundColor(Light.SURFACE_ALT)
          .padding({ left: 10, right: 10 })
          .enabled(!this.renaming)
          .enterKeyType(EnterKeyType.Done)
          .accessibilityText($r('app.string.mobile_terminal_rename_accessibility'))
          .onChange((value: string): void => { this.setRenameDraft(tabId, value); })
          .onSubmit((): void => { this.confirmRename(); })
        Button() {
          Text($r('app.string.mobile_terminal_rename_confirm'))
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(Color.White)
        }
        .height(36)
        .padding({ left: 12, right: 12 })
        .backgroundColor(Light.ACCENT)
        .borderRadius(RADIUS_TILE)
        .focusOnTouch(false)
        .enabled(!this.renaming)
        .accessibilityText($r('app.string.mobile_terminal_rename_confirm'))
        .onClick((): void => { this.confirmRename(); })
        Button() {
          Text($r('app.string.mobile_terminal_rename_cancel'))
            .fontSize(12)
            .fontColor(Light.TEXT_SECONDARY)
        }
        .height(36)
        .padding({ left: 10, right: 10 })
        .backgroundColor(Light.SURFACE_ALT)
        .borderRadius(RADIUS_TILE)
        .focusOnTouch(false)
        .enabled(!this.renaming)
        .accessibilityText($r('app.string.mobile_terminal_rename_cancel'))
        .onClick((): void => { this.cancelRename(); })
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)

      if (this.renameError.length > 0) {
        Text(this.renameErrorText())
          .width('100%')
          .fontSize(12)
          .fontColor(Light.DANGER)
          .accessibilityText(this.renameErrorText())
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  build() {
    Column({ space: 8 }) {
      if (this.tabs.length > 0) {
        this.TerminalTabs()
      } else {
        this.ShellButton()
      }
      this.ShellOptions()

      if (this.editingId.length > 0) {
        this.RenameEditor(this.editingId)
      }

      if (this.phase !== 'ready' || !this.showHistoryToolbar()) {
        Text(this.statusLabel())
          .width('100%')
          .fontSize(14)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.phase === 'ready' ? Light.SUCCESS : Light.TEXT)
      }

      if (this.showHistoryToolbar()) {
        Row({ space: 6 }) {
          if (!this.followEnd) {
            Button(this.newer ? $r('app.string.mobile_terminal_latest') : $r('app.string.mobile_terminal_bottom'))
              .layoutWeight(1).height(28).padding({ left: 4, right: 4 })
              .fontSize(13).fontColor(Light.ACCENT)
              .backgroundColor(Light.SURFACE_ALT).focusOnTouch(false)
              .onClick((): void => { this.resumeOutput(); })
          } else if (this.phase === 'ready') {
            Text(this.statusLabel())
              .layoutWeight(1)
              .fontSize(14)
              .fontWeight(FontWeight.Medium)
              .fontColor(Light.SUCCESS)
          }
          Button() {
            Text($r('app.string.mobile_terminal_prev'))
              .fontSize(12)
              .fontColor(Light.TEXT_SECONDARY)
          }
          .height(28)
          .padding({ left: 10, right: 10 })
          .backgroundColor(Light.SURFACE_ALT)
          .borderRadius(RADIUS_TILE)
          .focusOnTouch(false)
          .enabled(this.historyCount > 0 && (this.canWrite || this.phase === 'readonly') && !this.waiting)
          .accessibilityText($r('app.string.mobile_terminal_prev_accessibility'))
          .onClick((): void => { this.recallPrevious(); })
          Button() {
            Text($r('app.string.mobile_terminal_next'))
              .fontSize(12)
              .fontColor(Light.TEXT_SECONDARY)
          }
          .height(28)
          .padding({ left: 10, right: 10 })
          .backgroundColor(Light.SURFACE_ALT)
          .borderRadius(RADIUS_TILE)
          .focusOnTouch(false)
          .enabled(this.browsing && (this.canWrite || this.phase === 'readonly') && !this.waiting)
          .accessibilityText($r('app.string.mobile_terminal_next_accessibility'))
          .onClick((): void => { this.recallNext(); })
          Button() {
            Text($r('app.string.mobile_terminal_clear'))
              .fontSize(12)
              .fontColor(Light.TEXT_SECONDARY)
          }
          .height(28)
          .padding({ left: 10, right: 10 })
          .backgroundColor(Light.SURFACE_ALT)
          .borderRadius(RADIUS_TILE)
          .focusOnTouch(false)
          .enabled(this.transcript.length > 0)
          .accessibilityText($r('app.string.mobile_terminal_clear_accessibility'))
          .onClick((): void => { this.clearDisplay(); })
        }
        .width('100%')
        .justifyContent(FlexAlign.End)
        .alignItems(VerticalAlign.Center)
      }

      Scroll(this.transcriptScroller) {
        Column({ space: 10 }) {
          if (this.directory.length > 0) {
            Text(this.directory)
              .width('100%')
              .fontSize(12)
              .fontColor(Light.TEXT_SECONDARY)
              .wordBreak(WordBreak.BREAK_ALL)
          }
          if (this.canStart() || this.phase === 'starting') {
            Text(this.hostId.length === 0 ? $r('app.string.mobile_terminal_local') : $r('app.string.mobile_terminal_remote'))
              .fontSize(13)
              .fontColor(Light.TEXT_SECONDARY)
          }
          if (this.transcript.length > 0) {
            Text(this.transcript)
              .width('100%')
              .fontFamily(this.terminalTextFamily())
              .fontSize(this.terminalTextSize())
              .lineHeight(this.terminalLineHeight())
              .fontColor(Light.TEXT)
              .copyOption(CopyOptions.LocalDevice)
              .wordBreak(WordBreak.BREAK_ALL)
              .onAreaChange((_oldArea: Area, _newArea: Area): void => {
                if (_oldArea.height !== _newArea.height) { this.positionTranscript(); }
              })
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
      }
      .width('100%')
      .layoutWeight(1)
      .align(Alignment.TopStart)
      .scrollBar(BarState.Auto)
      .backgroundColor(Light.PRESS_BG)
      .border({ width: 0.5, color: Light.TILE_BORDER })
      .borderRadius(RADIUS_TILE)
      .padding(14)
      .onWillScroll((_x: number, _y: number, _state: ScrollState, source: ScrollSource): void => {
        this.beginMove(source);
      })
      .onDidScroll((_x: number, _y: number, _state: ScrollState): void => { this.recordPosition(); })
      .onAreaChange((before: Area, after: Area): void => {
        if (before.height !== after.height) { this.positionTranscript(); }
      })

      if (this.canWrite || this.phase === 'readonly') {
        ForEach([this.activeId], (tabId: string) => {
          this.TerminalComposer(tabId)
        }, (tabId: string): string => tabId)
      }

      MobileSheetActions({ actionHeight: 44 }) {
        Row({ space: 10 }) {
          if (this.shelf && this.tabs.length > 0) {
            Button($r('app.string.mobile_terminal_minimize'))
              .layoutWeight(1).height(44).fontSize(15).fontColor(neutralText())
              .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
              .systemMaterial(actionButtonMaterial(neutralTint()))
              .enabled(!this.renaming && !this.editingId.length)
              .onClick((): void => { this.minimize(); })
          }
          Button() {
            Text(this.canStart() ? $r('app.string.mobile_terminal_open') : $r('app.string.mobile_terminal_stop'))
              .fontSize(15)
              .fontWeight(600)
              .fontColor(Color.White)
          }
          .height(44)
          .layoutWeight(2)
          .padding(0)
          .backgroundColor(immersiveMaterialSupported() ? Color.Transparent
            : (this.canStart() ? Light.ACCENT : Light.DANGER))
          .systemMaterial(actionButtonMaterial(this.canStart() ? accentTint() : dangerTint()))
          .enabled(this.phase !== 'stopping' && !this.renaming && (!this.canStart() || this.sessionId.length > 0))
          .onClick((): void => { this.handleAction(); })
        }.width('100%')
      }
    }
    .width('100%')
    .height('100%')
    .padding({ left: 16, right: 16, bottom: 14 })
  }
}